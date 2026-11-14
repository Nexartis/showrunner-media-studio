<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';

	interface Props {
		currentTime: number;
		totalDuration: number;
		isPlaying: boolean;
		showSafeAreas: boolean;
		showVerticalGuide: boolean;
		showVignette: boolean;
		autoDucking: boolean;
		onTogglePlay: () => void;
	}

	let {
		currentTime = $bindable(),
		totalDuration,
		isPlaying,
		showSafeAreas = $bindable(),
		showVerticalGuide = $bindable(),
		showVignette = $bindable(),
		autoDucking = $bindable(),
		onTogglePlay
	}: Props = $props();
</script>

<div class="transport-bar">
	<div class="transport-buttons">
		<button
			class="transport-btn"
			onclick={() => (currentTime = Math.max(0, currentTime - 5))}
			title="Rewind 5s"
			aria-label="Rewind 5 seconds"><StudioIcon name="back" /> -5s</button
		>
		<button
			class="transport-btn"
			onclick={() => (currentTime = Math.max(0, currentTime - 1))}
			title="Step back 1s"
			aria-label="Step back 1 second"><StudioIcon name="back" /></button
		>
		<button class="transport-btn play-btn" onclick={onTogglePlay} title="Play/Pause (Space)">
			<StudioIcon name={isPlaying ? 'pause' : 'play'} />
			{isPlaying ? 'Pause' : 'Play'}
		</button>
		<button
			class="transport-btn"
			onclick={() => (currentTime = Math.min(totalDuration, currentTime + 1))}
			title="Step forward 1s"
			aria-label="Step forward 1 second"><StudioIcon name="forward" /></button
		>
		<button
			class="transport-btn"
			onclick={() => (currentTime = Math.min(totalDuration, currentTime + 5))}
			title="Forward 5s"
			aria-label="Forward 5 seconds">+5s <StudioIcon name="forward" /></button
		>
		<button class="transport-btn" onclick={() => (currentTime = 0)} title="Jump to start"
			><StudioIcon name="start" /> Start</button
		>
	</div>

	<details class="preview-options">
		<summary>Preview-only overlays</summary>
		<div class="transport-toggles">
			<label class="toggle-label" title="Toggle SMPTE safe area guides (Hot key: G)">
				<input type="checkbox" bind:checked={showSafeAreas} />
				<span>Safe Areas (G)</span>
			</label>
			<label class="toggle-label" title="Toggle 9:16 vertical crop guide">
				<input type="checkbox" bind:checked={showVerticalGuide} />
				<span>9:16 Shorts</span>
			</label>
			<label
				class="toggle-label"
				title="Preview-only feathered bottom vignette; it is not burned into the master (Hot key: V)"
			>
				<input type="checkbox" bind:checked={showVignette} />
				<span>Vignette · preview (V)</span>
			</label>
			<label
				class="toggle-label"
				title="Preview-only auto-ducking toggle; Final Review owns the render audio values"
			>
				<input type="checkbox" bind:checked={autoDucking} />
				<span>Auto-ducking · preview</span>
			</label>
		</div>
	</details>
</div>

<style>
	.transport-bar {
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 8px 14px;
		background: var(--color-surface-card);
		border-radius: 8px;
		border: 1px solid var(--color-surface-overlay);
		gap: 12px;
	}

	.transport-buttons {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.transport-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 0.25rem;
		background: var(--color-surface-overlay);
		border: 1px solid var(--color-border-strong);
		color: var(--color-text-primary);
		padding: 5px 10px;
		border-radius: 6px;
		cursor: pointer;
		font-size: 0.8rem;
		font-weight: 600;
		transition: background 0.15s;
	}

	.transport-btn:hover {
		background: var(--color-border-strong);
	}

	.transport-btn.play-btn {
		background: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive);
		color: var(--color-surface-bg);
		padding: 5px 14px;
		font-weight: 700;
	}

	.preview-options {
		font-size: var(--text-xs);
		position: relative;
	}

	.preview-options summary {
		min-height: 44px;
		display: flex;
		align-items: center;
		cursor: pointer;
	}

	.preview-options .transport-toggles {
		flex-wrap: wrap;
		padding: 0.5rem;
	}

	.transport-toggles {
		display: flex;
		gap: 12px;
	}

	.toggle-label {
		display: flex;
		align-items: center;
		gap: 5px;
		font-size: 0.75rem;
		color: var(--color-text-muted);
		cursor: pointer;
	}
</style>
