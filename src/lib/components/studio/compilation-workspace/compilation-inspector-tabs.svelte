<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	type ActiveLayer = 'V4' | 'V3' | 'V2' | 'V1' | 'A2';

	interface Props {
		activeLayer: ActiveLayer;
	}

	let { activeLayer = $bindable() }: Props = $props();
</script>

<div class="inspector-tabs">
	<button
		class:active={activeLayer === 'V3'}
		aria-pressed={activeLayer === 'V3'}
		onclick={() => (activeLayer = 'V3')}>Credits</button
	>
	<button
		class:active={activeLayer === 'V4'}
		aria-pressed={activeLayer === 'V4'}
		onclick={() => (activeLayer = 'V4')}>Branding</button
	>
	<button
		class:active={activeLayer === 'A2'}
		aria-pressed={activeLayer === 'A2'}
		onclick={() => (activeLayer = 'A2')}>Audio</button
	>
	<button
		class:active={activeLayer === 'V1'}
		aria-pressed={activeLayer === 'V1'}
		onclick={() => (activeLayer = 'V1')}>Output</button
	>
</div>

<style>
	.inspector-tabs {
		display: flex;
		border-bottom: 1px solid var(--color-surface-overlay);
		background: var(--color-surface-card);
	}

	.inspector-tabs button {
		flex: 1;
		background: transparent;
		border: none;
		color: var(--color-text-muted);
		padding: 10px 4px;
		font-size: 0.75rem;
		font-weight: 600;
		cursor: pointer;
		border-bottom: 2px solid transparent;
		transition: all 0.15s;
	}

	.inspector-tabs button:hover {
		color: var(--color-text-primary);
	}

	.inspector-tabs button.active {
		color: var(--color-accent-interactive);
		border-bottom-color: var(--color-accent-interactive);
		background: var(--color-surface-inset);
	}
</style>
