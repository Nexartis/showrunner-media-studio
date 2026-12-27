<!-- SPDX-License-Identifier: MIT -->
<!-- Copyright (c) 2026 Nexartis, LLC. All rights reserved. -->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import { getStudioShellHeaderContext } from '$lib/studio/shell-header-context';

	export interface WorkspaceHeaderTab {
		id: string;
		label: string;
		badge?: string | number;
		tone?: 'default' | 'warn' | 'ok';
		testId?: string;
	}

	interface Props {
		/** Accessible label for the station sub-view tablist (or header region). */
		label: string;
		/** Optional station title when a station has no sub-view tabs. */
		title?: string;
		/** Segmented sub-view tabs rendered in Zone 1 (Left). */
		tabs?: readonly WorkspaceHeaderTab[];
		/** Currently active tab id. */
		activeId?: string;
		/** Callback when a tab is selected. */
		onSelect?: (id: string) => void;
		/** Optional Zone 2 (Center) context slot — e.g., ShowContextPicker or progress pill. */
		center?: Snippet;
		/** Optional Zone 3 (Right) station actions slot (rendered before | Co-Drive). */
		actions?: Snippet;
		/** Hide the global Co-Drive button (defaults to false; shown whenever shell context supports it). */
		hideCodrive?: boolean;
	}

	let {
		label,
		title,
		tabs = [],
		activeId = '',
		onSelect,
		center,
		actions,
		hideCodrive = false
	}: Props = $props();

	const shellCtx = getStudioShellHeaderContext();

	let tablistEl = $state<HTMLDivElement | null>(null);

	function handleTabKeydown(event: KeyboardEvent, index: number): void {
		if (!tabs.length || !onSelect) return;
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
		// Switching tabs can query the network or scan a mounted volume.
		// Move focus first. Native button activation handles Enter and Space.
		const buttons = tablistEl?.querySelectorAll<HTMLButtonElement>('button[role="tab"]');
		buttons?.[nextIndex]?.focus({ preventScroll: true });
		buttons?.[nextIndex]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	}

	$effect(() => {
		const id = activeId;
		const list = tablistEl;
		if (!list || !id) return;
		const frame = requestAnimationFrame(() =>
			list
				.querySelector('[aria-selected="true"]')
				?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
		);
		return () => cancelAnimationFrame(frame);
	});
	const showCodrive = $derived(!hideCodrive && Boolean(shellCtx?.codriveAvailable));
	const codriveOpen = $derived(Boolean(shellCtx?.codriveOpen));
	const codriveAgentConnected = $derived(Boolean(shellCtx?.codriveAgentConnected));
	const codrivePendingPrompts = $derived(shellCtx?.codrivePendingPrompts ?? 0);
	const codrivePendingLabel = $derived(
		codrivePendingPrompts > 9 ? '9+' : String(codrivePendingPrompts)
	);
	const codriveAriaLabel = $derived(
		codrivePendingPrompts > 0
			? `Co-Drive (${codrivePendingPrompts} pending ${codrivePendingPrompts === 1 ? 'prompt' : 'prompts'})`
			: codriveOpen
				? 'Close Co-Drive'
				: 'Open Co-Drive'
	);
	const codriveTitle = $derived(
		codrivePendingPrompts > 0
			? `Co-Drive — ${codrivePendingPrompts} pending approval ${codrivePendingPrompts === 1 ? 'prompt' : 'prompts'} (⌘.)`
			: codriveOpen
				? 'Close Co-Drive Agent Rail (⌘.)'
				: codriveAgentConnected
					? 'Open Co-Drive Agent Rail — agent live (⌘.)'
					: 'Open Co-Drive Agent Rail (⌘.)'
	);
</script>

<header class="workspace-header" aria-label={label}>
	<!-- Zone 1 (Left): Station Title or Segmented Sub-View Tabs -->
	<div class="wh-left">
		{#if tabs.length > 0 && onSelect}
			<div
				bind:this={tablistEl}
				class="wh-tabs"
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
						class="wh-tab"
						class:active={activeId === tab.id}
						data-testid={tab.testId}
						onclick={() => onSelect(tab.id)}
						onkeydown={(e) => handleTabKeydown(e, index)}
					>
						<span class="wh-tab-label">{tab.label}</span>
						{#if tab.badge !== undefined && tab.badge !== '' && tab.badge !== 0}
							<span
								class="wh-tab-badge"
								class:warn={tab.tone === 'warn'}
								class:ok={tab.tone === 'ok'}
							>
								{tab.badge}
							</span>
						{/if}
					</button>
				{/each}
			</div>
		{:else if title}
			<h1 class="wh-title">{title}</h1>
		{/if}
	</div>

	<!-- Zone 2 (Center, optional): Contextual Show Picker / Station Summary -->
	{#if center}
		<div class="wh-center">
			{@render center()}
		</div>
	{/if}

	<!-- Zone 3 (Right): Concise Station Actions + Hairline + Single Global Co-Drive Toggle -->
	<div class="wh-right">
		{#if actions}
			<div class="wh-actions">
				{@render actions()}
			</div>
		{/if}

		{#if showCodrive}
			{#if actions}
				<span class="wh-sep" aria-hidden="true"></span>
			{/if}
			<button
				type="button"
				class="wh-codrive-btn"
				class:active={codriveOpen}
				class:live={codriveAgentConnected}
				class:has-pending={codrivePendingPrompts > 0}
				data-testid="dock-codrive-button"
				data-oaei-target="dock-codrive-trigger"
				aria-label={codriveAriaLabel}
				aria-pressed={codriveOpen}
				title={codriveTitle}
				onclick={() => shellCtx?.onToggleCodrive()}
			>
				<StudioIcon name="sparkles" size={14} />
				<span class="wh-codrive-label">Co-Drive</span>
				{#if codrivePendingPrompts > 0}
					<span
						class="wh-codrive-badge"
						data-testid="dock-codrive-pending-badge"
						aria-hidden="true"
					>
						{codrivePendingLabel}
					</span>
				{:else if codriveAgentConnected}
					<span class="wh-codrive-dot" aria-hidden="true"></span>
				{/if}
			</button>
		{/if}
	</div>
</header>

<style>
	.workspace-header {
		container-type: inline-size;
		container-name: workspace-header;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		height: var(--shell-topbar-height, 44px);
		min-height: var(--shell-topbar-height, 44px);
		padding: 0 var(--space-4);
		background: var(--color-surface-bg);
		border-bottom: 1px solid var(--color-border-subtle);
		flex-shrink: 0;
		z-index: var(--z-chrome);
		min-width: 0;
		overflow: visible;
	}

	.wh-left {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
		flex: 0 1 auto;
	}

	.wh-title {
		margin: 0;
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
		color: var(--color-text-primary);
		letter-spacing: var(--tracking-tight);
		white-space: nowrap;
	}

	.wh-tabs {
		scroll-padding-inline: 6px;
		display: inline-flex;
		align-items: center;
		gap: 2px;
		padding: 2px;
		border-radius: var(--radius-lg);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		overflow-x: auto;
		scrollbar-width: none;
		max-width: 100%;
	}

	.wh-tabs::-webkit-scrollbar {
		display: none;
	}

	.wh-tab {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		white-space: nowrap;
		height: 30px;
		padding: 0 var(--space-3);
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

	.wh-tab:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.wh-tab.active {
		position: relative;
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		font-weight: var(--weight-semibold);
	}

	.wh-tab.active::after {
		content: '';
		position: absolute;
		bottom: 0;
		left: 18%;
		right: 18%;
		height: 2px;
		background: currentColor;
		border-radius: var(--radius-full);
	}
	.wh-tab:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: -2px;
	}

	.wh-tab-badge {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 16px;
		height: 16px;
		padding: 0 5px;
		border-radius: var(--radius-full);
		background: var(--color-surface-overlay);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		font-variant-numeric: tabular-nums;
		line-height: 1;
	}

	.wh-tab.active .wh-tab-badge {
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
	}

	.wh-tab-badge.warn {
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}

	.wh-tab-badge.ok {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}

	.wh-center {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: var(--space-2);
		flex: 1 1 auto;
		min-width: 0;
	}

	.wh-right {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: var(--space-2);
		flex: 0 0 auto;
		min-width: 0;
	}

	.wh-actions {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
	}

	.wh-sep {
		width: 1px;
		height: 18px;
		background: var(--color-border-subtle);
		flex-shrink: 0;
	}

	/* ── Global Co-Drive Trigger (Single Source of Truth) ─────────────────── */
	.wh-codrive-btn {
		position: relative;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		height: 28px;
		padding: 0 10px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		white-space: nowrap;
		flex-shrink: 0;
		transition:
			background-color var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard);
	}

	.wh-codrive-btn:hover {
		background: var(--color-surface-overlay);
		border-color: var(--color-border-strong);
		color: var(--color-text-primary);
	}

	.wh-codrive-btn.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}

	.wh-codrive-btn.has-pending {
		border-color: var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}

	.wh-codrive-dot {
		width: 6px;
		height: 6px;
		border-radius: var(--radius-full);
		background: var(--color-status-ok);
		flex-shrink: 0;
	}

	.wh-codrive-badge {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 16px;
		height: 16px;
		padding: 0 4px;
		border-radius: var(--radius-full);
		background: var(--color-status-warn);
		color: var(--color-text-inverse);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		font-variant-numeric: tabular-nums;
		line-height: 1;
	}

	/* ── Unified Header Action Primitives (consumed by all 6 stations) ───── */
	.workspace-header :global(.wh-btn),
	.workspace-header :global(.wh-btn-primary),
	.workspace-header :global(.wh-pill),
	.workspace-header :global(.wh-icon-btn) {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		height: 28px;
		padding: 0 10px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		white-space: nowrap;
		cursor: pointer;
		transition:
			background-color var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard);
	}

	.workspace-header :global(.wh-icon-btn) {
		width: 28px;
		padding: 0;
	}

	.workspace-header :global(.wh-btn:hover:not(:disabled)),
	.workspace-header :global(.wh-pill:hover:not(:disabled)),
	.workspace-header :global(.wh-icon-btn:hover:not(:disabled)) {
		background: var(--color-surface-overlay);
		border-color: var(--color-border-strong);
		color: var(--color-text-primary);
	}

	.workspace-header :global(.wh-btn.active),
	.workspace-header :global(.wh-pill.active),
	.workspace-header :global(.wh-icon-btn.active) {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}

	.workspace-header :global(.wh-btn-primary) {
		background: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		font-weight: var(--weight-semibold);
	}

	.workspace-header :global(.wh-btn-primary:hover:not(:disabled)) {
		filter: brightness(1.08);
	}

	.workspace-header :global(.wh-btn:disabled),
	.workspace-header :global(.wh-btn-primary:disabled),
	.workspace-header :global(.wh-icon-btn:disabled) {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.workspace-header :global(.wh-select) {
		height: 28px;
		padding: 0 10px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		flex: 0 1 220px;
		max-width: 220px;
		min-width: 110px;
		overflow: hidden;
		text-overflow: ellipsis;
		cursor: pointer;
	}

	.workspace-header :global(.wh-select:hover) {
		border-color: var(--color-border-strong);
	}

	.workspace-header :global(.wh-meta-pill) {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		height: 26px;
		padding: 0 10px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-muted);
		font-size: var(--text-caption);
		font-weight: var(--weight-medium);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}

	@container workspace-header (max-width: 1140px) {
		.workspace-header {
			padding: 0 var(--space-3);
			gap: var(--space-2);
		}
		.wh-tab {
			padding: 0 var(--space-2);
		}
		.wh-codrive-label {
			display: none;
		}
		.wh-codrive-btn {
			padding: 0 8px;
		}
		.workspace-header :global(.wh-label-opt) {
			display: none;
		}
	}

	@container workspace-header (max-width: 920px) {
		.workspace-header :global(.wh-center-opt) {
			display: none;
		}
	}

	@media (max-width: 760px) {
		.workspace-header {
			height: auto;
			flex-wrap: wrap;
			gap: var(--space-2);
			padding: var(--space-2);
		}
		.wh-left,
		.wh-center,
		.wh-right {
			max-width: 100%;
		}
		.wh-left {
			flex: 1 1 100%;
		}
		.wh-center {
			flex: 0 1 auto;
		}
		.wh-actions {
			flex-wrap: wrap;
			gap: var(--space-1);
		}
		.wh-right {
			flex: 1 1 auto;
			justify-content: space-between;
		}
	}

	@media (forced-colors: active) {
		.wh-tab.active {
			border: 2px solid ButtonText;
		}
		.wh-tab:focus-visible {
			outline: 2px dashed Highlight;
			outline-offset: -4px;
		}
	}
	@media print {
		.workspace-header {
			display: none !important;
		}
	}
</style>
