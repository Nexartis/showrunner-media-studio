<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type { DjMixDraft } from '$lib/dj-mix/contracts';
	import { productionTransitionTreatments, type DjMixProduction } from '$lib/dj-mix/production';
	import {
		compileDjMixTransitionReview,
		type DjMixTransitionItem
	} from '$lib/dj-mix/transition-review';

	interface Props {
		draft: DjMixDraft;
		onSeek: (seconds: number) => void;
		onUpdate: (change: (production: DjMixProduction) => void) => void;
	}
	let { draft, onSeek, onUpdate }: Props = $props();
	const pageSize = 40;
	let offset = $state(0);
	let binding = $state('');
	let treatment = $state<(typeof productionTransitionTreatments)[number]>('dissolve');
	let reason = $state('');
	let review = $state<'candidate' | 'confirmed'>('candidate');
	const packet = $derived(compileDjMixTransitionReview(draft, { offset, limit: pageSize }));
	const selected = $derived(packet.items.find((item) => item.binding === binding));
	const staleNotes = $derived(
		draft.production?.annotations.filter((note) => packet.staleIntentIds.includes(note.id)) ?? []
	);
	const treatmentLabels = {
		cut: 'Intentional cut',
		'match-cut': 'Match cut',
		dissolve: 'Dissolve',
		'diffusion-bridge': 'Diffusion bridge',
		'fade-through': 'Fade through'
	};
	const scheduledLabels = {
		cut: 'Direct cut',
		'layer-blend': 'Overlapping layer fade',
		'edge-fade': 'One-sided fade',
		'base-transition': 'Base transition',
		uncovered: 'Picture coverage edge'
	};

	function programTime(seconds: number) {
		return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60]
			.map((part) => String(part).padStart(2, '0'))
			.join(':');
	}
	function choose(item: DjMixTransitionItem) {
		binding = item.binding;
		treatment = item.decision?.treatment ?? 'dissolve';
		reason = item.decision?.reason ?? '';
		review = item.decision?.review ?? 'candidate';
		onSeek(item.programSeconds - packet.recordingZeroProgramSeconds);
	}
	function changePage(pageOffset: number) {
		offset = pageOffset;
		binding = '';
	}
	function saveDecision(item: DjMixTransitionItem) {
		const text = reason.trim();
		if (!text) return;
		onUpdate((production) => {
			const value: DjMixProduction['annotations'][number] = {
				id: item.decision?.id ?? 'join-' + crypto.randomUUID(),
				kind: 'transition',
				clock: 'program',
				startSeconds: item.programSeconds,
				text,
				review,
				transitionIntent: { binding: item.binding, treatment }
			};
			const index = production.annotations.findIndex((note) => note.id === value.id);
			if (index < 0) production.annotations.push(value);
			else production.annotations[index] = value;
		});
	}
</script>

<section aria-label="Picture transition review" class="transition-review">
	<h2>Picture transitions</h2>
	<p>{packet.totalJoins} joins · {packet.undocumentedCuts} direct cuts without documented intent</p>
	<p>Review the planned picture joins, then inspect the rendered proof for visible continuity.</p>
	{#if staleNotes.length}
		<details>
			<summary>{staleNotes.length} decisions need rebinding</summary>
			{#each staleNotes as note (note.id)}
				<p>{programTime(note.startSeconds)} · {note.text}</p>
				<button
					type="button"
					onclick={() =>
						onUpdate((value) => {
							value.annotations = value.annotations.filter((item) => item.id !== note.id);
						})}>Remove stale decision</button
				>
			{/each}
		</details>
	{/if}
	{#if packet.items.length}
		<ul aria-label="Picture joins">
			{#each packet.items as item (item.binding)}
				<li>
					<button
						type="button"
						aria-pressed={item.binding === binding}
						onclick={() => choose(item)}
					>
						{programTime(item.programSeconds)} · frame {item.programFrame}
						<span>{item.chapter?.title ?? scheduledLabels[item.scheduled.type]}</span>
					</button>
				</li>
			{/each}
		</ul>
	{/if}
	{#if packet.totalJoins > pageSize || offset > 0}
		<nav aria-label="Picture join pages">
			<button
				type="button"
				disabled={offset === 0}
				onclick={() => changePage(Math.max(0, offset - pageSize))}
			>
				Previous
			</button>
			<button
				type="button"
				disabled={packet.nextOffset === null}
				onclick={() => changePage(packet.nextOffset!)}
			>
				Next
			</button>
		</nav>
	{/if}
	{#if selected}
		<div class="decision">
			<h3>Join at frame {selected.programFrame}</h3>
			<p>
				{scheduledLabels[selected.scheduled.type]} · {selected.from?.id ?? 'Uncovered'} → {selected
					.to?.id ?? 'Uncovered'}
			</p>
			{#if selected.confirmedRhythm?.beat || selected.confirmedRhythm?.bar || selected.confirmedRhythm?.phrase}
				<p>
					{#each ['beat', 'bar', 'phrase'] as const as grid (grid)}
						{@const point = selected.confirmedRhythm[grid]}
						{#if point}
							<span
								>{grid} Δ {Math.round(
									(point.timeSeconds - (selected.recordingSeconds ?? 0)) * packet.fps
								)}f</span
							>
						{/if}
					{/each}
				</p>
			{:else}
				<p>Confirmed beat and phrase anchors are unavailable here.</p>
			{/if}
			{#if selected.treatmentMismatch}<p>
					The saved treatment still needs an overlapping picture transition.
				</p>{/if}
			<label
				>Treatment
				<select bind:value={treatment}>
					{#each productionTransitionTreatments as value (value)}
						<option {value}>{treatmentLabels[value]}</option>
					{/each}
				</select>
			</label>
			<label
				>Story and timing rationale
				<textarea maxlength="4000" rows="3" bind:value={reason}></textarea>
			</label>
			<label
				>Review status
				<select bind:value={review}>
					<option value="candidate">Candidate</option>
					<option value="confirmed">Confirmed by me</option>
				</select>
			</label>
			<button type="button" disabled={!reason.trim()} onclick={() => saveDecision(selected)}
				>Keep decision in draft</button
			>
		</div>
	{:else if packet.totalJoins === 0}
		<p>Picture joins appear after adding adjacent sources.</p>
	{/if}
</section>

<style>
	.transition-review,
	.decision,
	label {
		display: grid;
		gap: 0.5rem;
	}
	h2,
	h3,
	p {
		margin: 0;
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
		max-height: 13rem;
		overflow: auto;
	}
	li button {
		display: grid;
		width: 100%;
		text-align: left;
	}
	button[aria-pressed='true'] {
		outline: 1px solid currentColor;
		outline-offset: -2px;
	}
	nav,
	.decision p span {
		display: inline-flex;
		gap: 0.5rem;
		margin-inline-end: 0.5rem;
	}
	select,
	textarea {
		max-width: 100%;
	}
</style>
