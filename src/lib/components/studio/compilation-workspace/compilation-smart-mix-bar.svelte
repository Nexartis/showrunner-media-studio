<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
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
			title="8s cuts, dynamic transitions, coral bug, -14dB ducking"
		>
			📻 Broadcast Prime
		</button>
		<button
			type="button"
			class="smart-btn"
			class:active={activeSmartMode === 'fast-teaser'}
			onclick={() => onApply('fast-teaser')}
			title="5.5s high-energy teaser cuts, cyan typography, gold badges"
		>
			⚡ Fast Teaser
		</button>
		<button
			type="button"
			class="smart-btn"
			class:active={activeSmartMode === 'ambient-flow'}
			onclick={() => onApply('ambient-flow')}
			title="12s extended cuts, soft dissolves, bottom vignette"
		>
			🌊 Ambient Flow
		</button>
		<button
			type="button"
			class="smart-btn"
			class:active={activeSmartMode === 'premiere-showcase'}
			onclick={() => onApply('premiere-showcase')}
			title="8s creator spotlight with World Premiere gold badges"
		>
			🏆 Premiere Showcase
		</button>
	</div>
	<div class="smart-actions">
		<button type="button" class="action-pill" onclick={onShuffle} title="Shuffle sequence order">
			🎲 Shuffle
		</button>
		<button
			type="button"
			class="action-pill"
			onclick={onAutoChoreograph}
			title="Auto-choreograph transitions"
		>
			✨ Auto-Transitions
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
		background: transparent;
		border: 1px solid transparent;
		color: var(--color-text-secondary);
		font-size: 0.75rem;
		font-weight: 600;
		padding: 4px 10px;
		border-radius: 16px;
		cursor: pointer;
		transition: all 0.15s ease;
	}

	.smart-btn:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.smart-btn.active {
		background: var(--color-accent-interactive);
		color: var(--color-surface-bg);
		font-weight: 700;
		box-shadow: 0 0 10px rgba(56, 189, 248, 0.4);
	}

	.smart-actions {
		display: flex;
		gap: 4px;
		border-left: 1px solid var(--color-surface-overlay);
		padding-left: 8px;
	}

	.action-pill {
		background: var(--color-surface-overlay);
		border: 1px solid var(--color-border-strong);
		color: var(--color-text-secondary);
		font-size: 0.72rem;
		font-weight: 600;
		padding: 3px 8px;
		border-radius: 12px;
		cursor: pointer;
		transition: all 0.15s ease;
	}

	.action-pill:hover {
		background: var(--color-border-strong);
		color: var(--color-text-primary);
	}
</style>
