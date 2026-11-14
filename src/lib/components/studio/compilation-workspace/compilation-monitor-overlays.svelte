<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	type ActiveLayer = 'V4' | 'V3' | 'V2' | 'V1' | 'A2';

	interface OverlayClip {
		clip: {
			title: string;
			artist: string;
			handle: string;
			handleColor: string;
			isPremiere?: boolean;
			overlayPolicy?: 'preserve-source';
		};
		inTransition: boolean;
		transition?: { type: string; durationSeconds: number };
		nextClip: { title: string } | null;
	}

	interface Props {
		activeClip: OverlayClip | null;
		loadedDraft: boolean;
		showVignette: boolean;
		showSafeAreas: boolean;
		showVerticalGuide: boolean;
		stationBugPosition: 'top-right' | 'top-left';
		stationBugColor: 'coral' | 'white';
		onSelectLayer: (layer: ActiveLayer) => void;
		onToast: (message: string) => void;
	}

	let {
		activeClip,
		loadedDraft,
		showVignette,
		showSafeAreas,
		showVerticalGuide,
		stationBugPosition = $bindable(),
		stationBugColor,
		onSelectLayer,
		onToast
	}: Props = $props();
</script>

<!-- V2: Soft Bottom Vignette Layer -->
{#if showVignette && !loadedDraft}
	<div class="vignette-overlay"></div>
{/if}

<!-- V4: Station Bug Overlay (Interactive click to toggle) -->
{#if !loadedDraft}
	<div
		class="station-bug"
		class:top-right={stationBugPosition === 'top-right'}
		class:top-left={stationBugPosition === 'top-left'}
		style="color: {stationBugColor === 'coral'
			? 'var(--color-status-danger)'
			: 'var(--color-text-primary)'};"
		onclick={(e) => {
			e.stopPropagation();
			stationBugPosition = stationBugPosition === 'top-right' ? 'top-left' : 'top-right';
			onToast(`Station bug moved to ${stationBugPosition}`);
		}}
		role="button"
		tabindex="0"
		aria-label="Click to toggle station bug position"
		onkeydown={(e) => {
			if (e.key !== 'Enter' && e.key !== ' ') return;
			e.preventDefault();
			e.stopPropagation();
			stationBugPosition = stationBugPosition === 'top-right' ? 'top-left' : 'top-right';
		}}
	>
		<span class="bug-symbol">ai™</span>
		<span class="bug-sub">MUSIC VIDEO SHOW</span>
	</div>
{/if}

<!-- V3: Zero-Chrome Floating Typography (Interactive click to inspect) -->
{#if activeClip && activeClip.clip.overlayPolicy !== 'preserve-source'}
	<div
		class="lower-third-overlay"
		onclick={(e) => {
			e.stopPropagation();
			onSelectLayer('V3');
			onToast(`Editing typography for "${activeClip?.clip.title}"`);
		}}
		role="button"
		tabindex="0"
		aria-label="Click to edit typography"
		onkeydown={(e) => {
			if (e.key !== 'Enter' && e.key !== ' ') return;
			e.preventDefault();
			e.stopPropagation();
			onSelectLayer('V3');
		}}
	>
		{#if activeClip.clip.isPremiere}
			<div class="premiere-pill">
				<span>WORLD PREMIERE</span>
			</div>
		{/if}
		<div class="text-line title-line">{activeClip.clip.title}</div>
		<div class="text-line artist-line">{activeClip.clip.artist}</div>
		<div class="text-line handle-line" style="color: {activeClip.clip.handleColor};">
			{activeClip.clip.handle}
		</div>
	</div>
{/if}

<!-- Transition Overlay Graphic -->
{#if activeClip?.inTransition}
	<div class="transition-pill-banner">
		<span
			>⚡ TRANSITION: {activeClip.transition?.type.toUpperCase()} ({activeClip.transition
				?.durationSeconds}s) ➔ {activeClip.nextClip?.title}</span
		>
	</div>
{/if}

<!-- Action & Title Safe Guides -->
{#if showSafeAreas}
	<div class="safe-area-action" title="Action Safe (90%)"></div>
	<div class="safe-area-title" title="Title Safe (80%)"></div>
{/if}

<!-- 9:16 Vertical Crop Guide -->
{#if showVerticalGuide}
	<div class="safe-area-vertical" title="Social 9:16 Safe Area"></div>
{/if}

<style>
	.vignette-overlay {
		position: absolute;
		bottom: 0;
		left: 0;
		right: 0;
		height: 45%;
		background: linear-gradient(to top, rgba(0, 0, 0, 0.75) 0%, transparent 100%);
		z-index: 3;
		pointer-events: none;
	}

	.station-bug {
		position: absolute;
		z-index: 10;
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		text-shadow: 0 2px 4px rgba(0, 0, 0, 0.8);
		user-select: none;
		cursor: pointer;
		padding: 4px 8px;
		border-radius: 4px;
		transition: background 0.15s;
	}

	.station-bug:hover {
		background: rgba(255, 255, 255, 0.1);
	}

	.station-bug:focus-visible {
		outline: 2px solid var(--color-accent-interactive);
		outline-offset: 2px;
		background: rgba(255, 255, 255, 0.1);
	}

	.station-bug.top-right {
		top: 20px;
		right: 28px;
	}

	.station-bug.top-left {
		top: 20px;
		left: 28px;
		align-items: flex-start;
	}

	.bug-symbol {
		font-size: 1.5rem;
		font-weight: 800;
		line-height: 1;
	}

	.bug-sub {
		font-size: 0.55rem;
		font-weight: 700;
		letter-spacing: 0.08em;
		opacity: 0.85;
	}

	.lower-third-overlay {
		position: absolute;
		bottom: 28px;
		left: 32px;
		z-index: 10;
		display: flex;
		flex-direction: column;
		gap: 2px;
		cursor: pointer;
		padding: 6px 10px;
		border-radius: 6px;
		transition: background 0.15s;
	}

	.lower-third-overlay:hover {
		background: rgba(0, 0, 0, 0.4);
	}

	.lower-third-overlay:focus-visible {
		outline: 2px solid var(--color-accent-interactive);
		outline-offset: 2px;
		background: rgba(0, 0, 0, 0.4);
	}

	.premiere-pill {
		align-self: flex-start;
		background: var(--color-surface-bg);
		border: 1px solid var(--color-status-warn);
		color: var(--color-status-warn);
		font-family: var(--font-mono);
		font-size: 0.65rem;
		font-weight: 700;
		padding: 2px 8px;
		border-radius: 4px;
		margin-bottom: 3px;
	}

	.text-line {
		color: var(--color-text-primary);
		text-shadow: 2px 2px 4px rgba(0, 0, 0, 0.7);
		line-height: 1.15;
	}

	.title-line {
		font-size: 1.35rem;
		font-weight: 700;
	}

	.artist-line {
		font-size: 1.2rem;
		font-weight: 600;
	}

	.handle-line {
		font-size: 1rem;
		font-weight: 400;
	}

	.transition-pill-banner {
		position: absolute;
		top: 14px;
		left: 50%;
		transform: translateX(-50%);
		background: rgba(139, 92, 246, 0.9);
		color: white;
		padding: 4px 14px;
		border-radius: 20px;
		font-size: 0.75rem;
		font-weight: 600;
		z-index: 15;
		box-shadow: 0 4px 12px rgba(139, 92, 246, 0.4);
	}

	.safe-area-action {
		position: absolute;
		inset: 5%;
		border: 1px dashed rgba(255, 255, 255, 0.25);
		pointer-events: none;
		z-index: 8;
	}

	.safe-area-title {
		position: absolute;
		inset: 10%;
		border: 1px solid rgba(255, 255, 255, 0.35);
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
		border: 1px dashed rgba(56, 189, 248, 0.4);
		pointer-events: none;
		z-index: 8;
	}
</style>
