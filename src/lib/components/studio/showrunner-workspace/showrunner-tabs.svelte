<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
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
		📥 Submissions & Media ({contentCount})
	</button>
	<button
		type="button"
		class="tab-btn"
		class:active={activeTab === 'branded'}
		aria-pressed={activeTab === 'branded'}
		onclick={() => onSelect('branded')}
	>
		Branded library
	</button>
	<button
		type="button"
		class="tab-btn"
		class:active={activeTab === 'downloads'}
		aria-pressed={activeTab === 'downloads'}
		onclick={() => onSelect('downloads')}
	>
		⬇️ Download Manager ({downloadCount})
	</button>
	<button
		type="button"
		class="tab-btn"
		class:active={activeTab === 'ingest'}
		aria-pressed={activeTab === 'ingest'}
		onclick={() => onSelect('ingest')}
	>
		⬆️ Intake & Fast Upload
	</button>
	<button
		type="button"
		class="tab-btn"
		class:active={activeTab === 'team'}
		aria-pressed={activeTab === 'team'}
		onclick={() => onSelect('team')}
	>
		👥 Team & Assignments ({teamCount})
	</button>
	<button
		type="button"
		class="tab-btn"
		class:active={activeTab === 'splitsheets'}
		aria-pressed={activeTab === 'splitsheets'}
		onclick={() => onSelect('splitsheets')}
	>
		📜 Split Sheets & DIDs (Auto)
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
		background: transparent;
		border: none;
		border-bottom: 2px solid transparent;
		color: var(--color-text-muted);
		font-size: 13px;
		font-weight: 600;
		padding: 12px 16px;
		cursor: pointer;
		transition: all 0.15s;
	}

	.tab-btn:hover {
		color: var(--color-text-primary);
	}

	.tab-btn.active {
		color: var(--color-accent-interactive);
		border-bottom-color: var(--color-accent-interactive);
	}
</style>
