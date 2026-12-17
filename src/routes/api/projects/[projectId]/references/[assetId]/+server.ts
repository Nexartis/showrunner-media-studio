// SPDX-License-Identifier: MIT
import type { RequestHandler } from './$types';

import {
	PlatformGuardError,
	platformGuardResponse,
	requireSentinelActor
} from '$lib/auth/platform-guards';
import { REFERENCE_ASSET_ID_PATTERN, SAFE_SEGMENT_PATTERN } from '$lib/server/safe-segment';
import { authorizeStudioProject } from '$lib/server/studio-project-access';

export const GET: RequestHandler = async (event) => {
	try {
		const actor = requireSentinelActor(event.locals.user);
		const tenantRef = event.locals.tenantRef;
		const { projectId, assetId } = event.params;
		if (
			!tenantRef ||
			!SAFE_SEGMENT_PATTERN.test(projectId) ||
			!REFERENCE_ASSET_ID_PATTERN.test(assetId)
		)
			return missing();

		const localStore = event.locals.platformServices?.localControlPlane;
		if (actor.id === 'local-sidecar-operator' && localStore) {
			return localStore.serveReferenceAsset(projectId, assetId);
		}

		const db = event.platform?.env.STUDIO_DB;
		const bucket = event.platform?.env.STUDIO_MEDIA;
		if (!db || !bucket) return missing();
		await authorizeStudioProject({ db, tenantRef, projectId, actorId: actor.id });
		const row = await db
			.prepare(
				'SELECT object_key, media_type, byte_length, sha256 FROM reference_assets WHERE tenant_ref = ? AND project_id = ? AND asset_id = ?'
			)
			.bind(tenantRef, projectId, assetId)
			.first<{
				object_key: string;
				media_type: 'image/png' | 'image/jpeg';
				byte_length: number;
				sha256: string;
			}>();
		if (!row) return missing();
		const object = await bucket.get(row.object_key);
		if (!object || object.size !== row.byte_length) return missing();
		return new Response(object.body, {
			headers: {
				'content-type': row.media_type,
				'content-length': String(row.byte_length),
				etag: `"${row.sha256}"`,
				'cache-control': 'private, max-age=31536000, immutable',
				'content-disposition': 'inline',
				'x-content-type-options': 'nosniff',
				'content-security-policy': "default-src 'none'; sandbox"
			}
		});
	} catch (error) {
		if (error instanceof PlatformGuardError) return platformGuardResponse(error);
		// Authorization and lookup failures are indistinguishable to the caller:
		// a 404 never confirms that an asset exists in another tenant/project.
		return missing();
	}
};

function missing(): Response {
	return new Response(
		JSON.stringify({
			ok: false,
			error: 'reference_not_found',
			error_class: 'reference_not_found',
			message: 'The reference image was not found.'
		}),
		{
			status: 404,
			headers: {
				'content-type': 'application/json',
				'cache-control': 'no-store',
				'x-content-type-options': 'nosniff'
			}
		}
	);
}
