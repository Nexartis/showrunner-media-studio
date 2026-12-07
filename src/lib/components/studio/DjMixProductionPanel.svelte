<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type { DjMixDraft } from '$lib/dj-mix/contracts';
	import {
		createDjMixProduction,
		createProductionDesignContext,
		type ProductionDesignContext,
		productionDuration,
		productionProgramSeconds,
		productionTextSchema,
		productionVideoClipSchema,
		productionLyricSchema,
		productionAudioClipSchema,
		type DjMixProduction
	} from '$lib/dj-mix/production';
	import type { DjMixMediaAsset } from './dj-mix-editor';
	import ProductionClipTiming from './ProductionClipTiming.svelte';
	import { compileDjMixProductionContext } from '$lib/dj-mix/production-context';
	import DjMixTransitionReview from './DjMixTransitionReview.svelte';
	interface Props {
		draft: DjMixDraft;
		timeSeconds: number;
		assets: DjMixMediaAsset[];
		disabled?: boolean;
		onEdit: (change: (value: DjMixDraft) => void) => void;
		onSeek: (seconds: number) => void;
	}
	let { draft, timeSeconds, assets, disabled = false, onEdit, onSeek }: Props = $props();
	let tab = $state<'notes' | 'transitions' | 'layers' | 'text' | 'lyrics' | 'program' | 'context'>(
		'notes'
	);
	let noteKind = $state<'note' | 'mood' | 'transition' | 'performance'>('note');
	let noteText = $state('');
	let noteFilter = $state('all');
	let noteSearch = $state('');
	let notesLimit = $state(20);
	let assetId = $state('');
	let pictureLayerId = $state('');
	let audioPath = $state('');
	let audioImportBusy = $state(false);
	let text = $state('');
	let textRole = $state<'label' | 'callout' | 'credit'>('label');
	let lyricTrackId = $state('');
	let lyricText = $state('');
	let translation = $state('');
	let sourceLanguage = $state<'en' | 'es'>('es');
	let error = $state('');
	const production = $derived(
		draft.production ?? createDjMixProduction(draft.audio.sources[0].sha256)
	);
	const filteredNotes = $derived(
		[...production.annotations]
			.filter((note) => {
				if (note.transitionIntent) return false;
				const vocal = note.kind === 'note' && /^Vocal candidate/i.test(note.text);
				const matchesKind =
					noteFilter === 'all' ||
					(noteFilter === 'vocal'
						? vocal
						: note.kind === noteFilter && (noteFilter !== 'note' || !vocal));
				return (
					matchesKind && note.text.toLocaleLowerCase().includes(noteSearch.toLocaleLowerCase())
				);
			})
			.sort((a, b) => a.startSeconds - b.startSeconds)
	);

	const design = $derived(production.designContext ?? createProductionDesignContext());
	const sharedContext = $derived(compileDjMixProductionContext(draft, { includeSourceText: true }));
	let referenceAssetId = $state('');
	let referenceRole = $state<'character' | 'style' | 'environment' | 'community' | 'branding'>(
		'character'
	);
	let intentionTrackId = $state('');
	const intentionTrack = $derived(
		draft.tracks.find((t) => t.id === intentionTrackId) ??
			draft.tracks.find((t) => timeSeconds >= t.startSeconds && timeSeconds < t.endSeconds) ??
			draft.tracks[0]
	);
	function updateDesign(change: (value: ProductionDesignContext) => void) {
		update((value) => {
			value.designContext ??= createProductionDesignContext();
			change(value.designContext);
		});
	}
	async function copyContext() {
		try {
			await navigator.clipboard.writeText(JSON.stringify(sharedContext, null, 2));
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not copy generation context.';
		}
	}

	function fieldLabel(key: string): string {
		const labels: Record<string, string> = {
			startSeconds: 'Start (s)',
			endSeconds: 'End (s)',
			inSeconds: 'Source in-point (s)',
			gainDb: 'Gain (dB)',
			duckRecordingDb: 'Music ducking (dB)',
			duckAttackSeconds: 'Duck attack (s)',
			duckReleaseSeconds: 'Duck release (s)',
			fadeInSeconds: 'Fade in (s)',
			fadeOutSeconds: 'Fade out (s)',
			x: 'Center X',
			y: 'Center Y',
			width: 'Width (× frame)',
			height: 'Height (× frame)',
			opacity: 'Opacity',
			fontSize: 'Font size (output px)'
		};
		return labels[key] ?? key;
	}
	const recordingDuration = $derived(
		draft.audio.sources.at(-1)!.startOffsetSeconds + draft.audio.sources.at(-1)!.durationSeconds
	);
	const linkedTrack = $derived(draft.tracks.find((track) => track.id === lyricTrackId));
	const suppliedLines = $derived(
		(linkedTrack?.libraryTrackRef?.snapshot.lyrics ?? '')
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter((line) => line && !/^\[.*\]$/.test(line))
	);
	function id(prefix: string) {
		return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
	}
	function update(change: (value: DjMixProduction) => void) {
		error = '';
		onEdit((value) => {
			value.production ??= createDjMixProduction(value.audio.sources[0].sha256);
			change(value.production);
		});
	}
	function range(seconds = 8) {
		const start = Math.max(0, Math.min(recordingDuration - 1 / draft.output.fps, timeSeconds));
		return { startSeconds: start, endSeconds: Math.min(recordingDuration, start + seconds) };
	}
	function addNote() {
		if (!noteText.trim()) return;
		update((value) =>
			value.annotations.push({
				id: id('note'),
				kind: noteKind,
				clock: 'recording',
				startSeconds: range().startSeconds,
				text: noteText.trim(),
				review: 'candidate'
			})
		);
		noteText = '';
	}
	function addVisual() {
		const asset = assets.find((item) => item.id === assetId);
		if (!asset) return;
		const destination =
			production.videoLayers.find((item) => item.id === pictureLayerId) ??
			(pictureLayerId === 'new' ? undefined : production.videoLayers.at(-1));
		if ((destination?.clips.length ?? 0) >= 128) {
			error = 'This picture layer is full. Choose another layer or create a new one.';
			return;
		}
		if (!destination && production.videoLayers.length >= 8) {
			error = 'The project already has eight picture layers. Choose an existing layer.';
			return;
		}
		update((value) => {
			const clip = productionVideoClipSchema.parse({
				kind: asset.kind,
				filePath: asset.filePath,
				sha256: asset.sha256,
				byteLength: asset.byteLength,
				sourceDurationSeconds: asset.sourceDurationSeconds,
				provenanceRefs: asset.provenanceRefs,
				id: id('picture'),
				clock: 'recording',
				...range(Math.min(8, asset.sourceDurationSeconds ?? 8)),
				x: 0.5,
				y: 0.5,
				width: 1,
				height: 1,
				opacity: 1,
				inSeconds: 0,
				fit: 'contain',
				loop: false,
				keyframes: [],
				fadeInSeconds: 0,
				fadeOutSeconds: 0
			});
			const layer =
				value.videoLayers.find((item) => item.id === pictureLayerId) ??
				(pictureLayerId === 'new' ? undefined : value.videoLayers.at(-1));
			if (layer) layer.clips.push(clip);
			else
				value.videoLayers.push({
					id: id('video'),
					name: `Picture layer ${value.videoLayers.length + 1}`,
					enabled: true,
					clips: [clip]
				});
		});
	}
	async function importAudio() {
		if (!audioPath.trim() || audioImportBusy) return;
		audioImportBusy = true;
		error = '';
		try {
			const response = await fetch('/api/local/dj-mix/audio-assets', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ sourcePath: audioPath.trim() })
			});
			const result = await response.json();
			if (!response.ok || !result.ok) throw new Error(result.message ?? 'Audio import failed');
			const asset = result.asset;
			update((value) =>
				value.audioLayers.push({
					id: id('audio'),
					name: asset.label,
					enabled: true,
					clips: [
						productionAudioClipSchema.parse({
							id: id('sound'),
							clock: 'recording',
							...range(Math.min(8, asset.sourceDurationSeconds)),
							filePath: asset.filePath,
							sha256: asset.sha256,
							byteLength: asset.byteLength,
							sourceDurationSeconds: asset.sourceDurationSeconds
						})
					]
				})
			);
			audioPath = '';
		} catch (problem) {
			error = problem instanceof Error ? problem.message : String(problem);
		} finally {
			audioImportBusy = false;
		}
	}
	function addText() {
		if (!text.trim()) return;
		update((value) =>
			value.textOverlays.push(
				productionTextSchema.parse({
					id: id('text'),
					clock: 'recording',
					...range(),
					text: text.trim(),
					role: textRole
				})
			)
		);
		text = '';
	}
	function addLyric() {
		const ref = linkedTrack?.libraryTrackRef;
		if (!ref || !lyricText || !translation.trim()) return;
		update((value) =>
			value.lyrics.push(
				productionLyricSchema.parse({
					id: id('lyric'),
					trackId: linkedTrack!.id,
					sourceVersionId: ref.versionId,
					sourceSha256: ref.sourceSha256,
					snapshotSha256: ref.snapshotSha256,
					...range(4),
					sourceLanguage,
					sourceText: lyricText,
					translationLanguage: sourceLanguage === 'es' ? 'en' : 'es',
					translatedText: translation.trim(),
					review: 'candidate'
				})
			)
		);
		translation = '';
	}
	function number(event: Event) {
		return Number((event.currentTarget as HTMLInputElement).value);
	}
	function time(value: number) {
		return `${Math.floor(Math.max(0, value) / 60)}:${(Math.max(0, value) % 60).toFixed(1).padStart(4, '0')}`;
	}
</script>

<section class="production-panel" aria-label="Production layers and review notes">
	<nav class="panel-tabs" aria-label="Production tools">
		{#each ['notes', 'transitions', 'layers', 'text', 'lyrics', 'program', 'context'] as name (name)}<button
				class:chosen={tab === name}
				aria-pressed={tab === name}
				onclick={() => (tab = name as typeof tab)}
				>{name === 'text'
					? 'Text & credits'
					: name === 'lyrics'
						? 'Bilingual'
						: name[0].toUpperCase() + name.slice(1)}</button
			>{/each}
	</nav>
	<p class="clock-note">
		Recording {time(timeSeconds)} · Program {time(
			productionProgramSeconds(production, timeSeconds)
		)}
	</p>
	{#if error}<p role="alert">{error}</p>{/if}
	<fieldset {disabled}>
		{#if tab === 'transitions'}
			<DjMixTransitionReview {draft} {onSeek} onUpdate={update} />
		{:else if tab === 'notes'}
			<h2>Mark a moment</h2>
			<p class="hint">
				Capture a mood change, rough transition or live stop/start. Notes are candidates until you
				confirm them.
			</p>
			<label
				>Moment type<select bind:value={noteKind}
					><option value="note">Note</option><option value="mood">Mood change</option><option
						value="transition">Transition to review</option
					><option value="performance">Live performance moment</option></select
				></label
			>
			<label
				>Review note<textarea
					bind:value={noteText}
					rows="3"
					maxlength="4000"
					placeholder="What would you like to happen here?"></textarea></label
			>
			<button class="primary" onclick={addNote} disabled={!noteText.trim()}
				>Add candidate at playhead</button
			>
			<div class="pair">
				<label
					>Filter moments<select bind:value={noteFilter} onchange={() => (notesLimit = 20)}
						><option value="all">All moments</option><option value="mood">Mood changes</option
						><option value="transition">Transitions to review</option><option value="performance"
							>Live performance</option
						><option value="note">General notes</option><option value="vocal"
							>Vocal candidates</option
						></select
					></label
				><label
					>Search moments<input
						type="search"
						bind:value={noteSearch}
						oninput={() => (notesLimit = 20)}
						placeholder="Find a song, word or note"
					/></label
				>
			</div>
			<p class="hint">
				{filteredNotes.length} matching moments · showing {Math.min(
					notesLimit,
					filteredNotes.length
				)}
			</p>
			{#each filteredNotes.slice(0, notesLimit) as note (note.id)}<details class="item">
					<summary
						>{time(note.startSeconds)} · {note.review}
						{note.kind}<span class="note-excerpt">{note.text.slice(0, 90)}</span></summary
					>
					<button
						onclick={() =>
							onSeek(
								note.clock === 'recording'
									? note.startSeconds
									: note.startSeconds - production.program.prerollSeconds
							)}>Jump to moment</button
					>
					<label
						>Note<textarea
							value={note.text}
							onchange={(event) =>
								update(
									(value) =>
										(value.annotations.find((item) => item.id === note.id)!.text =
											event.currentTarget.value)
								)}></textarea></label
					>
					<div class="pair">
						<label
							>Start (s)<input
								type="number"
								min="0"
								step=".001"
								value={note.startSeconds}
								onchange={(event) =>
									update(
										(value) =>
											(value.annotations.find((item) => item.id === note.id)!.startSeconds =
												number(event))
									)}
							/></label
						><label
							>Review<select
								value={note.review}
								onchange={(event) =>
									update(
										(value) =>
											(value.annotations.find((item) => item.id === note.id)!.review = event
												.currentTarget.value as 'candidate' | 'confirmed')
									)}
								><option value="candidate">Candidate</option><option value="confirmed"
									>Confirmed by me</option
								></select
							></label
						>
					</div>
					<button
						class="remove"
						onclick={() =>
							update(
								(value) =>
									(value.annotations = value.annotations.filter((item) => item.id !== note.id))
							)}>Remove note</button
					>
				</details>{:else}<p class="hint empty">No moments match this filter.</p>{/each}
			{#if filteredNotes.length > notesLimit}<button onclick={() => (notesLimit += 20)}
					>Show 20 more moments</button
				>{/if}
		{:else if tab === 'context'}
			<h3>Story &amp; visual direction</h3>
			<p>
				Keep the story light and playful. Use lyrics as broad motifs, with recurring characters and
				room for musical surprises. Candidate analysis remains unreviewed.
			</p>
			<label
				>Universe<textarea
					rows="3"
					maxlength="4000"
					value={design.universe}
					onchange={(e) => updateDesign((v) => (v.universe = e.currentTarget.value))}
				></textarea></label
			>
			<label
				>Tone<textarea
					rows="2"
					maxlength="2000"
					value={design.tone}
					onchange={(e) => updateDesign((v) => (v.tone = e.currentTarget.value))}></textarea></label
			>
			<label
				>Visual style<textarea
					rows="3"
					maxlength="4000"
					value={design.visualStyle}
					onchange={(e) => updateDesign((v) => (v.visualStyle = e.currentTarget.value))}
				></textarea></label
			>
			<label
				>Continuity &amp; character locks<textarea
					rows="3"
					maxlength="4000"
					value={design.continuity}
					onchange={(e) => updateDesign((v) => (v.continuity = e.currentTarget.value))}
				></textarea></label
			>
			<label
				>Recurring characters (one name — description per line)<textarea
					rows="4"
					value={design.characters.map((c) => c.name + ' — ' + c.description).join('\n')}
					onchange={(e) =>
						updateDesign(
							(v) =>
								(v.characters = e.currentTarget.value
									.split(/\n/)
									.filter((x) => x.trim())
									.slice(0, 32)
									.map((line) => {
										const [name, ...description] = line.split(' — ');
										return {
											name: name.trim().slice(0, 200),
											description: description.join(' — ').slice(0, 2000)
										};
									}))
						)}></textarea></label
			>
			<label
				>Recurring motifs (one per line)<textarea
					rows="3"
					value={design.motifs.join('\n')}
					onchange={(e) =>
						updateDesign(
							(v) =>
								(v.motifs = e.currentTarget.value
									.split(/\n/)
									.map((x) => x.trim().slice(0, 500))
									.filter(Boolean)
									.slice(0, 32))
						)}></textarea></label
			>
			<label
				>Avoid (one per line)<textarea
					rows="2"
					value={design.avoid.join('\n')}
					onchange={(e) =>
						updateDesign(
							(v) =>
								(v.avoid = e.currentTarget.value
									.split(/\n/)
									.map((x) => x.trim().slice(0, 500))
									.filter(Boolean)
									.slice(0, 32))
						)}></textarea></label
			>
			<label
				>Lyric interpretation<select
					value={design.lyricApproach}
					onchange={(e) =>
						updateDesign(
							(v) =>
								(v.lyricApproach = e.currentTarget
									.value as ProductionDesignContext['lyricApproach'])
						)}
					><option value="motif-led">Broad motifs · avoid illustrating every line</option><option
						value="literal">Literal · requires reviewed words and timing</option
					></select
				></label
			>
			<label
				>Direction review<select
					value={design.review}
					onchange={(e) =>
						updateDesign(
							(v) => (v.review = e.currentTarget.value as ProductionDesignContext['review'])
						)}
					><option value="candidate">Candidate direction</option><option value="confirmed"
						>Reviewed direction</option
					></select
				></label
			>
			<p>Reviewing direction does not authorize generation or approve candidate lyrics.</p>

			<h3>Generation route</h3>
			<label
				>Generation provider<select
					value={design.generationRoute.provider}
					onchange={(e) =>
						updateDesign(
							(v) =>
								(v.generationRoute.provider = e.currentTarget
									.value as ProductionDesignContext['generationRoute']['provider'])
						)}
					><option value="unselected">Choose a route before generation</option><option value="aethr"
						>Aethr · connected external account</option
					><option value="fal">fal · Showrunner quoted video</option><option value="comfy"
						>Comfy · workflow generation</option
					></select
				></label
			>
			{#if design.generationRoute.provider === 'aethr'}<p>
					Aethr uses the connected Aethr / Solunaria tools. Studio fal Generate controls do not
					submit to Aethr. Local reference files must first be admitted through the chosen
					provider’s supported route.
				</p>{:else if design.generationRoute.provider === 'fal'}<p>
					Use the Showrunner cloud video controls for a reviewed seed, current quote and explicit cost
					approval.
				</p>{:else if design.generationRoute.provider === 'comfy'}<p>
					Use the workflow controls with a reviewed workflow and current provider readiness.
					Choosing a route runs nothing.
				</p>{/if}
			<label
				>Generation model ID<input
					value={design.generationRoute.modelId}
					maxlength="300"
					onchange={(e) => updateDesign((v) => (v.generationRoute.modelId = e.currentTarget.value))}
				/></label
			>
			<label
				>Generation workflow ID<input
					value={design.generationRoute.workflowId}
					maxlength="300"
					onchange={(e) =>
						updateDesign((v) => (v.generationRoute.workflowId = e.currentTarget.value))}
				/></label
			>
			<h3>Chapter intention</h3>
			<label
				>Story chapter<select
					value={intentionTrack?.id ?? ''}
					onchange={(e) => (intentionTrackId = e.currentTarget.value)}
					>{#each draft.tracks as track (track.id)}<option value={track.id}
							>{track.index}. {track.title}</option
						>{/each}</select
				></label
			>
			{#if intentionTrack}<label
					>Scene intention<textarea
						rows="3"
						maxlength="4000"
						value={design.chapterIntentions.find((i) => i.trackId === intentionTrack!.id)
							?.intention ?? ''}
						onchange={(e) => {
							const text = e.currentTarget.value;
							const trackId = intentionTrack!.id;
							updateDesign((v) => {
								const item = v.chapterIntentions.find((i) => i.trackId === trackId);
								if (item) {
									item.intention = text;
									item.review = 'candidate';
								} else v.chapterIntentions.push({ trackId, intention: text, review: 'candidate' });
							});
						}}></textarea></label
				>{/if}
			<h3>Reference choices</h3>
			<label
				>Admitted visual reference<select bind:value={referenceAssetId}
					><option value="">Choose an existing asset</option
					>{#each assets as asset (asset.id)}<option value={asset.id}>{asset.label}</option
						>{/each}</select
				></label
			>
			<label
				>Reference role<select bind:value={referenceRole}
					>{#each ['character', 'style', 'environment', 'community', 'branding'] as role (role)}<option
							value={role}>{role}</option
						>{/each}</select
				></label
			>
			<button
				disabled={!referenceAssetId || design.references.length >= 32}
				onclick={() => {
					const asset = assets.find((a) => a.id === referenceAssetId);
					if (!asset) return;
					updateDesign((v) => {
						if (!v.references.some((ref) => ref.sha256 === asset.sha256))
							v.references.push({
								assetId: 'asset-' + asset.sha256,
								sha256: asset.sha256,
								role: referenceRole,
								note: asset.label,
								selected: false
							});
					});
				}}>Add reference choice</button
			>
			{#each design.references as ref, index (ref.sha256)}<details class="item">
					<summary
						>{ref.role} · {ref.note || ref.sha256.slice(0, 12)} · {ref.selected
							? 'selected'
							: 'available'}</summary
					><label
						><input
							type="checkbox"
							checked={ref.selected}
							onchange={(e) =>
								updateDesign((v) => (v.references[index].selected = e.currentTarget.checked))}
						/>Use as a design reference</label
					><label
						>Reference note<textarea
							value={ref.note}
							maxlength="2000"
							onchange={(e) =>
								updateDesign((v) => (v.references[index].note = e.currentTarget.value))}
						></textarea></label
					><code>{ref.sha256}</code><button
						onclick={() => updateDesign((v) => v.references.splice(index, 1))}
						>Remove reference choice</button
					>
				</details>{/each}
			<h3>Shared generation context</h3>
			<p>
				{sharedContext.pagination.totalChapters} chapters · {sharedContext.annotations.candidate} candidate
				notes · {sharedContext.lyrics.candidateEvents} candidate lyric cues. Original recording clock
				retained.
			</p>
			<p>{sharedContext.designBrief.guidance}</p>
			{#each sharedContext.issues as issue (issue.code)}<p>{issue.message}</p>{/each}
			<button onclick={() => void copyContext()}>Copy generation context</button>
			<details class="item">
				<summary>Source-bound context · app and MCP</summary>
				<pre class="context-json">{JSON.stringify(sharedContext, null, 2)}</pre>
			</details>
			<p>
				This view submits no jobs. Choose and review a shot, check the provider, and approve its
				cost before paid generation.
			</p>
		{:else if tab === 'program'}
			<h2>Program timing</h2>
			<p class="hint">
				Opening and closing cards extend the program. The original recording and every musical cue
				keep their source time.
			</p>
			<div class="pair">
				<label
					>Pre-roll (seconds)<input
						type="number"
						min="0"
						max="300"
						step=".1"
						value={production.program.prerollSeconds}
						onchange={(event) => update((value) => (value.program.prerollSeconds = number(event)))}
					/></label
				><label
					>Post-roll (seconds)<input
						type="number"
						min="0"
						max="300"
						step=".1"
						value={production.program.postrollSeconds}
						onchange={(event) => update((value) => (value.program.postrollSeconds = number(event)))}
					/></label
				>
			</div>
			<label
				>Program preview position<input
					type="range"
					min="0"
					max={productionDuration(production, recordingDuration)}
					step={1 / draft.output.fps}
					value={productionProgramSeconds(production, timeSeconds)}
					oninput={(event) => onSeek(number(event) - production.program.prerollSeconds)}
				/></label
			>
			<div class="pair">
				<button onclick={() => onSeek(-production.program.prerollSeconds)}>Preview opening</button
				><button onclick={() => onSeek(recordingDuration)}>Preview closing</button>
			</div>
			<dl>
				<dt>Recording</dt>
				<dd>{time(recordingDuration)}</dd>
				<dt>Complete program</dt>
				<dd>{time(productionDuration(production, recordingDuration))}</dd>
			</dl>
			<p class="hint">
				The preview can seek through the complete program. Additional audio and credits must declare
				recording or program time explicitly.
			</p>
		{:else if tab === 'layers'}
			<h2>Picture and audio layers</h2>
			<p class="hint">
				Layers are ordered from bottom to top. The master recording stays separate and unchanged.
			</p>
			<details>
				<summary>Add a voiceover or sound clip</summary><label
					>Local audio path<input
						bind:value={audioPath}
						placeholder="Path to an audio file"
					/></label
				><button onclick={() => void importAudio()} disabled={!audioPath.trim() || audioImportBusy}
					>{audioImportBusy ? 'Importing audio…' : 'Import audio at playhead'}</button
				>
				<p class="hint">
					Original recording stays unchanged. Gain, fades and recording ducking are explicit clip
					settings.
				</p>
			</details>
			<label
				>Media asset<select bind:value={assetId}
					><option value="">Choose imported image or video</option
					>{#each assets as asset (asset.id)}<option value={asset.id}>{asset.label}</option
						>{/each}</select
				></label
			>
			<label
				>Add to picture layer<select bind:value={pictureLayerId}
					><option value="">Top picture layer</option
					>{#each production.videoLayers as layer (layer.id)}<option value={layer.id}
							>{layer.name}</option
						>{/each}<option value="new" disabled={production.videoLayers.length >= 8}
						>New picture layer</option
					></select
				></label
			>
			<button
				onclick={addVisual}
				disabled={!assetId || (pictureLayerId === 'new' && production.videoLayers.length >= 8)}
				>Add picture at playhead</button
			>
			<p class="hint">
				Later layers appear above earlier layers. Move clips between layers without changing their
				timing.
			</p>
			{#each production.videoLayers as layer, li (layer.id)}<article class="item">
					<div class="item-heading">
						<label class="check"
							><input
								type="checkbox"
								checked={layer.enabled}
								onchange={(event) =>
									update((value) => (value.videoLayers[li].enabled = event.currentTarget.checked))}
							/>Visible</label
						>
						<span class="badge">Picture layer {li + 1} · {layer.clips.length} clips</span>
					</div>
					<label
						>Layer name<input
							value={layer.name}
							maxlength="200"
							onchange={(event) =>
								update((value) => (value.videoLayers[li].name = event.currentTarget.value))}
						/></label
					>
					<div class="layer-actions" aria-label="Picture layer order">
						<button
							disabled={li === 0}
							onclick={() =>
								update((value) => {
									[value.videoLayers[li - 1], value.videoLayers[li]] = [
										value.videoLayers[li],
										value.videoLayers[li - 1]
									];
								})}>Send backward</button
						>
						<button
							disabled={li === production.videoLayers.length - 1}
							onclick={() =>
								update((value) => {
									[value.videoLayers[li], value.videoLayers[li + 1]] = [
										value.videoLayers[li + 1],
										value.videoLayers[li]
									];
								})}>Bring forward</button
						>
					</div>
					{#each [...layer.clips].sort((a, b) => a.startSeconds - b.startSeconds) as clip (clip.id)}
						{@const ci = layer.clips.findIndex((item) => item.id === clip.id)}
						<details class="clip-item">
							<summary
								><strong
									>{assets.find((asset) => asset.sha256 === clip.sha256)?.label ??
										clip.filePath.split(/[\\/]/).at(-1) ??
										clip.kind}</strong
								><span class="note-excerpt"
									>{clip.kind} · {time(clip.startSeconds)}–{time(clip.endSeconds)} · {clip.clock}</span
								></summary
							>
							<h3>Timing &amp; source</h3>
							<ProductionClipTiming
								{clip}
								fps={draft.output.fps}
								{recordingDuration}
								prerollSeconds={production.program.prerollSeconds}
								programDuration={productionDuration(production, recordingDuration)}
								{timeSeconds}
								{onSeek}
								onChange={(next) => update((value) => (value.videoLayers[li].clips[ci] = next))}
							/>
							<label
								>Picture layer<select
									value={layer.id}
									onchange={(event) => {
										const destinationId = event.currentTarget.value;
										update((value) => {
											const source = value.videoLayers.find((item) => item.id === layer.id);
											const destination = value.videoLayers.find(
												(item) => item.id === destinationId
											);
											if (
												!source ||
												!destination ||
												source === destination ||
												destination.clips.length >= 128
											)
												return;
											const at = source.clips.findIndex((item) => item.id === clip.id);
											if (at >= 0) destination.clips.push(...source.clips.splice(at, 1));
										});
									}}
									>{#each production.videoLayers as destination (destination.id)}<option
											value={destination.id}
											disabled={destination.id !== layer.id && destination.clips.length >= 128}
											>{destination.name}</option
										>{/each}</select
								></label
							>
							<details>
								<summary>Appearance &amp; framing</summary>
								<label
									>Fit<select
										value={clip.fit}
										onchange={(event) =>
											update(
												(value) =>
													(value.videoLayers[li].clips[ci].fit = event.currentTarget.value as
														'cover' | 'contain')
											)}
										><option value="contain">Contain · preserve whole picture</option><option
											value="cover">Cover · fill the frame</option
										></select
									></label
								>
								<div class="pair">
									{#each [{ key: 'x', min: -2, max: 3 }, { key: 'y', min: -2, max: 3 }, { key: 'width', min: 0.01, max: 2 }, { key: 'height', min: 0.01, max: 2 }, { key: 'opacity', min: 0, max: 1 }] as field (field.key)}<label
											>{fieldLabel(field.key)}<input
												type="number"
												min={field.min}
												max={field.max}
												step=".01"
												value={clip[field.key as 'x']}
												onchange={(event) =>
													update(
														(value) =>
															(value.videoLayers[li].clips[ci][field.key as 'x'] = number(event))
													)}
											/></label
										>{/each}
								</div>
							</details>
							{#if clip.kind === 'video'}<label class="check"
									><input
										type="checkbox"
										checked={clip.loop}
										onchange={(event) =>
											update(
												(value) =>
													(value.videoLayers[li].clips[ci].loop = event.currentTarget.checked)
											)}
									/>Loop source explicitly</label
								>{/if}
							{#if clip.keyframes.length}<p class="hint">
									{clip.keyframes.length} position keyframes retained. Moving is supported; trimming a
									clip with position keyframes is currently unavailable.
								</p>{/if}
							<button
								class="remove"
								onclick={() =>
									update(
										(value) =>
											(value.videoLayers[li].clips = value.videoLayers[li].clips.filter(
												(item) => item.id !== clip.id
											))
									)}>Remove picture clip</button
							>
						</details>
					{:else}<p class="hint">
							No clips on this layer. Choose it above to add a picture.
						</p>{/each}
				</article>{/each}
			{#each production.audioLayers as layer, li (layer.id)}<article class="item">
					<label class="check"
						><input
							type="checkbox"
							checked={layer.enabled}
							onchange={(event) =>
								update((value) => (value.audioLayers[li].enabled = event.currentTarget.checked))}
						/>{layer.name}</label
					>{#each layer.clips as clip, ci (clip.id)}<details>
							<summary>Audio · {time(clip.startSeconds)}–{time(clip.endSeconds)}</summary>
							<ProductionClipTiming
								{clip}
								fps={draft.output.fps}
								{recordingDuration}
								prerollSeconds={production.program.prerollSeconds}
								programDuration={productionDuration(production, recordingDuration)}
								{timeSeconds}
								{onSeek}
								onChange={(next) => update((value) => (value.audioLayers[li].clips[ci] = next))}
							/>
							<div class="pair">
								{#each ['gainDb', 'duckRecordingDb', 'duckAttackSeconds', 'duckReleaseSeconds'] as key (key)}<label
										>{fieldLabel(key)}<input
											type="number"
											step=".1"
											value={clip[key as 'gainDb']}
											onchange={(event) =>
												update((value) => {
													value.audioLayers[li].clips[ci][key as 'gainDb'] = number(event);
												})}
										/></label
									>{/each}
							</div>
							<button
								class="remove"
								onclick={() =>
									update(
										(value) =>
											(value.audioLayers[li].clips = value.audioLayers[li].clips.filter(
												(item) => item.id !== clip.id
											))
									)}>Remove audio clip</button
							>
						</details>{/each}
				</article>{/each}
		{:else if tab === 'text'}
			<h2>Text and credits</h2>
			<label
				>Text role<select bind:value={textRole}
					><option value="label">Label</option><option value="callout">Callout</option><option
						value="credit">Credit</option
					></select
				></label
			><label>Overlay text<textarea bind:value={text} rows="3" maxlength="8000"></textarea></label
			><button onclick={addText} disabled={!text.trim()}>Add text at playhead</button>
			{#each production.textOverlays as item, index (item.id)}<article class="item">
					<label
						>Text<textarea
							value={item.text}
							onchange={(event) =>
								update((value) => (value.textOverlays[index].text = event.currentTarget.value))}
						></textarea></label
					>
					<div class="pair">
						{#each ['startSeconds', 'endSeconds', 'x', 'y', 'fontSize', 'fadeInSeconds', 'fadeOutSeconds'] as key (key)}<label
								>{fieldLabel(key)}<input
									type="number"
									step=".1"
									value={item[key as 'x']}
									onchange={(event) =>
										update((value) => {
											value.textOverlays[index][key as 'x'] = number(event);
										})}
								/></label
							>{/each}<label
							>Clock<select
								value={item.clock}
								onchange={(event) =>
									update(
										(value) =>
											(value.textOverlays[index].clock = event.currentTarget.value as
												'recording' | 'program')
									)}
								><option value="recording">Recording</option><option value="program">Program</option
								></select
							></label
						>
					</div>
					<button
						class="remove"
						onclick={() =>
							update(
								(value) =>
									(value.textOverlays = value.textOverlays.filter((text) => text.id !== item.id))
							)}>Remove text</button
					>
				</article>{/each}
		{:else if tab === 'lyrics'}
			<h2>Bilingual lyric candidates</h2>
			<label class="check"
				><input
					type="checkbox"
					checked={production.lyricsEnabled}
					onchange={(event) =>
						update((value) => (value.lyricsEnabled = event.currentTarget.checked))}
				/>Show bilingual lyrics</label
			>
			<p class="hint">
				Turning display off retains every candidate for later review and leaves it out of the
				export.
			</p>
			<p class="hint">
				Supplied words are source context, not proof they were sung. Confirm timing and translation
				by listening before export.
			</p>
			<label
				>Linked song<select bind:value={lyricTrackId} onchange={() => (lyricText = '')}
					><option value="">Choose an exact linked version</option
					>{#each draft.tracks.filter((track) => track.libraryTrackRef) as track (track.id)}<option
							value={track.id}>{track.index} · {track.title}</option
						>{/each}</select
				></label
			>
			<label
				>Supplied lyric line<select bind:value={lyricText}
					><option value="">Choose supplied words</option
					>{#each [...new Set(suppliedLines)] as line (line)}<option value={line}>{line}</option
						>{/each}</select
				></label
			>
			<label
				>Original language<select bind:value={sourceLanguage}
					><option value="es">Spanish → English</option><option value="en">English → Spanish</option
					></select
				></label
			><label>Translation candidate<textarea bind:value={translation} rows="2"></textarea></label
			><button onclick={addLyric} disabled={!lyricText || !translation.trim()}
				>Stage lyric candidate at playhead</button
			>
			{#each production.lyrics as line, index (line.id)}<article class="item">
					<div class="item-heading">
						<button onclick={() => onSeek(line.startSeconds)}
							>{time(line.startSeconds)}–{time(line.endSeconds)}</button
						><span class="badge">{line.review}</span>
					</div>
					<p>{line.sourceText}</p>
					<label
						>Translation<textarea
							value={line.translatedText}
							onchange={(event) =>
								update((value) => (value.lyrics[index].translatedText = event.currentTarget.value))}
						></textarea></label
					>
					<div class="pair">
						<label
							>Start<input
								type="number"
								min="0"
								step=".001"
								value={line.startSeconds}
								onchange={(event) =>
									update((value) => (value.lyrics[index].startSeconds = number(event)))}
							/></label
						><label
							>End<input
								type="number"
								min="0"
								step=".001"
								value={line.endSeconds}
								onchange={(event) =>
									update((value) => (value.lyrics[index].endSeconds = number(event)))}
							/></label
						><label
							>Review<select
								value={line.review}
								onchange={(event) =>
									update(
										(value) =>
											(value.lyrics[index].review = event.currentTarget.value as
												'candidate' | 'confirmed')
									)}
								><option value="candidate">Candidate</option><option value="confirmed"
									>Timing and translation confirmed by me</option
								></select
							></label
						>
					</div>
					<button
						class="remove"
						onclick={() =>
							update(
								(value) => (value.lyrics = value.lyrics.filter((item) => item.id !== line.id))
							)}>Remove lyric cue</button
					>
				</article>{/each}
		{/if}
	</fieldset>
	<p class="hint footer">
		Edits stay local until Save. Candidate notes are not lyric or beat confirmations.
	</p>
</section>

<style>
	.layer-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem;
	}
	.clip-item {
		border-top: 1px solid var(--color-border-subtle);
		padding-top: 0.6rem;
	}
	h3 {
		font-size: var(--text-xs);
		margin: 0.8rem 0 0.4rem;
	}
	.context-json {
		max-height: 20rem;
		overflow: auto;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		font-size: var(--text-2xs);
	}

	.note-excerpt {
		display: block;
		color: var(--color-text-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		margin: 0.3rem 0;
	}
	.production-panel {
		color: var(--color-text-secondary);
		min-width: 0;
	}
	.panel-tabs {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem;
		margin-bottom: 0.7rem;
	}
	button {
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		padding: 0.45rem 0.6rem;
		font: inherit;
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.chosen,
	.primary {
		border-color: var(--color-accent-interactive);
		color: var(--color-text-primary);
		background: var(--color-surface-overlay);
	}
	h2 {
		font-size: var(--text-sm);
		margin: 0.6rem 0;
	}
	.hint,
	.clock-note {
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		line-height: 1.5;
		margin: 0.5rem 0;
	}
	.clock-note {
		font-family: var(--font-mono);
	}
	fieldset {
		border: 0;
		padding: 0;
		margin: 0;
		min-width: 0;
	}
	label {
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
		font-size: var(--text-xs);
		margin: 0.65rem 0;
		min-width: 0;
	}
	input,
	select,
	textarea {
		width: 100%;
		min-height: 34px;
		padding: 0.4rem;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		font: inherit;
		box-sizing: border-box;
	}
	textarea {
		resize: vertical;
	}
	.pair {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.6rem;
	}
	.check {
		flex-direction: row;
		align-items: center;
	}
	.check input {
		width: auto;
		min-height: 0;
	}
	.item {
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		padding: 0.65rem;
		margin: 0.7rem 0;
		background: var(--color-surface-card);
	}
	.item-heading {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.3rem;
	}
	.badge {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
	}
	.remove {
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}
	details {
		margin: 0.5rem 0;
	}
	summary {
		cursor: pointer;
		font-size: var(--text-xs);
	}
	dl {
		display: grid;
		grid-template-columns: 1fr auto;
		gap: 0.5rem;
		font-size: var(--text-xs);
	}
	dd {
		margin: 0;
	}
	.footer {
		border-top: 1px solid var(--color-border-subtle);
		padding-top: 0.65rem;
	}
</style>
