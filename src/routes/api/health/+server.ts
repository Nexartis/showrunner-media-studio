import { spawnSync } from 'node:child_process';
import { env } from '$env/dynamic/private';
import { apiOk } from '$lib/server/api-response';
import { resolveSourceVersion } from '$lib/server/source-version';
import type { RequestHandler } from './$types';

const SERVICE = 'musicvideoshow-media-studio';

/**
 * Encoder support changes at most with the binary, so one probe is cached for
 * the process. `spawnSync` is bounded: a missing or hung ffmpeg must report
 * `unknown`, never block the health route.
 */
let videoToolboxSupport: boolean | null = null;

function probeVideoToolbox(): boolean {
	if (videoToolboxSupport !== null) return videoToolboxSupport;
	try {
		const ffmpeg = process.env.MEDIA_STUDIO_FFMPEG_PATH ?? 'ffmpeg';
		const result = spawnSync(ffmpeg, ['-hide_banner', '-encoders'], {
			encoding: 'utf8',
			timeout: 1500
		});
		videoToolboxSupport =
			result.status === 0 && /\bh264_videotoolbox\b/u.test(result.stdout ?? '');
	} catch {
		videoToolboxSupport = false;
	}
	return videoToolboxSupport;
}

/**
 * Host platform + encoder capability.
 *
 * Honest by construction: this reports only what the process can actually
 * prove. The browser UI must never claim hardware acceleration it cannot
 * demonstrate, so an unknown host reports `unknown` rather than guessing
 * (`audit-agentic-ui`: "Honest trust states").
 */
function resolveCapabilities(runtime: Record<string, unknown>): {
	platform: string;
	hardwareAcceleration: 'videotoolbox' | 'software' | 'unknown';
} {
	// Worker isolate: no reliable host signal reaches this process.
	const onWorkerRuntime = runtime.MEDIA_STUDIO_RUNTIME === 'cloudflare';
	if (onWorkerRuntime) {
		return { platform: 'cloudflare', hardwareAcceleration: 'unknown' };
	}
	// `process` is absent in Workers — guard before touching it.
	if (typeof process === 'undefined' || typeof process.platform !== 'string') {
		return { platform: 'unknown', hardwareAcceleration: 'unknown' };
	}
	const platform = process.platform;
	return {
		platform,
		// A darwin host name is not evidence that VideoToolbox is compiled into
		// the FFmpeg on PATH. Only the encoder probe may claim it.
		hardwareAcceleration:
			platform === 'darwin' ? (probeVideoToolbox() ? 'videotoolbox' : 'unknown') : 'software'
	};
}

export const GET: RequestHandler = ({ locals, request, platform }) => {
	const runtime = { ...env, ...(platform?.env ?? {}) } as Record<string, unknown>;
	const expected =
		typeof runtime.MEDIA_STUDIO_SIDECAR_NONCE === 'string'
			? runtime.MEDIA_STUDIO_SIDECAR_NONCE
			: undefined;
	const supplied = request.headers.get('x-sidecar-nonce');
	const hostname = new URL(request.url).hostname;
	const localRequest = ['127.0.0.1', 'localhost', '[::1]'].includes(hostname);
	const sourceVersion = resolveSourceVersion({
		configuredSourceSha: runtime.MEDIA_STUDIO_SOURCE_SHA,
		// Local Vite uses Miniflare bindings too, but its random development
		// metadata is not a deployed Worker version and has no source tag.
		cloudflareVersion:
			runtime.MEDIA_STUDIO_RUNTIME === 'local' && localRequest
				? undefined
				: platform?.env?.CF_VERSION_METADATA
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
			sourceStatus: sourceVersion.sourceStatus,
			// Source timestamp for data-age display; never the render time.
			checkedAt: new Date().toISOString(),
			capabilities: resolveCapabilities(runtime)
		},
		locals.requestId
	);
};
