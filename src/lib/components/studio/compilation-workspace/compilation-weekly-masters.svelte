<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	interface WeeklyMasterItem {
		num: number;
		id: string;
		title: string;
		theme: string;
		durationSeconds: number;
		byteLength: number;
		sha256: string;
		outputPath: string;
		contentDid: string;
		splitSheet?: {
			allocations: Array<{ creatorName: string; percentage: number; role: string }>;
			isBalanced: boolean;
			totalPercentage?: number;
		};
	}

	interface Props {
		masters: WeeklyMasterItem[];
		selectedMaster: WeeklyMasterItem | null;
		onOpen: (master: WeeklyMasterItem) => void;
	}

	let { masters, selectedMaster, onOpen }: Props = $props();
</script>

<div class="weekly-masters-bar">
	<span class="weekly-masters-label"
		>{masters.length} {masters.length === 1 ? 'MASTER' : 'MASTERS'} THIS WEEK:</span
	>
	<div class="weekly-masters-buttons">
		{#each masters as master (master.id)}
			<button
				type="button"
				class="weekly-master-btn"
				class:active={selectedMaster?.id === master.id}
				onclick={() => onOpen(master)}
				title="{master.title} · {master.durationSeconds}s · Click to watch & review"
			>
				<span class="master-num">{master.num}</span>
				<span class="master-title">{master.title.split('·')[0].trim()}</span>
				<span class="master-dur">{master.durationSeconds}s</span>
			</button>
		{/each}
	</div>
</div>

<style>
	/* Weekly Masters Bar */
	.weekly-masters-bar {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		padding: 0.5rem 1rem;
		background: var(--color-surface-raised);
		border-bottom: 1px solid var(--color-border-subtle);
		overflow-x: auto;
	}

	.weekly-masters-label {
		font-family: var(--font-mono);
		font-size: 0.7rem;
		font-weight: 700;
		letter-spacing: 0.05em;
		color: var(--color-brand-primary);
		white-space: nowrap;
	}

	.weekly-masters-buttons {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}

	.weekly-master-btn {
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
		padding: 4px 10px;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		color: var(--color-text-primary);
		font-size: 0.75rem;
		cursor: pointer;
		transition: all 0.15s ease;
		white-space: nowrap;
	}

	.weekly-master-btn:hover {
		border-color: var(--color-brand-primary);
		background: var(--color-surface-overlay);
		transform: translateY(-1px);
	}

	.weekly-master-btn.active {
		border-color: var(--color-brand-primary);
		background: var(--color-surface-overlay);
	}

	.weekly-master-btn .master-num {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 18px;
		height: 18px;
		border-radius: 50%;
		background: var(--color-brand-primary);
		color: var(--color-text-inverse);
		font-size: 0.65rem;
		font-weight: 800;
	}

	.weekly-master-btn .master-title {
		max-width: 18ch;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.weekly-master-btn .master-dur {
		font-family: var(--font-mono);
		font-size: 0.68rem;
		color: var(--color-accent-interactive);
	}
</style>
