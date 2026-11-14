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
	import { beforeNavigate } from '$app/navigation';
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
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import AgentStudioCoPilot from './AgentStudioCoPilot.svelte';
	import FinalReviewModal from './FinalReviewModal.svelte';
	import {
		MEDIA_COMPILATION_TRANSITIONS,
		type MediaCompilationRenderPlan
	} from '$lib/media/compilation';

	interface Props {
		onNavigateStation?: (station: string) => void;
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
	$effect(() => onDraftStateChange?.({ dirty: draftDirty, busy: draftBusy }));
	function installDraft(data: {
		draft: unknown;
		record: { projectId: string; revision: number; sha256: string };
	}): void {
		const draft = compilationDraftSchema.parse(data.draft);
		pause();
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
		window.history.replaceState(window.history.state, '', url);
		if (url.searchParams.get('finalReview') === '1') finalReviewOpen = true;
	}
	function setFinalReviewOpen(next: boolean): void {
		finalReviewOpen = next;
		const url = new URL(window.location.href);
		if (next) url.searchParams.set('finalReview', '1');
		else url.searchParams.delete('finalReview');
		window.history.replaceState(window.history.state, '', url);
	}
	async function refreshDraftList(): Promise<void> {
		const response = await fetch('/api/local/compilations');
		const data = await response.json();
		if (!response.ok || !data.ok) throw new Error(data.message ?? 'Saved drafts unavailable');
		draftList = data.drafts.sort((a: { title: string }, b: { title: string }) =>
			a.title.localeCompare(b.title)
		);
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
			showToast('Final wheel rendered. Playlist handoff is ready for Showrunner.');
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
	let stationBugColor = $state<'coral' | 'white'>('coral');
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
	function openModal(node: HTMLDialogElement): { destroy: () => void } {
		const previousFocus = document.activeElement;
		node.showModal();
		const containFocus = (event: KeyboardEvent): void => {
			if (event.key !== 'Tab') return;
			const controls = Array.from(
				node.querySelectorAll<HTMLElement>(
					'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]'
				)
			).filter((el) => el.getClientRects().length);
			const first = controls[0];
			const last = controls.at(-1);
			if (event.shiftKey && document.activeElement === first) {
				event.preventDefault();
				last?.focus();
			} else if (!event.shiftKey && document.activeElement === last) {
				event.preventDefault();
				first?.focus();
			}
		};
		node.addEventListener('keydown', containFocus);
		return {
			destroy: () => {
				node.removeEventListener('keydown', containFocus);
				node.close();
				if (previousFocus instanceof HTMLElement && previousFocus.isConnected)
					previousFocus.focus();
			}
		};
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
		outputPath: string;
		sha256: string;
		byteLength: number;
		totalDurationSeconds: number;
		encoder: string;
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
			showToast(`Voiceover auto-ducking: ${autoDucking ? `ON (${duckingAmountDb} dB)` : 'OFF'}`);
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
				'Weekly draft protected: full-length sources and existing branding are preserved. Edit timing or transitions explicitly.'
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
			stationBugColor = 'coral';
			stationBugPosition = 'top-right';
			showVignette = false;
			autoDucking = true;
			duckingAmountDb = -14;
			loudnessNormalize = true;
			showToast(
				'⚡ Applied "Broadcast Prime" 1-Button Mix: 8s cuts, dynamic transitions & coral bug'
			);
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
			stationBugColor = 'coral';
			stationBugPosition = 'top-right';
			showVignette = true;
			autoDucking = true;
			duckingAmountDb = -16;
			loudnessNormalize = true;
			showToast(
				'⚡ Applied "Fast-Cut Teaser" 1-Button Mix: 5.5s high-energy cuts & cyan typography'
			);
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
			stationBugColor = 'white';
			stationBugPosition = 'top-right';
			showVignette = true;
			autoDucking = false;
			loudnessNormalize = true;
			showToast(
				'⚡ Applied "Ambient Flow" 1-Button Mix: 12s cuts, smooth crossfades & soft vignette'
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
			stationBugColor = 'coral';
			stationBugPosition = 'top-left';
			showVignette = true;
			autoDucking = true;
			duckingAmountDb = -14;
			loudnessNormalize = true;
			showToast(
				'⚡ Applied "Premiere Showcase" 1-Button Mix: Gold badges & creator highlight styling'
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
	function navigateToStation(target: string, message: string): void {
		if (target === 'compilation') {
			showToast('Compilation workspace is already open.');
			return;
		}
		if (draftDirty && !window.confirm('Leave with unsaved draft edits?')) return;
		if (onNavigateStation) {
			onNavigateStation(target);
		} else {
			window.location.href = `/?station=${encodeURIComponent(target)}`;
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
				showToast('Final review opened. Operator and Curator sign-off are required.');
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
			if (typeof action.payload?.duckingAmountDb === 'number')
				duckingAmountDb = action.payload.duckingAmountDb;
			showToast(`Audio ducking: ${autoDucking ? 'ON' : 'OFF'} (${duckingAmountDb}dB)`);
		} else if (action.type === 'set_loudness_normalize') {
			if (action.payload?.enabled !== undefined)
				loudnessNormalize = Boolean(action.payload.enabled);
			showToast(`Loudness normalization: ${loudnessNormalize ? 'ON (-14 LUFS)' : 'OFF'}`);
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
			if (action.payload?.color) stationBugColor = action.payload.color as 'coral' | 'white';
			showToast(`Branding updated: ${stationBugPosition} (${stationBugColor})`);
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
			showToast(`Aspect ratio set to ${action.payload?.aspect || '16:9'}`);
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
			showToast('No agent-triggered final export. Use operator export review.');
		} else if (action.type === 'navigate_station' && action.payload?.station) {
			const target = String(action.payload.station);
			navigateToStation(target, `Opened station: ${target.toUpperCase()}`);
		} else if (action.type === 'showrunner_one_click_package') {
			showToast('Packaging cannot approve or export this weekly draft. Operator review required.');
		} else if (action.type === 'showrunner_compute_splitsheet') {
			// The canvas cannot compute splits — hand off to the station that owns it
			// instead of reporting a result this component never produced.
			navigateToStation('splitsheets', 'Opening Split Sheets to compute the did:webvh split sheet');
		} else if (action.type === 'showrunner_team_distribute') {
			navigateToStation('team', 'Opening Team to balance the producer queue');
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
				`Final export held: ${reviewHoldCount} videos require operator review. No render started.`
			);
			return;
		}
		if (!window.confirm('Render this explicit demo? This is not a final weekly export.')) return;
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
			renderStage = 'Master compilation reel completed successfully!';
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
			totalDurationSeconds: master.durationSeconds,
			encoder: 'mac-hardware-h264'
		};
		renderStage = 'Master loaded from archive';
		showToast(`Loaded master: ${master.title}`);
	}

	onMount(() => {
		window.addEventListener('keydown', handleTimelineKey);
		window.addEventListener('beforeunload', warnUnsaved);
		if (new URL(window.location.href).searchParams.get('demo') === '1') {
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
					draftError = String(error);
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
	<!-- Flow Toast Notification -->
	{#if flowToastMessage}
		<div class="flow-toast" role="status">
			<span>{flowToastMessage}</span>
		</div>
	{/if}

	<!-- Top Bar -->
	<header class="studio-header" class:embedded>
		<section class="saved-draft-controls" aria-label="Saved compilation drafts">
			<label
				>Saved weekly draft
				<select
					value={projectId}
					disabled={draftBusy}
					onchange={(event) => {
						void loadDraft(event.currentTarget.value);
					}}
				>
					<option value="">Choose a saved draft</option>
					{#each draftList as item (item.projectId)}<option value={item.projectId}
							>{item.title} · {item.clipCount} videos</option
						>{/each}
				</select>
			</label>
			{#if loadedDraft}
				<label>Draft title<input aria-label="Draft title" bind:value={draftTitle} /></label>
				<Button onclick={saveDraft} disabled={draftBusy || !draftDirty}>Save draft</Button>
				<Button variant="ghost" onclick={() => loadDraft(projectId)} disabled={draftBusy}
					>Reload</Button
				>
				<p role="status">
					Revision {draftRevision} · {draftDirty ? 'Unsaved edits' : 'Saved'} · {clips.length} videos
					· {formatTime(totalDuration)} · {reviewHoldCount} review holds · Not broadcast cleared.
				</p>
				<details class="draft-evidence">
					<summary>Saved draft evidence (L3)</summary>
					<p>
						Canonical SQLite revision {draftRevision}; SHA-256 {draftSha256}. This digest is not an
						approval receipt.
					</p>
					<Button variant="ghost" size="sm" onclick={openExportDialog}>Plan JSON</Button>
				</details>
			{:else}<p>No weekly draft loaded. Demo footage is never substituted.</p>{/if}
			{#if draftError}<p role="alert">{draftError}</p>{/if}
		</section>
		{#if !embedded}
			<div class="title-group">
				<span class="badge-icon">🎬</span>
				<div>
					<h1>SHOWRUNNER COMPILATION WORKSTATION</h1>
					<p class="subtitle">Source preview · Draft editing</p>
				</div>
			</div>

			<!-- Operator Workspace Navigation Switcher -->
			
		{/if}

		<!-- 1-Button iPod Smart Mix Bar -->
		{#if !loadedDraft && clips.length > 0}
			<div class="smart-mix-bar">
				<span class="smart-label">1-BUTTON MIX:</span>
				<div class="smart-modes">
					<button
						type="button"
						class="smart-btn"
						class:active={activeSmartMode === 'broadcast-prime'}
						onclick={() => applySmartMix('broadcast-prime')}
						title="8s cuts, dynamic transitions, coral bug, -14dB ducking"
					>
						📻 Broadcast Prime
					</button>
					<button
						type="button"
						class="smart-btn"
						class:active={activeSmartMode === 'fast-teaser'}
						onclick={() => applySmartMix('fast-teaser')}
						title="5.5s high-energy teaser cuts, cyan typography, gold badges"
					>
						⚡ Fast Teaser
					</button>
					<button
						type="button"
						class="smart-btn"
						class:active={activeSmartMode === 'ambient-flow'}
						onclick={() => applySmartMix('ambient-flow')}
						title="12s extended cuts, soft dissolves, bottom vignette"
					>
						🌊 Ambient Flow
					</button>
					<button
						type="button"
						class="smart-btn"
						class:active={activeSmartMode === 'premiere-showcase'}
						onclick={() => applySmartMix('premiere-showcase')}
						title="8s creator spotlight with World Premiere gold badges"
					>
						🏆 Premiere Showcase
					</button>
				</div>
				<div class="smart-actions">
					<button
						type="button"
						class="action-pill"
						onclick={shuffleClips}
						title="Shuffle sequence order"
					>
						🎲 Shuffle
					</button>
					<button
						type="button"
						class="action-pill"
						onclick={autoChoreograph}
						title="Auto-choreograph transitions"
					>
						✨ Auto-Transitions
					</button>
				</div>
			</div>
		{/if}

		{#if weeklyMasters.length > 0}
			<div class="weekly-masters-bar">
				<span class="weekly-masters-label">5 MASTERS OF THE WEEK:</span>
				<div class="weekly-masters-buttons">
					{#each weeklyMasters as master (master.id)}
						<button
							type="button"
							class="weekly-master-btn"
							class:active={selectedMaster?.id === master.id}
							onclick={() => openMasterScreening(master)}
							title="{master.title} · {master.durationSeconds}s · Click to watch & review"
						>
							<span class="master-num">{master.num}</span>
							<span class="master-title">{master.title.split('·')[0].trim()}</span>
							<span class="master-dur">{master.durationSeconds}s</span>
						</button>
					{/each}
				</div>
			</div>
		{/if}

		<div class="header-status">
			<div class="timecode-display mono">
				<span class="current">{formatTime(currentTime)}</span>
				<span class="separator">/</span>
				<span class="total">{formatTime(totalDuration)}</span>
			</div>
			<Button
				variant="ghost"
				aria-pressed={isCopilotOpen}
				size="sm"
				onclick={() => (isCopilotOpen = !isCopilotOpen)}
				title="Toggle integrated AI Director & Flow Co-Pilot"
			>
				<span>Director</span>
			</Button>
			<Button
				variant="secondary"
				size="sm"
				onclick={() => (loadedDraft ? setFinalReviewOpen(true) : triggerNativeRender())}
				disabled={isRendering}
			>
				<span>{isRendering ? 'Rendering...' : loadedDraft ? 'Final review' : 'Render demo'}</span>
			</Button>
			{#if !loadedDraft}<Button variant="ghost" size="sm" onclick={openExportDialog}>
					<span>Plan JSON</span>
				</Button>{/if}
		</div>
	</header>

	<!-- Main Workspace Grid -->
	<div class="studio-body" class:with-copilot={isCopilotOpen}>
		<!-- Left: Monitor & Preview -->
		<section class="monitor-section">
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
									src="/api/compilation/stream?path={encodeURIComponent(activeClip.clip.filePath)}"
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
										videoEl.currentTime = activeClip.clipProgress * activeClip.clip.durationSeconds;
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

					<!-- V2: Soft Bottom Vignette Layer -->
					{#if showVignette && !loadedDraft}
						<div class="vignette-overlay"></div>
					{/if}

					<!-- V4: Station Bug Overlay (Interactive click to toggle) -->
					{#if !loadedDraft}
						<div
							class="station-bug"
							class:top-right={stationBugPosition === 'top-right'}
							class:top-left={stationBugPosition === 'top-left'}
							style="color: {stationBugColor === 'coral' ? 'var(--color-status-danger)' : 'var(--color-text-primary)'};"
							onclick={(e) => {
								e.stopPropagation();
								stationBugPosition = stationBugPosition === 'top-right' ? 'top-left' : 'top-right';
								showToast(`Station bug moved to ${stationBugPosition}`);
							}}
							role="button"
							tabindex="0"
							aria-label="Click to toggle station bug position"
							onkeydown={(e) => {
								if (e.key === 'Enter') {
									e.stopPropagation();
									stationBugPosition =
										stationBugPosition === 'top-right' ? 'top-left' : 'top-right';
								}
							}}
						>
							<span class="bug-symbol">ai™</span>
							<span class="bug-sub">MUSIC VIDEO SHOW</span>
						</div>
					{/if}

					<!-- V3: Zero-Chrome Floating Typography (Interactive click to inspect) -->
					{#if activeClip && activeClip.clip.overlayPolicy !== 'preserve-source'}
						<div
							class="lower-third-overlay"
							onclick={(e) => {
								e.stopPropagation();
								activeLayer = 'V3';
								showToast(`Editing typography for "${activeClip?.clip.title}"`);
							}}
							role="button"
							tabindex="0"
							aria-label="Click to edit typography"
							onkeydown={(e) => {
								if (e.key === 'Enter') {
									e.stopPropagation();
									activeLayer = 'V3';
								}
							}}
						>
							{#if activeClip.clip.isPremiere}
								<div class="premiere-pill">
									<span>WORLD PREMIERE</span>
								</div>
							{/if}
							<div class="text-line title-line">{activeClip.clip.title}</div>
							<div class="text-line artist-line">{activeClip.clip.artist}</div>
							<div class="text-line handle-line" style="color: {activeClip.clip.handleColor};">
								{activeClip.clip.handle}
							</div>
						</div>
					{/if}

					<!-- Transition Overlay Graphic -->
					{#if activeClip?.inTransition}
						<div class="transition-pill-banner">
							<span
								>⚡ TRANSITION: {activeClip.transition?.type.toUpperCase()} ({activeClip.transition
									?.durationSeconds}s) ➔ {activeClip.nextClip?.title}</span
							>
						</div>
					{/if}

					<!-- Action & Title Safe Guides -->
					{#if showSafeAreas}
						<div class="safe-area-action" title="Action Safe (90%)"></div>
						<div class="safe-area-title" title="Title Safe (80%)"></div>
					{/if}

					<!-- 9:16 Vertical Crop Guide -->
					{#if showVerticalGuide}
						<div class="safe-area-vertical" title="Social 9:16 Safe Area"></div>
					{/if}
				</div>
				{#if playbackError}<div class="source-error" role="alert">
						<p>{playbackError}</p>
						<Button variant="secondary" size="sm" onclick={reloadPreview}>Reload preview</Button>
					</div>{/if}

				<!-- Playback Transport Controls -->
				<div class="transport-bar">
					<div class="transport-buttons">
						<button
							class="transport-btn"
							onclick={() => (currentTime = Math.max(0, currentTime - 5))}
							title="Rewind 5s"
							aria-label="Rewind 5 seconds"><StudioIcon name="back" /> -5s</button
						>
						<button
							class="transport-btn"
							onclick={() => (currentTime = Math.max(0, currentTime - 1))}
							title="Step back 1s"
							aria-label="Step back 1 second"><StudioIcon name="back" /></button
						>
						<button class="transport-btn play-btn" onclick={togglePlay} title="Play/Pause (Space)">
							<StudioIcon name={isPlaying ? 'pause' : 'play'} />
							{isPlaying ? 'Pause' : 'Play'}
						</button>
						<button
							class="transport-btn"
							onclick={() => (currentTime = Math.min(totalDuration, currentTime + 1))}
							title="Step forward 1s"
							aria-label="Step forward 1 second"><StudioIcon name="forward" /></button
						>
						<button
							class="transport-btn"
							onclick={() => (currentTime = Math.min(totalDuration, currentTime + 5))}
							title="Forward 5s"
							aria-label="Forward 5 seconds">+5s <StudioIcon name="forward" /></button
						>
						<button class="transport-btn" onclick={() => (currentTime = 0)} title="Jump to start"
							><StudioIcon name="start" /> Start</button
						>
					</div>

					<details class="preview-options">
						<summary>Preview options</summary>
						<div class="transport-toggles">
							<label class="toggle-label" title="Toggle SMPTE safe area guides (Hot key: G)">
								<input type="checkbox" bind:checked={showSafeAreas} />
								<span>Safe Areas (G)</span>
							</label>
							<label class="toggle-label" title="Toggle 9:16 vertical crop guide">
								<input type="checkbox" bind:checked={showVerticalGuide} />
								<span>9:16 Shorts</span>
							</label>
							<label class="toggle-label" title="Toggle feathered bottom vignette (Hot key: V)">
								<input type="checkbox" bind:checked={showVignette} />
								<span>Vignette (V)</span>
							</label>
							<label class="toggle-label" title="Enable voiceover auto-ducking DSP">
								<input type="checkbox" bind:checked={autoDucking} />
								<span>Auto-Ducking</span>
							</label>
						</div>
					</details>
				</div>

				<!-- Render Live Progress Banner -->
				{#if isRendering || renderStage}
					<div
						class="render-status-panel"
						class:success={renderResult?.ok}
						class:error={renderError}
					>
						<div class="progress-bar-container">
							<div class="progress-fill" style="width: {renderProgress}%;"></div>
						</div>
						<div class="render-stage-text">
							<span>{renderStage}</span>
							{#if renderResult?.ok}
								<span class="mono-badge"
									>{renderResult.sha256.slice(0, 16)}... ({renderResult.encoder})</span
								>
							{/if}
						</div>
						{#if renderResult?.ok}
							<div class="render-completed-actions">
								<span class="output-file-tag">📁 {renderResult.outputPath}</span>
								<Button
									size="sm"
									variant="primary"
									onclick={() => {
										navigator.clipboard.writeText(renderResult?.outputPath ?? '');
										showToast('Copied master output path to clipboard');
									}}
								>
									📋 Copy File Path
								</Button>
							</div>
						{/if}
					</div>
				{/if}
			</div>
		</section>

		<!-- Right: Layer & Style Inspector -->
		<aside class="inspector-section">
			<div class="inspector-tabs">
				<button
					class:active={activeLayer === 'V3'}
					aria-pressed={activeLayer === 'V3'}
					onclick={() => (activeLayer = 'V3')}>Credits</button
				>
				<button
					class:active={activeLayer === 'V4'}
					aria-pressed={activeLayer === 'V4'}
					onclick={() => (activeLayer = 'V4')}>Branding</button
				>
				<button
					class:active={activeLayer === 'A2'}
					aria-pressed={activeLayer === 'A2'}
					onclick={() => (activeLayer = 'A2')}>Audio</button
				>
				<button
					class:active={activeLayer === 'V1'}
					aria-pressed={activeLayer === 'V1'}
					onclick={() => (activeLayer = 'V1')}>Output</button
				>
			</div>

			<div class="inspector-content">
				{#if activeLayer === 'V3' && selectedClip}
					<div class="control-group">
						<div class="inspector-header-row">
							<h3>Credits</h3>
							<span class="active-clip-pill">{selectedClip.title}</span>
						</div>
						{#if selectedClip.holdReasons?.length}
							<p>
								Review held · {selectedClip.sourceKind === 'original'
									? 'Studio finishing required'
									: 'Source branding preserved'}
							</p>
							<details class="review-details">
								<summary>Why review is held</summary>
								<ul>
									{#each selectedClip.holdReasons as reason, index (index)}<li>{reason}</li>{/each}
								</ul>
							</details>
							<p>Credit edits are draft notes, not changes to existing source labels.</p>
						{/if}

						<label>
							Song Title (Line 1)
							<input type="text" bind:value={selectedClip.title} />
						</label>
						<label>
							Artist Name (Line 2)
							<input type="text" bind:value={selectedClip.artist} />
						</label>
						<label>
							Social Identifier (Line 3)
							<input type="text" bind:value={selectedClip.handle} />
						</label>

						{#if !loadedDraft}<div class="color-palette">
								<span class="field-label">Social Accent Color</span>
								<div class="swatches">
									<button
										class="swatch"
										aria-label="Pure White"
										style="background:var(--color-text-primary)"
										onclick={() => (selectedClip.handleColor = 'var(--color-text-primary)')}
									></button>
									<button
										class="swatch"
										aria-label="Electric Cyan"
										style="background:var(--color-accent-interactive)"
										onclick={() => (selectedClip.handleColor = 'var(--color-accent-interactive)')}
									></button>
									<button
										class="swatch"
										aria-label="Slate Grey"
										style="background:var(--color-text-secondary)"
										onclick={() => (selectedClip.handleColor = 'var(--color-text-secondary)')}
									></button>
									<button
										class="swatch"
										aria-label="Station Coral"
										style="background:var(--color-status-danger)"
										onclick={() => (selectedClip.handleColor = 'var(--color-status-danger)')}
									></button>
									<button
										class="swatch"
										aria-label="Gold Premiere"
										style="background:var(--color-status-warn)"
										onclick={() => (selectedClip.handleColor = 'var(--color-status-warn)')}
									></button>
								</div>
							</div>

							<label class="checkbox-row">
								<input
									type="checkbox"
									checked={selectedClip.isPremiere ?? false}
									onchange={(event) => {
										selectedClip.isPremiere = event.currentTarget.checked;
									}}
								/>
								<span>World Premiere Badge (Gold var(--color-status-warn))</span>
							</label>{/if}

						<div class="segment-timing-box">
							<h4>Segment Timing & Trim</h4>
							<label>
								Duration Seconds: {selectedClip.durationSeconds}s
								<input
									type="number"
									min="0.001"
									max={selectedClip.sourceDurationSeconds ?? 20}
									step="0.001"
									bind:value={selectedClip.durationSeconds}
								/>
							</label>
						</div>

						{#if selectedClip.transitionToNext}
							<div class="transition-edit-box">
								<h4>Transition to Next Clip</h4>
								<label>
									Transition Style
									<select bind:value={selectedClip.transitionToNext.type}>
										{#each MEDIA_COMPILATION_TRANSITIONS as t (t)}
											<option value={t}>{t}</option>
										{/each}
									</select>
								</label>
								<label>
									Overlap Duration: {selectedClip.transitionToNext.durationSeconds}s
									<input
										type="range"
										min="0.25"
										max="1.5"
										step="0.25"
										bind:value={selectedClip.transitionToNext.durationSeconds}
									/>
								</label>
							</div>
						{/if}
					</div>
				{:else if activeLayer === 'V4'}
					<div class="control-group">
						<h3>Station Bug (Continuous Identification)</h3>
						{#if loadedDraft}<p>
								Source branding is preserved. To change the animated logo or labels, finish the clip
								in Media Studio before replacing its source. This draft does not add another
								overlay.
							</p>{:else}
							<label>
								Position
								<select bind:value={stationBugPosition}>
									<option value="top-right">Top-Right (x=W-w-64, y=48)</option>
									<option value="top-left">Top-Left (x=64, y=48)</option>
									<option value="bottom-right">Bottom-Right (x=W-w-64, y=H-h-48)</option>
									<option value="bottom-left">Bottom-Left (x=64, y=H-h-48)</option>
								</select>
							</label>
							<label>
								Color Variant
								<select bind:value={stationBugColor}>
									<option value="coral">Station Coral/Rose (var(--color-status-danger))</option>
									<option value="white">Monochrome White (var(--color-text-primary))</option>
								</select>
							</label>
							<label>
								Height Pixels: {stationBugHeight}px
								<input type="range" min="40" max="120" bind:value={stationBugHeight} />
							</label>
							<div class="spec-card">
								<span class="spec-label">Bug Asset:</span>
								<span class="spec-value">static/assets/ai-logo-coral.png</span>
								<span class="spec-label">Composite Mode:</span>
								<span class="spec-value">Alpha Overlay (Continuous across transitions)</span>
							</div>
						{/if}
					</div>
				{:else if activeLayer === 'A2'}
					<div class="control-group">
						<h3>Voiceover & Auto-Ducking (DSP Graph)</h3>
						<label class="checkbox-row">
							<input type="checkbox" bind:checked={autoDucking} />
							<span>Enable Sidechain Compression</span>
						</label>
						<p class="hint-text">
							Automatically attenuates video music bed whenever speech is detected on A2.
						</p>
						<label>
							Ducking Attenuation Depth: {duckingAmountDb} dB
							<input type="range" min="-24" max="-6" bind:value={duckingAmountDb} />
						</label>
						<label class="checkbox-row">
							<input type="checkbox" bind:checked={loudnessNormalize} />
							<span>EBU R128 Broadcast Loudness Normalization (-14 LUFS)</span>
						</label>
						<div class="spec-card">
							<span class="spec-label">DSP Filter:</span>
							<span class="spec-value">sidechaincompress=threshold=0.03:ratio=8</span>
							<span class="spec-label">Attack/Release:</span>
							<span class="spec-value">20ms attack / 300ms release</span>
						</div>
					</div>
				{:else if activeLayer === 'V1'}
					<div class="control-group">
						<h3>Output configuration</h3>
						<label>
							Video Encoder
							<select bind:value={encoderType}>
								<option value="mac-hardware-h264">VideoToolbox H.264 (requested encoder)</option>
								<option value="prores">Apple VideoToolbox ProRes 422 HQ (Broadcast Master)</option>
								<option value="software-h264">Software libx264 (CPU Fallback)</option>
							</select>
						</label>
						<div class="spec-card">
							<span class="spec-label">Target Format:</span>
							<span class="spec-value">1920x1080 24fps Progressive</span>
							<span class="spec-label">Audio Stream:</span>
							<span class="spec-value">48,000 Hz Stereo AAC (192 kbps)</span>
							<span class="spec-label">Capability:</span>
							<span class="spec-value"
								>See Runtime details; selection is not a capability probe.</span
							>
							<span class="spec-label">Transitions:</span>
							<span class="spec-value">xfade + acrossfade (planned)</span>
						</div>
					</div>
				{/if}
			</div>
		</aside>

		<!-- Right Drawer: Integrated Native AI Director & Flow Co-Pilot (ABI Chat SDK) -->
		{#if isCopilotOpen}
			<AgentStudioCoPilot
				isOpen={isCopilotOpen}
				onClose={() => (isCopilotOpen = false)}
				onAction={handleAgentAction}
				canvasState={{
					activeSmartMode,
					stationBugPosition,
					stationBugColor,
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
	<section class="timeline-section" aria-label="Non-linear timeline">
		<!-- Timeline Ruler with Interactive Seek -->
		<div
			class="timeline-ruler"
			onclick={seek}
			onkeydown={(e) => {
				if (e.metaKey || e.ctrlKey || e.altKey) return;
				if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return;
				e.preventDefault();
				e.stopPropagation();
				if (e.key === 'ArrowRight')
					currentTime = Math.min(totalDuration, currentTime + (e.shiftKey ? 5 : 1));
				if (e.key === 'ArrowLeft') currentTime = Math.max(0, currentTime - (e.shiftKey ? 5 : 1));
				if (e.key === 'Home') currentTime = 0;
				if (e.key === 'End') currentTime = totalDuration;
			}}
			role="slider"
			tabindex="0"
			aria-label="Timeline scrubber"
			aria-valuemin="0"
			aria-valuemax={totalDuration}
			aria-valuenow={currentTime}
			aria-valuetext={`${formatTime(currentTime)} of ${formatTime(totalDuration)}`}
		>
			<div class="playhead-line" style="left: {(currentTime / totalDuration) * 100}%;">
				<div class="playhead-handle">
					<span>{formatTime(currentTime)}</span>
				</div>
			</div>
		</div>

		<div class="timeline-tracks">
			<!-- Track V4: Bug -->
			<div class="track-row">
				<div class="track-header">
					<span class="track-label">V4</span>
					<span class="track-name">Station Bug</span>
				</div>
				<div class="track-lane">
					<div class="track-block bug-block" style="width: 100%;">
						<span
							>{loadedDraft
								? 'Source branding preserved — no additional logo or labels. Originals remain finishing-held.'
								: `ai™ ${stationBugColor === 'coral' ? 'Coral' : 'White'} Logo Bug (${stationBugPosition})`}</span
						>
					</div>
				</div>
			</div>

			<!-- Track V3: Typography -->
			<div class="track-row">
				<div class="track-header">
					<span class="track-label">V3</span>
					<span class="track-name"
						>{loadedDraft ? 'Credit review candidates' : 'Zero-Chrome Titles'}</span
					>
				</div>
				<div class="track-lane">
					{#each clips as clip (clip.id)}
						<button
							type="button"
							class="track-block title-block"
							class:selected={selectedClipId === clip.id}
							style="width: {(clip.durationSeconds / totalDuration) * 100}%;"
							onclick={() => {
								selectedClipId = clip.id;
								activeLayer = 'V3';
							}}
						>
							<span class="block-title">{clip.title}</span>
							<span class="block-sub">{clip.artist}</span>
						</button>
					{/each}
				</div>
			</div>

			<!-- Track V1: Master Video Sequence with Reorder Controls & Transition Badges -->
			<div class="track-row video-master-track">
				<div class="track-header">
					<span class="track-label">V1</span>
					<span class="track-name">Video Cuts (Reorder & Trims)</span>
				</div>
				<div class="track-lane">
					{#each clips as clip, i (clip.id)}
						<div
							class="track-block video-block"
							class:selected={selectedClipId === clip.id}
							style="width: {(clip.durationSeconds / totalDuration) *
								100}%; background-color: {clip.color};"
						>
							<button type="button" class="video-block-inner" onclick={() => jumpToClip(i)}>
								<span class="clip-num">0{i + 1}</span>
								<span class="block-title">{clip.title}</span>
								<span class="block-dur">{clip.durationSeconds}s</span>
							</button>

							<!-- Tactical Clip Reorder Controls -->
							<div class="clip-reorder-btns">
								{#if i > 0}
									<button
										type="button"
										class="reorder-btn"
										title="Move clip left in compilation"
										aria-label={`Move ${clip.title} earlier`}
										onclick={(e) => {
											e.stopPropagation();
											moveClip(i, 'left');
										}}
									>
										<StudioIcon name="back" size={12} />
									</button>
								{/if}
								{#if i < clips.length - 1}
									<button
										type="button"
										class="reorder-btn"
										title="Move clip right in compilation"
										aria-label={`Move ${clip.title} later`}
										onclick={(e) => {
											e.stopPropagation();
											moveClip(i, 'right');
										}}
									>
										<StudioIcon name="forward" size={12} />
									</button>
								{/if}
							</div>
						</div>

						<!-- Interactive Transition Badge at Cut Boundary -->
						{#if i < clips.length - 1 && clip.transitionToNext}
							<button
								type="button"
								class="transition-indicator"
								aria-label={`Change transition after ${clip.title}: ${clip.transitionToNext.type}`}
								title="Click to cycle transition: {clip.transitionToNext.type} ({clip
									.transitionToNext.durationSeconds}s)"
								onclick={(e) => {
									e.stopPropagation();
									cycleTransition(i);
								}}
							>
								{clip.transitionToNext.type.slice(0, 5)}
							</button>
						{/if}
					{/each}
				</div>
			</div>

			<!-- Track A1: Master Audio Mix -->
			<div class="track-row">
				<div class="track-header">
					<span class="track-label">A1</span>
					<span class="track-name">Master Audio Mix</span>
				</div>
				<div class="track-lane audio-lane">
					{#if loadedDraft}<span
							>Original source audio preserved. No waveform analysis or additional audio claimed.</span
						>{:else}
						<div class="waveform-simulation" style="width: 100%;">
							{#each Array.from({ length: 80 }, (_, idx) => idx) as idx (idx)}
								<span class="wave-bar" style="height: {25 + ((idx * 19) % 55)}%;"></span>
							{/each}
						</div>
					{/if}
				</div>
			</div>

			<!-- Track A2: Voiceover / Ducking -->
			<div class="track-row">
				<div class="track-header">
					<span class="track-label">A2</span>
					<span class="track-name">DJ Voiceover & Auto-Ducking</span>
				</div>
				<div class="track-lane audio-lane">
					{#if loadedDraft}<span
							>{audioTracks.length} additional audio tracks. No placeholder announcer or station bumper.</span
						>{:else}
						<div class="track-block voice-block" style="left: 2%; width: 22%;">
							<span>🎤 DJ Announcer Intro (Duck: -14dB)</span>
						</div>
						<div class="track-block voice-block" style="left: 48%; width: 18%;">
							<span>🎤 Station ID Bumper</span>
						</div>
					{/if}
				</div>
			</div>
		</div>
	</section>

	<!-- Export Plan Modal -->
	{#if exportDialogOpen}
		<dialog
			class="modal-backdrop"
			use:openModal
			aria-label="Export Plan Preview"
			oncancel={() => (exportDialogOpen = false)}
			onclick={(e) => {
				if (e.target === e.currentTarget) exportDialogOpen = false;
			}}
		>
			<div class="modal-card" role="document">
				<div class="modal-header">
					<h2>Deterministic RenderPlan Preview</h2>
					<button
						class="close-btn"
						aria-label="Close plan preview"
						onclick={() => (exportDialogOpen = false)}><StudioIcon name="close" /></button
					>
				</div>
				<div class="modal-body">
					<p class="modal-description">
						Inspection only. Copying this plan does not execute it or clear any review hold.
					</p>
					<pre class="json-code"><code>{exportedPlanJson}</code></pre>
				</div>
				<div class="modal-footer">
					<Button variant="secondary" onclick={() => (exportDialogOpen = false)}>Cancel</Button>
					<Button
						variant="primary"
						onclick={() => {
							navigator.clipboard.writeText(exportedPlanJson);
							showToast('RenderPlan JSON copied to clipboard for MCP execution');
						}}
					>
						📋 Copy Plan for MCP Dispatch
					</Button>
				</div>
			</div>
		</dialog>
	{/if}

	<!-- Master Screening Room Modal -->
	{#if masterScreeningOpen && selectedMaster}
		<dialog
			class="modal-backdrop"
			use:openModal
			aria-label="Master Compilation Screening"
			oncancel={() => (masterScreeningOpen = false)}
			onclick={(e) => {
				if (e.target === e.currentTarget) masterScreeningOpen = false;
			}}
		>
			<!-- svelte-ignore a11y_click_events_have_key_events -->
			<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
			<div
				class="modal-card master-screening-card"
				role="document"
				onclick={(e) => e.stopPropagation()}
			>
				<div class="modal-header">
					<div class="screening-title-wrap">
						<span class="screening-badge">COMPILATION {selectedMaster.num}/5</span>
						<h2>{selectedMaster.title}</h2>
					</div>
					<button
						class="close-btn"
						aria-label="Close master screening"
						onclick={() => (masterScreeningOpen = false)}><StudioIcon name="close" /></button
					>
				</div>
				<div class="modal-body screening-body">
					<!-- Broadcast Video Player -->
					<div class="screening-player-wrapper">
						<video
							controls
							autoplay
							class="screening-video"
							src="/api/compilation/stream?path={encodeURIComponent(selectedMaster.outputPath)}"
						>
							<track kind="captions" />
						</video>
					</div>

					<div class="screening-meta-grid">
						<div class="meta-item">
							<span class="meta-label">THEME & CURATION</span>
							<p class="meta-val">{selectedMaster.theme}</p>
						</div>
						<div class="meta-item">
							<span class="meta-label">BROADCAST MASTER METRICS</span>
							<div class="meta-tags">
								<span class="metric-tag">⏱️ {selectedMaster.durationSeconds}s Total</span>
								<span class="metric-tag"
									>💾 {(selectedMaster.byteLength / (1024 * 1024)).toFixed(1)} MB</span
								>
							</div>
						</div>
						<div class="meta-item">
							<span class="meta-label">CONTENT DID</span>
							<code class="meta-code">{selectedMaster.contentDid}</code>
						</div>
						<div class="meta-item">
							<span class="meta-label">SHA-256 FINGERPRINT</span>
							<code class="meta-code">{selectedMaster.sha256}</code>
						</div>
						{#if selectedMaster.splitSheet}
							<div class="meta-item full-width">
								<span class="meta-label"
									>W3C ROYALTY SPLIT ALLOCATIONS {selectedMaster.splitSheet.isBalanced
										? '(100% BALANCED)'
										: `(${selectedMaster.splitSheet.totalPercentage ?? 100}% TOTAL)`}</span
								>
								<div class="splits-row">
									{#each selectedMaster.splitSheet.allocations as alloc (alloc.creatorName + (alloc.role ?? alloc.percentage))}
										<div class="split-pill">
											<span class="split-name">{alloc.creatorName}</span>
											<span class="split-pct">{alloc.percentage}%</span>
										</div>
									{/each}
								</div>
							</div>
						{/if}
					</div>
				</div>
				<div class="modal-footer">
					<Button variant="secondary" onclick={() => (masterScreeningOpen = false)}>Close</Button>
					<Button
						variant="secondary"
						onclick={() => {
							navigator.clipboard.writeText(selectedMaster?.outputPath ?? '');
							showToast('Copied master file path to clipboard');
						}}
					>
						📋 Copy Path
					</Button>
					<Button
						variant="primary"
						onclick={() => {
							if (selectedMaster) {
								loadMasterIntoTimeline(selectedMaster);
								masterScreeningOpen = false;
							}
						}}
					>
						🎬 Load Into Timeline NLE
					</Button>
				</div>
			</div>
		</dialog>
	{/if}

	{#if loadedDraft && reviewDraft}
		{#key `${projectId}:${finalReviewOpen}`}
			<FinalReviewModal
				open={finalReviewOpen}
				draft={reviewDraft}
				projectId={projectId}
				revision={draftRevision}
				finalReview={finalReview}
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
	.saved-draft-controls {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		width: 100%;
		padding: 0.5rem;
		background: var(--color-surface-card);
		border: 0;
		border-radius: var(--radius-md);
	}
	.saved-draft-controls label {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		max-width: 100%;
		font-size: var(--text-xs);
	}
	.saved-draft-controls select,
	.saved-draft-controls input {
		min-height: 44px;
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		padding: 0.4rem;
		max-width: 100%;
	}
	.saved-draft-controls input {
		width: 18rem;
	}
	.saved-draft-controls p {
		width: 100%;
		margin: 0;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
	}
	.saved-draft-controls details {
		font-size: var(--text-xs);
		overflow-wrap: anywhere;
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
	.preview-options {
		font-size: var(--text-xs);
		position: relative;
	}
	.preview-options summary {
		min-height: 44px;
		display: flex;
		align-items: center;
		cursor: pointer;
	}
	.preview-options .transport-toggles {
		flex-wrap: wrap;
		padding: 0.5rem;
	}
	.review-details {
		font-size: var(--text-sm);
	}
	.review-details summary {
		cursor: pointer;
		padding-block: 0.5rem;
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

	.title-group {
		display: flex;
		align-items: center;
		gap: 10px;
	}

	.badge-icon {
		font-size: 1.4rem;
	}

	h1 {
		font-size: 1.05rem;
		font-weight: 700;
		margin: 0;
		color: var(--color-text-primary);
	}

	.subtitle {
		font-size: 0.72rem;
		color: var(--color-text-muted);
		margin: 0;
	}

	/* Station nav chrome lives in src/app.css — one definition, every station. */

	/* 1-Button iPod Smart Mix Bar */
	.smart-mix-bar {
		display: flex;
		align-items: center;
		gap: 8px;
		background: var(--color-surface-card);
		padding: 4px 10px;
		border-radius: 24px;
		border: 1px solid var(--color-surface-overlay);
	}

	.smart-label {
		font-family: var(--font-mono);
		font-size: 0.68rem;
		font-weight: 700;
		color: var(--color-accent-interactive);
		letter-spacing: 0.05em;
	}

	.smart-modes {
		display: flex;
		gap: 4px;
	}

	.smart-btn {
		background: transparent;
		border: 1px solid transparent;
		color: var(--color-text-secondary);
		font-size: 0.75rem;
		font-weight: 600;
		padding: 4px 10px;
		border-radius: 16px;
		cursor: pointer;
		transition: all 0.15s ease;
	}

	.smart-btn:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.smart-btn.active {
		background: var(--color-accent-interactive);
		color: var(--color-surface-bg);
		font-weight: 700;
		box-shadow: 0 0 10px rgba(56, 189, 248, 0.4);
	}

	.smart-actions {
		display: flex;
		gap: 4px;
		border-left: 1px solid var(--color-surface-overlay);
		padding-left: 8px;
	}

	.action-pill {
		background: var(--color-surface-overlay);
		border: 1px solid var(--color-border-strong);
		color: var(--color-text-secondary);
		font-size: 0.72rem;
		font-weight: 600;
		padding: 3px 8px;
		border-radius: 12px;
		cursor: pointer;
		transition: all 0.15s ease;
	}

	.action-pill:hover {
		background: var(--color-border-strong);
		color: var(--color-text-primary);
	}

	.header-status {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.timecode-display {
		font-family: var(--font-mono);
		font-size: 0.95rem;
		font-weight: 600;
		background: var(--color-surface-card);
		padding: 5px 10px;
		border-radius: 6px;
		border: 1px solid var(--color-surface-overlay);
	}

	.current {
		color: var(--color-accent-interactive);
	}

	.separator {
		color: var(--color-text-faint);
		margin: 0 4px;
	}

	.total {
		color: var(--color-text-muted);
	}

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

	.vignette-overlay {
		position: absolute;
		bottom: 0;
		left: 0;
		right: 0;
		height: 45%;
		background: linear-gradient(to top, rgba(0, 0, 0, 0.75) 0%, transparent 100%);
		z-index: 3;
		pointer-events: none;
	}

	.station-bug {
		position: absolute;
		z-index: 10;
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		text-shadow: 0 2px 4px rgba(0, 0, 0, 0.8);
		user-select: none;
		cursor: pointer;
		padding: 4px 8px;
		border-radius: 4px;
		transition: background 0.15s;
	}

	.station-bug:hover {
		background: rgba(255, 255, 255, 0.1);
	}

	.station-bug.top-right {
		top: 20px;
		right: 28px;
	}

	.station-bug.top-left {
		top: 20px;
		left: 28px;
		align-items: flex-start;
	}

	.bug-symbol {
		font-size: 1.5rem;
		font-weight: 800;
		line-height: 1;
	}

	.bug-sub {
		font-size: 0.55rem;
		font-weight: 700;
		letter-spacing: 0.08em;
		opacity: 0.85;
	}

	.lower-third-overlay {
		position: absolute;
		bottom: 28px;
		left: 32px;
		z-index: 10;
		display: flex;
		flex-direction: column;
		gap: 2px;
		cursor: pointer;
		padding: 6px 10px;
		border-radius: 6px;
		transition: background 0.15s;
	}

	.lower-third-overlay:hover {
		background: rgba(0, 0, 0, 0.4);
	}

	.premiere-pill {
		align-self: flex-start;
		background: var(--color-surface-bg);
		border: 1px solid var(--color-status-warn);
		color: var(--color-status-warn);
		font-family: var(--font-mono);
		font-size: 0.65rem;
		font-weight: 700;
		padding: 2px 8px;
		border-radius: 4px;
		margin-bottom: 3px;
	}

	.text-line {
		color: var(--color-text-primary);
		text-shadow: 2px 2px 4px rgba(0, 0, 0, 0.7);
		line-height: 1.15;
	}

	.title-line {
		font-size: 1.35rem;
		font-weight: 700;
	}

	.artist-line {
		font-size: 1.2rem;
		font-weight: 600;
	}

	.handle-line {
		font-size: 1rem;
		font-weight: 400;
	}

	.transition-pill-banner {
		position: absolute;
		top: 14px;
		left: 50%;
		transform: translateX(-50%);
		background: rgba(139, 92, 246, 0.9);
		color: white;
		padding: 4px 14px;
		border-radius: 20px;
		font-size: 0.75rem;
		font-weight: 600;
		z-index: 15;
		box-shadow: 0 4px 12px rgba(139, 92, 246, 0.4);
	}

	.safe-area-action {
		position: absolute;
		inset: 5%;
		border: 1px dashed rgba(255, 255, 255, 0.25);
		pointer-events: none;
		z-index: 8;
	}

	.safe-area-title {
		position: absolute;
		inset: 10%;
		border: 1px solid rgba(255, 255, 255, 0.35);
		pointer-events: none;
		z-index: 8;
	}

	.safe-area-vertical {
		position: absolute;
		top: 0;
		bottom: 0;
		left: 50%;
		transform: translateX(-50%);
		aspect-ratio: 9 / 16;
		border: 1px dashed rgba(56, 189, 248, 0.4);
		pointer-events: none;
		z-index: 8;
	}

	.transport-bar {
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 8px 14px;
		background: var(--color-surface-card);
		border-radius: 8px;
		border: 1px solid var(--color-surface-overlay);
		gap: 12px;
	}

	.transport-buttons {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.transport-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 0.25rem;
		background: var(--color-surface-overlay);
		border: 1px solid var(--color-border-strong);
		color: var(--color-text-primary);
		padding: 5px 10px;
		border-radius: 6px;
		cursor: pointer;
		font-size: 0.8rem;
		font-weight: 600;
		transition: background 0.15s;
	}

	.transport-btn:hover {
		background: var(--color-border-strong);
	}

	.transport-btn.play-btn {
		background: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive);
		color: var(--color-surface-bg);
		padding: 5px 14px;
		font-weight: 700;
	}

	.transport-toggles {
		display: flex;
		gap: 12px;
	}

	.toggle-label {
		display: flex;
		align-items: center;
		gap: 5px;
		font-size: 0.75rem;
		color: var(--color-text-muted);
		cursor: pointer;
	}

	/* Render Progress Panel */
	.render-status-panel {
		background: var(--color-surface-card);
		border: 1px solid var(--color-surface-overlay);
		border-radius: 8px;
		padding: 10px 14px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.render-status-panel.success {
		border-color: var(--color-status-ok);
		background: var(--color-status-ok-soft);
	}

	.render-status-panel.error {
		border-color: var(--color-status-danger);
		background: var(--color-status-danger-soft);
	}

	.progress-bar-container {
		width: 100%;
		height: 6px;
		background: var(--color-surface-overlay);
		border-radius: 3px;
		overflow: hidden;
	}

	.progress-fill {
		height: 100%;
		background: var(--color-accent-interactive);
		transition: width 0.25s ease;
	}

	.render-stage-text {
		display: flex;
		justify-content: space-between;
		font-size: 0.8rem;
		color: var(--color-text-primary);
	}

	.mono-badge {
		font-family: var(--font-mono);
		color: var(--color-status-ok);
		font-size: 0.75rem;
	}

	.render-completed-actions {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 10px;
		margin-top: 4px;
	}

	.output-file-tag {
		font-family: var(--font-mono);
		font-size: 0.75rem;
		color: var(--color-text-secondary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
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

	.inspector-tabs {
		display: flex;
		border-bottom: 1px solid var(--color-surface-overlay);
		background: var(--color-surface-card);
	}

	.inspector-tabs button {
		flex: 1;
		background: transparent;
		border: none;
		color: var(--color-text-muted);
		padding: 10px 4px;
		font-size: 0.75rem;
		font-weight: 600;
		cursor: pointer;
		border-bottom: 2px solid transparent;
		transition: all 0.15s;
	}

	.inspector-tabs button:hover {
		color: var(--color-text-primary);
	}

	.inspector-tabs button.active {
		color: var(--color-accent-interactive);
		border-bottom-color: var(--color-accent-interactive);
		background: var(--color-surface-inset);
	}

	.inspector-content {
		padding: 16px;
		overflow-y: auto;
		flex: 1;
		min-height: 0;
	}
	.inspector-content p {
		margin: 0.5rem 0;
		font-size: var(--text-sm);
		line-height: var(--leading-normal);
		color: var(--color-text-secondary);
	}

	.inspector-header-row {
		display: flex;
		justify-content: space-between;
		align-items: center;
		margin-bottom: 8px;
	}

	.active-clip-pill {
		font-size: 0.7rem;
		background: var(--color-surface-overlay);
		padding: 2px 8px;
		border-radius: 4px;
		color: var(--color-accent-interactive);
		max-width: 140px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.control-group {
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.control-group h3 {
		font-size: 0.9rem;
		font-weight: 700;
		margin: 0;
		color: var(--color-text-primary);
	}

	.control-group h4 {
		font-size: 0.8rem;
		font-weight: 600;
		margin: 8px 0 4px;
		color: var(--color-text-secondary);
	}

	.control-group label {
		display: flex;
		flex-direction: column;
		gap: 6px;
		font-size: 0.8rem;
		color: var(--color-text-muted);
	}

	.control-group input[type='text'],
	.control-group select {
		background: var(--color-surface-card);
		border: 1px solid var(--color-surface-overlay);
		border-radius: 6px;
		color: var(--color-text-primary);
		padding: 8px 10px;
		font-size: 0.85rem;
		outline: none;
	}

	.control-group input[type='text']:focus,
	.control-group select:focus {
		border-color: var(--color-accent-interactive);
	}

	.checkbox-row {
		flex-direction: row !important;
		align-items: center;
		gap: 8px;
		cursor: pointer;
	}

	.color-palette {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.field-label {
		font-size: 0.8rem;
		color: var(--color-text-muted);
	}

	.swatches {
		display: flex;
		gap: 8px;
	}

	.swatch {
		width: 24px;
		height: 24px;
		border-radius: 50%;
		border: 2px solid var(--color-surface-overlay);
		cursor: pointer;
		transition: transform 0.15s;
	}

	.swatch:hover {
		transform: scale(1.15);
		border-color: var(--color-text-primary);
	}

	.segment-timing-box,
	.transition-edit-box {
		background: var(--color-surface-card);
		border: 1px solid var(--color-surface-overlay);
		border-radius: 6px;
		padding: 10px;
	}

	.hint-text {
		font-size: 0.72rem;
		color: var(--color-text-faint);
		margin: 0;
		line-height: 1.4;
	}

	.spec-card {
		background: var(--color-surface-card);
		border: 1px solid var(--color-surface-overlay);
		border-radius: 6px;
		padding: 10px;
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 6px 12px;
		font-size: 0.75rem;
	}

	.spec-label {
		color: var(--color-text-faint);
		font-weight: 600;
	}

	.spec-value {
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

	.timeline-ruler {
		height: 26px;
		background: var(--color-surface-card);
		border-bottom: 1px solid var(--color-surface-overlay);
		position: relative;
		cursor: pointer;
	}

	.playhead-line {
		position: absolute;
		top: 0;
		bottom: -234px;
		width: 2px;
		background: var(--color-accent-interactive);
		z-index: 30;
		pointer-events: none;
	}

	.playhead-handle {
		position: absolute;
		top: 0;
		left: 50%;
		transform: translateX(-50%);
		background: var(--color-accent-interactive);
		color: var(--color-surface-bg);
		font-family: var(--font-mono);
		font-size: 0.65rem;
		font-weight: 700;
		padding: 1px 4px;
		border-radius: 3px;
		white-space: nowrap;
	}

	.timeline-tracks {
		flex: 1;
		display: flex;
		flex-direction: column;
		overflow-y: auto;
	}

	.track-row {
		display: flex;
		height: 44px;
		border-bottom: 1px solid var(--color-surface-raised);
	}

	.video-master-track {
		height: 54px;
		background: var(--color-surface-inset);
	}

	.track-header {
		width: 170px;
		background: var(--color-surface-card);
		border-right: 1px solid var(--color-surface-overlay);
		display: flex;
		align-items: center;
		padding: 0 10px;
		gap: 8px;
		flex-shrink: 0;
	}

	.track-label {
		font-family: var(--font-mono);
		font-size: 0.7rem;
		font-weight: 700;
		background: var(--color-surface-overlay);
		color: var(--color-accent-interactive);
		padding: 2px 6px;
		border-radius: 4px;
	}

	.track-name {
		font-size: 0.72rem;
		color: var(--color-text-secondary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.track-lane {
		flex: 1;
		position: relative;
		display: flex;
		align-items: center;
		padding: 4px;
		overflow: hidden;
	}

	.track-block {
		height: 85%;
		border-radius: 4px;
		border: 1px solid var(--color-border-strong);
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0 8px;
		font-size: 0.72rem;
		color: var(--color-text-primary);
		cursor: pointer;
		position: relative;
		overflow: hidden;
		transition:
			border-color 0.15s,
			box-shadow 0.15s;
	}

	.track-block.selected {
		border-color: var(--color-accent-interactive);
		box-shadow: 0 0 10px rgba(56, 189, 248, 0.4);
	}

	.bug-block {
		background: var(--color-surface-overlay);
		border-color: var(--color-text-faint);
	}

	.title-block {
		background: var(--color-surface-raised);
	}

	.video-block {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0 4px;
	}

	.video-block-inner {
		flex: 1;
		display: flex;
		align-items: center;
		gap: 6px;
		height: 100%;
		cursor: pointer;
		overflow: hidden;
	}

	.clip-num {
		font-family: var(--font-mono);
		font-weight: 700;
		color: var(--color-accent-interactive);
		font-size: 0.75rem;
	}

	.block-title {
		font-weight: 600;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.block-dur {
		font-family: var(--font-mono);
		font-size: 0.65rem;
		color: var(--color-text-muted);
	}

	.clip-reorder-btns {
		display: flex;
		gap: 2px;
		margin-left: 4px;
	}

	.reorder-btn {
		background: rgba(0, 0, 0, 0.5);
		border: 1px solid rgba(255, 255, 255, 0.2);
		color: var(--color-text-primary);
		border-radius: 3px;
		font-size: 0.65rem;
		padding: 2px 4px;
		cursor: pointer;
		line-height: 1;
	}

	.reorder-btn:hover {
		background: var(--color-accent-interactive);
		color: var(--color-surface-bg);
	}

	.transition-indicator {
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-strong);
		color: var(--color-text-secondary);
		font-size: 0.65rem;
		font-weight: 700;
		padding: 2px 5px;
		border-radius: 4px;
		cursor: pointer;
		white-space: nowrap;
		margin: 0 2px;
		z-index: 5;
		transition:
			transform 0.15s,
			background 0.15s;
	}

	.transition-indicator:hover {
		transform: scale(1.1);
		background: var(--color-brand-primary);
	}

	.audio-lane {
		background: var(--color-surface-bg);
	}

	.waveform-simulation {
		display: flex;
		align-items: center;
		gap: 2px;
		height: 100%;
		padding: 0 4px;
	}

	.wave-bar {
		flex: 1;
		background: var(--color-accent-interactive);
		opacity: 0.75;
		border-radius: 1px;
	}

	.voice-block {
		position: absolute;
		background: var(--color-brand-primary);
		border-color: var(--color-brand-primary);
	}

	/* Modal */
	.modal-backdrop {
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
	.modal-backdrop::backdrop {
		background: var(--color-surface-bg);
		opacity: 0.85;
	}
	.transport-btn,
	.inspector-tabs button,
	.close-btn {
		min-height: 44px;
		min-width: 44px;
	}

	.modal-card {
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

	.modal-header {
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 14px 18px;
		border-bottom: 1px solid var(--color-surface-overlay);
	}

	.modal-header h2 {
		font-size: 1rem;
		margin: 0;
		color: var(--color-text-primary);
	}

	.close-btn {
		background: transparent;
		border: none;
		color: var(--color-text-muted);
		font-size: 1.1rem;
		cursor: pointer;
	}

	.modal-body {
		padding: 16px 18px;
		overflow-y: auto;
		flex: 1;
	}

	.modal-description {
		font-size: 0.8rem;
		color: var(--color-text-muted);
		margin-top: 0;
		line-height: 1.4;
	}

	.json-code {
		background: var(--color-surface-bg);
		border: 1px solid var(--color-surface-overlay);
		border-radius: 6px;
		padding: 12px;
		font-family: var(--font-mono);
		font-size: 0.75rem;
		color: var(--color-accent-interactive);
		max-height: 300px;
		overflow-y: auto;
	}

	.modal-footer {
		display: flex;
		justify-content: flex-end;
		gap: 10px;
		padding: 12px 18px;
		border-top: 1px solid var(--color-surface-overlay);
	}

	/* Weekly Masters Bar */
	.weekly-masters-bar {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-4);
		background: var(--color-bg-surface-raised);
		border-bottom: 1px solid var(--color-border-subtle);
		overflow-x: auto;
	}

	.weekly-masters-label {
		font-family: var(--font-family-mono);
		font-size: 0.7rem;
		font-weight: 700;
		letter-spacing: 0.05em;
		color: var(--color-brand-primary);
		white-space: nowrap;
	}

	.weekly-masters-buttons {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}

	.weekly-master-btn {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: 4px 10px;
		background: var(--color-bg-surface);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		color: var(--color-text-primary);
		font-size: 0.75rem;
		cursor: pointer;
		transition: all 0.15s ease;
		white-space: nowrap;
	}

	.weekly-master-btn:hover {
		border-color: var(--color-brand-primary);
		background: var(--color-bg-surface-elevated);
		transform: translateY(-1px);
	}

	.weekly-master-btn.active {
		border-color: var(--color-brand-primary);
		background: var(--color-bg-surface-elevated);
	}

	.weekly-master-btn .master-num {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 18px;
		height: 18px;
		border-radius: 50%;
		background: var(--color-brand-primary);
		color: var(--color-bg-base);
		font-size: 0.65rem;
		font-weight: 800;
	}

	.weekly-master-btn .master-dur {
		font-family: var(--font-family-mono);
		font-size: 0.68rem;
		color: var(--color-brand-cyan);
	}

	/* Master Screening Room Modal */
	.master-screening-card {
		max-width: 900px;
		width: 90vw;
		background: var(--color-bg-surface);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-lg);
		box-shadow: 0 20px 40px rgba(0, 0, 0, 0.8);
		display: flex;
		flex-direction: column;
		max-height: 90vh;
	}

	.screening-title-wrap {
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}

	.screening-badge {
		font-family: var(--font-family-mono);
		font-size: 0.7rem;
		font-weight: 700;
		color: var(--color-bg-base);
		background: var(--color-brand-primary);
		padding: 2px 8px;
		border-radius: var(--radius-md);
		letter-spacing: 0.05em;
	}

	.screening-body {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		padding: var(--space-4);
		overflow-y: auto;
	}

	.screening-player-wrapper {
		width: 100%;
		aspect-ratio: 16 / 9;
		background: var(--color-bg-base);
		border-radius: var(--radius-md);
		overflow: hidden;
		border: 1px solid var(--color-border-subtle);
	}

	.screening-video {
		width: 100%;
		height: 100%;
		object-fit: contain;
	}

	.screening-meta-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: var(--space-3);
	}

	.screening-meta-grid .full-width {
		grid-column: 1 / -1;
	}

	.meta-item {
		display: flex;
		flex-direction: column;
		gap: 4px;
		background: var(--color-bg-base);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		padding: var(--space-2) var(--space-3);
	}

	.meta-label {
		font-family: var(--font-family-mono);
		font-size: 0.65rem;
		font-weight: 700;
		color: var(--color-text-muted);
		letter-spacing: 0.05em;
	}

	.meta-val {
		font-size: 0.8rem;
		color: var(--color-text-primary);
		margin: 0;
		line-height: 1.3;
	}

	.meta-tags {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.metric-tag {
		font-family: var(--font-family-mono);
		font-size: 0.7rem;
		background: var(--color-bg-surface-raised);
		border: 1px solid var(--color-border-subtle);
		padding: 2px 6px;
		border-radius: 4px;
		color: var(--color-brand-cyan);
	}

	.meta-code {
		font-family: var(--font-family-mono);
		font-size: 0.68rem;
		color: var(--color-brand-primary);
		word-break: break-all;
	}

	@media (max-width: 1000px) {
		.studio-body,
		.studio-body.with-copilot {
			grid-template-columns: minmax(0, 1fr);
			grid-template-rows: 360px 360px;
			grid-auto-rows: 480px;
			flex: none;
		}
		.smart-mix-bar,
		.smart-modes,
		.header-status,
		.transport-bar,
		.transport-buttons,
		.transport-toggles {
			flex-wrap: wrap;
			max-width: 100%;
		}
	}

	.splits-row {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.split-pill {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		background: var(--color-bg-surface-raised);
		border: 1px solid var(--color-border-subtle);
		padding: 3px 8px;
		border-radius: var(--radius-md);
		font-size: 0.72rem;
	}

	.split-pill .split-name {
		color: var(--color-text-primary);
		font-weight: 500;
	}

	.split-pill .split-pct {
		font-family: var(--font-family-mono);
		color: var(--color-brand-cyan);
		font-weight: 700;
	}
</style>
