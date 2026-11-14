<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type { ShowrunnerTeamMember } from '$lib/showrunner/contracts';

	interface Props {
		teamMembers: ShowrunnerTeamMember[];
		onToggleStatus: (memberId: string) => void;
	}

	let { teamMembers, onToggleStatus }: Props = $props();
</script>

<section class="panel-section">
	<div class="panel-header-row">
		<h2 class="panel-heading">Production Team & Review Load</h2>
		<span class="panel-subheading">
			Preview assignment counters and workload balancing for directors, editors, and curators.
		</span>
	</div>

	<p class="panel-note" role="note">
		Preview only: assignments and status changes are held in this view and are not persisted.
	</p>

	<div class="team-grid">
		{#each teamMembers as member (member.id)}
			<div class="team-card">
				<div class="team-header-row">
					<div class="member-identity">
						<span class="member-name">{member.name}</span>
						<span class="member-role-badge">{member.role}</span>
					</div>
					<span class="member-status-pill" class:active={member.status === 'active'}>
						{member.status.toUpperCase()}
					</span>
				</div>

				<span class="member-email">{member.email}</span>

				<div class="workload-meter">
					<div class="meter-labels">
						<span>Assigned Queue</span>
						<span class="load-count">{member.assignedCount} tasks</span>
					</div>
					<div class="meter-track">
						<div
							class="meter-fill"
							style="width: {Math.min(100, (member.assignedCount / 8) * 100)}%"
						></div>
					</div>
				</div>

				<div class="team-card-actions">
					<button type="button" class="btn-row-action" onclick={() => onToggleStatus(member.id)}>
						Toggle Status ({member.status === 'active' ? 'Set Away' : 'Set Active'})
					</button>
				</div>
			</div>
		{/each}
	</div>
</section>

<style>
	.panel-note {
		margin: 0;
		font-size: 11px;
		color: var(--color-text-muted);
	}

	.team-grid {
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		gap: 16px;
	}

	.team-card {
		background: var(--color-surface-bg);
		border: 1px solid var(--color-surface-raised);
		border-radius: 8px;
		padding: 16px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.team-header-row {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
	}

	.member-identity {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.member-name {
		font-weight: 700;
		font-size: 14px;
		color: var(--color-text-primary);
	}

	.member-role-badge {
		font-size: 10px;
		text-transform: uppercase;
		font-weight: 700;
		color: var(--color-accent-interactive);
	}

	.member-status-pill {
		font-size: 9px;
		font-weight: 700;
		padding: 2px 6px;
		border-radius: 4px;
		background: var(--color-border-strong);
		color: var(--color-text-muted);
	}

	.member-status-pill.active {
		background: rgba(16, 185, 129, 0.2);
		color: var(--color-status-ok);
	}

	.member-email {
		font-size: 11px;
		color: var(--color-text-muted);
	}

	.workload-meter {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.meter-labels {
		display: flex;
		justify-content: space-between;
		font-size: 11px;
		color: var(--color-text-muted);
	}

	.load-count {
		font-weight: 700;
		color: var(--color-text-primary);
	}

	.meter-track {
		height: 6px;
		background: var(--color-surface-raised);
		border-radius: 3px;
		overflow: hidden;
	}

	.meter-fill {
		height: 100%;
		background: var(--color-accent-interactive);
		border-radius: 3px;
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
