// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/** Source-preserving edits shared by production timeline and inspectors. */
export type ClipEditOperation = 'move' | 'trim-start' | 'trim-end';
export interface EditableProductionClip {
	startSeconds: number;
	endSeconds: number;
	inSeconds: number;
	fadeInSeconds: number;
	fadeOutSeconds: number;
	sourceDurationSeconds?: number;
	kind?: 'image' | 'video';
	loop?: boolean;
	keyframes?: Array<{ timeSeconds: number }>;
}
export function editProductionClip<T extends EditableProductionClip>(
	clip: T,
	operation: ClipEditOperation,
	deltaSeconds: number,
	options: { fps: number; clockDurationSeconds: number }
): T {
	if (
		!Number.isFinite(deltaSeconds) ||
		!Number.isFinite(options.clockDurationSeconds) ||
		!Number.isFinite(options.fps) ||
		options.fps <= 0
	)
		throw new Error('Clip timing must be finite with a positive frame rate.');
	const frame = 1 / options.fps,
		limit = options.clockDurationSeconds;
	if (limit < frame) throw new Error('The timeline has no room for this clip.');
	if (operation !== 'move' && clip.keyframes?.length)
		throw new Error(
			'Trimming clips with position keyframes is not supported; move the clip without changing its range.'
		);
	const duration = clip.endSeconds - clip.startSeconds,
		delta = Math.round(deltaSeconds / frame) * frame,
		next = { ...clip };
	const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
	const sourceBound = clip.kind !== 'image' && !clip.loop;
	if (operation === 'move') {
		if (duration > limit) throw new Error('This clip is longer than its selected clock.');
		next.startSeconds = clamp(clip.startSeconds + delta, 0, limit - duration);
		next.endSeconds = next.startSeconds + duration;
	} else if (operation === 'trim-start') {
		next.startSeconds = clamp(
			clip.startSeconds + delta,
			sourceBound ? Math.max(0, clip.startSeconds - clip.inSeconds) : 0,
			clip.endSeconds - frame
		);
		if (clip.kind !== 'image') next.inSeconds += next.startSeconds - clip.startSeconds;
		if (clip.loop && clip.sourceDurationSeconds)
			next.inSeconds =
				((next.inSeconds % clip.sourceDurationSeconds) + clip.sourceDurationSeconds) %
				clip.sourceDurationSeconds;
	} else {
		const sourceEnd =
			sourceBound && clip.sourceDurationSeconds
				? clip.startSeconds + clip.sourceDurationSeconds - clip.inSeconds
				: limit;
		next.endSeconds = clamp(
			clip.endSeconds + delta,
			clip.startSeconds + frame,
			Math.min(limit, sourceEnd)
		);
	}
	const nextDuration = next.endSeconds - next.startSeconds;
	const fadeTotal = next.fadeInSeconds + next.fadeOutSeconds;
	if (fadeTotal > nextDuration) {
		const scale = nextDuration / fadeTotal;
		next.fadeInSeconds *= scale;
		next.fadeOutSeconds = Math.min(next.fadeOutSeconds * scale, nextDuration - next.fadeInSeconds);
	}
	return next;
}
export function productionClipRecordingRange(
	clip: {
		startSeconds: number;
		endSeconds: number;
		clock: 'recording' | 'program';
	},
	prerollSeconds: number
): { startSeconds: number; endSeconds: number } {
	const offset = clip.clock === 'program' ? prerollSeconds : 0;
	return {
		startSeconds: clip.startSeconds - offset,
		endSeconds: clip.endSeconds - offset
	};
}
