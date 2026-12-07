<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { Badge, Button } from '$lib/components/ui';

	interface Props {
		qcPassed: boolean;
		qcChecks: Array<{ label: string; passed: boolean }>;
		busy: boolean;
		reviewState: 'not_started' | 'approved' | 'rejected';
		handoffState: 'not_ready' | 'ready' | 'sending' | 'visible' | 'error';
		decideCandidate: (decision: 'approve' | 'reject') => void;
		handoffToRic: () => void;
	}

	let {
		qcPassed,
		qcChecks,
		busy,
		reviewState,
		handoffState,
		decideCandidate,
		handoffToRic
	}: Props = $props();

	const passedCount = $derived(qcChecks.filter((check) => check.passed).length);
	const failingChecks = $derived(
		qcChecks.filter((check) => !check.passed).map((check) => check.label)
	);
	const approveReason = $derived(
		failingChecks.length > 0
			? `Approval requires: ${failingChecks.join('; ')}.`
			: 'Approval requires measured delivery evidence for this exact candidate.'
	);
</script>

<section class="review-flow" aria-label="Candidate review and handoff">
	<div>
		<h2>Quality check</h2>
		<Badge status={qcPassed ? 'success' : 'pending'}
			>{qcPassed ? 'Passed' : `Incomplete · ${passedCount}/${qcChecks.length}`}</Badge
		>
	</div>
	<ul>
		{#each qcChecks as check (check.label)}<li class:passed={check.passed}>
				<span>{check.passed ? '✓' : '·'}</span>{check.label}
			</li>{/each}
	</ul>
	<div class="review-actions">
		<Button
			variant="success"
			disabled={!qcPassed || busy}
			aria-describedby={qcPassed ? undefined : 'review-flow-approve-reason'}
			onclick={() => decideCandidate('approve')}>Approve exact candidate</Button
		><Button variant="danger" disabled={!qcPassed || busy} onclick={() => decideCandidate('reject')}
			>Reject</Button
		>
	</div>
	{#if !qcPassed}
		<p id="review-flow-approve-reason" class="approve-reason" role="note">{approveReason}</p>
	{/if}
	{#if reviewState === 'approved'}<div class="handoff-row">
			<Badge status="success">Approved</Badge><Button
				disabled={busy || handoffState === 'visible'}
				onclick={handoffToRic}
				>{handoffState === 'visible'
					? 'Visible (local projection)'
					: 'Hand off approved master'}</Button
			>
		</div>{/if}
</section>

<style>
	.review-flow {
		border: 1px solid var(--color-border-strong);
		border-radius: 18px;
		background: var(--color-surface-inset);
		box-shadow: 0 18px 70px rgba(0, 0, 0, 0.28);
		margin-top: 1rem;
		padding: 1.2rem;
	}
	.review-flow > div:first-child,
	.handoff-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.8rem;
	}
	.review-flow h2 {
		margin: 0;
	}
	.review-flow ul {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.6rem;
		padding: 0;
		list-style: none;
	}
	.review-flow li {
		display: flex;
		gap: 0.45rem;
		color: var(--color-text-muted);
		font-size: 0.875rem;
	}
	.review-flow li.passed {
		color: var(--color-status-ok);
	}
	.review-actions {
		display: flex;
		gap: 0.7rem;
		flex-wrap: wrap;
		margin: 1rem 0;
	}
	.approve-reason {
		margin: 0 0 0.8rem;
		color: var(--color-status-warn);
		font-size: 0.8rem;
	}
	@media (max-width: 680px) {
		.review-flow ul {
			grid-template-columns: 1fr;
		}
	}
</style>
