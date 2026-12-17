// SPDX-License-Identifier: MIT
import { json, type RequestHandler } from '@sveltejs/kit';

import {
	authorizeResolvedPlatformAction,
	platformGuardResponse,
	requireSentinelActor
} from '$lib/auth/platform-guards';
import { isResponse, requireLocalControlPlane } from '../../../local/_control-plane';
import { SAFE_SEGMENT_PATTERN } from '$lib/server/safe-segment';
import { ControlPlaneConflictError } from '$lib/server/local-sqlite/errors';
import {
	inspectReferenceImage,
	MAX_REFERENCE_IMAGE_BYTES,
	MAX_REFERENCE_IMAGES_PER_PROJECT,
	ReferenceImageError
} from '$lib/server/reference-image';
import {
	authorizeStudioProject,
	sha256Hex,
	StudioProjectAccessError
} from '$lib/server/studio-project-access';

type CloudReferenceRow = {
	asset_id: string;
	sha256: string;
	byte_length: number;
	media_type: 'image/png' | 'image/jpeg';
	width: number;
	height: number;
	created_at: string;
};

export const POST: RequestHandler = async (event) => {
	try {
		const actor = requireSentinelActor(event.locals.user);
		const tenantRef = event.locals.tenantRef;
		const projectId = event.params.projectId ?? '';
		if (!tenantRef || !SAFE_SEGMENT_PATTERN.test(projectId)) {
			return problem('reference_project_invalid', 400, 'Project is invalid');
		}
		const declaredHeader = event.request.headers.get('content-length');
		if (declaredHeader === null || !/^\d+$/u.test(declaredHeader.trim())) {
			return problem(
				'reference_image_length_required',
				411,
				'Reference uploads must declare a Content-Length so the size cap can be enforced'
			);
		}
		const declaredLength = Number(declaredHeader);
		if (declaredLength > MAX_REFERENCE_IMAGE_BYTES + 100_000) {
			return problem(
				'reference_image_size_invalid',
				413,
				'Reference image must be smaller than 20 MB'
			);
		}
		const form = await event.request.formData();
		const file = form.get('file');
		if (!(file instanceof File)) {
			return problem('reference_image_required', 400, 'Choose a PNG or JPEG image');
		}
		if (file.size > MAX_REFERENCE_IMAGE_BYTES) {
			return problem(
				'reference_image_size_invalid',
				413,
				'Reference image must be smaller than 20 MB'
			);
		}
		const bytes = new Uint8Array(await file.arrayBuffer());
		inspectReferenceImage(bytes, file.type);

		if (actor.id === 'local-sidecar-operator') {
			const context = requireLocalControlPlane(event);
			if (isResponse(context)) return context;
			// Normalise FIRST, then bind authority to the exact bytes custody
			// will store. The store re-runs the same deterministic pipeline and
			// asserts the digest before persisting.
			const normalized = await context.store.normalizeReferenceImage(bytes, file.type);
			const digest = await sha256Hex(normalized.bytes);
			const { decision } = await authorizeResolvedPlatformAction({
				actor,
				resolver: event.locals.platformServices?.authority,
				action: 'media-studio.ingest-reference',
				riskClasses: ['sensitive', 'egress'],
				resource: { kind: 'media-source-sha256', digest }
			});
			if (context.store.listReferenceAssets(projectId).length >= MAX_REFERENCE_IMAGES_PER_PROJECT) {
				return problem('reference_limit_reached', 409, 'A project can use at most 30 images');
			}
			if (!context.store.getProject(projectId)) {
				context.store.createProject({ id: projectId, tenantRef, name: projectId });
			}
			const asset = await context.store.saveReferenceImage({
				projectId,
				bytes,
				declaredMediaType: file.type,
				createdBy: actor.id,
				expectedSha256: digest
			});
			return json(
				{
					ok: true,
					authorityDecisionId: decision.decisionId,
					asset: {
						assetId: asset.id,
						sha256: asset.sha256,
						byteLength: asset.byteLength,
						mediaType: asset.mediaType,
						width: asset.width,
						height: asset.height,
						previewUrl: `/api/projects/${encodeURIComponent(projectId)}/references/${encodeURIComponent(asset.id)}`
					}
				},
				{ status: 201 }
			);
		}

		const db = event.platform?.env.STUDIO_DB;
		const bucket = event.platform?.env.STUDIO_MEDIA;
		if (!db || !bucket) {
			return problem(
				'reference_repository_unavailable',
				503,
				'Reference storage is not configured'
			);
		}
		const access = await authorizeStudioProject({
			db,
			tenantRef,
			projectId,
			actorId: actor.id,
			allowCreate: false
		});
		if (!access.canEdit) {
			return problem('reference_write_forbidden', 403, 'Editor access is required');
		}
		const count = await db
			.prepare(
				'SELECT COUNT(*) AS count FROM reference_assets WHERE tenant_ref = ? AND project_id = ?'
			)
			.bind(tenantRef, projectId)
			.first<{ count: number }>();
		if ((count?.count ?? 0) >= MAX_REFERENCE_IMAGES_PER_PROJECT) {
			return problem('reference_image_limit', 409, 'A project can use at most 30 images');
		}

		const images = event.platform?.env.IMAGES;
		if (!images)
			return problem(
				'reference_image_decoder_unavailable',
				503,
				'Safe image decoding is not configured'
			);
		let normalized: Uint8Array;
		try {
			const decoded = (
				await images.input(new Blob([bytes]).stream()).output({
					format: file.type === 'image/png' ? 'image/png' : 'image/jpeg',
					quality: file.type === 'image/jpeg' ? 95 : undefined,
					anim: false
				})
			).response();
			if (!decoded.ok || !decoded.body) throw new Error('decode_failed');
			normalized = new Uint8Array(await decoded.arrayBuffer());
		} catch {
			return problem(
				'reference_image_invalid',
				400,
				'The selected image could not be decoded safely'
			);
		}
		const inspection = inspectReferenceImage(normalized, file.type);
		const digest = await sha256Hex(normalized);
		const { decision } = await authorizeResolvedPlatformAction({
			actor,
			resolver: event.locals.platformServices?.authority,
			action: 'media-studio.ingest-reference',
			riskClasses: ['sensitive', 'egress'],
			resource: { kind: 'media-source-sha256', digest }
		});
		const assetId = `ref-${digest.slice(0, 32)}`;
		const extension = inspection.mediaType === 'image/png' ? 'png' : 'jpg';
		const objectKey = `references/${tenantRef}/${projectId}/${digest}.${extension}`;
		await bucket.put(objectKey, normalized, {
			httpMetadata: { contentType: inspection.mediaType },
			customMetadata: { tenantRef, projectId, assetId, sha256: digest }
		});
		const now = new Date().toISOString();
		await db
			.prepare(
				'INSERT OR IGNORE INTO reference_assets(asset_id, tenant_ref, project_id, sha256, byte_length, media_type, width, height, object_key, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
			)
			.bind(
				assetId,
				tenantRef,
				projectId,
				digest,
				normalized.byteLength,
				inspection.mediaType,
				inspection.width,
				inspection.height,
				objectKey,
				actor.id,
				now
			)
			.run();
		return json(
			{
				ok: true,
				authorityDecisionId: decision.decisionId,
				asset: {
					assetId,
					sha256: digest,
					byteLength: normalized.byteLength,
					mediaType: inspection.mediaType,
					width: inspection.width,
					height: inspection.height,
					previewUrl: `/api/projects/${encodeURIComponent(projectId)}/references/${encodeURIComponent(assetId)}`
				}
			},
			{ status: 201 }
		);
	} catch (error) {
		if (error instanceof ReferenceImageError) {
			const status =
				error.errorClass === 'reference_image_size_invalid'
					? 413
					: error.errorClass === 'reference_image_authority_mismatch'
						? 409
						: 400;
			return problem(error.errorClass, status, error.message);
		}
		if (error instanceof ControlPlaneConflictError) {
			if (/at most 30 uploaded images/u.test(error.message)) {
				return problem('reference_limit_reached', 409, 'A project can use at most 30 images');
			}
			return problem('reference_image_conflict', 409, error.message);
		}
		if (error instanceof StudioProjectAccessError)
			return problem(error.errorClass, error.status, error.message);
		return platformGuardResponse(error);
	}
};

export const GET: RequestHandler = async (event) => {
	try {
		const actor = requireSentinelActor(event.locals.user);
		const tenantRef = event.locals.tenantRef;
		const projectId = event.params.projectId ?? '';
		if (!tenantRef || !SAFE_SEGMENT_PATTERN.test(projectId))
			return problem('reference_project_invalid', 400, 'Project is invalid');
		if (actor.id === 'local-sidecar-operator') {
			const context = requireLocalControlPlane(event);
			if (isResponse(context)) return context;
			return json({
				ok: true,
				assets: context.store.listReferenceAssets(projectId).map((asset) => ({
					assetId: asset.id,
					sha256: asset.sha256,
					byteLength: asset.byteLength,
					mediaType: asset.mediaType,
					width: asset.width,
					height: asset.height,
					createdAt: asset.createdAt,
					previewUrl: `/api/projects/${encodeURIComponent(projectId)}/references/${encodeURIComponent(asset.id)}`
				}))
			});
		}
		const db = event.platform?.env.STUDIO_DB;
		if (!db)
			return problem(
				'reference_repository_unavailable',
				503,
				'Reference storage is not configured'
			);
		await authorizeStudioProject({ db, tenantRef, projectId, actorId: actor.id });
		const result = await db
			.prepare(
				'SELECT asset_id, sha256, byte_length, media_type, width, height, created_at FROM reference_assets WHERE tenant_ref = ? AND project_id = ? ORDER BY created_at'
			)
			.bind(tenantRef, projectId)
			.all<CloudReferenceRow>();
		return json({
			ok: true,
			assets: result.results.map((row: CloudReferenceRow) => ({
				assetId: row.asset_id,
				sha256: row.sha256,
				byteLength: row.byte_length,
				mediaType: row.media_type,
				width: row.width,
				height: row.height,
				createdAt: row.created_at,
				previewUrl: `/api/projects/${encodeURIComponent(projectId)}/references/${encodeURIComponent(row.asset_id)}`
			}))
		});
	} catch (error) {
		if (error instanceof StudioProjectAccessError)
			return problem(error.errorClass, error.status, error.message);
		return platformGuardResponse(error);
	}
};

function problem(errorClass: string, status: number, message: string): Response {
	return json({ ok: false, error: errorClass, error_class: errorClass, message }, { status });
}
