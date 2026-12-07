// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

export interface TimelineTick {
	seconds: number;
	x: number;
	major: boolean;
	label: string;
}

export interface TickOptions {
	minTickPixels?: number;
	majorEvery?: number;
}

const TICK_STEPS = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];

export function clampSeconds(value: number, durationSeconds: number): number {
	const duration = Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 0;
	if (duration === 0) return 0;
	if (!Number.isFinite(value)) return 0;
	return Math.max(0, Math.min(duration, value));
}

export function percentForSeconds(seconds: number, durationSeconds: number): number {
	if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
	return (clampSeconds(seconds, durationSeconds) / durationSeconds) * 100;
}

export function chooseTickStep(pixelsPerSecond: number, minTickPixels = 64): number {
	const pps = Number.isFinite(pixelsPerSecond) && pixelsPerSecond > 0 ? pixelsPerSecond : 1;
	const min = Number.isFinite(minTickPixels) && minTickPixels > 0 ? minTickPixels : 64;
	return TICK_STEPS.find((step) => step * pps >= min) ?? 3600;
}

export function formatTimelineTime(seconds: number, fractionDigits = 0): string {
	const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
	const digits = Math.max(0, Math.min(3, Math.trunc(fractionDigits)));
	const totalSeconds = Math.round(safe * 10 ** digits) / 10 ** digits;
	const minutes = Math.floor(totalSeconds / 60);
	const secondsInMinute = totalSeconds - minutes * 60;
	const secs =
		digits > 0
			? secondsInMinute.toFixed(digits).padStart(digits + 3, '0')
			: String(Math.floor(secondsInMinute)).padStart(2, '0');
	return `${String(minutes).padStart(2, '0')}:${secs}`;
}

export function generateTicks(
	durationSeconds: number,
	pixelsPerSecond: number,
	options: TickOptions = {}
): TimelineTick[] {
	const duration = Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 0;
	const pps = Number.isFinite(pixelsPerSecond) && pixelsPerSecond > 0 ? pixelsPerSecond : 1;
	if (duration === 0) return [];

	const step = chooseTickStep(pps, options.minTickPixels);
	const majorEvery =
		Number.isFinite(options.majorEvery) && (options.majorEvery ?? 0) >= 1
			? Math.trunc(options.majorEvery as number)
			: 5;
	const precision = step < 1 ? 1 : 0;

	const ticks: TimelineTick[] = [];
	const count = Math.floor(duration / step + 1e-9);
	for (let index = 0; index <= count; index += 1) {
		const seconds = Math.min(duration, index * step);
		ticks.push({
			seconds,
			x: seconds * pps,
			major: index % majorEvery === 0,
			label: formatTimelineTime(seconds, precision)
		});
	}

	const last = ticks.at(-1);
	if (!last || duration - last.seconds > 1e-6) {
		ticks.push({
			seconds: duration,
			x: duration * pps,
			major: true,
			label: formatTimelineTime(duration, precision)
		});
	}

	return ticks;
}

export function secondsAtClientX(
	clientX: number,
	rect: { left: number; width: number },
	durationSeconds: number
): number {
	if (!Number.isFinite(rect.width) || rect.width <= 0) return 0;
	const ratio = (clientX - rect.left) / rect.width;
	return clampSeconds(ratio * durationSeconds, durationSeconds);
}
