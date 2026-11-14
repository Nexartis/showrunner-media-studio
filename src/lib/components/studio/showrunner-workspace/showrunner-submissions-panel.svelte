<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type { ShowrunnerContentItem, ShowrunnerTeamMember } from '$lib/showrunner/contracts';

	interface Props {
		filteredContent: ShowrunnerContentItem[];
		totalCount: number;
		teamMembers: ShowrunnerTeamMember[];
		genres: string[];
		searchQuery: string;
		statusFilter: string;
		genreFilter: string;
		onAssignChange: (contentDid: string, memberId: string | null) => void;
		onInspect: (item: ShowrunnerContentItem) => void;
		onOpenSplits: (item: ShowrunnerContentItem) => void;
	}

	let {
		filteredContent,
		totalCount,
		teamMembers,
		genres,
		searchQuery = $bindable(''),
		statusFilter = $bindable('all'),
		genreFilter = $bindable('all'),
		onAssignChange,
		onInspect,
		onOpenSplits
	}: Props = $props();

	const STATUS_LABELS: Record<ShowrunnerContentItem['status'], string> = {
		draft: 'Draft',
		pending_review: 'Pending review',
		approved: 'Approved',
		rejected: 'Rejected',
		published: 'Archived (Showrunner)'
	};

	function statusLabel(status: string): string {
		return STATUS_LABELS[status as ShowrunnerContentItem['status']] ?? status.replaceAll('_', ' ');
	}

	function splitTotal(item: ShowrunnerContentItem): number {
		const total = (item.splitSheet?.allocations ?? []).reduce(
			(sum, allocation) => sum + allocation.percentage,
			0
		);
		return Number(total.toFixed(2));
	}

	function clearFilters(): void {
		searchQuery = '';
		statusFilter = 'all';
		genreFilter = 'all';
	}

	function assignmentNoteId(contentDid: string): string {
		return `assignment-preview-${contentDid.replace(/[^a-zA-Z0-9_-]/gu, '-')}`;
	}
</script>

<section class="panel-section">
	<div class="panel-toolbar">
		<div class="filter-controls">
			<input
				type="text"
				class="search-input"
				aria-label="Search submissions by title, artist, genre, or DID"
				placeholder="Search by title, artist, genre, or DID..."
				bind:value={searchQuery}
			/>
			<select class="select-input" aria-label="Filter by status" bind:value={statusFilter}>
				<option value="all">All statuses</option>
				<option value="approved">Approved</option>
				<option value="pending_review">Pending review</option>
				<option value="published">Archived (Showrunner)</option>
			</select>
			<select class="select-input" aria-label="Filter by genre" bind:value={genreFilter}>
				<option value="all">All genres</option>
				{#each genres as genre (genre)}
					<option value={genre}>{genre}</option>
				{/each}
			</select>
		</div>
		<div class="toolbar-stats">
			Showing {filteredContent.length} of {totalCount} submissions
		</div>
	</div>

	<div class="table-container">
		<table class="data-table">
			<thead>
				<tr>
					<th>Media Work</th>
					<th>Contributing Creator</th>
					<th>Genre / Format</th>
					<th>Duration</th>
					<th>Status</th>
					<th>Producer (preview)</th>
					<th>Auto Split</th>
					<th>Actions</th>
				</tr>
			</thead>
			<tbody>
				{#each filteredContent as item (item.contentDid)}
					<tr>
						<td class="primary-cell">
							<div class="item-title-row">
								<span class="item-title">{item.title}</span>
							</div>
							<span class="did-code-sub">{item.contentDid}</span>
						</td>
						<td>
							<div class="creator-cell">
								<span class="creator-name">{item.creatorName}</span>
								<span class="creator-email">{item.creatorEmail}</span>
							</div>
						</td>
						<td>
							<span class="genre-pill">{item.genre}</span>
						</td>
						<td class="mono-time">
							{Math.floor(item.durationSeconds / 60)}:{(item.durationSeconds % 60)
								.toString()
								.padStart(2, '0')}
						</td>
						<td>
							{#if item.status === 'approved'}
								<span class="status-pill green">✓ {statusLabel(item.status)}</span>
							{:else if item.status === 'pending_review'}
								<span class="status-pill amber">⏳ {statusLabel(item.status)}</span>
							{:else if item.status === 'published'}
								<span class="status-pill cyan">{statusLabel(item.status)}</span>
							{:else}
								<span class="status-pill gray">{statusLabel(item.status)}</span>
							{/if}
						</td>
						<td>
							<select
								class="assign-select"
								aria-label={`Preview assignment for ${item.title}; not persisted`}
								aria-describedby={assignmentNoteId(item.contentDid)}
								value={item.assignedTo || ''}
								onchange={(e) =>
									onAssignChange(item.contentDid, (e.target as HTMLSelectElement).value || null)}
							>
								<option value="">(Unassigned)</option>
								{#each teamMembers as member (member.id)}
									<option value={member.id}>
										{member.name} ({member.role})
									</option>
								{/each}
							</select>
							<span class="assignment-preview-note" id={assignmentNoteId(item.contentDid)}>
								Preview only — not persisted
							</span>
						</td>
						<td>
							{#if item.splitSheet && item.splitSheet.allocations.length > 0}
								<button type="button" class="split-pill-btn" onclick={() => onOpenSplits(item)}>
									{item.splitSheet.allocations.length} splits ({splitTotal(item)}%)
								</button>
							{:else}
								<span class="split-pill-btn auto">{splitTotal(item)}% solo</span>
							{/if}
						</td>
						<td class="action-cell">
							<button
								type="button"
								class="btn-row-action"
								onclick={() => onInspect(item)}
								title="Inspect Video & Technical Metadata"
							>
								👁️ Inspect
							</button>
						</td>
					</tr>
				{:else}
					<tr>
						<td colspan="8">
							<div class="submissions-empty" role="status">
								<strong>No submissions match these filters.</strong>
								<span>
									{totalCount === 0
										? 'No Showrunner submissions are available yet.'
										: `Showing 0 of ${totalCount} submissions.`}
								</span>
								<button type="button" class="btn-row-action" onclick={clearFilters}>
									Clear filters
								</button>
							</div>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
</section>

<style>
	.panel-toolbar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
	}

	.filter-controls {
		display: flex;
		gap: 10px;
		flex: 1;
	}

	.search-input {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-surface-raised);
		border-radius: 6px;
		color: var(--color-text-secondary);
		font-size: 12px;
		padding: 8px 12px;
		flex: 1;
		max-width: 380px;
	}

	.select-input {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-surface-raised);
		border-radius: 6px;
		color: var(--color-text-secondary);
		font-size: 12px;
		padding: 8px 12px;
	}

	.toolbar-stats {
		font-size: 12px;
		color: var(--color-text-muted);
	}

	.table-container {
		background: var(--color-surface-bg);
		border: 1px solid var(--color-surface-raised);
		border-radius: 8px;
		overflow-x: auto;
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

	.primary-cell {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.item-title {
		font-weight: 700;
		color: var(--color-text-primary);
	}

	.did-code-sub {
		font-size: 10px;
		font-family: 'JetBrains Mono', monospace;
		color: var(--color-text-muted);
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

	.genre-pill {
		font-size: 11px;
		padding: 3px 8px;
		border-radius: 4px;
		background: var(--color-surface-raised);
		color: var(--color-text-muted);
	}

	.mono-time {
		font-family: 'JetBrains Mono', monospace;
		color: var(--color-text-secondary);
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

	.status-pill.gray {
		background: var(--color-surface-raised);
		color: var(--color-text-muted);
	}

	.assign-select {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-strong);
		color: var(--color-text-secondary);
		font-size: 11px;
		border-radius: var(--radius-sm);
		padding: 4px 8px;
	}

	.assignment-preview-note {
		display: block;
		margin-top: 3px;
		color: var(--color-text-muted);
		font-size: 9px;
	}

	.split-pill-btn {
		background: rgba(139, 92, 246, 0.15);
		border: 1px solid rgba(139, 92, 246, 0.4);
		color: var(--color-brand-accent);
		font-size: 11px;
		font-weight: 600;
		padding: 4px 8px;
		border-radius: 4px;
		cursor: pointer;
	}

	.split-pill-btn.auto {
		background: var(--color-surface-raised);
		color: var(--color-text-muted);
		border-color: var(--color-border-strong);
		cursor: default;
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

	.submissions-empty {
		display: flex;
		align-items: center;
		gap: 12px;
		flex-wrap: wrap;
		color: var(--color-text-muted);
		font-size: 12px;
	}

	.submissions-empty strong {
		color: var(--color-text-primary);
	}

	.btn-row-action:hover {
		background: var(--color-border-strong);
		color: var(--color-text-primary);
	}
</style>
