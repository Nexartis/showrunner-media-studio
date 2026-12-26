// SPDX-License-Identifier: MIT
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as env from '$app/env/private';
import { apiOk } from '$lib/server/api-response';
import {
	isLinuxHardwareAccelerationWarming,
	peekLinuxHardwareAcceleration,
	probeLinuxHardwareAccelerationAsync
} from '$lib/server/linux-hw-probe';
import { resolveSourceVersion } from '$lib/server/source-version';
import type { RequestHandler } from './$types';

const execFileAsync = promisify(execFile);
const SERVICE = 'musicvideoshow-media-studio';
const COLD_PROBE_BUDGET_MS = 250;
const NEGATIVE_PROBE_TTL_MS = 30_000;

type HealthHardwareAcceleration =
	| 'videotoolbox'
	| 'nvenc'
	| 'vaapi'
	| 'software'
	| 'unknown';

interface FfmpegCapabilityProbe {
	hardwareAcceleration: HealthHardwareAcceleration;
	drawtext: boolean;
	ffmpegPath: string;
}

interface CachedFfmpegProbe {
	probe: FfmpegCapabilityProbe;
	expiresAt: number | null;
}

/**
 * Encoder support changes at most with the binary, so one async probe is cached
 * per (platform, ffmpegPath). Failed probes expire after a short TTL so transient
 * spawn failures recover without restart. Cold-boot requests race with a tight
 * 250ms budget (and return immediately while a probe is already warming) so
 * `GET /api/health` never blocks the event loop or stalls desktop startup checks.
 */
const ffmpegProbeCache = new Map<string, CachedFfmpegProbe>();
const ffmpegProbeInFlight = new Map<string, Promise<FfmpegCapabilityProbe>>();

function resolveFfmpegBinary(): string {
	if (process.env.MEDIA_STUDIO_FFMPEG_PATH?.trim()) {
		return process.env.MEDIA_STUDIO_FFMPEG_PATH.trim();
	}
	return 'ffmpeg';
}

function startFfmpegCapabilitiesProbe(
	platform: string,
	ffmpegPath: string,
	cacheKey: string
): Promise<FfmpegCapabilityProbe> {
	const existing = ffmpegProbeInFlight.get(cacheKey);
	if (existing) return existing;

	const op = (async (): Promise<FfmpegCapabilityProbe> => {
		try {
			const [encodersRes, filtersRes] = await Promise.allSettled([
				execFileAsync(ffmpegPath, ['-hide_banner', '-encoders'], {
					encoding: 'utf8',
					timeout: 1500,
					maxBuffer: 1024 * 1024
				}),
				execFileAsync(ffmpegPath, ['-hide_banner', '-filters'], {
					encoding: 'utf8',
					timeout: 1500,
					maxBuffer: 1024 * 1024
				})
			]);
			const encodersOk = encodersRes.status === 'fulfilled';
			const filtersOk = filtersRes.status === 'fulfilled';
			const encoders = encodersOk ? (encodersRes.value.stdout ?? '') : '';
			const filters = filtersOk ? (filtersRes.value.stdout ?? '') : '';
			const drawtext = /\bdrawtext\b/u.test(filters);

			let hardwareAcceleration: HealthHardwareAcceleration = 'unknown';
			if (encodersOk) {
				if (platform === 'darwin') {
					hardwareAcceleration = /\bh264_videotoolbox\b/u.test(encoders)
						? 'videotoolbox'
						: 'unknown';
				} else if (platform === 'linux') {
					hardwareAcceleration = await probeLinuxHardwareAccelerationAsync({
						ffmpegPath,
						encodersOutput: encoders
					});
				} else {
					hardwareAcceleration = 'software';
				}
			}

			const result: FfmpegCapabilityProbe = { hardwareAcceleration, drawtext, ffmpegPath };
			ffmpegProbeCache.set(cacheKey, {
				probe: result,
				expiresAt: encodersOk && filtersOk ? null : Date.now() + NEGATIVE_PROBE_TTL_MS
			});
			return result;
		} catch {
			const fallback: FfmpegCapabilityProbe = {
				hardwareAcceleration: platform === 'darwin' ? 'unknown' : 'software',
				drawtext: false,
				ffmpegPath
			};
			ffmpegProbeCache.set(cacheKey, {
				probe: fallback,
				expiresAt: Date.now() + NEGATIVE_PROBE_TTL_MS
			});
			return fallback;
		}
	})().finally(() => {
		if (ffmpegProbeInFlight.get(cacheKey) === op) {
			ffmpegProbeInFlight.delete(cacheKey);
		}
	});
	ffmpegProbeInFlight.set(cacheKey, op);
	return op;
}

async function probeFfmpegCapabilitiesAsync(platform: string): Promise<FfmpegCapabilityProbe> {
	const ffmpegPath = resolveFfmpegBinary();
	const cacheKey = `${platform}::${ffmpegPath}`;
	const cachedEntry = ffmpegProbeCache.get(cacheKey);
	if (cachedEntry && (cachedEntry.expiresAt === null || cachedEntry.expiresAt > Date.now())) {
		const cached = cachedEntry.probe;
		if (platform === 'linux') {
			const peeked = peekLinuxHardwareAcceleration({ ffmpegPath });
			if (peeked !== null && peeked !== cached.hardwareAcceleration) {
				const updated = { ...cached, hardwareAcceleration: peeked };
				ffmpegProbeCache.set(cacheKey, { probe: updated, expiresAt: cachedEntry.expiresAt });
				return updated;
			}
		}
		return cached;
	}
	if (cachedEntry) {
		ffmpegProbeCache.delete(cacheKey);
	}

	const alreadyWarming =
		ffmpegProbeInFlight.has(cacheKey) ||
		(platform === 'linux' && isLinuxHardwareAccelerationWarming({ ffmpegPath }));
	const pending = startFfmpegCapabilitiesProbe(platform, ffmpegPath, cacheKey);

	if (alreadyWarming) {
		const peeked =
			platform === 'linux' ? peekLinuxHardwareAcceleration({ ffmpegPath }) : null;
		return {
			hardwareAcceleration: peeked ?? 'unknown',
			drawtext: false,
			ffmpegPath
		};
	}

	let timer: ReturnType<typeof setTimeout> | null = null;
	try {
		const budget = new Promise<null>((resolve) => {
			timer = setTimeout(() => resolve(null), COLD_PROBE_BUDGET_MS);
			timer.unref?.();
		});
		const settled = await Promise.race([pending, budget]);
		if (settled !== null) return settled;
		const peeked =
			platform === 'linux' ? peekLinuxHardwareAcceleration({ ffmpegPath }) : null;
		return {
			hardwareAcceleration: peeked ?? 'unknown',
			drawtext: false,
			ffmpegPath
		};
	} finally {
		if (timer !== null) clearTimeout(timer);
	}
}

/**
 * Host platform + encoder capability.
 *
 * Honest by construction: this reports only what the process can actually
 * prove. The browser UI must never claim hardware acceleration it cannot
 * demonstrate, so an unknown host reports `unknown` rather than guessing
 * (`audit-agentic-ui`: "Honest trust states").
 */
async function resolveCapabilities(runtime: Record<string, unknown>): Promise<{
	platform: string;
	arch?: string;
	hardwareAcceleration: HealthHardwareAcceleration;
	ffmpegDrawtext?: boolean;
	ffmpegPath?: string;
}> {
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
	const probed = await probeFfmpegCapabilitiesAsync(platform);
	return {
		platform,
		arch: process.arch,
		hardwareAcceleration: probed.hardwareAcceleration,
		ffmpegDrawtext: probed.drawtext,
		ffmpegPath: probed.ffmpegPath
	};
}

export const GET: RequestHandler = async ({ locals, request, platform }) => {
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
			capabilities: await resolveCapabilities(runtime)
		},
		locals.requestId
	);
};
