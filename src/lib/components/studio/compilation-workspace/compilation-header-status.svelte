<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { Button } from '$lib/components/ui';

	interface Props {
		currentTimeLabel: string;
		totalDurationLabel: string;
		isCopilotOpen: boolean;
		isRendering: boolean;
		loadedDraft: boolean;
		hasTimeline: boolean;
		onToggleCopilot: () => void;
		onPrimaryAction: () => void;
		onOpenExport: () => void;
	}

	let {
		currentTimeLabel,
		totalDurationLabel,
		isCopilotOpen,
		isRendering,
		loadedDraft,
		hasTimeline,
		onToggleCopilot,
		onPrimaryAction,
		onOpenExport
	}: Props = $props();
</script>

<div class="header-status">
	<div class="timecode-display mono">
		<span class="current">{currentTimeLabel}</span>
		<span class="separator">/</span>
		<span class="total">{totalDurationLabel}</span>
	</div>
	<Button
		variant="ghost"
		aria-pressed={isCopilotOpen}
		size="sm"
		onclick={onToggleCopilot}
		title="Toggle the Director draft assistant"
	>
		<span>Director</span>
	</Button>
	{#if loadedDraft || hasTimeline}
		<Button variant="primary" size="sm" onclick={onPrimaryAction} disabled={isRendering}>
			<span
				>{isRendering ? 'Rendering…' : loadedDraft ? 'Final review' : 'Render explicit demo'}</span
			>
		</Button>
	{/if}
	{#if !loadedDraft && hasTimeline}<Button variant="ghost" size="sm" onclick={onOpenExport}>
			<span>Plan JSON</span>
		</Button>{/if}
</div>

<style>
	.header-status {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.timecode-display {
		font-family: var(--font-mono);
		font-size: 0.95rem;
		font-weight: 600;
		background: var(--color-surface-card);
		padding: 5px 10px;
		border-radius: 6px;
		border: 1px solid var(--color-surface-overlay);
	}

	.current {
		color: var(--color-accent-interactive);
	}

	.separator {
		color: var(--color-text-faint);
		margin: 0 4px;
	}

	.total {
		color: var(--color-text-muted);
	}
</style>
