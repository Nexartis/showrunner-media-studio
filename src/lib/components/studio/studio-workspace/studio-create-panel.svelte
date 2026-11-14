<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { Button } from '$lib/components/ui';

	interface Props {
		briefReady: boolean;
		isFixtureMode: boolean;
		approvedSpendLabel: string;
		approvedMaxUsd: number;
		liveSpendUnlocked: boolean;
		spendCeilingUsd: number | undefined;
		spendApproved: boolean;
		generationReady: boolean;
		promptReady: boolean;
		busy: boolean;
		saveState: 'loading' | 'saved' | 'saving' | 'error';
		realSpendLocked: boolean | undefined;
		setSpendApproval: (checked: boolean) => void;
		submitGeneration: () => void;
	}

	let {
		briefReady,
		isFixtureMode,
		approvedSpendLabel,
		approvedMaxUsd = $bindable(1.25),
		liveSpendUnlocked,
		spendCeilingUsd,
		spendApproved,
		generationReady,
		promptReady,
		busy,
		saveState,
		realSpendLocked,
		setSpendApproval,
		submitGeneration
	}: Props = $props();
</script>

<section class="create-panel" aria-labelledby="create-title">
	<div class="section-heading">
		<div>
			<h2 id="create-title">Review & create</h2>
			<p>
				{briefReady
					? 'Your exact request is ready.'
					: 'Complete the highlighted direction and rights.'}
			</p>
		</div>
		<strong>{isFixtureMode ? '$0' : approvedSpendLabel}</strong>
	</div>
	{#if liveSpendUnlocked}
		<label
			>Maximum spend in USD<input
				type="number"
				min="0.01"
				max={spendCeilingUsd}
				step="0.01"
				bind:value={approvedMaxUsd}
			/></label
		>
	{/if}
	<label class="focus-approval"
		><input
			type="checkbox"
			aria-label={isFixtureMode
				? 'I approve one $0 fixture generation'
				: `I approve up to ${approvedSpendLabel} for one live generation`}
			checked={spendApproved}
			disabled={!generationReady || !promptReady}
			onchange={(event) => setSpendApproval(event.currentTarget.checked)}
		/><span
			>{isFixtureMode
				? 'Approve one $0 test generation'
				: `Approve up to ${approvedSpendLabel} for this exact request`}</span
		></label
	>
	<Button
		size="lg"
		class="launch-button"
		disabled={!briefReady || !spendApproved || busy || saveState !== 'saved' || !generationReady}
		onclick={submitGeneration}
		>{busy
			? 'Working…'
			: isFixtureMode
				? 'Create fixture candidate · $0'
				: realSpendLocked
					? 'Live generation locked'
					: 'Create live candidate'}</Button
	>
</section>

<style>
	.create-panel {
		margin-top: 1rem;
		padding: 1rem;
		border: 1px solid rgba(201, 255, 74, 0.25);
		border-radius: 12px;
		background: rgba(201, 255, 74, 0.035);
		display: flex;
		flex-direction: column;
		gap: 0.85rem;
	}
	.section-heading {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
	}
	.section-heading h2,
	.section-heading p {
		margin: 0;
	}
	.section-heading h2 {
		font-size: 1.05rem;
	}
	.section-heading > strong {
		color: var(--color-accent-signal);
		font-size: 0.95rem;
	}
	.section-heading p {
		color: var(--color-text-muted);
		font-size: 0.875rem;
		line-height: 1.5;
	}
	.create-panel > label {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		color: var(--color-text-muted);
		font-size: 0.875rem;
		font-weight: 700;
	}
	input {
		width: 100%;
		min-height: 44px;
		border: 1px solid var(--color-border-strong);
		border-radius: 10px;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		padding: 0.75rem;
		font-size: 1rem;
		line-height: 1.5;
		resize: vertical;
	}
	.focus-approval {
		display: flex !important;
		flex-direction: row !important;
		align-items: flex-start;
		gap: 0.7rem !important;
		min-height: 44px;
		cursor: pointer;
	}
	.focus-approval input {
		width: 22px;
		height: 22px;
		min-height: 22px;
		flex: none;
		accent-color: var(--color-accent-signal);
	}
	.focus-approval span {
		font-size: 0.95rem;
		font-weight: 700;
	}
	input:focus {
		border-color: var(--color-accent-signal);
		outline: 2px solid rgba(201, 255, 74, 0.12);
	}
	input:focus-visible {
		outline: 3px solid var(--color-accent-signal);
		outline-offset: 3px;
	}
</style>
