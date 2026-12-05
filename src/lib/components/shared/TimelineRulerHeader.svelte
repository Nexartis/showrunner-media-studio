<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { generateTicks } from './timeline-ticks';

	/**
	 * The ONE timeline ruler header: ticks, playhead, pointer scrubbing and
	 * keyboard seeking. TimelineSurface and both station rulers render through
	 * this component, so a ruler fix lands everywhere at once.
	 */
	interface Props {
		currentTime: number;
		duration: number;
		fps?: number;
		formatTime?: (seconds: number) => string;
		onSeek?: (seconds: number) => void;
		/** When provided, tick marks are drawn at this density. */
		pixelsPerSecond?: number;
		label?: string;
		/** Playhead extent below the header (tracks), in CSS pixels. */
		playheadExtent?: number;
		/** Left inset for a track-header gutter (number = px, string = CSS length). */
		offsetLeft?: number | string;
		/** Arrow-key step in seconds (default: one frame). */
		stepSeconds?: number;
		/** Shift+Arrow step in seconds (default: 1). */
		shiftStepSeconds?: number;
	}

	let {
		currentTime,
		duration,
		fps = 30,
		formatTime,
		onSeek,
		pixelsPerSecond,
		label = 'Timeline',
		playheadExtent = 234,
		offsetLeft = 0,
		stepSeconds,
		shiftStepSeconds
	}: Props = $props();

	const arrowStep = $derived(stepSeconds ?? 1 / Math.max(1, fps));
	const shiftStep = $derived(shiftStepSeconds ?? 1);

	let trackEl = $state<HTMLDivElement | null>(null);
	let dragging = $state(false);

	const safeDuration = $derived(
		Number.isFinite(duration) && duration > 0 ? duration : 0
	);
	const safeTime = $derived(
		Math.max(0, Math.min(safeDuration, Number.isFinite(currentTime) ? currentTime : 0))
	);
	const ticks = $derived(
		pixelsPerSecond === undefined ? [] : generateTicks(safeDuration, pixelsPerSecond)
	);
	const width = $derived(
		pixelsPerSecond === undefined ? undefined : Math.max(1, safeDuration * pixelsPerSecond)
	);
	const offset = $derived(
		typeof offsetLeft === 'number' ? `${offsetLeft}px` : offsetLeft
	);
	const styleText = $derived(
		`--playhead-extent: ${playheadExtent}px; margin-left: ${offset};${
			width === undefined ? '' : ` width: ${width}px;`
		}`
	);

	function defaultFormatTime(seconds: number): string {
		const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
		const minutes = Math.floor(safe / 60);
		const secs = Math.floor(safe % 60);
		return `${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
	}
	const displayTime = $derived(formatTime ?? defaultFormatTime);
	const positionPercent = $derived(
		safeDuration > 0 ? (safeTime / safeDuration) * 100 : 0
	);

	function seekTo(clientX: number): void {
		if (!onSeek || !trackEl || safeDuration <= 0) return;
		const rect = trackEl.getBoundingClientRect();
		if (rect.width <= 0) return;
		const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
		onSeek(ratio * safeDuration);
	}

	function handlePointerDown(event: PointerEvent): void {
		if (!onSeek) return;
		event.preventDefault();
		dragging = true;
		(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
		seekTo(event.clientX);
	}
	function handlePointerMove(event: PointerEvent): void {
		if (dragging) seekTo(event.clientX);
	}
	function handlePointerUp(event: PointerEvent): void {
		if (!dragging) return;
		dragging = false;
		const target = event.currentTarget as HTMLElement;
		if (target.hasPointerCapture?.(event.pointerId)) target.releasePointerCapture?.(event.pointerId);
	}

	function handleKeydown(event: KeyboardEvent): void {
		if (!onSeek || event.metaKey || event.ctrlKey || event.altKey) return;
		const step = event.shiftKey ? shiftStep : arrowStep;
		let next: number | null = null;
		if (event.key === 'ArrowRight') next = safeTime + step;
		else if (event.key === 'ArrowLeft') next = safeTime - step;
		else if (event.key === 'Home') next = 0;
		else if (event.key === 'End') next = safeDuration;
		if (next === null) return;
		event.preventDefault();
		event.stopPropagation();
		onSeek(Math.max(0, Math.min(safeDuration, next)));
	}
</script>

<div
	bind:this={trackEl}
	class="timeline-ruler-header"
	class:with-ticks={pixelsPerSecond !== undefined}
	style={styleText}
	role="slider"
	tabindex="0"
	aria-label={label}
	aria-valuemin="0"
	aria-valuemax={safeDuration}
	aria-valuenow={Number(safeTime.toFixed(3))}
	aria-valuetext={`${displayTime(safeTime)} of ${displayTime(safeDuration)}`}
	onpointerdown={handlePointerDown}
	onpointermove={handlePointerMove}
	onpointerup={handlePointerUp}
	onpointercancel={handlePointerUp}
	onkeydown={handleKeydown}
>
	{#each ticks as tick (tick.seconds)}
		<span
			class="tick"
			class:major={tick.major}
			style:left={`${tick.x}px`}
			aria-hidden="true"
		>
			<span class="tick-line"></span>
			<span class="tick-label">{tick.label}</span>
		</span>
	{/each}
	<div class="playhead-line" style:left={`${positionPercent}%`} aria-hidden="true">
		<div class="playhead-handle">{displayTime(safeTime)}</div>
	</div>
</div>

<style>
	.timeline-ruler-header {
		position: relative;
		height: 26px;
		background: var(--color-surface-card);
		border-bottom: 1px solid var(--color-border-subtle);
		cursor: pointer;
		touch-action: none;
		user-select: none;
	}

	.timeline-ruler-header.with-ticks {
		height: 34px;
		background: var(--color-surface-inset);
	}

	.timeline-ruler-header:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: var(--focus-ring-offset);
	}

	.tick {
		position: absolute;
		top: 0;
		bottom: 0;
		width: 1px;
	}

	.tick-line {
		position: absolute;
		bottom: 0;
		left: 0;
		width: 1px;
		height: 6px;
		background: var(--color-border-subtle);
	}

	.tick.major .tick-line {
		height: 12px;
		background: var(--color-border-strong);
	}

	.tick-label {
		position: absolute;
		top: 3px;
		left: 4px;
		color: var(--color-text-faint);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		white-space: nowrap;
		pointer-events: none;
	}

	.tick.major .tick-label {
		color: var(--color-text-muted);
	}

	.playhead-line {
		position: absolute;
		top: 0;
		bottom: calc(0px - var(--playhead-extent));
		width: 2px;
		background: var(--color-accent-interactive);
		z-index: var(--z-playhead);
		pointer-events: none;
	}

	.playhead-handle {
		position: absolute;
		top: 0;
		left: 50%;
		transform: translateX(-50%);
		background: var(--color-accent-interactive);
		color: var(--color-text-inverse);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		padding: 1px 4px;
		border-radius: var(--radius-sm);
		white-space: nowrap;
	}
</style>
