<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type {
		DownloadQueueSummary,
		ShowrunnerDownloadJob
	} from '$lib/server/showrunner-downloads';
	import { formatBytes } from '$lib/utils/format';

	interface Props {
		jobs: ShowrunnerDownloadJob[];
		summary: DownloadQueueSummary;
		intakeDir: string;
		connected: boolean;
		needsReconnect?: boolean;
		showrunnerName?: string | null;
		availableSubmissionCount?: number;
		busy?: boolean;
		onConnect?: () => void;
		onDownloadAll?: () => void;
		onRetry?: (id?: string) => void;
		onCancel?: (id?: string) => void;
		onClearFinished?: () => void;
		onOpenFolder?: (path?: string) => void;
		onOpenBrandReview?: () => void;
	}

	let {
		jobs,
		summary,
		intakeDir,
		connected,
		needsReconnect = false,
		showrunnerName = null,
		availableSubmissionCount = 0,
		busy = false,
		onConnect,
		onDownloadAll,
		onRetry,
		onCancel,
		onClearFinished,
		onOpenFolder,
		onOpenBrandReview
	}: Props = $props();

	function formatSpeed(bytesPerSec: number): string {
		if (!bytesPerSec || bytesPerSec <= 0) return '—';
		return `${formatBytes(bytesPerSec)}/s`;
	}

	function formatEta(seconds: number | null): string {
		if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return '';
		if (seconds < 60) return `${seconds}s left`;
		const mins = Math.floor(seconds / 60);
		const secs = seconds % 60;
		if (mins < 60) return `${mins}m ${secs}s left`;
		const hours = Math.floor(mins / 60);
		return `${hours}h ${mins % 60}m left`;
	}

	const isTransferring = $derived(summary.activeCount > 0 || summary.queuedCount > 0);
	const hasFinished = $derived(
		summary.completedCount > 0 || summary.failedCount > 0 || summary.cancelledCount > 0
	);
</script>

<section class="downloads-panel" aria-label="Showrunner video downloads">
	<header class="downloads-head">
		<div>
			<h2>Video Downloads</h2>
			<p class="subtitle">
				{#if needsReconnect}
					Session expired for <strong>{showrunnerName ?? 'Showrunner'}</strong>. Reconnect to resume
					paused downloads and live polling.
				{:else if connected}
					Connected to <strong>{showrunnerName ?? 'Showrunner'}</strong>. Videos stream directly to
					local custody with SHA-256 verification.
				{:else}
					Connect to your Showrunner to pull submitted videos and monitor download progress in real
					time.
				{/if}
			</p>
		</div>

		<div class="head-actions">
			{#if (needsReconnect || !connected) && onConnect && jobs.length > 0}
				<button type="button" class="btn-primary" onclick={onConnect}>
					{needsReconnect ? 'Reconnect Showrunner' : 'Connect Showrunner'}
				</button>
			{:else if connected && onDownloadAll}
				<button
					type="button"
					class="btn-primary"
					disabled={busy || availableSubmissionCount === 0}
					onclick={onDownloadAll}
				>
					Download All ({availableSubmissionCount})
				</button>
			{/if}

			{#if summary.failedCount > 0 && onRetry}
				<button type="button" class="btn-secondary" onclick={() => onRetry()}>
					Retry Failed ({summary.failedCount})
				</button>
			{/if}

			{#if isTransferring && onCancel}
				<button type="button" class="btn-danger" onclick={() => onCancel()}>
					Cancel Active
				</button>
			{/if}

			{#if onOpenFolder}
				<button type="button" class="btn-secondary" onclick={() => onOpenFolder()}>
					Open Folder
				</button>
			{/if}

			{#if hasFinished && onClearFinished}
				<button type="button" class="btn-secondary" onclick={onClearFinished}>
					Clear Finished
				</button>
			{/if}

			{#if summary.completedCount > 0 && onOpenBrandReview}
				<button type="button" class="btn-primary" onclick={onOpenBrandReview}>
					Brand &amp; Label ({summary.completedCount}) →
				</button>
			{/if}
		</div>
	</header>

	<!-- Focused Live Transfer Overview -->
	<div class="summary-strip" class:active={isTransferring}>
		<div class="summary-stats">
			<div class="stat">
				<span class="stat-label">ACTIVE</span>
				<strong class="stat-value accent">{summary.activeCount}</strong>
			</div>
			<div class="stat">
				<span class="stat-label">QUEUED</span>
				<strong class="stat-value">{summary.queuedCount}</strong>
			</div>
			<div class="stat">
				<span class="stat-label">COMPLETED</span>
				<strong class="stat-value ok">{summary.completedCount}</strong>
			</div>
			<div class="stat">
				<span class="stat-label">FAILED</span>
				<strong class="stat-value" class:danger={summary.failedCount > 0}>
					{summary.failedCount}
				</strong>
			</div>
			<div class="stat">
				<span class="stat-label">TRANSFERRED</span>
				<strong class="stat-value mono">
					{formatBytes(summary.bytesDownloaded)}
					{#if summary.totalBytes > 0}
						<span class="stat-sub">/ {formatBytes(summary.totalBytes)}</span>
					{/if}
				</strong>
			</div>
			<div class="stat">
				<span class="stat-label">THROUGHPUT</span>
				<strong class="stat-value mono">
					{isTransferring ? formatSpeed(summary.aggregateSpeedBytesPerSec) : 'Idle'}
				</strong>
			</div>
		</div>

		{#if isTransferring && summary.overallPercent !== null}
			<div class="overall-progress">
				<div
					class="progress-track"
					role="progressbar"
					aria-valuenow={Math.round(summary.overallPercent)}
					aria-valuemin={0}
					aria-valuemax={100}
					aria-label="Overall download progress"
				>
					<div class="progress-fill" style="width: {summary.overallPercent}%"></div>
				</div>
				<div class="progress-meta">
					<span class="mono">{summary.overallPercent.toFixed(1)}%</span>
					{#if summary.etaSeconds}
						<span>{formatEta(summary.etaSeconds)}</span>
					{/if}
				</div>
			</div>
		{/if}

		{#if intakeDir}
			<p class="intake-path mono" title={intakeDir}>Destination: {intakeDir}</p>
		{/if}
	</div>

	{#if jobs.length === 0}
		<div class="empty-state" role="status">
			{#if connected}
				<strong>No downloads running yet.</strong>
				<p>
					Start downloading all submissions from <strong>{showrunnerName ?? 'your Showrunner'}</strong>
					or pick individual videos from the Submissions tab.
				</p>
				{#if onDownloadAll && availableSubmissionCount > 0}
					<button type="button" class="btn-primary" onclick={onDownloadAll}>
						Download {availableSubmissionCount} Submissions
					</button>
				{/if}
			{:else}
				<strong>Not connected to a Showrunner.</strong>
				<p>
					Sign in with Sentinel and pick your Showrunner to pull incoming videos and watch live
					transfer progress here.
				</p>
				{#if onConnect}
					<button type="button" class="btn-primary" onclick={onConnect}>
						Connect Showrunner
					</button>
				{/if}
			{/if}
		</div>
	{:else}
		<div class="job-list">
			{#each jobs as job (job.id)}
				<article
					class="job-card"
					class:downloading={job.status === 'downloading' || job.status === 'verifying'}
					class:completed={job.status === 'completed'}
					class:failed={job.status === 'failed'}
				>
					<div class="job-top">
						<div class="job-identity">
							<div class="job-title-row">
								<strong class="job-title">{job.title}</strong>
								<span class="badge">{job.kind}</span>
								<span class="badge mono">{job.showrunnerName}</span>
							</div>
							<span class="job-creator">{job.creatorName}</span>
						</div>

						<div class="job-status-actions">
							{#if job.status === 'downloading'}
								<span class="status-pill active">
									{#if (job.attempts ?? 1) > 1}
										Retrying {job.attempts}/{job.maxAttempts ?? 4}
									{:else}
										Downloading {job.totalBytes ? `${job.percent.toFixed(0)}%` : ''}
									{/if}
								</span>
							{:else if job.status === 'verifying'}
								<span class="status-pill active">Verifying SHA-256</span>
							{:else if job.status === 'queued'}
								<span class="status-pill warn">Queued</span>
							{:else if job.status === 'completed'}
								<span class="status-pill ok">Verified</span>
							{:else if job.status === 'cancelled'}
								<span class="status-pill">Cancelled</span>
							{:else if job.errorCode === 'ocmeco_showrunner_grant_required'}
								<span class="status-pill warn" title="Permanent permission gate — share to Showrunner on ocmeco.org">
									Share Grant Needed
								</span>
							{:else if job.errorCode === 'showrunner_auth_required'}
								<span class="status-pill warn">Sign In Needed</span>
							{:else if job.errorDisposition === 'transient'}
								<span class="status-pill warn">Transient Error</span>
							{:else}
								<span class="status-pill danger">Failed</span>
							{/if}

							{#if (job.status === 'downloading' || job.status === 'queued') && onCancel}
								<button
									type="button"
									class="btn-row"
									onclick={() => onCancel(job.id)}
								>
									Cancel
								</button>
							{/if}
							{#if (job.status === 'failed' || job.status === 'cancelled') && onRetry}
								<button
									type="button"
									class="btn-row primary"
									onclick={() => onRetry(job.id)}
								>
									Retry
								</button>
							{/if}
							{#if job.status === 'completed' && job.localPath && onOpenFolder}
								<button
									type="button"
									class="btn-row"
									onclick={() => onOpenFolder(job.localPath ?? undefined)}
								>
									Reveal
								</button>
							{/if}
							{#if job.status === 'completed' && onOpenBrandReview}
								<button
									type="button"
									class="btn-row primary"
									onclick={onOpenBrandReview}
								>
									Brand & Label
								</button>
							{/if}
						</div>
					</div>

					{#if job.status === 'downloading' || job.status === 'verifying'}
						<div class="job-progress">
							<div
								class="progress-track"
								role="progressbar"
								aria-valuenow={Math.round(job.percent)}
								aria-valuemin={0}
								aria-valuemax={100}
								aria-label={`Download progress for ${job.title}`}
							>
								<div class="progress-fill" style="width: {job.percent}%"></div>
							</div>
							<div class="job-telemetry mono">
								<span>
									{formatBytes(job.bytesDownloaded)}
									{#if job.totalBytes}
										/ {formatBytes(job.totalBytes)}
									{/if}
								</span>
								<span>{formatSpeed(job.speedBytesPerSec)}</span>
								{#if job.etaSeconds}
									<span>{formatEta(job.etaSeconds)}</span>
								{/if}
							</div>
							{#if job.errorMessage}
								<p class="subtitle">{job.errorMessage}</p>
							{/if}
						</div>
					{:else if job.status === 'completed'}
						<div class="job-footer mono">
							<span>{formatBytes(job.bytesDownloaded)}</span>
							{#if job.sha256}
								<span title={job.sha256}>SHA-256 {job.sha256.slice(0, 14)}…</span>
							{/if}
							{#if job.fileName}
								<span class="job-file" title={job.localPath ?? job.fileName}>{job.fileName}</span>
							{/if}
						</div>
					{:else if job.errorMessage}
						<p class="job-error" role="alert">{job.errorMessage}</p>
					{/if}
				</article>
			{/each}
		</div>
	{/if}
</section>

<style>
	.downloads-panel {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}
	.downloads-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-4);
		flex-wrap: wrap;
	}
	h2 {
		margin: 0;
		font-size: var(--text-lg);
		font-weight: var(--weight-bold);
		color: var(--color-text-primary);
	}
	.subtitle {
		margin: var(--space-1) 0 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}
	.head-actions {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}
	.summary-strip {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		padding: var(--space-4);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-card);
	}
	.summary-strip.active {
		border-color: var(--color-accent-interactive-border);
	}
	.summary-stats {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
		gap: var(--space-3);
	}
	.stat {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.stat-label {
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
		color: var(--color-text-muted);
	}
	.stat-value {
		font-size: var(--text-lg);
		font-weight: var(--weight-bold);
		color: var(--color-text-primary);
	}
	.stat-value.accent {
		color: var(--color-accent-interactive);
	}
	.stat-value.ok {
		color: var(--color-status-ok);
	}
	.stat-value.danger {
		color: var(--color-status-danger);
	}
	.stat-sub {
		font-size: var(--text-xs);
		font-weight: var(--weight-regular);
		color: var(--color-text-muted);
	}
	.overall-progress,
	.job-progress {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}
	.progress-track {
		width: 100%;
		height: 8px;
		border-radius: var(--radius-full);
		background: var(--color-surface-inset);
		overflow: hidden;
	}
	.progress-fill {
		height: 100%;
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive);
		transition: width var(--duration-base) var(--ease-standard);
	}
	.progress-meta,
	.job-telemetry,
	.job-footer {
		display: flex;
		align-items: center;
		gap: var(--space-4);
		flex-wrap: wrap;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.intake-path {
		margin: 0;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.empty-state {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: var(--space-2);
		padding: var(--space-5);
		border: 1px dashed var(--color-border-strong);
		border-radius: var(--radius-lg);
		background: var(--color-surface-sunken);
	}
	.empty-state strong {
		color: var(--color-text-primary);
		font-size: var(--text-sm);
	}
	.empty-state p {
		margin: 0;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}
	.job-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.job-card {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-3) var(--space-4);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-card);
	}
	.job-card.downloading {
		border-color: var(--color-accent-interactive-border);
	}
	.job-card.completed {
		border-color: var(--color-status-ok-border);
	}
	.job-card.failed {
		border-color: var(--color-status-danger-border);
	}
	.job-top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		flex-wrap: wrap;
	}
	.job-identity {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}
	.job-title-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}
	.job-title {
		font-size: var(--text-sm);
		color: var(--color-text-primary);
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.job-creator {
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}
	.badge {
		padding: 2px 6px;
		border-radius: var(--radius-sm);
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		text-transform: uppercase;
	}
	.job-status-actions {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}
	.status-pill {
		padding: 3px 8px;
		border-radius: var(--radius-md);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		background: var(--color-surface-sunken);
		color: var(--color-text-muted);
		border: 1px solid var(--color-border-subtle);
	}
	.status-pill.active {
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive-border);
	}
	.status-pill.ok {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
		border-color: var(--color-status-ok-border);
	}
	.status-pill.warn {
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
		border-color: var(--color-status-warn-border);
	}
	.status-pill.danger {
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
		border-color: var(--color-status-danger-border);
	}
	.job-file {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		max-width: min(28rem, 100%);
	}
	.job-error {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-status-danger);
	}
	.btn-primary,
	.btn-secondary,
	.btn-danger,
	.btn-row {
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		white-space: nowrap;
		transition:
			background var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard),
			filter var(--duration-fast) var(--ease-standard);
	}
	.btn-primary,
	.btn-secondary,
	.btn-danger {
		min-height: 34px;
		padding: 0 var(--space-3);
	}
	.btn-primary {
		border: 1px solid var(--color-accent-interactive);
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
	}
	.btn-primary:hover:not(:disabled) {
		filter: brightness(1.08);
	}
	.btn-secondary {
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
	}
	.btn-secondary:hover:not(:disabled),
	.btn-row:hover:not(:disabled) {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
		border-color: var(--color-border-glass-strong);
	}
	.btn-danger {
		border: 1px solid var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}
	.btn-danger:hover:not(:disabled) {
		filter: brightness(1.12);
	}
	.btn-row {
		min-height: 28px;
		padding: 0 var(--space-2);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-sunken);
		color: var(--color-text-secondary);
	}
	.btn-row.primary {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}
	.btn-row.primary:hover:not(:disabled) {
		filter: brightness(1.12);
	}
	button:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	.mono {
		font-family: var(--font-mono);
	}
</style>
