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
const hwAccelCache = new Map<string, LinuxHardwareAcceleration>();
const vaapiHevcMain10Cache = new Map<string, boolean>();

export function clearLinuxHwProbeCache(): void {
	hwAccelCache.clear();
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

function runProbeSync(ffmpegPath: string, args: string[], timeoutMs = PROBE_TIMEOUT_MS): boolean {
	try {
		const res = spawnSync(ffmpegPath, args, {
			encoding: 'utf8',
			timeout: timeoutMs,
			stdio: ['ignore', 'ignore', 'pipe']
		});
		return !res.error && res.status === 0;
	} catch {
		return false;
	}
}

async function runProbeAsync(
	ffmpegPath: string,
	args: string[],
	timeoutMs = PROBE_TIMEOUT_MS
): Promise<boolean> {
	try {
		await execFileAsync(ffmpegPath, args, {
			encoding: 'utf8',
			timeout: timeoutMs,
			maxBuffer: 512 * 1024
		});
		return true;
	} catch {
		return false;
	}
}

export function probeLinuxHardwareAccelerationSync(options: {
	ffmpegPath: string;
	encodersOutput: string;
	vaapiDevice?: string;
	nvidiaDevice?: string;
}): LinuxHardwareAcceleration {
	const vaapiDevice =
		options.vaapiDevice?.trim() ||
		process.env.MEDIA_STUDIO_VAAPI_DEVICE?.trim() ||
		'/dev/dri/renderD128';
	const nvidiaDevice = options.nvidiaDevice?.trim() || '/dev/nvidiactl';
	const hasNvenc = /\bh264_nvenc\b/u.test(options.encodersOutput);
	const hasVaapi = /\bh264_vaapi\b/u.test(options.encodersOutput);
	const cacheKey = `${options.ffmpegPath}::${nvidiaDevice}::${vaapiDevice}::${hasNvenc ? 1 : 0}:${hasVaapi ? 1 : 0}`;
	const cached = hwAccelCache.get(cacheKey);
	if (cached !== undefined) return cached;

	let result: LinuxHardwareAcceleration = 'software';
	if (
		hasNvenc &&
		isDeviceReadWritable(nvidiaDevice) &&
		runProbeSync(options.ffmpegPath, buildNvencProbeArgs())
	) {
		result = 'nvenc';
	} else if (
		hasVaapi &&
		isDeviceReadWritable(vaapiDevice) &&
		runProbeSync(options.ffmpegPath, buildVaapiH264ProbeArgs(vaapiDevice))
	) {
		result = 'vaapi';
	}
	hwAccelCache.set(cacheKey, result);
	return result;
}

export async function probeLinuxHardwareAccelerationAsync(options: {
	ffmpegPath: string;
	encodersOutput: string;
	vaapiDevice?: string;
	nvidiaDevice?: string;
}): Promise<LinuxHardwareAcceleration> {
	const vaapiDevice =
		options.vaapiDevice?.trim() ||
		process.env.MEDIA_STUDIO_VAAPI_DEVICE?.trim() ||
		'/dev/dri/renderD128';
	const nvidiaDevice = options.nvidiaDevice?.trim() || '/dev/nvidiactl';
	const hasNvenc = /\bh264_nvenc\b/u.test(options.encodersOutput);
	const hasVaapi = /\bh264_vaapi\b/u.test(options.encodersOutput);
	const cacheKey = `${options.ffmpegPath}::${nvidiaDevice}::${vaapiDevice}::${hasNvenc ? 1 : 0}:${hasVaapi ? 1 : 0}`;
	const cached = hwAccelCache.get(cacheKey);
	if (cached !== undefined) return cached;

	let result: LinuxHardwareAcceleration = 'software';
	if (
		hasNvenc &&
		isDeviceReadWritable(nvidiaDevice) &&
		(await runProbeAsync(options.ffmpegPath, buildNvencProbeArgs()))
	) {
		result = 'nvenc';
	} else if (
		hasVaapi &&
		isDeviceReadWritable(vaapiDevice) &&
		(await runProbeAsync(options.ffmpegPath, buildVaapiH264ProbeArgs(vaapiDevice)))
	) {
		result = 'vaapi';
	}
	hwAccelCache.set(cacheKey, result);
	return result;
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
	const ok = await runProbeAsync(options.ffmpegPath, buildVaapiHevcMain10ProbeArgs(vaapiDevice));
	vaapiHevcMain10Cache.set(cacheKey, ok);
	return ok;
}
