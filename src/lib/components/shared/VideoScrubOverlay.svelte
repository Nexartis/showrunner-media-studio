<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<!-- Copyright (c) 2026 Nexartis, LLC. All rights reserved. -->
<!--
  Unobstructed, razor-minimal translucent scrub bar for broadcast video review.
  - Zero native controls blocking lower-left credits or bottom picture.
  - Only a sleek translucent hairline scrub bar along the bottom edge.
  - Any text timecode / cue readout appears ONLY if pointer hovers > 1000ms
    (or while actively dragging the scrub bar), never flashing on quick passes.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';

	interface Props {
		currentTime: number;
		duration: number;
		/** Optional concise text label shown only after >1s deliberate hover. */
		hoverText?: string;
		/** Whether pointer is currently hovering the parent video container. */
		stageHovered?: boolean;
		onSeek: (seconds: number) => void;
	}

	let {
		currentTime,
		duration,
		hoverText = '',
		stageHovered = false,
		onSeek
	}: Props = $props();

	let barHovered = $state(false);
	let dragging = $state(false);
	let showDelayedText = $state(false);
	let hoverTimer: ReturnType<typeof setTimeout> | null = null;
	let trackEl = $state<HTMLDivElement | null>(null);

	const safeDuration = $derived(Number.isFinite(duration) && duration > 0 ? duration : 0);
	const clampedTime = $derived(
		safeDuration > 0 ? Math.max(0, Math.min(safeDuration, currentTime)) : 0
	);
	const progressPct = $derived(safeDuration > 0 ? (clampedTime / safeDuration) * 100 : 0);
	const interactiveVisible = $derived(stageHovered || barHovered || dragging);

	function formatTime(sec: number): string {
		const s = Math.max(0, Math.floor(sec));
		const mins = Math.floor(s / 60);
		const rem = s % 60;
		return `${mins}:${String(rem).padStart(2, '0')}`;
	}

	$effect(() => {
		if (hoverTimer) {
			clearTimeout(hoverTimer);
			hoverTimer = null;
		}
		if (dragging) {
			showDelayedText = true;
			return;
		}
		if (stageHovered || barHovered) {
			hoverTimer = setTimeout(() => {
				showDelayedText = true;
				hoverTimer = null;
			}, 1050);
		} else {
			showDelayedText = false;
		}
	});

	onDestroy(() => {
		if (hoverTimer) clearTimeout(hoverTimer);
	});

	function seekFromClientX(clientX: number): void {
		if (!trackEl || safeDuration <= 0) return;
		const rect = trackEl.getBoundingClientRect();
		if (rect.width <= 0) return;
		const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
		onSeek(ratio * safeDuration);
	}

	function handlePointerDown(event: PointerEvent): void {
		event.preventDefault();
		event.stopPropagation();
		if (safeDuration <= 0) return;
		dragging = true;
		seekFromClientX(event.clientX);
		const target = event.currentTarget as HTMLElement | null;
		target?.setPointerCapture?.(event.pointerId);
	}

	function handlePointerMove(event: PointerEvent): void {
		if (!dragging) return;
		event.preventDefault();
		event.stopPropagation();
		seekFromClientX(event.clientX);
	}

	function handlePointerUp(event: PointerEvent): void {
		if (!dragging) return;
		event.stopPropagation();
		dragging = false;
		const target = event.currentTarget as HTMLElement | null;
		if (target?.hasPointerCapture?.(event.pointerId)) {
			target.releasePointerCapture(event.pointerId);
		}
	}

	function handleKeydown(event: KeyboardEvent): void {
		if (safeDuration <= 0) return;
		if (event.key === 'ArrowLeft') {
			event.preventDefault();
			event.stopPropagation();
			onSeek(Math.max(0, clampedTime - 5));
		} else if (event.key === 'ArrowRight') {
			event.preventDefault();
			event.stopPropagation();
			onSeek(Math.min(safeDuration, clampedTime + 5));
		} else if (event.key === 'Home') {
			event.preventDefault();
			event.stopPropagation();
			onSeek(0);
		} else if (event.key === 'End') {
			event.preventDefault();
			event.stopPropagation();
			onSeek(safeDuration);
		}
	}
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="video-scrub-overlay"
	class:active={interactiveVisible}
	class:dragging
	onpointerenter={() => (barHovered = true)}
	onpointerleave={() => (barHovered = false)}
	onclick={(e) => e.stopPropagation()}
>
	{#if showDelayedText && safeDuration > 0}
		<div class="scrub-delayed-readout" aria-hidden="true">
			{#if hoverText}
				<span class="scrub-hover-label">{hoverText}</span>
			{/if}
			<span class="scrub-hover-time">
				{formatTime(clampedTime)} / {formatTime(safeDuration)}
			</span>
		</div>
	{/if}

	<div
		bind:this={trackEl}
		class="scrub-hit-area"
		role="slider"
		tabindex="0"
		aria-label="Video playback position"
		aria-valuemin={0}
		aria-valuemax={Math.round(safeDuration)}
		aria-valuenow={Math.round(clampedTime)}
		aria-valuetext={`${formatTime(clampedTime)} of ${formatTime(safeDuration)}`}
		onpointerdown={handlePointerDown}
		onpointermove={handlePointerMove}
		onpointerup={handlePointerUp}
		onpointercancel={handlePointerUp}
		onkeydown={handleKeydown}
	>
		<div class="scrub-track">
			<div class="scrub-fill" style:width={`${progressPct}%`}></div>
			<div class="scrub-thumb" style:left={`${progressPct}%`}></div>
		</div>
	</div>
</div>

<style>
	.video-scrub-overlay {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: 4;
		display: flex;
		flex-direction: column;
		align-items: stretch;
		pointer-events: auto;
		user-select: none;
	}

	.scrub-delayed-readout {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		padding: 0 10px 3px;
		pointer-events: none;
		animation: scrubFadeIn var(--duration-base) var(--ease-standard);
	}

	@keyframes scrubFadeIn {
		from {
			opacity: 0;
			transform: translateY(2px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	.scrub-hover-label,
	.scrub-hover-time {
		padding: 2px 7px;
		border-radius: var(--radius-sm);
		background: var(--color-surface-glass);
		backdrop-filter: blur(8px);
		-webkit-backdrop-filter: blur(8px);
		color: var(--color-text-primary);
		font-size: var(--text-2xs);
		font-weight: var(--weight-medium);
		line-height: 1.25;
	}

	.scrub-hover-label {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.scrub-hover-time {
		margin-left: auto;
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		flex-shrink: 0;
	}

	.scrub-hit-area {
		padding: 10px 8px 6px;
		cursor: pointer;
		display: flex;
		align-items: center;
	}

	.scrub-hit-area:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: -2px;
	}

	.scrub-track {
		position: relative;
		width: 100%;
		height: 3px;
		border-radius: var(--radius-full);
		background: var(--color-border-glass-strong);
		opacity: 0.45;
		transition:
			height var(--duration-fast) var(--ease-standard),
			opacity var(--duration-fast) var(--ease-standard);
	}

	.video-scrub-overlay.active .scrub-track,
	.video-scrub-overlay.dragging .scrub-track {
		height: 5px;
		opacity: 0.88;
	}

	.scrub-fill {
		position: absolute;
		left: 0;
		top: 0;
		bottom: 0;
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive);
		pointer-events: none;
	}

	.scrub-thumb {
		position: absolute;
		top: 50%;
		width: 10px;
		height: 10px;
		border-radius: var(--radius-full);
		background: var(--color-text-primary);
		border: 2px solid var(--color-accent-interactive);
		transform: translate(-50%, -50%) scale(0);
		opacity: 0;
		pointer-events: none;
		transition:
			transform var(--duration-fast) var(--ease-standard),
			opacity var(--duration-fast) var(--ease-standard);
	}

	.video-scrub-overlay.active .scrub-thumb,
	.video-scrub-overlay.dragging .scrub-thumb {
		transform: translate(-50%, -50%) scale(1);
		opacity: 1;
	}
</style>
