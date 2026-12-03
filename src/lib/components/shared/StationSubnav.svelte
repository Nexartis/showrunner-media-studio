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
		padding: 0.375rem 1.25rem;
		min-height: 40px;
		background: var(--color-surface-sunken);
		border-bottom: 1px solid var(--color-border-subtle);
		flex-wrap: wrap;
		flex-shrink: 0;
	}
	.station-subnav-tabs {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		padding: 2px;
		border-radius: var(--radius-lg);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		flex-wrap: wrap;
	}
	.station-subnav-tabs button {
		padding: 0.3rem 0.72rem;
		border-radius: var(--radius-md);
		border: 1px solid transparent;
		background: transparent;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		letter-spacing: var(--tracking-normal);
		cursor: pointer;
		transition:
			background-color var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard);
	}
	.station-subnav-tabs button:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}
	.station-subnav-tabs button.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		font-weight: var(--weight-semibold);
	}
	.station-subnav-tabs button:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: 1px;
	}
	.station-subnav-actions {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		flex-wrap: wrap;
	}
</style>
