// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { productionPosition, type ProductionVideoClip } from '$lib/dj-mix/production';
import { productionClipRecordingRange } from './production-clip-edit';

export type PicturePositionKeyframe = ProductionVideoClip['keyframes'][number];
const SAME_TIME = 1e-9;

export function pictureKeyframeRecordingStart(clip: ProductionVideoClip, prerollSeconds: number) {
	return productionClipRecordingRange(clip, prerollSeconds).startSeconds;
}

/** Quantize the shared picture clock before translating into clip-local seconds. */
export function pictureKeyframeOffset(
	clip: ProductionVideoClip,
	recordingSeconds: number,
	prerollSeconds: number,
	fps: number
): number {
	if (!Number.isFinite(recordingSeconds) || !Number.isFinite(fps) || fps <= 0)
		throw new Error('Enter a valid keyframe time.');
	const start = pictureKeyframeRecordingStart(clip, prerollSeconds);
	const raw = recordingSeconds - start;
	const duration = clip.endSeconds - clip.startSeconds;
	if (raw < -SAME_TIME || raw > duration + SAME_TIME)
		throw new Error('Place the keyframe inside this picture clip.');
	// A clip boundary can fall between output frames. Preserve that endpoint if selected.
	if (Math.abs(raw) <= SAME_TIME) return 0;
	if (Math.abs(raw - duration) <= SAME_TIME) return duration;
	const programSeconds = recordingSeconds + prerollSeconds;
	const offset = Math.round(programSeconds * fps) / fps - prerollSeconds - start;
	return Math.max(0, Math.min(duration, offset));
}

export function setPictureKeyframe(
	clip: ProductionVideoClip,
	index: number | null,
	offset: number,
	coordinates?: Pick<PicturePositionKeyframe, 'x' | 'y'>
): { clip: ProductionVideoClip; index: number } {
	if (!Number.isFinite(offset) || offset < 0 || offset > clip.endSeconds - clip.startSeconds)
		throw new Error('Place the keyframe inside this picture clip.');
	if (index !== null && !clip.keyframes[index]) throw new Error('Select a current keyframe.');
	if (index === null && clip.keyframes.length >= 64)
		throw new Error('This clip already has 64 position keyframes.');
	const existing = index === null ? null : clip.keyframes[index];
	const point = {
		...(coordinates ?? existing ?? productionPosition(clip, clip.startSeconds + offset)),
		timeSeconds: offset
	};
	if (![point.x, point.y].every((value) => Number.isFinite(value) && value >= -2 && value <= 3))
		throw new Error('Position must be between −2 and 3.');
	const remaining = clip.keyframes.filter((_, position) => position !== index);
	if (remaining.some((candidate) => Math.abs(candidate.timeSeconds - offset) < SAME_TIME))
		throw new Error('This clip already has a keyframe at that time.');
	const keyframes = [...remaining, point].sort((a, b) => a.timeSeconds - b.timeSeconds);
	return { clip: { ...clip, keyframes }, index: keyframes.indexOf(point) };
}

export function formatPictureReviewTime(programSeconds: number) {
	const ms = Math.max(0, Math.round(programSeconds * 1000));
	const seconds = Math.floor(ms / 1000);
	return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
}
