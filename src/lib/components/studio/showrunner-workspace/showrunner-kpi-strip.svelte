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
		onConnect,
		onDownloadAll,
		onViewDownloads,
		onOpenBrandReview
	}: Props = $props();
</script>

<section class="kpi-command-strip" aria-label="Showrunner sync summary">
	<div class="kpi-grid">
		<div class="kpi-card">
			<span class="kpi-label">SUBMISSIONS</span>
			<span class="kpi-value">{contentCount}</span>
			<span class="kpi-sub">{approvedCount} approved · {pendingCount} in review</span>
		</div>
		<div class="kpi-card">
			<span class="kpi-label">DOWNLOADING</span>
			<span class="kpi-value cyan">{activeDownloadsCount}</span>
			<span class="kpi-sub">
				{activeDownloadsCount === 0 ? 'No active transfers' : 'Streaming to local intake'}
			</span>
		</div>
		<div class="kpi-card">
			<span class="kpi-label">VERIFIED ON DISK</span>
			<span class="kpi-value green">{completedDownloadsCount}</span>
			<span class="kpi-sub">SHA-256 verified custody</span>
		</div>
		<div class="kpi-card actions-card">
			<span class="kpi-label">
				{#if needsReconnect}
					SESSION EXPIRED · {showrunnerName ?? 'SHOWRUNNER'}
				{:else if connected}
					{showrunnerName ?? 'CONNECTED SHOWRUNNER'}
				{:else}
					SHOWRUNNER
				{/if}
			</span>
			<div class="card-actions">
				{#if (needsReconnect || !connected) && onConnect}
					<button type="button" class="btn-flow-primary" onclick={onConnect}>
						{needsReconnect ? 'Reconnect Showrunner' : 'Connect Showrunner'}
					</button>
					{#if onOpenBrandReview}
						<button type="button" class="btn-flow-secondary" onclick={onOpenBrandReview}>
							Brand & Label
						</button>
					{/if}
				{:else}
					{#if onDownloadAll}
						<button
							type="button"
							class="btn-flow-primary"
							disabled={contentCount === 0}
							onclick={onDownloadAll}
						>
							Download All ({contentCount})
						</button>
					{/if}
					{#if onViewDownloads}
						<button type="button" class="btn-flow-secondary" onclick={onViewDownloads}>
							Watch Downloads
						</button>
					{/if}
					{#if onOpenBrandReview}
						<button type="button" class="btn-flow-secondary" onclick={onOpenBrandReview}>
							Brand & Label
						</button>
					{/if}
				{/if}
			</div>
		</div>
	</div>
</section>

<style>
	.kpi-command-strip {
		display: flex;
		flex-direction: column;
		background: var(--color-surface-bg);
		border-bottom: 1px solid var(--color-border-subtle);
		padding: var(--space-3) var(--space-5);
		flex-shrink: 0;
	}

	.kpi-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
		gap: var(--space-3);
	}

	.kpi-card {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		padding: var(--space-3) var(--space-4);
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.actions-card {
		justify-content: space-between;
		gap: var(--space-2);
	}

	.card-actions {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.kpi-label {
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
		color: var(--color-text-muted);
		text-transform: uppercase;
	}

	.kpi-value {
		font-size: var(--text-xl);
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
