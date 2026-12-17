// SPDX-License-Identifier: MIT
import { json, type RequestHandler } from '@sveltejs/kit';

import { platformGuardResponse, requireSentinelActor } from '$lib/auth/platform-guards';
import { REFERENCE_ASSET_ID_PATTERN, SAFE_SEGMENT_PATTERN } from '$lib/server/safe-segment';
import {
	authorizeStudioProject,
	StudioProjectAccessError
} from '$lib/server/studio-project-access';
import { signAssetCapability } from '../../../../../../../workers/assets/capability';

interface CapabilityEnv extends App.Env {
	ASSET_BROKER_BASE_URL?: string;
	ASSET_BROKER_SECRET?: string;
	MEDIA_ASSET_CAPABILITY_TTL_SECONDS?: string;
}

export const POST: RequestHandler = async (event) => {
	try {
		const actor = requireSentinelActor(event.locals.user);
		const tenantRef = event.locals.tenantRef;
		const projectId = event.params.projectId ?? '';
		if (!tenantRef || !SAFE_SEGMENT_PATTERN.test(projectId))
			return problem('reference_project_invalid', 400, 'Project is invalid');
		const body = (await event.request.json()) as { assetIds?: unknown };
		if (
			!Array.isArray(body.assetIds) ||
			body.assetIds.length === 0 ||
			body.assetIds.length > 30 ||
			!body.assetIds.every(
				(value) => typeof value === 'string' && REFERENCE_ASSET_ID_PATTERN.test(value)
			)
		) {
			return problem('reference_capability_request_invalid', 400, 'Choose valid project images');
		}
		if (actor.id === 'local-sidecar-operator') {
			return json({
				ok: true,
				capabilities: Object.fromEntries(
					body.assetIds.map((assetId) => [
						assetId,
						`${event.url.origin}/api/projects/${encodeURIComponent(projectId)}/references/${encodeURIComponent(assetId)}`
					])
				)
			});
		}

		const env = event.platform?.env as CapabilityEnv | undefined;
		if (!env?.STUDIO_DB || !env.ASSET_BROKER_BASE_URL || !env.ASSET_BROKER_SECRET) {
			return problem(
				'reference_capability_unavailable',
				503,
				'Reference delivery is not configured'
			);
		}
		const access = await authorizeStudioProject({
			db: env.STUDIO_DB,
			tenantRef,
			projectId,
			actorId: actor.id
		});
		if (!access.canEdit)
			return problem('reference_capability_forbidden', 403, 'Editor access is required');
		const placeholders = body.assetIds.map(() => '?').join(',');
		const rows = await env.STUDIO_DB.prepare(
			`SELECT asset_id, object_key, sha256 FROM reference_assets
			 WHERE tenant_ref = ? AND project_id = ? AND asset_id IN (${placeholders})`
		)
			.bind(tenantRef, projectId, ...body.assetIds)
			.all<{ asset_id: string; object_key: string; sha256: string }>();
		if (rows.results.length !== new Set(body.assetIds).size) {
			return problem('reference_capability_not_found', 404, 'One or more images are unavailable');
		}
		const configuredTtl = Number(env.MEDIA_ASSET_CAPABILITY_TTL_SECONDS ?? 900);
		const ttlSeconds = Number.isFinite(configuredTtl)
			? Math.min(Math.max(Math.floor(configuredTtl), 300), 3600)
			: 900;
		const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;
		const capabilities = Object.fromEntries(
			await Promise.all(
				rows.results.map(async (row: { asset_id: string; object_key: string; sha256: string }) => {
					const token = await signAssetCapability(
						{
							v: 2,
							tenantRef,
							projectId,
							assetId: row.asset_id,
							objectKey: row.object_key,
							sha256: row.sha256,
							expiresAt
						},
						env.ASSET_BROKER_SECRET!
					);
					return [
						row.asset_id,
						new URL(`/asset/${encodeURIComponent(token)}`, env.ASSET_BROKER_BASE_URL).toString()
					];
				})
			)
		);
		return json({ ok: true, capabilities, expiresAt: new Date(expiresAt * 1000).toISOString() });
	} catch (error) {
		if (error instanceof SyntaxError)
			return problem('reference_capability_request_invalid', 400, 'Request must be JSON');
		if (error instanceof StudioProjectAccessError)
			return problem(error.errorClass, error.status, error.message);
		return platformGuardResponse(error);
	}
};

function problem(errorClass: string, status: number, message: string): Response {
	return json({ ok: false, error: errorClass, error_class: errorClass, message }, { status });
}
