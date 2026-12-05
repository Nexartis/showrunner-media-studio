<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import {
		publishingDestinationPlan,
		publishingDestinations,
		publishingLaunchEvidenceSchema,
		publishingLaunchPrerequisites,
		publishingLaunchSteps,
		type PublishingDestination,
		type PublishingLaunchEvidence,
		type PublishingLaunchStep,
		type RecordedLaunchEvidence
	} from '$lib/publishing/delivery';
	import type { PublishingRelease } from '$lib/publishing/release';

	interface Props {
		release: PublishingRelease;
		projectId: string;
		revision: number;
		releaseSha256: string;
		evidence: RecordedLaunchEvidence[];
		disabled: boolean;
		onRecord: (observation: PublishingLaunchEvidence) => Promise<boolean>;
	}

	let { release, projectId, revision, releaseSha256, evidence, disabled, onRecord }: Props =
		$props();
	const destinations = Object.keys(publishingDestinations) as PublishingDestination[];
	const steps = Object.keys(publishingLaunchSteps) as PublishingLaunchStep[];
	let destination = $state<PublishingDestination>('aethrmusik');
	let selected = $state<PublishingLaunchStep | undefined>();
	let url = $state('');
	let schedule = $state('');
	let observedAt = $state('');
	let checksum = $state('');
	let inputError = $state('');
	const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	const plan = $derived(publishingDestinationPlan(release, destination));
	const saved = $derived(new Map(evidence.map((entry) => [entry.step, entry])));
	const next = $derived(steps.find((step) => !saved.has(step) && canRecord(step)));
	const stepToRecord = $derived(selected ?? next);
	const handoff = $derived(
		'/api/local/publishing?' +
			new URLSearchParams({
				projectId,
				export: 'handoff',
				revision: String(revision),
				destination
			})
	);

	function canRecord(step: PublishingLaunchStep) {
		return (
			publishingLaunchPrerequisites[step].every((required) => saved.has(required)) &&
			(!saved.has(step) || step === 'teaser-thumbnail-checked')
		);
	}

	function linkedUrl(step: PublishingLaunchStep) {
		const related =
			step === 'album-public'
				? 'album-staged'
				: step === 'channel-ended'
					? 'channel-on-air'
					: step === 'teaser-thumbnail-checked' || step === 'teaser-caption-checked'
						? 'teaser-scheduled'
						: step;
		return (saved.get(step) ?? saved.get(related))?.url ?? '';
	}

	function chooseStep(step: PublishingLaunchStep) {
		selected = step;
		url = linkedUrl(step);
		checksum = '';
		schedule = '';
		observedAt = '';
		inputError = '';
	}

	function localTime(value: string) {
		return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
			new Date(value)
		);
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		const step = stepToRecord;
		if (!step || disabled || !canRecord(step)) return;
		const observationTime = observedAt ? Date.parse(observedAt) : Date.now();
		const scheduledTime = Date.parse(schedule);
		if (
			!Number.isFinite(observationTime) ||
			(step === 'teaser-scheduled' && !Number.isFinite(scheduledTime))
		) {
			inputError = 'Enter a valid local date and time.';
			return;
		}
		const parsed = publishingLaunchEvidenceSchema.safeParse({
			step,
			url: (url || linkedUrl(step)).trim(),
			observedAt: new Date(observationTime).toISOString(),
			...(step === 'teaser-scheduled' && { scheduledAt: new Date(scheduledTime).toISOString() }),
			...(step === 'teaser-thumbnail-checked' && { thumbnailSha256: checksum.trim() }),
			...((step === 'channel-on-air' || step === 'replay-public') && {
				programSha256: checksum.trim()
			}),
			...(step === 'teaser-caption-checked' && { albumUrl: saved.get('album-public')?.url })
		});
		if (!parsed.success) {
			inputError = 'Check the destination link, time and any required SHA-256 checksum.';
			return;
		}
		inputError = '';
		if (await onRecord(parsed.data)) {
			selected = undefined;
			url = '';
			schedule = '';
			observedAt = '';
			checksum = '';
		}
	}
</script>

<section id="release-delivery" class="delivery" aria-labelledby="delivery-heading">
	<header>
		<h2 id="delivery-heading">Release delivery</h2>
		<p>
			{plan.review.readyTracks} of {plan.review.totalTracks} tracks ready · {plan.ready
				? 'Ready for file check'
				: 'Review required'}
		</p>
	</header>
	<label>
		Destination
		<select bind:value={destination}>
			{#each destinations as item (item)}
				<option value={item}>{publishingDestinations[item].label}</option>
			{/each}
		</select>
	</label>
	<p>{plan.album}{plan.operation === 'preparation-only' ? ' Preparation only.' : ''}</p>
	{#if plan.ready && !disabled}
		<a href={handoff}>Download {plan.label} handoff</a>
	{:else if plan.ready}
		<p>Save your review edits before downloading a handoff.</p>
	{:else}
		<ul class="blockers">
			{#each plan.blockers as blocker (blocker)}<li>{blocker}</li>{/each}
		</ul>
	{/if}
	<details>
		<summary>DJ mix and video options</summary>
		<p>{plan.mix}</p>
		<p>{plan.video}</p>
		<a href={plan.href} target="_blank" rel="noopener noreferrer">Open {plan.label}</a>
	</details>

	{#if destination === 'aethrmusik'}
		<details>
			<summary>Channel-first launch · {evidence.length} of {steps.length} checks recorded</summary>
			<p>
				Record what you checked in the channel and on AethrMusik. These actions save observations in
				Studio.
			</p>
			<ol class="checks">
				{#each steps as step (step)}
					{@const entry = saved.get(step)}
					<li>
						{#if entry}
							<a href={entry.url} target="_blank" rel="noopener noreferrer"
								>{publishingLaunchSteps[step].label}</a
							>
							<span
								>{localTime(entry.observedAt)}{entry.releaseSha256 !== releaseSha256
									? ' · Earlier release details'
									: ''}</span
							>
							{#if entry.step === 'teaser-scheduled'}<span
									>Premieres {localTime(entry.scheduledAt)} ({timezone})</span
								>{/if}
						{:else}
							<span>{publishingLaunchSteps[step].label}</span>
							<span>{canRecord(step) ? 'Awaiting operator check' : 'Waiting for prerequisite'}</span
							>
						{/if}
					</li>
				{/each}
			</ol>
			<form onsubmit={submit}>
				<label>
					Observation
					<select
						value={stepToRecord ?? ''}
						onchange={(event) => {
							if (event.currentTarget.value)
								chooseStep(event.currentTarget.value as PublishingLaunchStep);
						}}
					>
						<option value="" disabled>Choose an observation</option>
						{#each steps as step (step)}
							<option value={step} disabled={!canRecord(step)}
								>{publishingLaunchSteps[step].label}</option
							>
						{/each}
					</select>
				</label>
				{#if stepToRecord}
					<p>{publishingLaunchSteps[stepToRecord].detail}</p>
					<label
						>Observed link <input
							type="url"
							value={url || linkedUrl(stepToRecord)}
							oninput={(event) => (url = event.currentTarget.value)}
							placeholder="https://"
							required
						/></label
					>
					{#if stepToRecord === 'teaser-scheduled'}
						<label
							>Premiere date and time ({timezone})
							<input type="datetime-local" bind:value={schedule} required /></label
						>
					{/if}
					{#if ['teaser-thumbnail-checked', 'channel-on-air', 'replay-public'].includes(stepToRecord)}
						<label>
							{stepToRecord === 'teaser-thumbnail-checked'
								? 'Thumbnail SHA-256'
								: 'Film master SHA-256'}
							<input
								bind:value={checksum}
								required
								minlength={64}
								maxlength={64}
								spellcheck={false}
							/>
						</label>
					{/if}
					<details>
						<summary>Observed earlier</summary>
						<label
							>Actual time of check ({timezone})
							<input type="datetime-local" bind:value={observedAt} /></label
						>
					</details>
					{#if inputError}<p role="alert">{inputError}</p>{/if}
					<button type="submit" disabled={disabled || !canRecord(stepToRecord)}
						>{publishingLaunchSteps[stepToRecord].action}</button
					>
				{/if}
			</form>
		</details>
	{/if}
</section>

<style>
	.delivery {
		display: grid;
		gap: 0.75rem;
		padding: 1rem;
		margin-top: 1rem;
		scroll-margin-top: 1rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-raised);
	}
	h2,
	p {
		margin: 0;
	}
	header p,
	.checks span + span {
		color: var(--color-text-muted);
	}
	label,
	form {
		display: grid;
		gap: 0.5rem;
	}
	select,
	input,
	button {
		max-width: 100%;
		color: inherit;
		font: inherit;
		padding: 0.5rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-sm);
		background: var(--color-surface-inset);
	}
	button {
		justify-self: start;
	}
	a {
		width: fit-content;
	}
	details {
		padding-block: 0.5rem;
		border-top: 1px solid var(--color-border-subtle);
	}
	details p,
	details form {
		margin-top: 0.5rem;
	}
	summary {
		cursor: pointer;
		font-weight: 600;
	}
	.checks {
		display: grid;
		gap: 0.5rem;
	}
	.checks li > span {
		display: block;
	}
	.blockers {
		margin: 0;
	}
</style>
