// SPDX-License-Identifier: MIT
import { RENDER_PCM } from '../../../../scripts/dj-sets-runtime.mjs';
import { statfsSync } from 'node:fs';
import {
	getConfiguredStorageLocationsForRole,
	getPrimaryStoragePathForRole
} from '../storage-locations.ts';

const GiB = 1024 ** 3;
export function estimateWorkBytes(seconds: number, bitrate = '18M', copies = 2) {
	if (!Number.isFinite(seconds) || seconds < 0) throw new Error('invalid_render_duration');
	const m = /^(\d+(?:\.\d+)?)([kmg]?)$/i.exec(bitrate.trim());
	const rate = m ? Number(m[1]) * 1000 ** ' kmg'.indexOf((m[2] || ' ').toLowerCase()) : NaN;
	// The render worker hard-links cached segments, then releases scratch before mastering.
	// Reserve both concurrent copies, PCM for each and container headroom. Show retry space separately.
	const pcmRate = RENDER_PCM.sampleRate * RENDER_PCM.channels * RENDER_PCM.bytesPerSample;
	return Math.ceil(seconds * ((Math.max(18e6, rate || 0) + 256000) / 8 + pcmRate) * copies * 1.1);
}
export function renderCapacity(out: string, workBytes: number, reserved = 0) {
	const space = statfsSync(out);
	const freeBytes = space.bavail * space.bsize;
	const requiredBytes = workBytes + reserved + GiB;
	const archive =
		getConfiguredStorageLocationsForRole('published_archive').length === 0
			? 'unconfigured'
			: getPrimaryStoragePathForRole('published_archive')
				? 'online'
				: 'offline';
	return { workBytes, requiredBytes, freeBytes, archive, ok: freeBytes >= requiredBytes };
}
