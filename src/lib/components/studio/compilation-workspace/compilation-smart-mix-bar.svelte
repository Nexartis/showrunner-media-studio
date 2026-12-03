<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';

	type SmartMixMode = 'broadcast-prime' | 'fast-teaser' | 'ambient-flow' | 'premiere-showcase';

	interface Props {
		activeSmartMode: SmartMixMode;
		onApply: (mode: SmartMixMode) => void;
		onShuffle: () => void;
		onAutoChoreograph: () => void;
	}

	let { activeSmartMode, onApply, onShuffle, onAutoChoreograph }: Props = $props();
</script>

<div class="smart-mix-bar">
	<span class="smart-label">1-BUTTON MIX:</span>
	<div class="smart-modes">
		<button
			type="button"
			class="smart-btn"
			class:active={activeSmartMode === 'broadcast-prime'}
			onclick={() => onApply('broadcast-prime')}
			title="8s cuts, dynamic transitions, coral bug"
		>
			<StudioIcon name="radio" size={13} />
			<span>Broadcast Prime</span>
		</button>
		<button
			type="button"
			class="smart-btn"
			class:active={activeSmartMode === 'fast-teaser'}
			onclick={() => onApply('fast-teaser')}
			title="5.5s high-energy teaser cuts with World Premiere badges"
		>
			<StudioIcon name="zap" size={13} />
			<span>Fast Teaser</span>
		</button>
		<button
			type="button"
			class="smart-btn"
			class:active={activeSmartMode === 'ambient-flow'}
			onclick={() => onApply('ambient-flow')}
			title="12s extended cuts, soft dissolves, preview vignette"
		>
			<StudioIcon name="activity" size={13} />
			<span>Ambient Flow</span>
		</button>
		<button
			type="button"
			class="smart-btn"
			class:active={activeSmartMode === 'premiere-showcase'}
			onclick={() => onApply('premiere-showcase')}
			title="8s creator spotlight with World Premiere badges"
		>
			<StudioIcon name="star" size={13} />
			<span>Premiere Showcase</span>
		</button>
	</div>
	<div class="smart-actions">
		<button type="button" class="action-pill" onclick={onShuffle} title="Shuffle sequence order">
			<StudioIcon name="refresh" size={12} />
			<span>Shuffle</span>
		</button>
		<button
			type="button"
			class="action-pill"
			onclick={onAutoChoreograph}
			title="Auto-choreograph transitions"
		>
			<StudioIcon name="sparkles" size={12} />
			<span>Auto-Transitions</span>
		</button>
	</div>
</div>

<style>
	/* 1-Button iPod Smart Mix Bar */
	.smart-mix-bar {
		display: flex;
		align-items: center;
		gap: 8px;
		background: var(--color-surface-card);
		padding: 4px 10px;
		border-radius: 24px;
		border: 1px solid var(--color-surface-overlay);
	}

	.smart-label {
		font-family: var(--font-mono);
		font-size: 0.68rem;
		font-weight: 700;
		color: var(--color-accent-interactive);
		letter-spacing: 0.05em;
	}

	.smart-modes {
		display: flex;
		gap: 4px;
	}

	.smart-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		background: transparent;
		border: 1px solid transparent;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		padding: 4px 10px;
		border-radius: var(--radius-full);
		cursor: pointer;
		transition: all var(--duration-fast) var(--ease-standard);
	}

	.smart-btn:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.smart-btn.active {
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		font-weight: var(--weight-bold);
		box-shadow: var(--shadow-glow-interactive);
	}

	.smart-actions {
		display: flex;
		gap: 4px;
		border-left: 1px solid var(--color-border-subtle);
		padding-left: 8px;
	}

	.action-pill {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		background: var(--color-surface-overlay);
		border: 1px solid var(--color-border-strong);
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		padding: 3px 9px;
		border-radius: var(--radius-full);
		cursor: pointer;
		transition: all var(--duration-fast) var(--ease-standard);
	}

	.action-pill:hover {
		background: var(--color-border-strong);
		color: var(--color-text-primary);
	}
</style>
