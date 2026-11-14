<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts" module>
	import type { MediaCompilationTransitionType } from '$lib/media/compilation';

	export interface CompilationClip {
		id: string;
		title: string;
		artist: string;
		handle: string;
		handleColor: string;
		creatorDid: string;
		durationSeconds: number;
		filePath: string;
		color: string;
		sourceDurationSeconds?: number;
		overlayPolicy?: 'preserve-source';
		holdReasons?: string[];
		sourceKind?: 'existing-approved' | 'original';
		isPremiere?: boolean;
		transitionToNext?: {
			type: MediaCompilationTransitionType;
			durationSeconds: number;
		};
	}

	export interface AudioLayerTrack {
		id: string;
		role: 'voiceover' | 'music' | 'sfx' | 'ambience';
		title: string;
		filePath?: string;
		volume: number;
		duckMusic?: boolean;
		muted: boolean;
	}

	export type SmartMixMode =
		'broadcast-prime' | 'fast-teaser' | 'ambient-flow' | 'premiere-showcase';
</script>

<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { beforeNavigate, goto, replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import {
		compilationDraftSchema,
		type CompilationDraft,
		type CompilationDraftClip,
		type FinalReview
	} from '$lib/compilation/draft';
	import { Button } from '$lib/components/ui';
	import {
		CONTENT_COLOR_WHITE,
		CONTENT_COLOR_SLATE,
		CONTENT_COLOR_DEEP,
		CONTENT_COLOR_INDIGO,
		CONTENT_COLOR_PLUM,
		CONTENT_COLOR_CHARCOAL,
		CONTENT_HANDLE_BLUE,
		CONTENT_HANDLE_MUTED,
		CONTENT_HANDLE_WARN
	} from '$lib/studio/content-colors';
	import AgentStudioCoPilot from './AgentStudioCoPilot.svelte';
	import FinalReviewModal from './FinalReviewModal.svelte';
	import CompilationDraftControls from './compilation-workspace/compilation-draft-controls.svelte';
	import CompilationTitleGroup from './compilation-workspace/compilation-title-group.svelte';
	import CompilationSmartMixBar from './compilation-workspace/compilation-smart-mix-bar.svelte';
	import CompilationWeeklyMasters from './compilation-workspace/compilation-weekly-masters.svelte';
	import CompilationHeaderStatus from './compilation-workspace/compilation-header-status.svelte';
	import CompilationMonitorOverlays from './compilation-workspace/compilation-monitor-overlays.svelte';
	import CompilationTransportBar from './compilation-workspace/compilation-transport-bar.svelte';
	import CompilationRenderBanner from './compilation-workspace/compilation-render-banner.svelte';
	import CompilationInspectorTabs from './compilation-workspace/compilation-inspector-tabs.svelte';
	import CompilationInspectorCredits from './compilation-workspace/compilation-inspector-credits.svelte';
	import CompilationInspectorBranding from './compilation-workspace/compilation-inspector-branding.svelte';
	import CompilationInspectorAudio from './compilation-workspace/compilation-inspector-audio.svelte';
	import CompilationInspectorOutput from './compilation-workspace/compilation-inspector-output.svelte';
	import CompilationTimelineRuler from './compilation-workspace/compilation-timeline-ruler.svelte';
	import CompilationTimelineTracks from './compilation-workspace/compilation-timeline-tracks.svelte';
	import CompilationExportDialog from './compilation-workspace/compilation-export-dialog.svelte';
	import CompilationMasterDialog from './compilation-workspace/compilation-master-dialog.svelte';
	import {
		MEDIA_COMPILATION_TRANSITIONS,
		type MediaCompilationRenderPlan
	} from '$lib/media/compilation';

	interface Props {
		onNavigateStation?: (station: string, options?: { tab?: string }) => void;
		onDraftStateChange?: (state: { dirty: boolean; busy: boolean }) => void;
		embedded?: boolean;
	}

	let { onNavigateStation, onDraftStateChange, embedded = false }: Props = $props();

	// 5 Production Master Uploads from Showrunner
	const DEFAULT_CLIPS: CompilationClip[] = [
		{
			id: 'clip-1',
			title: 'The Explorer Of Zarthion',
			artist: 'Paradox',
			handle: 'X: @fadedrealitys',
			handleColor: CONTENT_COLOR_WHITE,
			creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:paradox',
			durationSeconds: 8,
			filePath:
				'../_WORKSPACE-DOCS/aimvs-test-run-20260917/variations/variation-1-exact-match-zarthion.mp4',
			color: CONTENT_COLOR_SLATE,
			transitionToNext: { type: 'dissolve', durationSeconds: 0.75 }
		},
		{
			id: 'clip-2',
			title: 'Drippy',
			artist: 'NahPlaya',
			handle: 'X: @nahplaya',
			handleColor: CONTENT_HANDLE_BLUE,
			creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:nahplaya',
			durationSeconds: 8,
			filePath:
				'../_WORKSPACE-DOCS/aimvs-test-run-20260917/variations/variation-2-clarity-two-tone-drippy.mp4',
			color: CONTENT_COLOR_DEEP,
			transitionToNext: { type: 'smoothleft', durationSeconds: 0.75 }
		},
		{
			id: 'clip-3',
			title: "I Don't Know If I'm Coming Or Going",
			artist: 'Saints Of The Sage',
			handle: 'X: @saintsofthesage',
			handleColor: CONTENT_COLOR_WHITE,
			creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:saints-of-the-sage',
			durationSeconds: 8,
			filePath:
				'../_WORKSPACE-DOCS/aimvs-test-run-20260917/variations/variation-3-soft-vignette-saints.mp4',
			color: CONTENT_COLOR_INDIGO,
			isPremiere: true,
			transitionToNext: { type: 'circlecrop', durationSeconds: 0.75 }
		},
		{
			id: 'clip-4',
			title: 'Horizon Unwritten',
			artist: 'MindAltMusic',
			handle: 'X: @mindaltmusic • Electronic / Ambient',
			handleColor: CONTENT_HANDLE_MUTED,
			creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:mindaltmusic',
			durationSeconds: 8,
			filePath:
				'../_WORKSPACE-DOCS/aimvs-test-run-20260917/variations/variation-4-studio-metadata-horizon.mp4',
			color: CONTENT_COLOR_PLUM,
			transitionToNext: { type: 'radial', durationSeconds: 0.75 }
		},
		{
			id: 'clip-5',
			title: 'Revolting',
			artist: 'SpartanAIart',
			handle: 'X: @spartanaiart',
			handleColor: CONTENT_COLOR_WHITE,
			creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:spartanaiart',
			durationSeconds: 8,
			filePath:
				'../_WORKSPACE-DOCS/aimvs-test-run-20260917/variations/variation-5-broadcast-dynamic-revolting.mp4',
			color: CONTENT_COLOR_CHARCOAL
		}
	];

	const DEFAULT_AUDIO_TRACKS: AudioLayerTrack[] = [
		{
			id: 'a1-master',
			role: 'music',
			title: 'Master Video Audio (A1)',
			volume: 1.0,
			muted: false
		},
		{
			id: 'a2-voiceover',
			role: 'voiceover',
			title: 'DJ Host / Announcer (A2)',
			volume: 0.9,
			duckMusic: true,
			muted: false
		},
		{
			id: 'a3-sfx',
			role: 'sfx',
			title: 'Transition Stingers (A3)',
			volume: 0.7,
			muted: false
		},
		{
			id: 'a4-bed',
			role: 'ambience',
			title: 'Station Theme Bed (A4)',
			volume: 0.3,
			muted: false
		}
	];

	// Svelte 5 Runes State
	let clips = $state<CompilationClip[]>([]);
	let audioTracks = $state<AudioLayerTrack[]>([]);
	let selectedClipId = $state<string>('');
	let projectId = $state('');
	let draftTitle = $state('');
	let loadedDraft = $state<CompilationDraft | null>(null);
	let draftRevision = $state(0);
	let draftSha256 = $state('');
	let savedSnapshot = $state('');
	let draftError = $state('');
	let draftBusy = $state(false);
	let finalReview = $state<FinalReview | null>(null);
	let finalReviewOpen = $state(false);
	// Snapshot of the draft identity when the modal is opened. The modal is
	// keyed by project + this revision + open state, so a save during an open
	// review does not remount it and discard the in-flight finalize result.
	let finalReviewMountKey = $state('');
	let draftList = $state<
		Array<{
			projectId: string;
			title: string;
			revision: number;
			clipCount: number;
			durationSeconds: number;
			holdCount: number;
		}>
	>([]);
	let draftListState = $state<'idle' | 'loading' | 'ready' | 'error'>('loading');
	let draftListError = $state('');
	let demoMode = $state(false);
	function currentDraft(): CompilationDraft | null {
		return loadedDraft
			? {
					...loadedDraft,
					title: draftTitle,
					clips: clips as CompilationDraftClip[],
					audioTracks: audioTracks
						.filter((t) => t.filePath)
						.map((t) => ({ ...t, filePath: t.filePath! })),
					encoder: encoderType,
					loudnessNormalize,
					...(finalReview ? { finalReview } : {})
				}
			: null;
	}
	const draftDirty = $derived(
		Boolean(loadedDraft) && JSON.stringify(currentDraft()) !== savedSnapshot
	);
	const reviewHoldCount = $derived(clips.filter((c) => c.holdReasons?.length).length);
	const reviewDraft = $derived(currentDraft() ?? loadedDraft);
	const emptyState = $derived(
		!loadedDraft && !demoMode && clips.length === 0 && draftListState !== 'loading'
	);
	const loadingDraftList = $derived(
		!loadedDraft && !demoMode && clips.length === 0 && draftListState === 'loading'
	);
	$effect(() => onDraftStateChange?.({ dirty: draftDirty, busy: draftBusy }));
	function installDraft(data: {
		draft: unknown;
		record: { projectId: string; revision: number; sha256: string };
	}): void {
		const draft = compilationDraftSchema.parse(data.draft);
		pause();
		demoMode = false;
		loadedDraft = draft;
		projectId = data.record.projectId;
		draftTitle = draft.title;
		draftRevision = data.record.revision;
		draftSha256 = data.record.sha256;
		clips = draft.clips;
		audioTracks = draft.audioTracks.map((t) => ({
			...t,
			title: t.title ?? t.role,
			muted: t.muted ?? false
		}));
		encoderType = draft.encoder;
		loudnessNormalize = draft.loudnessNormalize;
		finalReview = draft.finalReview ?? null;
		selectedClipId = clips[0]?.id ?? '';
		currentTime = 0;
		videoError = false;
		renderResult = null;
		renderStage = '';
		savedSnapshot = JSON.stringify(currentDraft());
		const url = new URL(window.location.href);
		url.searchParams.set('projectId', projectId);
		replaceState(resolve(`/${url.search}` as '/'), {});
		if (url.searchParams.get('finalReview') === '1' && !finalReviewOpen) {
			finalReviewMountKey = `${projectId}:${draftRevision}`;
			finalReviewOpen = true;
		}
	}
	function setFinalReviewOpen(next: boolean): void {
		if (next) finalReviewMountKey = `${projectId}:${draftRevision}`;
		finalReviewOpen = next;
		const url = new URL(window.location.href);
		if (next) url.searchParams.set('finalReview', '1');
		else url.searchParams.delete('finalReview');
		replaceState(resolve(`/${url.search}` as '/'), {});
	}
	async function refreshDraftList(): Promise<void> {
		draftListState = 'loading';
		draftListError = '';
		try {
			const response = await fetch('/api/local/compilations');
			const data = await response.json();
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Saved drafts unavailable');
			draftList = data.drafts.sort((a: { title: string }, b: { title: string }) =>
				a.title.localeCompare(b.title)
			);
			draftListState = 'ready';
		} catch (error) {
			draftListState = 'error';
			draftListError = error instanceof Error ? error.message : String(error);
			throw error;
		}
	}
	async function retryDraftList(): Promise<void> {
		if (draftBusy) return;
		draftError = '';
		try {
			await refreshDraftList();
			const id =
				new URL(window.location.href).searchParams.get('projectId') ?? draftList[0]?.projectId;
			if (id) await loadDraft(id);
		} catch {
			// The named error is rendered by the draft controls and the empty state.
		}
	}
	async function loadDraft(id: string): Promise<void> {
		if (!id || draftBusy) return;
		if (draftDirty && !window.confirm('Discard unsaved draft edits and reload?')) return;
		draftBusy = true;
		draftError = '';
		try {
			const response = await fetch(`/api/local/compilations?projectId=${encodeURIComponent(id)}`);
			const data = await response.json();
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Draft load failed');
			installDraft(data);
			showToast(`Loaded ${draftTitle} · revision ${draftRevision}. Review holds remain.`);
		} catch (error) {
			draftError = error instanceof Error ? error.message : String(error);
		} finally {
			draftBusy = false;
		}
	}
	async function persistDraft(): Promise<number> {
		if (!loadedDraft) throw new Error('No saved draft is loaded.');
		const draft = compilationDraftSchema.parse(currentDraft());
		const response = await fetch('/api/local/compilations', {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ projectId, expectedRevision: draftRevision, draft })
		});
		const data = await response.json();
		if (!response.ok || !data.ok) throw new Error(data.message ?? 'Draft save failed');
		installDraft(data);
		await refreshDraftList();
		return data.record.revision;
	}
	async function saveDraft(): Promise<void> {
		if (!loadedDraft || draftBusy) return;
		draftBusy = true;
		draftError = '';
		try {
			const revision = await persistDraft();
			showToast(`Saved revision ${revision}. No approval or export performed.`);
		} catch (error) {
			draftError = error instanceof Error ? error.message : String(error);
		} finally {
			draftBusy = false;
		}
	}
	async function saveFinalReview(review: FinalReview): Promise<void> {
		if (!loadedDraft) throw new Error('No saved draft is loaded.');
		finalReview = review;
		encoderType = review.audioMastering.encoder;
		loudnessNormalize = review.audioMastering.loudnessNormalize;
		draftBusy = true;
		draftError = '';
		try {
			const revision = await persistDraft();
			showToast(`Final review saved at revision ${revision}. No export performed.`);
		} finally {
			draftBusy = false;
		}
	}
	async function finalizeFinalReview(review: FinalReview): Promise<{
		ok: boolean;
		error?: string;
		message?: string;
		artifact?: {
			outputPath: string;
			sha256: string;
			byteLength: number;
			totalDurationSeconds: number;
		};
		playlistHandoff?: unknown;
		handoffPath?: string;
		playlist?: { status: string; requires: string[]; message: string };
	}> {
		if (!loadedDraft) throw new Error('No saved draft is loaded.');
		finalReview = review;
		encoderType = review.audioMastering.encoder;
		loudnessNormalize = review.audioMastering.loudnessNormalize;
		draftBusy = true;
		draftError = '';
		try {
			const revision = await persistDraft();
			const response = await fetch('/api/compilation/finalize', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					projectId,
					expectedRevision: revision,
					finalReview: review
				})
			});
			const data = await response.json();
			if (!response.ok) {
				return {
					ok: false,
					error: data.error ?? 'finalization_failed',
					message: data.message ?? 'Finalization refused.'
				};
			}
			if (data.playlist?.status === 'handoff_ready') {
				showToast('Master wheel rendered. The OCME playlist handoff is ready for Showrunner.');
			} else {
				const requirements = (data.playlist?.requires ?? []).map((requirement: string) =>
					requirement.replaceAll('_', ' ')
				);
				showToast(
					`Master wheel rendered. The OCME playlist handoff is blocked${
						requirements.length ? `: requires ${requirements.join(', ')}.` : '.'
					}`
				);
			}
			return data;
		} finally {
			draftBusy = false;
		}
	}
	function warnUnsaved(event: BeforeUnloadEvent): void {
		if (draftDirty) {
			event.preventDefault();
			event.returnValue = '';
		}
	}
	beforeNavigate((navigation) => {
		if (draftDirty && !window.confirm('Leave with unsaved draft edits?')) navigation.cancel();
	});
	let activeLayer = $state<'V4' | 'V3' | 'V2' | 'V1' | 'A2'>('V3');

	// 1-Button iPod Smart Mix Mode
	let activeSmartMode = $state<SmartMixMode>('broadcast-prime');
	let isCopilotOpen = $state<boolean>(true);
	let flowToastMessage = $state<string>('');
	let flowToastTimer: ReturnType<typeof setTimeout> | null = null;

	// Transport state
	let isPlaying = $state(false);
	let currentTime = $state(0);
	let playbackSpeed = $state(1);
	let animationFrameId: number | null = null;
	let lastTime = 0;

	// Viewport & Guides
	let showSafeAreas = $state(true);
	let showVerticalGuide = $state(false);
	let showVignette = $state(false);
	let stationBugPosition = $state<'top-right' | 'top-left'>('top-right');
	let stationBugHeight = $state(70);

	// Video element binding for live preview
	let videoEl = $state<HTMLVideoElement | null>(null);
	let videoError = $state<boolean>(false);
	let playbackError = $state('');
	let playbackGeneration = 0;
	function failPlayback(message: string): void {
		pause();
		playbackError = message;
	}
	function reloadPreview(): void {
		pause();
		videoError = false;
		playbackError = '';
		videoEl?.load();
	}
	// Mac Local Hardware Transcode Settings
	let encoderType = $state<'mac-hardware-h264' | 'prores' | 'software-h264'>('mac-hardware-h264');
	let loudnessNormalize = $state(true);
	let autoDucking = $state(true);
	let duckingAmountDb = $state(-14);

	// Export & Native Render Execution state
	let exportDialogOpen = $state(false);
	let exportedPlanJson = $state('');
	let isRendering = $state(false);
	let renderProgress = $state(0);
	let renderStage = $state('');
	let renderResult = $state<{
		ok: boolean;
		compilationId: string;
		artifactUri?: string;
		outputPath?: string;
		sha256: string;
		byteLength: number;
		totalDurationSeconds: number;
		encoder?: string;
	} | null>(null);
	let renderError = $state<string>('');

	interface WeeklyMasterItem {
		num: number;
		id: string;
		title: string;
		theme: string;
		durationSeconds: number;
		byteLength: number;
		sha256: string;
		outputPath: string;
		contentDid: string;
		splitSheet?: {
			allocations: Array<{ creatorName: string; percentage: number; role: string }>;
			isBalanced: boolean;
			totalPercentage?: number;
		};
	}

	let weeklyMasters = $state<WeeklyMasterItem[]>([]);
	let selectedMaster = $state<WeeklyMasterItem | null>(null);
	let masterScreeningOpen = $state(false);

	// Total duration derived with boundary overlaps
	const totalDuration = $derived.by(() => {
		if (clips.length === 0) return 0;
		let duration = 0;
		for (let i = 0; i < clips.length; i++) {
			const clip = clips[i];
			const transition = i < clips.length - 1 ? (clip.transitionToNext?.durationSeconds ?? 0) : 0;
			duration += clip.durationSeconds - transition;
		}
		return Math.max(0, duration);
	});

	// Active clip at currentTime
	const activeClip = $derived.by(() => {
		let timeCursor = 0;
		for (let i = 0; i < clips.length; i++) {
			const clip = clips[i];
			const transition = i < clips.length - 1 ? (clip.transitionToNext?.durationSeconds ?? 0) : 0;
			const clipStart = timeCursor;
			const clipEnd = clipStart + clip.durationSeconds;
			if (currentTime >= clipStart && currentTime <= clipEnd) {
				const inTransition = i < clips.length - 1 && currentTime >= clipEnd - transition;
				return {
					clip,
					index: i,
					clipStart,
					clipEnd,
					clipProgress: Math.max(0, Math.min(1, (currentTime - clipStart) / clip.durationSeconds)),
					inTransition,
					transition: clip.transitionToNext,
					nextClip: inTransition ? clips[i + 1] : null
				};
			}
			timeCursor += clip.durationSeconds - transition;
		}
		return clips.length > 0
			? {
					clip: clips[clips.length - 1],
					index: clips.length - 1,
					clipStart: timeCursor,
					clipEnd: timeCursor + clips[clips.length - 1].durationSeconds,
					clipProgress: 1,
					inTransition: false,
					transition: undefined,
					nextClip: null
				}
			: null;
	});

	const selectedClip = $derived(clips.find((c) => c.id === selectedClipId) ?? clips[0]);
	let currentSourcePath = $derived(activeClip?.clip.filePath ?? '');
	$effect(() => {
		void currentSourcePath;
		playbackGeneration++;
		videoError = false;
		playbackError = '';
	});
	$effect(() => {
		if (!isPlaying && videoEl && activeClip && !videoError) {
			const target = activeClip.clipProgress * activeClip.clip.durationSeconds;
			if (Number.isFinite(target) && Math.abs(videoEl.currentTime - target) > 0.1)
				videoEl.currentTime = target;
		}
	});

	function showToast(msg: string): void {
		flowToastMessage = msg;
		if (flowToastTimer) clearTimeout(flowToastTimer);
		flowToastTimer = setTimeout(() => {
			flowToastMessage = '';
		}, 3500);
	}

	function formatTime(seconds: number): string {
		const mins = Math.floor(seconds / 60);
		const secs = Math.floor(seconds % 60);
		const ms = Math.floor((seconds % 1) * 100);
		return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${ms.toString().padStart(2, '0')}`;
	}

	function togglePlay(): void {
		if (isPlaying) {
			pause();
		} else {
			play();
		}
	}

	async function play(): Promise<void> {
		if (!clips.length) return;
		if (videoError || !videoEl) {
			failPlayback('Source unavailable. Reload the preview or check the local source file.');
			return;
		}
		if (currentTime >= totalDuration) currentTime = 0;
		const generation = ++playbackGeneration;
		const source = videoEl;
		try {
			await source.play();
			if (generation !== playbackGeneration || source !== videoEl) return;
			playbackError = '';
			isPlaying = true;
			lastTime = performance.now();
			tick();
		} catch {
			if (generation === playbackGeneration && source === videoEl)
				failPlayback('Playback could not start. Reload the preview, then try Play again.');
		}
	}

	function pause(): void {
		playbackGeneration++;
		isPlaying = false;
		if (animationFrameId !== null) {
			cancelAnimationFrame(animationFrameId);
			animationFrameId = null;
		}
		if (videoEl) {
			videoEl.pause();
		}
	}

	function tick(): void {
		if (!isPlaying) return;
		const now = performance.now();
		const delta = (now - lastTime) / 1000;
		lastTime = now;
		currentTime += delta * playbackSpeed;
		if (currentTime >= totalDuration) {
			currentTime = totalDuration;
			pause();
			return;
		}
		animationFrameId = requestAnimationFrame(tick);
	}

	function seek(e: MouseEvent): void {
		const target = e.currentTarget as HTMLElement;
		const rect = target.getBoundingClientRect();
		const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
		currentTime = ratio * totalDuration;
		if (videoEl && activeClip) {
			videoEl.currentTime = activeClip.clipProgress * activeClip.clip.durationSeconds;
		}
	}

	/** The operator is typing (or in a rich field) — never steal their keys. */
	function isTypingTarget(target: EventTarget | null): boolean {
		if (!(target instanceof HTMLElement)) return false;
		if (
			target instanceof HTMLInputElement ||
			target instanceof HTMLTextAreaElement ||
			target instanceof HTMLSelectElement
		) {
			return true;
		}
		if (target.isContentEditable) return true;
		return target.closest('[contenteditable="true"], [role="textbox"]') !== null;
	}

	function handleTimelineKey(e: KeyboardEvent): void {
		if (e.defaultPrevented || exportDialogOpen || masterScreeningOpen) return;
		// Host and OS chords are never editor commands. Without this guard ⌘R
		// reloads AND fires a master render, and ⌘S/⌘C/⌘D mutate editor state.
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		if (isTypingTarget(e.target)) return;

		const focused = e.target instanceof HTMLElement ? e.target : null;
		const onInteractiveControl =
			focused?.closest('button, a[href], [role="button"], [role="tab"]') ?? null;
		if (onInteractiveControl) return;

		if (e.key === ' ' || e.code === 'Space') {
			// Space activates a focused control natively; hijacking it makes the
			// keyboard unusable for any operator who tabs to a button.
			if (onInteractiveControl) return;
			e.preventDefault();
			togglePlay();
		} else if (e.key === 'ArrowRight') {
			e.preventDefault();
			currentTime = Math.min(totalDuration, currentTime + (e.shiftKey ? 5 : 1));
		} else if (e.key === 'ArrowLeft') {
			e.preventDefault();
			currentTime = Math.max(0, currentTime - (e.shiftKey ? 5 : 1));
		} else if (e.key === 'g' || e.key === 'G') {
			showSafeAreas = !showSafeAreas;
			showToast(`Safe area guides: ${showSafeAreas ? 'ON' : 'OFF'}`);
		} else if (e.key === 'v' || e.key === 'V') {
			handleAgentAction({ type: 'toggle_vignette' });
		} else if (e.key === 'c' || e.key === 'C') {
			isCopilotOpen = !isCopilotOpen;
			showToast(`Director Co-Pilot drawer: ${isCopilotOpen ? 'OPEN' : 'CLOSED'}`);
		} else if (e.key === 's' || e.key === 'S') {
			showVerticalGuide = !showVerticalGuide;
			showToast(`9:16 Shorts crop guide: ${showVerticalGuide ? 'ON' : 'OFF'}`);
		} else if (e.key === 'd' || e.key === 'D') {
			autoDucking = !autoDucking;
			showToast(
				`Voiceover auto-ducking preview: ${autoDucking ? 'ON' : 'OFF'}. Final Review owns the render audio values.`
			);
		} else if (e.key === 'r' || e.key === 'R') {
			showToast('Export requires an explicit operator review; no keyboard-triggered render.');
		} else if (e.key >= '1' && e.key <= '5') {
			// Bare digits only — Alt+1..5 belong to the workstation station nav.
			const idx = parseInt(e.key, 10) - 1;
			if (idx < clips.length) {
				jumpToClip(idx);
			}
		}
	}

	function jumpToClip(idx: number): void {
		selectedClipId = clips[idx].id;
		let t = 0;
		for (let j = 0; j < idx; j++) {
			t += clips[j].durationSeconds - (clips[j].transitionToNext?.durationSeconds ?? 0);
		}
		currentTime = t;
		showToast(`Jumped to Segment ${idx + 1}: "${clips[idx].title}"`);
	}

	// 1-Button iPod Smart Mix Engine
	function applySmartMix(mode: SmartMixMode): void {
		if (loadedDraft) {
			showToast(
				'Compilation draft protected: full-length sources and existing branding are preserved. Edit timing or transitions explicitly.'
			);
			return;
		}
		activeSmartMode = mode;
		if (mode === 'broadcast-prime') {
			clips = clips.map((c, i) => ({
				...c,
				durationSeconds: 8.0,
				handleColor: i % 2 === 0 ? CONTENT_COLOR_WHITE : CONTENT_HANDLE_BLUE,
				isPremiere: i === 2,
				transitionToNext:
					i < clips.length - 1
						? {
								type: (
									[
										'dissolve',
										'smoothleft',
										'circlecrop',
										'radial'
									] as MediaCompilationTransitionType[]
								)[i % 4],
								durationSeconds: 0.75
							}
						: undefined
			}));
			stationBugPosition = 'top-right';
			showVignette = false;
			autoDucking = true;
			loudnessNormalize = true;
			showToast('⚡ Applied "Broadcast Prime" 1-Button Mix: 8s cuts and dynamic transitions');
		} else if (mode === 'fast-teaser') {
			clips = clips.map((c, i) => ({
				...c,
				durationSeconds: 5.5,
				handleColor: CONTENT_HANDLE_BLUE,
				isPremiere: i === 0 || i === 2,
				transitionToNext:
					i < clips.length - 1
						? {
								type: (
									[
										'wipeleft',
										'smoothleft',
										'circleopen',
										'fade'
									] as MediaCompilationTransitionType[]
								)[i % 4],
								durationSeconds: 0.6
							}
						: undefined
			}));
			stationBugPosition = 'top-right';
			showVignette = true;
			autoDucking = true;
			loudnessNormalize = true;
			showToast('⚡ Applied "Fast-Cut Teaser" 1-Button Mix: 5.5s high-energy cuts');
		} else if (mode === 'ambient-flow') {
			clips = clips.map((c, i) => ({
				...c,
				durationSeconds: 12.0,
				handleColor: CONTENT_HANDLE_MUTED,
				isPremiere: false,
				transitionToNext:
					i < clips.length - 1
						? {
								type: 'dissolve' as MediaCompilationTransitionType,
								durationSeconds: 1.0
							}
						: undefined
			}));
			stationBugPosition = 'top-right';
			showVignette = true;
			autoDucking = false;
			loudnessNormalize = true;
			showToast(
				'⚡ Applied "Ambient Flow" 1-Button Mix: 12s cuts, smooth crossfades and a preview vignette'
			);
		} else if (mode === 'premiere-showcase') {
			clips = clips.map((c, i) => ({
				...c,
				durationSeconds: 8.0,
				handleColor: CONTENT_HANDLE_WARN,
				isPremiere: true,
				transitionToNext:
					i < clips.length - 1
						? {
								type: (
									['circlecrop', 'smoothleft', 'radial', 'fade'] as MediaCompilationTransitionType[]
								)[i % 4],
								durationSeconds: 0.75
							}
						: undefined
			}));
			stationBugPosition = 'top-left';
			showVignette = true;
			autoDucking = true;
			loudnessNormalize = true;
			showToast(
				'⚡ Applied "Premiere Showcase" 1-Button Mix: World Premiere badges and creator styling'
			);
		}
		currentTime = 0;
	}

	// Tactile Direct Manipulation: Reorder Clips
	function moveClip(index: number, direction: 'left' | 'right'): void {
		const targetIndex = direction === 'left' ? index - 1 : index + 1;
		if (targetIndex < 0 || targetIndex >= clips.length) return;
		const nextClips = [...clips];
		const temp = nextClips[index];
		nextClips[index] = nextClips[targetIndex];
		nextClips[targetIndex] = temp;

		// Re-anchor transitions so last clip has none and others have valid transitions
		clips = nextClips.map((c, idx) => {
			if (idx === nextClips.length - 1) {
				return { ...c, transitionToNext: undefined };
			}
			return {
				...c,
				transitionToNext: c.transitionToNext ?? { type: 'dissolve', durationSeconds: 0.75 }
			};
		});
		showToast(`Reordered: "${temp.title}" moved ${direction}`);
	}

	// Shuffle Flow
	function shuffleClips(): void {
		const shuffled = [...clips];
		for (let i = shuffled.length - 1; i > 0; i--) {
			const j = Math.floor(Math.random() * (i + 1));
			[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
		}
		clips = shuffled.map((c, idx) => {
			if (idx === shuffled.length - 1) {
				return { ...c, transitionToNext: undefined };
			}
			return {
				...c,
				transitionToNext: c.transitionToNext ?? { type: 'smoothleft', durationSeconds: 0.75 }
			};
		});
		currentTime = 0;
		showToast('🎲 Shuffled sequence order with smart tempo transitions');
	}

	// Auto-Choreograph Transitions
	function autoChoreograph(): void {
		const palette: MediaCompilationTransitionType[] = [
			'dissolve',
			'circlecrop',
			'smoothleft',
			'radial',
			'fade',
			'wipeleft',
			'circleopen'
		];
		clips = clips.map((c, i) => {
			if (i === clips.length - 1) return { ...c, transitionToNext: undefined };
			return {
				...c,
				transitionToNext: {
					type: palette[i % palette.length],
					durationSeconds: 0.75
				}
			};
		});
		showToast('✨ Auto-choreographed dynamic broadcast transitions across all cut points');
	}

	// Cycle Transition at Cut Boundary
	function cycleTransition(index: number): void {
		if (index >= clips.length - 1) return;
		const currentType = clips[index].transitionToNext?.type ?? 'dissolve';
		const curIdx = MEDIA_COMPILATION_TRANSITIONS.indexOf(currentType);
		const nextType =
			MEDIA_COMPILATION_TRANSITIONS[(curIdx + 1) % MEDIA_COMPILATION_TRANSITIONS.length];
		clips[index].transitionToNext = {
			type: nextType,
			durationSeconds: clips[index].transitionToNext?.durationSeconds ?? 0.75
		};
		showToast(`Transition ${index + 1} ➔ ${index + 2}: Swapped to "${nextType}"`);
	}

	/**
	 * Move the operator to the station that owns a job. The compilation canvas
	 * cannot itself compute split sheets, rebalance producers or queue
	 * downloads, so it hands off rather than reporting success it did not earn.
	 */
	function navigateToStation(target: string, message: string, options?: { tab?: string }): void {
		if (target === 'compilation') {
			showToast('Compilation workspace is already open.');
			return;
		}
		if (draftDirty && !window.confirm('Leave with unsaved draft edits?')) return;
		if (onNavigateStation) {
			onNavigateStation(target, options);
		} else {
			const query = `station=${encodeURIComponent(target)}${
				options?.tab ? `&tab=${encodeURIComponent(options.tab)}` : ''
			}`;
			void goto(resolve(`/?${query}` as '/'));
		}
		showToast(message);
	}

	function handleAgentAction(action: { type: string; payload?: Record<string, unknown> }): void {
		if (
			loadedDraft &&
			['update_branding', 'toggle_vignette', 'toggle_premiere_badge'].includes(action.type)
		) {
			showToast(
				'Source branding is preserved. Logo, vignette and premiere-label edits are not applied to saved weekly sources. Use AIMVS finishing for source changes.'
			);
			return;
		}
		if (action.type === 'list_compilation_drafts') {
			refreshDraftList()
				.then(() => showToast(`${draftList.length} saved drafts available in the draft selector.`))
				.catch((error) => {
					draftError = String(error);
				});
		} else if (action.type === 'load_compilation_draft') {
			const index = Number(action.payload?.draftIndex ?? 0);
			if (draftList[index]) void loadDraft(draftList[index].projectId);
			else showToast('Requested saved draft is unavailable. Use the draft selector.');
		} else if (action.type === 'save_compilation_draft') {
			void saveDraft();
		} else if (action.type === 'request_export_review') {
			if (loadedDraft) {
				setFinalReviewOpen(true);
				showToast('Final review opened. Operator and Curator Final Sign-off are required.');
			} else {
				showToast('Final export remains operator-owned. Load a saved draft first.');
			}
		} else if (action.type === 'apply_smart_mix' && action.payload?.mode) {
			applySmartMix(action.payload.mode as SmartMixMode);
		} else if (action.type === 'shuffle_clips') {
			shuffleClips();
		} else if (action.type === 'auto_choreograph') {
			autoChoreograph();
		} else if (action.type === 'set_transition' && action.payload?.transitionType) {
			const t = action.payload.transitionType as MediaCompilationTransitionType;
			const dur = (action.payload?.durationSeconds as number) ?? 0.75;
			clips = clips.map((c, i) =>
				i < clips.length - 1 ? { ...c, transitionToNext: { type: t, durationSeconds: dur } } : c
			);
			showToast(`Set all transitions to "${t}" (${dur}s)`);
		} else if (action.type === 'set_audio_ducking') {
			if (action.payload?.autoDucking !== undefined)
				autoDucking = Boolean(action.payload.autoDucking);
			showToast(
				`Audio ducking preview: ${autoDucking ? 'ON' : 'OFF'}. Final Review owns the render audio values.`
			);
		} else if (action.type === 'set_loudness_normalize') {
			if (action.payload?.enabled !== undefined)
				loudnessNormalize = Boolean(action.payload.enabled);
			showToast(
				`Loudness normalization preview: ${loudnessNormalize ? 'ON' : 'OFF'}. The Final Review target LUFS owns the render value.`
			);
		} else if (action.type === 'select_clip' && typeof action.payload?.clipIndex === 'number') {
			const idx = action.payload.clipIndex as number;
			if (idx >= 0 && idx < clips.length) {
				jumpToClip(idx);
				selectedClipId = clips[idx].id;
				activeLayer = 'V3';
				showToast(`Selected clip ${idx + 1}: "${clips[idx].title}"`);
			}
		} else if (action.type === 'toggle_vertical_guide') {
			showVerticalGuide = !showVerticalGuide;
			showToast(`9:16 Vertical crop guide: ${showVerticalGuide ? 'ON' : 'OFF'}`);
		} else if (action.type === 'playback_play') {
			play();
			showToast('▶ Playback started');
		} else if (action.type === 'playback_pause') {
			pause();
			showToast('⏸ Playback paused');
		} else if (action.type === 'playback_seek' && typeof action.payload?.time === 'number') {
			currentTime = action.payload.time as number;
			showToast(`Seek to ${formatTime(currentTime)}`);
		} else if (action.type === 'update_branding') {
			if (action.payload?.position)
				stationBugPosition = action.payload.position === 'top-left' ? 'top-left' : 'top-right';
			showToast(
				`Station bug position: ${stationBugPosition}. Color is fixed by the bundled coral asset.`
			);
		} else if (action.type === 'toggle_vignette') {
			showVignette = !showVignette;
			showToast(`Bottom vignette: ${showVignette ? 'ON' : 'OFF'}`);
		} else if (action.type === 'toggle_safe_areas') {
			showSafeAreas = !showSafeAreas;
			showToast(`Safe area guides: ${showSafeAreas ? 'ON' : 'OFF'}`);
		} else if (action.type === 'set_aspect_ratio') {
			if (action.payload?.aspect === '9:16') {
				showVerticalGuide = true;
			} else {
				showVerticalGuide = false;
			}
			showToast(
				`Aspect ratio preview guide set to ${action.payload?.aspect || '16:9'}. Preview only; Final Review owns the render values.`
			);
		} else if (action.type === 'toggle_premiere_badge') {
			clips = clips.map((c) => (c.id === selectedClipId ? { ...c, isPremiere: !c.isPremiere } : c));
			showToast(`Toggled Premiere badge for active clip`);
		} else if (action.type === 'playback_jump_start') {
			currentTime = 0;
			showToast('Rewound playhead to 00:00.00');
		} else if (action.type === 'playback_next_clip') {
			const curIdx = clips.findIndex((c) => c.id === selectedClipId);
			if (curIdx >= 0 && curIdx < clips.length - 1) {
				jumpToClip(curIdx + 1);
				selectedClipId = clips[curIdx + 1].id;
				showToast(`Jumped to clip ${curIdx + 2}: "${clips[curIdx + 1].title}"`);
			}
		} else if (action.type === 'playback_prev_clip') {
			const curIdx = clips.findIndex((c) => c.id === selectedClipId);
			if (curIdx > 0) {
				jumpToClip(curIdx - 1);
				selectedClipId = clips[curIdx - 1].id;
				showToast(`Jumped to clip ${curIdx}: "${clips[curIdx - 1].title}"`);
			}
		} else if (action.type === 'render_master') {
			if (action.payload?.encoder === 'prores') {
				encoderType = 'prores';
			} else if (action.payload?.encoder === 'software-h264') {
				encoderType = 'software-h264';
			} else {
				encoderType = 'mac-hardware-h264';
			}
			showToast(
				'No agent-triggered final export. The encoder request is a preview; Final Review owns the render values.'
			);
		} else if (action.type === 'navigate_station' && action.payload?.station) {
			const target = String(action.payload.station);
			const tab = typeof action.payload.tab === 'string' ? action.payload.tab : undefined;
			navigateToStation(
				target,
				`Opened station: ${target.toUpperCase()}${tab ? ` → ${tab}` : ''}`,
				tab ? { tab } : undefined
			);
		} else if (action.type === 'showrunner_one_click_package') {
			showToast(
				'1-Click Package is operator-owned: it cannot approve or export a compilation draft.'
			);
		} else if (action.type === 'showrunner_compute_splitsheet') {
			// The canvas cannot compute splits — hand off to the station that owns it
			// instead of reporting a result this component never produced.
			navigateToStation(
				'command',
				'Opening the Command station for split sheets; the canvas cannot compute them.',
				{ tab: 'splitsheets' }
			);
		} else if (action.type === 'showrunner_team_distribute') {
			navigateToStation(
				'command',
				'Opening the Command station for team workload; the canvas cannot assign work.',
				{ tab: 'team' }
			);
		} else if (action.type === 'showrunner_download_approved') {
			navigateToStation('downloads', 'Opening Downloads to queue the approved broadcast assets');
		} else {
			// Loud, never a silent no-op: an unrecognised action is a wiring gap.
			showToast(`Unsupported agent action: ${action.type}`);
		}
	}

	// Build Deterministic Plan
	function buildDeterministicPlan(): MediaCompilationRenderPlan {
		let cumulative = 0;
		const planSegments = clips.map((clip, index) => {
			const priorTransitionDuration =
				index === 0 ? 0 : (clips[index - 1].transitionToNext?.durationSeconds ?? 0);
			const start = index === 0 ? 0 : Math.max(0, cumulative - priorTransitionDuration);
			const end = start + clip.durationSeconds;
			cumulative = end;
			return {
				index,
				id: clip.id,
				title: clip.title,
				creatorDid: clip.creatorDid,
				filePath: clip.filePath,
				startTime: parseFloat(start.toFixed(3)),
				endTime: parseFloat(end.toFixed(3)),
				durationSeconds: clip.durationSeconds,
				...(clip.overlayPolicy === 'preserve-source'
					? {}
					: {
							label: {
								headline: clip.title,
								byline: `${clip.artist}\n${clip.handle}`,
								position: 'bottom-left' as const,
								isPremiere: clip.isPremiere
							}
						}),
				...(index < clips.length - 1 && clip.transitionToNext
					? { transitionToNext: clip.transitionToNext }
					: {})
			};
		});

		return {
			compilationId: `media-compilation-${Date.now().toString(16).padStart(32, '0')}`,
			projectId: projectId || 'explicit-demo',
			title: draftTitle || 'Demo compilation — not broadcast cleared',
			transitionType: 'circlecrop',
			transitionDurationSeconds: 0.75,
			totalDurationSeconds: parseFloat(totalDuration.toFixed(3)),
			encoder: encoderType,
			loudnessNormalize,
			...(loadedDraft
				? {}
				: {
						stationBug: {
							filePath: 'static/assets/ai-logo-coral.png',
							position: stationBugPosition,
							height: stationBugHeight
						}
					}),
			audioTracks: audioTracks
				.filter((t) => !t.muted && t.role === 'voiceover' && Boolean(t.filePath))
				.map((t) => ({
					id: t.id,
					filePath: t.filePath!,
					role: t.role,
					volume: t.volume,
					duckMusic: Boolean(autoDucking && t.duckMusic)
				})),
			segments: planSegments
		};
	}

	// Render Master Now via Native API
	async function triggerNativeRender(): Promise<void> {
		if (loadedDraft || !clips.length) {
			showToast(
				`Final export held: ${reviewHoldCount} ${
					reviewHoldCount === 1 ? 'clip has a hold' : 'clips have holds'
				}. No render started.`
			);
			return;
		}
		if (!window.confirm('Render this explicit demo? This is not a final compilation export.'))
			return;
		isRendering = true;
		renderProgress = 10;
		renderStage = 'Validating 1920x1080 24fps compilation plan...';
		renderError = '';
		renderResult = null;

		try {
			const plan = buildDeterministicPlan();
			renderProgress = 25;
			renderStage = 'Waiting for the requested encoder...';

			// Call local compilation render API
			const response = await fetch('/api/compilation/render', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(plan)
			});

			renderProgress = 60;
			renderStage = 'Assembling multi-input xfade & acrossfade filter graph...';

			const data = await response.json();
			if (!response.ok || !data.ok) {
				throw new Error(data.error || 'Compilation render failed');
			}

			renderProgress = 95;
			renderStage = 'Verifying cryptographic SHA-256 artifact digest...';

			renderResult = data;
			renderProgress = 100;
			renderStage = 'Demo render complete — not a master wheel';
			showToast('Demo render returned successfully. Inspect the artifact evidence.');
		} catch (err) {
			renderError = err instanceof Error ? err.message : String(err);
			renderStage = 'Render failed';
			showToast(`Render error: ${renderError}`);
		} finally {
			isRendering = false;
		}
	}

	function openExportDialog(): void {
		const plan = buildDeterministicPlan();
		exportedPlanJson = JSON.stringify(plan, null, 2);
		exportDialogOpen = true;
	}

	async function loadWeeklyMasters(): Promise<void> {
		try {
			const res = await fetch('/api/compilation/render');
			if (res.ok) {
				const data = (await res.json()) as { ok?: boolean; compilations?: WeeklyMasterItem[] };
				if (Array.isArray(data.compilations) && data.compilations.length > 0) {
					weeklyMasters = data.compilations;
				}
			}
		} catch {
			// graceful offline
		}
	}

	function openMasterScreening(master: WeeklyMasterItem): void {
		selectedMaster = master;
		masterScreeningOpen = true;
	}

	function loadMasterIntoTimeline(master: WeeklyMasterItem): void {
		renderResult = {
			ok: true,
			compilationId: master.id,
			outputPath: master.outputPath,
			sha256: master.sha256,
			byteLength: master.byteLength,
			totalDurationSeconds: master.durationSeconds
		};
		renderStage = `Showing archived master evidence (${master.sha256.slice(0, 12)}…)`;
		showToast(
			`Showing ${master.title} evidence in the render banner. Timeline sources are unchanged.`
		);
	}

	onMount(() => {
		window.addEventListener('keydown', handleTimelineKey);
		window.addEventListener('beforeunload', warnUnsaved);
		demoMode = new URL(window.location.href).searchParams.get('demo') === '1';
		if (demoMode) {
			clips = DEFAULT_CLIPS;
			audioTracks = DEFAULT_AUDIO_TRACKS;
			selectedClipId = clips[0].id;
			loadWeeklyMasters();
		} else {
			refreshDraftList()
				.then(() => {
					const id =
						new URL(window.location.href).searchParams.get('projectId') ?? draftList[0]?.projectId;
					if (id) return loadDraft(id);
				})
				.catch((error) => {
					draftError = error instanceof Error ? error.message : String(error);
				});
		}
	});

	onDestroy(() => {
		pause();
		if (flowToastTimer) clearTimeout(flowToastTimer);
		if (typeof window !== 'undefined') window.removeEventListener('keydown', handleTimelineKey);
		if (typeof window !== 'undefined') window.removeEventListener('beforeunload', warnUnsaved);
	});
</script>

<div class="compilation-studio">
	{#if embedded}<h1 class="sr-only">Compilation workstation</h1>{/if}

	<!-- Flow Toast Notification -->
	{#if flowToastMessage}
		<div class="flow-toast" role="status">
			<span>{flowToastMessage}</span>
		</div>
	{/if}

	<!-- Top Bar -->
	<header class="studio-header" class:embedded>
		<CompilationDraftControls
			{draftList}
			{projectId}
			{draftBusy}
			{loadedDraft}
			bind:draftTitle
			{draftDirty}
			{draftRevision}
			{draftSha256}
			{draftError}
			{draftListState}
			clipCount={clips.length}
			totalDurationLabel={formatTime(totalDuration)}
			{reviewHoldCount}
			onLoadDraft={loadDraft}
			onSaveDraft={saveDraft}
			onReload={() => loadDraft(projectId)}
			onRetryDraftList={retryDraftList}
			onOpenExport={openExportDialog}
		/>
		{#if !embedded}
			<CompilationTitleGroup />
		{/if}

		<!-- 1-Button iPod Smart Mix Bar -->
		{#if !loadedDraft && clips.length > 0}
			<CompilationSmartMixBar
				{activeSmartMode}
				onApply={applySmartMix}
				onShuffle={shuffleClips}
				onAutoChoreograph={autoChoreograph}
			/>
		{/if}

		{#if weeklyMasters.length > 0}
			<CompilationWeeklyMasters
				masters={weeklyMasters}
				{selectedMaster}
				onOpen={openMasterScreening}
			/>
		{/if}

		<CompilationHeaderStatus
			currentTimeLabel={formatTime(currentTime)}
			totalDurationLabel={formatTime(totalDuration)}
			{isCopilotOpen}
			{isRendering}
			loadedDraft={Boolean(loadedDraft)}
			hasTimeline={clips.length > 0}
			onToggleCopilot={() => (isCopilotOpen = !isCopilotOpen)}
			onPrimaryAction={() => (loadedDraft ? setFinalReviewOpen(true) : triggerNativeRender())}
			onOpenExport={openExportDialog}
		/>
	</header>

	<!-- Main Workspace Grid -->
	<div
		class="studio-body"
		class:with-copilot={isCopilotOpen && !emptyState}
		class:empty={emptyState}
	>
		<!-- Left: Monitor & Preview -->
		<section class="monitor-section">
			{#if loadingDraftList}
				<p class="empty-copy" role="status">Loading the compilation draft list…</p>
			{:else if emptyState}
				<div class="empty-compilation" role="region" aria-label="No compilation draft">
					<h2>No compilation draft exists</h2>
					<p>
						Drafts are created by the weekly Showrunner batch or the
						<code>media_compilation_draft_save</code> MCP tool.
					</p>
					{#if draftListState === 'error'}
						<p class="empty-error" role="alert">
							The saved-draft list could not be loaded{draftListError ? `: ${draftListError}` : '.'}
						</p>
					{/if}
					<Button
						variant="secondary"
						onclick={retryDraftList}
						disabled={draftListState === 'loading'}
					>
						{draftListState === 'loading' ? 'Retrying…' : 'Retry draft list'}
					</Button>
				</div>
			{:else}
				<div class="monitor-wrapper">
					<!-- Monitor Screen with Interactive Layers -->
					<div
						class="monitor-screen"
						style="background-color: {activeClip?.clip.color ?? 'var(--color-surface-bg)'};"
						onclick={togglePlay}
						role="button"
						tabindex="0"
						aria-label="Click to play or pause video monitor"
						onkeydown={(e) => {
							if (e.key === 'Enter' || e.key === ' ') {
								e.preventDefault();
								togglePlay();
							}
						}}
					>
						<!-- Video Player or Simulation Plane -->
						<div class="video-plane">
							{#if activeClip?.clip.filePath}
								{#key activeClip.clip.filePath}
									<video
										bind:this={videoEl}
										src="/api/compilation/stream?path={encodeURIComponent(
											activeClip.clip.filePath
										)}"
										class="embedded-video"
										preload="auto"
										muted={audioTracks.find((t) => t.id === 'a1-master')?.muted}
										onerror={() => {
											videoError = true;
											failPlayback(
												'Source unavailable. Check the local source file, then reload the preview.'
											);
										}}
										onloadedmetadata={() => {
											if (!videoEl || !activeClip) return;
											videoEl.currentTime =
												activeClip.clipProgress * activeClip.clip.durationSeconds;
											const generation = playbackGeneration;
											const source = videoEl;
											if (isPlaying)
												void videoEl.play().catch(() => {
													if (generation === playbackGeneration && source === videoEl)
														failPlayback(
															'Next source could not start. Reload the preview, then try Play again.'
														);
												});
										}}
									>
										<track kind="captions" />
									</video>
								{/key}
							{/if}

							<!-- Ambient Flow Backdrop (Visible when video paused or transparent) -->
							<div
								class="ambient-glow"
								style="background: radial-gradient(circle at center, {activeClip?.clip.color ??
									'var(--color-accent-interactive)'} 0%, transparent 70%);"
							></div>
							{#if !loadedDraft}<div class="video-meta-center">
									<span class="clip-counter"
										>SEGMENT {(activeClip?.index ?? 0) + 1} OF {clips.length}</span
									>
									<h2 class="preview-clip-title">{activeClip?.clip.title ?? 'No clip selected'}</h2>
									<p class="preview-clip-artist">{activeClip?.clip.artist ?? ''}</p>
								</div>{/if}
						</div>

						<CompilationMonitorOverlays
							{activeClip}
							loadedDraft={Boolean(loadedDraft)}
							{showVignette}
							{showSafeAreas}
							{showVerticalGuide}
							bind:stationBugPosition
							onSelectLayer={(layer) => (activeLayer = layer)}
							onToast={showToast}
						/>
					</div>
					{#if playbackError}<div class="source-error" role="alert">
							<p>{playbackError}</p>
							<Button variant="secondary" size="sm" onclick={reloadPreview}>Reload preview</Button>
						</div>{/if}

					<CompilationTransportBar
						bind:currentTime
						{totalDuration}
						{isPlaying}
						bind:showSafeAreas
						bind:showVerticalGuide
						bind:showVignette
						bind:autoDucking
						onTogglePlay={togglePlay}
					/>

					<CompilationRenderBanner
						{isRendering}
						{renderStage}
						{renderProgress}
						{renderResult}
						{renderError}
						onCopyPath={() => {
							const uri = renderResult?.artifactUri ?? renderResult?.outputPath;
							if (!uri) {
								showToast('No artifact path is available to copy.');
								return;
							}
							void navigator.clipboard.writeText(uri);
							showToast('Copied demo render artifact path');
						}}
					/>
				</div>
			{/if}
		</section>

		{#if !emptyState}
			<!-- Right: Layer & Style Inspector -->
			<aside class="inspector-section">
				<h2 class="sr-only">Clip inspector</h2>
				<CompilationInspectorTabs bind:activeLayer />

				<div class="inspector-content">
					{#if activeLayer === 'V3' && selectedClip}
						<CompilationInspectorCredits clip={selectedClip} loadedDraft={Boolean(loadedDraft)} />
					{:else if activeLayer === 'V4'}
						<CompilationInspectorBranding
							loadedDraft={Boolean(loadedDraft)}
							bind:stationBugPosition
							bind:stationBugHeight
						/>
					{:else if activeLayer === 'A2'}
						<CompilationInspectorAudio
							bind:autoDucking
							bind:duckingAmountDb
							bind:loudnessNormalize
						/>
					{:else if activeLayer === 'V1'}
						<CompilationInspectorOutput bind:encoderType />
					{/if}
				</div>
			</aside>
		{/if}

		<!-- Right Drawer: Integrated Native AI Director & Flow Co-Pilot (ABI Chat SDK) -->
		{#if isCopilotOpen && !emptyState}
			<AgentStudioCoPilot
				isOpen={isCopilotOpen}
				onClose={() => (isCopilotOpen = false)}
				onAction={handleAgentAction}
				canvasState={{
					activeSmartMode,
					stationBugPosition,
					showVignette,
					showSafeAreas,
					showVerticalGuide,
					autoDucking,
					loudnessNormalize,
					duckingAmountDb,
					clipCount: clips.length,
					totalDuration,
					currentTime,
					isPlaying,
					encoderType,
					projectId,
					draftTitle,
					draftRevision,
					draftSha256,
					draftDirty,
					reviewHoldCount
				}}
			/>
		{/if}
	</div>

	<!-- Bottom: Multi-Track NLE Timeline -->
	{#if !emptyState}
		<section class="timeline-section" aria-label="Non-linear timeline">
			<CompilationTimelineRuler bind:currentTime {totalDuration} onSeek={seek} {formatTime} />

			<CompilationTimelineTracks
				{clips}
				bind:selectedClipId
				onSelectLayer={(layer) => (activeLayer = layer)}
				loadedDraft={Boolean(loadedDraft)}
				{totalDuration}
				{stationBugPosition}
				audioTracksCount={audioTracks.length}
				onJumpToClip={jumpToClip}
				onMoveClip={moveClip}
				onCycleTransition={cycleTransition}
			/>
		</section>
	{/if}

	{#if exportDialogOpen}
		<CompilationExportDialog
			{exportedPlanJson}
			onClose={() => (exportDialogOpen = false)}
			onToast={showToast}
		/>
	{/if}

	{#if masterScreeningOpen && selectedMaster}
		<CompilationMasterDialog
			master={selectedMaster}
			onClose={() => (masterScreeningOpen = false)}
			onToast={showToast}
			onLoadInto={(m) => {
				loadMasterIntoTimeline(m);
				masterScreeningOpen = false;
			}}
		/>
	{/if}

	{#if loadedDraft && reviewDraft}
		{#key `${projectId}:${finalReviewMountKey}:${finalReviewOpen}`}
			<FinalReviewModal
				open={finalReviewOpen}
				draft={reviewDraft}
				{projectId}
				revision={draftRevision}
				{finalReview}
				busy={draftBusy}
				onClose={() => setFinalReviewOpen(false)}
				onApplyClips={(next) => {
					clips = next as unknown as CompilationClip[];
				}}
				onSave={saveFinalReview}
				onFinalize={finalizeFinalReview}
			/>
		{/key}
	{/if}
</div>

<style>
	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}

	.source-error {
		padding: 0.5rem 0.75rem;
		background: var(--color-status-danger-soft);
		border: 1px solid var(--color-status-danger-border);
		color: var(--color-status-danger);
		font-size: var(--text-sm);
	}
	.source-error p {
		margin: 0 0 0.5rem;
	}
	.compilation-studio {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		font-family: var(--font-sans);
		overflow: auto;
		position: relative;
	}

	.flow-toast {
		position: absolute;
		top: 60px;
		left: 50%;
		transform: translateX(-50%);
		background: rgba(15, 23, 42, 0.95);
		border: 1px solid var(--color-accent-interactive);
		color: var(--color-text-primary);
		padding: 8px 18px;
		border-radius: 24px;
		font-size: 0.85rem;
		font-weight: 600;
		display: flex;
		align-items: center;
		gap: 8px;
		z-index: 50;
		box-shadow: 0 8px 24px rgba(56, 189, 248, 0.3);
		backdrop-filter: blur(8px);
		animation: toastSlide 0.25s ease-out;
	}

	@keyframes toastSlide {
		from {
			opacity: 0;
			transform: translate(-50%, -10px);
		}
		to {
			opacity: 1;
			transform: translate(-50%, 0);
		}
	}

	.studio-header {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: center;
		padding: 10px 18px;
		background: var(--color-surface-inset);
		border-bottom: 1px solid var(--color-surface-overlay);
		gap: 16px;
		flex-shrink: 0;
	}

	.studio-header.embedded {
		padding: 6px 16px;
		background: var(--color-surface-sunken);
		border-bottom: 1px solid var(--color-surface-raised);
	}

	/* Station nav chrome lives in src/app.css — one definition, every station. */

	.studio-body {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 340px;
		grid-template-rows: minmax(0, 1fr);
		flex: 1;
		min-height: 480px;
		border-bottom: 1px solid var(--color-surface-overlay);
		transition: grid-template-columns 0.2s ease;
	}

	.studio-body.with-copilot {
		grid-template-columns: minmax(0, 1fr) 300px 380px;
	}

	.studio-body.empty {
		grid-template-columns: minmax(0, 1fr);
		align-items: center;
		justify-items: center;
	}

	.monitor-section {
		display: flex;
		flex-direction: column;
		background: var(--color-surface-bg);
		padding: 14px;
		justify-content: center;
		align-items: center;
		overflow: hidden;
		min-width: 0;
		min-height: 0;
	}

	.monitor-wrapper {
		width: 100%;
		max-width: 960px;
		display: flex;
		flex-direction: column;
		gap: 10px;
		height: 100%;
		max-height: 100%;
		min-height: 0;
	}

	.empty-compilation {
		display: grid;
		gap: 0.6rem;
		justify-items: start;
		max-width: 44rem;
		padding: 1.25rem;
		border: 1px dashed var(--color-border-strong);
		border-radius: var(--radius-lg);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
	}
	.empty-compilation h2 {
		margin: 0;
		font-size: var(--text-xl);
		color: var(--color-text-primary);
	}
	.empty-compilation p {
		margin: 0;
		font-size: var(--text-sm);
	}
	.empty-compilation code {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
	}
	.empty-error {
		color: var(--color-status-danger);
	}
	.empty-copy {
		margin: 0;
		color: var(--color-text-muted);
		font-size: var(--text-sm);
	}

	.monitor-screen {
		position: relative;
		aspect-ratio: 16 / 9;
		width: 100%;
		border-radius: 8px;
		overflow: hidden;
		box-shadow: 0 12px 30px rgba(0, 0, 0, 0.8);
		border: 1px solid var(--color-surface-overlay);
		user-select: none;
		cursor: pointer;
		flex: 1;
		min-height: 0;
	}

	.video-plane {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.embedded-video {
		width: 100%;
		height: 100%;
		object-fit: contain;
		position: absolute;
		inset: 0;
		z-index: 1;
	}

	.ambient-glow {
		position: absolute;
		inset: -20%;
		opacity: 0.25;
		filter: blur(40px);
	}

	.video-meta-center {
		z-index: 2;
		text-align: center;
		padding: 20px;
		pointer-events: none;
	}

	.clip-counter {
		font-family: var(--font-mono);
		font-size: 0.75rem;
		color: var(--color-text-muted);
		letter-spacing: 0.1em;
	}

	.preview-clip-title {
		font-size: 1.7rem;
		font-weight: 700;
		color: var(--color-text-primary);
		margin: 4px 0;
		text-shadow: 0 2px 10px rgba(0, 0, 0, 0.7);
	}

	.preview-clip-artist {
		font-size: 1.05rem;
		color: var(--color-text-secondary);
		margin: 0;
	}

	/* Inspector Sidebar */
	.inspector-section {
		display: flex;
		flex-direction: column;
		background: var(--color-surface-inset);
		border-left: 1px solid var(--color-surface-overlay);
		min-width: 0;
		min-height: 0;
		overflow: hidden;
	}

	.inspector-content {
		padding: 16px;
		overflow-y: auto;
		flex: 1;
		min-height: 0;
	}
	.inspector-content :global(p) {
		margin: 0.5rem 0;
		font-size: var(--text-sm);
		line-height: var(--leading-normal);
		color: var(--color-text-secondary);
	}

	/* Shared inspector primitives — declared once, consumed by the inspector children. */
	.compilation-studio :global(.control-group) {
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.compilation-studio :global(.control-group h3) {
		font-size: 0.9rem;
		font-weight: 700;
		margin: 0;
		color: var(--color-text-primary);
	}

	.compilation-studio :global(.control-group h4) {
		font-size: 0.8rem;
		font-weight: 600;
		margin: 8px 0 4px;
		color: var(--color-text-secondary);
	}

	.compilation-studio :global(.control-group label) {
		display: flex;
		flex-direction: column;
		gap: 6px;
		font-size: 0.8rem;
		color: var(--color-text-muted);
	}

	.compilation-studio :global(.control-group input[type='text']),
	.compilation-studio :global(.control-group select) {
		background: var(--color-surface-card);
		border: 1px solid var(--color-surface-overlay);
		border-radius: 6px;
		color: var(--color-text-primary);
		padding: 8px 10px;
		font-size: 0.85rem;
		outline: none;
	}

	.compilation-studio :global(.control-group input[type='text']:focus),
	.compilation-studio :global(.control-group select:focus) {
		border-color: var(--color-accent-interactive);
	}

	.compilation-studio :global(.spec-card) {
		background: var(--color-surface-card);
		border: 1px solid var(--color-surface-overlay);
		border-radius: 6px;
		padding: 10px;
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 6px 12px;
		font-size: 0.75rem;
	}

	.compilation-studio :global(.spec-label) {
		color: var(--color-text-muted);
		font-weight: 600;
	}

	.compilation-studio :global(.spec-value) {
		color: var(--color-text-secondary);
		font-family: var(--font-mono);
	}

	/* Timeline Section */
	.timeline-section {
		height: 260px;
		flex-shrink: 0;
		background: var(--color-surface-inset);
		display: flex;
		flex-direction: column;
		position: relative;
		user-select: none;
	}

	/* Modal shell — shared by the export and master dialogs. */
	.compilation-studio :global(.modal-backdrop) {
		position: fixed;
		inset: 0;
		margin: auto;
		padding: 0;
		width: min(90vw, 960px);
		max-height: 90vh;
		border: 0;
		background: transparent;
		display: flex;
		align-items: center;
		justify-content: center;
		z-index: 100;
	}
	.compilation-studio :global(.modal-backdrop::backdrop) {
		background: var(--color-surface-bg);
		opacity: 0.85;
	}
	.compilation-studio :global(.transport-btn),
	.compilation-studio :global(.inspector-tabs button),
	.compilation-studio :global(.close-btn) {
		min-height: 44px;
		min-width: 44px;
	}

	.compilation-studio :global(.modal-card) {
		background: var(--color-surface-card);
		border: 1px solid var(--color-surface-overlay);
		border-radius: 10px;
		width: 90%;
		max-width: 640px;
		max-height: 85vh;
		display: flex;
		flex-direction: column;
		box-shadow: 0 20px 40px rgba(0, 0, 0, 0.8);
	}

	.compilation-studio :global(.modal-header) {
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 14px 18px;
		border-bottom: 1px solid var(--color-surface-overlay);
	}

	.compilation-studio :global(.modal-header h2) {
		font-size: 1rem;
		margin: 0;
		color: var(--color-text-primary);
	}

	.compilation-studio :global(.close-btn) {
		background: transparent;
		border: none;
		color: var(--color-text-muted);
		font-size: 1.1rem;
		cursor: pointer;
	}

	.compilation-studio :global(.modal-body) {
		padding: 16px 18px;
		overflow-y: auto;
		flex: 1;
	}

	.compilation-studio :global(.modal-footer) {
		display: flex;
		justify-content: flex-end;
		gap: 10px;
		padding: 12px 18px;
		border-top: 1px solid var(--color-surface-overlay);
	}

	@media (max-width: 1000px) {
		.studio-body,
		.studio-body.with-copilot {
			grid-template-columns: minmax(0, 1fr);
			grid-template-rows: 360px 360px;
			grid-auto-rows: 480px;
			flex: none;
		}
		.compilation-studio :global(.smart-mix-bar),
		.compilation-studio :global(.smart-modes),
		.compilation-studio :global(.header-status),
		.compilation-studio :global(.transport-bar),
		.compilation-studio :global(.transport-buttons),
		.compilation-studio :global(.transport-toggles) {
			flex-wrap: wrap;
			max-width: 100%;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.flow-toast {
			animation: none;
		}
		.studio-body {
			transition: none;
		}
	}
</style>
