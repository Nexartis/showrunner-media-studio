<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type { ShowrunnerDownloadQueueItem } from '$lib/showrunner/contracts';

	interface Props {
		downloadQueue: ShowrunnerDownloadQueueItem[];
		commandSource: 'connecting' | 'live' | 'preview';
		onQueueApproved: () => void;
	}

	let { downloadQueue, commandSource, onQueueApproved }: Props = $props();
</script>

<section class="panel-section">
	<div class="panel-header-row">
		<h2 class="panel-heading">Download queue (Showrunner transfer not configured)</h2>
		<span class="panel-subheading">
			No transfer runs in Media Studio. Entries are preview fixtures only: no bytes were fetched, no
			SHA-256 custody was verified, and no metadata package was produced.
		</span>
	</div>

	<p class="preview-queue-note" role="note">
		Preview queue — nothing is transferred. Entries are added to this view only; no download starts
		until the Showrunner transfer is wired.
	</p>

	<p class="download-source-note" class:live={commandSource === 'live'} role="note">
		{#if commandSource === 'live'}
			Live submissions are visible, but the Showrunner transfer API is not configured. Queue entries
			stay preview-only until a real transfer is wired.
		{:else}
			Preview data. Queue entries below are fixtures for layout review, never transfer evidence.
		{/if}
	</p>

	{#if downloadQueue.length === 0}
		<div class="downloads-empty" role="status">
			<span class="empty-icon" aria-hidden="true">📭</span>
			<div>
				<strong>No records queued.</strong>
				<p>
					Queue approved submissions to review the intended transfer list. No download will start
					until the Showrunner transfer is configured.
				</p>
			</div>
			<button type="button" class="btn-row-action" onclick={onQueueApproved}>
				Queue approved records for preview
			</button>
		</div>
	{:else}
		<div class="downloads-list">
			{#each downloadQueue as dl (dl.id)}
				<div class="dl-card">
					<div class="dl-card-left">
						<span class="dl-icon" aria-hidden="true">💾</span>
						<div class="dl-info">
							<div class="dl-title-row">
								<span class="dl-title">{dl.title}</span>
								<span class="dl-kind-badge">{dl.kind.replaceAll('_', ' ')}</span>
								<span class="dl-preview-badge">Preview entry</span>
							</div>
							<span class="dl-creator">Creator: {dl.creatorName}</span>
						</div>
					</div>
					<div class="dl-card-right">
						<div class="dl-status-block">
							{#if dl.status === 'completed'}
								<span class="status-pill neutral">Preview fixture · no custody</span>
							{:else if dl.status === 'downloading'}
								<span class="status-pill neutral">Preview only · no transfer running</span>
							{:else if dl.status === 'failed'}
								<span class="status-pill red">Preview fixture · not attempted</span>
							{:else}
								<span class="status-pill amber">Queued · not transferred</span>
							{/if}
						</div>
					</div>
				</div>
			{/each}
		</div>
	{/if}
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
		border-radius: var(--radius-lg);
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
		border-radius: var(--radius-sm);
		color: var(--color-text-muted);
	}

	.dl-creator {
		font-size: 11px;
		color: var(--color-text-muted);
	}

	.dl-card-right {
		display: flex;
		align-items: center;
		gap: 16px;
	}

	.dl-status-block {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.dl-preview-badge {
		font-size: 9px;
		font-weight: 700;
		text-transform: uppercase;
		color: var(--color-status-warn);
		background: var(--color-status-warn-soft);
		border: 1px solid var(--color-status-warn-border);
		padding: 1px 5px;
		border-radius: var(--radius-sm);
	}

	.preview-queue-note {
		margin: 0;
		color: var(--color-text-muted);
		font-size: 12px;
	}

	.download-source-note {
		margin: 0;
		padding: 8px 12px;
		border: 1px solid var(--color-status-warn-border);
		border-radius: var(--radius-md);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
		font-size: 12px;
	}

	.download-source-note.live {
		border-color: var(--color-border-strong);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
	}

	.downloads-empty {
		display: flex;
		align-items: center;
		gap: 16px;
		padding: 20px;
		border: 1px dashed var(--color-border-strong);
		border-radius: var(--radius-lg);
		background: var(--color-surface-bg);
	}

	.downloads-empty div {
		flex: 1;
	}

	.downloads-empty p {
		margin: 4px 0 0;
		color: var(--color-text-muted);
		font-size: 12px;
	}

	.empty-icon {
		font-size: 28px;
	}

	.status-pill {
		font-size: 11px;
		font-weight: 600;
		padding: 3px 8px;
		border-radius: var(--radius-sm);
	}

	.status-pill.neutral {
		background: var(--color-surface-raised);
		color: var(--color-text-muted);
	}

	.status-pill.amber {
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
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
		border-radius: var(--radius-sm);
		cursor: pointer;
	}

	.btn-row-action:hover {
		background: var(--color-border-strong);
		color: var(--color-text-primary);
	}
</style>
