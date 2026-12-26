// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Verified Linux hardware-acceleration probes (VAAPI / NVENC).
// Confirms both device node R/W accessibility and a real 1-frame null-mux
// FFmpeg encode before advertising hardware acceleration, preventing false
// positives on Apple Silicon Asahi/Mesa or inaccessible render nodes.

import { execFile, spawnSync } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type LinuxHardwareAcceleration = 'nvenc' | 'vaapi' | 'software';

const PROBE_TIMEOUT_MS = 2500;
const NEGATIVE_RETRY_TTL_MS = 60_000;

interface CachedHwAccelEntry {
	value: LinuxHardwareAcceleration;
	expiresAt: number | null;
}

interface ProbeOutcome {
	ok: boolean;
	transient: boolean;
}

const hwAccelCache = new Map<string, CachedHwAccelEntry>();
const hwAccelInFlight = new Map<string, Promise<LinuxHardwareAcceleration>>();
const warmHwAccelCache = new Map<string, CachedHwAccelEntry>();
const warmHwAccelInFlight = new Map<string, Promise<LinuxHardwareAcceleration>>();
const vaapiHevcMain10Cache = new Map<string, boolean>();

function resolveDefaultFfmpegPath(explicit?: string): string {
	return explicit?.trim() || process.env.MEDIA_STUDIO_FFMPEG_PATH?.trim() || 'ffmpeg';
}

function resolveDevices(options?: { vaapiDevice?: string; nvidiaDevice?: string }): {
	vaapiDevice: string;
	nvidiaDevice: string;
} {
	return {
		vaapiDevice:
			options?.vaapiDevice?.trim() ||
			process.env.MEDIA_STUDIO_VAAPI_DEVICE?.trim() ||
			'/dev/dri/renderD128',
		nvidiaDevice: options?.nvidiaDevice?.trim() || '/dev/nvidiactl'
	};
}

function warmKey(ffmpegPath: string, nvidiaDevice: string, vaapiDevice: string): string {
	return `${ffmpegPath}::${nvidiaDevice}::${vaapiDevice}`;
}

function readValidCache(
	cache: Map<string, CachedHwAccelEntry>,
	key: string
): LinuxHardwareAcceleration | undefined {
	const entry = cache.get(key);
	if (!entry) return undefined;
	if (entry.expiresAt !== null && Date.now() >= entry.expiresAt) {
		cache.delete(key);
		return undefined;
	}
	return entry.value;
}

function writeCache(
	cache: Map<string, CachedHwAccelEntry>,
	key: string,
	value: LinuxHardwareAcceleration,
	transientFailure: boolean
): void {
	const expiresAt =
		value === 'software' && transientFailure ? Date.now() + NEGATIVE_RETRY_TTL_MS : null;
	cache.set(key, { value, expiresAt });
}

function isTransientProbeError(error: unknown, stderr = ''): boolean {
	const err = error as (NodeJS.ErrnoException & { killed?: boolean; signal?: string }) | null;
	if (err?.killed || err?.code === 'ETIMEDOUT' || err?.code === 'EBUSY' || err?.signal === 'SIGTERM') {
		return true;
	}
	const text = `${err?.message ?? ''} ${stderr}`;
	return /\bEBUSY\b|device or resource busy|resource temporarily unavailable|timed?\s*out/iu.test(
		text
	);
}

export function clearLinuxHwProbeCache(): void {
	hwAccelCache.clear();
	hwAccelInFlight.clear();
	warmHwAccelCache.clear();
	warmHwAccelInFlight.clear();
	vaapiHevcMain10Cache.clear();
}

export function isDeviceReadWritable(devicePath: string): boolean {
	try {
		accessSync(devicePath, constants.R_OK | constants.W_OK);
		return true;
	} catch {
		return false;
	}
}

export function buildNvencProbeArgs(): string[] {
	return [
		'-nostdin',
		'-hide_banner',
		'-loglevel',
		'error',
		'-f',
		'lavfi',
		'-i',
		'color=c=black:s=320x240:d=0.1',
		'-frames:v',
		'1',
		'-c:v',
		'h264_nvenc',
		'-f',
		'null',
		'-'
	];
}

export function buildVaapiH264ProbeArgs(vaapiDevice: string): string[] {
	return [
		'-nostdin',
		'-hide_banner',
		'-loglevel',
		'error',
		'-vaapi_device',
		vaapiDevice,
		'-f',
		'lavfi',
		'-i',
		'color=c=black:s=320x240:d=0.1',
		'-vf',
		'format=nv12,hwupload',
		'-frames:v',
		'1',
		'-c:v',
		'h264_vaapi',
		'-bf',
		'0',
		'-f',
		'null',
		'-'
	];
}

export function buildVaapiHevcMain10ProbeArgs(vaapiDevice: string): string[] {
	return [
		'-nostdin',
		'-hide_banner',
		'-loglevel',
		'error',
		'-vaapi_device',
		vaapiDevice,
		'-f',
		'lavfi',
		'-i',
		'color=c=black:s=320x240:d=0.1',
		'-vf',
		'format=p010,hwupload',
		'-frames:v',
		'1',
		'-c:v',
		'hevc_vaapi',
		'-profile:v',
		'main10',
		'-f',
		'null',
		'-'
	];
}

function runProbeSync(
	ffmpegPath: string,
	args: string[],
	timeoutMs = PROBE_TIMEOUT_MS
): ProbeOutcome {
	try {
		const res = spawnSync(ffmpegPath, args, {
			encoding: 'utf8',
			timeout: timeoutMs,
			stdio: ['ignore', 'ignore', 'pipe']
		});
		if (!res.error && res.status === 0) return { ok: true, transient: false };
		const transient =
			Boolean(res.signal === 'SIGTERM') || isTransientProbeError(res.error, res.stderr ?? '');
		return { ok: false, transient };
	} catch (error) {
		return { ok: false, transient: isTransientProbeError(error) };
	}
}

async function runProbeAsync(
	ffmpegPath: string,
	args: string[],
	timeoutMs = PROBE_TIMEOUT_MS
): Promise<ProbeOutcome> {
	try {
		await execFileAsync(ffmpegPath, args, {
			encoding: 'utf8',
			timeout: timeoutMs,
			maxBuffer: 512 * 1024
		});
		return { ok: true, transient: false };
	} catch (error) {
		const stderr =
			typeof (error as { stderr?: unknown } | null)?.stderr === 'string'
				? (error as { stderr: string }).stderr
				: '';
		return { ok: false, transient: isTransientProbeError(error, stderr) };
	}
}

export function probeLinuxHardwareAccelerationSync(options: {
	ffmpegPath: string;
	encodersOutput: string;
	vaapiDevice?: string;
	nvidiaDevice?: string;
	timeoutMs?: number;
}): LinuxHardwareAcceleration {
	const { vaapiDevice, nvidiaDevice } = resolveDevices(options);
	const hasNvenc = /\bh264_nvenc\b/u.test(options.encodersOutput);
	const hasVaapi = /\bh264_vaapi\b/u.test(options.encodersOutput);
	const cacheKey = `${options.ffmpegPath}::${nvidiaDevice}::${vaapiDevice}::${hasNvenc ? 1 : 0}:${hasVaapi ? 1 : 0}`;
	const cached = readValidCache(hwAccelCache, cacheKey);
	if (cached !== undefined) return cached;

	let result: LinuxHardwareAcceleration = 'software';
	let transientFailure = false;
	if (hasNvenc && isDeviceReadWritable(nvidiaDevice)) {
		const nvenc = runProbeSync(options.ffmpegPath, buildNvencProbeArgs(), options.timeoutMs);
		if (nvenc.ok) {
			result = 'nvenc';
		} else {
			transientFailure = transientFailure || nvenc.transient;
		}
	}
	if (result === 'software' && hasVaapi && isDeviceReadWritable(vaapiDevice)) {
		const vaapi = runProbeSync(
			options.ffmpegPath,
			buildVaapiH264ProbeArgs(vaapiDevice),
			options.timeoutMs
		);
		if (vaapi.ok) {
			result = 'vaapi';
		} else {
			transientFailure = transientFailure || vaapi.transient;
		}
	}
	writeCache(hwAccelCache, cacheKey, result, transientFailure);
	writeCache(warmHwAccelCache, warmKey(options.ffmpegPath, nvidiaDevice, vaapiDevice), result, transientFailure);
	return result;
}

export async function probeLinuxHardwareAccelerationAsync(options: {
	ffmpegPath: string;
	encodersOutput: string;
	vaapiDevice?: string;
	nvidiaDevice?: string;
	timeoutMs?: number;
}): Promise<LinuxHardwareAcceleration> {
	const { vaapiDevice, nvidiaDevice } = resolveDevices(options);
	const hasNvenc = /\bh264_nvenc\b/u.test(options.encodersOutput);
	const hasVaapi = /\bh264_vaapi\b/u.test(options.encodersOutput);
	const cacheKey = `${options.ffmpegPath}::${nvidiaDevice}::${vaapiDevice}::${hasNvenc ? 1 : 0}:${hasVaapi ? 1 : 0}`;
	const cached = readValidCache(hwAccelCache, cacheKey);
	if (cached !== undefined) return cached;

	const existing = hwAccelInFlight.get(cacheKey);
	if (existing) return existing;

	const op = (async (): Promise<LinuxHardwareAcceleration> => {
		let result: LinuxHardwareAcceleration = 'software';
		let transientFailure = false;
		if (hasNvenc && isDeviceReadWritable(nvidiaDevice)) {
			const nvenc = await runProbeAsync(
				options.ffmpegPath,
				buildNvencProbeArgs(),
				options.timeoutMs
			);
			if (nvenc.ok) {
				result = 'nvenc';
			} else {
				transientFailure = transientFailure || nvenc.transient;
			}
		}
		if (result === 'software' && hasVaapi && isDeviceReadWritable(vaapiDevice)) {
			const vaapi = await runProbeAsync(
				options.ffmpegPath,
				buildVaapiH264ProbeArgs(vaapiDevice),
				options.timeoutMs
			);
			if (vaapi.ok) {
				result = 'vaapi';
			} else {
				transientFailure = transientFailure || vaapi.transient;
			}
		}
		writeCache(hwAccelCache, cacheKey, result, transientFailure);
		writeCache(
			warmHwAccelCache,
			warmKey(options.ffmpegPath, nvidiaDevice, vaapiDevice),
			result,
			transientFailure
		);
		return result;
	})().finally(() => {
		if (hwAccelInFlight.get(cacheKey) === op) {
			hwAccelInFlight.delete(cacheKey);
		}
	});
	hwAccelInFlight.set(cacheKey, op);
	return op;
}

export function peekLinuxHardwareAcceleration(options?: {
	ffmpegPath?: string;
	vaapiDevice?: string;
	nvidiaDevice?: string;
}): LinuxHardwareAcceleration | null {
	const ffmpegPath = resolveDefaultFfmpegPath(options?.ffmpegPath);
	const { vaapiDevice, nvidiaDevice } = resolveDevices(options);
	return readValidCache(warmHwAccelCache, warmKey(ffmpegPath, nvidiaDevice, vaapiDevice)) ?? null;
}

export function isLinuxHardwareAccelerationWarming(options?: {
	ffmpegPath?: string;
	vaapiDevice?: string;
	nvidiaDevice?: string;
}): boolean {
	const ffmpegPath = resolveDefaultFfmpegPath(options?.ffmpegPath);
	const { vaapiDevice, nvidiaDevice } = resolveDevices(options);
	const key = warmKey(ffmpegPath, nvidiaDevice, vaapiDevice);
	if (warmHwAccelInFlight.has(key)) return true;
	const prefix = `${key}::`;
	for (const k of hwAccelInFlight.keys()) {
		if (k.startsWith(prefix)) return true;
	}
	return false;
}

export function warmLinuxHardwareAccelerationProbe(options?: {
	ffmpegPath?: string;
	vaapiDevice?: string;
	nvidiaDevice?: string;
	timeoutMs?: number;
}): Promise<LinuxHardwareAcceleration> {
	const ffmpegPath = resolveDefaultFfmpegPath(options?.ffmpegPath);
	const { vaapiDevice, nvidiaDevice } = resolveDevices(options);
	const key = warmKey(ffmpegPath, nvidiaDevice, vaapiDevice);
	const cached = readValidCache(warmHwAccelCache, key);
	if (cached !== undefined) return Promise.resolve(cached);

	const inFlight = warmHwAccelInFlight.get(key);
	if (inFlight) return inFlight;

	const op = (async (): Promise<LinuxHardwareAcceleration> => {
		try {
			const { stdout } = await execFileAsync(ffmpegPath, ['-hide_banner', '-encoders'], {
				encoding: 'utf8',
				timeout: options?.timeoutMs ?? PROBE_TIMEOUT_MS,
				maxBuffer: 1024 * 1024
			});
			return await probeLinuxHardwareAccelerationAsync({
				ffmpegPath,
				encodersOutput: stdout,
				vaapiDevice,
				nvidiaDevice,
				timeoutMs: options?.timeoutMs
			});
		} catch (error) {
			const stderr =
				typeof (error as { stderr?: unknown } | null)?.stderr === 'string'
					? (error as { stderr: string }).stderr
					: '';
			const transient = isTransientProbeError(error, stderr);
			writeCache(warmHwAccelCache, key, 'software', transient);
			return 'software';
		}
	})().finally(() => {
		if (warmHwAccelInFlight.get(key) === op) {
			warmHwAccelInFlight.delete(key);
		}
	});
	warmHwAccelInFlight.set(key, op);
	return op;
}

export async function probeLinuxVaapiHevcMain10Async(options: {
	ffmpegPath: string;
	vaapiDevice?: string;
}): Promise<boolean> {
	const vaapiDevice =
		options.vaapiDevice?.trim() ||
		process.env.MEDIA_STUDIO_VAAPI_DEVICE?.trim() ||
		'/dev/dri/renderD128';
	const cacheKey = `${options.ffmpegPath}::${vaapiDevice}`;
	const cached = vaapiHevcMain10Cache.get(cacheKey);
	if (cached !== undefined) return cached;

	if (!isDeviceReadWritable(vaapiDevice)) {
		vaapiHevcMain10Cache.set(cacheKey, false);
		return false;
	}
	const outcome = await runProbeAsync(options.ffmpegPath, buildVaapiHevcMain10ProbeArgs(vaapiDevice));
	if (!outcome.transient) {
		vaapiHevcMain10Cache.set(cacheKey, outcome.ok);
	}
	return outcome.ok;
}
