<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	interface Props {
		contentCount: number;
		approvedCount: number;
		pendingCount: number;
		downloadCount: number;
		activeDownloadsCount: number;
		splitResolved: boolean;
		activeMemberCount: number;
		teamCount: number;
		onOpenCompilation: () => void;
		onAutoDistribute: () => void;
		onQueueDownloadAll: () => void;
	}

	let {
		contentCount,
		approvedCount,
		pendingCount,
		downloadCount,
		activeDownloadsCount,
		splitResolved,
		activeMemberCount,
		teamCount,
		onOpenCompilation,
		onAutoDistribute,
		onQueueDownloadAll
	}: Props = $props();
</script>

<section class="kpi-command-strip">
	<div class="kpi-grid">
		<div class="kpi-card">
			<span class="kpi-label">SUBMISSIONS</span>
			<span class="kpi-value">{contentCount}</span>
			<span class="kpi-sub">{approvedCount} cleared for air</span>
		</div>
		<div class="kpi-card">
			<span class="kpi-label">PENDING REVIEW</span>
			<span class="kpi-value amber">{pendingCount}</span>
			<span class="kpi-sub">awaiting signoff</span>
		</div>
		<div class="kpi-card">
			<span class="kpi-label">DOWNLOAD QUEUE</span>
			<span class="kpi-value cyan">{downloadCount}</span>
			<span class="kpi-sub">{activeDownloadsCount} active transfer</span>
		</div>
		<div class="kpi-card">
			<span class="kpi-label">SPLIT SHEETS</span>
			<span class="kpi-value" class:green={splitResolved}>
				{splitResolved ? '100%' : 'LOCKED'}
			</span>
			<span class="kpi-sub">
				{splitResolved ? 'Identity-bound · Balanced' : 'Awaiting OCME identity evidence'}
			</span>
		</div>
		<div class="kpi-card">
			<span class="kpi-label">TEAM CAPACITY</span>
			<span class="kpi-value">{activeMemberCount} / {teamCount}</span>
			<span class="kpi-sub">Active Producers</span>
		</div>
	</div>

	<!-- Operator workflow actions -->
	<div class="one-click-bar">
		<div class="one-click-left">
			<span class="one-click-title">REAL OPERATOR WORKFLOW:</span>
			<span class="panel-subheading">Render locally, verify artifact evidence, then publish.</span>
		</div>

		<div class="one-click-actions">
			<button
				type="button"
				class="btn-flow-primary"
				onclick={onOpenCompilation}
				title="Open the native compilation workstation for a real render with artifact evidence"
			>
				🎬 Open Real Compilation Workstation
			</button>
			<button
				type="button"
				class="btn-flow-secondary"
				onclick={onAutoDistribute}
				title="Evenly distribute unassigned submissions across active team members"
			>
				👥 Auto-Distribute
			</button>
			<button
				type="button"
				class="btn-flow-secondary"
				onclick={onQueueDownloadAll}
				title="Batch queue download of all approved media assets and metadata"
			>
				⬇️ Download Approved ({approvedCount})
			</button>
		</div>
	</div>
</section>

<style>
	.kpi-command-strip {
		display: flex;
		flex-direction: column;
		background: var(--color-surface-bg);
		border-bottom: 1px solid var(--color-surface-raised);
		padding: 14px 20px;
		gap: 12px;
		flex-shrink: 0;
	}

	.kpi-grid {
		display: grid;
		grid-template-columns: repeat(5, 1fr);
		gap: 12px;
	}

	.kpi-card {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-surface-raised);
		border-radius: 8px;
		padding: 10px 14px;
		display: flex;
		flex-direction: column;
	}

	.kpi-label {
		font-size: 10px;
		font-weight: 700;
		letter-spacing: 0.08em;
		/* --color-text-muted on --color-surface-inset = 7.35:1 (axe color-contrast). */
		color: var(--color-text-muted);
	}

	.kpi-value {
		font-size: 22px;
		font-weight: 800;
		color: var(--color-text-primary);
		font-family: 'JetBrains Mono', monospace;
	}

	.kpi-value.amber {
		color: var(--color-status-warn);
	}
	.kpi-value.cyan {
		color: var(--color-accent-interactive);
	}
	.kpi-value.green {
		color: var(--color-status-ok);
	}

	.kpi-sub {
		font-size: 11px;
		color: var(--color-text-muted);
	}

	.one-click-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-strong);
		border-radius: 8px;
		padding: 10px 16px;
	}

	.one-click-left {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.one-click-title {
		font-size: 11px;
		font-weight: 800;
		color: var(--color-text-secondary);
		letter-spacing: 0.05em;
	}

	.one-click-actions {
		display: flex;
		gap: 8px;
	}
</style>
