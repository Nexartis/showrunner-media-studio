<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<!-- Copyright (c) 2026 Nexartis, LLC. All rights reserved. -->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import {
		UI_DENSITY_PRESETS,
		UI_FONT_SCALES,
		studioLayout,
		type CompilerMonitorMode
	} from '$lib/studio/workspace-preferences.svelte';

	interface Props {
		showCompilerPanes?: boolean;
	}

	let { showCompilerPanes = true }: Props = $props();

	let open = $state(false);
	let rootEl = $state<HTMLDivElement | null>(null);

	function handleDocumentClick(ev: MouseEvent): void {
		if (!open || !rootEl) return;
		if (!rootEl.contains(ev.target as Node)) {
			open = false;
		}
	}

	function handleDocumentKeydown(ev: KeyboardEvent): void {
		if (open && ev.key === 'Escape') {
			ev.preventDefault();
			ev.stopPropagation();
			open = false;
		}
	}

	onMount(() => {
		document.addEventListener('mousedown', handleDocumentClick);
		document.addEventListener('keydown', handleDocumentKeydown, true);
	});

	onDestroy(() => {
		if (typeof document !== 'undefined') {
			document.removeEventListener('mousedown', handleDocumentClick);
			document.removeEventListener('keydown', handleDocumentKeydown, true);
		}
	});

	const activePresetLabel = $derived(
		UI_DENSITY_PRESETS.find((p) => p.id === studioLayout.preset)?.shortLabel ?? 'Studio'
	);

	function setMonitorMode(mode: CompilerMonitorMode): void {
		studioLayout.patchCompiler({
			monitorMode: mode,
			...(mode === 'theater' && studioLayout.compiler.monitorHeight < 340
				? { monitorHeight: 380 }
				: {}),
			...(mode === 'standard' && studioLayout.compiler.monitorHeight > 320
				? { monitorHeight: 220 }
				: {})
		});
	}
</script>

<div class="layout-pop-root" bind:this={rootEl}>
	<button
		type="button"
		class="btn-ghost layout-trigger"
		class:focus-on={studioLayout.focusMode}
		aria-expanded={open}
		aria-haspopup="dialog"
		data-testid="compiler-layout-trigger"
		onclick={() => (open = !open)}
		title="Layout presets, font scale, and hide/expand panels (⇧⌘F for Focus Mode)"
	>
		<StudioIcon name="sliders" size={13} />
		<span>{activePresetLabel}</span>
	</button>

	{#if open}
		<div
			class="layout-popover"
			role="dialog"
			aria-label="Workspace layout and display preferences"
			data-testid="compiler-layout-popover"
		>
			<div class="pop-section">
				<div class="pop-head">
					<span class="pop-label">Workspace Preset</span>
					<kbd class="pop-kbd">⇧⌘F Focus</kbd>
				</div>
				<div class="preset-grid" role="group" aria-label="Layout density presets">
					{#each UI_DENSITY_PRESETS as preset (preset.id)}
						<button
							type="button"
							class="preset-btn"
							class:active={studioLayout.preset === preset.id}
							aria-pressed={studioLayout.preset === preset.id}
							data-testid={`layout-preset-${preset.id}`}
							title={preset.hint}
							onclick={() => studioLayout.applyPreset(preset.id)}
						>
							{preset.label}
						</button>
					{/each}
				</div>
			</div>

			<div class="pop-section">
				<div class="pop-head">
					<span class="pop-label">Font Scale</span>
					<kbd class="pop-kbd">⌥- / ⌥=</kbd>
				</div>
				<div class="scale-row" role="group" aria-label="Interface font scale">
					{#each UI_FONT_SCALES as scale (scale.value)}
						<button
							type="button"
							class="scale-btn"
							class:active={studioLayout.uiScale === scale.value}
							aria-pressed={studioLayout.uiScale === scale.value}
							data-testid={`layout-scale-${Math.round(scale.value * 100)}`}
							onclick={() => studioLayout.setScale(scale.value)}
						>
							{scale.label}
						</button>
					{/each}
				</div>
			</div>

			{#if showCompilerPanes}
				<div class="pop-section">
					<div class="pop-head">
						<span class="pop-label">Preview Monitor</span>
						<kbd class="pop-kbd">V</kbd>
					</div>
					<div class="scale-row" role="group" aria-label="Preview monitor size">
						<button
							type="button"
							class="scale-btn"
							class:active={studioLayout.compiler.monitorMode === 'mini'}
							onclick={() => setMonitorMode('mini')}
						>
							Mini Bar
						</button>
						<button
							type="button"
							class="scale-btn"
							class:active={studioLayout.compiler.monitorMode === 'standard'}
							onclick={() => setMonitorMode('standard')}
						>
							Standard
						</button>
						<button
							type="button"
							class="scale-btn"
							class:active={studioLayout.compiler.monitorMode === 'theater'}
							onclick={() => setMonitorMode('theater')}
						>
							Theater
						</button>
					</div>
				</div>

				<div class="pop-section">
					<span class="pop-label">Panels &amp; Context</span>
					<div class="toggle-list">
						<label class="toggle-row">
							<input
								type="checkbox"
								checked={studioLayout.compiler.catalogOpen}
								onchange={(e) =>
									studioLayout.patchCompiler({ catalogOpen: e.currentTarget.checked })}
							/>
							<span class="toggle-name">Media Library Rail</span>
							<kbd class="pop-kbd">⌘B</kbd>
						</label>
						<label class="toggle-row">
							<input
								type="checkbox"
								checked={studioLayout.compiler.scrubberOpen}
								onchange={(e) =>
									studioLayout.patchCompiler({ scrubberOpen: e.currentTarget.checked })}
							/>
							<span class="toggle-name">Timeline Scrubber</span>
							<kbd class="pop-kbd">T</kbd>
						</label>
						<label class="toggle-row">
							<input
								type="checkbox"
								checked={studioLayout.compiler.nightOpen}
								onchange={(e) => studioLayout.patchCompiler({ nightOpen: e.currentTarget.checked })}
							/>
							<span class="toggle-name">Night Lineup Strip</span>
							<kbd class="pop-kbd">⇧N</kbd>
						</label>
						<label class="toggle-row">
							<input
								type="checkbox"
								checked={studioLayout.compiler.insightsVisible}
								onchange={(e) =>
									studioLayout.patchCompiler({ insightsVisible: e.currentTarget.checked })}
							/>
							<span class="toggle-name">Insights Pulse Strip</span>
							<kbd class="pop-kbd">I</kbd>
						</label>
						<label class="toggle-row">
							<input
								type="checkbox"
								checked={studioLayout.compiler.showAllBoundaries}
								onchange={(e) =>
									studioLayout.patchCompiler({ showAllBoundaries: e.currentTarget.checked })}
							/>
							<span class="toggle-name">All Transition Rows</span>
						</label>
						<label class="toggle-row">
							<input
								type="checkbox"
								checked={studioLayout.compiler.showCueRationales}
								onchange={(e) =>
									studioLayout.patchCompiler({ showCueRationales: e.currentTarget.checked })}
							/>
							<span class="toggle-name">Concept Cue Notes</span>
						</label>
					</div>
				</div>
			{/if}

			<div class="pop-foot">
				<button type="button" class="reset-btn" onclick={() => studioLayout.reset()}>
					Reset defaults
				</button>
			</div>
		</div>
	{/if}
</div>

<style>
	.layout-pop-root {
		position: relative;
		display: inline-flex;
	}

	.layout-trigger {
		height: var(--density-control-h);
		padding: 0 var(--space-2);
		gap: var(--space-1);
		font-size: var(--text-xs);
	}

	.layout-trigger.focus-on {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}

	.layout-popover {
		position: absolute;
		top: calc(100% + var(--space-2));
		right: 0;
		z-index: var(--z-popover);
		width: 288px;
		padding: var(--space-3);
		border-radius: var(--radius-xl);
		background: var(--color-surface-glass-strong);
		border: 1px solid var(--color-border-strong);
		box-shadow: var(--shadow-dock);
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.pop-section {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.pop-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
	}

	.pop-label {
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wider);
		color: var(--color-text-muted);
	}

	.pop-kbd {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-sm);
		padding: 0 var(--space-1);
		line-height: var(--leading-normal);
	}

	.preset-grid {
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		gap: var(--space-1);
	}

	.scale-row {
		display: flex;
		gap: var(--space-1);
	}

	.preset-btn,
	.scale-btn {
		flex: 1;
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-inset);
		color: var(--color-text-secondary);
		font-size: var(--text-caption);
		font-weight: var(--weight-medium);
		cursor: pointer;
		text-align: center;
		white-space: nowrap;
		transition:
			background var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard);
	}

	.preset-btn:hover,
	.scale-btn:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.preset-btn.active,
	.scale-btn.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		font-weight: var(--weight-semibold);
	}

	.toggle-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.toggle-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-md);
		cursor: pointer;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.toggle-row:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.toggle-row input {
		accent-color: var(--color-accent-interactive);
		margin: 0;
	}

	.toggle-name {
		flex: 1;
	}

	.pop-foot {
		display: flex;
		justify-content: flex-end;
		padding-top: var(--space-2);
		border-top: 1px solid var(--color-border-subtle);
	}

	.reset-btn {
		background: transparent;
		border: none;
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-sm);
		font-size: var(--text-caption);
		color: var(--color-text-muted);
		cursor: pointer;
	}

	.reset-btn:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}
</style>
