import type { RequestHandler } from './$types';

import { requireSentinelActor } from '$lib/auth/platform-guards';
import { authorizeStudioProject } from '$lib/server/studio-project-access';

const PROJECT_ID = /^[a-z0-9](?:[a-z0-9_-]{0,126}[a-z0-9])?$/;
const ASSET_ID = /^ref-[a-f0-9]{32}$/;

export const GET: RequestHandler = async (event) => {
	try {
		const actor = requireSentinelActor(event.locals.user);
		const tenantRef = event.locals.tenantRef;
		const { projectId, assetId } = event.params;
		if (!tenantRef || !PROJECT_ID.test(projectId) || !ASSET_ID.test(assetId)) return missing();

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
	} catch {
		return missing();
	}
};

function missing(): Response {
	return new Response('Reference not found', {
		status: 404,
		headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
	});
}
