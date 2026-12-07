// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
export type TransitionAlignment = 'start' | 'midpoint' | 'end';
/** Musical target stays unrounded; frame fields disclose output quantization. */
export function transitionTiming(
	boundarySeconds: number,
	durationSeconds: number,
	align: TransitionAlignment = 'start',
	fps = 30
) {
	if (
		!Number.isFinite(boundarySeconds) ||
		!Number.isFinite(durationSeconds) ||
		!Number.isFinite(fps) ||
		durationSeconds < 0 ||
		fps <= 0
	)
		throw new RangeError('Finite transition timing and positive fps are required');
	const incomingPre =
		align === 'end' ? durationSeconds : align === 'midpoint' ? durationSeconds / 2 : 0;
	const outgoingPost = durationSeconds - incomingPre;
	const startSeconds = boundarySeconds - incomingPre,
		endSeconds = boundarySeconds + outgoingPost,
		midpointSeconds = (startSeconds + endSeconds) / 2;
	const startFrame = Math.round(startSeconds * fps),
		midpointFrame = Math.round(midpointSeconds * fps),
		endFrame = Math.round(endSeconds * fps),
		targetFrame = Math.round(boundarySeconds * fps);
	return {
		align,
		targetSeconds: boundarySeconds,
		startSeconds,
		midpointSeconds,
		endSeconds,
		incomingPre,
		outgoingPost,
		startFrame,
		midpointFrame,
		endFrame,
		targetFrame,
		startFrameSeconds: startFrame / fps,
		midpointFrameSeconds: midpointFrame / fps,
		endFrameSeconds: endFrame / fps,
		targetFrameSeconds: targetFrame / fps,
		targetErrorSeconds: targetFrame / fps - boundarySeconds
	};
}
