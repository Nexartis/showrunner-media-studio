<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import { resolve } from '$app/paths';
	import { Button } from '$lib/components/ui';
	import {
		djMixDraftSchema,
		DJ_MIX_VISUAL_TRANSITIONS,
		type DjMixDraft,
		type DjMixVisualRegion
	} from '$lib/dj-mix/contracts';
	import { brandingLinesForTrack } from '$lib/dj-mix/branding';
	import {
		reactiveOpacityAt,
		REACTIVE_OVERLAY_COLOR,
		type AudioFeatureArtifact
	} from '$lib/dj-mix/audio-features';
	import {
		assignMedia,
		defaultRegions,
		mediaOffsetAt,
		mediaStreamUrl,
		moveCut,
		moveVisual,
		normalizeCuts,
		removeVisual,
		splitVisual,
		visualCoverage,
		previewVisualLayers,
		type PreviewVisualLayer,
		type DjMixMediaAsset
	} from './dj-mix-editor';
	import PreviewMonitor from './PreviewMonitor.svelte';
	import TrackVisualRecipePanel from './TrackVisualRecipePanel.svelte';
	import DjMixStoryPanel from './DjMixStoryPanel.svelte';
	import type { SavedDjMixStoryCompilation } from '$lib/server/dj-mix-story';
	import TimelineRuler from './TimelineRuler.svelte';
	import DjMixAudioDetail from './DjMixAudioDetail.svelte';
	import {
		musicalTimingSchema,
		musicalGridPoints,
		snapMusicalTime,
		type MusicalTimingMap,
		type MusicalTimingMarker
	} from '$lib/dj-mix/musical-timing';
	import { transitionTiming } from '$lib/dj-mix/transition-timing';

	interface Props {
		onNavigateStation?: (station: string) => void;
		onDraftStateChange?: (state: { dirty: boolean; busy: boolean }) => void;
		embedded?: boolean;
	}
	let { onNavigateStation, onDraftStateChange, embedded = false }: Props = $props();
	interface DraftRecord {
		projectId: string;
		revision: number;
		sha256: string;
	}
	interface DraftSummary extends DraftRecord {
		title: string;
		artist: string;
		trackCount: number;
		durationSeconds: number;
	}
	interface RenderResult {
		artifact: {
			outputPath: string;
			artifactUri: string;
			sha256: string;
			byteLength: number;
			durationSeconds: number;
		};
		sidecars?: Record<string, string>;
		qc?: unknown;
	}
	interface GenerationModel {
		id: string;
		label: string;
		durations: number[];
		resolutions: string[];
		price?: string;
	}
	interface GenerationCapabilities {
		available: boolean;
		reason?: string;
		models: GenerationModel[];
	}
	interface GenerationJob {
		id: string;
		status: string;
		asset?: DjMixMediaAsset;
		error?: string | { code: string; message: string };
	}
	interface Recovery {
		baseRevision: number;
		draft: DjMixDraft;
		savedAt: string;
	}

	let draftList = $state<DraftSummary[]>([]);
	let draft = $state<DjMixDraft | null>(null);
	let record = $state<DraftRecord | null>(null);
	let selectedProjectId = $state('');
	let savedSnapshot = $state('');
	let busy = $state(false);
	let importBusy = $state(false);
	let renderBusy = $state(false);
	let analysisBusy = $state(false);
	let statusMessage = $state('');
	let statusError = $state(false);
	let listError = $state('');
	let assets = $state<DjMixMediaAsset[]>([]);
	let assetError = $state('');
	let selectedAssetId = $state('');
	let selectedRegionId = $state('');
	let inspectorTab = $state<'region' | 'project' | 'story' | 'motion' | 'export'>('region');
	let storyMotionTrackId = $state('');
	let storyHandoff = $state<{
		compiled: SavedDjMixStoryCompilation;
		beatId: string;
		inputKey: string;
	} | null>(null);
	const storyHandoffCurrent = $derived(
		storyHandoff?.inputKey ===
			JSON.stringify({ projectId: record?.projectId, revision: record?.revision, draft })
			? storyHandoff
			: null
	);
	$effect(() => {
		if (
			storyHandoff &&
			storyHandoff.inputKey !==
				JSON.stringify({ projectId: record?.projectId, revision: record?.revision, draft })
		)
			storyHandoff = null;
	});
	const boundStoryBeat = $derived(
		storyHandoffCurrent?.compiled.plan.beats.find((beat) => beat.id === storyHandoffCurrent?.beatId)
	);
	let continuityBusy = $state(false);
	let snapMode = $state<'beat' | 'bar' | 'phrase' | 'cue'>('beat');
	let snapEdge = $state<'start' | 'end'>('end');
	let undoStack = $state<string[]>([]);
	let redoStack = $state<string[]>([]);
	let recovery = $state<Recovery | null>(null);
	let mounted = $state(false);
	let loadSequence = 0;
	let newTitle = $state('DJ Mix');
	let newArtist = $state('');
	let masterPath = $state('');
	let assetPath = $state('');
	let masterFileInput: HTMLInputElement;
	let assetFileInput: HTMLInputElement;
	let previewTime = $state(0);
	let previewPlaying = $state(false);
	let previewError = $state<string | null>(null);
	let previewAudioEl = $state<HTMLAudioElement | null>(null);
	const previewVideos = new SvelteMap<HTMLVideoElement, PreviewVisualLayer>();
	let clockFrame: number | null = null;
	let playGeneration = 0;
	const pendingVideoPlays = new WeakMap<HTMLVideoElement, Promise<void>>();
	let timelineZoom = $state(1);
	let analysis = $state<AudioFeatureArtifact | null>(null);
	let analysisError = $state('');
	let generationCapabilities = $state<GenerationCapabilities | null>(null);
	let generationError = $state('');
	let generationBusy = $state(false);
	let recipeBusy = $state(false);
	let generationJobs = $state<GenerationJob[]>([]);
	let generationQuote = $state<{
		id: string;
		amountUsd: number;
		currency: string;
		expiresAt: string;
		operationId: string;
		inputKey: string;
	} | null>(null);
	let generationModel = $state('');
	let generationPrompt = $state(
		'Slow, steady camera drift. Preserve the scene, architecture and composition. Gentle water and fabric movement.'
	);
	let generationDuration = $state(8);
	let generationResolution = $state('720p');
	let renderResult = $state<RenderResult | null>(null);
	let renderedRevision = $state<number | null>(null);
	let renderedProof = $state(false);
	let renderError = $state('');
	let showOutput = $state(false);
	let pollTimer: ReturnType<typeof setTimeout> | null = null;

	const draftDuration = $derived.by(() => {
		const last = draft?.audio.sources.at(-1);
		return last ? last.startOffsetSeconds + last.durationSeconds : 0;
	});
	const regions = $derived(draft?.visual?.regions ?? []);
	const selectedRegion = $derived(regions.find((region) => region.id === selectedRegionId) ?? null);
	const selectedAsset = $derived(assets.find((asset) => asset.id === selectedAssetId) ?? null);
	const activeRegion = $derived(
		regions.find(
			(region) => previewTime >= region.startSeconds && previewTime < region.endSeconds
		) ?? (previewTime === draftDuration ? regions.at(-1) : null)
	);
	const previewLayers = $derived(
		previewVisualLayers(regions, previewTime, draft?.output.fps ?? 30)
	);
	const timingRows = $derived(
		draft?.musicalTiming
			? [
					...draft.musicalTiming.segments.map((seg) => ({
						id: seg.id,
						timeSeconds: seg.anchors[0].timeSeconds,
						label: `${seg.review} timing: ${seg.anchors[0].timeSeconds.toFixed(3)}–${seg.anchors.at(-1)!.timeSeconds.toFixed(3)} s · ${seg.beatsPerBar} beats/bar · ${seg.phraseBars} bars/phrase`
					})),
					...draft.musicalTiming.markers.map((marker) => ({
						id: marker.id,
						timeSeconds: marker.timeSeconds,
						label: `${marker.review} ${marker.kind}: ${marker.label} · ${marker.timeSeconds.toFixed(3)} s`
					}))
				]
			: []
	);
	const timingPoints = $derived(
		draft?.musicalTiming
			? musicalGridPoints(draft.musicalTiming, {
					fromSeconds: 0,
					toSeconds: draftDuration,
					mode: 'beat',
					limit: 5000
				})
			: []
	);
	const selectedSnap = $derived(
		draft?.musicalTiming && selectedRegion
			? snapMusicalTime(
					draft.musicalTiming,
					snapEdge === 'start' ? selectedRegion.startSeconds : selectedRegion.endSeconds,
					snapMode,
					draft.output.fps
				)
			: null
	);
	const selectedTransitionTiming = $derived(
		selectedRegion?.transitionToNext
			? transitionTiming(
					selectedRegion.endSeconds,
					selectedRegion.transitionToNext.durationSeconds,
					selectedRegion.transitionToNext.align ?? 'start',
					draft?.output.fps ?? 30
				)
			: null
	);
	const activeTrack = $derived(
		draft?.tracks.find(
			(track) => previewTime >= track.startSeconds && previewTime < track.endSeconds
		) ?? null
	);
	const singleAudioSource = $derived(
		draft?.audio.sources.length === 1 ? draft.audio.sources[0] : null
	);
	const draftDirty = $derived(Boolean(draft && record && JSON.stringify(draft) !== savedSnapshot));
	const coverage = $derived(visualCoverage(regions, draftDuration));
	const mediaCoverage = $derived(
		visualCoverage(
			regions.filter((region) => region.kind !== 'color' && !!region.filePath && !!region.sha256),
			draftDuration
		)
	);
	const placeholderCoverage = $derived(
		visualCoverage(
			regions.filter((region) => region.kind === 'color'),
			draftDuration
		)
	);
	const previewAspect = $derived(
		draft?.output.preset === 'vertical'
			? ('9/16' as const)
			: draft?.output.preset === 'square'
				? ('1/1' as const)
				: ('16/9' as const)
	);
	const availableModel = $derived(
		generationCapabilities?.models.find((model) => model.id === generationModel)
	);
	const reactiveOpacity = $derived(
		analysis && draft?.visual?.reactivity
			? reactiveOpacityAt(
					analysis,
					previewTime,
					draft.visual.reactivity.preset,
					draft.visual.reactivity.intensity
				)
			: 0
	);
	const validationIssue = $derived.by(() => {
		if (!draft) return '';
		const result = djMixDraftSchema.safeParse(draft);
		return result.success ? '' : (result.error.issues[0]?.message ?? 'Draft is invalid');
	});
	const waveformPoints = $derived.by(() => {
		if (!analysis?.waveform.length) return '';
		const values = analysis.waveform;
		const stride = Math.max(1, Math.ceil(values.length / 900));
		return values
			.filter((_, index) => index % stride === 0)
			.map(
				([min, max], index, all) =>
					`${(index / Math.max(1, all.length - 1)) * 1000},${22 - max * 20} ${(index / Math.max(1, all.length - 1)) * 1000},${22 - min * 20}`
			)
			.join(' ');
	});

	function say(message: string, error = false): void {
		statusMessage = message;
		statusError = error;
	}
	function formatTime(seconds: number): string {
		const value = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
		const h = Math.floor(value / 3600);
		const m = Math.floor((value % 3600) / 60);
		const s = (value % 60).toFixed(1).padStart(4, '0');
		return `${h ? `${h}:` : ''}${String(m).padStart(2, '0')}:${s}`;
	}
	function formatBytes(bytes: number): string {
		return bytes >= 1024 ** 3
			? `${(bytes / 1024 ** 3).toFixed(2)} GB`
			: `${(bytes / 1024 ** 2).toFixed(1)} MB`;
	}
	function fileLabel(path?: string): string {
		return path?.split(/[\\/]/).at(-1) ?? 'Color background';
	}
	function regionLabel(region: DjMixVisualRegion): string {
		return (
			assets.find((asset) => asset.filePath === region.filePath)?.label ??
			(region.filePath ? fileLabel(region.filePath) : 'Color background')
		);
	}
	async function request(url: string, init?: Parameters<typeof fetch>[1]): Promise<any> {
		const response = await fetch(url, init);
		const data = await response.json().catch(() => null);
		if (!response.ok || !data?.ok)
			throw new Error(
				data?.message ?? `Request failed (${response.status}). Check the local runtime.`
			);
		return data;
	}
	function edit(change: (value: DjMixDraft) => void): void {
		if (!draft || busy || importBusy) return;
		const before = JSON.stringify(draft);
		const next = JSON.parse(before) as DjMixDraft;
		try {
			change(next);
		} catch (error) {
			say(error instanceof Error ? error.message : String(error), true);
			return;
		}
		if (JSON.stringify(next) === before) return;
		storyHandoff = null;
		undoStack = [...undoStack.slice(-49), before];
		redoStack = [];
		draft = next;
		say('Unsaved edits. Save before proof or export.');
	}
	function updateRegions(change: (value: DjMixVisualRegion[]) => DjMixVisualRegion[]): void {
		edit((value) => {
			value.visual ??= {};
			value.visual.regions = change(defaultRegions(value));
		});
	}
	function patchRegion(patch: Partial<DjMixVisualRegion>): void {
		if (selectedRegion)
			updateRegions((value) =>
				normalizeCuts(
					value.map((region) => (region.id === selectedRegionId ? { ...region, ...patch } : region))
				)
			);
	}
	function undo(): void {
		if (!draft || !undoStack.length || busy) return;
		redoStack = [...redoStack, JSON.stringify(draft)];
		draft = JSON.parse(undoStack.at(-1)!);
		undoStack = undoStack.slice(0, -1);
	}
	function redo(): void {
		if (!draft || !redoStack.length || busy) return;
		undoStack = [...undoStack, JSON.stringify(draft)];
		draft = JSON.parse(redoStack.at(-1)!);
		redoStack = redoStack.slice(0, -1);
	}
	function selectRegion(region: DjMixVisualRegion): void {
		selectedRegionId = region.id;
		inspectorTab = 'region';
		seekPreview(region.startSeconds);
	}
	function splitSelected(): void {
		if (!selectedRegion) return;
		updateRegions((value) =>
			splitVisual(
				value,
				selectedRegionId,
				previewTime,
				`visual-${crypto.randomUUID()}`,
				draft?.output.fps ?? 30
			)
		);
	}
	function duplicateSelected(): void {
		if (!selectedRegion) return;
		updateRegions((value) =>
			splitVisual(
				value,
				selectedRegionId,
				(selectedRegion!.startSeconds + selectedRegion!.endSeconds) / 2,
				`visual-${crypto.randomUUID()}`,
				draft?.output.fps ?? 30
			)
		);
	}
	function assignSelected(asset = selectedAsset): void {
		if (!asset || !selectedRegion) return;
		updateRegions((value) =>
			value.map((region) => (region.id === selectedRegionId ? assignMedia(region, asset) : region))
		);
	}
	async function placeStoryJob(jobId: string) {
		if (!draft || !record) throw Error('Open a saved project first.');
		if (JSON.stringify(draft) !== savedSnapshot && !(await saveDraft()))
			throw Error('Save your current edits before placing the story segment.');
		const data = await request('/api/local/dj-mix/story/place', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				projectId: record.projectId,
				expectedRevision: record.revision,
				jobId,
				operationId: crypto.randomUUID()
			})
		});
		installDraft(data, false);
		storyHandoff = null;
		await refreshAssets();
		say(
			'Story segment placed at its bound audio range; saved revision ' + data.record.revision + '.'
		);
	}

	async function extractLastFrame() {
		if (!selectedAsset || selectedAsset.kind !== 'video' || continuityBusy) return;
		continuityBusy = true;
		try {
			const data = await request('/api/local/dj-mix/continuity', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					assetId: selectedAsset.id,
					frame: 'last',
					operationId: crypto.randomUUID()
				})
			});
			await refreshAssets();
			if (data.asset) {
				assets = [...assets.filter((asset) => asset.id !== data.asset.id), data.asset];
				selectedAssetId = data.asset.id;
			}
			say('Clean final frame admitted as a seed. Choose it explicitly for the next segment.');
		} catch (error) {
			say(error instanceof Error ? error.message : String(error), true);
		} finally {
			continuityBusy = false;
		}
	}

	function setBoundary(edge: 'start' | 'end', value: number): void {
		updateRegions((regions) =>
			moveCut(regions, selectedRegionId, edge, value, draft?.output.fps ?? 30)
		);
	}
	function changeTransition(type: string): void {
		patchRegion({
			transitionToNext:
				type === 'none'
					? undefined
					: {
							type: type as (typeof DJ_MIX_VISUAL_TRANSITIONS)[number],
							durationSeconds: Math.min(
								0.5,
								(selectedRegion?.endSeconds ?? 0) - (selectedRegion?.startSeconds ?? 0)
							)
						}
		});
	}
	function timingMap(value: DjMixDraft): MusicalTimingMap {
		const source = value.audio.sources[0];
		if (value.audio.sources.length !== 1)
			throw Error('Musical timing requires one continuous recording.');
		return (
			value.musicalTiming ?? {
				sourceSha256: source.sha256,
				segments: [],
				markers: []
			}
		);
	}
	function addTimingSegment(input: {
		firstTime: number;
		lastTime: number;
		firstBeat: number;
		lastBeat: number;
		beatsPerBar: number;
		phraseBars: number;
	}): void {
		if (!draft) throw Error('Open a saved recording first.');
		if (input.firstTime < 0 || input.lastTime > draftDuration)
			throw Error('Timing anchors must be within the recording.');
		const map = timingMap(draft);
		const parsed = musicalTimingSchema.parse({
			...map,
			segments: [
				...map.segments,
				{
					id: `timing-${crypto.randomUUID()}`,
					beatsPerBar: input.beatsPerBar,
					phraseBars: input.phraseBars,
					anchors: [
						{ timeSeconds: input.firstTime, beatPosition: input.firstBeat },
						{ timeSeconds: input.lastTime, beatPosition: input.lastBeat }
					],
					review: 'confirmed'
				}
			].sort((a, b) => a.anchors[0].timeSeconds - b.anchors[0].timeSeconds)
		});
		edit((value) => {
			value.musicalTiming = parsed;
		});
	}
	function addTimingMarker(input: { timeSeconds: number; kind: string; label: string }): void {
		if (!draft) throw Error('Open a saved recording first.');
		if (input.timeSeconds < 0 || input.timeSeconds > draftDuration)
			throw Error('Cue must be within the recording.');
		const map = timingMap(draft);
		const parsed = musicalTimingSchema.parse({
			...map,
			markers: [
				...map.markers,
				{
					id: `cue-${crypto.randomUUID()}`,
					timeSeconds: input.timeSeconds,
					kind: input.kind as MusicalTimingMarker['kind'],
					label: input.label,
					review: 'confirmed'
				}
			].sort((a, b) => a.timeSeconds - b.timeSeconds)
		});
		edit((value) => {
			value.musicalTiming = parsed;
		});
	}
	function removeTiming(id: string): void {
		edit((value) => {
			const map = timingMap(value);
			value.musicalTiming = {
				...map,
				segments: map.segments.filter((x) => x.id !== id),
				markers: map.markers.filter((x) => x.id !== id)
			};
		});
	}
	function applySelectedSnap(): void {
		if (!selectedSnap || !selectedRegion) return;
		const target = selectedSnap;
		updateRegions((value) =>
			moveCut(value, selectedRegionId, snapEdge, target.frameTimeSeconds, draft?.output.fps ?? 30)
		);
	}
	function addTrackMarker(): void {
		edit((value) => {
			const index = value.tracks.findIndex(
				(track) => previewTime > track.startSeconds + 0.04 && previewTime < track.endSeconds - 0.04
			);
			if (index < 0) throw new Error('Place the playhead inside a track marker to add a boundary.');
			const track = value.tracks[index];
			const end = track.endSeconds;
			track.endSeconds = previewTime;
			value.tracks.splice(index + 1, 0, {
				id: `track-${crypto.randomUUID()}`,
				index: index + 2,
				startSeconds: previewTime,
				endSeconds: end,
				title: 'Untitled track — review',
				artist: value.artist,
				label: '',
				links: [],
				splits: []
			});
			value.tracks.forEach((item, i) => (item.index = i + 1));
		});
	}
	function removeTrackMarker(id: string): void {
		edit((value) => {
			if (value.tracks.length < 2)
				throw new Error('Keep at least one track marker for the recording.');
			const index = value.tracks.findIndex((track) => track.id === id);
			if (index < 0) return;
			if (index > 0) value.tracks[index - 1].endSeconds = value.tracks[index].endSeconds;
			else value.tracks[1].startSeconds = 0;
			value.tracks.splice(index, 1);
			value.tracks.forEach((item, i) => (item.index = i + 1));
		});
	}
	function restoreRecovery(): void {
		if (!recovery || !draft || !record) return;
		if (recovery.baseRevision !== record.revision) {
			say(
				'The saved project changed after these local edits. Download the recovery copy and reconcile it before replacing current work.',
				true
			);
			return;
		}
		const local = recovery.draft;
		edit((value) => Object.assign(value, local));
		recovery = null;
		say('Recovered local edits. Save creates a revision against the currently loaded draft.');
	}
	function downloadRecovery(): void {
		if (!recovery || !record) return;
		const url = URL.createObjectURL(
			new Blob([JSON.stringify(recovery, null, 2)], {
				type: 'application/json'
			})
		);
		const link = document.createElement('a');
		link.href = url;
		link.download = `${record.projectId}-local-recovery-r${recovery.baseRevision}.json`;
		link.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
	function discardRecovery(): void {
		if (record) localStorage.removeItem(`aimvs:dj-recovery:${record.projectId}`);
		recovery = null;
	}
	function allowReplace(): boolean {
		if (recipeBusy || generationBusy) {
			say(
				'Wait for the current recipe or generation request to finish before opening another project.',
				true
			);
			return false;
		}
		return (
			!draftDirty ||
			window.confirm('Open another project? Your unsaved edits are retained in local recovery.')
		);
	}

	async function refreshDraftList(): Promise<void> {
		try {
			const data = await request('/api/local/dj-mix');
			draftList = data.drafts ?? [];
			listError = '';
		} catch (error) {
			listError = String(error instanceof Error ? error.message : error);
		}
	}
	async function refreshAssets(): Promise<void> {
		try {
			const data = await request('/api/local/dj-mix/assets');
			assets = data.assets ?? [];
			assetError = '';
		} catch (error) {
			assetError = error instanceof Error ? error.message : String(error);
		}
	}
	async function refreshGeneration(): Promise<void> {
		try {
			const data = await request('/api/local/dj-mix/generation');
			generationCapabilities = data;
			if (!data.models?.some((model: GenerationModel) => model.id === generationModel))
				generationModel = data.models?.[0]?.id ?? '';
			generationError = '';
		} catch (error) {
			generationCapabilities = null;
			generationError = error instanceof Error ? error.message : String(error);
		}
	}
	function installDraft(data: { draft: unknown; record: DraftRecord }, resetHistory = true): void {
		draft = djMixDraftSchema.parse(data.draft);
		record = data.record;
		selectedProjectId = record.projectId;
		savedSnapshot = JSON.stringify(draft);
		selectedRegionId = draft.visual?.regions?.some((region) => region.id === selectedRegionId)
			? selectedRegionId
			: (draft.visual?.regions?.[0]?.id ?? '');
		if (resetHistory) {
			undoStack = [];
			redoStack = [];
			recovery = null;
			renderResult = null;
			analysis = null;
		}
	}
	async function loadDraft(projectId: string): Promise<void> {
		if (!projectId || busy || renderBusy || !allowReplace()) return;
		const sequence = ++loadSequence;
		busy = true;
		pausePreview();
		try {
			const data = await request(`/api/local/dj-mix?projectId=${encodeURIComponent(projectId)}`);
			if (sequence !== loadSequence) return;
			installDraft(data);
			previewTime = 0;
			say(`Loaded revision ${data.record.revision}.`);
			try {
				const raw = localStorage.getItem(`aimvs:dj-recovery:${projectId}`);
				const local: Recovery | null = raw ? JSON.parse(raw) : null;
				if (
					local &&
					JSON.stringify(local.draft) !== savedSnapshot &&
					djMixDraftSchema.safeParse(local.draft).success
				)
					recovery = local;
			} catch {
				say('Local recovery could not be read; the saved project is loaded.', true);
			}
			await loadAnalysis();
		} catch (error) {
			say(error instanceof Error ? error.message : String(error), true);
		} finally {
			if (sequence === loadSequence) busy = false;
		}
	}
	async function saveDraft(): Promise<boolean> {
		if (!draft || !record || busy) return false;
		const parsed = djMixDraftSchema.safeParse(draft);
		if (!parsed.success) {
			say(parsed.error.issues[0]?.message ?? 'Draft is invalid', true);
			return false;
		}
		busy = true;
		try {
			const data = await request('/api/local/dj-mix', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					projectId: record.projectId,
					expectedRevision: record.revision,
					draft: parsed.data
				})
			});
			installDraft(data, false);
			// A stale recovery may be the only copy of earlier edits. Saving newer work must retain it.
			if (!recovery) localStorage.removeItem(`aimvs:dj-recovery:${record!.projectId}`);
			say(`Saved revision ${data.record.revision}.`);
			void refreshDraftList();
			return true;
		} catch (error) {
			say(
				`${error instanceof Error ? error.message : String(error)} Your local edits are retained.`,
				true
			);
			return false;
		} finally {
			busy = false;
		}
	}
	async function importMaster(file?: File): Promise<void> {
		if (!newTitle.trim() || !newArtist.trim()) {
			say('Enter the project title and artist / DJ before importing a recording.', true);
			return;
		}
		if (importBusy || busy || renderBusy || !allowReplace()) return;
		if (!file && !masterPath.trim()) {
			say('Choose a recording or enter a local source path.', true);
			return;
		}
		importBusy = true;
		const projectId = `${
			newTitle
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, '-')
				.replace(/^-|-$/g, '')
				.slice(0, 38) || 'dj-mix'
		}-${Date.now().toString(36)}`;
		say('Importing and measuring the recording…');
		try {
			const query = new URLSearchParams({
				projectId,
				title: newTitle,
				artist: newArtist,
				...(file ? { fileName: file.name } : {})
			});
			const data = await request(`/api/local/dj-mix/import?${query}`, {
				method: 'POST',
				headers: {
					'content-type': file ? 'application/octet-stream' : 'application/json'
				},
				body:
					file ??
					JSON.stringify({
						projectId,
						title: newTitle,
						artist: newArtist,
						sourcePath: masterPath
					})
			});
			pausePreview();
			installDraft(data);
			previewTime = 0;
			importBusy = false;
			edit((value) => {
				value.visual ??= {};
				value.visual.regions = defaultRegions(value);
			});
			say(
				'Recording imported. Add seed images, then assign them to visual regions. Track timestamps require your review.'
			);
			await refreshDraftList();
		} catch (error) {
			say(error instanceof Error ? error.message : String(error), true);
		} finally {
			importBusy = false;
		}
	}
	async function importAssets(files?: FileList | null): Promise<void> {
		if (importBusy || (!files?.length && !assetPath.trim())) return;
		importBusy = true;
		assetError = '';
		try {
			for (const file of files?.length ? Array.from(files) : [null]) {
				const query = file ? `?fileName=${encodeURIComponent(file.name)}` : '';
				const data = await request(`/api/local/dj-mix/assets${query}`, {
					method: 'POST',
					headers: {
						'content-type': file ? 'application/octet-stream' : 'application/json'
					},
					body: file ?? JSON.stringify({ sourcePath: assetPath })
				});
				selectedAssetId = data.asset.id;
				assets = [...assets.filter((asset) => asset.id !== data.asset.id), data.asset];
			}
			say('Media imported. Select a region and use the selected asset.');
		} catch (error) {
			assetError = error instanceof Error ? error.message : String(error);
		} finally {
			importBusy = false;
		}
	}

	function seekPreview(seconds: number): void {
		previewTime = Math.max(0, Math.min(draftDuration, Number.isFinite(seconds) ? seconds : 0));
		if (previewAudioEl) previewAudioEl.currentTime = previewTime;
		syncVideo(undefined, true);
	}
	function syncVideo(node?: HTMLVideoElement, force = false): void {
		for (const [video, layer] of previewVideos) {
			if ((node && video !== node) || !video.readyState) continue;
			const target = mediaOffsetAt(
				{ ...layer.region, startSeconds: layer.timeOrigin },
				previewTime,
				video.duration
			);
			if (Number.isFinite(target) && Math.abs(video.currentTime - target) > (force ? 0.001 : 0.12))
				video.currentTime = target;
		}
	}
	async function playPreviewVideo(node: HTMLVideoElement): Promise<void> {
		const pending = pendingVideoPlays.get(node);
		if (pending) return pending;
		if (!previewPlaying || !previewVideos.has(node) || !node.paused) return;
		const generation = playGeneration;
		const source = node.getAttribute('src');
		const regionId = previewVideos.get(node)?.region.id;
		const superseded = () =>
			!previewPlaying ||
			generation !== playGeneration ||
			!previewVideos.has(node) ||
			node.getAttribute('src') !== source ||
			previewVideos.get(node)?.region.id !== regionId;
		const operation = (async () => {
			try {
				syncVideo(node, true);
				await node.play();
				// A detached outgoing element may settle after its replacement is playing.
				if (!previewPlaying || !previewVideos.has(node)) node.pause();
			} catch (error) {
				if (!previewPlaying || generation !== playGeneration) return;
				if (error instanceof DOMException && error.name === 'AbortError' && superseded()) return;
				pausePreview();
				previewError = 'Video playback could not continue. Check the source and try Play again.';
			}
		})();
		pendingVideoPlays.set(node, operation);
		try {
			await operation;
		} finally {
			if (pendingVideoPlays.get(node) === operation) pendingVideoPlays.delete(node);
		}
	}
	function previewVideo(
		node: HTMLVideoElement,
		initial: PreviewVisualLayer
	): { update: (layer: PreviewVisualLayer) => void; destroy: () => void } {
		previewVideos.set(node, initial);
		const ready = () => {
			if (!previewVideos.has(node)) return;
			if (previewPlaying) void playPreviewVideo(node);
			else syncVideo(node, true);
		};
		node.addEventListener('loadedmetadata', ready);
		node.addEventListener('canplay', ready);
		if (node.readyState) ready();
		return {
			update(layer) {
				previewVideos.set(node, layer);
				syncVideo(node);
			},
			destroy() {
				previewVideos.delete(node);
				node.pause();
				node.removeEventListener('loadedmetadata', ready);
				node.removeEventListener('canplay', ready);
			}
		};
	}
	function stopClock(): void {
		if (clockFrame !== null) cancelAnimationFrame(clockFrame);
		clockFrame = null;
	}
	function pausePreview(): void {
		previewPlaying = false;
		playGeneration++;
		stopClock();
		previewAudioEl?.pause();
		for (const video of previewVideos.keys()) video.pause();
	}
	async function togglePreviewPlay(): Promise<void> {
		if (previewPlaying) {
			pausePreview();
			return;
		}
		if (!draft || !draftDuration) return;
		previewError = null;
		if (previewTime >= draftDuration) seekPreview(0);
		const generation = ++playGeneration;
		previewPlaying = true;
		try {
			if (previewAudioEl) {
				previewAudioEl.currentTime = previewTime;
				await previewAudioEl.play();
				if (!previewPlaying || generation !== playGeneration) {
					previewAudioEl.pause();
					return;
				}
			}
			for (const video of previewVideos.keys()) {
				await playPreviewVideo(video);
				if (!previewPlaying || generation !== playGeneration) return;
			}
			let stamp = performance.now();
			const step = (now: number) => {
				if (!previewPlaying || generation !== playGeneration) return;
				previewTime = Math.min(
					draftDuration,
					previewAudioEl ? previewAudioEl.currentTime : previewTime + (now - stamp) / 1000
				);
				stamp = now;
				syncVideo();
				if (previewTime >= draftDuration) {
					pausePreview();
					return;
				}
				clockFrame = requestAnimationFrame(step);
			};
			stopClock();
			clockFrame = requestAnimationFrame(step);
		} catch {
			if (generation === playGeneration) {
				pausePreview();
				previewError =
					'Preview playback could not start. Check the local recording and source files.';
			}
		}
	}
	async function loadAnalysis(): Promise<void> {
		const binding = draft?.visual?.reactivity;
		if (!binding || !record) return;
		const project = record.projectId;
		try {
			const data = await request(
				`/api/local/audio-analysis?projectId=${encodeURIComponent(project)}&id=${encodeURIComponent(binding.analysisId)}`
			);
			if (record?.projectId === project) analysis = data.analysis;
		} catch (error) {
			analysisError = error instanceof Error ? error.message : String(error);
		}
	}
	async function analyzeAudio(): Promise<void> {
		if (!record || analysisBusy || busy) return;
		if (draftDirty && !(await saveDraft())) return;
		const source = record;
		analysisBusy = true;
		analysisError = '';
		try {
			const data = await request('/api/local/audio-analysis', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					projectId: source.projectId,
					expectedRevision: source.revision
				})
			});
			if (record?.projectId === source.projectId) analysis = data.analysis;
			say('Measured audio analysis ready. Choose a reactive treatment to use it.');
		} catch (error) {
			analysisError = error instanceof Error ? error.message : String(error);
		} finally {
			analysisBusy = false;
		}
	}
	function setReactivity(preset: string): void {
		edit((value) => {
			value.visual ??= {};
			if (preset === 'off') delete value.visual.reactivity;
			else {
				if (!analysis)
					throw new Error('Analyze the recording before enabling a reactive treatment.');
				value.visual.reactivity = {
					analysisId: analysis.id,
					analysisSha256: analysis.sha256,
					preset: preset as 'amber-glow' | 'pulse',
					intensity: value.visual.reactivity?.intensity ?? 0.35
				};
			}
		});
	}
	function generationInput(): Record<string, unknown> {
		return {
			projectId: record?.projectId,
			expectedRevision: record?.revision,
			seedAssetId: selectedAsset?.id,
			modelId: generationModel,
			prompt: generationPrompt,
			durationSeconds: generationDuration,
			resolution: generationResolution
		};
	}
	function validQuote(): boolean {
		return Boolean(
			generationQuote &&
			generationQuote.inputKey === JSON.stringify(generationInput()) &&
			Date.parse(generationQuote.expiresAt) > Date.now()
		);
	}
	async function quoteGeneration(): Promise<void> {
		if (!record || !selectedAsset || !generationCapabilities?.available || generationBusy) return;
		if (draftDirty && !(await saveDraft())) return;
		generationBusy = true;
		generationError = '';
		generationQuote = null;
		const operationId = crypto.randomUUID();
		const input = generationInput();
		try {
			const data = await request('/api/local/dj-mix/generation', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ ...input, action: 'quote', operationId })
			});
			generationQuote = {
				...data.quote,
				operationId,
				inputKey: JSON.stringify(input)
			};
		} catch (error) {
			generationError = error instanceof Error ? error.message : String(error);
		} finally {
			generationBusy = false;
		}
	}
	async function submitGeneration(): Promise<void> {
		if (!validQuote() || !generationQuote || generationBusy) {
			generationError = 'Request a current base estimate for these settings before generating.';
			return;
		}
		generationBusy = true;
		generationError = '';
		try {
			const data = await request('/api/local/dj-mix/generation', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					...generationInput(),
					action: 'submit',
					operationId: generationQuote.operationId,
					quoteId: generationQuote.id
				})
			});
			generationJobs = [data.job, ...generationJobs];
			generationQuote = null;
			schedulePoll();
			say('Generation submitted. The result will be a candidate, not a timeline replacement.');
		} catch (error) {
			generationError = `${error instanceof Error ? error.message : String(error)} Reconcile this operation before requesting another generation.`;
		} finally {
			generationBusy = false;
		}
	}
	function schedulePoll(): void {
		if (pollTimer) clearTimeout(pollTimer);
		pollTimer = setTimeout(() => void pollGenerations(), 5000);
	}
	async function pollGenerations(): Promise<void> {
		if (!record) return;
		const pending = generationJobs.filter(
			(job) => !['completed', 'succeeded', 'failed', 'cancelled'].includes(job.status)
		);
		for (const job of pending) {
			try {
				const data = await request(
					`/api/local/dj-mix/generation?projectId=${encodeURIComponent(record.projectId)}&jobId=${encodeURIComponent(job.id)}`
				);
				generationJobs = generationJobs.map((current) =>
					current.id === job.id ? data.job : current
				);
				if (data.job.asset)
					assets = [...assets.filter((asset) => asset.id !== data.job.asset.id), data.job.asset];
			} catch (error) {
				generationError = `${error instanceof Error ? error.message : String(error)} Job status is uncertain; no duplicate request was submitted.`;
				return;
			}
		}
		if (
			generationJobs.some(
				(job) => !['completed', 'succeeded', 'failed', 'cancelled'].includes(job.status)
			)
		)
			schedulePoll();
	}
	async function renderMix(proof: boolean): Promise<void> {
		if (!draft || !record || renderBusy || busy || importBusy) return;
		if (draftDirty && !(await saveDraft())) return;
		const source = record!;
		renderBusy = true;
		renderError = '';
		renderedProof = proof;
		renderedRevision = source.revision;
		inspectorTab = 'export';
		say(
			`${proof ? 'Two-minute proof' : 'Full export'} is rendering from revision ${source.revision}. Keep the local runtime running.`
		);
		try {
			const data = await request('/api/local/dj-mix/render', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					projectId: source.projectId,
					expectedRevision: source.revision,
					expectedSha256: source.sha256,
					...(proof ? { durationLimitSeconds: Math.min(120, draftDuration) } : {})
				})
			});
			renderResult = data;
			showOutput = false;
			say(
				`${proof ? 'Proof' : 'Full export'} complete: ${formatTime(data.artifact.durationSeconds)} · ${formatBytes(data.artifact.byteLength)}. Play and review the file.`
			);
		} catch (error) {
			renderError = error instanceof Error ? error.message : String(error);
			say('Render failed. The saved project is retained.', true);
		} finally {
			renderBusy = false;
		}
	}
	async function copyPath(path: string): Promise<void> {
		try {
			await navigator.clipboard.writeText(path);
			say('Path copied.');
		} catch {
			say('Clipboard unavailable. Select the displayed path to copy it.', true);
		}
	}
	function beforeUnload(event: BeforeUnloadEvent): void {
		if (draftDirty || renderBusy || importBusy) {
			event.preventDefault();
			event.returnValue = '';
		}
	}
	function handleKeys(event: KeyboardEvent): void {
		if (
			!(event.ctrlKey || event.metaKey) ||
			/INPUT|TEXTAREA|SELECT/.test((event.target as HTMLElement)?.tagName)
		)
			return;
		if (event.key.toLowerCase() === 'z') {
			event.preventDefault();
			if (event.shiftKey) redo();
			else undo();
		}
		if (event.key.toLowerCase() === 's') {
			event.preventDefault();
			void saveDraft();
		}
	}
	$effect(() => {
		if (!availableModel) return;
		if (!availableModel.durations.includes(generationDuration))
			generationDuration = availableModel.durations[0] ?? 0;
		if (!availableModel.resolutions.includes(generationResolution))
			generationResolution = availableModel.resolutions[0] ?? '';
	});
	$effect(() => {
		if (generationQuote && generationQuote.inputKey !== JSON.stringify(generationInput()))
			generationQuote = null;
	});
	$effect(() => {
		onDraftStateChange?.({
			dirty: draftDirty,
			busy: busy || renderBusy || importBusy || generationBusy || recipeBusy
		});
	});
	$effect(() => {
		if (!mounted || !record || !draft || !draftDirty || recovery) return;
		const value: Recovery = {
			baseRevision: record.revision,
			draft: $state.snapshot(draft),
			savedAt: new Date().toISOString()
		};
		try {
			localStorage.setItem(`aimvs:dj-recovery:${record.projectId}`, JSON.stringify(value));
		} catch {
			say('Local recovery storage is unavailable. Keep this page open and save your edits.', true);
		}
	});
	onMount(() => {
		mounted = true;
		void refreshDraftList();
		void refreshAssets();
		void refreshGeneration();
		return () => {
			mounted = false;
			pausePreview();
			if (pollTimer) clearTimeout(pollTimer);
			onDraftStateChange?.({ dirty: false, busy: false });
		};
	});
</script>

<svelte:window onbeforeunload={beforeUnload} onkeydown={handleKeys} />
<div class="dj-mix-workspace" class:embedded>
	<header class="project-bar">
		<div class="project-picker">
			<label for="dj-project">DJ MIX</label><select
				id="dj-project"
				bind:value={selectedProjectId}
				disabled={busy || renderBusy}
				><option value="">Open a saved project</option
				>{#each draftList as item (item.projectId)}<option value={item.projectId}
						>{item.title} · r{item.revision}</option
					>{/each}</select
			><Button
				size="sm"
				onclick={() => loadDraft(selectedProjectId)}
				disabled={!selectedProjectId || busy || renderBusy}>Open</Button
			><Button size="sm" variant="ghost" onclick={() => void refreshDraftList()}>Refresh</Button>
		</div>
		<div class="project-actions">
			<span class="save-state"
				>{record
					? `r${record.revision} · ${draftDirty ? 'Unsaved changes' : 'Saved'}`
					: 'Import a recording to begin'}</span
			><Button size="sm" variant="ghost" onclick={undo} disabled={!undoStack.length || busy}
				>Undo</Button
			><Button size="sm" variant="ghost" onclick={redo} disabled={!redoStack.length || busy}
				>Redo</Button
			><Button
				size="sm"
				onclick={() => void saveDraft()}
				disabled={!draftDirty || busy || renderBusy}>Save</Button
			>
		</div>
	</header>
	{#if listError}<p class="notice error" role="alert">{listError}</p>{/if}
	{#if recovery}<div class="notice recovery" role="status">
			Local edits retained from {recovery.savedAt}, based on revision {recovery.baseRevision}.<Button
				size="sm"
				onclick={restoreRecovery}
				disabled={recovery.baseRevision !== record?.revision}>Restore local edits</Button
			><Button size="sm" variant="ghost" onclick={downloadRecovery}>Download local edits</Button
			><Button size="sm" variant="ghost" onclick={discardRecovery}>Discard recovery</Button>
			{#if recovery.baseRevision !== record?.revision}<span
					>The saved project has changed. Local edits are retained; reconcile the downloaded copy
					before restoring.</span
				>{/if}
		</div>{/if}
	<div class="readiness" aria-label="Production readiness">
		<span class:done={!!draft}>1 Recording {draft ? 'imported' : 'needed'}</span><span
			class:done={mediaCoverage === 1}
			>2 Media filled {Math.round(mediaCoverage * 100)}%{#if placeholderCoverage > 0}
				· color placeholders {Math.round(placeholderCoverage * 100)}%{/if}</span
		><span class:done={!!renderResult && renderedProof}>3 Render proof</span><span
			class:done={!!renderResult && !renderedProof}>4 Full export</span
		>
	</div>
	<div class="editor-grid">
		<aside class="asset-bin" aria-label="Media assets">
			<div class="panel-heading">
				<h2>Media</h2>
				<Button size="sm" variant="ghost" onclick={() => void refreshAssets()}>Refresh</Button>
			</div>
			<details open={!draft}>
				<summary>New project / import recording</summary><label
					>Project title<input bind:value={newTitle} /></label
				><label>Artist / DJ<input bind:value={newArtist} /></label><input
					class="file-input"
					type="file"
					accept="audio/*,.wav,.aif,.aiff,.flac,.mp3,.m4a"
					bind:this={masterFileInput}
					onchange={(event) => {
						const file = event.currentTarget.files?.[0];
						if (file) void importMaster(file);
						event.currentTarget.value = '';
					}}
				/><Button
					size="sm"
					onclick={() => masterFileInput.click()}
					disabled={importBusy || busy || renderBusy}>Import recording</Button
				>
				<details>
					<summary>Use a local path</summary><label
						>Recording path<input
							bind:value={masterPath}
							placeholder="/allowed/source/recording.wav"
						/></label
					><Button
						size="sm"
						onclick={() => void importMaster()}
						disabled={importBusy || busy || renderBusy}>Import local recording</Button
					>
				</details>
				<p class="hint">
					Creates a new project from measured audio. Track markers are reviewed separately.
				</p>
			</details>
			{#if singleAudioSource}<div class="master-card">
					<span class="eyebrow">Master soundtrack</span><strong
						>{fileLabel(singleAudioSource.filePath)}</strong
					><span>{formatTime(singleAudioSource.durationSeconds)} · original source locked</span>
				</div>{/if}
			<div class="asset-import">
				<input
					class="file-input"
					type="file"
					accept="image/*,video/*"
					multiple
					bind:this={assetFileInput}
					onchange={(event) => {
						void importAssets(event.currentTarget.files);
						event.currentTarget.value = '';
					}}
				/><Button size="sm" onclick={() => assetFileInput.click()} disabled={importBusy}
					>Import images / clips</Button
				>
				<details>
					<summary>Use a local media path</summary><label
						>Image or video path<input bind:value={assetPath} /></label
					><Button size="sm" onclick={() => void importAssets()} disabled={importBusy || !assetPath}
						>Import local media</Button
					>
				</details>
			</div>
			{#if importBusy}<p class="hint" role="status">
					Importing and measuring media…
				</p>{/if}{#if assetError}<p class="notice error" role="alert">
					{assetError}
				</p>{/if}
			<div class="asset-list">
				{#each assets as asset (asset.id)}<button
						type="button"
						class="asset"
						class:selected={selectedAssetId === asset.id}
						aria-pressed={selectedAssetId === asset.id}
						onclick={() => (selectedAssetId = asset.id)}
						>{#if asset.kind === 'image'}<img
								src={mediaStreamUrl(asset.filePath)}
								alt=""
								loading="lazy"
							/>{:else}<span class="video-thumb"
								>VIDEO<br />{formatTime(asset.sourceDurationSeconds ?? 0)}</span
							>{/if}<span
							><strong>{asset.label}</strong><small
								>{asset.kind}{asset.width ? ` · ${asset.width}×${asset.height}` : ''}</small
							></span
						></button
					>{:else}<p class="hint">Import seed images and motion clips here.</p>{/each}
			</div>
			{#if selectedAsset}<div class="asset-selection">
					<strong>{selectedAsset.label}</strong>{#if selectedAsset.kind === 'video'}<video
							controls
							muted
							playsinline
							preload="metadata"
							src={mediaStreamUrl(selectedAsset.filePath)}><track kind="captions" /></video
						>{/if}<Button
						size="sm"
						onclick={() => assignSelected()}
						disabled={!selectedRegion || !draft}>Use in selected region</Button
					><Button
						size="sm"
						variant="ghost"
						onclick={() => (inspectorTab = 'motion')}
						disabled={selectedAsset.kind !== 'image'}>Create motion</Button
					>
					{#if selectedAsset.kind === 'video'}<Button
							size="sm"
							variant="ghost"
							onclick={() => void extractLastFrame()}
							disabled={continuityBusy || busy || renderBusy}
							>{continuityBusy ? 'Extracting…' : 'Extract final clean frame'}</Button
						>{/if}
				</div>{/if}
		</aside>

		<main class="viewer-column">
			<div class="viewer-heading">
				<div>
					<h1>{draft?.title ?? 'Build your DJ mix video'}</h1>
					<p>
						{draft
							? `${draft.artist} · ${draft.tracks.length} track markers`
							: 'Import the continuous recording, arrange visuals, then make a proof.'}
					</p>
				</div>
				<span class="mono">{previewAspect.replace('/', ':')}</span>
			</div>
			<div class="preview-stage">
				<PreviewMonitor
					aspectRatio={previewAspect}
					background={draft?.visual?.background?.color ??
						draft?.branding.primaryColor ??
						'transparent'}
					playing={previewPlaying}
					error={previewError}
					onTogglePlay={() => void togglePreviewPlay()}
				>
					{#snippet media()}
						{#each previewLayers as layer (`${layer.region.id}:${layer.region.filePath}`)}
							<div class="preview-layer" style:opacity={layer.opacity}>
								{#if layer.region.kind === 'video' && layer.region.filePath}
									<video
										use:previewVideo={layer}
										class="preview-media"
										class:contain={layer.region.fit === 'contain'}
										src={mediaStreamUrl(layer.region.filePath)}
										muted
										loop={layer.region.loop}
										playsinline
										preload="auto"
										onerror={() => {
											pausePreview();
											previewError =
												'Preview source unavailable. Reimport or choose another asset.';
										}}><track kind="captions" /></video
									>
								{:else if layer.region.kind === 'image' && layer.region.filePath}
									<img
										class="preview-media"
										class:contain={layer.region.fit === 'contain'}
										src={mediaStreamUrl(layer.region.filePath)}
										alt={regionLabel(layer.region)}
									/>
								{:else}<div
										class="color-plane"
										style:background-color={draft?.visual?.background?.color ??
											draft?.branding.primaryColor ??
											'transparent'}
									></div>{/if}
							</div>
						{/each}
					{/snippet}
					{#snippet overlays()}{#if reactiveOpacity > 0}<div
								class="reactive-plane"
								style:opacity={reactiveOpacity}
								style:background-color={REACTIVE_OVERLAY_COLOR}
							></div>{/if}{#if activeTrack && activeRegion?.card !== 'none'}<div
								class="lower-third"
								class:panel={draft?.branding.lowerThirdStyle === 'panel'}
								class:edge={draft?.branding.lowerThirdStyle === 'edge'}
								style:border-left-color={draft?.branding.accentColor}
							>
								{#each brandingLinesForTrack(activeTrack) as line, index (index)}<span
										class:lead={index === 0}>{line}</span
									>{/each}
							</div>{/if}{/snippet}
				</PreviewMonitor>{#if singleAudioSource}<audio
						bind:this={previewAudioEl}
						src={mediaStreamUrl(singleAudioSource.filePath)}
						preload="metadata"
						onended={pausePreview}
						onerror={() => {
							pausePreview();
							previewError = 'Recording unavailable. Check the admitted source file.';
						}}
					></audio>{/if}
			</div>
			<div class="transport">
				<button onclick={() => seekPreview(0)} disabled={!draft} aria-label="Jump to start"
					>|←</button
				><button onclick={() => seekPreview(previewTime - 5)} disabled={!draft}>−5s</button><button
					class="play"
					onclick={() => void togglePreviewPlay()}
					disabled={!draft}>{previewPlaying ? 'Pause' : 'Play'}</button
				><button onclick={() => seekPreview(previewTime + 5)} disabled={!draft}>+5s</button><output
					class="mono">{formatTime(previewTime)} / {formatTime(draftDuration)}</output
				><button onclick={() => (inspectorTab = 'export')} disabled={!draft}>Proof / Export</button>
			</div>
			<p class="preview-note">
				{previewPlaying ? 'Playing' : 'Paused'} · Draft preview. Verify transitions and title placement
				in the rendered proof.{#if draft && !singleAudioSource}
					Multi-source audio preview is unavailable; export joins the sources.{/if}
			</p>
			{#if statusMessage}<p class="notice" class:error={statusError} role="status">
					{statusMessage}
				</p>{/if}
			{#if !draft}<div class="welcome">
					<h2>Start with the recorded mix</h2>
					<p>
						The master recording defines the final duration. Add your images and motion clips in
						Media, then assign them to regions on the timeline.
					</p>
					<p>Saved projects, source media and output files stay on this local workstation.</p>
				</div>{/if}
		</main>

		<aside class="inspector" aria-label="Context inspector">
			<div class="inspector-tabs" role="group" aria-label="Inspector panels">
				{#each ['region', 'project', 'story', 'motion', 'export'] as tab (tab)}<button
						class:chosen={inspectorTab === tab}
						aria-pressed={inspectorTab === tab}
						onclick={() => (inspectorTab = tab as typeof inspectorTab)}
						>{tab === 'motion' ? 'Motion' : tab[0].toUpperCase() + tab.slice(1)}</button
					>{/each}
			</div>
			{#if inspectorTab === 'region'}<h2>Selected region</h2>
				{#if selectedRegion}<p class="source-name">
						{regionLabel(selectedRegion)}
					</p>
					<div class="two-fields">
						<label
							>Start (seconds)<input
								type="number"
								step="0.1"
								value={selectedRegion.startSeconds}
								disabled={regions[0]?.id === selectedRegion.id}
								onchange={(event) => setBoundary('start', Number(event.currentTarget.value))}
							/></label
						><label
							>End (seconds)<input
								type="number"
								step="0.1"
								value={selectedRegion.endSeconds}
								disabled={regions.at(-1)?.id === selectedRegion.id}
								onchange={(event) => setBoundary('end', Number(event.currentTarget.value))}
							/></label
						>
					</div>
					<p class="hint">Cut changes also move the adjacent boundary to preserve full coverage.</p>
					<div class="two-fields">
						<label
							>Source in (seconds)<input
								type="number"
								min="0"
								step="0.1"
								value={selectedRegion.inSeconds}
								disabled={selectedRegion.kind !== 'video'}
								onchange={(event) => patchRegion({ inSeconds: Number(event.currentTarget.value) })}
							/></label
						><label
							>Fit<select
								value={selectedRegion.fit}
								onchange={(event) =>
									patchRegion({
										fit: event.currentTarget.value as 'cover' | 'contain'
									})}
								><option value="cover">Fill / crop</option><option value="contain"
									>Fit inside</option
								></select
							></label
						>
					</div>
					<label class="check"
						><input
							type="checkbox"
							checked={selectedRegion.loop}
							disabled={selectedRegion.kind !== 'video'}
							onchange={(event) => patchRegion({ loop: event.currentTarget.checked })}
						/>Loop source video</label
					><label
						>Track title card<select
							value={selectedRegion.card}
							onchange={(event) =>
								patchRegion({
									card: event.currentTarget.value as 'track' | 'none'
								})}
							><option value="track">Show track card</option><option value="none"
								>No track card</option
							></select
						></label
					>{#if regions.at(-1)?.id !== selectedRegion.id}<div class="two-fields">
							<label
								>Transition out<select
									value={selectedRegion.transitionToNext?.type ?? 'none'}
									onchange={(event) => changeTransition(event.currentTarget.value)}
									>{#each DJ_MIX_VISUAL_TRANSITIONS as transition (transition)}<option
											value={transition}>{transition}</option
										>{/each}</select
								></label
							><label
								>Transition seconds<input
									type="number"
									min="0"
									max="5"
									step="0.1"
									value={selectedRegion.transitionToNext?.durationSeconds ?? 0}
									disabled={!selectedRegion.transitionToNext}
									onchange={(event) => {
										if (selectedRegion?.transitionToNext)
											patchRegion({
												transitionToNext: {
													...selectedRegion.transitionToNext,
													durationSeconds: Number(event.currentTarget.value)
												}
											});
									}}
								/></label
							>
						</div>{/if}
					{#if selectedRegion.transitionToNext && selectedTransitionTiming}
						<label
							>Align transition to selected boundary<select
								value={selectedRegion.transitionToNext.align ?? 'start'}
								onchange={(event) => {
									if (selectedRegion?.transitionToNext)
										patchRegion({
											transitionToNext: {
												...selectedRegion.transitionToNext,
												align: event.currentTarget.value as 'start' | 'midpoint' | 'end'
											}
										});
								}}
								><option value="start">Start on boundary</option><option value="midpoint"
									>Midpoint on boundary</option
								><option value="end">End on boundary</option></select
							></label
						>
						<p class="hint">
							Resolved start {selectedTransitionTiming.startSeconds.toFixed(3)} s · midpoint {selectedTransitionTiming.midpointSeconds.toFixed(
								3
							)} s · end {selectedTransitionTiming.endSeconds.toFixed(3)} s.
						</p>
						{#if selectedRegion.transitionToNext.type !== 'fade'}<p class="hint">
								Preview blends fade transitions; other transition styles preview as cuts. Verify
								them in the rendered proof.
							</p>{/if}
					{/if}
					<section class="timing-snap">
						<h3>Snap one visual boundary</h3>
						<label
							>Selected edge<select bind:value={snapEdge}
								><option value="start">Region start</option><option value="end">Region end</option
								></select
							></label
						>
						<label
							>Confirmed timing target<select bind:value={snapMode}
								><option value="beat">Beat</option><option value="bar">Bar</option><option
									value="phrase">Phrase</option
								><option value="cue">Cue</option></select
							></label
						>
						{#if selectedSnap}<p class="hint">
								Target {selectedSnap.timeSeconds.toFixed(3)} s → frame {selectedSnap.targetFrame}
								at {selectedSnap.frameTimeSeconds.toFixed(3)} s ({(
									selectedSnap.errorSeconds * 1000
								).toFixed(2)} ms quantization). Move {(
									selectedSnap.frameTimeSeconds -
									(snapEdge === 'start' ? selectedRegion.startSeconds : selectedRegion.endSeconds)
								).toFixed(3)} s · {selectedSnap.kind}{selectedSnap.markerId
									? `: ${draft?.musicalTiming?.markers.find((marker) => marker.id === selectedSnap.markerId)?.label ?? selectedSnap.markerId}`
									: ''}. Moves only this shared boundary.
							</p>{:else}<p class="hint">
								Add confirmed bounded anchors or cues in Audio details. No confirmed target is
								available here.
							</p>{/if}
						<Button
							size="sm"
							onclick={applySelectedSnap}
							disabled={!selectedSnap ||
								(snapEdge === 'start' && regions[0]?.id === selectedRegion.id) ||
								(snapEdge === 'end' && regions.at(-1)?.id === selectedRegion.id)}
							>Apply selected boundary snap</Button
						>
					</section>
					<div class="button-grid">
						<Button
							size="sm"
							onclick={splitSelected}
							disabled={previewTime <= selectedRegion.startSeconds ||
								previewTime >= selectedRegion.endSeconds}>Split at playhead</Button
						><Button size="sm" variant="ghost" onclick={duplicateSelected}
							>Duplicate / divide</Button
						><Button
							size="sm"
							variant="ghost"
							onclick={() => updateRegions((value) => moveVisual(value, selectedRegionId, -1))}
							disabled={regions[0]?.id === selectedRegion.id}>Move earlier</Button
						><Button
							size="sm"
							variant="ghost"
							onclick={() => updateRegions((value) => moveVisual(value, selectedRegionId, 1))}
							disabled={regions.at(-1)?.id === selectedRegion.id}>Move later</Button
						><Button
							size="sm"
							variant="ghost"
							onclick={() => {
								updateRegions((value) => removeVisual(value, selectedRegionId));
								selectedRegionId = regions[0]?.id ?? '';
							}}>Remove region</Button
						>
					</div>
					<p class="hint">
						Removing a region extends its neighbor. Source files are preserved.
					</p>{:else}<p class="hint">Select a region on the timeline to edit it.</p>
					{#if draft}<Button
							size="sm"
							onclick={() => {
								updateRegions((value) => value);
								selectedRegionId = regions[0]?.id ?? '';
							}}>Add full-length region</Button
						>{/if}{/if}
			{:else if inspectorTab === 'project'}<h2>Project &amp; soundtrack</h2>
				{#if draft}<label
						>Title<input
							value={draft.title}
							onchange={(event) =>
								edit((value) => {
									value.title = event.currentTarget.value;
								})}
						/></label
					><label
						>Artist / DJ<input
							value={draft.artist}
							onchange={(event) =>
								edit((value) => {
									value.artist = event.currentTarget.value;
								})}
						/></label
					><label
						>Description<textarea
							rows="3"
							value={draft.description}
							onchange={(event) =>
								edit((value) => {
									value.description = event.currentTarget.value;
								})}></textarea></label
					><label class="check"
						><input
							type="checkbox"
							checked={draft.audio.normalize}
							onchange={(event) =>
								edit((value) => {
									value.audio.normalize = event.currentTarget.checked;
								})}
						/>Normalize audio on export</label
					>
					<p class="hint">
						Off preserves the recording's intended levels. Export still encodes AAC.
					</p>
					<div class="two-fields">
						<label
							>Background<input
								type="color"
								value={draft.branding.primaryColor}
								onchange={(event) =>
									edit((value) => {
										value.branding.primaryColor = event.currentTarget.value;
									})}
							/></label
						><label
							>Accent<input
								type="color"
								value={draft.branding.accentColor}
								onchange={(event) =>
									edit((value) => {
										value.branding.accentColor = event.currentTarget.value;
									})}
							/></label
						>
					</div>
					<label
						>Card style<select
							value={draft.branding.lowerThirdStyle}
							onchange={(event) =>
								edit((value) => {
									value.branding.lowerThirdStyle = event.currentTarget.value as
										'clean' | 'panel' | 'edge';
								})}
							><option value="clean">Clean</option><option value="panel">Panel</option><option
								value="edge">Edge</option
							></select
						></label
					><label class="check"
						><input
							type="checkbox"
							checked={draft.branding.watermark}
							onchange={(event) =>
								edit((value) => {
									value.branding.watermark = event.currentTarget.checked;
								})}
						/>Station watermark</label
					>
					<details>
						<summary>Label &amp; credits</summary><label
							>Label<input
								value={draft.branding.labelName}
								onchange={(event) =>
									edit((value) => {
										value.branding.labelName = event.currentTarget.value;
									})}
							/></label
						><label
							>Catalog number<input
								value={draft.branding.catalogNumber}
								onchange={(event) =>
									edit((value) => {
										value.branding.catalogNumber = event.currentTarget.value;
									})}
							/></label
						><label
							>Credits<textarea
								value={draft.branding.creditsLine}
								onchange={(event) =>
									edit((value) => {
										value.branding.creditsLine = event.currentTarget.value;
									})}></textarea></label
						><Button
							size="sm"
							variant="ghost"
							onclick={() => onNavigateStation?.('splitsheets')}
							disabled={!onNavigateStation}>Open split sheets</Button
						>
					</details>{/if}
			{:else if inspectorTab === 'story'}
				{#if draft && record}{#key record.projectId}<DjMixStoryPanel
							{draft}
							projectId={record.projectId}
							revision={record.revision}
							playhead={previewTime}
							{selectedRegion}
							disabled={busy || renderBusy || importBusy || recipeBusy}
							onEdit={edit}
							onSave={saveDraft}
							onSeek={seekPreview}
							onUseBeat={(beat, compilation) => {
								storyHandoff = {
									compiled: compilation,
									beatId: beat.id,
									inputKey: JSON.stringify({
										projectId: record?.projectId,
										revision: record?.revision,
										draft
									})
								};
								storyMotionTrackId = beat.trackId;
								seekPreview(beat.startSeconds);
								inspectorTab = 'motion';
							}}
						/>{/key}{/if}
			{:else if inspectorTab === 'motion'}<h2>Visual direction &amp; audio response</h2>
				{#if onNavigateStation}<Button
						size="sm"
						variant="ghost"
						onclick={() => onNavigateStation?.('settings')}>Provider settings</Button
					>{/if}
				{#if draft && record}{#key `${record.projectId}:${storyMotionTrackId}`}<TrackVisualRecipePanel
							{draft}
							projectId={record.projectId}
							revision={record.revision}
							activeTrackId={storyMotionTrackId || activeTrack?.id}
							storyBinding={storyHandoffCurrent && boundStoryBeat
								? {
										storyBeatId: boundStoryBeat.id,
										storyCompiledSha256: storyHandoffCurrent.compiled.compiledSha256,
										storyOffsetSeconds: 0
									}
								: undefined}
							storyBeat={boundStoryBeat}
							imageAssets={assets.filter((asset) => asset.kind === 'image')}
							onPlaceStoryJob={placeStoryJob}
							onClearStoryBinding={() => {
								storyHandoff = null;
							}}
							seedAssetId={selectedAsset?.kind === 'image' ? selectedAsset.id : undefined}
							disabled={busy || renderBusy || importBusy}
							onEdit={edit}
							onSaveDraft={saveDraft}
							onBusyChange={(value) => {
								recipeBusy = value;
							}}
							onCandidate={(asset) => {
								storyHandoff = null;
								assets = [...assets.filter((item) => item.id !== asset.id), asset];
								selectedAssetId = asset.id;
								inspectorTab = 'region';
							}}
						/>{/key}{/if}
				<details>
					<summary>Cloud image-to-video candidates</summary>
					<section>
						<h3>Seed → motion candidate</h3>
						<p class="hint">
							{selectedAsset?.kind === 'image'
								? selectedAsset.label
								: 'Select a seed image in Media.'}
						</p>
						{#if generationCapabilities?.available && generationCapabilities.models.length}<label
								>Model<select bind:value={generationModel}
									>{#each generationCapabilities.models as model (model.id)}<option value={model.id}
											>{model.label}</option
										>{/each}</select
								></label
							><label
								>Motion direction<textarea rows="4" bind:value={generationPrompt}></textarea></label
							>
							<div class="two-fields">
								<label
									>Seconds<select bind:value={generationDuration}
										>{#each availableModel?.durations ?? [8] as duration (duration)}<option
												value={duration}>{duration}s</option
											>{/each}</select
									></label
								><label
									>Resolution<select bind:value={generationResolution}
										>{#each availableModel?.resolutions ?? ['720p'] as resolution (resolution)}<option
												value={resolution}>{resolution}</option
											>{/each}</select
									></label
								>
							</div>
							{#if availableModel?.price}<p class="hint">
									{availableModel.price}
								</p>{/if}<Button
								size="sm"
								variant="ghost"
								onclick={() => void quoteGeneration()}
								disabled={!record || selectedAsset?.kind !== 'image' || generationBusy || busy}
								>Get base estimate</Button
							>{#if generationQuote}<p class="hint">
									Base estimate: {generationQuote.currency}
									{generationQuote.amountUsd.toFixed(4)} · expires {new Date(
										generationQuote.expiresAt
									).toLocaleTimeString()}. Final provider charges can vary with resolution, audio
									and other settings.
								</p>{/if}<Button
								size="sm"
								onclick={() => void submitGeneration()}
								disabled={!validQuote() || generationBusy || busy}>Generate candidate</Button
							>{:else}<p class="notice">
								{generationCapabilities?.reason === 'generation_bridge_unbound'
									? 'Connect a video provider to generate motion here.'
									: generationCapabilities
										? 'The video provider is currently unavailable.'
										: generationError
											? 'The video provider connection could not be checked.'
											: 'Checking the video provider connection…'}
							</p>
							<Button size="sm" variant="ghost" onclick={() => void refreshGeneration()}
								>Check provider connection</Button
							><label
								>Motion direction<textarea rows="4" bind:value={generationPrompt}></textarea></label
							><Button size="sm" variant="ghost" onclick={() => void copyPath(generationPrompt)}
								>Copy motion direction</Button
							>
							<p class="hint">
								Motion generation needs a configured provider connection. Once connected, check
								again to load its models and current quotes. You can import an approved motion clip
								through Media now.
							</p>{/if}{#if generationError && generationCapabilities?.available}<p
								class="notice error"
								role="alert"
							>
								{generationError}
							</p>{/if}{#each generationJobs as job (job.id)}<div class="job-card">
								<strong>{job.status}</strong><code>{job.id}</code>{#if job.error}<p>
										{typeof job.error === 'string' ? job.error : job.error.message}
									</p>{/if}{#if job.asset}<Button
										size="sm"
										onclick={() => {
											selectedAssetId = job.asset!.id;
										}}>Review candidate in Media</Button
									>{/if}
							</div>{/each}
					</section>
				</details>
				<section>
					<h3>Measured audio response</h3>
					<Button
						size="sm"
						variant="ghost"
						onclick={() => void analyzeAudio()}
						disabled={!record || analysisBusy || busy}
						>{analysisBusy
							? 'Analyzing recording…'
							: analysis
								? 'Refresh audio analysis'
								: 'Analyze recording'}</Button
					>{#if analysis}<p class="hint">
							Measured waveform and energy · {formatTime(analysis.durationSeconds)}
						</p>{/if}{#if analysisError}<p class="notice error" role="alert">
							{analysisError}
						</p>{/if}<label
						>Treatment<select
							value={draft?.visual?.reactivity?.preset ?? 'off'}
							disabled={!analysis || !draft}
							onchange={(event) => setReactivity(event.currentTarget.value)}
							><option value="off">Off</option><option value="amber-glow">Amber glow</option><option
								value="pulse">Pulse</option
							></select
						></label
					>{#if draft?.visual?.reactivity}<label
							>Intensity<input
								type="range"
								min="0"
								max="1"
								step="0.05"
								value={draft.visual.reactivity.intensity}
								onchange={(event) =>
									edit((value) => {
										if (value.visual?.reactivity)
											value.visual.reactivity.intensity = Number(event.currentTarget.value);
									})}
							/></label
						>{/if}
					<p class="hint">
						Uses measured features, with the same time-based treatment in preview and export.
					</p>
				</section>
			{:else}<h2>Proof &amp; export</h2>
				{#if draft && record}<dl>
						<div>
							<dt>Revision</dt>
							<dd>
								{record.revision}{draftDirty ? ' · will save changes first' : ''}
							</dd>
						</div>
						<div>
							<dt>Duration</dt>
							<dd>{formatTime(draftDuration)}</dd>
						</div>
						<div>
							<dt>Media coverage</dt>
							<dd>
								{Math.round(mediaCoverage * 100)}% · color placeholders {Math.round(
									placeholderCoverage * 100
								)}%
							</dd>
						</div>
						<div>
							<dt>Output</dt>
							<dd>
								{draft.output.width}×{draft.output.height} · {draft.output.fps}fps · H.264 / AAC
							</dd>
						</div>
					</dl>
					{#if validationIssue}<p class="notice error" role="alert">
							{validationIssue}
						</p>{/if}
					<div class="button-grid">
						<Button
							size="sm"
							onclick={() => void renderMix(true)}
							disabled={busy || renderBusy || importBusy || !!validationIssue}
							>Save &amp; make 2-minute proof</Button
						><Button
							size="sm"
							onclick={() => void renderMix(false)}
							disabled={busy || renderBusy || importBusy || !!validationIssue}
							>Save &amp; export full mix</Button
						>
					</div>
					{#if renderBusy}<p class="notice" role="status">
							{renderedProof ? 'Proof' : 'Full export'} rendering from revision {renderedRevision}.
							This request is owned by the local runtime; keep it running.
						</p>{/if}{#if renderError}<p class="notice error" role="alert">
							{renderError}
						</p>{/if}{#if renderResult}<div class="result-card">
							<h3>
								{renderedProof ? 'Proof' : 'Full mix'} · revision {renderedRevision}
							</h3>
							<p>
								{formatTime(renderResult.artifact.durationSeconds)} · {formatBytes(
									renderResult.artifact.byteLength
								)}
							</p>
							<div class="button-grid">
								<Button size="sm" onclick={() => (showOutput = !showOutput)}
									>{showOutput ? 'Close output player' : 'Play rendered output'}</Button
								><a
									class="download"
									href={resolve(
										`/api/compilation/stream?path=${encodeURIComponent(renderResult.artifact.outputPath)}`
									)}
									download>Download MP4</a
								>
							</div>
							{#if showOutput}<video
									class="output-video"
									controls
									playsinline
									preload="metadata"
									src={mediaStreamUrl(renderResult.artifact.outputPath)}
									><track kind="captions" /></video
								>{/if}
							<details>
								<summary>Artifact &amp; sidecars</summary><code class="path"
									>{renderResult.artifact.outputPath}</code
								><Button
									size="sm"
									variant="ghost"
									onclick={() => void copyPath(renderResult!.artifact.outputPath)}
									>Copy output path</Button
								>
								<p class="hint">SHA-256</p>
								<code class="path">{renderResult.artifact.sha256}</code
								>{#each Object.entries(renderResult.sidecars ?? {}) as [name, path] (name)}<p>
										{name}
									</p>
									<code class="path">{path}</code>{/each}
							</details>
							<p class="hint">
								Review the complete file and back it up before the full-video upload. Rendering does
								not publish or schedule a broadcast.
							</p>
						</div>{/if}{:else}<p class="hint">Import a recording to create a project.</p>{/if}{/if}
		</aside>
	</div>
	{#if draft && record && singleAudioSource}
		<DjMixAudioDetail
			projectId={record.projectId}
			source={singleAudioSource}
			currentTime={previewTime}
			fps={draft.output.fps}
			normalize={draft.audio.normalize}
			analysisLabel={analysis
				? `${analysis.engine} · ${analysis.hopSeconds * 1000} ms overview windows`
				: 'Not measured'}
			onSeek={seekPreview}
			onAddSegment={addTimingSegment}
			onAddMarker={addTimingMarker}
			{timingRows}
			{timingPoints}
			onRemoveTiming={removeTiming}
		/>
	{/if}
	{#if draft}<section class="timeline" aria-label="DJ mix timeline">
			<div class="timeline-heading">
				<h2>Timeline</h2>
				<span class="hint"
					>{regions.length} visual regions · {Math.round(coverage * 100)}% layout · {Math.round(
						mediaCoverage * 100
					)}% media filled</span
				><label
					>Zoom<input
						aria-label="Timeline zoom"
						type="range"
						min="1"
						max="12"
						step="1"
						bind:value={timelineZoom}
					/></label
				><Button
					size="sm"
					variant="ghost"
					onclick={() => {
						timelineZoom = 1;
					}}>Fit full mix</Button
				>
			</div>
			<div class="timeline-scroll">
				<div class="timeline-inner" style:min-width={`${timelineZoom * 100}%`}>
					<TimelineRuler
						currentTime={previewTime}
						duration={draftDuration}
						fps={draft.output.fps}
						{formatTime}
						onSeek={seekPreview}
					/>
					<div class="audio-lane">
						<span class="lane-label">MASTER</span>{#if waveformPoints}<svg
								viewBox="0 0 1000 44"
								preserveAspectRatio="none"
								aria-label="Measured recording waveform"><polyline points={waveformPoints} /></svg
							>{:else}<span class="hint"
								>{formatTime(draftDuration)} recording · analyze audio for measured waveform</span
							>{/if}
					</div>
					<div class="region-strip" role="group" aria-label="Visual regions">
						{#each regions as region, index (region.id)}<button
								type="button"
								class="region-block"
								class:selected={selectedRegionId === region.id}
								class:active={activeRegion?.id === region.id}
								style:left={`${(region.startSeconds / draftDuration) * 100}%`}
								style:width={`${((region.endSeconds - region.startSeconds) / draftDuration) * 100}%`}
								aria-label={`Select region ${index + 1}: ${regionLabel(region)}`}
								aria-pressed={selectedRegionId === region.id}
								onclick={() => selectRegion(region)}
								>{#if region.kind === 'image' && region.filePath}<img
										src={mediaStreamUrl(region.filePath)}
										alt=""
										loading="lazy"
									/>{/if}<span
									><small>{index + 1} · {region.kind}</small><strong>{regionLabel(region)}</strong
									><small>{formatTime(region.endSeconds - region.startSeconds)}</small></span
								></button
							>{/each}
						<div
							class="playhead"
							style:left={`${draftDuration ? (previewTime / draftDuration) * 100 : 0}%`}
						></div>
					</div>
					<div class="track-markers">
						{#each draft.tracks as track (track.id)}<button
								style:left={`${(track.startSeconds / draftDuration) * 100}%`}
								title={`${track.index}. ${track.title}`}
								onclick={() => seekPreview(track.startSeconds)}
								>{track.index} · {track.title}</button
							>{/each}
					</div>
				</div>
			</div>
		</section>
		<details class="tracklist">
			<summary>Track markers &amp; credits ({draft.tracks.length})</summary>
			<p class="hint">
				Review real mixed timestamps against the recording. Import does not infer the original track
				history.
			</p>
			<Button size="sm" variant="ghost" onclick={addTrackMarker}
				>Add track boundary at playhead</Button
			>
			<div class="track-table">
				{#each draft.tracks as track (track.id)}<div class="track-row">
						<strong>{track.index}</strong><label
							>Start<input
								type="number"
								min="0"
								step="0.1"
								value={track.startSeconds}
								onchange={(event) =>
									edit((value) => {
										value.tracks.find((row) => row.id === track.id)!.startSeconds = Number(
											event.currentTarget.value
										);
									})}
							/></label
						><label
							>End<input
								type="number"
								min="0"
								step="0.1"
								value={track.endSeconds}
								onchange={(event) =>
									edit((value) => {
										value.tracks.find((row) => row.id === track.id)!.endSeconds = Number(
											event.currentTarget.value
										);
									})}
							/></label
						><label
							>Artist<input
								value={track.artist}
								onchange={(event) =>
									edit((value) => {
										value.tracks.find((row) => row.id === track.id)!.artist =
											event.currentTarget.value;
									})}
							/></label
						><label
							>Track title<input
								value={track.title}
								onchange={(event) =>
									edit((value) => {
										value.tracks.find((row) => row.id === track.id)!.title =
											event.currentTarget.value;
									})}
							/></label
						><span
							>{track.splits.length
								? `${track.splits.reduce((sum, split) => sum + split.sharePercent, 0).toFixed(2)}% splits`
								: 'No splits'}<button
								onclick={() => removeTrackMarker(track.id)}
								disabled={draft.tracks.length < 2}
								aria-label={`Remove marker for ${track.title}`}>Remove marker</button
							></span
						>
					</div>{/each}
			</div>
		</details>{/if}
</div>

<style>
	.preview-layer {
		position: absolute;
		inset: 0;
		overflow: hidden;
		background: var(--color-surface-sunken);
	}
	.timing-snap {
		margin: 1rem 0;
		padding: 0.6rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
	}
	.dj-mix-workspace {
		height: 100%;
		min-height: 0;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		background: var(--color-surface-bg);
		color: var(--color-text-secondary);
		font-family: var(--font-sans);
		font-size: var(--text-sm);
	}
	.project-bar {
		display: flex;
		justify-content: space-between;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.6rem;
		padding: 0.6rem 0.85rem;
		background: var(--color-surface-sunken);
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.project-picker,
	.project-actions,
	.transport,
	.panel-heading,
	.timeline-heading {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		flex-wrap: wrap;
	}
	.project-picker label,
	.eyebrow {
		font-size: var(--text-2xs);
		letter-spacing: var(--tracking-wide);
		color: var(--color-text-muted);
	}
	.project-picker select {
		max-width: 24rem;
	}
	.save-state {
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}
	.readiness {
		display: flex;
		gap: 1.5rem;
		padding: 0.45rem 0.85rem;
		color: var(--color-text-faint);
		font-size: var(--text-xs);
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.readiness .done {
		color: var(--color-status-success);
	}
	.editor-grid {
		display: grid;
		grid-template-columns: 15rem minmax(20rem, 1fr) 20rem;
		min-height: min(18rem, 32vh);
		flex: 1 1 0;
		overflow: hidden;
	}
	.asset-bin,
	.inspector {
		padding: 0.75rem;
		background: var(--color-surface-sunken);
		min-width: 0;
		overflow-y: auto;
		max-height: none;
		min-height: 0;
	}
	.asset-bin {
		border-right: 1px solid var(--color-border-subtle);
	}
	.inspector {
		border-left: 1px solid var(--color-border-subtle);
	}
	.panel-heading {
		justify-content: space-between;
	}
	h1,
	h2,
	h3,
	p {
		margin: 0;
	}
	h1 {
		font-size: var(--text-lg);
		color: var(--color-text-primary);
	}
	h2 {
		font-size: var(--text-sm);
		color: var(--color-text-primary);
		margin-bottom: 0.6rem;
	}
	h3 {
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		margin: 0.6rem 0;
	}
	label {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
		margin: 0.55rem 0;
		min-width: 0;
	}
	input:not([type='checkbox']),
	select,
	textarea {
		width: 100%;
		min-height: 36px;
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		color: var(--color-text-primary);
		font: inherit;
		padding: 0.4rem;
		box-sizing: border-box;
	}
	input[type='color'] {
		height: 36px;
	}
	input[type='range'] {
		padding: 0;
	}
	textarea {
		resize: vertical;
	}
	.check {
		flex-direction: row;
		align-items: center;
		min-height: 32px;
	}
	.check input {
		width: 16px;
		height: 16px;
	}
	button {
		font: inherit;
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
	button:focus-visible,
	a:focus-visible,
	input:focus-visible,
	select:focus-visible,
	textarea:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: var(--focus-ring-offset);
	}
	details {
		border-top: 1px solid var(--color-border-subtle);
		margin-top: 0.6rem;
		padding-top: 0.6rem;
	}
	summary {
		cursor: pointer;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
		min-height: 28px;
	}
	.hint,
	.preview-note {
		font-size: var(--text-xs);
		color: var(--color-text-muted);
		line-height: 1.5;
		margin: 0.5rem 0;
	}
	.file-input {
		display: none;
	}
	.master-card,
	.asset-selection,
	.job-card,
	.result-card {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		padding: 0.6rem;
		margin: 0.6rem 0;
		background: var(--color-surface-card);
	}
	.master-card strong {
		font-size: var(--text-xs);
		overflow-wrap: anywhere;
	}
	.master-card span:last-child {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.asset-list {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.4rem;
		margin: 0.7rem 0;
	}
	.asset {
		min-width: 0;
		padding: 0;
		text-align: left;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		overflow: hidden;
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
	}
	.asset.selected {
		border-color: var(--color-accent-interactive);
	}
	.asset img,
	.video-thumb {
		width: 100%;
		aspect-ratio: 16/9;
		object-fit: cover;
	}
	.video-thumb {
		display: flex;
		align-items: center;
		justify-content: center;
		text-align: center;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		background: var(--color-surface-overlay);
	}
	.asset > span:not(.video-thumb) {
		display: flex;
		flex-direction: column;
		padding: 0.35rem;
		gap: 0.25rem;
	}
	.asset strong {
		font-size: var(--text-2xs);
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}
	.asset small {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.asset-selection video {
		width: 100%;
	}
	.viewer-column {
		container-type: size;
		min-width: 0;
		min-height: 0;
		overflow-y: auto;
		padding: 0.9rem;
		display: flex;
		flex-direction: column;
		align-items: stretch;
	}
	.viewer-heading {
		display: flex;
		justify-content: space-between;
		align-items: center;
		margin-bottom: 0.4rem;
		gap: 0.5rem;
	}
	.viewer-heading p {
		font-size: var(--text-xs);
		color: var(--color-text-muted);
		margin-top: 0.25rem;
	}
	.preview-stage {
		width: min(100%, max(8rem, calc((100cqh - 9rem) * 16 / 9)));
		flex: 0 0 auto;
		max-width: 960px;
		margin: 0 auto;
	}
	.preview-media {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.preview-media.contain {
		object-fit: contain;
	}
	.color-plane {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		color: var(--color-text-muted);
	}
	.reactive-plane {
		position: absolute;
		inset: 0;
		pointer-events: none;
	}
	.lower-third {
		position: absolute;
		bottom: 8%;
		left: 5%;
		max-width: 85%;
		padding: 0.6rem 0.8rem;
		display: flex;
		flex-direction: column;
		color: var(--color-text-primary);
		pointer-events: none;
	}
	.lower-third.panel {
		background: var(--color-surface-sunken);
	}
	.lower-third.edge {
		border-left: 4px solid;
	}
	.lower-third .lead {
		font-weight: var(--weight-bold);
	}
	.transport {
		justify-content: center;
		padding: 0.7rem 0 0.3rem;
	}
	.transport button,
	.inspector-tabs button {
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		min-height: 36px;
		padding: 0.35rem 0.6rem;
	}
	.transport .play {
		background: var(--color-accent-interactive);
		color: var(--color-text-primary);
	}
	.transport output {
		min-width: 10rem;
		text-align: center;
	}
	.preview-note {
		text-align: center;
	}
	.mono,
	code {
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums;
	}
	.notice {
		padding: 0.6rem 0.75rem;
		margin: 0.4rem 0.6rem;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		background: var(--color-surface-card);
		line-height: 1.5;
		font-size: var(--text-xs);
	}
	.notice.error {
		color: var(--color-status-danger);
		border-color: var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
	}
	.inspector .notice {
		margin: 0.5rem 0;
	}
	.recovery {
		display: flex;
		gap: 0.6rem;
		align-items: center;
		flex-wrap: wrap;
	}
	.welcome {
		max-width: 34rem;
		margin: 1rem auto;
		text-align: center;
		line-height: 1.6;
	}
	.welcome p {
		margin: 0.6rem 0;
		color: var(--color-text-muted);
	}
	.inspector-tabs {
		display: flex;
		gap: 0.2rem;
		margin-bottom: 0.8rem;
	}
	.inspector-tabs button {
		flex: 1;
		padding: 0.3rem;
		font-size: var(--text-xs);
	}
	.inspector-tabs .chosen {
		border-color: var(--color-accent-interactive);
		color: var(--color-text-primary);
		background: var(--color-surface-overlay);
	}
	.two-fields,
	.button-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.5rem;
	}
	.button-grid {
		margin: 0.6rem 0;
	}
	.source-name {
		overflow-wrap: anywhere;
		line-height: 1.4;
	}
	.inspector > section {
		border-top: 1px solid var(--color-border-subtle);
		margin-top: 1rem;
		padding-top: 0.7rem;
	}
	dl {
		margin: 0.7rem 0;
	}
	dl > div {
		display: flex;
		justify-content: space-between;
		gap: 1rem;
		padding: 0.4rem 0;
		border-bottom: 1px solid var(--color-border-subtle);
	}
	dt {
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}
	dd {
		margin: 0;
		text-align: right;
		font-size: var(--text-xs);
	}
	.path {
		overflow-wrap: anywhere;
		white-space: normal;
		font-size: var(--text-2xs);
	}
	.download {
		display: flex;
		align-items: center;
		justify-content: center;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		text-decoration: none;
		color: var(--color-text-primary);
		min-height: 36px;
	}
	.output-video {
		width: 100%;
	}
	.timeline {
		flex: 0 0 auto;
		padding: 0.65rem 0.85rem 0.85rem;
		background: var(--color-surface-sunken);
		border-top: 1px solid var(--color-border-strong);
		position: sticky;
		bottom: 0;
		z-index: 2;
	}
	.timeline-heading {
		margin-bottom: 0.35rem;
	}
	.timeline-heading h2 {
		margin: 0;
	}
	.timeline-heading label {
		flex-direction: row;
		align-items: center;
		margin: 0 0 0 auto;
		width: 11rem;
	}
	.timeline-heading input {
		min-height: 28px;
	}
	.timeline-scroll {
		overflow-x: auto;
	}
	.timeline-inner {
		position: relative;
	}
	.audio-lane {
		height: 44px;
		display: flex;
		align-items: center;
		gap: 1rem;
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		overflow: hidden;
		margin-bottom: 0.3rem;
	}
	.lane-label {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		padding: 0.4rem;
	}
	.audio-lane svg {
		height: 44px;
		width: 100%;
		position: absolute;
		left: 0;
		pointer-events: none;
	}
	.audio-lane polyline {
		stroke: var(--color-accent-interactive);
		fill: none;
		stroke-width: 0.8;
	}
	.region-strip {
		height: 72px;
		position: relative;
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-inset);
	}
	.region-block {
		height: 100%;
		position: absolute;
		top: 0;
		min-width: 1px;
		display: flex;
		overflow: hidden;
		gap: 0.35rem;
		padding: 0.25rem;
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-strong);
		color: var(--color-text-secondary);
		text-align: left;
	}
	.region-block.active {
		background: var(--color-surface-overlay);
	}
	.region-block.selected {
		border: 2px solid var(--color-accent-interactive);
	}
	.region-block img {
		height: 100%;
		width: 4rem;
		object-fit: cover;
	}
	.region-block > span {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		overflow: hidden;
	}
	.region-block strong {
		font-size: var(--text-xs);
		white-space: nowrap;
		text-overflow: ellipsis;
		overflow: hidden;
	}
	.region-block small {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.playhead {
		position: absolute;
		height: 100%;
		top: 0;
		width: 1px;
		background: var(--color-accent-signal);
		pointer-events: none;
	}
	.track-markers {
		height: 27px;
		position: relative;
		overflow: hidden;
	}
	.track-markers button {
		position: absolute;
		top: 0;
		border: 0;
		border-left: 1px solid var(--color-border-strong);
		font-size: var(--text-2xs);
		padding: 0.35rem;
		color: var(--color-text-muted);
		background: transparent;
		max-width: 9rem;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}
	.tracklist {
		flex: 0 0 auto;
		max-height: 25vh;
		overflow: auto;
		padding: 0.6rem 0.85rem;
		margin: 0;
	}
	.track-table {
		overflow-x: auto;
	}
	.track-row {
		display: grid;
		grid-template-columns:
			2rem 6rem 6rem minmax(8rem, 1fr) minmax(10rem, 2fr)
			6rem;
		align-items: center;
		gap: 0.7rem;
		border-bottom: 1px solid var(--color-border-subtle);
		min-width: 48rem;
	}
	.track-row > span {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	@media (max-width: 1150px) {
		.editor-grid {
			grid-template-columns: 12rem minmax(16rem, 1fr) 17rem;
		}
		.button-grid {
			grid-template-columns: 1fr;
		}
		.project-picker select {
			max-width: 18rem;
		}
	}
	@media (max-width: 850px) {
		.dj-mix-workspace {
			overflow: auto;
		}
		.editor-grid {
			flex: 1 0 auto;
			overflow: visible;
		}
		.editor-grid {
			grid-template-columns: 11rem minmax(0, 1fr);
		}
		.inspector {
			grid-column: 1/-1;
			max-height: none;
			border-top: 1px solid var(--color-border-subtle);
		}
		.asset-bin {
			max-height: 35rem;
		}
		.readiness {
			gap: 0.7rem;
			flex-wrap: wrap;
		}
		.two-fields {
			grid-template-columns: 1fr 1fr;
		}
		.timeline {
			position: static;
		}
	}
	@media (max-width: 560px) {
		.editor-grid {
			display: flex;
			flex-direction: column;
		}
		.asset-bin {
			max-height: 25rem;
		}
		.asset-list {
			grid-template-columns: repeat(3, 1fr);
		}
		.viewer-column {
			padding: 0.6rem;
		}
		.project-picker select {
			max-width: 13rem;
		}
		.timeline-heading label {
			margin: 0;
		}
		.transport output {
			min-width: 8rem;
		}
	}
</style>
