<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { Badge, Button } from '$lib/components/ui';
	import GenerationStatus from '../GenerationStatus.svelte';
	import type { StudioGenerationJob, StudioGenerationMode } from '../generation-mode';

	interface Props {
		job: StudioGenerationJob | null;
		generationMode: StudioGenerationMode | 'loading';
		realSpendLocked: boolean | undefined;
		spendCeilingUsd: number | undefined;
		isFixtureMode: boolean;
		approvedSpendLabel: string;
		promptReady: boolean;
		prompt: string;
		durationSeconds: number;
		generationReady: boolean;
		briefReady: boolean;
		spendApproved: boolean;
		busy: boolean;
		saveState: 'loading' | 'saved' | 'saving' | 'error';
		activeProgress: boolean;
		progressCopy: string;
		showRecovery: boolean;
		canCancel: boolean;
		recoveryUnknown: number;
		approvedMaxUsd?: number;
		setSpendApproval: (checked: boolean) => void;
		submitGeneration: (simulateUnknown?: boolean) => void;
		checkProgress: () => void;
		cancelJob: () => void;
		reconcileUnknown: () => void;
		openDirection: () => void;
	}

	let {
		job,
		generationMode,
		realSpendLocked,
		spendCeilingUsd,
		isFixtureMode,
		approvedSpendLabel,
		promptReady,
		prompt,
		durationSeconds,
		generationReady,
		briefReady,
		spendApproved,
		busy,
		saveState,
		activeProgress,
		progressCopy,
		showRecovery,
		canCancel,
		recoveryUnknown,
		approvedMaxUsd = $bindable(1.25),
		setSpendApproval,
		submitGeneration,
		checkProgress,
		cancelJob,
		reconcileUnknown,
		openDirection
	}: Props = $props();
</script>

<aside class="panel launch-panel" aria-labelledby="launch-heading">
	<div class="panel-heading">
		<div>
			<span class="step-number">03</span>
			<h2 id="launch-heading">Generate</h2>
		</div>
	</div>
	<div class="mode-card">
		<div>
			<span class="mode-light" class:locked={realSpendLocked}></span><strong
				>{generationMode === 'live'
					? 'Cloudflare live mode'
					: generationMode === 'fixture'
						? 'Fixture mode'
						: 'Reading generation mode'}</strong
			>
		</div>
		<Badge status={realSpendLocked && !isFixtureMode ? 'error' : 'info'}
			>{generationMode === 'live'
				? realSpendLocked
					? 'Misconfigured'
					: 'Server validated'
				: 'No credential'}</Badge
		>
		<p>
			{generationMode === 'live'
				? realSpendLocked
					? 'Live generation is locked. Server-side spend, pricing, storage, and queue configuration must all be ready.'
					: 'Submits this exact revision to the live provider workflow after explicit maximum-spend approval.'
				: 'Exercises the complete workflow without contacting a media provider.'}
		</p>
	</div>
	<div class="quote">
		<div>
			<span>{isFixtureMode ? 'Estimated spend' : 'Approved maximum'}</span><strong
				>{isFixtureMode ? '$0.00' : approvedSpendLabel}</strong
			>
		</div>
		<div>
			<span>Provider credential</span><strong
				>{generationMode === 'live' ? 'Validated at execution' : 'Not configured'}</strong
			>
		</div>
		<div>
			<span>Real API spend</span><strong class:locked={realSpendLocked || isFixtureMode}
				>{generationMode === 'live' && !realSpendLocked
					? 'Explicit approval required'
					: generationMode === 'live'
						? 'Locked · misconfigured'
						: 'Locked'}</strong
			>
		</div>
	</div>
	<details class="launch-request">
		<summary>
			<span><strong>Exact request</strong><small>Seedance 2.5 · {durationSeconds}s</small></span>
			<span class:ready={promptReady}>{promptReady ? 'Ready' : 'Needs direction'}</span>
		</summary>
		<div class="prompt-scroll">
			<pre>{prompt}</pre>
		</div>
		<button type="button" onclick={openDirection}>Edit prompt direction</button>
	</details>
	{#if generationMode === 'live' && !realSpendLocked}
		<label class="live-spend-field" for="approved-max-usd">
			<span>Maximum approved spend · USD</span>
			<input
				id="approved-max-usd"
				type="number"
				min="0.01"
				max={spendCeilingUsd}
				step="0.01"
				bind:value={approvedMaxUsd}
			/>
			<small>This is a hard ceiling for this request, not a quoted final cost.</small>
		</label>
	{/if}
	<label class="spend-approval"
		><input
			type="checkbox"
			checked={spendApproved}
			disabled={!generationReady || !promptReady}
			onchange={(event) => setSpendApproval(event.currentTarget.checked)}
		/><span
			><strong
				>{isFixtureMode
					? 'I approve one $0 fixture generation'
					: `I approve up to ${approvedSpendLabel} for one live generation`}</strong
			><small>This approval covers this exact brief revision and output specification.</small></span
		></label
	>
	<Button
		size="lg"
		class="launch-button"
		disabled={!briefReady || !spendApproved || busy || saveState !== 'saved' || !generationReady}
		onclick={() => submitGeneration(false)}
		>{busy
			? 'Working…'
			: isFixtureMode
				? 'Create fixture candidate · $0'
				: realSpendLocked
					? 'Live generation locked'
					: 'Create live candidate'}</Button
	>
	{#if isFixtureMode}
		<Button
			variant="ghost"
			size="sm"
			disabled={!briefReady || !spendApproved || busy}
			onclick={() => submitGeneration(true)}>Test response-unknown recovery</Button
		>
	{/if}

	{#if job}
		<div class="job-card" aria-live="polite">
			<div><span>Current job</span><GenerationStatus state={job.status} /></div>
			<code>{job.id}</code>
			{#if activeProgress}
				<div class="generation-progress">
					<progress max="1" value={job.progress ?? 0} aria-label="Generation finishing progress"
					></progress>
					<span>{progressCopy}</span>
				</div>
			{/if}
			{#if showRecovery}<p class="warning-copy">
					The request may have reached the provider. The Studio will inspect it and will not retry
					automatically.
				</p>
				{#if isFixtureMode}<Button
						variant="secondary"
						size="sm"
						onclick={reconcileUnknown}
						disabled={busy}>Find original job</Button
					>{/if}
			{:else if !['ready_for_review', 'cancelled', 'failed', 'expired'].includes(job.status)}<Button
					variant="secondary"
					size="sm"
					onclick={checkProgress}
					disabled={busy}>Check progress</Button
				>{/if}
			{#if canCancel}<Button variant="ghost" size="sm" onclick={cancelJob} disabled={busy}
					>Cancel queued generation</Button
				>{/if}
		</div>
	{/if}
	<div class="recovery-summary">
		<span>Restart recovery</span><strong
			>{recoveryUnknown === 0 ? 'Clear' : `${recoveryUnknown} needs review`}</strong
		>
	</div>
</aside>

<style>
	.launch-panel {
		min-width: 0;
		border: 1px solid var(--color-surface-overlay);
		border-radius: 0.8rem;
		background: linear-gradient(155deg, rgba(23, 22, 27, 0.98), rgba(14, 14, 17, 0.98));
		box-shadow: inset 0 1px rgba(255, 255, 255, 0.025);
		min-height: 610px;
		padding: 1.05rem;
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
	.launch-panel > :global(button) {
		width: 100%;
		margin-top: 0.38rem;
	}
	.mode-card {
		border: 1px solid var(--color-border-strong);
		border-radius: 0.65rem;
		background: linear-gradient(135deg, rgba(91, 51, 137, 0.18), rgba(13, 13, 16, 0.7));
		padding: 0.8rem;
	}
	.mode-card > div {
		display: flex;
		align-items: center;
		gap: 0.45rem;
	}
	.mode-card p {
		color: var(--color-text-muted);
		font-size: 0.65rem;
		line-height: 1.5;
		margin: 0.6rem 0 0;
	}
	.mode-light {
		width: 0.52rem;
		height: 0.52rem;
		background: var(--color-accent-signal);
		border-radius: 50%;
		box-shadow: 0 0 0.8rem var(--color-accent-signal);
	}
	.quote {
		margin: 1rem 0;
		border-top: 1px solid var(--color-border-subtle);
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.quote div {
		display: flex;
		justify-content: space-between;
		padding: 0.65rem 0;
		border-bottom: 1px solid var(--color-border-subtle);
		font-size: 0.68rem;
	}
	.quote div:last-child {
		border: 0;
	}
	.quote span {
		color: var(--color-text-muted);
	}
	.quote strong {
		font-size: 0.7rem;
	}
	.quote strong.locked {
		color: var(--color-status-warn);
	}
	.launch-request {
		border: 1px solid var(--color-surface-raised);
		border-radius: 0.6rem;
		background: var(--color-surface-bg);
		overflow: hidden;
		margin: -0.25rem 0 0.8rem;
	}
	.launch-request summary {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.7rem;
		padding: 0.65rem 0.72rem;
		cursor: pointer;
		list-style: none;
	}
	.launch-request summary span:first-child {
		display: flex;
		flex-direction: column;
		gap: 0.08rem;
	}
	.launch-request summary strong {
		font-size: 0.67rem;
	}
	.launch-request summary small {
		color: var(--color-text-muted);
		font-size: 0.54rem;
	}
	.launch-request summary > span:last-child {
		color: var(--color-status-ok);
		font-size: 0.56rem;
		font-weight: 800;
	}
	.launch-request summary > span:not(.ready) {
		color: var(--color-status-warn);
	}
	.launch-request pre {
		margin: 0;
		padding: 0.75rem;
		overflow: visible;
		border-top: 1px solid var(--color-border-subtle);
		white-space: pre-wrap;
		color: var(--color-text-secondary);
		font:
			0.58rem/1.55 ui-monospace,
			SFMono-Regular,
			Menlo,
			monospace;
		max-height: 9rem;
	}
	.prompt-scroll {
		max-width: 100%;
	}
	.launch-request button {
		margin: 0.55rem 0.65rem 0.65rem;
		border: 1px solid var(--color-border-strong);
		border-radius: 0.4rem;
		background: var(--color-surface-card);
		color: var(--color-brand-accent);
		padding: 0.4rem 0.55rem;
		font-size: 0.57rem;
		font-weight: 750;
		cursor: pointer;
	}
	input {
		width: 100%;
		border: 1px solid var(--color-border-strong);
		border-radius: 0.55rem;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		padding: 0.65rem 0.7rem;
		font-size: 0.76rem;
		line-height: 1.5;
	}
	input:hover {
		border-color: var(--color-border-strong);
	}
	input:focus {
		border-color: var(--color-accent-signal);
		outline: 2px solid rgba(201, 255, 74, 0.12);
	}
	.spend-approval {
		display: flex;
		gap: 0.55rem;
		align-items: flex-start;
		cursor: pointer;
	}
	.spend-approval input {
		width: 1rem;
		height: 1rem;
		accent-color: var(--color-accent-signal);
		flex: none;
		margin-top: 0.08rem;
	}
	.spend-approval strong,
	.spend-approval small {
		display: block;
	}
	.spend-approval small {
		color: var(--color-text-muted);
		font-size: 0.57rem;
		line-height: 1.4;
		margin-top: 0.12rem;
	}
	.spend-approval {
		padding: 0.75rem;
		border: 1px solid rgba(201, 255, 74, 0.18);
		border-radius: 0.6rem;
		background: rgba(201, 255, 74, 0.035);
		margin-bottom: 0.75rem;
	}
	.spend-approval strong {
		font-size: 0.68rem;
	}
	.job-card {
		margin-top: 0.8rem;
		padding: 0.7rem;
		border: 1px solid var(--color-border-strong);
		border-radius: 0.6rem;
		background: var(--color-surface-bg);
	}
	.job-card > div {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
	}
	.job-card span {
		color: var(--color-text-muted);
		font-size: 0.6rem;
	}
	.job-card code {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		color: var(--color-text-muted);
		font-size: 0.57rem;
		padding: 0.45rem 0;
	}
	.warning-copy {
		color: var(--color-status-warn);
		font-size: 0.62rem;
		line-height: 1.5;
	}
	.recovery-summary {
		margin-top: 0.8rem;
		display: flex;
		justify-content: space-between;
		color: var(--color-text-muted);
		font-size: 0.6rem;
	}
	.recovery-summary strong {
		color: var(--color-text-secondary);
	}
	.job-card .generation-progress {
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
	@media (max-width: 1150px) {
		.launch-panel {
			grid-column: 1 / -1;
			min-height: auto;
			display: grid;
			grid-template-columns: 1fr 1fr;
			gap: 0.8rem 1.2rem;
		}
		.launch-panel .panel-heading,
		.launch-panel .recovery-summary {
			grid-column: 1 / -1;
		}
	}
	@media (max-width: 780px) {
		.launch-panel {
			min-height: auto;
			display: flex;
			flex-direction: column;
		}
	}
</style>
