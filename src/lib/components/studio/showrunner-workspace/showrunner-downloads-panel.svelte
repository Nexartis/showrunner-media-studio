<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type { ShowrunnerDownloadQueueItem } from '$lib/showrunner/contracts';

	interface Props {
		downloadQueue: ShowrunnerDownloadQueueItem[];
	}

	let { downloadQueue }: Props = $props();
</script>

<section class="panel-section">
	<div class="panel-header-row">
		<h2 class="panel-heading">Durable Download Manager</h2>
		<span class="panel-subheading">
			Same-origin proxy stream with SHA-256 verification and automatic metadata packages (.json &
			.txt).
		</span>
	</div>

	<div class="downloads-list">
		{#each downloadQueue as dl (dl.id)}
			<div class="dl-card">
				<div class="dl-card-left">
					<span class="dl-icon">💾</span>
					<div class="dl-info">
						<div class="dl-title-row">
							<span class="dl-title">{dl.title}</span>
							<span class="dl-kind-badge">{dl.kind}</span>
						</div>
						<span class="dl-creator">Creator: {dl.creatorName}</span>
						<span class="dl-path mono">{dl.localPath}</span>
					</div>
				</div>
				<div class="dl-card-right">
					<div class="dl-meta">
						{#if dl.byteLength}
							<span class="dl-bytes">{((dl.byteLength || 0) / (1024 * 1024)).toFixed(1)} MB</span>
						{/if}
						{#if dl.sha256}
							<span class="dl-sha mono">SHA: {(dl.sha256 || '').slice(0, 12)}…</span>
						{/if}
					</div>
					<div class="dl-status-block">
						{#if dl.status === 'completed'}
							<span class="status-pill green">✓ Complete</span>
							{#if dl.localPath}
								<button
									type="button"
									class="btn-row-action"
									onclick={() => navigator.clipboard?.writeText(dl.localPath || '')}
									title="Copy local filepath"
								>
									📋 Copy Path
								</button>
							{/if}
						{:else if dl.status === 'downloading'}
							<span class="status-pill cyan">⬇ Downloading ({dl.progressPercent}%)</span>
						{:else if dl.status === 'failed'}
							<span class="status-pill red">✗ Failed</span>
						{:else}
							<span class="status-pill amber">⏳ Queued</span>
						{/if}
					</div>
				</div>
			</div>
		{/each}
	</div>
</section>

<style>
	.downloads-list {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.dl-card {
		display: flex;
		align-items: center;
		justify-content: space-between;
		background: var(--color-surface-bg);
		border: 1px solid var(--color-surface-raised);
		border-radius: 8px;
		padding: 12px 16px;
	}

	.dl-card-left {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.dl-icon {
		font-size: 24px;
	}

	.dl-info {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.dl-title-row {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.dl-title {
		font-size: 13px;
		font-weight: 700;
		color: var(--color-text-primary);
	}

	.dl-kind-badge {
		font-size: 9px;
		font-weight: 700;
		text-transform: uppercase;
		background: var(--color-surface-raised);
		padding: 1px 5px;
		border-radius: 3px;
		color: var(--color-text-muted);
	}

	.dl-creator {
		font-size: 11px;
		color: var(--color-text-muted);
	}

	.dl-path {
		font-size: 10px;
		color: var(--color-text-muted);
	}

	.dl-card-right {
		display: flex;
		align-items: center;
		gap: 16px;
	}

	.dl-meta {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 2px;
	}

	.dl-bytes {
		font-size: 12px;
		font-weight: 700;
		color: var(--color-text-secondary);
		font-family: 'JetBrains Mono', monospace;
	}

	.dl-sha {
		font-size: 10px;
		color: var(--color-text-muted);
	}

	.dl-status-block {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.status-pill {
		font-size: 11px;
		font-weight: 600;
		padding: 3px 8px;
		border-radius: 4px;
	}

	.status-pill.green {
		background: rgba(16, 185, 129, 0.15);
		color: var(--color-status-ok);
	}

	.status-pill.amber {
		background: rgba(245, 158, 11, 0.15);
		color: var(--color-status-warn);
	}

	.status-pill.cyan {
		background: rgba(56, 189, 248, 0.15);
		color: var(--color-accent-interactive);
	}

	.status-pill.red {
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}

	.btn-row-action {
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-strong);
		color: var(--color-text-secondary);
		font-size: 11px;
		font-weight: 600;
		padding: 4px 10px;
		border-radius: 4px;
		cursor: pointer;
	}

	.btn-row-action:hover {
		background: var(--color-border-strong);
		color: var(--color-text-primary);
	}
</style>
