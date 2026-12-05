<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type { Snippet } from 'svelte';

	type AspectRatio = '16/9' | '9/16' | '1/1';

	interface Props {
		aspectRatio: AspectRatio;
		background: string;
		playing?: boolean;
		safeAreas?: boolean;
		verticalGuide?: boolean;
		vignette?: boolean;
		error?: string | null;
		onTogglePlay?: () => void;
		media?: Snippet;
		overlays?: Snippet;
		errorAction?: Snippet;
	}

	let {
		aspectRatio,
		background,
		playing = false,
		safeAreas = false,
		verticalGuide = false,
		vignette = false,
		error = null,
		onTogglePlay,
		media,
		overlays,
		errorAction
	}: Props = $props();

	const aspect = $derived(
		aspectRatio === '9/16' ? '9 / 16' : aspectRatio === '1/1' ? '1 / 1' : '16 / 9'
	);

	function togglePlay(): void {
		onTogglePlay?.();
	}

	function handleKeydown(event: KeyboardEvent): void {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			togglePlay();
		}
	}
</script>

<div class="monitor-wrapper">
	<div
		class="monitor-screen"
		style="--monitor-aspect: {aspect}; background-color: {background};"
		onclick={togglePlay}
		onkeydown={handleKeydown}
		role="button"
		tabindex="0"
		aria-label="Click to play or pause video monitor"
		aria-pressed={playing}
	>
		<div class="video-plane">
			{@render media?.()}
		</div>

		{#if vignette}
			<div class="vignette-overlay"></div>
		{/if}

		{@render overlays?.()}

		{#if safeAreas}
			<div class="safe-area-action" title="Action Safe (90%)"></div>
			<div class="safe-area-title" title="Title Safe (80%)"></div>
		{/if}

		{#if verticalGuide}
			<div class="safe-area-vertical" title="Social 9:16 Safe Area"></div>
		{/if}
	</div>

	{#if error}
		<div class="source-error" role="alert">
			<p>{error}</p>
			{@render errorAction?.()}
		</div>
	{/if}
</div>

<style>
	.monitor-wrapper {
		width: 100%;
		max-width: 960px;
		display: flex;
		flex-direction: column;
		gap: 10px;
		flex: 1 1 auto;
		min-height: 0;
		min-width: 0;
	}

	.monitor-screen {
		position: relative;
		aspect-ratio: var(--monitor-aspect, 16 / 9);
		width: 100%;
		border-radius: var(--radius-lg);
		overflow: hidden;
		box-shadow: var(--shadow-lg);
		border: 1px solid var(--color-border-subtle);
		user-select: none;
		cursor: pointer;
		flex: 1 1 auto;
		min-height: 0;
	}

	.monitor-screen:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: var(--focus-ring-offset);
	}

	.video-plane {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.vignette-overlay {
		position: absolute;
		bottom: 0;
		left: 0;
		right: 0;
		height: 45%;
		background: linear-gradient(to top, var(--color-surface-scrim) 0%, transparent 100%);
		z-index: 3;
		pointer-events: none;
	}

	.safe-area-action {
		position: absolute;
		inset: 5%;
		border: 1px dashed var(--color-border-strong);
		pointer-events: none;
		z-index: 8;
	}

	.safe-area-title {
		position: absolute;
		inset: 10%;
		border: 1px solid var(--color-text-faint);
		pointer-events: none;
		z-index: 8;
	}

	.safe-area-vertical {
		position: absolute;
		top: 0;
		bottom: 0;
		left: 50%;
		transform: translateX(-50%);
		aspect-ratio: 9 / 16;
		border: 1px dashed var(--color-accent-interactive-border);
		pointer-events: none;
		z-index: 8;
	}

	.source-error {
		padding: 0.5rem 0.75rem;
		background: var(--color-status-danger-soft);
		border: 1px solid var(--color-status-danger-border);
		color: var(--color-status-danger);
		font-size: var(--text-sm);
	}

	.source-error p {
		margin: 0 0 0.5rem;
	}
</style>
