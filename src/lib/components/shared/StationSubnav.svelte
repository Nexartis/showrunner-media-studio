<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type { Snippet } from 'svelte';

	export interface StationSubnavTab {
		id: string;
		label: string;
	}

	interface Props {
		label: string;
		tabs: readonly StationSubnavTab[];
		activeId: string;
		onSelect: (id: string) => void;
		actions?: Snippet;
	}

	let { label, tabs, activeId, onSelect, actions }: Props = $props();
</script>

<header class="station-subnav-bar">
	<div class="station-subnav-tabs" role="tablist" aria-label={label}>
		{#each tabs as tab (tab.id)}
			<button
				type="button"
				role="tab"
				aria-selected={activeId === tab.id}
				class:active={activeId === tab.id}
				onclick={() => onSelect(tab.id)}
			>
				{tab.label}
			</button>
		{/each}
	</div>
	{#if actions}
		<div class="station-subnav-actions">
			{@render actions()}
		</div>
	{/if}
</header>

<style>
	.station-subnav-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		padding: 0.5rem 1rem;
		background: var(--color-surface-card);
		border-bottom: 1px solid var(--color-border-subtle);
		flex-wrap: wrap;
		flex-shrink: 0;
	}
	.station-subnav-tabs {
		display: flex;
		align-items: center;
		gap: 0.35rem;
		flex-wrap: wrap;
	}
	.station-subnav-tabs button {
		padding: 0.38rem 0.78rem;
		border-radius: var(--radius-md);
		border: 1px solid transparent;
		background: transparent;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		cursor: pointer;
		transition:
			background-color var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard);
	}
	.station-subnav-tabs button:hover {
		background: var(--color-surface-raised);
		color: var(--color-text-primary);
	}
	.station-subnav-tabs button.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}
	.station-subnav-tabs button:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: var(--focus-ring-offset);
	}
	.station-subnav-actions {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		flex-wrap: wrap;
	}
</style>
