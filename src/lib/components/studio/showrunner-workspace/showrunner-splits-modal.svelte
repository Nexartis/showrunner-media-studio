<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import { openModal } from '$lib/studio/modal-focus';
	import type { ShowrunnerContentItem } from '$lib/showrunner/contracts';

	interface Props {
		open: boolean;
		item: ShowrunnerContentItem | null;
		onClose: () => void;
		onCopy: (item: ShowrunnerContentItem) => void;
	}

	let { open, item, onClose, onCopy }: Props = $props();
</script>

{#if open && item}
	{@const content = item}
	<dialog
		class="modal-dialog"
		aria-labelledby="showrunner-splits-title"
		use:openModal
		oncancel={(e) => {
			e.preventDefault();
			onClose();
		}}
		onclick={(e) => {
			if (e.target === e.currentTarget) onClose();
		}}
	>
		<div class="modal-header">
			<h3 class="modal-title" id="showrunner-splits-title">
				Split Sheet Details · {content.title}
			</h3>
			<button type="button" class="btn-close" onclick={onClose}> ✕ </button>
		</div>
		<div class="modal-body">
			<p class="panel-subheading">
				Split allocations for this work. No payout or playout routing is performed by Media Studio.
				A creator without a bound DID shows as unbound; Media Studio never mints one.
			</p>

			<div class="allocations-table-container">
				<table class="data-table">
					<thead>
						<tr>
							<th>Participant</th>
							<th>Role</th>
							<th>Percentage</th>
						</tr>
					</thead>
					<tbody>
						{#each content.splitSheet?.allocations ?? [] as alloc (alloc.creatorEmail + alloc.role)}
							<tr>
								<td>
									<div class="creator-cell">
										<span class="creator-name">{alloc.creatorName}</span>
										<span class="creator-email">{alloc.creatorEmail}</span>
									</div>
								</td>
								<td>
									<span class="role-pill" class:primary={alloc.role === 'primary'}>
										{alloc.role}
									</span>
								</td>
								<td class="percentage-cell">
									<span class="percentage-text">{alloc.percentage}%</span>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>

			<div class="modal-actions-bar">
				<button type="button" class="btn-flow-secondary" onclick={() => onCopy(content)}>
					<StudioIcon name="copy" size={14} />
					<span>Copy Split Sheet JSON</span>
				</button>
				<button type="button" class="btn-flow-primary" onclick={onClose}> Close </button>
			</div>
		</div>
	</dialog>
{/if}

<style>
	.modal-dialog {
		background: var(--color-surface-bg);
		border: 1px solid var(--color-border-strong);
		border-radius: 10px;
		width: 580px;
		max-width: 90vw;
		max-height: 90vh;
		padding: 0;
		color: var(--color-text-secondary);
		box-shadow: 0 20px 40px rgba(0, 0, 0, 0.8);
		overflow: hidden;
	}

	.modal-dialog::backdrop {
		background: rgba(0, 0, 0, 0.75);
		backdrop-filter: blur(4px);
	}

	.modal-title {
		font-size: 15px;
		font-weight: 800;
		color: var(--color-text-primary);
		margin: 0;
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

	.percentage-text {
		font-family: 'JetBrains Mono', monospace;
		font-size: 11px;
		font-weight: 700;
		color: var(--color-brand-accent);
	}

	.role-pill {
		font-size: 10px;
		text-transform: uppercase;
		font-weight: 700;
		padding: 2px 6px;
		border-radius: 4px;
		background: var(--color-surface-raised);
		color: var(--color-text-muted);
	}

	.role-pill.primary {
		background: rgba(56, 189, 248, 0.2);
		color: var(--color-accent-interactive);
	}
</style>
