<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type { Snippet } from 'svelte';

	interface DeliveryItem {
		label: string;
		value: string;
	}

	interface Props {
		title: string;
		status: string;
		statusTone?: 'ok' | 'warn' | 'danger' | 'neutral';
		items: DeliveryItem[];
		onPrimary?: () => void;
		primaryLabel?: string;
		disabled?: boolean;
		children?: Snippet;
	}

	let {
		title,
		status,
		statusTone = 'neutral',
		items,
		onPrimary,
		primaryLabel = 'Export',
		disabled = false,
		children
	}: Props = $props();
</script>

<section class="delivery-panel" aria-label={title}>
	<header class="delivery-header">
		<h3 class="delivery-title">{title}</h3>
		{#if status}
			<span class="delivery-status tone-{statusTone}">{status}</span>
		{/if}
	</header>

	{#if items.length > 0}
		<dl class="delivery-items">
			{#each items as item (item.label)}
				<div class="delivery-item">
					<dt>{item.label}</dt>
					<dd>{item.value}</dd>
				</div>
			{/each}
		</dl>
	{/if}

	{#if children}
		<div class="delivery-extra">
			{@render children()}
		</div>
	{/if}

	{#if onPrimary}
		<button type="button" class="delivery-primary" {disabled} onclick={onPrimary}>
			{primaryLabel}
		</button>
	{/if}
</section>

<style>
	.delivery-panel {
		display: flex;
		flex-direction: column;
		gap: 12px;
		width: 100%;
		min-width: 0;
		padding: 14px;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		box-shadow: var(--shadow-sm);
	}

	.delivery-extra {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}

	.delivery-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
	}

	.delivery-title {
		margin: 0;
		color: var(--color-text-primary);
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
	}

	.delivery-status {
		padding: 2px 8px;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-full);
		background: var(--color-surface-inset);
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		letter-spacing: 0.04em;
		text-transform: uppercase;
		white-space: nowrap;
	}

	.delivery-status.tone-ok {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}

	.delivery-status.tone-warn {
		border-color: var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}

	.delivery-status.tone-danger {
		border-color: var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}

	.delivery-items {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin: 0;
	}

	.delivery-item {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 12px;
		padding-bottom: 6px;
		border-bottom: 1px solid var(--color-border-subtle);
	}

	.delivery-item:last-child {
		padding-bottom: 0;
		border-bottom: 0;
	}

	.delivery-item dt {
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}

	.delivery-item dd {
		margin: 0;
		color: var(--color-text-primary);
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		text-align: right;
		overflow-wrap: anywhere;
	}

	.delivery-primary {
		align-self: flex-start;
		padding: 8px 16px;
		border: 1px solid var(--color-accent-interactive-border);
		border-radius: var(--radius-sm);
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		transition:
			background-color 0.15s,
			border-color 0.15s;
	}

	.delivery-primary:hover:not(:disabled) {
		background: var(--color-brand-accent);
	}

	.delivery-primary:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: var(--focus-ring-offset);
	}

	.delivery-primary:disabled {
		cursor: not-allowed;
		opacity: 0.55;
	}
</style>
