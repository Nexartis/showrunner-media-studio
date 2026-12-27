<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import type { ShowrunnerContentItem } from '$lib/showrunner/contracts';
	import type { ShowrunnerDownloadJob } from '$lib/server/showrunner-downloads';
	import ShowrunnerSubmissionsRolodex from './showrunner-submissions-rolodex.svelte';

	interface Props {
		filteredContent: ShowrunnerContentItem[];
		totalCount: number;
		genres: string[];
		sources?: Array<{ id: string; name: string }>;
		searchQuery: string;
		statusFilter: string;
		genreFilter: string;
		sourceFilter?: string;
		downloadJobsByDid?: Map<string, ShowrunnerDownloadJob>;
		connected?: boolean;
		loading?: boolean;
		authExpired?: boolean;
		errorMessage?: string | null;
		onRefresh?: () => void;
		onConnect?: () => void;
		onDownloadItem?: (item: ShowrunnerContentItem) => void;
		onDownloadAll?: () => void;
		onInspect: (item: ShowrunnerContentItem) => void;
	}

	let {
		filteredContent,
		totalCount,
		genres,
		sources = [],
		searchQuery = $bindable(''),
		statusFilter = $bindable('all'),
		genreFilter = $bindable('all'),
		sourceFilter = $bindable('all'),
		downloadJobsByDid = new Map(),
		connected = false,
		loading = false,
		authExpired = false,
		errorMessage = null,
		onRefresh,
		onConnect,
		onDownloadItem,
		onDownloadAll,
		onInspect
	}: Props = $props();

	const STATUS_LABELS: Record<ShowrunnerContentItem['status'], string> = {
		draft: 'Submitted',
		pending_review: 'Pending review',
		approved: 'Approved',
		rejected: 'Rejected',
		published: 'Archived',
		unknown: 'Status unknown'
	};

	function statusLabel(status: string): string {
		return STATUS_LABELS[status as ShowrunnerContentItem['status']] ?? status.replaceAll('_', ' ');
	}

	let searchField: HTMLInputElement;
	let viewMode = $state<'rolodex' | 'list'>('rolodex');
	let failedListThumbs = $state<Record<string, true>>({});
	const filtering = $derived(
		Boolean(
			searchQuery.trim() ||
			statusFilter !== 'all' ||
			genreFilter !== 'all' ||
			sourceFilter !== 'all'
		)
	);
	const undownloadedCount = $derived(
		filteredContent.filter((item) => {
			const job = downloadJobsByDid.get(item.contentDid);
			return (
				!job ||
				(job.status !== 'completed' &&
					job.status !== 'downloading' &&
					job.status !== 'queued' &&
					job.status !== 'verifying')
			);
		}).length
	);
	function findSubmission(event: KeyboardEvent) {
		if (
			event.key !== '/' ||
			event.defaultPrevented ||
			event.metaKey ||
			event.ctrlKey ||
			event.altKey ||
			event.isComposing
		)
			return;
		if (
			document.querySelector('dialog[open],[role="dialog"],[aria-modal="true"]') ||
			(event.target as HTMLElement)?.closest?.('input,textarea,select,[contenteditable]')
		)
			return;
		event.preventDefault();
		searchField.focus();
		searchField.select();
	}
	function clearFilters(): void {
		searchField.focus();
		searchQuery = '';
		statusFilter = 'all';
		genreFilter = 'all';
		sourceFilter = 'all';
	}
</script>

<svelte:window onkeydown={findSubmission} />
<section class="panel-section">
	<div class="panel-toolbar">
		<div class="filter-controls">
			<input
				type="search"
				bind:this={searchField}
				aria-keyshortcuts="/"
				title="Search submissions (/) "
				class="search-input"
				aria-label="Search submissions by title, artist, genre, source, tag or DID"
				placeholder="Search by title, artist, source or tag…   /"
				bind:value={searchQuery}
			/>
			<select class="select-input" aria-label="Filter by status" bind:value={statusFilter}>
				<option value="all">All statuses</option>
				<option value="draft">Submitted</option>
				<option value="pending_review">Pending review</option>
				<option value="approved">Approved</option>
				<option value="rejected">Rejected</option>
				<option value="published">Archived</option>
			</select>
			{#if sources.length > 1}
				<select class="select-input" aria-label="Filter by source" bind:value={sourceFilter}>
					<option value="all">All sources ({sources.length})</option>
					{#each sources as src (src.id)}
						<option value={src.id}>{src.name}</option>
					{/each}
				</select>
			{/if}
			{#if genres.length > 0}
				<select class="select-input" aria-label="Filter by genre" bind:value={genreFilter}>
					<option value="all">All genres</option>
					{#each genres as genre (genre)}
						<option value={genre}>{genre}</option>
					{/each}
				</select>
			{/if}
		</div>
		<div class="toolbar-right">
			{#if filtering}<button type="button" class="btn-row-action" onclick={clearFilters}
					>Clear filters</button
				>{/if}
			<span class="toolbar-stats" role="status" aria-live="polite">
				{filteredContent.length} of {totalCount}
			</span>
			<div class="view-toggle" role="group" aria-label="Submissions layout">
				<button
					type="button"
					class="view-toggle-btn"
					class:active={viewMode === 'rolodex'}
					aria-pressed={viewMode === 'rolodex'}
					onclick={() => (viewMode = 'rolodex')}
				>
					Deck
				</button>
				<button
					type="button"
					class="view-toggle-btn"
					class:active={viewMode === 'list'}
					aria-pressed={viewMode === 'list'}
					onclick={() => (viewMode = 'list')}
				>
					List
				</button>
			</div>
			{#if onRefresh}
				<button type="button" class="btn-row-action" disabled={loading} onclick={onRefresh}>
					{loading ? 'Refreshing…' : 'Refresh'}
				</button>
			{/if}
			{#if authExpired && onConnect}
				<button type="button" class="btn-primary-sm" onclick={onConnect}>
					Reconnect Showrunner
				</button>
			{:else if connected && onDownloadAll && undownloadedCount > 0}
				<button type="button" class="btn-primary-sm" onclick={onDownloadAll}>
					Download New ({undownloadedCount})
				</button>
			{/if}
		</div>
	</div>

	{#if filteredContent.length === 0}
		<div class="empty-stage">
			<div class="submissions-empty" role="status">
				{#if loading}
					<strong>Loading live submissions…</strong>
					<span>Checking your configured Showrunners and OCMECO tag feeds.</span>
				{:else if authExpired}
					<strong>Showrunner session expired.</strong>
					<span>
						{errorMessage ||
							'Your Sentinel sign-in expired. Reconnect to load live submissions and resume downloads.'}
					</span>
					<div class="empty-actions">
						{#if onConnect}
							<button type="button" class="btn-primary-sm" onclick={onConnect}>
								Reconnect Showrunner
							</button>
						{/if}
						{#if onRefresh}
							<button type="button" class="btn-row-action" onclick={onRefresh}> Retry </button>
						{/if}
					</div>
				{:else if searchQuery.trim() || statusFilter !== 'all' || genreFilter !== 'all' || sourceFilter !== 'all'}
					<strong>No submissions match these filters.</strong>
					<span>Showing 0 of {totalCount} submissions.</span>
				{:else if errorMessage}
					<strong>Could not load live submissions.</strong>
					<span>{errorMessage}</span>
					{#if onRefresh}
						<button type="button" class="btn-row-action" onclick={onRefresh}> Retry </button>
					{/if}
				{:else if !connected}
					<strong>No Showrunner connected.</strong>
					<span>Connect to your Showrunner to view incoming video submissions.</span>
					{#if onConnect}
						<button type="button" class="btn-primary-sm" onclick={onConnect}>
							Connect Showrunner
						</button>
					{/if}
				{:else}
					<strong>No submissions found.</strong>
					<span>New creator uploads from your Showrunner will appear here.</span>
				{/if}
			</div>
		</div>
	{:else if viewMode === 'rolodex'}
		<ShowrunnerSubmissionsRolodex
			items={filteredContent}
			{downloadJobsByDid}
			{connected}
			{onInspect}
			{onDownloadItem}
		/>
	{:else}
		<div class="table-container">
			<table class="data-table">
				<thead>
					<tr>
						<th>Media Work</th>
						<th>Creator</th>
						<th>Duration</th>
						<th>Review Status</th>
						<th>Local Download</th>
						<th>Actions</th>
					</tr>
				</thead>
				<tbody>
					{#each filteredContent as item, itemIndex (`${item.sourceId ?? ''}:${item.contentDid}:${itemIndex}`)}
						{@const dlJob = downloadJobsByDid.get(item.contentDid)}
						{@const localPath = dlJob?.localPath ?? item.sourceFilePath}
						<tr>
							<td class="primary-cell">
								<div class="row-media-group">
									<button
										type="button"
										class="row-thumb-btn"
										aria-label={`Play ${item.title}`}
										onclick={() => onInspect(item)}
									>
										{#if localPath && !failedListThumbs[localPath]}
											<img
												src={`/api/local/intake/thumbnail?path=${encodeURIComponent(localPath)}&v=2`}
												alt={item.title}
												class="row-thumb"
												loading="lazy"
												onerror={() => {
													failedListThumbs = { ...failedListThumbs, [localPath]: true };
												}}
											/>
										{:else}
											<span class="row-thumb-fallback" aria-hidden="true">▶</span>
										{/if}
									</button>
									<div class="row-text-stack">
										<span class="item-title">{item.title}</span>
										<div class="meta-pills">
											{#if item.sourceName}
												<span class="source-badge" class:ocmeco={item.sourceType === 'ocmeco'}>
													{item.sourceName}
												</span>
											{/if}
											{#each (item.tags ?? []).slice(0, 4) as tag, tagIndex (`${tagIndex}:${tag}`)}
												<button
													class="tag-chip"
													type="button"
													aria-label={'Search for tag ' + tag}
													onclick={() => {
														searchQuery = tag;
														searchField.focus();
													}}>#{tag}</button
												>
											{/each}
										</div>
									</div>
								</div>
							</td>
							<td>
								<div class="creator-cell">
									<span class="creator-name">{item.creatorName}</span>
									{#if item.creatorEmail}
										<span class="creator-email">{item.creatorEmail}</span>
									{/if}
								</div>
							</td>
							<td class="mono-time">
								{#if item.durationSeconds > 0}
									{Math.floor(item.durationSeconds / 60)}:{(item.durationSeconds % 60)
										.toString()
										.padStart(2, '0')}
								{:else}
									—
								{/if}
							</td>
							<td>
								{#if item.status === 'approved'}
									<span class="status-pill ok">{statusLabel(item.status)}</span>
								{:else if item.status === 'pending_review'}
									<span class="status-pill warn">{statusLabel(item.status)}</span>
								{:else if item.status === 'published'}
									<span class="status-pill accent">{statusLabel(item.status)}</span>
								{:else}
									<span class="status-pill neutral">{statusLabel(item.status)}</span>
								{/if}
							</td>
							<td>
								{#if dlJob?.status === 'completed'}
									<span class="status-pill ok">Verified</span>
								{:else if dlJob?.status === 'downloading'}
									<span class="status-pill accent">
										Downloading {dlJob.totalBytes ? `${dlJob.percent.toFixed(0)}%` : '…'}
									</span>
								{:else if dlJob?.status === 'verifying'}
									<span class="status-pill accent">Verifying</span>
								{:else if dlJob?.status === 'queued'}
									<span class="status-pill warn">Queued</span>
								{:else if dlJob?.status === 'failed'}
									<span class="status-pill danger">Failed</span>
								{:else}
									<span class="status-pill neutral">Remote</span>
								{/if}
							</td>
							<td class="action-cell">
								{#if connected && onDownloadItem && dlJob?.status !== 'downloading' && dlJob?.status !== 'queued' && dlJob?.status !== 'verifying'}
									<button
										type="button"
										class="btn-row-action primary"
										onclick={() => onDownloadItem(item)}
									>
										{dlJob?.status === 'completed'
											? 'Re-verify'
											: dlJob?.status === 'failed'
												? 'Retry'
												: 'Download'}
									</button>
								{/if}
								<button
									type="button"
									class="btn-row-action"
									onclick={() => onInspect(item)}
									title="Play & inspect submission"
								>
									Play
								</button>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}
</section>

<style>
	.panel-toolbar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		flex-wrap: wrap;
	}

	.filter-controls {
		display: flex;
		gap: var(--space-2);
		flex: 1;
		flex-wrap: wrap;
	}

	.toolbar-right {
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}

	.search-input:focus {
		border-color: var(--color-accent-interactive);
		outline-offset: 1px;
	}
	.search-input {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
		padding: 8px 12px;
		flex: 1;
		min-width: 14rem;
		max-width: 24rem;
	}

	.select-input {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		padding: 8px 12px;
	}

	.toolbar-stats {
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}

	.meta-pills {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
		margin: 2px 0;
	}

	.source-badge,
	.tag-chip {
		cursor: pointer;
	}
	.tag-chip:hover {
		text-decoration: underline;
	}
	.tag-chip {
		font-size: var(--text-2xs);
		padding: 1px 6px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
	}

	.source-badge.ocmeco {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		font-weight: 600;
	}

	.table-container {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		overflow-x: auto;
	}

	.data-table {
		width: 100%;
		border-collapse: collapse;
		font-size: var(--text-xs);
		text-align: left;
	}

	.data-table th {
		background: var(--color-surface-sunken);
		color: var(--color-text-muted);
		font-weight: var(--weight-bold);
		padding: 10px 14px;
		border-bottom: 1px solid var(--color-border-subtle);
		text-transform: uppercase;
		font-size: var(--text-2xs);
		letter-spacing: var(--tracking-wide);
	}

	.data-table td {
		padding: 10px 14px;
		border-bottom: 1px solid var(--color-border-subtle);
		vertical-align: middle;
	}

	.primary-cell {
		display: flex;
		flex-direction: column;
		gap: 2px;
		max-width: 24rem;
		min-width: 0;
	}

	.item-title {
		font-weight: var(--weight-semibold);
		color: var(--color-text-primary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.creator-cell {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.creator-name {
		font-weight: var(--weight-semibold);
		color: var(--color-text-secondary);
	}

	.creator-email {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}

	.mono-time {
		font-family: var(--font-mono);
		color: var(--color-text-secondary);
	}

	.status-pill {
		display: inline-flex;
		align-items: center;
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		padding: 3px 8px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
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

	.status-pill.accent {
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive-border);
	}

	.status-pill.danger {
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
		border-color: var(--color-status-danger-border);
	}

	.status-pill.neutral {
		background: var(--color-surface-sunken);
		color: var(--color-text-muted);
	}

	.action-cell {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}

	.btn-primary-sm,
	.btn-row-action {
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		padding: 5px 10px;
		border-radius: var(--radius-md);
		cursor: pointer;
		white-space: nowrap;
	}

	.btn-primary-sm,
	.btn-row-action.primary {
		background: var(--color-accent-interactive-soft);
		border: 1px solid var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}

	.btn-row-action {
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-border-strong);
		color: var(--color-text-secondary);
	}

	.btn-row-action:hover,
	.btn-primary-sm:hover {
		color: var(--color-text-primary);
		border-color: var(--color-border-strong);
	}

	.submissions-empty {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		flex-wrap: wrap;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		padding: var(--space-3) 0;
	}

	.submissions-empty strong {
		color: var(--color-text-primary);
	}

	.empty-actions {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}

	.empty-stage {
		padding: var(--space-6) var(--space-4);
		border-radius: var(--radius-lg);
		border: 1px dashed var(--color-border-subtle);
		display: flex;
		justify-content: center;
	}

	.view-toggle {
		display: inline-flex;
		align-items: center;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		overflow: hidden;
		background: transparent;
	}

	.view-toggle-btn {
		border: none;
		background: transparent;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		padding: 5px 10px;
		cursor: pointer;
	}

	.view-toggle-btn.active {
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}

	.row-media-group {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-width: 0;
	}

	.row-thumb-btn {
		flex-shrink: 0;
		width: 64px;
		height: 40px;
		border-radius: var(--radius-md);
		overflow: hidden;
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
		padding: 0;
		cursor: pointer;
		display: grid;
		place-items: center;
	}

	.row-thumb {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.row-thumb-fallback {
		font-size: 11px;
		color: var(--color-text-muted);
	}

	.row-text-stack {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}
</style>
