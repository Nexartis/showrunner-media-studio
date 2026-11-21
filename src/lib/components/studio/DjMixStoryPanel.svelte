<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { tick } from 'svelte';
	import type { SavedDjMixStoryCompilation } from '$lib/server/dj-mix-story';
	import type { DjMixDraft, DjMixVisualRegion } from '$lib/dj-mix/contracts';
	import { compileDjMixStory, type StoryBeat } from '$lib/dj-mix/story';
	interface Props {
		draft: DjMixDraft;
		projectId: string;
		revision: number;
		playhead: number;
		selectedRegion?: DjMixVisualRegion | null;
		disabled?: boolean;
		onEdit: (change: (value: DjMixDraft) => void) => void;
		onSave: () => Promise<boolean>;
		onSeek: (seconds: number) => void;
		onUseBeat: (beat: StoryBeat, compilation: SavedDjMixStoryCompilation) => void;
	}
	let {
		draft,
		projectId,
		revision,
		playhead,
		selectedRegion,
		disabled = false,
		onEdit,
		onSave,
		onSeek,
		onUseBeat
	}: Props = $props();
	let selectedId = $state(''),
		busy = $state(false),
		error = $state('');
	let frozen = $state<(SavedDjMixStoryCompilation & { inputKey: string }) | null>(null);
	const source = $derived(draft.audio.sources[0]);
	const duration = $derived(
		Math.max(0, ...draft.audio.sources.map((s) => s.startOffsetSeconds + s.durationSeconds))
	);
	const beats = $derived(draft.storyPlan?.beats ?? []);
	const selected = $derived(beats.find((b) => b.id === selectedId) ?? beats[0]);
	const track = $derived(draft.tracks.find((t) => t.id === selected?.trackId));
	const snapshot = $derived(track?.libraryTrackRef?.snapshot);
	const markers = $derived(
		draft.musicalTiming?.sourceSha256 === source?.sha256 ? draft.musicalTiming.markers : []
	);
	const inputKey = $derived(JSON.stringify({ projectId, revision, draft }));
	const currentFrozen = $derived(frozen?.inputKey === inputKey ? frozen : null);
	const preview = $derived.by(() => {
		try {
			return { plan: compileDjMixStory(draft), error: '' };
		} catch (cause) {
			return { plan: null, error: cause instanceof Error ? cause.message : String(cause) };
		}
	});
	function changePlan(field: 'direction' | 'continuity', text: string) {
		onEdit((value) => {
			value.storyPlan ??= {
				sourceSha256: source?.sha256 ?? '',
				direction: '',
				continuity: '',
				beats: []
			};
			value.storyPlan[field] = text;
			value.storyPlan.beats = value.storyPlan.beats.map((b) => ({ ...b, review: 'candidate' }));
		});
	}
	function patch(patch: Partial<StoryBeat>, review = false) {
		if (!selected) return;
		const start = patch.startSeconds ?? selected.startSeconds,
			end = patch.endSeconds ?? selected.endSeconds;
		if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
			error = 'End seconds must follow start seconds.';
			return;
		}
		error = '';
		const id = selected.id;
		onEdit((value) => {
			const beat = value.storyPlan?.beats.find((b) => b.id === id);
			if (beat) Object.assign(beat, patch, ...(review ? [] : [{ review: 'candidate' }]));
		});
	}
	function addBeat() {
		const start = selectedRegion?.startSeconds ?? Math.min(playhead, Math.max(0, duration - 1));
		const end = selectedRegion?.endSeconds ?? Math.min(duration, start + 30);
		const id = crypto.randomUUID();
		onEdit((value) => {
			value.storyPlan ??= {
				sourceSha256: source?.sha256 ?? '',
				direction: '',
				continuity: '',
				beats: []
			};
			value.storyPlan.beats.push({
				id,
				title: 'New story beat',
				trackId: value.tracks[0]?.id ?? '',
				startSeconds: start,
				endSeconds: end,
				prompt: '',
				startState: '',
				endState: '',
				camera: '',
				continuityMode: 'independent',
				review: 'candidate'
			});
		});
		selectedId = id;
	}
	function remove() {
		if (!selected) return;
		const id = selected.id;
		onEdit((value) => {
			if (value.storyPlan) value.storyPlan.beats = value.storyPlan.beats.filter((b) => b.id !== id);
		});
		selectedId = '';
	}
	function setCue(edge: 'start' | 'end', id: string) {
		const marker = markers.find((m) => m.id === id);
		patch(
			edge === 'start'
				? { startCueId: id || undefined, ...(marker ? { startSeconds: marker.timeSeconds } : {}) }
				: { endCueId: id || undefined, ...(marker ? { endSeconds: marker.timeSeconds } : {}) }
		);
	}
	async function compileSaved() {
		busy = true;
		error = '';
		frozen = null;
		try {
			if (!(await onSave()))
				throw Error('Save did not finish. Resolve the project save before compiling.');
			await tick();
			const project = projectId,
				expectedRevision = revision,
				key = inputKey;
			const response = await fetch('/api/local/dj-mix/story', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ projectId: project, expectedRevision })
			});
			const data = await response.json();
			if (!response.ok || !data.ok)
				throw Error(data.message ?? data.error?.message ?? 'Story compilation failed.');
			if (projectId !== project || revision !== expectedRevision || inputKey !== key)
				throw Error(
					'Project changed during compilation. Compile the current saved revision again.'
				);
			if (data.compiled?.projectId !== project || data.compiled?.revision !== expectedRevision)
				throw Error('Story response did not match the saved project revision.');
			frozen = { ...data.compiled, inputKey: key };
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			busy = false;
		}
	}
</script>

<section class="story-panel" aria-label="Recording story plan">
	<h2>Story &amp; production</h2>
	<p class="hint">
		Plan evolving sequences on the recording clock. This panel compiles direction; it does not
		submit generation.
	</p>
	<details>
		<summary>Recording binding</summary>
		<p>{duration.toFixed(3)} s · {draft.output.fps} output fps</p>
		<code>{source?.sha256 ?? 'No recording source'}</code>
		<p>
			{draft.storyPlan?.sourceSha256 === source?.sha256
				? 'Plan matches this source.'
				: 'No matching story plan yet.'}
		</p>
	</details>
	<label
		>Film direction<textarea
			rows="3"
			value={draft.storyPlan?.direction ?? ''}
			onchange={(e) => changePlan('direction', e.currentTarget.value)}
			disabled={disabled || busy}></textarea></label
	>
	<label
		>Keep continuous<textarea
			rows="2"
			value={draft.storyPlan?.continuity ?? ''}
			onchange={(e) => changePlan('continuity', e.currentTarget.value)}
			disabled={disabled || busy}
			placeholder="Characters, vessel, geography, palette…"></textarea></label
	>
	<div class="actions">
		<button onclick={addBeat} disabled={disabled || busy || !source || !draft.tracks.length}
			>Add story beat</button
		><span class="hint">{beats.length} beats</span>
	</div>
	{#if beats.length}<label
			>Story beat<select value={selected?.id} onchange={(e) => (selectedId = e.currentTarget.value)}
				>{#each beats as beat (beat.id)}<option value={beat.id}
						>{beat.review === 'confirmed' ? 'Confirmed' : 'Candidate'} · {beat.title.replace(
							/^Candidate · /,
							''
						)}</option
					>{/each}</select
			></label
		>{/if}
	{#if selected}
		<p class="review">
			{selected.review === 'confirmed' ? 'Confirmed intention' : 'Candidate intention'} · {selected.startSeconds.toFixed(
				3
			)}–{selected.endSeconds.toFixed(3)} s
		</p>
		<label
			>Beat title<input
				value={selected.title}
				onchange={(e) => patch({ title: e.currentTarget.value })}
				disabled={disabled || busy}
			/></label
		>
		<label
			>Mix track context<select
				value={selected.trackId}
				onchange={(e) => patch({ trackId: e.currentTarget.value })}
				disabled={disabled || busy}
				>{#each draft.tracks as row (row.id)}<option value={row.id}>{row.title}</option
					>{/each}</select
			></label
		>
		<div class="range">
			<label
				>Start seconds<input
					type="number"
					min="0"
					max={duration}
					step="0.001"
					value={selected.startSeconds}
					onchange={(e) =>
						patch({ startSeconds: Number(e.currentTarget.value), startCueId: undefined })}
					disabled={disabled || busy}
				/></label
			><label
				>End seconds<input
					type="number"
					min="0"
					max={duration}
					step="0.001"
					value={selected.endSeconds}
					onchange={(e) =>
						patch({ endSeconds: Number(e.currentTarget.value), endCueId: undefined })}
					disabled={disabled || busy}
				/></label
			>
		</div>
		<div class="actions">
			<button
				onclick={() => patch({ startSeconds: playhead, startCueId: undefined })}
				disabled={disabled || busy}>Start at playhead</button
			><button
				onclick={() => patch({ endSeconds: playhead, endCueId: undefined })}
				disabled={disabled || busy}>End at playhead</button
			><button onclick={() => onSeek(selected!.startSeconds)}>Seek start</button>
		</div>
		<details>
			<summary>Boundary cues · candidate is not confirmed</summary>
			<p class="hint">
				Choose confirmed recording cues to lock boundaries; recording start/end need no cue. Onset
				energy rises are not automatically musical cues.
			</p>
			{#each ['start', 'end'] as edge (edge)}<label
					>{edge === 'start' ? 'Start' : 'End'} cue<select
						value={(edge === 'start' ? selected.startCueId : selected.endCueId) ?? ''}
						onchange={(e) => setCue(edge as 'start' | 'end', e.currentTarget.value)}
						disabled={disabled || busy}
						><option value="">No cue</option>{#each markers as cue (cue.id)}<option value={cue.id}
								>{cue.review === 'confirmed' ? 'Confirmed' : 'Candidate'} · {cue.timeSeconds.toFixed(
									3
								)}s · {cue.label}</option
							>{/each}</select
					></label
				>{/each}
		</details>
		<label
			>What evolves<textarea
				rows="3"
				value={selected.prompt}
				onchange={(e) => patch({ prompt: e.currentTarget.value })}
				disabled={disabled || busy}></textarea></label
		>
		<label
			>Opening state<textarea
				rows="2"
				value={selected.startState}
				onchange={(e) => patch({ startState: e.currentTarget.value })}
				disabled={disabled || busy}></textarea></label
		>
		<label
			>Ending state<textarea
				rows="2"
				value={selected.endState}
				onchange={(e) => patch({ endState: e.currentTarget.value })}
				disabled={disabled || busy}></textarea></label
		>
		<label
			>Camera direction<input
				value={selected.camera}
				onchange={(e) => patch({ camera: e.currentTarget.value })}
				disabled={disabled || busy}
			/></label
		>
		<label
			>Continuity<select
				value={selected.continuityMode}
				onchange={(e) =>
					patch({ continuityMode: e.currentTarget.value as StoryBeat['continuityMode'] })}
				disabled={disabled || busy}
				><option value="independent">Independent sequence</option><option value="continue"
					>Continue previous state</option
				><option value="bridge">Bridge between states</option></select
			></label
		>
		<details>
			<summary>Source music context · read only</summary>{#if snapshot}<p>
					{track?.libraryTrackRef?.trackId} · version {track?.libraryTrackRef?.versionId}
				</p>
				<code>{track?.libraryTrackRef?.sourceSha256}</code>
				<h3>Saved music prompt</h3>
				<pre>{snapshot.prompt ?? 'No saved music prompt'}</pre>
				<h3>Saved lyrics</h3>
				<pre>{snapshot.lyrics === ''
						? 'Saved lyrics field is empty.'
						: (snapshot.lyrics ?? 'No saved lyrics available.')}</pre>
				<p class="hint">
					Requested arrangements are source instructions, not measured recording sections.
				</p>
				<details>
					<summary>Full source snapshot &amp; provenance</summary>
					<pre>{JSON.stringify(snapshot, null, 2)}</pre>
				</details>{:else}<p>
					No library source linked. Link this mix track in Motion to inspect its saved prompt and
					lyrics.
				</p>{/if}
		</details>
		<details>
			<summary>Optional lyric intention</summary><label
				>Exact saved lyric excerpt<textarea
					rows="2"
					value={selected.lyricExcerpt ?? ''}
					onchange={(e) => patch({ lyricExcerpt: e.currentTarget.value || undefined })}
					disabled={disabled || busy}></textarea></label
			><label
				>Confirmed lyric cue<select
					value={selected.lyricCueId ?? ''}
					onchange={(e) => patch({ lyricCueId: e.currentTarget.value || undefined })}
					disabled={disabled || busy}
					><option value="">No cue</option>{#each markers as cue (cue.id)}<option value={cue.id}
							>{cue.review} · {cue.timeSeconds.toFixed(3)}s · {cue.label}</option
						>{/each}</select
				></label
			>
			<p class="hint">
				A lyric excerpt needs matching saved text and a confirmed cue inside this range. Do not
				invent vocals for instrumentals.
			</p>
		</details>
		<label class="check"
			><input
				type="checkbox"
				checked={selected.review === 'confirmed'}
				onchange={(e) =>
					patch({ review: e.currentTarget.checked ? 'confirmed' : 'candidate' }, true)}
				disabled={disabled || busy}
			/>I reviewed this story intention and its audio range</label
		>
		<p class="hint">
			Editing direction, range or content clears confirmation. Confirmation alone does not validate
			boundary cues.
		</p>
		<div class="actions">
			<button
				onclick={() => currentFrozen && onUseBeat(selected!, currentFrozen)}
				disabled={disabled ||
					busy ||
					!currentFrozen?.plan.beats.find((beat) => beat.id === selected?.id)?.ready}
				>Use compiled shot in Motion</button
			><button onclick={remove} disabled={disabled || busy}>Remove beat</button>
		</div>
		<p class="hint">
			Requires the current frozen, ready story beat. Motion uses its compiled prompt and recording
			range; no generation is submitted here.
		</p>
	{/if}
	<div class="compile">
		<h3>{currentFrozen ? 'Frozen saved compilation' : 'Local preview · not frozen'}</h3>
		{#if preview.error}<p class="error" role="alert">
				{preview.error}
			</p>{/if}{#if currentFrozen?.plan ?? preview.plan}{@const plan = (currentFrozen?.plan ??
				preview.plan)!}
			<p>
				{plan.ready ? 'Ready for production planning' : 'Needs review'} · {plan.beats.length} compiled
				beats
			</p>
			{#each plan.issues.filter((issue) => !issue.beatId) as issue, index (index)}<p
					class:error={issue.severity === 'blocker'}
					class="issue"
				>
					{issue.severity === 'blocker' ? 'Blocked' : 'Warning'}: {issue.message}
				</p>{/each}{#if selected}<p class="hint">
					Selected beat · {selected.title.replace(/^Candidate · /, '')}
				</p>
				{#each (plan.beats.find((beat) => beat.id === selected?.id)?.issues ?? []).filter((issue) => issue.beatId === selected?.id) as issue, index (index)}<p
						class:error={issue.severity === 'blocker'}
						class="issue"
					>
						{issue.severity === 'blocker' ? 'Blocked' : 'Warning'}: {issue.message}
					</p>{/each}{/if}
			{#each plan.beats as beat (beat.id)}<details>
					<summary>{beat.ready ? 'Ready' : 'Needs review'} · {beat.title}</summary>
					<p>{beat.durationSeconds.toFixed(3)} s · frames {beat.startFrame}–{beat.endFrame}</p>
					<p class="hint">
						Boundary quantization: {(beat.startErrorSeconds * 1000).toFixed(2)} / {(
							beat.endErrorSeconds * 1000
						).toFixed(2)} ms
					</p>
					<pre>{beat.prompt}</pre>
					{#each beat.issues as issue, index (index)}<p class="issue">{issue.message}</p>{/each}
				</details>{/each}{/if}{#if currentFrozen}<p class="hint">
				Saved revision {currentFrozen.revision}
			</p>
			<code>{currentFrozen.compiledSha256}</code>{:else if frozen}<p class="hint">
				Inputs changed; compile again to freeze the current revision.
			</p>{/if}<button
			onclick={() => void compileSaved()}
			disabled={disabled || busy || !draft.storyPlan}
			>{busy ? 'Saving & compiling…' : 'Save & compile story'}</button
		>
		<p class="hint">
			A long editorial sequence may require multiple short generations and reviewed bridges. Ready
			does not mean a provider job was run.
		</p>
	</div>
	{#if error}<p class="error" role="alert">{error}</p>{/if}
</section>

<style>
	.story-panel {
		display: grid;
		gap: 0.65rem;
		min-width: 0;
		font-size: var(--text-sm);
		color: var(--color-text-primary);
	}
	label {
		display: grid;
		gap: 0.3rem;
		font-size: var(--text-xs);
	}
	textarea,
	input:not([type='checkbox']),
	select {
		width: 100%;
		min-width: 0;
		box-sizing: border-box;
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		padding: 0.4rem;
		font: inherit;
	}
	textarea {
		resize: vertical;
	}
	button {
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		background: var(--color-surface-card);
		color: var(--color-text-primary);
		padding: 0.4rem 0.5rem;
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	button:focus-visible,
	input:focus-visible,
	select:focus-visible,
	textarea:focus-visible {
		outline: 2px solid var(--color-accent-interactive);
		outline-offset: 2px;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem;
		align-items: center;
	}
	.range {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.5rem;
	}
	.check {
		display: flex;
		align-items: start;
		gap: 0.4rem;
	}
	.hint,
	.issue {
		font-size: var(--text-xs);
		line-height: 1.5;
		color: var(--color-text-muted);
	}
	.error {
		color: var(--color-status-danger);
	}
	summary {
		cursor: pointer;
		font-weight: var(--weight-semibold);
	}
	details {
		border-top: 1px solid var(--color-border-subtle);
		padding-top: 0.5rem;
	}
	pre {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		font-size: var(--text-xs);
		line-height: 1.5;
		max-height: 15rem;
		overflow: auto;
	}
	code {
		font-size: var(--text-2xs);
		overflow-wrap: anywhere;
	}
	.compile {
		border-top: 1px solid var(--color-border-strong);
		padding-top: 0.65rem;
		display: grid;
		gap: 0.5rem;
	}
	h2,
	h3,
	p {
		margin: 0;
	}
	h3 {
		font-size: var(--text-sm);
	}
	.review {
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
	}
</style>
