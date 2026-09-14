import { env } from '$env/dynamic/private';
import { apiOk } from '$lib/server/api-response';
import { resolveSourceVersion } from '$lib/server/source-version';
import type { RequestHandler } from './$types';

const SERVICE = 'musicvideoshow-media-studio';

export const GET: RequestHandler = ({ locals, request, platform }) => {
	const runtime = { ...env, ...(platform?.env ?? {}) } as Record<string, unknown>;
	const expected =
		typeof runtime.MEDIA_STUDIO_SIDECAR_NONCE === 'string'
			? runtime.MEDIA_STUDIO_SIDECAR_NONCE
			: undefined;
	const supplied = request.headers.get('x-sidecar-nonce');
	const sourceVersion = resolveSourceVersion({
		configuredSourceSha: runtime.MEDIA_STUDIO_SOURCE_SHA,
		cloudflareVersion: platform?.env?.CF_VERSION_METADATA
	});
	return apiOk(
		{
			service: SERVICE,
			status: 'ok',
			environment: runtime.ENVIRONMENT ?? 'local',
			runtime: runtime.MEDIA_STUDIO_RUNTIME ?? 'local',
			ownership: expected && supplied === expected ? 'confirmed' : 'unclaimed',
			version: sourceVersion.deploymentId,
			sourceSha: sourceVersion.sourceSha,
			sourceStatus: sourceVersion.sourceStatus
		},
		locals.requestId
	);
};
