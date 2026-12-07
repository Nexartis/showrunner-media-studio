<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { tick, onMount, onDestroy } from 'svelte';
	import { Button } from '$lib/components/ui';
	import type { CompiledStoryBeat } from '$lib/dj-mix/story';
	import type {
		ComfyWorkflowCatalog,
		ComfyWorkflowView,
		ComfyJob,
		CompiledComfyJob
	} from '$lib/dj-mix/comfy';
	import type { DjMixMediaAsset } from './dj-mix-editor';
	import type { DjMixDraft } from '$lib/dj-mix/contracts';
	import {
		resolveVisualRecipe,
		compileVisualRecipe,
		type VisualRecipe,
		type LibraryTrack
	} from '$lib/dj-mix/visual-recipe';
	interface Props {
		draft: DjMixDraft;
		projectId: string;
		revision: number;
		activeTrackId?: string;
		seedAssetId?: string;
		storyBinding?: { storyBeatId: string; storyCompiledSha256: string; storyOffsetSeconds: number };
		storyBeat?: CompiledStoryBeat;
		imageAssets?: DjMixMediaAsset[];
		onClearStoryBinding?: () => void;
		onPlaceStoryJob?: (jobId: string) => Promise<void>;
		disabled?: boolean;
		onEdit: (change: (value: DjMixDraft) => void) => void;
		onSaveDraft: () => Promise<boolean>;
		onCandidate: (asset: DjMixMediaAsset) => void;
		onBusyChange?: (busy: boolean) => void;
	}
	let {
		draft,
		projectId,
		revision,
		activeTrackId,
		seedAssetId,
		storyBinding,
		storyBeat,
		imageAssets = [],
		onClearStoryBinding,
		onPlaceStoryJob,
		disabled = false,
		onEdit,
		onSaveDraft,
		onCandidate,
		onBusyChange
	}: Props = $props();
	let selectedTrackId = $state('');
	let scope = $state<'track' | 'project'>('track');
	let query = $state('');
	let results = $state<LibraryTrack[]>([]);
	let linked = $state<LibraryTrack | null>(null);
	let libraryBusy = $state(false);
	let error = $state('');
	let notice = $state('');
	let loadedLinkKey = $state('');
	const selectedTrack = $derived(draft.tracks.find((track) => track.id === selectedTrackId));
	const linkedSnapshot = $derived(selectedTrack?.libraryTrackRef?.snapshot);
	const effective = $derived(
		resolveVisualRecipe({
			trackOverride: selectedTrack?.visualRecipeOverride,
			libraryRecipe: linkedSnapshot?.visualRecipe,
			projectDefault: draft.visualRecipeDefaults
		})
	);
	const editedRecipe = $derived(
		scope === 'track' ? selectedTrack?.visualRecipeOverride : draft.visualRecipeDefaults
	);
	const templateContext = $derived({
		track: {
			title: selectedTrack?.title,
			artist: selectedTrack?.artist,
			genre: linkedSnapshot?.genre ?? draft.genre,
			bpm: selectedTrack?.bpm ?? linkedSnapshot?.bpm,
			key: selectedTrack?.key ?? linkedSnapshot?.key,
			musicPrompt: linkedSnapshot?.prompt,
			lyrics: linkedSnapshot?.lyrics
		},
		project: { title: draft.title }
	});
	const compiled = $derived(
		effective.recipe ? compileVisualRecipe({ recipe: effective.recipe, ...templateContext }) : null
	);

	type PromptPoint = { seconds: number; prompt: string };
	function promptPoints(recipe: VisualRecipe | undefined): PromptPoint[] | null {
		const raw = recipe?.parameters?.promptSchedule;
		if (raw === undefined) return [];
		if (
			!Array.isArray(raw) ||
			raw.some(
				(point) =>
					!point ||
					typeof point !== 'object' ||
					typeof point.seconds !== 'number' ||
					typeof point.prompt !== 'string'
			)
		)
			return null;
		return raw as PromptPoint[];
	}
	const editedJourney = $derived(promptPoints(editedRecipe));
	const effectiveJourney = $derived(promptPoints(effective.recipe));
	function compilePoint(point: PromptPoint) {
		if (!effective.recipe) return null;
		return compileVisualRecipe({
			recipe: { ...effective.recipe, prompt: point.prompt },
			...templateContext
		});
	}
	const journeyIssue = $derived.by(() => {
		if (effectiveJourney === null) return 'The saved prompt journey has an unsupported structure.';
		if (effectiveJourney.length > 64) return 'A prompt journey supports at most 64 points.';
		const used: number[] = [];
		for (const point of effectiveJourney) {
			const frame = Math.round(point.seconds * fps);
			if (!Number.isFinite(point.seconds) || point.seconds < 0 || frame >= frames)
				return 'Every prompt point must fall inside the generated clip.';
			if (used.includes(frame)) return 'Two prompt points map to the same frame.';
			used.push(frame);
			const result = compilePoint(point);
			if (!result?.ok) return result?.errors.join('; ') ?? 'A visual recipe is required.';
		}
		return '';
	});
	function setJourney(points: PromptPoint[]): void {
		if (!editedRecipe) return;
		const parameters = { ...editedRecipe.parameters };
		if (points.length) parameters.promptSchedule = points;
		else delete parameters.promptSchedule;
		setRecipe({ ...cloneJson(editedRecipe), parameters });
	}
	function addPromptPoint(): void {
		if (!editedRecipe || !editedJourney) return;
		const last = editedJourney.at(-1);
		const seconds = last ? Math.min((frames - 1) / fps, last.seconds + 1) : 0;
		if (last && Math.round(seconds * fps) <= Math.round(last.seconds * fps)) {
			error =
				'There is no later frame in this clip. Adjust existing prompt timings before adding a point.';
			return;
		}
		setJourney([...cloneJson(editedJourney), { seconds, prompt: editedRecipe.prompt }]);
	}
	function changePromptPoint(index: number, field: 'seconds' | 'prompt', value: string): void {
		if (!editedJourney) return;
		const next = cloneJson(editedJourney);
		if (field === 'seconds') next[index].seconds = Number(value);
		else next[index].prompt = value;
		setJourney(next);
	}
	function removePromptPoint(index: number): void {
		if (editedJourney) setJourney(editedJourney.filter((_point, i) => i !== index));
	}

	const emptyRecipe: VisualRecipe = {
		prompt: '',
		negativePrompt: '',
		providerId: 'comfy',
		modelId: ''
	};
	function cloneJson<T>(value: T): T {
		return JSON.parse(JSON.stringify(value)) as T;
	}
	async function request(url: string, method = 'GET', body?: Record<string, unknown>) {
		const response = await fetch(url, {
			method,
			...(body
				? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
				: {})
		});
		const result = await response.json();
		if (!response.ok || !result.ok)
			throw new Error(result.error?.message ?? result.message ?? 'Visual recipe request failed.');
		return result;
	}
	function selectTrack(id: string): void {
		if (id !== selectedTrackId) onClearStoryBinding?.();
		selectedTrackId = id;
		results = [];
		query = '';
		notice = '';
		error = '';
	}
	async function searchLibrary(): Promise<void> {
		libraryBusy = true;
		error = '';
		notice = '';
		try {
			const data = await request(`/api/local/library?query=${encodeURIComponent(query)}`);
			results = data.tracks;
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Library search failed.';
		} finally {
			libraryBusy = false;
		}
	}
	async function loadLinked(trackId: string, versionId: string, key: string): Promise<void> {
		linked = null;
		libraryBusy = true;
		error = '';
		try {
			const data = await request(
				`/api/local/library?trackId=${encodeURIComponent(trackId)}&versionId=${encodeURIComponent(versionId)}`
			);
			if (loadedLinkKey === key)
				linked = data.tracks.find((track: LibraryTrack) => track.id === trackId) ?? null;
		} catch (cause) {
			if (loadedLinkKey === key)
				error = cause instanceof Error ? cause.message : 'Linked library track is unavailable.';
		} finally {
			if (loadedLinkKey === key) libraryBusy = false;
		}
	}
	function linkTrack(track: LibraryTrack): void {
		if (!selectedTrack || !track.reference) return;
		const target = selectedTrack.id;
		onEdit((value) => {
			const row = value.tracks.find((item) => item.id === target);
			if (row) row.libraryTrackRef = cloneJson(track.reference!);
		});
		linked = track;
		results = [];
		notice =
			'Library identity linked. Save the project to retain this mapping. Track timestamps and mix credits are unchanged.';
	}
	function unlinkTrack(): void {
		if (!selectedTrack) return;
		const target = selectedTrack.id;
		onEdit((value) => {
			const row = value.tracks.find((item) => item.id === target);
			if (row) delete row.libraryTrackRef;
		});
		linked = null;
		notice = 'Library link removed from this mix track.';
	}
	function setRecipe(recipe: VisualRecipe | undefined): void {
		const target = selectedTrack?.id;
		onEdit((value) => {
			if (scope === 'project') {
				if (recipe) value.visualRecipeDefaults = recipe;
				else delete value.visualRecipeDefaults;
			} else {
				const row = value.tracks.find((item) => item.id === target);
				if (row) {
					if (recipe) row.visualRecipeOverride = recipe;
					else delete row.visualRecipeOverride;
				}
			}
		});
	}
	function changeRecipe(field: keyof VisualRecipe, value: string): void {
		const recipe = cloneJson(editedRecipe ?? effective.recipe ?? emptyRecipe);
		if (field === 'seed') {
			if (value === '') delete recipe.seed;
			else recipe.seed = Number(value);
		} else if (
			field === 'prompt' ||
			field === 'negativePrompt' ||
			field === 'providerId' ||
			field === 'modelId' ||
			field === 'workflowId'
		)
			recipe[field] = value;
		setRecipe(recipe);
	}
	async function saveReusable(): Promise<void> {
		if (!linked || !editedRecipe) return;
		const target = linked;
		const recipe = cloneJson(editedRecipe);
		libraryBusy = true;
		error = '';
		notice = '';
		try {
			const data = await request('/api/local/library', 'PUT', {
				trackId: target.id,
				expectedRevision: target.revision,
				recipe
			});
			const updated = data.tracks.find((track: LibraryTrack) => track.id === target.id);
			if (linked?.id === target.id && updated) linked = updated;
			notice =
				'Reusable visual recipe saved to the library. Refresh the linked snapshot explicitly to use it in this saved mix; source music prompt and lyrics are unchanged.';
		} catch (cause) {
			error =
				cause instanceof Error
					? cause.message
					: 'Could not save the reusable recipe. Reload library metadata before retrying a revision conflict.';
		} finally {
			libraryBusy = false;
		}
	}
	let catalog = $state<ComfyWorkflowCatalog | null>(null);
	let workflowId = $state('');
	let workflowBusy = $state(false);
	let frames = $state(16);
	let fps = $state(8);
	let width = $state(256);
	let height = $state(256);
	let compiledPlan = $state<(CompiledComfyJob & { inputKey: string; operationId: string }) | null>(
		null
	);
	let endSeedAssetId = $state('');
	let storyOffsetSeconds = $state(0),
		offsetKey = '';
	$effect(() => {
		const key = storyBinding
			? `${storyBinding.storyBeatId}:${storyBinding.storyCompiledSha256}`
			: '';
		if (key !== offsetKey) {
			offsetKey = key;
			storyOffsetSeconds = storyBinding?.storyOffsetSeconds ?? 0;
		}
	});
	let job = $state<ComfyJob | null>(null);
	let recoveredJobs = $state<ComfyJob[]>([]);
	let costAcknowledged = $state(false);
	let pollTimer: ReturnType<typeof setTimeout> | undefined;
	const workflow = $derived(catalog?.workflows.find((item) => item.id === workflowId));
	function inputPlan(): Record<string, unknown> {
		return {
			projectId,
			expectedRevision: revision,
			trackId: selectedTrackId,
			seedAssetId,
			...(workflow?.endSeedRequired ? { endSeedAssetId } : {}),
			...(storyBinding ? { ...storyBinding, storyOffsetSeconds } : {}),
			workflowId,
			workflowVersion: workflow?.version,
			frames,
			fps,
			width,
			height
		};
	}
	function inputKey(): string {
		return JSON.stringify({
			plan: inputPlan(),
			recipe: effective.recipe,
			librarySnapshot: selectedTrack?.libraryTrackRef?.snapshotSha256,
			context: templateContext,
			workflowSha256: workflow?.workflowSha256
		});
	}
	const planCurrent = $derived(!!compiledPlan && compiledPlan.inputKey === inputKey());
	const workflowBound = $derived(
		!!workflow &&
			effective.recipe?.providerId === 'comfy' &&
			effective.recipe?.workflowId === workflow.id &&
			effective.recipe?.workflowSha256 === workflow.workflowSha256 &&
			effective.recipe?.modelId === workflow.modelId
	);
	const settingsValid = $derived(
		!!workflow &&
			Number.isInteger(frames) &&
			frames >= workflow.limits.minFrames &&
			frames <= workflow.limits.maxFrames &&
			Number.isInteger(fps) &&
			fps > 0 &&
			fps <= workflow.limits.fps &&
			Number.isInteger(width) &&
			width >= 64 &&
			width <= workflow.limits.width &&
			width % 8 === 0 &&
			Number.isInteger(height) &&
			height >= 64 &&
			height <= workflow.limits.height &&
			height % 8 === 0
	);
	const compileBlocker = $derived.by(() => {
		if (disabled) return 'Wait for the current project or media operation to finish.';
		if (workflowBusy) return 'Wait for the workflow request to finish.';
		if (storyBinding && (!storyBeat || storyBeat.trackId !== selectedTrackId))
			return 'Select the story beat’s mix track or clear its binding.';
		if (
			storyBinding &&
			(!Number.isFinite(storyOffsetSeconds) ||
				storyOffsetSeconds < 0 ||
				storyOffsetSeconds >= (storyBeat?.durationSeconds ?? 0))
		)
			return 'Segment offset must fall inside the story beat.';
		if (!storyBinding && !compiled?.ok)
			return compiled?.errors.join('; ') || 'Enter a valid visual prompt.';
		if (!storyBinding && journeyIssue) return journeyIssue;
		if (workflow?.endSeedRequired && !endSeedAssetId)
			return 'Select an admitted ending seed for this first/last-frame workflow.';
		if (!settingsValid)
			return 'Clip settings must be within the workflow limits; dimensions must be integers of at least 64 pixels and multiples of eight.';
		if (!seedAssetId) return 'Select a seed image in Media.';
		if (!workflowBound)
			return 'Use the selected workflow in this recipe to bind its current model and graph.';
		return '';
	});
	let workflowTrackKey = $state('');
	function chooseWorkflow(item: ComfyWorkflowView, recipe?: VisualRecipe): void {
		workflowId = item.id;
		const params = recipe?.workflowId === item.id ? recipe.parameters : undefined;
		frames = typeof params?.frames === 'number' ? params.frames : item.settings.frames;
		fps = typeof params?.fps === 'number' ? params.fps : item.settings.fps;
		width = typeof params?.width === 'number' ? params.width : item.settings.width;
		height = typeof params?.height === 'number' ? params.height : item.settings.height;
		compiledPlan = null;
		costAcknowledged = false;
	}
	function changeWorkflowSettings(field: 'frames' | 'fps', value: string): void {
		if (field === 'frames') frames = Number(value);
		else fps = Number(value);
		if (
			!workflow ||
			!editedRecipe ||
			editedRecipe.workflowId !== workflow.id ||
			!Number.isInteger(frames) ||
			!Number.isInteger(fps)
		)
			return;
		setRecipe({
			...cloneJson(editedRecipe),
			parameters: { ...editedRecipe.parameters, frames, fps, width, height }
		});
	}
	async function refreshWorkflows(): Promise<void> {
		workflowBusy = true;
		error = '';
		try {
			catalog = await request('/api/local/dj-mix/comfy');
			const next =
				catalog?.workflows.find((item) => item.id === workflowId) ?? catalog?.workflows[0];
			if (next && next.id !== workflowId) chooseWorkflow(next);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Workflow readiness could not be checked.';
		} finally {
			workflowBusy = false;
		}
	}
	function bindWorkflow(): void {
		if (!workflow || workflow.status !== 'ready' || !workflow.workflowSha256) return;
		setRecipe({
			...cloneJson(editedRecipe ?? effective.recipe ?? emptyRecipe),
			providerId: 'comfy',
			modelId: workflow.modelId,
			workflowId: workflow.id,
			workflowSha256: workflow.workflowSha256,
			parameters: { ...(editedRecipe ?? effective.recipe)?.parameters, frames, fps, width, height }
		});
	}
	async function compileWorkflow(): Promise<void> {
		if (
			!workflow ||
			workflow.status !== 'ready' ||
			(!storyBinding && !compiled?.ok) ||
			(!storyBinding && !!journeyIssue) ||
			(workflow.endSeedRequired && !endSeedAssetId) ||
			!seedAssetId ||
			!selectedTrack ||
			!settingsValid ||
			!workflowBound
		)
			return;
		workflowBusy = true;
		error = '';
		notice = '';
		compiledPlan = null;
		costAcknowledged = false;
		try {
			if (!storyBinding && !(await onSaveDraft()))
				throw new Error('Save the project successfully before compiling.');
			await tick();
			const key = inputKey();
			const data = await request('/api/local/dj-mix/comfy', 'POST', {
				action: 'compile',
				...inputPlan()
			});
			if (key !== inputKey())
				throw Error('Project or settings changed while compiling. Compile again.');
			compiledPlan = { ...data.compiled, inputKey: key, operationId: crypto.randomUUID() };
			notice =
				'Saved recipe and registered workflow compiled. Review the frozen prompt before creating animation.';
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Workflow compilation failed.';
		} finally {
			workflowBusy = false;
		}
	}
	async function createAnimation(): Promise<void> {
		if (!compiledPlan || !planCurrent || workflow?.status !== 'ready' || !costAcknowledged) return;
		workflowBusy = true;
		error = '';
		notice = '';
		try {
			const data = await request('/api/local/dj-mix/comfy', 'POST', {
				action: 'submit',
				...inputPlan(),
				compiledDigest: compiledPlan.digest,
				acceptUnquotedCost: true,
				operationId: compiledPlan.operationId
			});
			installJob(data.job);
			schedulePoll();
		} catch (cause) {
			error =
				(cause instanceof Error ? cause.message : 'Animation request failed.') +
				' Check this operation before compiling another submission.';
		} finally {
			workflowBusy = false;
		}
	}
	async function placeStoryJob() {
		if (!job || job.status !== 'ready_for_review' || !job.context?.storyBinding || !onPlaceStoryJob)
			return;
		workflowBusy = true;
		error = '';
		try {
			await onPlaceStoryJob(job.id);
			notice = 'Placed the story segment at its bound recording range.';
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			workflowBusy = false;
		}
	}

	function jobStatusMessage(status: ComfyJob['status']): string {
		const messages: Record<ComfyJob['status'], string> = {
			submitting: 'Submission is in progress; provider acceptance is not yet confirmed.',
			queued: 'The provider accepted this job; it is waiting to start.',
			running: 'Animation is rendering. No candidate is ready yet.',
			unknown:
				'Submission outcome is unconfirmed. Check this operation before starting another; it may already exist at the provider.',
			canceling: 'Cancellation was requested; provider confirmation is still pending.',
			canceled: 'The provider confirmed that this job was canceled.',
			failed:
				'The animation job failed. Review the recorded error before starting a new operation.',
			expired: 'The provider reports that this job expired.',
			ready_for_review:
				'The candidate is ready. Review it in Media before assigning it to the timeline.'
		};
		return messages[status];
	}
	function installJob(next: ComfyJob): void {
		job = next;
		recoveredJobs = [next, ...recoveredJobs.filter((item) => item.id !== next.id)];
	}
	async function recoverJobs(): Promise<void> {
		try {
			const data = await request(
				`/api/local/dj-mix/comfy/jobs?projectId=${encodeURIComponent(projectId)}`
			);
			recoveredJobs = data.jobs;
			const refreshed =
				recoveredJobs.find((item) => item.id === job?.id) ?? (!job ? recoveredJobs[0] : undefined);
			if (refreshed) {
				installJob(refreshed);
				schedulePoll();
			}
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Saved animation jobs could not be loaded.';
		}
	}
	function schedulePoll(): void {
		if (pollTimer) clearTimeout(pollTimer);
		if (job && !['ready_for_review', 'failed', 'canceled', 'expired'].includes(job.status))
			pollTimer = setTimeout(() => void pollJob(), 3000);
	}
	async function pollJob(): Promise<void> {
		if (!job) return;
		try {
			const data = await request(
				`/api/local/dj-mix/comfy/jobs?projectId=${encodeURIComponent(projectId)}&jobId=${encodeURIComponent(job.id)}`
			);
			installJob(data.job);
			schedulePoll();
		} catch (cause) {
			error =
				cause instanceof Error
					? cause.message
					: 'Job status could not be checked. Refresh its status before retrying generation.';
		}
	}
	async function cancelJob(): Promise<void> {
		if (!job) return;
		workflowBusy = true;
		error = '';
		try {
			const data = await request('/api/local/dj-mix/comfy/jobs', 'POST', {
				action: 'cancel',
				projectId,
				jobId: job.id
			});
			installJob(data.job);
			schedulePoll();
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Cancellation could not be confirmed.';
		} finally {
			workflowBusy = false;
		}
	}
	function reviewCandidate(): void {
		if (!job?.asset) return;
		const asset = job.asset as DjMixMediaAsset & { durationSeconds?: number };
		onCandidate({
			...asset,
			sourceDurationSeconds: asset.sourceDurationSeconds ?? asset.durationSeconds
		});
	}
	onMount(() => {
		void refreshWorkflows();
		void recoverJobs();
	});
	onDestroy(() => {
		if (pollTimer) clearTimeout(pollTimer);
		onBusyChange?.(false);
	});

	$effect(() => {
		const key = `${selectedTrackId}:${effective.recipe?.workflowId ?? ''}`;
		if (catalog && key !== workflowTrackKey) {
			workflowTrackKey = key;
			const target =
				catalog.workflows.find((item) => item.id === effective.recipe?.workflowId) ??
				catalog.workflows[0];
			if (target) chooseWorkflow(target, effective.recipe);
		}
	});
	$effect(() => {
		onBusyChange?.(workflowBusy || libraryBusy);
	});
	$effect(() => {
		if (!draft.tracks.some((track) => track.id === selectedTrackId))
			selectedTrackId =
				activeTrackId && draft.tracks.some((track) => track.id === activeTrackId)
					? activeTrackId
					: (draft.tracks[0]?.id ?? '');
	});
	$effect(() => {
		const ref = selectedTrack?.libraryTrackRef;
		const key = ref ? `${selectedTrack?.id}:${ref.trackId}:${ref.versionId}` : '';
		if (key !== loadedLinkKey) {
			loadedLinkKey = key;
			linked = null;
			if (ref) void loadLinked(ref.trackId, ref.versionId, key);
		}
	});
</script>

<section class="recipe-panel" aria-labelledby="track-recipe-title">
	<h3 id="track-recipe-title">Track visual direction</h3>
	{#if storyBinding && storyBeat}<section class="resolved" aria-label="Bound compiled story shot">
			<h4>Compiled story · {storyBeat.title}</h4>
			<p class="hint">
				Recording {storyBeat.startSeconds.toFixed(3)}–{storyBeat.endSeconds.toFixed(3)} s · target {storyBeat.durationSeconds.toFixed(
					3
				)} s. This generation covers a short segment within that range.
			</p>
			<pre>{storyBeat.prompt}</pre>
			<label
				>Segment offset within story beat (seconds)<input
					type="number"
					min="0"
					max={Math.max(0, storyBeat.durationSeconds - 1 / fps)}
					step="0.001"
					bind:value={storyOffsetSeconds}
					disabled={disabled || workflowBusy}
				/></label
			>
			<p class="hint">
				Later segments require a verified clean frame from their preceding generated segment. The
				compiler checks continuity and the exact recording range.
			</p>
			<code>{storyBinding.storyCompiledSha256}</code><Button
				size="sm"
				variant="ghost"
				onclick={() => onClearStoryBinding?.()}>Clear story binding</Button
			>
			<p class="hint">
				Configure the workflow before compiling Story. Editing the recipe or saving a new revision
				clears this binding. No recipe text is replaced.
			</p>
		</section>{/if}
	<label
		>Target mix track<select
			value={selectedTrackId}
			onchange={(event) => selectTrack(event.currentTarget.value)}
			{disabled}
			>{#each draft.tracks as track (track.id)}<option value={track.id}
					>{track.index}. {track.artist} — {track.title}</option
				>{/each}</select
		></label
	>
	{#if error}<p class="error" role="alert">{error}</p>{/if}{#if notice}<p
			class="notice"
			role="status"
		>
			{notice}
		</p>{/if}
	{#if job}<p class="notice" role="status">{jobStatusMessage(job.status)}</p>{/if}
	{#if selectedTrack}
		<details>
			<summary>Link a library track{selectedTrack.libraryTrackRef ? ' · linked' : ''}</summary>
			{#if selectedTrack.libraryTrackRef}<p class="hint">
					{selectedTrack.libraryTrackRef.snapshot.title} · version {selectedTrack.libraryTrackRef
						.versionId} · source revision {selectedTrack.libraryTrackRef.sourceRevision}
				</p>
				{#if linked && linked.reference?.snapshotSha256 !== selectedTrack.libraryTrackRef.snapshotSha256}<p
						class="hint"
					>
						The library has changed since this link was saved. Review current metadata before
						refreshing its snapshot.
					</p>
					<Button
						size="sm"
						variant="ghost"
						onclick={() => linkTrack(linked!)}
						disabled={disabled || libraryBusy || !linked.reference}>Refresh linked snapshot</Button
					>{/if}<Button
					size="sm"
					variant="ghost"
					onclick={unlinkTrack}
					disabled={disabled || libraryBusy}>Unlink from this mix</Button
				>{/if}
			<form
				onsubmit={(event) => {
					event.preventDefault();
					void searchLibrary();
				}}
			>
				<label
					>Find a library track<input
						bind:value={query}
						placeholder="Title, artist or track ID"
						disabled={disabled || libraryBusy}
					/></label
				><Button size="sm" type="submit" variant="ghost" disabled={disabled || libraryBusy}
					>{libraryBusy ? 'Loading library…' : 'Search library'}</Button
				>
			</form>
			{#if results.length}<ul>
					{#each results as track (track.id)}<li>
							<span
								>{track.artist} — {track.title}<small
									>Version {track.selectedVersionId} · revision {track.revision}</small
								></span
							><Button
								size="sm"
								variant="ghost"
								onclick={() => linkTrack(track)}
								disabled={disabled || libraryBusy || !track.reference}>Link</Button
							>{#if !track.reference}<small
									>{track.linkMessage ??
										'A verified audio hash is required to link this track.'}</small
								>{/if}
						</li>{/each}
				</ul>{/if}
			{#if linkedSnapshot}<details>
					<summary>Linked source snapshot · read only</summary>
					<p class="hint">
						{linkedSnapshot.genre || 'Genre not recorded'} · {linkedSnapshot.bpm ??
							'BPM not recorded'} · {linkedSnapshot.key || 'Key not recorded'}
					</p>
					{#if linkedSnapshot.redactedMetadataPaths.length}<p class="hint">
							Sensitive metadata fields were redacted before linking.
						</p>{/if}
					<p class="hint">Music-generation prompt</p>
					<pre>{linkedSnapshot?.prompt || 'No music prompt recorded.'}</pre>
					<p class="hint">Lyrics</p>
					<pre>{linkedSnapshot?.lyrics || 'No lyrics recorded.'}</pre>
					<details>
						<summary>Metadata sources &amp; generation provenance</summary>
						<pre>{JSON.stringify(
								{
									metadataSources: linkedSnapshot.metadataSources,
									generationProvenance: linkedSnapshot.generationProvenance
								},
								null,
								2
							)}</pre>
					</details>
				</details>{/if}
		</details>
		<label
			>Edit visual recipe<select bind:value={scope} {disabled}
				><option value="track">Override for this mix track</option><option value="project"
					>Project fallback for tracks without a recipe</option
				></select
			></label
		>
		<p class="hint">
			Whole recipes resolve in this order: mix-track override → linked library recipe → project
			fallback. Source music prompts are separate.
		</p>
		{#if !editedRecipe}<Button
				size="sm"
				variant="ghost"
				onclick={() => setRecipe(cloneJson(effective.recipe ?? emptyRecipe))}
				{disabled}
				>Create {scope === 'track' ? 'track override' : 'project fallback'}{effective.recipe
					? ' from effective recipe'
					: ''}</Button
			>
		{:else}
			<p class="hint">
				Templates may use {'{{track.title}}'}, {'{{track.artist}}'}, {'{{track.genre}}'}, {'{{track.bpm}}'},
				{'{{track.key}}'}, {'{{track.musicPrompt}}'}, {'{{track.lyrics}}'} and {'{{project.title}}'}.
				Missing metadata blocks generation.
			</p>
			<label
				>Visual prompt<textarea
					rows="4"
					value={editedRecipe.prompt}
					onchange={(event) => changeRecipe('prompt', event.currentTarget.value)}
					{disabled}></textarea></label
			>
			<label
				>Negative prompt<textarea
					rows="2"
					value={editedRecipe.negativePrompt}
					onchange={(event) => changeRecipe('negativePrompt', event.currentTarget.value)}
					{disabled}></textarea></label
			>
			<div class="fields">
				<label
					>Provider<input
						value={editedRecipe.providerId}
						onchange={(event) => changeRecipe('providerId', event.currentTarget.value)}
						{disabled}
					/></label
				><label
					>Model<input
						value={editedRecipe.modelId}
						onchange={(event) => changeRecipe('modelId', event.currentTarget.value)}
						{disabled}
					/></label
				>
			</div>
			<label
				>Deterministic seed (optional)<input
					type="number"
					min="0"
					step="1"
					value={editedRecipe.seed ?? ''}
					onchange={(event) => changeRecipe('seed', event.currentTarget.value)}
					{disabled}
				/></label
			>
			<details>
				<summary>Prompt journey · evolve within the clip</summary>
				<p class="hint">
					Times are seconds from the start of this generated clip, separate from the mix timeline.
					The base visual prompt supplies frame zero unless a point starts there. Each point
					supports the same track metadata tokens.
				</p>
				{#if editedJourney === null}<p class="error" role="alert">
						This recipe contains an unsupported prompt journey. Replacing it preserves all other
						recipe parameters.
					</p>
					<Button size="sm" variant="ghost" onclick={() => setJourney([])} {disabled}
						>Replace unsupported journey</Button
					>
				{:else}{#each editedJourney as point, index (index)}<div class="journey-point">
							<label
								>Clip time (seconds)<input
									type="number"
									min="0"
									max={(frames - 1) / fps}
									step={1 / fps}
									value={point.seconds}
									onchange={(event) =>
										changePromptPoint(index, 'seconds', event.currentTarget.value)}
									{disabled}
								/></label
							><label
								>Visual state at this point<textarea
									rows="3"
									value={point.prompt}
									onchange={(event) =>
										changePromptPoint(index, 'prompt', event.currentTarget.value)}
									{disabled}></textarea></label
							><Button size="sm" variant="ghost" onclick={() => removePromptPoint(index)} {disabled}
								>Remove point</Button
							>
						</div>{/each}<Button
						size="sm"
						variant="ghost"
						onclick={addPromptPoint}
						disabled={disabled || editedJourney.length >= 64}>Add prompt point</Button
					>{/if}
			</details>

			<div class="actions">
				<Button size="sm" variant="ghost" onclick={() => setRecipe(undefined)} {disabled}
					>Remove {scope === 'track' ? 'override' : 'project fallback'}</Button
				><Button
					size="sm"
					variant="ghost"
					onclick={() => void saveReusable()}
					disabled={disabled || libraryBusy || !linked || !editedRecipe.prompt.trim()}
					>Save reusable recipe to library</Button
				>
			</div>
		{/if}
		<div class="resolved">
			<h4>Effective visual recipe</h4>
			{#if journeyIssue}<p class="error" role="alert">{journeyIssue}</p>{/if}
			{#if effectiveJourney?.length}<details>
					<summary>Resolved prompt journey ({effectiveJourney.length} points)</summary
					>{#each effectiveJourney as point, index (index)}<p class="hint">{point.seconds}s</p>
						<pre>{compilePoint(point)?.prompt ?? point.prompt}</pre>{/each}
				</details>{/if}
			<p class="hint">
				Source: {effective.source === 'track-override'
					? 'This mix track override'
					: effective.source === 'library-track'
						? 'Linked library track'
						: effective.source === 'project-default'
							? 'Project fallback'
							: 'No recipe configured'}
			</p>
			{#if effective.recipe}<pre>{compiled?.ok ? compiled.prompt : effective.recipe.prompt}</pre>
				{#if compiled && !compiled.ok}<p class="error" role="alert">
						{compiled.errors.join('; ')}
					</p>{/if}{#if compiled?.ok && Object.keys(compiled.bindings).length}<details>
						<summary>Resolved metadata bindings</summary
						>{#each Object.entries(compiled.bindings) as [key, value] (key)}<p class="hint">
								{key}: {value}
							</p>{/each}
					</details>{/if}
				<p class="hint">
					{effective.recipe.providerId} · {effective.recipe.modelId ||
						'Model not selected'}{effective.recipe.workflowId
						? ` · workflow ${effective.recipe.workflowId}`
						: ''}
				</p>{/if}
		</div>
		<div class="workflow">
			<h4>Creative diffusion workflow</h4>
			<Button
				size="sm"
				variant="ghost"
				onclick={() => void refreshWorkflows()}
				disabled={disabled || workflowBusy}>Check workflow readiness</Button
			>
			{#if catalog}<p class="hint">
					Runtime: {catalog.runtime.kind ?? 'Not selected'} · {catalog.runtime.reachable
						? 'Reachable'
						: 'Not reachable'}. {catalog.runtime.reason}
				</p>
				<label
					>Registered workflow<select
						value={workflowId}
						onchange={(event) => {
							const next = catalog?.workflows.find((item) => item.id === event.currentTarget.value);
							if (next && next.id !== workflowId) chooseWorkflow(next);
						}}
						disabled={disabled || workflowBusy}
						>{#each catalog.workflows as item (item.id)}<option value={item.id}
								>{item.label} · {item.status === 'ready'
									? 'Ready'
									: item.status === 'unverified'
										? 'Not verified'
										: 'Requirements missing'}</option
							>{/each}</select
					></label
				>
				{#if workflow}<p class="hint">{workflow.reason}</p>
					{#if workflow.endSeedRequired}<label
							>Ending seed image<select
								bind:value={endSeedAssetId}
								disabled={disabled || workflowBusy}
								><option value="">Choose an admitted ending image</option
								>{#each imageAssets as asset (asset.id)}<option value={asset.id}
										>{asset.label}</option
									>{/each}</select
							></label
						>{/if}
					<p class="hint">
						Version {workflow.version} · maximum {workflow.limits.width}×{workflow.limits.height} · up
						to {workflow.limits.maxFrames} frames at {workflow.limits.fps} fps.
					</p>
					{#if workflow.requirements.nodeClasses.length || workflow.requirements.models.length}<details
						>
							<summary>Workflow requirements</summary>
							<p class="hint">
								Nodes: {workflow.requirements.nodeClasses.join(', ') || 'None listed'}
							</p>
							<p class="hint">Models: {workflow.requirements.models.join(', ') || 'None listed'}</p>
						</details>{/if}
					{#if workflow.status === 'ready'}<Button
							size="sm"
							variant="ghost"
							onclick={bindWorkflow}
							disabled={disabled || workflowBusy}
							>Use workflow in {scope === 'track'
								? 'this track override'
								: 'project fallback'}</Button
						>
						<div class="fields">
							<label
								>Frames<input
									type="number"
									min={workflow.limits.minFrames}
									max={workflow.limits.maxFrames}
									step="1"
									value={frames}
									onchange={(event) => changeWorkflowSettings('frames', event.currentTarget.value)}
									disabled={disabled || workflowBusy}
								/></label
							><label
								>Playback fps<input
									type="number"
									min="1"
									max={workflow.limits.fps}
									step="1"
									value={fps}
									onchange={(event) => changeWorkflowSettings('fps', event.currentTarget.value)}
									disabled={disabled || workflowBusy}
								/></label
							>
						</div>
						<p class="hint">
							Output {width}×{height}. This is a short source animation; it does not fill the full
							track or mix. {seedAssetId
								? 'Seed image selected in Media.'
								: 'Select a seed image in Media.'}
						</p>
						<p class="hint">
							Compute cost is unquoted. Local rendering uses this Mac; cloud or deployment runtimes
							may charge for compute.
						</p>
						{#if compileBlocker}<p class="hint" role="status">{compileBlocker}</p>{/if}
						<Button size="sm" onclick={() => void compileWorkflow()} disabled={!!compileBlocker}
							>{storyBinding ? 'Compile story shot' : 'Save & compile workflow'}</Button
						>
						{#if compiledPlan}<div class="resolved">
								{#if compiledPlan.context}<details>
										<summary>Frozen story / source context</summary>
										<pre>{JSON.stringify(compiledPlan.context, null, 2)}</pre>
									</details>{/if}
								<h4>Compiled prompt · saved revision {revision}</h4>
								<pre>{compiledPlan.prompt}</pre>
								<details>
									<summary>Frozen prompt journey · frame bindings</summary>
									<pre>{compiledPlan.promptSchedule}</pre>
								</details>
								{#if compiledPlan.negativePrompt}<p class="hint">Negative prompt</p>
									<pre>{compiledPlan.negativePrompt}</pre>{/if}<code>{compiledPlan.digest}</code
								>{#if !planCurrent}<p class="hint">
										Settings changed. Compile again before creating animation.
									</p>{/if}
							</div>{/if}
						{#if planCurrent}<label class="acknowledgment"
								><input
									type="checkbox"
									bind:checked={costAcknowledged}
									disabled={workflowBusy || disabled}
								/>I understand that no compute price is quoted; local execution uses this Mac and
								remote runtimes may incur charges.</label
							><Button
								size="sm"
								onclick={() => void createAnimation()}
								disabled={disabled ||
									workflowBusy ||
									!catalog.runtime.reachable ||
									!costAcknowledged ||
									(!!job &&
										!['ready_for_review', 'failed', 'canceled', 'expired'].includes(job.status))}
								>Start animation workflow</Button
							>{/if}
					{:else}<p class="hint">
							Register the exported workflow graph and install its required nodes and models before
							creating animation.
						</p>{/if}{/if}
			{:else}<p class="hint">
					Workflow readiness has not loaded. Check the local runtime configuration.
				</p>{/if}
			{#if workflowBusy}<p class="hint" role="status">Working…</p>{/if}
			<Button size="sm" variant="ghost" onclick={() => void recoverJobs()} disabled={workflowBusy}
				>Reload saved animation jobs</Button
			>
			{#if recoveredJobs.length}<label
					>Saved animation job<select
						value={job?.id ?? ''}
						onchange={(event) => {
							job = recoveredJobs.find((item) => item.id === event.currentTarget.value) ?? null;
							schedulePoll();
						}}
						>{#each recoveredJobs as item (item.id)}<option value={item.id}
								>{item.id} · {item.status}</option
							>{/each}</select
					></label
				>{/if}
			{#if job}<div class="resolved">
					<h4>Animation job · {job.status}</h4>
					<code>{job.id}</code>{#if job.error}<p class="error" role="alert">
							{job.error}
						</p>{/if}
					<div class="actions">
						<Button size="sm" variant="ghost" onclick={() => void pollJob()} disabled={workflowBusy}
							>Refresh job status</Button
						>{#if !['ready_for_review', 'failed', 'canceled', 'expired'].includes(job.status)}<Button
								size="sm"
								variant="ghost"
								onclick={() => void cancelJob()}
								disabled={workflowBusy}>Request cancellation</Button
							>{/if}{#if job.context?.storyBinding && job.status === 'ready_for_review'}<Button
								size="sm"
								onclick={() => void placeStoryJob()}
								disabled={disabled || workflowBusy || !onPlaceStoryJob}>Place at audio range</Button
							>
							<p class="hint">
								Recording {job.context.storyBinding.audioStartSeconds.toFixed(
									3
								)}–{job.context.storyBinding.audioEndSeconds.toFixed(3)} s; trimmed once, no looping or
								stretching.
							</p>{:else if job.asset}<Button size="sm" onclick={reviewCandidate}
								>Review candidate in Media</Button
							>{/if}
					</div>
				</div>{/if}
		</div>
	{/if}
</section>

<style>
	.acknowledgment {
		display: flex;
		align-items: flex-start;
		gap: 8px;
	}
	.acknowledgment input {
		width: auto;
		margin-top: 2px;
	}
	.workflow {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding-top: 12px;
		border-top: 1px solid var(--color-border-subtle);
	}
	code {
		overflow-wrap: anywhere;
		font-size: var(--text-xs);
	}
	.journey-point {
		display: grid;
		gap: 8px;
		padding: 10px 0;
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.recipe-panel {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	h3,
	h4,
	p {
		margin: 0;
	}
	h3 {
		font-size: var(--text-sm);
	}
	h4 {
		font-size: var(--text-xs);
	}
	label {
		display: grid;
		gap: 6px;
		font-size: var(--text-xs);
	}
	input,
	select,
	textarea {
		width: 100%;
		padding: 8px;
		background: var(--color-surface-overlay);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		color: var(--color-text-primary);
		font: inherit;
	}
	textarea {
		resize: vertical;
	}
	.fields {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 8px;
	}
	.actions {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
	}
	.hint,
	small {
		font-size: var(--text-xs);
		color: var(--color-text-muted);
		line-height: 1.5;
	}
	details {
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		padding: 10px;
	}
	summary {
		cursor: pointer;
		font-size: var(--text-xs);
	}
	details > p,
	details > form,
	details > details {
		margin-top: 10px;
	}
	form {
		display: grid;
		gap: 8px;
	}
	ul {
		list-style: none;
		padding: 0;
		margin: 8px 0;
	}
	li {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 8px 0;
		border-bottom: 1px solid var(--color-border-subtle);
	}
	small {
		display: block;
	}
	.error,
	.notice,
	.resolved {
		padding: 10px;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
	}
	.error {
		color: var(--color-status-danger);
	}
	pre {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		font: inherit;
		font-size: var(--text-xs);
		max-height: 180px;
		overflow: auto;
	}
	input:focus-visible,
	select:focus-visible,
	textarea:focus-visible,
	summary:focus-visible {
		outline: 2px solid var(--color-accent-interactive);
		outline-offset: 3px;
	}
</style>
