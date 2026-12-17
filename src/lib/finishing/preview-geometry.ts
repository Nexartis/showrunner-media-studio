// SPDX-License-Identifier: MIT
import {
	resolveOverlayTiming,
	type FinishingOverlay,
	type OverlayAnchor,
	type OverlayKeyframe
} from './contracts.ts';

export function anchorPoint(anchor: OverlayAnchor, margin: number): { x: number; y: number } {
	return {
		x: anchor.includes('left') ? margin : anchor.includes('right') ? 1 - margin : 0.5,
		y: anchor.includes('top') ? margin : anchor.includes('bottom') ? 1 - margin : 0.5
	};
}

export function overlayAxisExplicit(
	overlay: Pick<FinishingOverlay, 'x' | 'y' | 'keyframes'>,
	axis: 'x' | 'y'
): boolean {
	return (overlay.keyframes?.length ?? 0) > 0 || overlay[axis] !== undefined;
}

export function overlayPositionAtTime(
	overlay: Pick<FinishingOverlay, 'x' | 'y' | 'anchor' | 'margin' | 'keyframes'>,
	timeSeconds: number
): { x: number; y: number } {
	const anchor = anchorPoint(overlay.anchor, overlay.margin);
	const fallback = { x: overlay.x ?? anchor.x, y: overlay.y ?? anchor.y };
	const frames = [...(overlay.keyframes ?? [])].sort(
		(left, right) => left.timeSeconds - right.timeSeconds
	);
	if (frames.length === 0) return fallback;
	if (timeSeconds <= frames[0].timeSeconds) return { x: frames[0].x, y: frames[0].y };
	const last = frames[frames.length - 1];
	if (timeSeconds >= last.timeSeconds) return { x: last.x, y: last.y };
	for (let index = 1; index < frames.length; index += 1) {
		const next = frames[index];
		const previous = frames[index - 1];
		if (timeSeconds <= next.timeSeconds) {
			const span = next.timeSeconds - previous.timeSeconds;
			if (span <= 0) return { x: next.x, y: next.y };
			const progress = (timeSeconds - previous.timeSeconds) / span;
			return {
				x: previous.x + (next.x - previous.x) * progress,
				y: previous.y + (next.y - previous.y) * progress
			};
		}
	}
	return fallback;
}

function fadeFactor(elapsed: number, duration: number): number {
	if (duration <= 0) return 1;
	return Math.max(0, Math.min(1, elapsed / duration));
}

export function overlayOpacityAtTime(
	overlay: Pick<FinishingOverlay, 'kind' | 'opacity' | 'timing'>,
	timeSeconds: number,
	durationSeconds: number
): number {
	if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
	const timing = resolveOverlayTiming(overlay.timing, durationSeconds);
	const endSeconds = timing.endSeconds ?? durationSeconds;
	if (timeSeconds < timing.startSeconds || timeSeconds > endSeconds) return 0;
	const fadeIn =
		timing.fadeInSeconds > 0
			? fadeFactor(timeSeconds - timing.startSeconds, timing.fadeInSeconds)
			: 1;
	const fadeOut =
		timing.fadeOutSeconds > 0 ? fadeFactor(endSeconds - timeSeconds, timing.fadeOutSeconds) : 1;
	const transition = overlay.kind === 'logo' ? fadeIn * fadeOut : Math.min(fadeIn, fadeOut);
	return overlay.opacity * transition;
}

export function clearExplicitPlacement(overlay: {
	x?: number;
	y?: number;
	keyframes?: OverlayKeyframe[];
}): void {
	delete overlay.x;
	delete overlay.y;
	delete overlay.keyframes;
}

export function pointerFraction(client: number, origin: number, size: number): number | undefined {
	if (!Number.isFinite(client) || !Number.isFinite(origin) || !Number.isFinite(size) || size <= 0)
		return undefined;
	return Math.max(0, Math.min(1, (client - origin) / size));
}

export function keyframeAt(
	keyframes: OverlayKeyframe[] | undefined,
	point: { x: number; y: number },
	playhead: number
): OverlayKeyframe[] {
	const timeSeconds = Math.round(playhead * 10) / 10;
	return [
		...(keyframes ?? []).filter((frame) => Math.abs(frame.timeSeconds - timeSeconds) > 0.04),
		{ timeSeconds, x: point.x, y: point.y }
	].sort((left, right) => left.timeSeconds - right.timeSeconds);
}

function assertDragPoint(value: number): void {
	if (!Number.isFinite(value) || value < 0 || value > 1)
		throw new Error('finishing_drag_point_invalid');
}

function assertDragPlayhead(playhead: number): void {
	if (!Number.isFinite(playhead) || playhead < 0)
		throw new Error('finishing_drag_playhead_invalid');
}

export function placeDraggedOverlay(
	overlay: Pick<FinishingOverlay, 'keyframes'>,
	x: number,
	y: number,
	playhead: number
): { x: number; y: number } | { keyframes: OverlayKeyframe[] } {
	assertDragPoint(x);
	assertDragPoint(y);
	if ((overlay.keyframes?.length ?? 0) > 0) {
		assertDragPlayhead(playhead);
		return { keyframes: keyframeAt(overlay.keyframes, { x, y }, playhead) };
	}
	return { x, y };
}

export function placeDraggedOverlayAxis(
	overlay: Pick<FinishingOverlay, 'x' | 'y' | 'anchor' | 'margin' | 'keyframes'>,
	axis: 'x' | 'y',
	value: number,
	playhead: number
): { x: number } | { y: number } | { keyframes: OverlayKeyframe[] } {
	assertDragPoint(value);
	if ((overlay.keyframes?.length ?? 0) > 0) {
		assertDragPlayhead(playhead);
		const current = overlayPositionAtTime(overlay, playhead);
		const point = axis === 'x' ? { x: value, y: current.y } : { x: current.x, y: value };
		return { keyframes: keyframeAt(overlay.keyframes, point, playhead) };
	}
	return axis === 'x' ? { x: value } : { y: value };
}
