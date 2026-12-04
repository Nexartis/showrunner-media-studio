<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	interface Props {
		contentCount: number;
		approvedCount: number;
		pendingCount: number;
		activeDownloadsCount: number;
		completedDownloadsCount: number;
		connected: boolean;
		needsReconnect?: boolean;
		showrunnerName?: string | null;
		activeTab?: string;
		onConnect?: () => void;
		onDownloadAll?: () => void;
		onViewDownloads?: () => void;
		onOpenBrandReview?: () => void;
	}

	let {
		contentCount,
		approvedCount,
		pendingCount,
		activeDownloadsCount,
		completedDownloadsCount,
		connected,
		needsReconnect = false,
		showrunnerName = null,
		activeTab = 'submissions',
		onConnect,
		onDownloadAll,
		onViewDownloads,
		onOpenBrandReview
	}: Props = $props();
</script>

<section class="kpi-command-strip" aria-label="Showrunner sync summary">
	<div class="kpi-bar">
		<div class="kpi-metrics">
			<div class="kpi-card">
				<span class="kpi-label">SUBMISSIONS</span>
				<strong class="kpi-value">{contentCount}</strong>
				<span class="kpi-sub">{approvedCount} approved · {pendingCount} review</span>
			</div>
			<div class="kpi-card">
				<span class="kpi-label">DOWNLOADING</span>
				<strong class="kpi-value cyan">{activeDownloadsCount}</strong>
			</div>
			<div class="kpi-card">
				<span class="kpi-label">VERIFIED ON DISK</span>
				<strong class="kpi-value green">{completedDownloadsCount}</strong>
			</div>
		</div>
		<div class="kpi-card kpi-actions">
			<span class="kpi-source-label">
				{#if needsReconnect}
					SESSION EXPIRED · {showrunnerName ?? 'SHOWRUNNER'}
				{:else if connected}
					{showrunnerName ?? 'SHOWRUNNER'}
				{:else}
					SHOWRUNNER
				{/if}
			</span>
			{#if (needsReconnect || !connected) && onConnect}
				<button type="button" class="btn-flow-primary" onclick={onConnect}>
					{needsReconnect ? 'Reconnect Showrunner' : 'Connect Showrunner'}
				</button>
			{:else if onDownloadAll && activeTab !== 'downloads'}
				<button
					type="button"
					class="btn-flow-primary"
					disabled={contentCount === 0}
					onclick={onDownloadAll}
				>
					Download All ({contentCount})
				</button>
			{/if}
			{#if onViewDownloads && activeTab !== 'downloads'}
				<button type="button" class="btn-flow-secondary" onclick={onViewDownloads}>
					Watch Downloads
				</button>
			{/if}
			{#if onOpenBrandReview}
				<button type="button" class="btn-flow-secondary" onclick={onOpenBrandReview}>
					Brand & Label
				</button>
			{/if}
		</div>
	</div>
</section>

<style>
	.kpi-command-strip {
		background: var(--color-surface-card);
		border-bottom: 1px solid var(--color-border-subtle);
		padding: var(--space-2) var(--space-5);
		flex-shrink: 0;
	}

	.kpi-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
	}

	.kpi-metrics,
	.kpi-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
	}

	.kpi-card {
		display: inline-flex;
		align-items: baseline;
		gap: var(--space-2);
		padding: var(--space-1) var(--space-3);
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
	}

	.kpi-card.kpi-actions {
		align-items: center;
		background: transparent;
		border-color: transparent;
		padding: 0;
	}

	.kpi-source-label {
		font-size: var(--text-xs);
		font-weight: 600;
		color: var(--color-text-secondary);
		margin-right: var(--space-1);
	}

	.kpi-label {
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
		color: var(--color-text-muted);
		text-transform: uppercase;
	}

	.kpi-value {
		font-size: var(--text-base);
		font-weight: var(--weight-bold);
		color: var(--color-text-primary);
		font-family: var(--font-mono);
	}

	.kpi-value.cyan {
		color: var(--color-accent-interactive);
	}

	.kpi-value.green {
		color: var(--color-status-ok);
	}

	.kpi-sub {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
</style>
