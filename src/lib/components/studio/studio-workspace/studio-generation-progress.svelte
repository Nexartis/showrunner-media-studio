<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { Button } from '$lib/components/ui';
	import GenerationStatus from '../GenerationStatus.svelte';
	import type { StudioGenerationJob } from '../generation-mode';

	interface Props {
		jobStatus: StudioGenerationJob['status'];
		activeProgress: boolean;
		progressValue: number;
		progressCopy: string;
		showRecovery: boolean;
		isFixtureMode: boolean;
		canCancel: boolean;
		busy: boolean;
		reconcileUnknown: () => void;
		checkProgress: () => void;
		cancelJob: () => void;
	}

	let {
		jobStatus,
		activeProgress,
		progressValue,
		progressCopy,
		showRecovery,
		isFixtureMode,
		canCancel,
		busy,
		reconcileUnknown,
		checkProgress,
		cancelJob
	}: Props = $props();
</script>

<section class="progress-card" aria-live="polite">
	<div><span>Current generation</span><GenerationStatus state={jobStatus} /></div>
	{#if activeProgress}
		<div class="generation-progress">
			<progress max="1" value={progressValue} aria-label="Generation finishing progress"></progress>
			<span>{progressCopy}</span>
		</div>
	{/if}
	{#if showRecovery && isFixtureMode}<Button
			variant="secondary"
			size="sm"
			onclick={reconcileUnknown}
			disabled={busy}>Find original job</Button
		>{:else if !['ready_for_review', 'cancelled', 'failed', 'expired'].includes(jobStatus)}<Button
			variant="secondary"
			size="sm"
			onclick={checkProgress}
			disabled={busy}>Check progress</Button
		>{/if}{#if canCancel}<Button variant="ghost" size="sm" onclick={cancelJob} disabled={busy}
			>Cancel queued generation</Button
		>{/if}
</section>

<style>
	.progress-card {
		margin-top: 1rem;
		padding: 1rem;
		border: 1px solid rgba(201, 255, 74, 0.25);
		border-radius: 12px;
		background: rgba(201, 255, 74, 0.035);
		display: flex;
		align-items: center;
		gap: 0.7rem;
		flex-wrap: wrap;
	}
	.progress-card > div {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		margin-right: auto;
	}
	.progress-card .generation-progress {
		display: grid;
		grid-template-columns: minmax(8rem, 1fr) auto;
		align-items: center;
		gap: 0.55rem;
		width: 100%;
	}
	.generation-progress progress {
		width: 100%;
		accent-color: var(--color-accent-signal);
	}
	.generation-progress span {
		color: var(--color-text-secondary);
		font-size: 0.72rem;
		white-space: nowrap;
	}
</style>
