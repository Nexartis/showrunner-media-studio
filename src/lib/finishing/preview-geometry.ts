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

export function overlayPositionAtTime(
	overlay: Pick<FinishingOverlay, 'x' | 'y' | 'anchor' | 'margin' | 'keyframes'>,
	timeSeconds: number
): { x: number; y: number } {
	const fallback =
		overlay.x !== undefined && overlay.y !== undefined
			? { x: overlay.x, y: overlay.y }
			: anchorPoint(overlay.anchor, overlay.margin);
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

export function overlayOpacityAtTime(
	overlay: Pick<FinishingOverlay, 'opacity' | 'timing'>,
	timeSeconds: number,
	durationSeconds: number
): number {
	if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
	const timing = resolveOverlayTiming(overlay.timing, durationSeconds);
	const endSeconds = timing.endSeconds ?? durationSeconds;
	if (timeSeconds < timing.startSeconds || timeSeconds > endSeconds) return 0;
	let transition = 1;
	if (timing.fadeInSeconds > 0) {
		transition = Math.min(transition, (timeSeconds - timing.startSeconds) / timing.fadeInSeconds);
	}
	if (timing.fadeOutSeconds > 0) {
		transition = Math.min(transition, (endSeconds - timeSeconds) / timing.fadeOutSeconds);
	}
	return overlay.opacity * Math.max(0, Math.min(1, transition));
}

export function pointerFraction(client: number, origin: number, size: number): number | undefined {
	if (!Number.isFinite(client) || !Number.isFinite(origin) || !Number.isFinite(size) || size <= 0)
		return undefined;
	return Math.max(0, Math.min(1, (client - origin) / size));
}

export function placeDraggedOverlay(
	overlay: Pick<FinishingOverlay, 'keyframes'>,
	x: number,
	y: number,
	playhead: number
): { x: number; y: number } | { keyframes: OverlayKeyframe[] } {
	if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1)
		throw new Error('finishing_drag_point_invalid');
	if ((overlay.keyframes?.length ?? 0) > 0) {
		if (!Number.isFinite(playhead) || playhead < 0)
			throw new Error('finishing_drag_playhead_invalid');
		const timeSeconds = Math.round(playhead * 10) / 10;
		return {
			keyframes: [
				...(overlay.keyframes ?? []).filter(
					(frame) => Math.abs(frame.timeSeconds - timeSeconds) > 0.04
				),
				{ timeSeconds, x, y }
			].sort((left, right) => left.timeSeconds - right.timeSeconds)
		};
	}
	return { x, y };
}
