<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import {
		clampSeconds,
		formatTimelineTime,
		generateTicks,
		percentForSeconds,
		secondsAtClientX
	} from './timeline-ticks';

	interface Props {
		durationSeconds: number;
		pixelsPerSecond: number;
		playheadSeconds: number;
		onSeek?: (seconds: number) => void;
		label?: string;
	}

	let { durationSeconds, pixelsPerSecond, playheadSeconds, onSeek, label }: Props = $props();

	let trackEl = $state<HTMLDivElement | null>(null);
	let dragging = $state(false);

	const safeDuration = $derived(
		Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 0
	);
	const safePixelsPerSecond = $derived(
		Number.isFinite(pixelsPerSecond) && pixelsPerSecond > 0 ? pixelsPerSecond : 1
	);
	const trackWidth = $derived(Math.max(1, safeDuration * safePixelsPerSecond));
	const ticks = $derived(generateTicks(safeDuration, safePixelsPerSecond));
	const safePlayhead = $derived(clampSeconds(playheadSeconds, safeDuration));
	const playheadPercent = $derived(percentForSeconds(safePlayhead, safeDuration));
	const displayLabel = $derived(label ?? 'Timeline');
	const valueText = $derived(
		`${formatTimelineTime(safePlayhead)} of ${formatTimelineTime(safeDuration)}`
	);

	function seekTo(clientX: number): void {
		if (!onSeek || !trackEl) return;
		onSeek(secondsAtClientX(clientX, trackEl.getBoundingClientRect(), safeDuration));
	}

	function handlePointerDown(event: PointerEvent): void {
		if (!onSeek) return;
		event.preventDefault();
		dragging = true;
		const target = event.currentTarget as HTMLElement;
		target.setPointerCapture?.(event.pointerId);
		seekTo(event.clientX);
	}

	function handlePointerMove(event: PointerEvent): void {
		if (!dragging) return;
		seekTo(event.clientX);
	}

	function handlePointerUp(event: PointerEvent): void {
		if (!dragging) return;
		dragging = false;
		const target = event.currentTarget as HTMLElement;
		if (target.hasPointerCapture?.(event.pointerId)) {
			target.releasePointerCapture?.(event.pointerId);
		}
	}

	function handleKeydown(event: KeyboardEvent): void {
		if (!onSeek) return;
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		const step = event.shiftKey ? 10 : 1;
		let next: number | null = null;
		if (event.key === 'ArrowRight') next = safePlayhead + step;
		else if (event.key === 'ArrowLeft') next = safePlayhead - step;
		else if (event.key === 'PageUp') next = safePlayhead + 10;
		else if (event.key === 'PageDown') next = safePlayhead - 10;
		else if (event.key === 'Home') next = 0;
		else if (event.key === 'End') next = safeDuration;
		if (next === null) return;
		event.preventDefault();
		event.stopPropagation();
		onSeek(clampSeconds(next, safeDuration));
	}
</script>

<div class="timeline-surface">
	{#if label}
		<div class="timeline-surface-label">{label}</div>
	{/if}

	<div class="timeline-scroll">
		<div
			bind:this={trackEl}
			class="timeline-track"
			class:dragging
			style="width: {trackWidth}px;"
			role="slider"
			tabindex="0"
			aria-label={displayLabel}
			aria-valuemin="0"
			aria-valuemax={safeDuration}
			aria-valuenow={Number(safePlayhead.toFixed(3))}
			aria-valuetext={valueText}
			onpointerdown={handlePointerDown}
			onpointermove={handlePointerMove}
			onpointerup={handlePointerUp}
			onpointercancel={handlePointerUp}
			onkeydown={handleKeydown}
		>
			<div class="timeline-ruler" aria-hidden="true">
				{#each ticks as tick (tick.seconds)}
					<div class="tick" class:major={tick.major} style="left: {tick.x}px;">
						<span class="tick-line"></span>
						<span class="tick-label">{tick.label}</span>
					</div>
				{/each}
			</div>

			<div class="timeline-body" aria-hidden="true"></div>

			<div class="timeline-playhead" style="left: {playheadPercent}%;" aria-hidden="true">
				<div class="playhead-handle">{formatTimelineTime(safePlayhead)}</div>
			</div>
		</div>
	</div>
</div>

<style>
	.timeline-surface {
		display: flex;
		flex-direction: column;
		gap: 6px;
		width: 100%;
		min-width: 0;
	}

	.timeline-surface-label {
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		letter-spacing: 0.06em;
		text-transform: uppercase;
	}

	.timeline-scroll {
		overflow-x: auto;
		overflow-y: hidden;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
	}

	.timeline-track {
		position: relative;
		min-height: 72px;
		cursor: pointer;
		touch-action: none;
		user-select: none;
		background: var(--color-surface-card);
	}

	.timeline-track:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: var(--focus-ring-offset);
	}

	.timeline-track.dragging {
		cursor: grabbing;
	}

	.timeline-ruler {
		position: absolute;
		inset: 0 0 auto;
		height: 34px;
		background: var(--color-surface-inset);
		border-bottom: 1px solid var(--color-border-subtle);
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

	.timeline-body {
		position: absolute;
		inset: 34px 0 0;
		background: var(--color-surface-card);
	}

	.timeline-playhead {
		position: absolute;
		top: 0;
		bottom: 0;
		width: 2px;
		background: var(--color-accent-interactive);
		pointer-events: none;
		z-index: 20;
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
