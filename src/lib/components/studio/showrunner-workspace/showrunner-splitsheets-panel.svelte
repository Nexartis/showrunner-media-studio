<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import type { SplitSheetCreditItem } from '$lib/showrunner/contracts';

	type ActiveCompilationSplit =
		| {
				status: 'resolved';
				value: {
					allocations: SplitSheetCreditItem[];
					isBalanced: boolean;
					totalPercentage: number;
				};
		  }
		| { status: 'unavailable'; code: string };

	interface Props {
		activeCompilationSplit: ActiveCompilationSplit;
		curatorReservePercent: number;
		splitMode: 'pro-rata' | 'equal';
	}

	let { activeCompilationSplit, curatorReservePercent, splitMode }: Props = $props();
</script>

<section class="panel-section">
	<div class="panel-header-row">
		<h2 class="panel-heading">Compilation Split Sheets</h2>
		<span class="panel-subheading">
			Split allocations for this work. No payout or playout routing is performed by Media Studio.
			Percentages are computed from segment duration ratios; a creator without a bound DID is shown
			as unbound, never minted here.
		</span>
	</div>

	<div class="splitsheet-overview-card">
		<div class="splits-status-banner">
			<div class="banner-left">
				<span class="banner-icon" aria-hidden="true">
					<StudioIcon name="scale" size={20} />
				</span>
				<div>
					<h3 class="banner-title">Compilation Split Allocation</h3>
					<p class="banner-desc">
						{curatorReservePercent}% Showrunner Curator Reserve · {100 - curatorReservePercent}% {splitMode ===
						'pro-rata'
							? 'pro-rata by airtime'
							: 'equal-share'} creator allocation.
					</p>
				</div>
			</div>
			<div class="banner-right">
				{#if activeCompilationSplit.status === 'resolved'}
					<span class="allocation-badge">
						Total: {activeCompilationSplit.value.totalPercentage}% ({activeCompilationSplit.value
							.isBalanced
							? 'BALANCED'
							: 'UNBALANCED'})
					</span>
				{:else}
					<span class="allocation-badge">LOCKED · {activeCompilationSplit.code}</span>
				{/if}
			</div>
		</div>

		<div class="allocations-table-container">
			<table class="data-table">
				<thead>
					<tr>
						<th>Participant</th>
						<th>Role</th>
						<th>DID Reference</th>
						<th>Share Percentage</th>
						<th>Identity evidence</th>
					</tr>
				</thead>
				<tbody>
					{#if activeCompilationSplit.status === 'resolved'}
						{#each activeCompilationSplit.value.allocations as alloc (alloc.creatorEmail + alloc.role)}
							<tr>
								<td>
									<div class="creator-cell">
										<span class="creator-name">{alloc.creatorName}</span>
										<span class="creator-email">{alloc.creatorEmail}</span>
									</div>
								</td>
								<td>
									<span class="role-pill" class:primary={alloc.role === 'primary'}>
										{alloc.role}
									</span>
								</td>
								<td class="mono-time">
									{alloc.creatorDid || 'Creator DID not bound'}
								</td>
								<td class="percentage-cell">
									<div class="percentage-bar-wrapper">
										<div class="percentage-bar-fill" style="width: {alloc.percentage}%"></div>
										<span class="percentage-text">{alloc.percentage}%</span>
									</div>
								</td>
								<td>
									{#if alloc.creatorDid}
										<span class="status-pill green">Creator DID bound</span>
									{:else}
										<span class="status-pill amber">Creator DID not bound</span>
									{/if}
								</td>
							</tr>
						{/each}
					{:else}
						<tr>
							<td colspan="5"
								>Resolve authoritative OCME Showrunner and Creator identity bindings before
								calculating allocations.</td
							>
						</tr>
					{/if}
				</tbody>
			</table>
		</div>
	</div>
</section>

<style>
	.splitsheet-overview-card {
		background: var(--color-surface-bg);
		border: 1px solid var(--color-surface-raised);
		border-radius: 8px;
		overflow: hidden;
	}

	.splits-status-banner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 16px 20px;
		background: var(--color-surface-inset);
		border-bottom: 1px solid var(--color-surface-raised);
	}

	.banner-left {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.banner-icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 36px;
		height: 36px;
		border-radius: var(--radius-lg);
		background: var(--color-surface-raised);
		color: var(--color-accent-interactive);
	}

	.banner-title {
		font-size: 14px;
		font-weight: 700;
		color: var(--color-text-primary);
		margin: 0;
	}

	.banner-desc {
		font-size: 12px;
		color: var(--color-text-muted);
		margin: 0;
	}

	.allocation-badge {
		font-size: 12px;
		font-weight: 700;
		font-family: 'JetBrains Mono', monospace;
		background: rgba(16, 185, 129, 0.15);
		color: var(--color-status-ok);
		padding: 6px 12px;
		border-radius: 6px;
		border: 1px solid rgba(16, 185, 129, 0.3);
	}

	.data-table {
		width: 100%;
		border-collapse: collapse;
		font-size: 12px;
		text-align: left;
	}

	.data-table th {
		background: var(--color-surface-inset);
		color: var(--color-text-muted);
		font-weight: 700;
		padding: 12px 14px;
		border-bottom: 1px solid var(--color-surface-raised);
		text-transform: uppercase;
		font-size: 10px;
		letter-spacing: 0.05em;
	}

	.data-table td {
		padding: 12px 14px;
		border-bottom: 1px solid var(--color-surface-raised);
		vertical-align: middle;
	}

	.creator-cell {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.creator-name {
		font-weight: 600;
		color: var(--color-text-secondary);
	}

	.creator-email {
		font-size: 10px;
		color: var(--color-text-muted);
	}

	.mono-time {
		font-family: 'JetBrains Mono', monospace;
		color: var(--color-text-secondary);
	}

	.percentage-bar-wrapper {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 120px;
	}

	.percentage-bar-fill {
		height: 6px;
		background: var(--color-brand-primary);
		border-radius: 3px;
	}

	.percentage-text {
		font-family: 'JetBrains Mono', monospace;
		font-size: 11px;
		font-weight: 700;
		color: var(--color-brand-accent);
	}

	.role-pill {
		font-size: 10px;
		text-transform: uppercase;
		font-weight: 700;
		padding: 2px 6px;
		border-radius: 4px;
		background: var(--color-surface-raised);
		color: var(--color-text-muted);
	}

	.role-pill.primary {
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}

	.status-pill {
		font-size: var(--text-2xs);
		font-weight: 600;
		padding: 3px 8px;
		border-radius: var(--radius-sm);
	}

	.status-pill.green {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}

	.status-pill.amber {
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}
</style>
