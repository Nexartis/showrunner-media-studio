<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { clampSeconds } from './timeline-ticks';
	import TimelineRulerHeader from './TimelineRulerHeader.svelte';

	interface Props {
		durationSeconds: number;
		pixelsPerSecond: number;
		playheadSeconds: number;
		onSeek?: (seconds: number) => void;
		label?: string;
	}

	let { durationSeconds, pixelsPerSecond, playheadSeconds, onSeek, label }: Props = $props();

	const safeDuration = $derived(
		Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 0
	);
	const safePixelsPerSecond = $derived(
		Number.isFinite(pixelsPerSecond) && pixelsPerSecond > 0 ? pixelsPerSecond : 1
	);
	const trackWidth = $derived(Math.max(1, safeDuration * safePixelsPerSecond));
	const safePlayhead = $derived(clampSeconds(playheadSeconds, safeDuration));
	const displayLabel = $derived(label ?? 'Timeline');
</script>

<div class="timeline-surface">
	{#if label}
		<div class="timeline-surface-label">{label}</div>
	{/if}

	<div class="timeline-scroll">
		<div class="timeline-track" style="width: {trackWidth}px;">
			<TimelineRulerHeader
				currentTime={safePlayhead}
				duration={safeDuration}
				pixelsPerSecond={safePixelsPerSecond}
				{onSeek}
				label={displayLabel}
				playheadExtent={38}
			/>
			<div class="timeline-body" aria-hidden="true"></div>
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
		background: var(--color-surface-card);
	}

	.timeline-body {
		position: absolute;
		inset: 35px 0 0;
		background: var(--color-surface-card);
	}
</style>
