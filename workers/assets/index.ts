import { verifyAssetCapability } from './capability';

interface AssetBrokerEnv {
	STUDIO_DB: D1Database;
	STUDIO_MEDIA: R2Bucket;
	ASSET_BROKER_SECRET?: string;
	ENVIRONMENT?: string;
}

interface AssetRow {
	output_r2_key: string | null;
	output_marker_key: string | null;
	output_sha256: string | null;
}

interface ReferenceAssetRow {
	object_key: string;
	sha256: string;
	media_type: string;
}

interface CustodyMarker {
	objectKey: string;
	markerKey: string;
	sha256: string;
	contentType: string;
}

function response(status: number, errorClass: string, message: string): Response {
	return Response.json(
		{ ok: false, error_class: errorClass, message },
		{ status, headers: { 'cache-control': 'no-store' } }
	);
}

const SERVICE = 'musicvideoshow-media-studio-assets';

async function healthResponse(env: AssetBrokerEnv): Promise<Response> {
	const missing: string[] = [];
	if (!env.STUDIO_DB) missing.push('STUDIO_DB');
	if (!env.STUDIO_MEDIA) missing.push('STUDIO_MEDIA');
	// `/asset/*` refuses every read without the signing secret, so a health
	// probe that skips it reports ok on a surface that cannot serve a single
	// asset. The secret is part of the broker's readiness, not just its stores.
	if (!env.ASSET_BROKER_SECRET) missing.push('ASSET_BROKER_SECRET');
	if (missing.length > 0) {
		// A missing store binding is reported as a bindings gap; a missing
		// secret on otherwise-bound stores is the broker-specific class the
		// asset path already returns.
		const errorClass =
			!env.STUDIO_DB || !env.STUDIO_MEDIA
				? 'asset_bindings_unavailable'
				: 'asset_broker_unconfigured';
		return Response.json(
			{
				ok: false,
				status: 'degraded',
				service: SERVICE,
				error_class: errorClass,
				missing
			},
			{ status: 503, headers: { 'cache-control': 'no-store' } }
		);
	}
	try {
		await env.STUDIO_DB.prepare('SELECT 1 AS ok').first();
	} catch {
		return Response.json(
			{
				ok: false,
				status: 'degraded',
				service: SERVICE,
				error_class: 'asset_datastore_unavailable'
			},
			{ status: 503, headers: { 'cache-control': 'no-store' } }
		);
	}
	try {
		// A missing key returns null; a broken binding throws. This proves the
		// bucket is reachable without requiring any object to exist.
		await env.STUDIO_MEDIA.head('__health_probe__');
	} catch {
		return Response.json(
			{
				ok: false,
				status: 'degraded',
				service: SERVICE,
				error_class: 'asset_media_store_unavailable'
			},
			{ status: 503, headers: { 'cache-control': 'no-store' } }
		);
	}
	return Response.json(
		{ ok: true, status: 'ok', service: SERVICE },
		{ headers: { 'cache-control': 'no-store' } }
	);
}

export default {
	async fetch(request: Request, env: AssetBrokerEnv): Promise<Response> {
		const url = new URL(request.url);
		if (request.method === 'GET' && url.pathname === '/health') {
			return healthResponse(env);
		}
		const match = /^\/asset\/([^/]+)$/u.exec(url.pathname);
		if (request.method !== 'GET' || !match) {
			return response(404, 'asset_route_not_found', 'Only signed single-object reads are served');
		}
		if (!env.ASSET_BROKER_SECRET) {
			return response(503, 'asset_broker_unconfigured', 'Asset broker secret is not configured');
		}

		let claims;
		try {
			claims = await verifyAssetCapability(decodeURIComponent(match[1]), env.ASSET_BROKER_SECRET);
		} catch {
			return response(403, 'asset_capability_invalid', 'Asset capability is invalid or expired');
		}

		// Bound-store failures used to escape as an unclassified 500. Track
		// which store the handler is touching so the refusal names the actual
		// unavailable surface, and log the line rather than swallowing it.
		let storeStage: 'asset_datastore_unavailable' | 'asset_media_store_unavailable' =
			'asset_datastore_unavailable';
		try {
			if (claims.v === 2) {
				const reference = await env.STUDIO_DB.prepare(
					`SELECT object_key, sha256, media_type FROM reference_assets
					 WHERE tenant_ref = ? AND project_id = ? AND asset_id = ? LIMIT 1`
				)
					.bind(claims.tenantRef, claims.projectId, claims.assetId)
					.first<ReferenceAssetRow>();
				if (
					!reference ||
					reference.object_key !== claims.objectKey ||
					reference.sha256 !== claims.sha256
				) {
					return response(404, 'asset_not_found', 'Asset is not available for this capability');
				}
				storeStage = 'asset_media_store_unavailable';
				const object = await env.STUDIO_MEDIA.get(claims.objectKey, { range: request.headers });
				if (!object?.body) return response(404, 'asset_not_found', 'Asset bytes are missing');
				const headers = new Headers({
					'accept-ranges': 'bytes',
					'cache-control': 'private, max-age=60',
					'content-security-policy': "default-src 'none'; sandbox",
					'content-type': reference.media_type,
					'x-content-type-options': 'nosniff',
					'x-media-sha256': claims.sha256
				});
				headers.set('etag', object.httpEtag);
				if (object.range) {
					headers.set(
						'content-range',
						`bytes ${object.range.offset}-${object.range.end ?? object.range.offset + object.range.length - 1}/${object.size}`
					);
				}
				return new Response(object.body, { status: object.range ? 206 : 200, headers });
			}

			const row = await env.STUDIO_DB.prepare(
				`SELECT output_r2_key, output_marker_key, output_sha256
				 FROM generation_jobs WHERE job_id = ? AND tenant_ref = ? LIMIT 1`
			)
				.bind(claims.jobId, claims.tenantRef)
				.first<AssetRow>();
			if (
				!row ||
				row.output_r2_key !== claims.objectKey ||
				row.output_marker_key !== claims.markerKey ||
				row.output_sha256 !== claims.sha256
			) {
				return response(404, 'asset_not_found', 'Asset is not available for this capability');
			}
			storeStage = 'asset_media_store_unavailable';
			const markerObject = await env.STUDIO_MEDIA.get(claims.markerKey);
			if (!markerObject) return response(404, 'asset_not_found', 'Custody marker is missing');
			let marker: CustodyMarker;
			try {
				marker = (await markerObject.json()) as CustodyMarker;
			} catch {
				return response(409, 'asset_custody_invalid', 'Custody marker is invalid');
			}
			if (
				marker.objectKey !== claims.objectKey ||
				marker.markerKey !== claims.markerKey ||
				marker.sha256 !== claims.sha256
			) {
				return response(409, 'asset_custody_invalid', 'Custody marker does not match capability');
			}
			const object = await env.STUDIO_MEDIA.get(claims.objectKey, {
				range: request.headers
			});
			if (!object?.body) return response(404, 'asset_not_found', 'Asset bytes are missing');
			const headers = new Headers({
				'accept-ranges': 'bytes',
				'cache-control': 'private, max-age=60',
				'content-security-policy': "default-src 'none'; sandbox",
				'x-content-type-options': 'nosniff',
				'x-media-sha256': claims.sha256
			});
			object.writeHttpMetadata(headers);
			headers.set('etag', object.httpEtag);
			if (object.range) {
				headers.set(
					'content-range',
					`bytes ${object.range.offset}-${object.range.end ?? object.range.offset + object.range.length - 1}/${object.size}`
				);
			}
			return new Response(object.body, { status: object.range ? 206 : 200, headers });
		} catch (error) {
			console.error(
				`asset_store_failure class=${storeStage} detail=${error instanceof Error ? error.message : String(error)}`
			);
			return response(503, storeStage, 'Asset store is unavailable');
		}
	}
};
