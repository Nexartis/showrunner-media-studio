<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type { Snippet } from 'svelte';

	export interface StationSubnavTab {
		id: string;
		label: string;
		badge?: string | number;
	}

	interface Props {
		label: string;
		tabs: readonly StationSubnavTab[];
		activeId: string;
		onSelect: (id: string) => void;
		actions?: Snippet;
	}

	let { label, tabs, activeId, onSelect, actions }: Props = $props();
	let tablistEl = $state<HTMLDivElement | null>(null);

	function handleTabKeydown(event: KeyboardEvent, index: number): void {
		if (!tabs.length) return;
		let nextIndex: number | null = null;
		if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
		else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
		else if (event.key === 'Home') nextIndex = 0;
		else if (event.key === 'End') nextIndex = tabs.length - 1;
		if (nextIndex === null) return;
		event.preventDefault();
		event.stopPropagation();
		const target = tabs[nextIndex];
		if (!target) return;
		onSelect(target.id);
		const buttons = tablistEl?.querySelectorAll<HTMLButtonElement>('button[role="tab"]');
		buttons?.[nextIndex]?.focus();
	}
</script>

<header class="station-subnav-bar">
	<div
		bind:this={tablistEl}
		class="station-subnav-tabs"
		role="tablist"
		aria-label={label}
		aria-orientation="horizontal"
	>
		{#each tabs as tab, index (tab.id)}
			<button
				type="button"
				role="tab"
				tabindex={activeId === tab.id ? 0 : -1}
				aria-selected={activeId === tab.id}
				class:active={activeId === tab.id}
				onclick={() => onSelect(tab.id)}
				onkeydown={(e) => handleTabKeydown(e, index)}
			>
				<span>{tab.label}</span>
				{#if tab.badge !== undefined && tab.badge !== ''}
					<span class="subnav-badge">{tab.badge}</span>
				{/if}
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
		gap: 0.5rem;
		padding: 0.25rem 0.75rem;
		min-height: var(--shell-subnav-height, 38px);
		background: var(--color-surface-bg);
		border-bottom: 1px solid var(--color-border-subtle);
		flex-wrap: wrap;
		flex-shrink: 0;
	}
	.station-subnav-tabs {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		padding: 2px;
		max-width: 100%;
		overflow-x: auto;
		scrollbar-width: none;
		border-radius: var(--radius-lg);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
	}
	.station-subnav-tabs::-webkit-scrollbar {
		display: none;
	}
	.station-subnav-tabs button {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		white-space: nowrap;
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
	.subnav-badge {
		padding: 0.05rem 0.35rem;
		border-radius: var(--radius-full);
		background: var(--color-surface-overlay);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		font-variant-numeric: tabular-nums;
	}
	.station-subnav-tabs button.active .subnav-badge {
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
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
