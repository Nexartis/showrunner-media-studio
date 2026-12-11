// SPDX-License-Identifier: MIT
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as env from '$app/env/private';
import { apiOk } from '$lib/server/api-response';
import { resolveSourceVersion } from '$lib/server/source-version';
import type { RequestHandler } from './$types';

const SERVICE = 'musicvideoshow-media-studio';

/**
 * Encoder support changes at most with the binary, so one probe is cached for
 * the process. `spawnSync` is bounded: a missing or hung ffmpeg must report
 * `unknown`, never block the health route.
 */
let cachedFfmpegProbe: {
	hardwareAcceleration: 'videotoolbox' | 'nvenc' | 'vaapi' | 'software' | 'unknown';
	drawtext: boolean;
	ffmpegPath: string;
} | null = null;

function resolveFfmpegBinary(): string {
	if (process.env.MEDIA_STUDIO_FFMPEG_PATH?.trim()) {
		return process.env.MEDIA_STUDIO_FFMPEG_PATH.trim();
	}
	return 'ffmpeg';
}

function probeFfmpegCapabilities(platform: string): {
	hardwareAcceleration: 'videotoolbox' | 'nvenc' | 'vaapi' | 'software' | 'unknown';
	drawtext: boolean;
	ffmpegPath: string;
} {
	if (cachedFfmpegProbe !== null) return cachedFfmpegProbe;
	const ffmpegPath = resolveFfmpegBinary();
	try {
		const encodersRes = spawnSync(ffmpegPath, ['-hide_banner', '-encoders'], {
			encoding: 'utf8',
			timeout: 1500
		});
		const filtersRes = spawnSync(ffmpegPath, ['-hide_banner', '-filters'], {
			encoding: 'utf8',
			timeout: 1500
		});
		const encoders = encodersRes.status === 0 ? (encodersRes.stdout ?? '') : '';
		const filters = filtersRes.status === 0 ? (filtersRes.stdout ?? '') : '';
		const drawtext = /\bdrawtext\b/u.test(filters);

		let hardwareAcceleration: 'videotoolbox' | 'nvenc' | 'vaapi' | 'software' | 'unknown' =
			'unknown';
		if (encodersRes.status === 0) {
			if (platform === 'darwin') {
				hardwareAcceleration = /\bh264_videotoolbox\b/u.test(encoders) ? 'videotoolbox' : 'unknown';
			} else if (platform === 'linux') {
				const vaapiDevice = process.env.MEDIA_STUDIO_VAAPI_DEVICE?.trim() || '/dev/dri/renderD128';
				if (/\bh264_nvenc\b/u.test(encoders) && existsSync('/dev/nvidiactl')) {
					hardwareAcceleration = 'nvenc';
				} else if (/\bh264_vaapi\b/u.test(encoders) && existsSync(vaapiDevice)) {
					hardwareAcceleration = 'vaapi';
				} else {
					hardwareAcceleration = 'software';
				}
			} else {
				hardwareAcceleration = 'software';
			}
		}

		cachedFfmpegProbe = { hardwareAcceleration, drawtext, ffmpegPath };
	} catch {
		cachedFfmpegProbe = {
			hardwareAcceleration: platform === 'darwin' ? 'unknown' : 'software',
			drawtext: false,
			ffmpegPath
		};
	}
	return cachedFfmpegProbe;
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
	arch?: string;
	hardwareAcceleration: 'videotoolbox' | 'nvenc' | 'vaapi' | 'software' | 'unknown';
	ffmpegDrawtext?: boolean;
	ffmpegPath?: string;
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
	const probed = probeFfmpegCapabilities(platform);
	return {
		platform,
		arch: process.arch,
		hardwareAcceleration: probed.hardwareAcceleration,
		ffmpegDrawtext: probed.drawtext,
		ffmpegPath: probed.ffmpegPath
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
