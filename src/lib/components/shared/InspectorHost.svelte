<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type { Snippet } from 'svelte';

	interface InspectorTab {
		id: string;
		label: string;
	}

	interface Props {
		tabs: InspectorTab[];
		active: string;
		onSelect: (id: string) => void;
		panel?: Snippet<[string]>;
	}

	let { tabs, active, onSelect, panel }: Props = $props();

	const uid = $props.id();

	function handleKeydown(event: KeyboardEvent, index: number): void {
		if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
		const last = tabs.length - 1;
		if (last < 0) return;
		event.preventDefault();
		let nextIndex = index;
		if (event.key === 'ArrowRight') nextIndex = index >= last ? 0 : index + 1;
		else if (event.key === 'ArrowLeft') nextIndex = index <= 0 ? last : index - 1;
		else if (event.key === 'Home') nextIndex = 0;
		else if (event.key === 'End') nextIndex = last;
		const next = tabs[nextIndex];
		if (!next) return;
		onSelect(next.id);
		const buttons = (
			event.currentTarget as HTMLElement
		).parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
		buttons?.[nextIndex]?.focus();
	}
</script>

<div class="inspector-host">
	<div class="inspector-tabs" role="tablist" aria-label="Inspector" aria-orientation="horizontal">
		{#each tabs as tab, index (tab.id)}
			<button
				type="button"
				role="tab"
				id="{uid}-tab-{tab.id}"
				aria-controls="{uid}-panel-{tab.id}"
				aria-selected={tab.id === active}
				tabindex={tab.id === active ? 0 : -1}
				class:active={tab.id === active}
				onclick={() => onSelect(tab.id)}
				onkeydown={(event) => handleKeydown(event, index)}
			>
				{tab.label}
			</button>
		{/each}
	</div>

	<div
		class="inspector-panel"
		role="tabpanel"
		id="{uid}-panel-{active}"
		aria-labelledby="{uid}-tab-{active}"
	>
		{@render panel?.(active)}
	</div>
</div>

<style>
	.inspector-host {
		display: flex;
		flex-direction: column;
		width: 100%;
		min-width: 0;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		overflow: hidden;
	}

	.inspector-tabs {
		display: flex;
		border-bottom: 1px solid var(--color-border-subtle);
		background: var(--color-surface-inset);
	}

	.inspector-tabs button {
		flex: 1;
		padding: 10px 6px;
		background: transparent;
		border: 0;
		border-bottom: 2px solid transparent;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		transition:
			color 0.15s,
			background-color 0.15s,
			border-color 0.15s;
	}

	.inspector-tabs button:hover {
		color: var(--color-text-primary);
	}

	.inspector-tabs button:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: calc(0px - var(--focus-ring-offset));
	}

	.inspector-tabs button.active {
		color: var(--color-accent-interactive);
		border-bottom-color: var(--color-accent-interactive);
		background: var(--color-surface-card);
	}

	.inspector-panel {
		padding: 12px;
		color: var(--color-text-primary);
		font-size: var(--text-sm);
	}
</style>
