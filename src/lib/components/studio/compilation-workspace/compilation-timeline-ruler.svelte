<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	interface Props {
		currentTime: number;
		totalDuration: number;
		onSeek: (event: MouseEvent) => void;
		formatTime: (seconds: number) => string;
	}

	let { currentTime = $bindable(), totalDuration, onSeek, formatTime }: Props = $props();
</script>

<!-- Timeline Ruler with Interactive Seek -->
<div
	class="timeline-ruler"
	onclick={onSeek}
	onkeydown={(e) => {
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return;
		e.preventDefault();
		e.stopPropagation();
		if (e.key === 'ArrowRight')
			currentTime = Math.min(totalDuration, currentTime + (e.shiftKey ? 5 : 1));
		if (e.key === 'ArrowLeft') currentTime = Math.max(0, currentTime - (e.shiftKey ? 5 : 1));
		if (e.key === 'Home') currentTime = 0;
		if (e.key === 'End') currentTime = totalDuration;
	}}
	role="slider"
	tabindex="0"
	aria-label="Timeline scrubber"
	aria-valuemin="0"
	aria-valuemax={totalDuration}
	aria-valuenow={currentTime}
	aria-valuetext={`${formatTime(currentTime)} of ${formatTime(totalDuration)}`}
>
	<div
		class="playhead-line"
		style="left: {totalDuration > 0 ? (currentTime / totalDuration) * 100 : 0}%;"
	>
		<div class="playhead-handle">
			<span>{formatTime(currentTime)}</span>
		</div>
	</div>
</div>

<style>
	.timeline-ruler {
		margin-left: var(--compilation-track-header-width, 170px);
		height: 26px;
		background: var(--color-surface-card);
		border-bottom: 1px solid var(--color-surface-overlay);
		position: relative;
		cursor: pointer;
	}

	.playhead-line {
		position: absolute;
		top: 0;
		bottom: -234px;
		width: 2px;
		background: var(--color-accent-interactive);
		z-index: 30;
		pointer-events: none;
	}

	.playhead-handle {
		position: absolute;
		top: 0;
		left: 50%;
		transform: translateX(-50%);
		background: var(--color-accent-interactive);
		color: var(--color-surface-bg);
		font-family: var(--font-mono);
		font-size: 0.65rem;
		font-weight: 700;
		padding: 1px 4px;
		border-radius: 3px;
		white-space: nowrap;
	}
</style>
