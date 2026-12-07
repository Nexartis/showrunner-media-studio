<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { Badge, Button } from '$lib/components/ui';

	interface Props {
		qcPassed: boolean;
		qcChecks: Array<{ label: string; passed: boolean }>;
		reviewState: 'not_started' | 'approved' | 'rejected';
		handoffState: 'not_ready' | 'ready' | 'sending' | 'visible' | 'error';
		busy: boolean;
		decideCandidate: (decision: 'approve' | 'reject') => void;
		handoffToRic: () => void;
	}

	let {
		qcPassed,
		qcChecks,
		reviewState,
		handoffState,
		busy,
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

<section class="review-grid" aria-label="Candidate review and handoff">
	<article class="panel review-card">
		<div class="panel-heading">
			<div>
				<span class="step-number">04</span>
				<h2>Quality control</h2>
			</div>
			<Badge status={qcPassed ? 'success' : 'pending'}
				>{qcPassed ? 'Passed' : `Incomplete · ${passedCount}/${qcChecks.length}`}</Badge
			>
		</div>
		<ul class="qc-list">
			{#each qcChecks as check (check.label)}<li class:passed={check.passed}>
					<span>{check.passed ? '✓' : '·'}</span>{check.label}
				</li>{/each}
		</ul>
		<p class="fine-print">
			Raw 1080p output is preserved; the delivery master is separately finished to the channel
			profile.
		</p>
	</article>

	<article class="panel review-card">
		<div class="panel-heading">
			<div>
				<span class="step-number">05</span>
				<h2>Human decision</h2>
			</div>
			<Badge
				status={reviewState === 'approved'
					? 'success'
					: reviewState === 'rejected'
						? 'error'
						: 'default'}
				>{reviewState === 'approved'
					? 'Approved'
					: reviewState === 'rejected'
						? 'Rejected'
						: 'Required'}</Badge
			>
		</div>
		<p>Review brand fit, rights, channel suitability, and the exact output digest.</p>
		<div class="decision-actions">
			<Button
				variant="success"
				disabled={!qcPassed || busy}
				aria-describedby={qcPassed ? undefined : 'review-grid-approve-reason'}
				onclick={() => decideCandidate('approve')}>Approve exact candidate</Button
			><Button
				variant="danger"
				disabled={!qcPassed || busy}
				onclick={() => decideCandidate('reject')}>Reject</Button
			>
		</div>
		{#if !qcPassed}
			<p id="review-grid-approve-reason" class="approve-reason" role="note">{approveReason}</p>
		{/if}
		<p class="fine-print">
			Any byte-changing edit invalidates this decision and creates a successor version.
		</p>
	</article>

	<article class="panel review-card ric-card">
		<div class="panel-heading">
			<div>
				<span class="step-number">06</span>
				<h2>RIC handoff</h2>
			</div>
			<Badge
				status={handoffState === 'visible'
					? 'success'
					: handoffState === 'error'
						? 'error'
						: 'default'}
				>{handoffState === 'visible'
					? 'Visible (local projection)'
					: handoffState === 'sending'
						? 'Sending'
						: 'Not sent'}</Badge
			>
		</div>
		<p>Register the approved master as a team asset for Showrunner visibility.</p>
		<div class="handoff-path">
			<span>Studio custody</span><i>→</i><span>RIC</span><i>→</i><span>Showrunner</span>
		</div>
		<Button disabled={handoffState !== 'ready' || busy} onclick={handoffToRic}
			>{handoffState === 'sending'
				? 'Handing off…'
				: handoffState === 'visible'
					? 'Candidate visible'
					: 'Hand off approved master'}</Button
		>
		<p class="fine-print">Registration never schedules or airs the bumper.</p>
	</article>
</section>

<style>
	.panel {
		min-width: 0;
		border: 1px solid var(--color-surface-overlay);
		border-radius: 0.8rem;
		background: linear-gradient(155deg, rgba(23, 22, 27, 0.98), rgba(14, 14, 17, 0.98));
		box-shadow: inset 0 1px rgba(255, 255, 255, 0.025);
	}
	.review-grid {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 0.8rem;
		margin-top: 0.8rem;
	}
	.panel-heading {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.7rem;
		margin-bottom: 1rem;
	}
	.panel-heading > div {
		display: flex;
		align-items: center;
		gap: 0.62rem;
	}
	h2 {
		font-size: 0.88rem;
		margin: 0;
		letter-spacing: 0.01em;
	}
	.step-number {
		display: grid;
		place-items: center;
		width: 1.6rem;
		height: 1.6rem;
		border-radius: 0.45rem;
		color: var(--color-accent-signal);
		background: rgba(201, 255, 74, 0.08);
		border: 1px solid rgba(201, 255, 74, 0.16);
		font-size: 0.59rem;
		font-weight: 900;
	}
	.review-card {
		padding: 1rem;
		min-height: 225px;
		display: flex;
		flex-direction: column;
	}
	.review-card > p {
		color: var(--color-text-muted);
		font-size: 0.7rem;
		line-height: 1.55;
	}
	.qc-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.42rem;
	}
	.qc-list li {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		color: var(--color-text-muted);
		font-size: 0.64rem;
	}
	.qc-list li span {
		display: grid;
		place-items: center;
		width: 1rem;
		height: 1rem;
		border: 1px solid var(--color-border-strong);
		border-radius: 50%;
	}
	.qc-list li.passed {
		color: var(--color-accent-signal);
	}
	.qc-list li.passed span {
		border-color: rgba(201, 255, 74, 0.4);
		background: rgba(201, 255, 74, 0.08);
	}
	.fine-print {
		margin-top: auto !important;
		color: var(--color-text-faint) !important;
		font-size: 0.58rem !important;
	}
	.decision-actions {
		display: flex;
		gap: 0.5rem;
		flex-wrap: wrap;
		margin-top: 0.6rem;
	}
	.approve-reason {
		margin: 0.6rem 0 0;
		color: var(--color-status-warn);
		font-size: 0.68rem;
	}
	.handoff-path {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		margin: 0.7rem 0;
	}
	.handoff-path span {
		border: 1px solid var(--color-surface-raised);
		border-radius: 0.35rem;
		padding: 0.35rem 0.45rem;
		color: var(--color-text-secondary);
		background: var(--color-surface-bg);
		font-size: 0.58rem;
	}
	.handoff-path i {
		color: var(--color-accent-signal);
		font-style: normal;
	}
	.ric-card :global(button) {
		width: 100%;
	}
	@media (max-width: 1150px) {
		.review-grid {
			grid-template-columns: 1fr 1fr;
		}
		.ric-card {
			grid-column: 1 / -1;
		}
	}
	@media (max-width: 780px) {
		.review-grid {
			grid-template-columns: 1fr;
		}
		.ric-card {
			grid-column: auto;
		}
		.qc-list {
			grid-template-columns: 1fr;
		}
	}
</style>
