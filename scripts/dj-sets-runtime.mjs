// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

export const DJ_SETS_FPS = 30;
const FRAMES_PER_MINUTE = DJ_SETS_FPS * 60;

/** @param {unknown} minutes */
export function targetFramesForMinutes(minutes) {
	if (typeof minutes !== 'number' || minutes <= 0) return null;
	const frames = Math.round(minutes * FRAMES_PER_MINUTE);
	return Number.isSafeInteger(frames) && frames > 0 ? frames : null;
}

/** @param {number} seconds */
export function formatRuntime(seconds) {
	const frames = targetFramesForMinutes(seconds / 60);
	if (frames === null) return '—';
	const minutes = Math.floor(frames / FRAMES_PER_MINUTE);
	const wholeSeconds = Math.floor(frames / DJ_SETS_FPS) % 60;
	const fraction = (frames % DJ_SETS_FPS / DJ_SETS_FPS).toFixed(3).slice(1).replace(/\.?0+$/u, '');
	return `${minutes}:${String(wholeSeconds).padStart(2, '0')}${fraction}`;
}
