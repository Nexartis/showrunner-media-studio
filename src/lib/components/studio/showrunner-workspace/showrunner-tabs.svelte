<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';

	type ShowrunnerTab = 'submissions' | 'branded' | 'downloads' | 'ingest' | 'team' | 'splitsheets';

	interface Props {
		activeTab: ShowrunnerTab;
		contentCount: number;
		downloadCount: number;
		teamCount: number;
		onSelect: (tab: ShowrunnerTab) => void;
	}

	let { activeTab, contentCount, downloadCount, teamCount, onSelect }: Props = $props();
</script>

<nav class="showrunner-tabs" aria-label="Showrunner Sections">
	<button
		type="button"
		class="tab-btn"
		class:active={activeTab === 'submissions'}
		aria-pressed={activeTab === 'submissions'}
		onclick={() => onSelect('submissions')}
	>
		<StudioIcon name="inbox" size={14} />
		<span>Submissions & Media ({contentCount})</span>
	</button>
	<button
		type="button"
		class="tab-btn"
		class:active={activeTab === 'branded'}
		aria-pressed={activeTab === 'branded'}
		onclick={() => onSelect('branded')}
	>
		<StudioIcon name="library" size={14} />
		<span>Branded library</span>
	</button>
	<button
		type="button"
		class="tab-btn"
		class:active={activeTab === 'downloads'}
		aria-pressed={activeTab === 'downloads'}
		onclick={() => onSelect('downloads')}
	>
		<StudioIcon name="download" size={14} />
		<span>Download Manager ({downloadCount})</span>
	</button>
	<button
		type="button"
		class="tab-btn"
		class:active={activeTab === 'ingest'}
		aria-pressed={activeTab === 'ingest'}
		onclick={() => onSelect('ingest')}
	>
		<StudioIcon name="arrow-up" size={14} />
		<span>Intake & Fast Upload</span>
	</button>
	<button
		type="button"
		class="tab-btn"
		class:active={activeTab === 'team'}
		aria-pressed={activeTab === 'team'}
		onclick={() => onSelect('team')}
	>
		<StudioIcon name="users" size={14} />
		<span>Team & Assignments ({teamCount})</span>
	</button>
	<button
		type="button"
		class="tab-btn"
		class:active={activeTab === 'splitsheets'}
		aria-pressed={activeTab === 'splitsheets'}
		onclick={() => onSelect('splitsheets')}
	>
		<StudioIcon name="file-text" size={14} />
		<span>Split Sheets & DIDs</span>
	</button>
</nav>

<style>
	.showrunner-tabs {
		display: flex;
		background: var(--color-surface-sunken);
		border-bottom: 1px solid var(--color-surface-raised);
		padding: 0 20px;
		gap: 6px;
		flex-shrink: 0;
	}

	.tab-btn {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		background: transparent;
		border: none;
		border-bottom: 2px solid transparent;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		padding: 10px 14px;
		cursor: pointer;
		transition:
			color var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard);
	}

	.tab-btn:hover {
		color: var(--color-text-primary);
	}

	.tab-btn.active {
		color: var(--color-accent-interactive);
		border-bottom-color: var(--color-accent-interactive);
	}
</style>
