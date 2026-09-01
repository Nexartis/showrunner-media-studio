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

export default {
	async fetch(request: Request, env: AssetBrokerEnv): Promise<Response> {
		const url = new URL(request.url);
		if (request.method === 'GET' && url.pathname === '/health') {
			return Response.json({ ok: true, service: 'musicvideoshow-media-studio-assets' });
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
	}
};
