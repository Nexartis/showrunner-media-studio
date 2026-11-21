<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	interface Props {
		currentTime: number;
		duration: number;
		fps?: number;
		formatTime?: (seconds: number) => string;
		onSeek: (seconds: number) => void;
	}

	let { currentTime, duration, fps = 30, formatTime, onSeek }: Props = $props();

	function defaultFormatTime(seconds: number): string {
		const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
		const minutes = Math.floor(safe / 60);
		const secs = Math.floor(safe % 60);
		return `${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
	}

	const displayTime = $derived(formatTime ?? defaultFormatTime);

	const positionPercent = $derived.by(() => {
		if (!Number.isFinite(currentTime) || !Number.isFinite(duration) || duration <= 0) return 0;
		return Math.max(0, Math.min(1, currentTime / duration)) * 100;
	});

	function clampToDuration(seconds: number): number {
		if (!Number.isFinite(duration) || duration <= 0) return 0;
		return Math.max(0, Math.min(duration, seconds));
	}

	function handleSeek(event: MouseEvent): void {
		if (!Number.isFinite(duration) || duration <= 0) return;
		const target = event.currentTarget as HTMLElement;
		const rect = target.getBoundingClientRect();
		if (rect.width <= 0) return;
		const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
		onSeek(ratio * duration);
	}

	function handleKeydown(event: KeyboardEvent): void {
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
		event.preventDefault();
		event.stopPropagation();
		const step = event.shiftKey ? 1 : 1 / fps;
		if (event.key === 'ArrowRight') onSeek(clampToDuration(currentTime + step));
		if (event.key === 'ArrowLeft') onSeek(clampToDuration(currentTime - step));
		if (event.key === 'Home') onSeek(0);
		if (event.key === 'End') onSeek(clampToDuration(duration));
	}
</script>

<div
	class="timeline-ruler"
	onclick={handleSeek}
	onkeydown={handleKeydown}
	role="slider"
	tabindex="0"
	aria-label="Timeline scrubber"
	aria-valuemin="0"
	aria-valuemax={Number.isFinite(duration) ? duration : 0}
	aria-valuenow={Number.isFinite(currentTime) ? currentTime : 0}
	aria-valuetext={`${displayTime(currentTime)} of ${displayTime(duration)}`}
>
	<div class="playhead-line" style="left: {positionPercent}%;">
		<div class="playhead-handle">
			<span>{displayTime(currentTime)}</span>
		</div>
	</div>
</div>

<style>
	.timeline-ruler {
		height: 26px;
		background: var(--color-surface-card);
		border-bottom: 1px solid var(--color-border-subtle);
		position: relative;
		cursor: pointer;
	}

	.timeline-ruler:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: var(--focus-ring-offset);
	}

	.playhead-line {
		position: absolute;
		top: 0;
		bottom: calc(0px - var(--playhead-extent, 234px));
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
		color: var(--color-text-inverse);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		padding: 1px 4px;
		border-radius: var(--radius-sm);
		white-space: nowrap;
	}
</style>
