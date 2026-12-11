// SPDX-License-Identifier: MIT
/** Machine-readable ffmpeg `-progress pipe:1` tracker, harvested from the donor sidecar. */
export interface FinishingProgressSample {
	percent: number;
	etaSeconds: number | null;
	done: boolean;
}

export interface FinishingProgressTracker {
	ingest(line: string): FinishingProgressSample | null;
	lastActivityMs(): number;
}

export function createFinishingProgressTracker(options: {
	durationUs: number;
	now?: () => number;
}): FinishingProgressTracker {
	if (!Number.isFinite(options.durationUs) || options.durationUs <= 0)
		throw new Error('finishing_progress_duration_invalid');
	const now = options.now ?? Date.now;
	let firstSampleAt: number | null = null;
	let firstOutTimeUs: number | null = null;
	let lastActivityAt = 0;

	return {
		ingest(line) {
			const separator = line.indexOf('=');
			if (separator <= 0) return null;
			const key = line.slice(0, separator).trim();
			const value = line.slice(separator + 1).trim();
			if (key === 'progress' && value === 'end') {
				lastActivityAt = now();
				return { percent: 1, etaSeconds: 0, done: true };
			}
			if (key !== 'out_time_us') return null;
			const outTimeUs = Number(value);
			if (!Number.isFinite(outTimeUs) || outTimeUs < 0) return null;
			const sampledAt = now();
			if (firstSampleAt === null) {
				firstSampleAt = sampledAt;
				firstOutTimeUs = outTimeUs;
			}
			lastActivityAt = sampledAt;
			let etaSeconds: number | null = null;
			const elapsedSeconds = (sampledAt - firstSampleAt) / 1000;
			if (elapsedSeconds > 0.5 && outTimeUs > (firstOutTimeUs ?? 0)) {
				const rateUsPerSecond = (outTimeUs - (firstOutTimeUs ?? 0)) / elapsedSeconds;
				etaSeconds = Math.max(0, options.durationUs - outTimeUs) / rateUsPerSecond;
			}
			return {
				percent: Math.min(1, Math.max(0, outTimeUs / options.durationUs)),
				etaSeconds,
				done: false
			};
		},
		lastActivityMs() {
			return lastActivityAt;
		}
	};
}
