<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onMount, onDestroy, tick, untrack } from 'svelte';
	import { beforeNavigate } from '$app/navigation';
	import { SvelteSet } from 'svelte/reactivity';
	import { Button } from '$lib/components/ui';
	import { VideoScrubOverlay, WorkspaceHeader } from '$lib/components/shared';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import type { BrandingContentTag, BrandingContextFlag } from '$lib/server/branding-reviews';
	import type { BrandingReviewItem, RebrandJob } from '$lib/server/branding-service';
	import type { AutopilotSnapshot } from '$lib/server/showrunner-autopilot';
	import type { SignalDeskHealth } from '$lib/server/research-validation';
	import { formatDuration } from '$lib/studio/shared';
	import { formatBytes } from '$lib/utils/format';
	import { publishOperatorContext } from '$lib/agent/telemetry';
	import type { AgentUiCommand } from '$lib/server/agent-os/types';

	interface Props {
		embedded?: boolean;
		onNavigateStation?: (station: string) => void;
		onDraftStateChange?: (state: { dirty: boolean; busy: boolean }) => void;
		onOpenCodrive?: (prefillPrompt?: string) => void;
	}
	let {
		embedded = false,
		onNavigateStation,
		onDraftStateChange
	}: Props = $props();

	let headerMenuOpen = $state(false);
	let videoStageHovered = $state(false);

	$effect(() => {
		if (!headerMenuOpen || typeof document === 'undefined') return;
		const onDocDown = (ev: MouseEvent) => {
			const el = ev.target instanceof Element ? ev.target : null;
			if (el?.closest('.branding-menu-wrap')) return;
			headerMenuOpen = false;
		};
		const onKey = (ev: KeyboardEvent) => {
			if (ev.key === 'Escape') {
				ev.preventDefault();
				ev.stopPropagation();
				headerMenuOpen = false;
			}
		};
		document.addEventListener('mousedown', onDocDown);
		document.addEventListener('keydown', onKey, true);
		return () => {
			document.removeEventListener('mousedown', onDocDown);
			document.removeEventListener('keydown', onKey, true);
		};
	});

	import {
		approvalBlocker,
		isFlagged,
		matchesReview,
		queryReviews,
		reviewSignals,
		reviewSorts,
		type ReviewFilter as Filter,
		type ReviewQuery
	} from '$lib/review-queue/branding';
	type FocusZone = 'monitor' | 'queue';

	const FILTERS: Array<{ id: Filter; label: string }> = [
		{ id: 'weekend', label: 'Weekend' },
		{ id: 'review', label: 'Needs review' },
		{ id: 'ready', label: 'QC clear' },
		{ id: 'needs_correction', label: 'Corrections' },
		{ id: 'no_handle', label: 'No handle' },
		{ id: 'flagged', label: 'Flagged' },
		{ id: 'premiere', label: 'Premieres' },
		{ id: 'bumper', label: 'Bumpers' },
		{ id: 'short_film', label: 'Short films' },
		{ id: 'episodic_short', label: 'Episodic shorts' },
		{ id: 'advisory', label: 'Advisory' },
		{ id: 'held', label: 'Held' },
		{ id: 'rejected', label: 'Rejected' },
		{ id: 'unbranded', label: 'Unbranded' },
		{ id: 'approved', label: 'Approved' },
		{ id: 'branded', label: 'Branded' },
		{ id: 'all', label: 'All' },
		{ id: 'test', label: 'Test' }
	];

	const CONTENT_TAG_OPTIONS: Array<{ id: BrandingContentTag; label: string; title: string }> = [
		{
			id: 'bumper',
			label: 'Bumper',
			title: 'Tag as Bumper (≤30s clips use handle-only branding template)'
		},
		{
			id: 'short_film',
			label: 'Short Film',
			title: 'Tag as Short Film for Show Compiler, Deep Catalog, and Showrunner metadata'
		},
		{
			id: 'episodic_short',
			label: 'Episodic Short',
			title: 'Tag as Episodic Short for Show Compiler, Deep Catalog, and Showrunner metadata'
		},
		{
			id: 'drug_use',
			label: 'Drug Use',
			title: 'Content warning: drug or cannabis use — visible in Show Compiler for programming'
		},
		{
			id: 'explicit_language',
			label: 'Explicit Language',
			title: 'Content warning: strong or explicit language — visible in Show Compiler for programming'
		},
		{
			id: 'suggestive_nudity',
			label: 'Partial Nudity',
			title: 'Content warning: suggestive themes or partial nudity — visible in Show Compiler for programming'
		},
		{
			id: 'sexually_explicit',
			label: 'Sexually Explicit',
			title: 'Content warning: sexually explicit content — visible in Show Compiler for programming'
		},
		{
			id: 'violence',
			label: 'Violence',
			title:
				'Content warning: violence or graphic imagery — visible in Show Compiler for programming'
		}
	];
	const CONTENT_TAG_LABEL: Record<BrandingContentTag, string> = {
		bumper: 'Bumper',
		short_film: 'Short Film',
		episodic_short: 'Episodic Short',
		drug_use: 'Drug Use',
		explicit_language: 'Explicit Language',
		suggestive_nudity: 'Partial Nudity',
		sexually_explicit: 'Sexually Explicit',
		violence: 'Violence'
	};

	const RESEARCH_READY = new Set(['verified', 'needs_review']);
	const RESEARCH_STATUS_LABEL: Record<string, string> = {
		pending: 'Not validated',
		verified: 'Verified',
		needs_review: 'Needs review',
		unverified: 'Unverified',
		unavailable: 'Unavailable'
	};
	const CONTEXT_FLAG_LABEL: Record<string, string> = {
		explicit_title_review: 'Explicit title',
		duration_over_10m: 'Long (>10m)',
		duration_under_30s: 'Short (<30s)',
		missing_audio_stream: 'No audio',
		missing_video_stream: 'No video stream',
		registry_hold: 'Registry hold',
		below_720p: 'Below 720p',
		vertical_aspect: 'Vertical',
		probe_error: 'Probe error'
	};
	const SAFETY_LABEL: Record<string, string> = {
		clear: 'Content clear',
		needs_review: 'Content review',
		blocked: 'Content blocked',
		unavailable: 'QC unavailable'
	};
	const RESEARCH_LINKS_KEY = 'branding_research_links_v1';

	function researchLabel(status: string): string {
		return RESEARCH_STATUS_LABEL[status] ?? status.replaceAll('_', ' ');
	}

	function researchReady(status: string): boolean {
		return RESEARCH_READY.has(status);
	}

	function safetyBadgeClass(status: string | undefined): string {
		if (status === 'clear') return 'ok';
		if (status === 'needs_review') return 'warn';
		if (status === 'blocked') return 'danger';
		return 'neutral';
	}

	function statusClass(status: string): string {
		if (status === 'verified') return 'ok';
		if (status === 'needs_review') return 'warn';
		if (status === 'unavailable') return 'danger';
		if (status === 'unverified') return 'muted';
		return 'neutral';
	}

	function readResearchLinks(): Record<string, string> {
		if (typeof window === 'undefined') return {};
		try {
			const raw = window.localStorage.getItem(RESEARCH_LINKS_KEY);
			if (!raw) return {};
			const parsed = JSON.parse(raw) as Record<string, unknown>;
			return Object.fromEntries(
				Object.entries(parsed).filter(
					(entry): entry is [string, string] => typeof entry[1] === 'string'
				)
			);
		} catch {
			return {};
		}
	}

	function persistResearchLinks(links: Record<string, string>): void {
		if (typeof window === 'undefined') return;
		try {
			window.localStorage.setItem(RESEARCH_LINKS_KEY, JSON.stringify(links));
		} catch {
			// Session-only fallback if storage is restricted.
		}
	}

	function isEditableTarget(target: EventTarget | null): boolean {
		if (!(target instanceof HTMLElement)) return false;
		const tag = target.tagName;
		if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
		return target.isContentEditable;
	}

	let items = $state<BrandingReviewItem[]>([]);
	let loading = $state(true);
	let error = $state('');
	let filter = $state<Filter>('review');
	let queueSort = $state<NonNullable<ReviewQuery['sort']>>('inventory');
	let queueSignal = $state<NonNullable<ReviewQuery['signal']> | ''>('');
	let conflictSha = $state('');
	let recoveredNote = $state('');
	let weekend = $state<{ id: string; total: number; missing: number[] } | null>(null);
	let batchWarning = $state('');
	let noteInput = $state<HTMLInputElement | null>(null);
	let batchLoaded = false;
	const pendingWeekend = $derived(queryReviews(items, { filter: 'weekend' }));
	const remainingSeconds = $derived(
		pendingWeekend.reduce((sum, i) => sum + (i.durationSeconds ?? 0), 0)
	);
	function restoreBatch() {
		if (!weekend) return;
		filter = 'weekend';
		search = '';
		queueSignal = '';
		queueSort = 'inventory';
		autoPlayOnSwitch = false;
		let resume: string | null = null;
		try {
			resume = localStorage.getItem('studio.review.' + weekend.id);
		} catch {
			batchWarning = 'Resume unavailable in this browser.';
		}
		const target = pendingWeekend.findIndex((row) => row.sourceSha256 === resume);
		selectByIndex(Math.max(0, target), false);
	}
	$effect(() => {
		if (!weekend || filter !== 'weekend' || !selectedItem || loading) return;
		try {
			localStorage.setItem('studio.review.' + weekend.id, selectedItem.sourceSha256);
		} catch {
			batchWarning = 'Resume unavailable in this browser.';
		}
	});
	async function timeNote() {
		if (!selectedItem) return;
		const note = [selectedItem.note.trimEnd(), '[' + formatDuration(currentTime) + '] ']
			.filter(Boolean)
			.join(' ');
		if (note.length > 2000) {
			error = 'Curator notes are limited to 2,000 characters.';
			return;
		}
		detailsOpen = true;
		updateField(selectedItem.sourceSha256, 'note', note);
		await tick();
		noteInput?.focus();
		noteInput?.setSelectionRange(note.length, note.length);
	}

	const queueSortLabels = {
		inventory: 'Intake order',
		priority: 'Flagged first',
		updated: 'Recently edited',
		artist: 'Artist A–Z',
		title: 'Title A–Z',
		longest: 'Longest first',
		shortest: 'Shortest first'
	};
	let search = $state('');
	let selectedSha = $state('');
	let selected = new SvelteSet<string>();

	let analyzing = $state(false);
	let validating = $state(false);
	let validatingSha = $state('');
	let savingSha = $state('');
	let autoSavedSha = $state('');
	let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
	let pendingAutosaveSha: string | null = null;
	let rerenderingSha = $state('');
	let syncingCatalog = $state(false);
	let researchSha = $state('');
	let researchLinks = $state<Record<string, string>>({});
	let job = $state<RebrandJob | null>(null);
	let jobTimer: ReturnType<typeof setTimeout> | null = null;
	let toast = $state('');
	let toastTimer: ReturnType<typeof setTimeout> | null = null;
	let baseline = $state<Record<string, string>>({});

	let focusZone = $state<FocusZone>('queue');
	let previewVariant = $state<'branded' | 'original'>('branded');
	let playerMuted = $state(false);
	let autoPlayOnSwitch = $state(true);
	let isPlaying = $state(false);
	let currentTime = $state(0);
	let mediaDuration = $state(0);
	let mediaVersion = $state(1);
	let seekPulse = $state('');
	let seekPulseTimer: ReturnType<typeof setTimeout> | null = null;
	let pendingAutoPlay = false;

	let previewVideoEl = $state<HTMLVideoElement | null>(null);
	let titleInputEl = $state<HTMLInputElement | null>(null);
	let queueListEl = $state<HTMLUListElement | null>(null);
	let detailsOpen = $state(false);

	interface AutopilotDiskUsage {
		intakeBytes: number;
		showrunnerCacheBytes: number;
		totalManagedCacheBytes: number;
		publishedWheelMp4Bytes: number;
	}
	let autopilot = $state<AutopilotSnapshot | null>(null);
	let autopilotDiskUsage = $state<AutopilotDiskUsage | null>(null);
	let autopilotBusy = $state(false);
	let autopilotDrawerOpen = $state(false);
	let autopilotPollTimer: ReturnType<typeof setInterval> | null = null;

	let signalHealth = $state<SignalDeskHealth | null>(null);
	let signalBusy = $state(false);
	let signalDrawerOpen = $state(false);
	let signalUrlDraft = $state('');
	let exaKeyDraft = $state('');

	interface CreatorDirEntry {
		creatorKey: string;
		displayName: string;
		primaryHandle: string;
		primaryPlatform: string;
		allHandles: Array<{ handle: string; platform: string; sourceUrl?: string }>;
		verificationSource: string;
		videoCount: number;
		missingHandleCount: number;
		brandedCount: number;
		sampleTitles: string[];
	}
	let creatorsDrawerOpen = $state(false);
	let creatorsDirectory = $state<CreatorDirEntry[]>([]);
	let creatorSearch = $state('');
	let creatorMissingOnly = $state(false);
	let creatorDrafts = $state<Record<string, string>>({});
	let creatorsBusy = $state(false);
	let creatorSavingKey = $state('');
	let handleResearchBusy = $state(false);
	let handleCandidates = $state<Array<{ handle: string; platform: string; sourceUrl?: string }>>([]);
	let handleCandidatesForArtist = $state('');

	const filteredCreatorsDirectory = $derived.by(() => {
		const needle = creatorSearch.trim().toLowerCase();
		return creatorsDirectory.filter((c) => {
			if (creatorMissingOnly && c.missingHandleCount <= 0) return false;
			if (!needle) return true;
			return `${c.displayName} ${c.primaryHandle} ${c.sampleTitles.join(' ')}`
				.toLowerCase()
				.includes(needle);
		});
	});

	function editableSignature(item: BrandingReviewItem): string {
		return JSON.stringify([
			item.label.title,
			item.label.artist,
			item.label.handle,
			item.label.platform,
			item.label.template,
			item.decision,
			item.note,
			item.reviewerName,
			Boolean(item.isPremiere),
			[...(item.contentTags ?? [])].sort(),
			[...(item.dismissedFlags ?? [])].sort()
		]);
	}

	function rememberBaseline(rows: BrandingReviewItem[]): void {
		baseline = Object.fromEntries(rows.map((item) => [item.sourceSha256, editableSignature(item)]));
	}

	const visible = $derived(
		queryReviews(items, {
			filter,
			query: search,
			sort: queueSort,
			signal: queueSignal || undefined
		})
	);

	let selectedFilePath = $state<string | null>(null);
	const selectedIndex = $derived(
		visible.findIndex((item) =>
			selectedFilePath ? item.filePath === selectedFilePath : item.sourceSha256 === selectedSha
		)
	);
	const selectedItem = $derived(visible[selectedIndex] ?? visible[0] ?? null);

	const realItems = $derived(items.filter((item) => !item.isTest));
	const filterCounts = $derived(
		Object.fromEntries(
			FILTERS.map(({ id }) => [id, items.filter((item) => matchesReview(item, id)).length])
		) as Record<Filter, number>
	);
	const blockedReason = $derived(
		filter === 'weekend' && selectedItem?.weekendChanged
			? 'This preview or credit changed. Recheck it outside the saved collection.'
			: selectedItem
				? approvalBlocker(selectedItem)
				: null
	);

	const readyCount = $derived(
		realItems.filter(
			(item) => item.decision === 'approved' && RESEARCH_READY.has(item.researchStatus)
		).length
	);
	const brandedCount = $derived(realItems.filter((item) => Boolean(item.brandedPath)).length);
	const dirtyRows = $derived(
		items.filter((item) => baseline[item.sourceSha256] !== editableSignature(item))
	);
	const selectedDirty = $derived(
		selectedItem
			? baseline[selectedItem.sourceSha256] !== editableSignature(selectedItem)
			: false
	);
	const busy = $derived(
		Boolean(
			savingSha ||
				validating ||
				validatingSha ||
				researchSha ||
				analyzing ||
				rerenderingSha ||
				syncingCatalog
		)
	);
	const ready = $derived(
		realItems.length > 0 && readyCount === realItems.length && dirtyRows.length === 0
	);
	$effect(() => onDraftStateChange?.({ dirty: dirtyRows.length > 0, busy }));

	// Stream live Branding & Review context to the Agent OS telemetry hub
	// (untrack currentTime so playback ontimeupdate 4x/sec never floods telemetry/SSE)
	let pendingSelectSha = '';
	let pendingSelectFilePath = '';
	let pendingPlayerCmd: Record<string, unknown> | null = null;
	let lastTelemetryTimeBucket = -1;

	$effect(() => {
		const drawers: string[] = [];
		if (creatorsDrawerOpen) drawers.push('creators');
		if (autopilotDrawerOpen) drawers.push('autopilot');
		if (signalDrawerOpen) drawers.push('signal');
		const snapshotTime = untrack(() => Math.round(currentTime * 10) / 10);
		publishOperatorContext({
			station: 'branding',
			subTab: 'review',
			selectedItemId: selectedItem?.sourceSha256 ?? null,
			selectedTitle: selectedItem?.label.title ?? null,
			selectedArtist: selectedItem?.label.artist ?? null,
			selectedHandle: selectedItem?.label.handle ?? null,
			filter,
			search: search || null,
			dirty: selectedDirty,
			openDrawers: drawers,
			player: selectedItem
				? {
						currentTime: snapshotTime,
						duration: effectiveDuration,
						isPlaying,
						muted: playerMuted,
						variant: effectivePreviewVariant
					}
				: null
		});
	});

	function applyPlayerCommand(payload: Record<string, unknown>): void {
		const action = String(payload.action ?? '');
		if (action === 'variant') {
			const variant = payload.variant === 'original' ? 'original' : 'branded';
			previewVariant = variant;
			flashSeekPulse(variant === 'branded' ? 'Branded' : 'Original');
			return;
		}
		if (!previewVideoEl || previewVideoEl.readyState < 1) {
			pendingPlayerCmd = payload;
			return;
		}
		if (action === 'play') void previewVideoEl.play().catch(() => {});
		else if (action === 'pause') previewVideoEl.pause();
		else if (action === 'intro') jumpIntro();
		else if (action === 'outro') jumpOutroLabel();
		else if (action === 'seek' && typeof payload.seconds === 'number') {
			seekPreview(payload.seconds, formatDuration(payload.seconds), true);
		}
	}

	function handleAgentUiCommand(event: Event): void {
		const cmd = (event as CustomEvent<AgentUiCommand>).detail;
		if (!cmd) return;
		if (cmd.payload?.station && cmd.payload.station !== 'branding') return;
		if (cmd.type === 'select_item') {
			const sha =
				typeof cmd.payload.sourceSha256 === 'string'
					? cmd.payload.sourceSha256
					: typeof cmd.payload.itemId === 'string'
						? cmd.payload.itemId
						: '';
			const filePath = typeof cmd.payload.filePath === 'string' ? cmd.payload.filePath : '';
			const match = items.find(
				(row) => (sha && row.sourceSha256 === sha) || (filePath && row.filePath === filePath)
			);
			if (match) {
				pendingSelectSha = '';
				pendingSelectFilePath = '';
				selectItem(match, 'monitor');
			} else if (sha || filePath) {
				pendingSelectSha = sha;
				pendingSelectFilePath = filePath;
			}
		} else if (cmd.type === 'player_control') {
			applyPlayerCommand(cmd.payload);
		} else if (cmd.type === 'open_drawer') {
			const drawer = String(cmd.payload.drawer ?? '');
			creatorsDrawerOpen = drawer === 'creators';
			autopilotDrawerOpen = drawer === 'autopilot';
			signalDrawerOpen = drawer === 'signal';
			if (drawer === 'creators') void loadCreatorDirectory();
		} else if (cmd.type === 'close_drawers') {
			creatorsDrawerOpen = false;
			autopilotDrawerOpen = false;
			signalDrawerOpen = false;
		} else if (cmd.type === 'set_filter') {
			const nextFilter = cmd.payload.filter;
			const sort = reviewSorts.find((key) => key === cmd.payload.sort);
			if (sort) queueSort = sort;
			if (cmd.payload.signal !== undefined)
				queueSignal = reviewSignals.find((key) => key === cmd.payload.signal) ?? '';
			if (typeof nextFilter === 'string' && FILTERS.some((entry) => entry.id === nextFilter)) {
				filter = nextFilter as Filter;
			}
			if (typeof cmd.payload.search === 'string') {
				search = cmd.payload.search;
			}
		} else if (cmd.type === 'refresh_station') {
			if (typeof cmd.payload.selectItemId === 'string') {
				pendingSelectSha = cmd.payload.selectItemId;
			}
			if (typeof cmd.payload.jobId === 'string' && cmd.payload.jobId) {
				const jid = cmd.payload.jobId;
				void fetch(`/api/branding/jobs/${encodeURIComponent(jid)}`)
					.then((r) => r.json())
					.then((d) => {
						if (d?.ok && d.job) {
							job = d.job;
							if (d.job.status === 'running') pollJob();
						}
					})
					.catch(() => {});
			}
			if (dirtyRows.length === 0) void load();
			void loadAutopilot(true);
		}
	}

	beforeNavigate((navigation) => {
		if (dirtyRows.length > 0 && !window.confirm('Leave with unsaved label edits?')) {
			navigation.cancel();
		}
	});

	const selectedResearchReady = $derived(
		selectedItem ? researchReady(selectedItem.researchStatus) : false
	);
	const approvedRealCount = $derived(
		realItems.filter((item) => item.decision === 'approved').length
	);
	const rebrandLabel = $derived(
		selected.size
			? `Re-brand selected (${selected.size})`
			: `Re-brand all approved (${approvedRealCount})`
	);
	const effectivePreviewVariant = $derived<'branded' | 'original'>(
		selectedItem?.brandedPath && previewVariant === 'branded' ? 'branded' : 'original'
	);
	const previewSrc = $derived(
		selectedItem
			? `/api/branding/media?sha=${encodeURIComponent(selectedItem.sourceSha256)}&variant=${effectivePreviewVariant}&v=${mediaVersion}${effectivePreviewVariant === 'branded' && selectedItem.previewSha256 ? '&preview=' + selectedItem.previewSha256 : ''}`
			: ''
	);
	const effectiveDuration = $derived(
		mediaDuration > 0 ? mediaDuration : (selectedItem?.durationSeconds ?? 0)
	);
	const progressPct = $derived(
		effectiveDuration > 0 ? Math.min(100, Math.max(0, (currentTime / effectiveDuration) * 100)) : 0
	);
	const isShortEpisodicActive = $derived(
		selectedItem?.label.template === 'short-episodic' ||
			(selectedItem?.contentTags ?? []).some((t) => t === 'short_film' || t === 'episodic_short')
	);
	const creditWindowSec = $derived(isShortEpisodicActive ? 8.2 : 5);
	const introWindowPct = $derived(
		effectiveDuration > 0 ? Math.min(25, (creditWindowSec / effectiveDuration) * 100) : 0
	);
	const outroWindowPct = $derived(
		effectiveDuration > 0 ? Math.min(25, (creditWindowSec / effectiveDuration) * 100) : 0
	);

	function warnUnsaved(event: BeforeUnloadEvent): void {
		if (dirtyRows.length > 0) {
			event.preventDefault();
			event.returnValue = '';
		}
	}

	function flashSeekPulse(label: string): void {
		seekPulse = label;
		if (seekPulseTimer) clearTimeout(seekPulseTimer);
		seekPulseTimer = setTimeout(() => (seekPulse = ''), 1200);
	}

	async function scrollActiveRowIntoView(): Promise<void> {
		await tick();
		const activeEl = queueListEl?.querySelector<HTMLElement>('.queue-row.active');
		// Scroll only the list. Scrolling all its ancestors on narrow screens hid the player.
		if (!queueListEl || !activeEl) return;
		const list = queueListEl.getBoundingClientRect();
		const row = activeEl.getBoundingClientRect();
		if (row.top < list.top) queueListEl.scrollTop += row.top - list.top;
		else if (row.bottom > list.bottom) queueListEl.scrollTop += row.bottom - list.bottom;
		if (window.matchMedia('(max-width: 1080px)').matches && filter === 'weekend') {
			const grid = queueListEl.closest<HTMLElement>('.studio-grid');
			if (grid) grid.scrollTop = 0;
		}
	}

	function flushPendingAutosave(): void {
		if (autosaveTimer) {
			clearTimeout(autosaveTimer);
			autosaveTimer = null;
		}
		const sha = pendingAutosaveSha;
		pendingAutosaveSha = null;
		if (!sha) return;
		const row = items.find((item) => item.sourceSha256 === sha);
		if (row && dirtyRows.some((d) => d.sourceSha256 === sha) && savingSha !== sha && rerenderingSha !== sha) {
			void saveItem(row, row.decision, { silent: true });
		}
	}

	function scheduleAutosave(sha: string, delayMs = 850): void {
		if (pendingAutosaveSha && pendingAutosaveSha !== sha) {
			flushPendingAutosave();
		}
		pendingAutosaveSha = sha;
		if (autosaveTimer) clearTimeout(autosaveTimer);
		autosaveTimer = setTimeout(() => {
			flushPendingAutosave();
		}, delayMs);
	}

	function selectByIndex(index: number, shouldPlay = autoPlayOnSwitch): void {
		flushPendingAutosave();
		const target = visible[index];
		if (!target) return;
		pendingAutoPlay = shouldPlay;
		currentTime = 0;
		mediaDuration = target.durationSeconds ?? 0;
		isPlaying = false;
		selectedFilePath = target.filePath;
		selectedSha = target.sourceSha256;
		void scrollActiveRowIntoView();
	}

	function selectItem(item: BrandingReviewItem, zone: FocusZone = 'queue'): void {
		focusZone = zone;
		if (selectedFilePath === item.filePath && selectedSha === item.sourceSha256) return;
		flushPendingAutosave();
		pendingAutoPlay = autoPlayOnSwitch;
		currentTime = 0;
		mediaDuration = item.durationSeconds ?? 0;
		isPlaying = false;
		selectedFilePath = item.filePath;
		selectedSha = item.sourceSha256;
		void scrollActiveRowIntoView();
	}

	async function quickTriage(
		item: BrandingReviewItem,
		decision: BrandingReviewItem['decision'],
		advance = true
	): Promise<void> {
		if (savingSha === item.sourceSha256) return;
		if (decision === 'approved') {
			const reason =
				filter === 'weekend' && item.weekendChanged
					? 'Review changed media or credits outside this collection.'
					: approvalBlocker(item);
			if (reason) {
				error = reason;
				return;
			}
		}
		// Capture the successor before saving. An updated row may move under the active sort.
		const currentIdx = visible.findIndex((row) => row.sourceSha256 === item.sourceSha256);
		const successor = visible[currentIdx + 1]?.sourceSha256;
		const ok = await saveItem(item, decision, { silent: true });
		if (!ok) return;
		const label = {
			approved: 'Approved',
			held: 'Held',
			rejected: 'Rejected',
			pending: 'Reopened',
			needs_correction: 'Needs correction'
		}[decision];
		flashSeekPulse(label);
		showToast(`${label} · ${item.label.title}`);
		if (
			advance &&
			visible.length &&
			(!selectedSha || selectedSha === item.sourceSha256 || selectedIndex < 0)
		) {
			const next = visible.findIndex((row) => row.sourceSha256 === successor);
			selectByIndex(
				next >= 0 ? next : Math.min(Math.max(0, currentIdx), visible.length - 1),
				autoPlayOnSwitch
			);
		}
	}

	function seekPreview(targetSeconds: number, label?: string, playAfter = true): void {
		const el = previewVideoEl;
		const dur =
			el && Number.isFinite(el.duration) && el.duration > 0 ? el.duration : effectiveDuration;
		const clamped =
			targetSeconds < 0 ? Math.max(0, dur + targetSeconds) : Math.min(Math.max(0, targetSeconds), dur || 0);
		if (el) {
			el.currentTime = clamped;
			currentTime = clamped;
			if (playAfter) void el.play().catch(() => {});
		}
		if (label) flashSeekPulse(label);
	}

	function skipBy(deltaSeconds: number): void {
		const el = previewVideoEl;
		const base = el ? el.currentTime : currentTime;
		const target = base + deltaSeconds;
		seekPreview(
			target,
			deltaSeconds > 0 ? `+${deltaSeconds}s` : `${deltaSeconds}s`,
			autoPlayOnSwitch || isPlaying
		);
	}

	function jumpIntro(): void {
		seekPreview(0, 'Intro · 0:00', true);
	}

	function jumpOutroLabel(): void {
		if (isShortEpisodicActive) {
			// Position ~8.4s before end so the operator sees the full right->center->7s hold->left outro slide
			seekPreview(-8.4, 'Outro · -8.4s', true);
		} else {
			// Position ~5.5s before end so the operator sees the closing label fade cleanly in at -5.0s
			seekPreview(-5.5, 'Outro · -5.5s', true);
		}
	}

	function togglePlayPause(): void {
		if (!previewVideoEl) return;
		if (previewVideoEl.paused) void previewVideoEl.play().catch(() => {});
		else previewVideoEl.pause();
	}

	function handleScrubPointer(event: MouseEvent): void {
		const track = event.currentTarget as HTMLElement;
		const rect = track.getBoundingClientRect();
		if (rect.width <= 0 || effectiveDuration <= 0) return;
		const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
		seekPreview(ratio * effectiveDuration, formatDuration(ratio * effectiveDuration), isPlaying);
	}

	function handleScrubKey(event: KeyboardEvent): void {
		if (event.key === 'ArrowRight') {
			event.preventDefault();
			event.stopPropagation();
			skipBy(10);
		} else if (event.key === 'ArrowLeft') {
			event.preventDefault();
			event.stopPropagation();
			skipBy(-10);
		} else if (event.key === 'Home') {
			event.preventDefault();
			event.stopPropagation();
			jumpIntro();
		} else if (event.key === 'End') {
			event.preventDefault();
			event.stopPropagation();
			jumpOutroLabel();
		}
	}

	function toggleFullscreen(): void {
		if (!previewVideoEl) return;
		if (document.fullscreenElement) {
			void document.exitFullscreen().catch(() => {});
		} else {
			void previewVideoEl.requestFullscreen?.().catch(() => {});
		}
	}

	function handleGlobalKeydown(event: KeyboardEvent): void {
		if (event.defaultPrevented) return;
		if (document.querySelector('dialog[open]')) return;
		const targetEl = event.target instanceof Element ? event.target : null;
		const inCodriveRail = Boolean(targetEl?.closest('.codrive-rail'));
		if (
			event.key === 'Escape' &&
			!event.metaKey &&
			!event.ctrlKey &&
			!event.altKey &&
			inCodriveRail &&
			(creatorsDrawerOpen || autopilotDrawerOpen || signalDrawerOpen)
		) {
			event.preventDefault();
			creatorsDrawerOpen = false;
			autopilotDrawerOpen = false;
			signalDrawerOpen = false;
			return;
		}
		// Never hijack keys while operator is interacting with Co-Drive rail, top dock, or dialogs
		if (inCodriveRail || targetEl?.closest('.dock-stage, .dock-peek-shell, dialog')) return;

		if (event.metaKey || event.ctrlKey) {
			if (
				event.key === 'Enter' &&
				selectedItem &&
				isEditableTarget(event.target) &&
				targetEl?.closest('.editor-card')
			) {
				event.preventDefault();
				void saveAndRerender(selectedItem);
			}
			return;
		}
		if (event.altKey) return;

		if (event.key === 'Escape') {
			if (isEditableTarget(event.target)) {
				(event.target as HTMLElement).blur();
				return;
			}
			if (creatorsDrawerOpen || autopilotDrawerOpen || signalDrawerOpen) {
				event.preventDefault();
				creatorsDrawerOpen = false;
				autopilotDrawerOpen = false;
				signalDrawerOpen = false;
				return;
			}
		}
		if (isEditableTarget(event.target)) return;

		const onInteractiveControl = Boolean(
			targetEl?.closest('button, a, summary, [role="button"], [role="tab"], input[type="checkbox"]')
		);

		if (event.key === 'ArrowDown') {
			event.preventDefault();
			const next = selectedIndex < 0 ? 0 : Math.min(visible.length - 1, selectedIndex + 1);
			if (next !== selectedIndex || selectedIndex < 0) selectByIndex(next, autoPlayOnSwitch);
			return;
		}
		if (event.key === 'ArrowUp') {
			event.preventDefault();
			const prev = selectedIndex <= 0 ? 0 : selectedIndex - 1;
			if (prev !== selectedIndex) selectByIndex(prev, autoPlayOnSwitch);
			return;
		}
		if (event.key === 'ArrowLeft') {
			event.preventDefault();
			if (focusZone === 'queue' || event.shiftKey) {
				jumpIntro();
			} else {
				skipBy(-10);
			}
			return;
		}
		if (event.key === 'ArrowRight') {
			event.preventDefault();
			if (focusZone === 'queue' || event.shiftKey) {
				jumpOutroLabel();
			} else {
				skipBy(10);
			}
			return;
		}
		if ((event.key === ' ' || event.code === 'Space') && !onInteractiveControl) {
			event.preventDefault();
			togglePlayPause();
			return;
		}
		if (event.key === 'Home' || event.key === '0') {
			event.preventDefault();
			jumpIntro();
			return;
		}
		if (event.key === 'End') {
			event.preventDefault();
			jumpOutroLabel();
			return;
		}
		if (event.key === 'm' || event.key === 'M') {
			event.preventDefault();
			playerMuted = !playerMuted;
			flashSeekPulse(playerMuted ? 'Muted' : 'Sound on');
			return;
		}
		if (event.key === 'b' || event.key === 'B') {
			if (selectedItem?.brandedPath) {
				event.preventDefault();
				previewVariant = previewVariant === 'branded' ? 'original' : 'branded';
				flashSeekPulse(previewVariant === 'branded' ? 'Branded' : 'Original');
			}
			return;
		}
		if (event.key === 'e' || event.key === 'E') {
			if (titleInputEl) {
				event.preventDefault();
				titleInputEl.focus();
				titleInputEl.select();
			}
			return;
		}
		if (event.repeat) return;
		if (
			selectedItem &&
			!onInteractiveControl &&
			['c', 'r', 't'].includes(event.key.toLowerCase())
		) {
			event.preventDefault();
			if (event.key.toLowerCase() === 't') void timeNote();
			else if (event.key.toLowerCase() === 'c') void quickTriage(selectedItem, 'needs_correction');
			else if (window.confirm('Reject “' + selectedItem.label.title + '” and advance?'))
				void quickTriage(selectedItem, 'rejected');
			return;
		}
		// Rapid single-key triage: A = Approve & Next, H = Hold & Next
		if (
			(event.key === 'a' || event.key === 'A') &&
			!event.metaKey &&
			!event.ctrlKey &&
			!event.altKey
		) {
			if (
				selectedItem &&
				selectedResearchReady &&
				Boolean(selectedItem.brandedPath) &&
				savingSha !== selectedItem.sourceSha256 &&
				!onInteractiveControl
			) {
				event.preventDefault();
				void quickTriage(selectedItem, 'approved', true);
			}
			return;
		}
		if ((event.key === 'h' || event.key === 'H') && !event.metaKey && !event.ctrlKey && !event.altKey) {
			if (selectedItem && !onInteractiveControl) {
				event.preventDefault();
				void quickTriage(selectedItem, 'held', true);
			}
			return;
		}
		if ((event.key === 'p' || event.key === 'P') && !event.metaKey && !event.ctrlKey && !event.altKey) {
			if (selectedItem && !onInteractiveControl) {
				event.preventDefault();
				void togglePremiere(selectedItem);
			}
			return;
		}
		// Use 'Z' (never native Tab) to toggle Queue/Monitor arrow-key mode so keyboard navigation stays WCAG 2.1.2 compliant
		if (event.key === 'z' || event.key === 'Z') {
			event.preventDefault();
			focusZone = focusZone === 'queue' ? 'monitor' : 'queue';
			flashSeekPulse(focusZone === 'queue' ? 'Queue · Intro/Outro' : 'Monitor · ±10s');
		}
	}

	onMount(() => {
		researchLinks = readResearchLinks();
		window.addEventListener('beforeunload', warnUnsaved);
		window.addEventListener('keydown', handleGlobalKeydown);
		window.addEventListener('agent-os:ui-command', handleAgentUiCommand);
		window.dispatchEvent(new CustomEvent('agent-os:station-ready', { detail: { station: 'branding' } }));
		void load();
		void loadAutopilot();
		void loadSignalHealth();
		autopilotPollTimer = setInterval(() => {
			void loadAutopilot(true);
		}, 30_000);
	});
	onDestroy(() => {
		if (autosaveTimer) clearTimeout(autosaveTimer);
		if (jobTimer) clearTimeout(jobTimer);
		if (toastTimer) clearTimeout(toastTimer);
		if (seekPulseTimer) clearTimeout(seekPulseTimer);
		if (autopilotPollTimer) clearInterval(autopilotPollTimer);
		if (typeof window !== 'undefined') {
			window.removeEventListener('beforeunload', warnUnsaved);
			window.removeEventListener('keydown', handleGlobalKeydown);
			window.removeEventListener('agent-os:ui-command', handleAgentUiCommand);
			window.dispatchEvent(
				new CustomEvent('agent-os:station-unmounted', { detail: { station: 'branding' } })
			);
			publishOperatorContext({
				selectedItemId: null,
				selectedTitle: null,
				selectedArtist: null,
				selectedHandle: null,
				filter: null,
				search: null,
				dirty: false,
				openDrawers: [],
				player: null
			});
		}
	});

	async function loadAutopilot(silent = false): Promise<void> {
		try {
			const response = await fetch('/api/local/showrunner/autopilot');
			if (!response.ok) return;
			const data = (await response.json()) as AutopilotSnapshot & {
				ok?: boolean;
				diskUsage?: AutopilotDiskUsage;
			};
			if (!data.ok) return;
			const prevBranded = autopilot?.stats.videosBranded ?? 0;
			autopilot = data;
			if (data.diskUsage) autopilotDiskUsage = data.diskUsage;
			if (silent && data.stats.videosBranded > prevBranded && dirtyRows.length === 0) {
				void load();
			}
		} catch {
			// Ignore transient poll read failures
		}
	}

	async function autopilotAction(
		action: 'poll_now' | 'pause' | 'resume' | 'update' | 'sweep_disk',
		config?: Record<string, unknown>
	): Promise<void> {
		autopilotBusy = true;
		error = '';
		try {
			const response = await fetch('/api/local/showrunner/autopilot', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(config ? { action, config } : { action })
			});
			const data = (await response.json().catch(() => ({}))) as AutopilotSnapshot & {
				ok?: boolean;
				message?: string;
				diskUsage?: AutopilotDiskUsage;
				sweep?: { freedBytes?: number };
			};
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Auto-Pilot request failed');
			autopilot = data;
			if (data.diskUsage) autopilotDiskUsage = data.diskUsage;
			if (action === 'poll_now') {
				const latest = data.recentEvents[0]?.message;
				showToast(latest || 'Showrunner poll complete.');
				if (dirtyRows.length === 0) void load();
			} else if (action === 'sweep_disk') {
				const freed = data.sweep?.freedBytes ?? 0;
				showToast(
					freed > 0
						? `Disk sweep reclaimed ${formatBytes(freed)}.`
						: 'Disk sweep complete — cache is within limits.'
				);
			} else if (action === 'pause') {
				showToast('Showrunner Auto-Pilot paused.');
			} else if (action === 'resume') {
				showToast('Showrunner Auto-Pilot resumed.');
			} else {
				showToast('Auto-Pilot settings saved.');
			}
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			autopilotBusy = false;
		}
	}

	async function loadSignalHealth(): Promise<void> {
		signalBusy = true;
		try {
			const response = await fetch('/api/branding/signal-health');
			if (!response.ok) return;
			const data = (await response.json()) as SignalDeskHealth & { ok?: boolean };
			if (!data.ok) return;
			signalHealth = data;
			if (!signalUrlDraft) signalUrlDraft = data.url;
		} catch {
			// Keep existing state
		} finally {
			signalBusy = false;
		}
	}

	async function saveSignalDesk(): Promise<void> {
		signalBusy = true;
		error = '';
		try {
			const payload: Record<string, string> = { url: signalUrlDraft.trim() };
			if (exaKeyDraft.trim()) payload.exaApiKey = exaKeyDraft.trim();
			const response = await fetch('/api/branding/signal-health', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(payload)
			});
			const data = (await response.json()) as SignalDeskHealth & {
				ok?: boolean;
				message?: string;
			};
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Could not save SIGNAL settings');
			signalHealth = data;
			signalUrlDraft = data.url;
			exaKeyDraft = '';
			showToast(
				data.connected
					? `Connected to SIGNAL Desk (${data.url})${data.exaConfigured ? ' · Exa search active' : ''}.`
					: `Saved ${data.url} — SIGNAL Desk currently offline.`
			);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			signalBusy = false;
		}
	}

	async function loadCreatorDirectory(): Promise<void> {
		creatorsBusy = true;
		try {
			const res = await fetch('/api/branding/creators');
			const data = (await res.json()) as {
				ok?: boolean;
				creators?: CreatorDirEntry[];
			};
			if (!res.ok || !data.ok || !Array.isArray(data.creators)) return;
			creatorsDirectory = data.creators;
			const nextDrafts: Record<string, string> = { ...creatorDrafts };
			for (const c of data.creators) {
				if (nextDrafts[c.creatorKey] === undefined) {
					nextDrafts[c.creatorKey] = c.primaryHandle;
				}
			}
			creatorDrafts = nextDrafts;
		} catch {
			// Best-effort directory fetch
		} finally {
			creatorsBusy = false;
		}
	}

	async function saveCreatorDirectoryRow(entry: CreatorDirEntry, rebrand = true): Promise<void> {
		const rawHandle = (creatorDrafts[entry.creatorKey] ?? '').trim();
		if (!rawHandle) {
			error = `Enter a social handle or profile URL for ${entry.displayName}.`;
			return;
		}
		creatorSavingKey = entry.creatorKey;
		error = '';
		try {
			const res = await fetch('/api/branding/creators', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					action: 'save',
					displayName: entry.displayName,
					handle: rawHandle,
					platform: entry.primaryPlatform || 'X',
					cascade: true,
					overwriteExisting: true,
					rebrand
				})
			});
			const data = (await res.json()) as {
				ok?: boolean;
				message?: string;
				updatedCount?: number;
				job?: RebrandJob | null;
				creators?: CreatorDirEntry[];
			};
			if (!res.ok || !data.ok) throw new Error(data.message ?? 'Could not save creator handle');
			if (Array.isArray(data.creators)) creatorsDirectory = data.creators;
			if (data.job) {
				job = data.job;
				pollJob();
			}
			showToast(
				`Saved handle for ${entry.displayName} · updated ${data.updatedCount ?? 0} video(s)${data.job ? ' & started re-render.' : '.'}`
			);
			await load();
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			creatorSavingKey = '';
		}
	}

	async function syncAllCreatorAttributions(rebrand = true): Promise<void> {
		creatorsBusy = true;
		error = '';
		try {
			const res = await fetch('/api/branding/creators', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'sync_all', rebrand })
			});
			const data = (await res.json()) as {
				ok?: boolean;
				message?: string;
				updatedVideosCount?: number;
				job?: RebrandJob | null;
				creators?: CreatorDirEntry[];
			};
			if (!res.ok || !data.ok) throw new Error(data.message ?? 'Attribution sync failed');
			if (Array.isArray(data.creators)) {
				creatorsDirectory = data.creators;
				const nextDrafts: Record<string, string> = {};
				for (const c of data.creators) nextDrafts[c.creatorKey] = c.primaryHandle;
				creatorDrafts = nextDrafts;
			}
			if (data.job) {
				job = data.job;
				pollJob();
			}
			showToast(
				`Synced creator handles · updated ${data.updatedVideosCount ?? 0} video(s)${data.job ? ' & started re-brand.' : '.'}`
			);
			await load();
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			creatorsBusy = false;
		}
	}

	async function researchHandleForItem(item: BrandingReviewItem): Promise<void> {
		const artist = item.label.artist.trim();
		if (!artist) return;
		handleResearchBusy = true;
		handleCandidates = [];
		handleCandidatesForArtist = artist;
		error = '';
		try {
			const res = await fetch('/api/branding/creators', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					action: 'research',
					artist,
					featuredWork: item.label.title
				})
			});
			const data = (await res.json()) as {
				ok?: boolean;
				message?: string;
				candidates?: Array<{ handle: string; platform: string; sourceUrl?: string }>;
				exaConfigured?: boolean;
			};
			if (!res.ok || !data.ok) throw new Error(data.message ?? 'Handle lookup failed');
			handleCandidates = data.candidates ?? [];
			if (handleCandidates.length > 0) {
				showToast(`Found ${handleCandidates.length} handle candidate(s) for ${artist}.`);
			} else {
				showToast(
					data.exaConfigured
						? `No public handle found for ${artist}. Enter manually to save across all videos.`
						: `No public handle found via DuckDuckGo for ${artist}. Add an Exa key in SIGNAL Desk or enter manually.`
				);
			}
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			handleResearchBusy = false;
		}
	}

	function autopilotPillLabel(): string {
		if (!autopilot) return 'Auto-Pilot';
		if (autopilot.state === 'processing') return 'Auto-Pilot · Branding…';
		if (autopilot.running || autopilot.state === 'polling') return 'Auto-Pilot · Polling…';
		if (!autopilot.config.enabled || autopilot.state === 'paused') return 'Auto-Pilot · Paused';
		if (autopilot.state === 'disconnected') return 'Auto-Pilot · Connect Showrunner';
		if (autopilot.state === 'error') return 'Auto-Pilot · Attention';
		return `Auto-Pilot · ${autopilot.config.intervalMinutes}m`;
	}

	function showToast(message: string): void {
		toast = message;
		if (toastTimer) clearTimeout(toastTimer);
		toastTimer = setTimeout(() => (toast = ''), 4000);
	}

	async function load(): Promise<void> {
		if (dirtyRows.length > 0) {
			error = 'Save or discard your edits before reloading.';
			return;
		}
		loading = true;
		error = '';
		try {
			const response = await fetch('/api/branding/review');
			const data = await response.json();
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Branding review unavailable');
			items = data.items;
			rememberBaseline(items);
			weekend = data.weekend ?? null;
			batchWarning = data.weekendError ?? '';
			if (
				!batchLoaded &&
				weekend &&
				!pendingSelectSha &&
				!pendingSelectFilePath &&
				pendingWeekend.length
			)
				restoreBatch();
			batchLoaded = true;
			if (pendingSelectSha || pendingSelectFilePath) {
				const deferred = items.find(
					(item) =>
						(pendingSelectSha && item.sourceSha256 === pendingSelectSha) ||
						(pendingSelectFilePath && item.filePath === pendingSelectFilePath)
				);
				pendingSelectSha = '';
				pendingSelectFilePath = '';
				if (deferred) {
					selectItem(deferred, 'monitor');
				}
			}
			if (!selectedSha || !items.some((item) => item.sourceSha256 === selectedSha)) {
				const first = items.find((item) => !item.isTest) ?? items[0];
				if (first) {
					selectedSha = first.sourceSha256;
					mediaDuration = first.durationSeconds ?? 0;
					pendingAutoPlay = autoPlayOnSwitch;
				}
			}
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			loading = false;
		}
	}

	function toggleSelected(sha: string): void {
		if (selected.has(sha)) selected.delete(sha);
		else selected.add(sha);
	}

	function updateField(
		sha: string,
		field: 'title' | 'artist' | 'handle' | 'platform' | 'template' | 'note' | 'reviewerName',
		value: string
	): void {
		items = items.map((item) => {
			if (item.sourceSha256 !== sha) return item;
			if (field === 'note' || field === 'reviewerName') {
				return { ...item, saved: false, [field]: value };
			}
			return {
				...item,
				saved: false,
				brandedPath: null,
				label: { ...item.label, [field]: value },
				...(item.decision === 'approved' ? { decision: 'pending' as const } : {}),
				...(['title', 'artist', 'handle'].includes(field)
					? { researchStatus: 'pending' as const, research: null }
					: {})
			};
		});
		scheduleAutosave(sha, 850);
	}

	function setDecision(item: BrandingReviewItem, decision: BrandingReviewItem['decision']): void {
		void quickTriage(item, decision, false);
	}

	async function reloadConflictingRow(keepNote = false): Promise<void> {
		const sha = conflictSha;
		if (!sha || savingSha) return;
		try {
			const response = await fetch('/api/branding/review', { cache: 'no-store' });
			const data = await response.json();
			const row = data.items?.find((entry: BrandingReviewItem) => entry.sourceSha256 === sha);
			if (!response.ok || !row) throw new Error('The saved video is unavailable.');
			const draft = items.find((entry) => entry.sourceSha256 === sha)?.note ?? '';
			if (keepNote && draft && draft !== row.note) recoveredNote = draft;
			items = items.map((entry) => (entry.sourceSha256 === sha ? row : entry));
			baseline = { ...baseline, [sha]: editableSignature(row) };
			conflictSha = '';
			error = '';
			showToast('Loaded the latest saved review.');
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		}
	}

	async function togglePremiere(item: BrandingReviewItem): Promise<void> {
		const nextPremiere = !item.isPremiere;
		const updated: BrandingReviewItem = { ...item, isPremiere: nextPremiere, saved: false };
		items = items.map((row) => (row.sourceSha256 === item.sourceSha256 ? updated : row));
		const ok = await saveItem(updated, updated.decision, { silent: true });
		if (ok) {
			flashSeekPulse(nextPremiere ? '★ Premiere' : 'Premiere off');
			showToast(
				nextPremiere
					? `Tagged "${item.label.title}" as World Premiere for Show Compiler.`
					: `Removed Premiere tag from "${item.label.title}".`
			);
		} else {
			items = items.map((row) =>
				row.sourceSha256 === item.sourceSha256 ? { ...row, isPremiere: item.isPremiere } : row
			);
		}
	}

	async function toggleContentTag(item: BrandingReviewItem, tag: BrandingContentTag): Promise<void> {
		const prevTags = item.contentTags ?? [];
		const prevTemplate = item.label.template;
		const hasTag = prevTags.includes(tag);
		const nextTags: BrandingContentTag[] = hasTag
			? prevTags.filter((t) => t !== tag)
			: [...prevTags, tag];
		const hasBumperTag = nextTags.includes('bumper');
		const hasNarrativeTag =
			nextTags.includes('short_film') || nextTags.includes('episodic_short');
		const nextTemplate =
			tag === 'bumper'
				? hasBumperTag
					? 'bumper'
					: prevTemplate === 'bumper'
						? hasNarrativeTag
							? 'short-episodic'
							: 'collection-standard'
						: prevTemplate
				: hasNarrativeTag && (!prevTemplate || prevTemplate === 'collection-standard')
					? 'short-episodic'
					: !hasNarrativeTag && prevTemplate === 'short-episodic'
						? 'collection-standard'
						: prevTemplate;
		const updated: BrandingReviewItem = {
			...item,
			contentTags: nextTags,
			label: { ...item.label, template: nextTemplate },
			saved: false
		};
		items = items.map((row) => (row.sourceSha256 === item.sourceSha256 ? updated : row));
		const ok = await saveItem(updated, updated.decision, { silent: true });
		const label = CONTENT_TAG_LABEL[tag];
		const tagDetail =
			tag === 'bumper'
				? 'handle-only bumper lower-third'
				: tag === 'short_film' || tag === 'episodic_short'
					? 'bottom-center 7s slide lower-third'
					: 'content advisory tag';
		if (ok) {
			flashSeekPulse(hasTag ? `${label} off` : label);
			showToast(
				hasTag
					? `Removed ${label} tag from "${item.label.title}".`
					: `Tagged "${item.label.title}" as ${label} (${tagDetail}).`
			);
		} else {
			items = items.map((row) =>
				row.sourceSha256 === item.sourceSha256
					? { ...row, contentTags: prevTags, label: { ...row.label, template: prevTemplate } }
					: row
			);
		}
	}

	async function dismissContextFlag(item: BrandingReviewItem, flag: string): Promise<void> {
		const typedFlag = flag as BrandingContextFlag;
		const prevFlags = item.contextFlags ?? [];
		const prevDismissed = item.dismissedFlags ?? [];
		if (prevDismissed.includes(typedFlag)) return;
		const nextFlags = prevFlags.filter((f) => f !== flag);
		const nextDismissed: BrandingContextFlag[] = [...prevDismissed, typedFlag];
		const updated: BrandingReviewItem = {
			...item,
			contextFlags: nextFlags,
			dismissedFlags: nextDismissed,
			saved: false
		};
		items = items.map((row) => (row.sourceSha256 === item.sourceSha256 ? updated : row));
		const ok = await saveItem(updated, updated.decision, { silent: true });
		const label = CONTEXT_FLAG_LABEL[flag] ?? flag;
		if (ok) {
			flashSeekPulse(`Removed ${label}`);
			showToast(`Removed "${label}" tag from "${item.label.title}".`);
		} else {
			items = items.map((row) =>
				row.sourceSha256 === item.sourceSha256
					? { ...row, contextFlags: prevFlags, dismissedFlags: prevDismissed }
					: row
			);
		}
	}

	async function restoreContextFlag(
		item: BrandingReviewItem,
		flag: BrandingContextFlag
	): Promise<void> {
		const prevFlags = item.contextFlags ?? [];
		const prevDismissed = item.dismissedFlags ?? [];
		if (!prevDismissed.includes(flag)) return;
		const nextDismissed = prevDismissed.filter((f) => f !== flag);
		const nextFlags = prevFlags.includes(flag) ? prevFlags : [...prevFlags, flag];
		const updated: BrandingReviewItem = {
			...item,
			contextFlags: nextFlags,
			dismissedFlags: nextDismissed,
			saved: false
		};
		items = items.map((row) => (row.sourceSha256 === item.sourceSha256 ? updated : row));
		const ok = await saveItem(updated, updated.decision, { silent: true });
		const label = CONTEXT_FLAG_LABEL[flag] ?? flag;
		if (ok) {
			flashSeekPulse(`Restored ${label}`);
			showToast(`Restored "${label}" tag on "${item.label.title}".`);
		} else {
			items = items.map((row) =>
				row.sourceSha256 === item.sourceSha256
					? { ...row, contextFlags: prevFlags, dismissedFlags: prevDismissed }
					: row
			);
		}
	}

	function savedDecision(item: BrandingReviewItem): BrandingReviewItem['decision'] {
		const signature = baseline[item.sourceSha256];
		if (!signature) return item.decision;
		try {
			const parsed = JSON.parse(signature) as unknown[];
			return (parsed[5] as BrandingReviewItem['decision']) ?? item.decision;
		} catch {
			return item.decision;
		}
	}

	async function saveItem(
		item: BrandingReviewItem,
		decision = item.decision,
		options: { silent?: boolean } = {}
	): Promise<boolean> {
		if (pendingAutosaveSha === item.sourceSha256) {
			if (autosaveTimer) {
				clearTimeout(autosaveTimer);
				autosaveTimer = null;
			}
			pendingAutosaveSha = null;
		}
		savingSha = item.sourceSha256;
		error = '';
		try {
			const response = await fetch('/api/branding/review', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					sourceSha256: item.sourceSha256,
					sourcePath: item.filePath,
					title: item.label.title,
					artist: item.label.artist,
					handle: item.label.handle,
					platform: item.label.platform,
					template: item.label.template,
					decision,
					note: item.note,
					reviewerName: item.reviewerName,
					isPremiere: Boolean(item.isPremiere),
					contentTags: item.contentTags ?? [],
					dismissedFlags: item.dismissedFlags ?? [],
					expectedUpdatedAt: item.updatedAt,
					expectedPreviewSha256: item.previewSha256,
					expectedBatchId: filter === 'weekend' ? weekend?.id : undefined
				})
			});
			const data = await response.json();
			if (response.status === 409) conflictSha = item.sourceSha256;
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Label save refused');
			if (conflictSha === item.sourceSha256) conflictSha = '';
			const submitted = {
				...item,
				decision: data.saved.decision,
				approvalRefresh: undefined,
				isPremiere: Boolean(data.saved.isPremiere),
				contentTags: data.saved.contentTags ?? item.contentTags,
				dismissedFlags: data.saved.dismissedFlags ?? item.dismissedFlags,
				researchStatus: data.saved.researchStatus ?? item.researchStatus,
				updatedAt: data.saved.updatedAt,
				reviewerName: data.saved.reviewerName ?? item.reviewerName,
				saved: true
			};
			const changedDuringSave = items.some(
				(row) =>
					row.sourceSha256 === item.sourceSha256 &&
					editableSignature(row) !== editableSignature(item)
			);
			items = items.map((row) => {
				if (row.sourceSha256 !== item.sourceSha256) return row;
				return changedDuringSave
					? { ...row, decision: submitted.decision, updatedAt: submitted.updatedAt }
					: submitted;
			});
			// Only acknowledge the fields actually sent. Never mark keystrokes typed in flight as saved.
			baseline = { ...baseline, [item.sourceSha256]: editableSignature(submitted) };
			if (changedDuringSave) scheduleAutosave(item.sourceSha256);
			if (options.silent) {
				autoSavedSha = item.sourceSha256;
			} else {
				autoSavedSha = '';
				showToast('Label saved.');
			}
			return true;
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
			const durable = savedDecision(item);
			items = items.map((row) =>
				row.sourceSha256 === item.sourceSha256
					? { ...row, decision: durable, saved: false }
					: row
			);
			return false;
		} finally {
			savingSha = '';
		}
	}

	async function saveAndRerender(item: BrandingReviewItem): Promise<void> {
		if (item.registryHold || item.probeError) {
			error = approvalBlocker(item) ?? 'Check the source before rendering.';
			return;
		}
		if (item.decision === 'held' || item.decision === 'rejected') {
			error = 'Reopen this video before rendering a new preview.';
			return;
		}
		if (!item.label.handle.trim()) {
			error = 'Add a verified creator social handle before rendering a branded video.';
			return;
		}
		rerenderingSha = item.sourceSha256;
		error = '';
		try {
			let current = item;
			if (!researchReady(current.researchStatus)) {
				const draftSaved = await saveItem(
					current,
					current.decision === 'approved' ? 'pending' : current.decision
				);
				if (!draftSaved) return;
				await validateMany([current.sourceSha256]);
				const refreshed = items.find((row) => row.sourceSha256 === item.sourceSha256);
				if (!refreshed || !researchReady(refreshed.researchStatus)) {
					error = 'Validate the label before re-rendering.';
					return;
				}
				current = refreshed;
			}
			// Preserve operator approval gate: re-rendering an unapproved video keeps it in
			// `pending` review so the operator inspects the rendered output before approving.
			const targetDecision = current.decision === 'approved' ? 'approved' : 'pending';
			const savedOk = await saveItem(current, targetDecision);
			if (!savedOk) return;
			const response = await fetch('/api/branding/rebrand', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					sourceShas: [current.sourceSha256],
					includePending: targetDecision === 'pending'
				})
			});
			const data = await response.json();
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Re-brand refused');
			job = data.job;
			pollJob();
			showToast(
				targetDecision === 'pending'
					? `Re-rendering preview for "${current.label.title}" — inspect and click Approve when ready.`
					: `Re-rendering "${current.label.title}"…`
			);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			rerenderingSha = '';
		}
	}

	async function analyzeVideos(shas?: string[]): Promise<void> {
		analyzing = true;
		error = '';
		try {
			const response = await fetch('/api/branding/analyze', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(shas?.length ? { sourceShas: shas } : {})
			});
			const data = await response.json();
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Video QC analysis failed');
			items = data.items;
			const warnNote =
				Array.isArray(data.warnings) && data.warnings.length
					? ` · ${data.warnings.length} warning(s)`
					: '';
			showToast(
				`QC complete (${data.analyzedCount ?? 0} fresh, ${data.cachedCount ?? 0} cached${warnNote}).`
			);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			analyzing = false;
		}
	}

	async function validateMany(shas?: string[]): Promise<void> {
		for (const dirty of [...dirtyRows]) {
			const saved = await saveItem(dirty, dirty.decision, { silent: true });
			if (!saved) return;
		}
		validating = true;
		error = '';
		try {
			const response = await fetch('/api/branding/validate', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(shas?.length ? { sourceShas: shas } : {})
			});
			const data = await response.json();
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Validation failed');
			items = data.items;
			rememberBaseline(items);
			showToast('Research validation refreshed.');
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			validating = false;
		}
	}

	async function validateItem(item: BrandingReviewItem): Promise<void> {
		validatingSha = item.sourceSha256;
		try {
			await validateMany([item.sourceSha256]);
		} finally {
			validatingSha = '';
		}
	}

	async function createResearch(item: BrandingReviewItem): Promise<void> {
		researchSha = item.sourceSha256;
		error = '';
		try {
			const response = await fetch('/api/branding/research', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					subject: item.label.artist,
					featuredWork: item.label.title,
					confirm: true
				})
			});
			const data = await response.json();
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Research topic refused');
			const nextLinks = { ...researchLinks, [item.sourceSha256]: data.href };
			researchLinks = nextLinks;
			persistResearchLinks(nextLinks);
			showToast('Research topic created.');
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			researchSha = '';
		}
	}

	async function rebrand(): Promise<void> {
		error = '';
		try {
			const response = await fetch('/api/branding/rebrand', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ sourceShas: selected.size ? [...selected] : undefined })
			});
			const data = await response.json();
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Re-brand refused');
			job = data.job;
			pollJob();
			showToast('Re-brand job started.');
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		}
	}

	async function syncToCatalog(): Promise<void> {
		syncingCatalog = true;
		error = '';
		try {
			const response = await fetch('/api/local/show-compiler/sync-local', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({})
			});
			const data = await response.json();
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Catalog sync failed');
			showToast(`Synced ${data.synced ?? 0} video(s) into Show Compiler (${data.total ?? 0} total).`);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			syncingCatalog = false;
		}
	}

	function pollJob(): void {
		if (jobTimer) clearTimeout(jobTimer);
		const activeId = job?.id;
		if (!activeId) return;
		const schedule = () => {
			jobTimer = setTimeout(tick, 2000);
		};
		const tick = async () => {
			if (job?.id !== activeId) return;
			let keepPolling = true;
			try {
				const response = await fetch(`/api/branding/jobs/${encodeURIComponent(activeId)}`);
				const data = await response.json();
				if (data.ok && data.job && job?.id === activeId) {
					job = data.job;
					keepPolling = data.job.status === 'running';
				}
			} catch {
				// Retry on next tick.
			}
			if (keepPolling && job?.id === activeId) schedule();
			else {
				jobTimer = null;
				if (job?.status === 'completed') {
					mediaVersion += 1;
					previewVariant = 'branded';
					if (dirtyRows.length === 0) void load();
					showToast('Render complete — preview updated.');
				}
			}
		};
		schedule();
	}

	function openDossier(item: BrandingReviewItem): void {
		if (item.research?.dossier?.href) {
			window.open(item.research.dossier.href, '_blank', 'noopener,noreferrer');
		}
	}
</script>

<div class="review-shell" class:embedded>
	<h1 class="sr-only">Label Review</h1>

	<!-- Unified 44px Studio Workspace Header -->
	<WorkspaceHeader
		label="Brand and Label review filters"
		tabs={[
			{
				id: 'review',
				label: 'Review',
				...(filterCounts.review > 0 ? { badge: filterCounts.review } : {})
			},
			{
				id: 'flagged',
				label: 'Flagged',
				...(filterCounts.flagged > 0 ? { badge: filterCounts.flagged, tone: 'warn' as const } : {})
			},
			{
				id: 'approved',
				label: 'Approved',
				...(filterCounts.approved > 0 ? { badge: filterCounts.approved, tone: 'ok' as const } : {})
			},
			{
				id: 'branded',
				label: 'Branded',
				...(filterCounts.branded > 0 ? { badge: filterCounts.branded } : {})
			},
			{ id: 'all', label: 'All', ...(filterCounts.all > 0 ? { badge: filterCounts.all } : {}) }
		]}
		activeId={filter === 'weekend'
			? 'review'
			: filter === 'review' ||
				  filter === 'flagged' ||
				  filter === 'approved' ||
				  filter === 'branded' ||
				  filter === 'all'
				? filter
				: 'all'}
		onSelect={(id) => {
			filter = id as Filter;
			focusZone = 'queue';
		}}
	>
		{#snippet center()}
			<span class="wh-meta-pill branding-verdict-chip wh-center-opt" class:ready role="status">
				<span class="verdict-dot" aria-hidden="true"></span>
				<span>{readyCount}/{realItems.length} approved · {brandedCount} branded</span>
			</span>
		{/snippet}

		{#snippet actions()}
			<button
				type="button"
				class="wh-btn"
				class:active={creatorsDrawerOpen}
				data-oaei-target="handles-pill"
				aria-expanded={creatorsDrawerOpen}
				onclick={() => {
					headerMenuOpen = false;
					creatorsDrawerOpen = !creatorsDrawerOpen;
					if (creatorsDrawerOpen) {
						autopilotDrawerOpen = false;
						signalDrawerOpen = false;
						void loadCreatorDirectory();
					}
				}}
				title="Manage creator social handles across all videos"
			>
				<span>{filterCounts.no_handle > 0 ? `Handles (${filterCounts.no_handle})` : 'Handles'}</span>
			</button>
			<button
				type="button"
				class="wh-btn"
				data-oaei-target="branding-rebrand-btn"
				onclick={() => void rebrand()}
				disabled={validating || !approvedRealCount}
			>
				{rebrandLabel}
			</button>
			<button
				type="button"
				class="wh-btn-primary"
				data-oaei-target="branding-sync-compiler-btn"
				onclick={() => void syncToCatalog()}
				disabled={syncingCatalog || !brandedCount}
			>
				{syncingCatalog ? 'Syncing…' : 'Sync to Compiler'}
			</button>
			<div class="branding-menu-wrap">
				<button
					type="button"
					class="wh-icon-btn"
					class:active={headerMenuOpen || autopilotDrawerOpen || signalDrawerOpen}
					aria-expanded={headerMenuOpen}
					aria-haspopup="menu"
					aria-label="More branding and QC tools"
					data-testid="branding-more-menu-btn"
					onclick={() => (headerMenuOpen = !headerMenuOpen)}
					title="QC analysis, validation, Auto-Pilot & SIGNAL desk"
				>
					<StudioIcon name="more" size={15} />
				</button>
				{#if headerMenuOpen}
					<div class="branding-dropdown" role="menu">
						<button
							type="button"
							class="branding-dropdown-item"
							role="menuitem"
							data-oaei-target="branding-analyze-btn"
							disabled={analyzing || !realItems.length}
							onclick={() => {
								headerMenuOpen = false;
								void analyzeVideos(selected.size ? [...selected] : undefined);
							}}
						>
							<span>{analyzing ? 'Analyzing…' : 'Analyze QC'}</span>
						</button>
						<button
							type="button"
							class="branding-dropdown-item"
							role="menuitem"
							data-oaei-target="branding-validate-btn"
							disabled={validating || !realItems.length}
							onclick={() => {
								headerMenuOpen = false;
								void validateMany([...selected]);
							}}
						>
							<span>{validating ? 'Validating…' : `Validate ${selected.size || 'all'}`}</span>
						</button>
						<div class="branding-dropdown-sep"></div>
						<button
							type="button"
							class="branding-dropdown-item"
							role="menuitem"
							data-oaei-target="autopilot-pill"
							aria-expanded={autopilotDrawerOpen}
							onclick={() => {
								headerMenuOpen = false;
								autopilotDrawerOpen = !autopilotDrawerOpen;
								if (autopilotDrawerOpen) {
									signalDrawerOpen = false;
									creatorsDrawerOpen = false;
								}
							}}
						>
							<span>{autopilotPillLabel()}</span>
						</button>
						<button
							type="button"
							class="branding-dropdown-item"
							role="menuitem"
							data-oaei-target="signal-pill"
							aria-expanded={signalDrawerOpen}
							onclick={() => {
								headerMenuOpen = false;
								signalDrawerOpen = !signalDrawerOpen;
								if (signalDrawerOpen) {
									autopilotDrawerOpen = false;
									creatorsDrawerOpen = false;
								}
							}}
						>
							<span>
								{signalHealth?.connected
									? signalHealth.mode === 'embedded'
										? 'SIGNAL Embedded'
										: 'SIGNAL Connected'
									: 'SIGNAL Desk'}
							</span>
						</button>
					</div>
				{/if}
			</div>
		{/snippet}
	</WorkspaceHeader>

	{#if autopilotDrawerOpen}
		<div
			class="inline-drawer"
			role="region"
			aria-label="Showrunner Auto-Pilot settings"
			data-oaei-drawer-open="true"
		>
			{#if !autopilot}
				<div class="inline-drawer-controls">
					<span class="inline-drawer-meta">Auto-Pilot status unavailable.</span>
					<button type="button" class="btn-mini" onclick={() => void loadAutopilot(false)}>
						Retry
					</button>
				</div>
			{:else}
			<div class="inline-drawer-controls">
				<button
					type="button"
					class="btn-mini"
					disabled={autopilotBusy || autopilot.running}
					onclick={() => void autopilotAction('poll_now')}
				>
					{autopilotBusy || autopilot.running ? 'Polling…' : 'Poll now'}
				</button>
				<button
					type="button"
					class="btn-mini"
					disabled={autopilotBusy}
					onclick={() => void autopilotAction(autopilot?.config.enabled ? 'pause' : 'resume')}
				>
					{autopilot.config.enabled ? 'Pause' : 'Resume'}
				</button>
				<label class="inline-field">
					<span>Every</span>
					<select
						aria-label="Auto-Pilot poll interval"
						value={String(autopilot.config.intervalMinutes)}
						disabled={autopilotBusy}
						onchange={(event) =>
							void autopilotAction('update', {
								intervalMinutes: Number(event.currentTarget.value)
							})}
					>
						<option value="1">1m</option>
						<option value="5">5m</option>
						<option value="15">15m</option>
						<option value="30">30m</option>
					</select>
				</label>
				<label class="inline-field">
					<span>Window</span>
					<select
						aria-label="Auto-Pilot lookback window"
						value={String(autopilot.config.lookbackDays)}
						disabled={autopilotBusy}
						onchange={(event) =>
							void autopilotAction('update', {
								lookbackDays: Number(event.currentTarget.value)
							})}
					>
						<option value="7">7d</option>
						<option value="14">14d</option>
						<option value="30">30d</option>
					</select>
				</label>
				<label class="inline-check">
					<input
						type="checkbox"
						checked={autopilot.config.autoDownload}
						disabled={autopilotBusy}
						onchange={(event) =>
							void autopilotAction('update', { autoDownload: event.currentTarget.checked })}
					/>
					<span>Auto-download</span>
				</label>
				<label class="inline-check">
					<input
						type="checkbox"
						checked={autopilot.config.autoAnalyzeQc}
						disabled={autopilotBusy}
						onchange={(event) =>
							void autopilotAction('update', { autoAnalyzeQc: event.currentTarget.checked })}
					/>
					<span>Auto-QC</span>
				</label>
				<label class="inline-check">
					<input
						type="checkbox"
						checked={autopilot.config.autoResearch}
						disabled={autopilotBusy}
						onchange={(event) =>
							void autopilotAction('update', { autoResearch: event.currentTarget.checked })}
					/>
					<span>Auto-research</span>
				</label>
				<label class="inline-check">
					<input
						type="checkbox"
						checked={autopilot.config.autoBrand}
						disabled={autopilotBusy}
						onchange={(event) =>
							void autopilotAction('update', { autoBrand: event.currentTarget.checked })}
					/>
					<span>Auto-brand</span>
				</label>
				<label class="inline-check">
					<input
						type="checkbox"
						checked={autopilot.config.autoDeletePublishedWheels ?? true}
						disabled={autopilotBusy}
						onchange={(event) =>
							void autopilotAction('update', {
								autoDeletePublishedWheels: event.currentTarget.checked
							})}
					/>
					<span>Prune published wheels</span>
				</label>
				<label class="inline-field">
					<span>Local cap</span>
					<select
						aria-label="Local branded media cache size limit"
						value={String(autopilot.config.localBrandedCacheLimitGb ?? 25)}
						disabled={autopilotBusy}
						onchange={(event) =>
							void autopilotAction('update', {
								localBrandedCacheLimitGb: Number(event.currentTarget.value)
							})}
					>
						<option value="10">10 GB</option>
						<option value="25">25 GB</option>
						<option value="50">50 GB</option>
						<option value="100">100 GB</option>
						<option value="0">Off</option>
					</select>
				</label>
				<button
					type="button"
					class="btn-mini"
					disabled={autopilotBusy}
					onclick={() => void autopilotAction('sweep_disk')}
				>
					Sweep disk now
				</button>
			</div>
			<div class="inline-drawer-meta">
				{#if autopilot.lastError}
					<span class="warn-text" role="alert">Last error: {autopilot.lastError}</span>
				{:else if autopilot.recentEvents[0]}
					<span>{autopilot.recentEvents[0].message}</span>
				{:else}
					<span>Polls connected Showrunner for new uploads and pre-brands for review.</span>
				{/if}
				{#if autopilotDiskUsage}
					<span>
						· Local cache: {formatBytes(autopilotDiskUsage.totalManagedCacheBytes)}
						(intake {formatBytes(autopilotDiskUsage.intakeBytes)}, wheels {formatBytes(autopilotDiskUsage.publishedWheelMp4Bytes)})
					</span>
				{/if}
			</div>
			{/if}
		</div>
	{/if}

	{#if creatorsDrawerOpen}
		<div
			class="creators-slideover-backdrop"
			role="presentation"
			onclick={() => (creatorsDrawerOpen = false)}
		></div>
		<div
			class="creators-slideover"
			role="dialog"
			aria-modal="false"
			aria-label="Creator Attribution Directory"
			data-oaei-drawer-open="true"
		>
			<header class="creators-slideover-head">
				<div>
					<strong>Creator Attribution Directory</strong>
					<span class="creators-slideover-sub">
						{creatorsDirectory.length} creators · {creatorsDirectory.filter((c) => c.missingHandleCount > 0).length} missing handle
					</span>
				</div>
				<button
					type="button"
					class="btn-mini"
					aria-label="Close Creator Attribution Directory"
					onclick={() => (creatorsDrawerOpen = false)}
				>
					Close
				</button>
			</header>
			<div class="creators-slideover-toolbar">
				<input
					type="search"
					class="creators-search-input"
					aria-label="Filter creator directory"
					placeholder="Filter creator or @handle…"
					bind:value={creatorSearch}
				/>
				<div class="creators-toolbar-actions">
					<button
						type="button"
						class="btn-mini"
						class:active-pill={creatorMissingOnly}
						aria-pressed={creatorMissingOnly}
						onclick={() => (creatorMissingOnly = !creatorMissingOnly)}
					>
						Missing only
					</button>
					<button
						type="button"
						class="btn-mini"
						disabled={creatorsBusy}
						onclick={() => void syncAllCreatorAttributions(true)}
					>
						{creatorsBusy ? 'Syncing…' : 'Sync & Re-brand'}
					</button>
					<button
						type="button"
						class="btn-mini"
						disabled={creatorsBusy}
						onclick={() => void loadCreatorDirectory()}
					>
						Refresh
					</button>
				</div>
			</div>
			<div class="creators-list">
				{#each filteredCreatorsDirectory as entry (entry.creatorKey)}
					<div class="creator-dir-row" class:missing={entry.missingHandleCount > 0}>
						<div class="creator-dir-meta">
							<strong>{entry.displayName}</strong>
							<span>
								{entry.videoCount} video{entry.videoCount === 1 ? '' : 's'}
								{#if entry.missingHandleCount > 0}
									· {entry.missingHandleCount} missing handle
								{:else}
									· attributed
								{/if}
							</span>
						</div>
						<div class="creator-dir-controls">
							<input
								type="text"
								class="creator-handle-input"
								aria-label={`Handle for ${entry.displayName}`}
								placeholder="X: @handle, YT: @handle, or profile URL"
								value={creatorDrafts[entry.creatorKey] ?? entry.primaryHandle}
								oninput={(e) => {
									creatorDrafts = { ...creatorDrafts, [entry.creatorKey]: e.currentTarget.value };
								}}
								onkeydown={(e) => {
									if (e.key === 'Enter' && creatorSavingKey !== entry.creatorKey) {
										e.preventDefault();
										void saveCreatorDirectoryRow(entry, true);
									}
								}}
							/>
							<button
								type="button"
								class="btn-mini"
								disabled={creatorSavingKey === entry.creatorKey}
								onclick={() => void saveCreatorDirectoryRow(entry, true)}
							>
								{creatorSavingKey === entry.creatorKey ? 'Saving…' : 'Save & Re-brand'}
							</button>
						</div>
					</div>
				{:else}
					<p class="creators-empty">No creators match the current filter.</p>
				{/each}
			</div>
		</div>
	{/if}

	{#if signalDrawerOpen}
		<div
			class="inline-drawer"
			role="region"
			aria-label="SIGNAL Research Desk connection"
			data-oaei-drawer-open="true"
		>
			<div class="inline-drawer-controls">
				<label class="inline-field grow">
					<span>SIGNAL Desk URL</span>
					<input
						type="url"
						class="inline-url-input"
						aria-label="SIGNAL Research Desk URL"
						bind:value={signalUrlDraft}
						placeholder="embedded or http://127.0.0.1:5175"
					/>
				</label>
				<label class="inline-field grow">
					<span>Exa API Key {signalHealth?.exaConfigured ? '(configured)' : '(optional)'}</span>
					<input
						type="password"
						class="inline-url-input"
						aria-label="Exa API Key for SIGNAL handle search"
						bind:value={exaKeyDraft}
						placeholder={signalHealth?.exaConfigured ? '•••••••• (saved)' : 'Paste Exa key for high-yield handle search'}
					/>
				</label>
				<button
					type="button"
					class="btn-mini"
					disabled={signalBusy || (!signalUrlDraft.trim() && !exaKeyDraft.trim())}
					onclick={() => void saveSignalDesk()}
				>
					{signalBusy ? 'Saving…' : 'Save & Test'}
				</button>
				<button
					type="button"
					class="btn-mini"
					disabled={signalBusy}
					onclick={() => void loadSignalHealth()}
				>
					Re-check
				</button>
				{#if signalHealth?.connected}
					<button
						type="button"
						class="btn-mini"
						onclick={() => {
							if (signalHealth?.mode === 'embedded' && onNavigateStation) {
								onNavigateStation('signal');
							} else if (signalHealth) {
								window.open(signalHealth.url, '_blank', 'noopener,noreferrer');
							}
						}}
					>
						Open SIGNAL Desk
					</button>
				{/if}
			</div>
			<div class="inline-drawer-meta">
				{#if signalHealth?.connected}
					<span>
						{signalHealth.mode === 'embedded' ? 'Native embedded SQLite runtime' : 'Remote SIGNAL server'} · Search {signalHealth.corpusReachable ? 'ready' : 'unavailable'} · Research Monster {signalHealth.monsterReady ? 'ready' : 'unavailable'}
					</span>
				{:else}
					<span>
						Offline ({signalHealth?.error ?? 'not running at configured URL'}). Curator metadata fallback stays active.
					</span>
				{/if}
			</div>
		</div>
	{/if}

	{#if toast}
		<div class="status-banner" role="status" aria-live="polite">
			<span>{toast}</span>
			<button type="button" class="banner-dismiss" aria-label="Dismiss message" onclick={() => (toast = '')}>
				×
			</button>
		</div>
	{/if}
	{#if error}
		<div class="error-banner" role="alert">
			<span>{error}</span>
			{#if conflictSha}
				<button
					type="button"
					class="btn-mini"
					onclick={() => void reloadConflictingRow(true)}
					disabled={Boolean(savingSha)}>Reload and keep my note separately</button
				>
				<button
					type="button"
					class="btn-mini"
					onclick={() => void reloadConflictingRow()}
					disabled={Boolean(savingSha)}
				>
					Discard my edits to this video and reload
				</button>
			{/if}
			<button
				type="button"
				class="banner-dismiss"
				aria-label="Dismiss error"
				onclick={() => (error = '')}
			>
				×
			</button>
		</div>
	{/if}

	{#if recoveredNote}
		<div class="status-banner" role="status">
			<label
				>Recovered note · unsaved <input
					aria-label="Recovered note"
					readonly
					value={recoveredNote}
					onclick={(event) => event.currentTarget.select()}
				/></label
			>
			<button type="button" class="btn-mini" onclick={() => (recoveredNote = '')}
				>Dismiss note</button
			>
		</div>
	{/if}
	{#if job}
		<div class="job-strip" aria-label="Re-brand job">
			<div class="job-strip-meta">
				<strong>Re-brand job {job.id}</strong>
				<span>
					{job.status} · {job.completed ?? 0}/{job.itemCount} branded
					{job.failed ? ` · ${job.failed} failed` : ''}
				</span>
				<span class="mono">{job.outDir}</span>
				{#if job.status !== 'running'}
					<button
						type="button"
						class="btn-mini job-dismiss"
						onclick={() => (job = null)}
					>
						Dismiss
					</button>
				{/if}
			</div>
			<progress value={job.progress ?? 0} max="1"></progress>
		</div>
	{/if}

	{#if loading}
		<div class="empty-state" role="status">Scanning incoming videos…</div>
	{:else if items.length === 0}
		<div class="empty-state">
			<h2>No incoming videos yet</h2>
			<p>
				No incoming videos were found. Download submissions from your connected Showrunner, then
				reload to review and brand them.
			</p>
			<div class="empty-actions">
				<Button variant="primary" size="sm" onclick={() => void load()}>Reload intake</Button>
				{#if onNavigateStation}
					<Button variant="secondary" size="sm" onclick={() => onNavigateStation('downloads')}>
						Open Download Manager
					</Button>
				{/if}
			</div>
		</div>
	{:else}
		<div class="studio-grid">
			<!-- Left Primary Stage: Unobstructed Video Monitor up top + Focused Editor below -->
			<section class="stage-pane">
				{#if selectedItem}
					<!-- svelte-ignore a11y_no_static_element_interactions -->
					<div
						class="player-card"
						class:zone-active={focusZone === 'monitor'}
						data-oaei-target="branding-video-monitor"
						onmousedown={() => (focusZone = 'monitor')}
					>
						<!-- All player controls sit strictly ABOVE the video frame so nothing ever covers the labels -->
						{#if filter === 'weekend' && weekend}
							<div class="mobile-progress">
								<strong>Weekend · {selectedItem.weekendPosition} / {weekend.total}</strong>
								{#if selectedItem.weekendChanged}
									<span>Preview or credits changed. Recheck before deciding.</span>
								{:else if selectedItem.creditNameReview}
									<span
										>Check credit · {selectedItem.creditProfile ?? selectedItem.label.artist} / {selectedItem.creditSheetName ??
											'source sheet'}</span
									>
								{/if}
							</div>
						{/if}
						<div class="player-bar">
							<div class="source-tabs" role="tablist" aria-label="Video version">
								<button
									type="button"
									role="tab"
									aria-selected={effectivePreviewVariant === 'branded'}
									class:active={effectivePreviewVariant === 'branded'}
									disabled={!selectedItem.brandedPath}
									title={!selectedItem.brandedPath ? 'Render a branded preview first' : 'Preview branded video (B)'}
									onclick={() => (previewVariant = 'branded')}
								>
									Branded
								</button>
								<button
									type="button"
									role="tab"
									aria-selected={effectivePreviewVariant === 'original'}
									class:active={effectivePreviewVariant === 'original'}
									onclick={() => (previewVariant = 'original')}
								>
									Original
								</button>
							</div>

							<div class="transport">
								<button
									type="button"
									class="btn-ghost"
									disabled={selectedIndex <= 0}
									onclick={() => selectByIndex(selectedIndex - 1)}
									title="Previous video (↑)"
								>
									Prev
								</button>
								<button
									type="button"
									class="btn-ghost"
									onclick={() => skipBy(-10)}
									title="Back 10 seconds (← in monitor)"
								>
									-10s
								</button>
								<button
									type="button"
									class="btn-ghost play-btn"
									onclick={togglePlayPause}
									title="Play / Pause (Space)"
								>
									{isPlaying ? 'Pause' : 'Play'}
								</button>
								<button
									type="button"
									class="btn-ghost"
									onclick={() => skipBy(10)}
									title="Forward 10 seconds (→ in monitor)"
								>
									+10s
								</button>
								<button
									type="button"
									class="btn-ghost"
									disabled={selectedIndex < 0 || selectedIndex >= visible.length - 1}
									onclick={() => selectByIndex(selectedIndex + 1)}
									title="Next video (↓)"
								>
									Next
								</button>
								<span class="bar-divider" aria-hidden="true"></span>
								<button
									type="button"
									class="btn-ghost"
									onclick={jumpIntro}
									title="Opening label (0:00)"
								>
									Intro
								</button>
								<button
									type="button"
									class="btn-ghost"
									onclick={jumpOutroLabel}
									title="Closing label (-5.5s)"
								>
									Outro
								</button>
								<button
									type="button"
									class="btn-ghost"
									onclick={() => (playerMuted = !playerMuted)}
									title="Mute / Unmute (M)"
								>
									{playerMuted ? 'Sound on' : 'Mute'}
								</button>
								<button
									type="button"
									class="btn-ghost"
									onclick={toggleFullscreen}
									title="Fullscreen"
								>
									Full
								</button>
							</div>
						</div>

						<!-- External timeline scrubber ABOVE the video canvas (with Intro 0-5s & Outro -5s credit markers) -->
						<div class="scrubber-row">
							<span class="timecode">{formatDuration(currentTime)}</span>
							<div
								class="scrubber-track"
								role="slider"
								tabindex="0"
								aria-label="Video timeline"
								aria-valuemin={0}
								aria-valuemax={Math.round(effectiveDuration)}
								aria-valuenow={Math.round(currentTime)}
								onclick={handleScrubPointer}
								onkeydown={handleScrubKey}
							>
								<div
									class="credit-marker intro-marker"
									style={`width: ${introWindowPct}%`}
									title="Opening label (0–5s)"
								></div>
								<div
									class="credit-marker outro-marker"
									style={`width: ${outroWindowPct}%`}
									title="Closing label (final 5s)"
								></div>
								<div class="scrubber-fill" style={`width: ${progressPct}%`}></div>
								<div class="scrubber-thumb" style={`left: ${progressPct}%`}></div>
							</div>
							<span class="timecode">{formatDuration(effectiveDuration)}</span>
							{#if seekPulse}
								<span class="seek-pulse">{seekPulse}</span>
							{/if}
						</div>

						<!-- Pure, 100% unobstructed broadcast video canvas (no native controls covering lower-left credits!) -->
						<!-- svelte-ignore a11y_click_events_have_key_events -->
						<!-- svelte-ignore a11y_no_static_element_interactions -->
						<div
							class="video-frame"
							onpointerenter={() => (videoStageHovered = true)}
							onpointerleave={() => (videoStageHovered = false)}
							onclick={() => {
								focusZone = 'monitor';
								togglePlayPause();
							}}
						>
							{#key previewSrc}
								<video
									bind:this={previewVideoEl}
									src={previewSrc}
									autoplay={autoPlayOnSwitch && filter !== 'weekend'}
									muted={playerMuted}
									preload="auto"
									playsinline
									onloadedmetadata={(event) => {
										const el = event.currentTarget;
										if (Number.isFinite(el.duration) && el.duration > 0) {
											mediaDuration = el.duration;
										}
										if (pendingPlayerCmd) {
											const nextCmd = pendingPlayerCmd;
											pendingPlayerCmd = null;
											applyPlayerCommand(nextCmd);
										} else if (pendingAutoPlay || (autoPlayOnSwitch && filter !== 'weekend')) {
											pendingAutoPlay = false;
											void el.play().catch(() => {});
										}
									}}
									ontimeupdate={(event) => {
										const nextTime = event.currentTarget.currentTime;
										currentTime = nextTime;
										const bucket = Math.floor(nextTime / 2);
										if (bucket !== lastTelemetryTimeBucket && selectedItem) {
											lastTelemetryTimeBucket = bucket;
											publishOperatorContext({
												player: {
													currentTime: Math.round(nextTime * 10) / 10,
													duration: effectiveDuration,
													isPlaying,
													muted: playerMuted,
													variant: effectivePreviewVariant
												}
											});
										}
									}}
									onplay={() => (isPlaying = true)}
									onpause={() => (isPlaying = false)}
									onended={() => (isPlaying = false)}
								>
									<track kind="captions" />
								</video>
							{/key}
							<VideoScrubOverlay
								{currentTime}
								duration={effectiveDuration}
								stageHovered={videoStageHovered}
								onSeek={(sec) => {
									focusZone = 'monitor';
									if (!previewVideoEl) return;
									previewVideoEl.currentTime = sec;
									currentTime = sec;
								}}
							/>
						</div>

						<div class="player-caption">
							<span class="caption-title">
								{selectedIndex >= 0 ? `${selectedIndex + 1}/${visible.length} · ` : ''}{selectedItem
									.label.title}
							</span>
							<span class="caption-meta">
								{selectedItem.width ?? '?'}×{selectedItem.height ?? '?'} · {selectedItem.codec ??
									'video'}{#if selectedItem.audioCodec} / {selectedItem.audioCodec}{/if}
							</span>
						</div>
					</div>

					<!-- Focused Editor Card for the active video -->
					<section
						class="editor-card"
						aria-label={selectedItem.fileName}
						data-oaei-target="branding-editor"
					>
						<div class="editor-head">
							<div class="editor-badges">
								{#if selectedItem.brandedPath}
									<span class="badge ok">Branded</span>
								{:else}
									<span class="badge neutral">Unbranded</span>
								{/if}
								{#if selectedItem.isPremiere}
									<span class="badge accent badge-removable">
										<span>★ Premiere</span>
										<button
											type="button"
											class="badge-remove"
											aria-label="Remove Premiere tag"
											title="Remove Premiere tag"
											disabled={savingSha === selectedItem.sourceSha256}
											onclick={() => void togglePremiere(selectedItem)}
										>
											×
										</button>
									</span>
								{/if}
								{#each selectedItem.contentTags ?? [] as tag (tag)}
									{@const tagLabel = CONTENT_TAG_LABEL[tag] ?? tag}
									<span class="badge accent badge-removable">
										<span>{tagLabel}</span>
										<button
											type="button"
											class="badge-remove"
											aria-label={`Remove ${tagLabel} tag`}
											title={`Remove ${tagLabel} tag`}
											disabled={savingSha === selectedItem.sourceSha256}
											onclick={() => void toggleContentTag(selectedItem, tag)}
										>
											×
										</button>
									</span>
								{/each}
								{#if selectedItem.approvalRefresh}
									<span class="badge warn" role="status">
										{selectedItem.approvalRefresh === 'legacy' ? 'Earlier approval lacks a preview hash' : 'Preview changed'}
										· Review again
									</span>
								{/if}
								{#if selectedItem.label.template === 'bumper'}
									<span class="badge accent">Bumper · Handle only</span>
								{/if}
								{#if selectedItem.analysis}
									<span class="badge {safetyBadgeClass(selectedItem.analysis.safetyStatus)}">
										{selectedItem.analysis.safetyReasons?.includes('gore_not_modelled_locally') &&
										selectedItem.analysis.safetyStatus === 'clear'
											? 'NSFW clear · Check violence'
											: (SAFETY_LABEL[selectedItem.analysis.safetyStatus] ??
												selectedItem.analysis.safetyStatus)}
									</span>
								{:else}
									<span class="badge neutral">QC pending</span>
								{/if}
								<span class="badge {statusClass(selectedItem.researchStatus)}">
									{researchLabel(selectedItem.researchStatus)}
								</span>
								{#each selectedItem.contextFlags ?? [] as flag (flag)}
									{@const flagLabel = CONTEXT_FLAG_LABEL[flag] ?? flag}
									<span class="badge warn badge-removable">
										<span>{flagLabel}</span>
										<button
											type="button"
											class="badge-remove"
											aria-label={`Remove ${flagLabel} tag`}
											title={`Remove ${flagLabel} tag (marks as not true)`}
											disabled={savingSha === selectedItem.sourceSha256}
											onclick={() => void dismissContextFlag(selectedItem, flag)}
										>
											×
										</button>
									</span>
								{/each}
								{#each selectedItem.dismissedFlags ?? [] as flag (flag)}
									{@const flagLabel = CONTEXT_FLAG_LABEL[flag] ?? flag}
									<button
										type="button"
										class="badge dismissed"
										disabled={savingSha === selectedItem.sourceSha256}
										title={`Click to restore removed "${flagLabel}" tag`}
										onclick={() => void restoreContextFlag(selectedItem, flag)}
									>
										↺ {flagLabel}
									</button>
								{/each}
								{#if !selectedItem.label.handle.trim()}
									<span class="badge warn">No handle</span>
								{/if}
							</div>
							<span
								class="save-state"
								class:saving={savingSha === selectedItem.sourceSha256 || selectedDirty}
								class:saved={savingSha !== selectedItem.sourceSha256 && !selectedDirty && (autoSavedSha === selectedItem.sourceSha256 || selectedItem.saved)}
								role="status"
								aria-live="polite"
							>
								{savingSha === selectedItem.sourceSha256
									? 'Saving…'
									: selectedDirty
										? 'Unsaved changes'
										: autoSavedSha === selectedItem.sourceSha256
											? 'Auto-saved'
											: selectedItem.saved
												? 'Saved'
												: 'Draft'}
							</span>
						</div>

						<div class="editor-fields">
							<label class="field">
								<span>Title</span>
								<input
									bind:this={titleInputEl}
									aria-label={`${selectedItem.fileName} title`}
									value={selectedItem.label.title}
									oninput={(event) =>
										updateField(selectedItem.sourceSha256, 'title', event.currentTarget.value)}
								/>
							</label>
							<label class="field">
								<span>Artist / Creator</span>
								<input
									aria-label={`${selectedItem.fileName} artist`}
									value={selectedItem.label.artist}
									oninput={(event) =>
										updateField(selectedItem.sourceSha256, 'artist', event.currentTarget.value)}
								/>
							</label>
							<label class="field">
								<span class="field-head">
									<span>Social Attribution</span>
									<button
										type="button"
										class="link-btn"
										disabled={handleResearchBusy}
										onclick={() => void researchHandleForItem(selectedItem)}
									>
										{handleResearchBusy ? 'Searching…' : 'Find handle'}
									</button>
								</span>
								<input
									aria-label={`${selectedItem.fileName} handle`}
									value={selectedItem.label.handle}
									placeholder="X: @handle or multiple (e.g. X: @handle1 · YT: @handle2)"
									oninput={(event) =>
										updateField(selectedItem.sourceSha256, 'handle', event.currentTarget.value)}
								/>
								{#if handleCandidatesForArtist === selectedItem.label.artist.trim() && handleCandidates.length > 0}
									<div class="candidate-row">
										{#each handleCandidates as cand, cIdx (`${cIdx}:${cand.handle}`)}
											<button
												type="button"
												class="candidate-chip"
												title={cand.sourceUrl || cand.handle}
												onclick={() => {
													updateField(selectedItem.sourceSha256, 'handle', cand.handle);
													updateField(selectedItem.sourceSha256, 'platform', cand.platform);
												}}
											>
												{cand.handle}
											</button>
										{/each}
									</div>
								{/if}
							</label>
							<label class="field">
								<span>Review Status</span>
								<select
									aria-label={`${selectedItem.fileName} decision`}
									value={selectedItem.decision}
									disabled={savingSha === selectedItem.sourceSha256}
									onchange={(event) =>
										setDecision(
											selectedItem,
											event.currentTarget.value as BrandingReviewItem['decision']
										)}
								>
									<option value="pending">Pending</option>
									<option value="approved" disabled={Boolean(blockedReason)}>Approved</option>
									<option value="needs_correction">Needs correction</option>
									<option value="held">Held</option>
									<option value="rejected">Rejected</option>
								</select>
							</label>
						</div>

						{#if blockedReason}
							<span class="review-help" role="status">{blockedReason}</span>
						{/if}
						<div class="editor-footer">
							<div class="editor-primary-actions">
								<button
									type="button"
									class="btn-primary"
									onclick={() => void saveAndRerender(selectedItem)}
									disabled={Boolean(selectedItem.registryHold || selectedItem.probeError) ||
										rerenderingSha === selectedItem.sourceSha256 ||
										savingSha === selectedItem.sourceSha256 ||
										job?.status === 'running'}
									title={job?.status === 'running'
										? 'Wait for the active re-brand job to finish'
										: 'Save edits and re-render this video (⌘↵)'}
								>
									{rerenderingSha === selectedItem.sourceSha256
										? 'Starting render…'
										: 'Save & Re-render'}
								</button>
								<button
									type="button"
									class="btn-ghost"
									onclick={() => void saveItem(selectedItem)}
									disabled={savingSha === selectedItem.sourceSha256 || !selectedDirty}
									title={!selectedDirty ? 'All changes are saved' : 'Save metadata edits now'}
								>
									{savingSha === selectedItem.sourceSha256 ? 'Saving…' : 'Save'}
								</button>
								<button
									type="button"
									class={selectedItem.isPremiere ? 'btn-premiere active' : 'btn-premiere'}
									aria-pressed={Boolean(selectedItem.isPremiere)}
									onclick={() => void togglePremiere(selectedItem)}
									disabled={savingSha === selectedItem.sourceSha256}
									title="Tag as World Premiere so Show Compiler automatically groups it with Premiere bumpers (P)"
								>
									{selectedItem.isPremiere ? '★ Premiere' : '☆ Premiere'}
								</button>
								{#each CONTENT_TAG_OPTIONS as tagOpt (tagOpt.id)}
									{@const active = (selectedItem.contentTags ?? []).includes(tagOpt.id)}
									<button
										type="button"
										class={active ? 'btn-premiere active' : 'btn-premiere'}
										aria-pressed={active}
										onclick={() => void toggleContentTag(selectedItem, tagOpt.id)}
										disabled={savingSha === selectedItem.sourceSha256}
										title={tagOpt.title}
									>
										{active ? `✓ ${tagOpt.label}` : `+ ${tagOpt.label}`}
									</button>
								{/each}
								<button
									type="button"
									class="btn-approve"
									onclick={() => void quickTriage(selectedItem, 'approved', true)}
									disabled={savingSha === selectedItem.sourceSha256 || Boolean(blockedReason)}
									title={blockedReason ?? 'Approve for broadcast and advance (A)'}
								>
									Approve &amp; Next
								</button>
								{#if selectedItem.decision === 'rejected'}
									<button
										type="button"
										class="btn-ghost"
										disabled={Boolean(savingSha)}
										onclick={() => void quickTriage(selectedItem, 'pending')}>Reopen</button
									>
								{:else}
									<button
										type="button"
										class="btn-ghost btn-reject"
										disabled={Boolean(savingSha)}
										title="Move to Rejected. Reopen from the Rejected tab."
										onclick={() => void quickTriage(selectedItem, 'rejected')}>Reject</button
									>
								{/if}
								{#if selectedItem.decision !== 'held'}
									<button
										type="button"
										class="btn-ghost btn-hold"
										onclick={() => void quickTriage(selectedItem, 'held', true)}
										disabled={savingSha === selectedItem.sourceSha256}
										title="Hold this video and advance to the next (H)"
									>
										Hold
									</button>
								{/if}
							</div>

							<button
								type="button"
								class="details-toggle"
								aria-expanded={detailsOpen}
								onclick={() => (detailsOpen = !detailsOpen)}
							>
								{detailsOpen ? 'Hide QC & SIGNAL details' : 'QC & SIGNAL details'}
							</button>
						</div>

						{#if detailsOpen}
							<div class="details-drawer">
								{#if selectedItem.creditStatus === 'declared'}
									<p class="review-help">
										Creator declared locally. Verify registration and credits before delivery.
									</p>
								{:else if selectedItem.splitSheetId}
									<p class="review-help">Source split sheet · {selectedItem.splitSheetId}</p>
								{/if}
								<p class="review-help">
									QC · {selectedItem.analysis?.safetyStatus ?? 'Not analyzed'} &nbsp; Editorial · {selectedItem.decision}
									&nbsp; Rights · {selectedItem.rightsSide ?? 'Check source'} &nbsp; Delivery · verify
									per destination
								</p>
								<div class="details-grid">
									<label class="field">
										<span>Label style</span>
										<select
											aria-label={`${selectedItem.fileName} template`}
											value={selectedItem.label.template || 'collection-standard'}
											onchange={(event) =>
												updateField(
													selectedItem.sourceSha256,
													'template',
													event.currentTarget.value
												)}
										>
											<option value="collection-standard">Collection Standard (Title, Artist, Handle)</option>
											<option value="short-episodic">Short Film / Episodic Short (Bottom-Center Slide · 7s)</option>
											<option value="bumper">Bumper (Handle Only · &le;30s)</option>
											<option value="music-video">Music Video (Legacy Panel)</option>
										</select>
									</label>
									<label class="field">
										<span class="field-head"
											>Curator note <button
												type="button"
												class="link-btn"
												onclick={() => void timeNote()}>+ Timecode (T)</button
											></span
										>
										<input
											aria-label={`${selectedItem.fileName} note`}
											bind:this={noteInput}
											maxlength="2000"
											placeholder="Optional review note"
											value={selectedItem.note}
											oninput={(event) =>
												updateField(selectedItem.sourceSha256, 'note', event.currentTarget.value)}
										/>
									</label>
									<label class="field">
										<span>Reviewer</span>
										<input
											aria-label="Reviewer name"
											value={selectedItem.reviewerName}
											oninput={(event) =>
												updateField(
													selectedItem.sourceSha256,
													'reviewerName',
													event.currentTarget.value
												)}
										/>
									</label>
								</div>

								{#if selectedItem.analysis?.safetyReasons?.length}
									<p class="detail-line">
										<strong>QC evidence:</strong>
										{selectedItem.analysis.safetyReasons.join(' · ')}
									</p>
								{/if}
								{#if selectedItem.research?.excerpt}
									<p class="detail-line">
										<strong>Source metadata:</strong>
										{selectedItem.research.excerpt}
									</p>
								{/if}
								{#if selectedItem.research?.conflictNotes?.length}
									<p class="detail-line warn-text">
										{selectedItem.research.conflictNotes.join(' ')}
									</p>
								{/if}
								<p class="detail-line mono">{selectedItem.filePath}</p>

								<div class="detail-actions">
									<button
										type="button"
										class="btn-mini"
										onclick={() => void analyzeVideos([selectedItem.sourceSha256])}
										disabled={analyzing}
									>
										{analyzing ? 'Analyzing…' : 'Re-run QC'}
									</button>
									<button
										type="button"
										class="btn-mini"
										onclick={() => void validateItem(selectedItem)}
										disabled={validatingSha === selectedItem.sourceSha256}
									>
										{validatingSha === selectedItem.sourceSha256
											? 'Checking…'
											: 'Validate with SIGNAL'}
									</button>
									{#if selectedItem.research?.dossier}
										<button
											type="button"
											class="btn-mini"
											onclick={() => openDossier(selectedItem)}
										>
											Open dossier
										</button>
									{:else if researchLinks[selectedItem.sourceSha256]}
										<button
											type="button"
											class="btn-mini"
											onclick={() =>
												window.open(
													researchLinks[selectedItem.sourceSha256],
													'_blank',
													'noopener,noreferrer'
												)}
										>
											Open research topic
										</button>
									{:else}
										<button
											type="button"
											class="btn-mini"
											onclick={() => void createResearch(selectedItem)}
											disabled={researchSha === selectedItem.sourceSha256}
										>
											{researchSha === selectedItem.sourceSha256
												? 'Creating…'
												: 'Research creator'}
										</button>
									{/if}
								</div>
							</div>
						{/if}

						<div class="hotkey-hint">
							<span><kbd>↑</kbd><kbd>↓</kbd> Next/Prev</span>
							<span><kbd>←</kbd><kbd>→</kbd> {focusZone === 'queue' ? 'Intro / Outro' : '±10s scrub'}</span>
							<span><kbd>Space</kbd> Play</span>
							<span><kbd>P</kbd> Premiere</span>
							<span><kbd>A</kbd> Approve &amp; Next</span>
							<span><kbd>H</kbd> Hold</span>
							<span><kbd>B</kbd> Branded/Orig</span>
							<span><kbd>E</kbd> Edit</span>
							<span><kbd>⌘↵</kbd> Re-render</span>
						</div>
					</section>
				{:else}
					<div class="empty-state stage-empty">
						<h2>{search.trim() ? 'No matching videos' : 'All caught up'}</h2>
						<p>
							{search.trim()
								? `No videos match "${search.trim()}" in the current queue filter.`
								: 'No videos remain in this filter bucket.'}
						</p>
						<div class="empty-actions">
							{#if search.trim()}
								<button type="button" class="btn-ghost" onclick={() => (search = '')}>
									Clear search
								</button>
							{/if}
							{#if filter !== 'all'}
								<button type="button" class="btn-primary" onclick={() => (filter = 'all')}>
									Show all ({realItems.length})
								</button>
							{/if}
						</div>
					</div>
				{/if}
			</section>

			<!-- Right Rail (410px, mirrors Show Compiler Library rail): Clean Scannable Queue -->
			<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
			<aside
				class="queue-pane"
				class:zone-active={focusZone === 'queue'}
				aria-label="Incoming videos queue"
				data-oaei-target="branding-queue"
				onmousedown={() => (focusZone = 'queue')}
			>
				<div class="queue-controls">
					{#if batchWarning}<span role="alert" class="review-help">{batchWarning}</span>{/if}
					{#if weekend && filter === 'weekend'}
						<section class="weekend-summary" aria-label="Weekend progress">
							<strong>Weekend · {selectedItem?.weekendPosition ?? '–'} / {weekend.total}</strong>
							<button
								type="button"
								class="btn-mini"
								onclick={() => selectByIndex(selectedIndex + 1, false)}
								disabled={selectedIndex < 0 || selectedIndex + 1 >= visible.length}
								>Next only</button
							>
							<span
								>{pendingWeekend.length} pending · {formatDuration(Math.round(remainingSeconds))} · {pendingWeekend.filter(
									(i) => i.researchStatus !== 'verified'
								).length} labels · {pendingWeekend.filter((i) => i.creditNameReview).length} names</span
							>
							{#if weekend.missing.length}<span role="alert"
									>Missing original positions {weekend.missing.join(', ')}</span
								>{/if}
							{#if selectedItem?.weekendChanged}<span role="alert"
									>Media or credit changed. Recheck before approval.</span
								>
							{:else if selectedItem?.creditNameReview}
								<span class="credit-check"
									>Check credit · {selectedItem.creditProfile ??
										selectedItem.label.artist}{selectedItem.creditSheetName
										? ' / ' + selectedItem.creditSheetName
										: ' / source sheet'}</span
								>
							{/if}
							<span>Reviewer · {selectedItem?.reviewerName?.trim() || 'Unassigned'}</span>
							<span class="desktop-keys"
								>↑ ↓ Browse · T Note · A Approve · H Hold · C Correct · R Reject</span
							>
						</section>
					{/if}
					<div class="queue-search-row">
						<input
							class="search-input"
							type="search"
							placeholder="Title, artist, flag, reviewer or note…"
							aria-label="Search branding review"
							value={search}
							oninput={(event) => (search = event.currentTarget.value)}
						/>
						<button
							type="button"
							class="btn-mini"
							onclick={() => void load()}
							disabled={loading}
							title="Reload intake"
						>
							Reload
						</button>
					</div>
					<div class="queue-search-row">
						<select
							disabled={filter === 'weekend'}
							class="search-input"
							aria-label="Sort review queue"
							bind:value={queueSort}
						>
							{#each reviewSorts as key (key)}
								<option value={key}
									>{filter === 'weekend' && key === 'inventory'
										? 'Saved order'
										: queueSortLabels[key]}</option
								>
							{/each}
						</select>
						<select class="search-input" aria-label="Filter by QC flag" bind:value={queueSignal}>
							<option value="">All QC flags</option>
							{#each reviewSignals as key (key)}
								<option value={key}
									>{CONTEXT_FLAG_LABEL[key] ?? SAFETY_LABEL[key] ?? 'Not analyzed'}</option
								>
							{/each}
						</select>
					</div>
					<div class="filter-tabs" role="tablist" aria-label="Filter queue">
						{#each FILTERS as option (option.id)}
							{#if (option.id !== 'test' || filterCounts.test > 0) && (option.id !== 'weekend' || weekend)}
								<button
									type="button"
									role="tab"
									aria-selected={filter === option.id}
									class:active={filter === option.id}
									onclick={() => {
										if (option.id === 'weekend') restoreBatch();
										else filter = option.id;
									}}
								>
									{option.label}
									<span class="tab-count">{filterCounts[option.id]}</span>
								</button>
							{/if}
						{/each}
					</div>
				</div>

				<div class="queue-meta">
					<span aria-live="polite"
						>Showing {visible.length} of {filter === 'test'
							? filterCounts.test
							: realItems.length}</span
					>
					<div class="queue-meta-right">
						<span class="zone-chip" class:active={focusZone === 'queue'}>
							{focusZone === 'queue' ? '← Intro · → Outro' : 'Click for Intro/Outro'}
						</span>
						<label class="autoplay-toggle" title="Auto-play when switching videos with ↑/↓">
							<input type="checkbox" bind:checked={autoPlayOnSwitch} />
							<span>Auto-play</span>
						</label>
						{#if selected.size > 0}
							<button type="button" class="link-btn" onclick={() => selected.clear()}>
								Clear ({selected.size})
							</button>
						{/if}
					</div>
				</div>

				<ul class="queue-list" bind:this={queueListEl}>
					{#each visible as item, idx (item.filePath || item.sourceSha256 || idx)}
						{@const active = selectedItem?.filePath === item.filePath}
						{@const flagged = isFlagged(item)}
						<li
							class="queue-row"
							class:active
							data-oaei-target="branding-queue-item"
							data-oaei-item-id={item.sourceSha256}
						>
							<input
								type="checkbox"
								class="row-check"
								aria-label={`Select ${item.label.title}`}
								checked={selected.has(item.sourceSha256)}
								onclick={(event) => event.stopPropagation()}
								onchange={() => toggleSelected(item.sourceSha256)}
							/>
							<button type="button" class="row-main" onclick={() => selectItem(item, 'queue')}>
								<div class="row-top">
									<strong class="row-title" title={item.label.title}>{item.label.title}</strong>
									<span class="row-dur">{formatDuration(item.durationSeconds)}</span>
								</div>
								<div
									class="row-sub"
									title={item.label.handle
										? `${item.label.artist} · ${item.label.handle}`
										: item.label.artist}
								>
									<span>
										{item.label.artist}{#if item.label.handle}
											· {item.label.handle}{/if}
									</span>
								</div>
								{#if item.reviewerName && item.reviewerName !== 'Auto-Pilot'}
									<div class="row-sub" title={item.note}>
										{item.reviewerName}{item.note ? ` · ${item.note}` : ''}
									</div>
								{/if}
								<div class="row-pills">
									{#if item.brandedPath}
										<span class="mini-pill ok">Branded</span>
									{:else}
										<span class="mini-pill neutral">Raw</span>
									{/if}
									{#if item.creditStatus === 'declared'}
										<span class="mini-pill warn">Credit unverified</span>
									{/if}
									{#if item.isPremiere}
										<span class="mini-pill accent">★ Premiere</span>
									{/if}
									{#each item.contentTags ?? [] as tag (tag)}
										<span class="mini-pill accent">{CONTENT_TAG_LABEL[tag] ?? tag}</span>
									{/each}
									{#if !item.label.handle.trim()}
										<span class="mini-pill warn">No handle</span>
									{/if}
									{#if item.analysis && item.analysis.safetyStatus !== 'clear'}
										<span class="mini-pill {safetyBadgeClass(item.analysis.safetyStatus)}">
											{SAFETY_LABEL[item.analysis.safetyStatus] ?? item.analysis.safetyStatus}
										</span>
									{/if}
									{#if item.registryHold}
										<span class="mini-pill danger">Registry hold</span>
									{:else if item.creditNameReview}
										<span class="mini-pill warn">Check credit name</span>
									{/if}
									{#if item.probeError === 'missing_video_stream'}
										<span class="mini-pill danger">No video stream</span>
									{/if}
									{#if flagged}
										{#each item.contextFlags ?? [] as flag (flag)}
											<span class="mini-pill warn">{CONTEXT_FLAG_LABEL[flag] ?? flag}</span>
										{/each}
									{/if}
									{#if item.decision === 'approved'}
										<span class="mini-pill accent">Approved</span>
									{:else if item.decision === 'rejected'}
										<span class="mini-pill danger">Rejected</span>
									{:else if item.decision === 'held'}
										<span class="mini-pill warn">Held</span>
									{:else if item.decision === 'needs_correction'}
										<span class="mini-pill warn">Fix</span>
									{/if}
								</div>
							</button>
							<span class="row-play" aria-hidden="true">
								<StudioIcon name="play" size={14} />
							</span>
						</li>
					{:else}
						<li class="queue-empty">
							{filter === 'weekend' && !pendingWeekend.length
								? 'No pending videos left in this collection.'
								: 'No videos in this view.'}
							<button
								class="btn-mini"
								type="button"
								onclick={() => {
									filter = 'all';
									search = '';
									queueSignal = '';
								}}>Clear filters</button
							>
						</li>
					{/each}
				</ul>
			</aside>
		</div>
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
	.review-shell {
		position: relative;
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
	}
	.branding-verdict-chip .verdict-dot {
		width: 7px;
		height: 7px;
		border-radius: var(--radius-full);
		background: var(--color-status-warn);
		flex-shrink: 0;
	}
	.branding-verdict-chip.ready .verdict-dot {
		background: var(--color-status-ok);
	}
	.branding-verdict-chip.ready {
		color: var(--color-status-ok);
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
	}
	.branding-menu-wrap {
		position: relative;
		display: inline-flex;
	}
	.branding-dropdown {
		position: absolute;
		top: calc(100% + 6px);
		right: 0;
		min-width: 200px;
		padding: var(--space-1);
		border-radius: var(--radius-xl);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-glass-strong);
		backdrop-filter: blur(18px);
		-webkit-backdrop-filter: blur(18px);
		box-shadow: var(--shadow-lg);
		z-index: var(--z-popover);
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.branding-dropdown-item {
		display: flex;
		align-items: center;
		justify-content: space-between;
		width: 100%;
		padding: 6px 10px;
		border-radius: var(--radius-md);
		border: 1px solid transparent;
		background: transparent;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		text-align: left;
		cursor: pointer;
	}
	.branding-dropdown-item:hover:not(:disabled) {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}
	.branding-dropdown-item:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
	.branding-dropdown-sep {
		height: 1px;
		margin: 4px 6px;
		background: var(--color-border-subtle);
	}
	.status-pill {
		font: inherit;
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		padding: 0.2rem 0.55rem;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
		cursor: pointer;
		white-space: nowrap;
		transition:
			background var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard);
	}
	.status-pill:hover {
		border-color: var(--color-border-strong);
		color: var(--color-text-primary);
	}
	.status-pill.ok {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok-border);
		color: var(--color-status-ok);
	}
	.status-pill.warn {
		background: var(--color-status-warn-soft);
		border-color: var(--color-status-warn-border);
		color: var(--color-status-warn);
	}
	.status-pill.danger {
		background: var(--color-status-danger-soft);
		border-color: var(--color-status-danger-border);
		color: var(--color-status-danger);
	}
	.status-pill.muted {
		background: var(--color-surface-raised);
		border-color: var(--color-border-subtle);
		color: var(--color-text-secondary);
	}
	.inline-drawer {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem 0.85rem;
		padding: 0.45rem 1rem;
		background: var(--color-surface-raised);
		border-bottom: 1px solid var(--color-border-subtle);
		font-size: var(--text-xs);
	}
	.inline-drawer-controls {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
	}
	.inline-drawer-meta {
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
	}
	.inline-field {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
	}
	.inline-field.grow {
		flex: 1 1 16rem;
		min-width: 0;
	}
	.inline-field.grow .inline-url-input {
		width: 100%;
		min-width: 0;
	}
	.inline-field select,
	.inline-url-input {
		font: inherit;
		font-size: var(--text-xs);
		padding: 0.18rem 0.4rem;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
	}
	.inline-url-input {
		min-width: 15rem;
	}
	.inline-check {
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
		font-size: var(--text-2xs);
		color: var(--color-text-primary);
		cursor: pointer;
	}
	.btn-ghost,
	.btn-primary,
	.btn-approve,
	.btn-mini {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 0.3rem;
		font: inherit;
		font-size: var(--text-xs);
		min-height: 32px;
		border-radius: var(--radius-md);
		padding: 0 var(--space-3);
		cursor: pointer;
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-raised);
		color: var(--color-text-primary);
		transition:
			background var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard),
			opacity var(--duration-fast) var(--ease-standard);
	}
	.btn-ghost:hover:not(:disabled),
	.btn-mini:hover:not(:disabled) {
		border-color: var(--color-border-strong);
		background: var(--color-surface-overlay);
	}
	.btn-ghost.btn-hold:hover:not(:disabled) {
		border-color: var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}
	.btn-primary {
		background: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		font-weight: var(--weight-semibold);
	}
	.btn-primary:hover:not(:disabled) {
		filter: brightness(1.08);
	}
	.btn-approve {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok-border);
		color: var(--color-status-ok);
		font-weight: var(--weight-semibold);
	}
	.btn-approve:hover:not(:disabled) {
		filter: brightness(1.12);
	}
	.btn-mini {
		min-height: 26px;
		font-size: var(--text-2xs);
		padding: 0 var(--space-2);
		border-radius: var(--radius-sm);
	}
	.btn-ghost:disabled,
	.btn-primary:disabled,
	.btn-approve:disabled,
	.btn-mini:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
	.play-btn {
		min-width: 3.6rem;
		font-weight: 600;
	}
	.bar-divider {
		width: 1px;
		height: 1rem;
		background: var(--color-border-subtle);
		margin: 0 0.1rem;
	}
	.status-banner {
		position: fixed;
		bottom: var(--space-6);
		right: calc(var(--space-6) + var(--codrive-active-width, 0px));
		z-index: var(--z-toast);
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-4);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		background: var(--color-surface-glass-strong);
		border: 1px solid var(--color-accent-interactive-border);
		border-radius: var(--radius-full);
		box-shadow: var(--shadow-dock);
		color: var(--color-text-primary);
		animation: studioSlideUp var(--duration-base) var(--ease-standard);
	}
	.error-banner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: 0.42rem 1rem;
		font-size: var(--text-xs);
		border-bottom: 1px solid var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}
	.banner-dismiss {
		border: 0;
		background: transparent;
		color: inherit;
		font-size: var(--text-base);
		line-height: 1;
		padding: 0 0.25rem;
		cursor: pointer;
		border-radius: var(--radius-sm);
		opacity: 0.8;
	}
	.banner-dismiss:hover {
		opacity: 1;
		background: var(--color-surface-overlay);
	}
	.job-dismiss {
		margin-left: auto;
	}
	.job-strip {
		display: grid;
		gap: 0.3rem;
		padding: 0.45rem 1rem;
		background: var(--color-surface-card);
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.job-strip-meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.75rem;
		font-size: var(--text-xs);
	}
	.job-strip progress {
		width: 100%;
		height: 0.35rem;
		accent-color: var(--color-accent-interactive);
	}
	.empty-state {
		padding: 2rem;
		max-width: 560px;
		margin: 2rem auto;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		display: grid;
		gap: 0.65rem;
	}
	.empty-state h2 {
		margin: 0;
		font-size: var(--text-lg);
	}
	.empty-state p {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}
	.empty-actions {
		display: flex;
		gap: 0.5rem;
		margin-top: 0.25rem;
	}
	.studio-grid {
		flex: 1;
		min-height: 0;
		display: grid;
		grid-template-columns: minmax(0, 1fr) 390px;
		gap: 0.65rem;
		padding: 0.6rem 1rem;
		overflow: hidden;
	}
	.stage-pane {
		min-height: 0;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		overflow-y: auto;
	}
	.player-card {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		padding: 0.5rem 0.65rem;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		transition: border-color 140ms ease;
	}
	.player-card.zone-active,
	.queue-pane.zone-active {
		border-color: var(--color-accent-interactive-border);
	}
	.player-bar {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: center;
		gap: 0.4rem;
	}
	.source-tabs,
	.transport {
		display: flex;
		align-items: center;
		gap: 0.3rem;
		flex-wrap: wrap;
	}
	.source-tabs button {
		font: inherit;
		font-size: var(--text-xs);
		padding: 0.26rem 0.6rem;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
		cursor: pointer;
	}
	.source-tabs button.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		font-weight: 600;
	}
	.source-tabs button:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}
	.zone-chip {
		font-size: var(--text-2xs);
		padding: 0.16rem 0.45rem;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-muted);
		white-space: nowrap;
	}
	.zone-chip.active {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		font-weight: 600;
	}
	/* External scrubber bar sits strictly ABOVE the video frame */
	.scrubber-row {
		display: flex;
		align-items: center;
		gap: 0.55rem;
		padding: 0.1rem 0.15rem;
	}
	.timecode {
		font-size: var(--text-2xs);
		font-family: var(--font-mono);
		color: var(--color-text-secondary);
		font-variant-numeric: tabular-nums;
		min-width: 2.8rem;
		text-align: center;
	}
	.scrubber-track {
		position: relative;
		flex: 1;
		height: 0.55rem;
		border-radius: var(--radius-full);
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		cursor: pointer;
		overflow: visible;
	}
	.credit-marker {
		position: absolute;
		top: 0;
		bottom: 0;
		background: var(--color-status-ok-soft);
		pointer-events: none;
	}
	.intro-marker {
		left: 0;
		border-radius: var(--radius-full);
	}
	.outro-marker {
		right: 0;
		border-radius: var(--radius-full);
	}
	.scrubber-fill {
		position: absolute;
		left: 0;
		top: 0;
		bottom: 0;
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive);
		pointer-events: none;
	}
	.scrubber-thumb {
		position: absolute;
		top: 50%;
		width: 0.72rem;
		height: 0.72rem;
		border-radius: var(--radius-full);
		background: var(--color-text-primary);
		border: 2px solid var(--color-accent-interactive);
		transform: translate(-50%, -50%);
		pointer-events: none;
	}
	.seek-pulse {
		font-size: var(--text-2xs);
		font-weight: 600;
		color: var(--color-accent-interactive);
		white-space: nowrap;
	}
	.video-frame {
		position: relative;
		width: 100%;
		aspect-ratio: 16 / 9;
		max-height: clamp(320px, 50vh, 560px);
		background: var(--color-surface-bg);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		overflow: hidden;
		display: flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
	}
	.video-frame video {
		width: 100%;
		height: 100%;
		object-fit: contain;
		display: block;
	}
	.player-caption {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
		font-size: var(--text-xs);
	}
	.caption-title {
		font-weight: 600;
		color: var(--color-text-primary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.caption-meta {
		color: var(--color-text-muted);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.editor-card {
		display: grid;
		gap: 0.45rem;
		padding: 0.6rem 0.75rem;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
	}
	.editor-head {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
		flex-wrap: wrap;
	}
	.editor-badges {
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem;
		align-items: center;
	}
	.save-state {
		padding: 0.1rem 0.5rem;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-raised);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		color: var(--color-text-muted);
	}
	.save-state.saving {
		background: var(--color-status-warn-soft);
		border-color: var(--color-status-warn-border);
		color: var(--color-status-warn);
	}
	.save-state.saved {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok-border);
		color: var(--color-status-ok);
	}
	.editor-fields {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		align-items: start;
		gap: 0.45rem 0.6rem;
	}
	.field {
		display: grid;
		gap: 0.2rem;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.field > span {
		min-height: 1.15rem;
		display: flex;
		align-items: center;
	}
	.field input,
	.field select,
	.search-input {
		width: 100%;
		height: 30px;
		box-sizing: border-box;
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		padding: 0 0.55rem;
		font: inherit;
		font-size: var(--text-xs);
	}
	.field input:focus-visible,
	.field select:focus-visible,
	.search-input:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: 1px;
		border-color: var(--color-accent-interactive);
	}
	.review-help {
		overflow-wrap: anywhere;
		color: var(--color-text-secondary);
		font-size: var(--text-caption);
	}
	.editor-footer {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
		flex-wrap: wrap;
	}
	.editor-primary-actions {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		flex-wrap: wrap;
	}
	.btn-premiere {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		min-height: 32px;
		padding: 0 var(--space-3);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
		font: inherit;
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		transition:
			background var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard);
	}
	.btn-premiere:hover:not(:disabled) {
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}
	.btn-premiere.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}
	.btn-premiere:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
	.details-toggle,
	.link-btn {
		border: 0;
		background: transparent;
		color: var(--color-accent-interactive);
		font: inherit;
		font-size: var(--text-xs);
		cursor: pointer;
		padding: 0;
		line-height: 1;
	}
	.details-toggle:hover,
	.link-btn:hover {
		text-decoration: underline;
	}
	.details-drawer {
		display: grid;
		gap: 0.5rem;
		padding-top: 0.6rem;
		border-top: 1px solid var(--color-border-subtle);
	}
	.details-grid {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 0.6rem;
	}
	.detail-line {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		line-height: 1.45;
	}
	.detail-line.warn-text {
		color: var(--color-status-warn);
	}
	.detail-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
	}
	.hotkey-hint {
		display: flex;
		flex-wrap: wrap;
		gap: 0.65rem;
		padding-top: 0.45rem;
		border-top: 1px solid var(--color-border-subtle);
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.hotkey-hint kbd {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		padding: 0.06rem 0.3rem;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-raised);
		color: var(--color-text-primary);
		margin-right: 0.15rem;
	}
	.mono {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		word-break: break-all;
		color: var(--color-text-muted);
	}
	.queue-pane {
		min-height: 0;
		display: flex;
		flex-direction: column;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		overflow: hidden;
		transition: border-color 140ms ease;
	}
	.weekend-summary {
		display: grid;
		grid-template-columns: 1fr auto;
		align-items: center;
		gap: 0.25rem;
		padding: 0.5rem 0.6rem;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		font-size: 0.78rem;
		line-height: 1.4;
		background: var(--color-surface-card);
	}
	.weekend-summary span {
		grid-column: 1/-1;
		overflow-wrap: anywhere;
	}
	.weekend-summary strong {
		font-size: 0.92rem;
	}
	.weekend-summary .credit-check {
		color: var(--color-status-warn);
		font-weight: 600;
	}
	.queue-search-row .search-input {
		min-width: 0;
	}
	.btn-ghost.btn-reject {
		color: var(--color-status-danger);
	}
	.queue-controls {
		display: grid;
		gap: 0.5rem;
		padding: 0.65rem;
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.queue-search-row {
		display: flex;
		gap: 0.4rem;
		align-items: center;
	}
	.filter-tabs {
		display: flex;
		flex-wrap: wrap;
		gap: 0.3rem;
	}
	.filter-tabs button {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		font: inherit;
		font-size: var(--text-2xs);
		padding: 0.22rem 0.5rem;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
		cursor: pointer;
	}
	.filter-tabs button.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-text-primary);
		font-weight: 600;
	}
	.tab-count {
		color: var(--color-text-muted);
		font-variant-numeric: tabular-nums;
	}
	.queue-meta {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.4rem;
		padding: 0.38rem 0.65rem;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		border-bottom: 1px solid var(--color-border-subtle);
		flex-wrap: wrap;
	}
	.queue-meta-right {
		display: flex;
		align-items: center;
		gap: 0.45rem;
	}
	.autoplay-toggle {
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
		cursor: pointer;
		color: var(--color-text-secondary);
	}
	.autoplay-toggle input {
		margin: 0;
	}
	.queue-list {
		list-style: none;
		margin: 0;
		padding: 0.35rem;
		overflow-y: auto;
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
	}
	.queue-row {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		align-items: center;
		gap: 0.45rem;
		padding: 0.5rem 0.55rem;
		border-radius: var(--radius-md);
		border: 1px solid transparent;
		background: var(--color-surface-raised);
		transition: border-color 120ms ease, background 120ms ease;
	}
	.queue-row:hover {
		border-color: var(--color-border-subtle);
	}
	.queue-row.active {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
	}
	.row-check {
		margin: 0;
		cursor: pointer;
	}
	.row-main {
		grid-template-columns: minmax(0, 1fr);
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		padding: 0;
		cursor: pointer;
		display: grid;
		gap: 0.2rem;
		min-width: 0;
	}
	.row-top {
		min-width: 0;
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: 0.4rem;
	}
	.row-title {
		min-width: 0;
		font-size: var(--text-xs);
		font-weight: 600;
		color: var(--color-text-primary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.row-dur {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		font-variant-numeric: tabular-nums;
		flex-shrink: 0;
	}
	.row-sub {
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.row-pills {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem;
		margin-top: 0.1rem;
	}
	.row-play {
		color: var(--color-text-muted);
		display: inline-flex;
		align-items: center;
	}
	.badge,
	.mini-pill {
		display: inline-flex;
		align-items: center;
		font-size: var(--text-2xs);
		font-weight: 600;
		padding: 0.14rem 0.45rem;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
	}
	.mini-pill {
		padding: 0.08rem 0.38rem;
		font-weight: 500;
	}
	.badge-removable {
		gap: 0.25rem;
		padding-right: 0.22rem;
	}
	.badge-remove {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1rem;
		height: 1rem;
		padding: 0;
		border: 0;
		border-radius: var(--radius-full);
		background: transparent;
		color: inherit;
		font-size: 0.78rem;
		line-height: 1;
		opacity: 0.72;
		cursor: pointer;
		transition:
			opacity 120ms ease,
			background-color 120ms ease;
	}
	.badge-remove:hover:not(:disabled),
	.badge-remove:focus-visible {
		opacity: 1;
		background: var(--color-border-glass-strong);
	}
	.badge-remove:disabled {
		opacity: 0.35;
		cursor: not-allowed;
	}
	.badge.dismissed {
		background: transparent;
		border-style: dashed;
		border-color: var(--color-border-subtle);
		color: var(--color-text-muted);
		text-decoration: line-through;
		font-weight: 500;
		cursor: pointer;
		transition:
			border-color 120ms ease,
			color 120ms ease;
	}
	.badge.dismissed:hover:not(:disabled) {
		border-color: var(--color-border-strong);
		color: var(--color-text-secondary);
		text-decoration: none;
	}
	.badge.dismissed:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}
	.badge.ok,
	.mini-pill.ok {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok-border);
		color: var(--color-status-ok);
	}
	.badge.warn,
	.mini-pill.warn {
		background: var(--color-status-warn-soft);
		border-color: var(--color-status-warn-border);
		color: var(--color-status-warn);
	}
	.badge.danger,
	.mini-pill.danger {
		background: var(--color-status-danger-soft);
		border-color: var(--color-status-danger-border);
		color: var(--color-status-danger);
	}
	.badge.accent,
	.mini-pill.accent {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}
	.badge.muted {
		color: var(--color-text-muted);
	}
	.field-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
	}
	.candidate-row {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
		margin-top: var(--space-1);
	}
	.candidate-chip {
		border: 1px solid var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		border-radius: var(--radius-full);
		font-size: var(--text-2xs);
		font-weight: 600;
		padding: 0.12rem 0.5rem;
		cursor: pointer;
	}
	.creators-slideover-backdrop {
		position: absolute;
		inset: 0;
		z-index: var(--z-drawer);
		background: var(--color-surface-scrim);
	}
	.creators-slideover {
		position: absolute;
		top: 0;
		right: 0;
		bottom: 0;
		width: min(500px, 92vw);
		z-index: var(--z-drawer-panel);
		display: flex;
		flex-direction: column;
		background: var(--color-surface-card);
		border-left: 1px solid var(--color-border-strong);
		box-shadow: var(--shadow-lg);
		overflow: hidden;
	}
	.creators-slideover-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		border-bottom: 1px solid var(--color-border-subtle);
		background: var(--color-surface-raised);
	}
	.creators-slideover-head > div {
		display: flex;
		flex-direction: column;
		gap: 0.1rem;
	}
	.creators-slideover-head strong {
		font-size: var(--text-sm);
		color: var(--color-text-primary);
	}
	.creators-slideover-sub {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.creators-slideover-toolbar {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-3) var(--space-4);
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.creators-search-input,
	.creator-handle-input {
		width: 100%;
		font: inherit;
		font-size: var(--text-xs);
		padding: 0.34rem 0.55rem;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
	}
	.creators-search-input:focus-visible,
	.creator-handle-input:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: 1px;
		border-color: var(--color-accent-interactive);
	}
	.creators-toolbar-actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		align-items: center;
	}
	.btn-mini.active-pill {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		font-weight: 600;
	}
	.creators-list {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-3) var(--space-4);
		overflow-y: auto;
	}
	.creator-dir-row {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-raised);
	}
	.creator-dir-row.missing {
		border-color: var(--color-status-warn-border);
	}
	.creator-dir-meta {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: var(--space-2);
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.creator-dir-meta strong {
		font-size: var(--text-xs);
		color: var(--color-text-primary);
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.creator-dir-meta span {
		flex-shrink: 0;
		white-space: nowrap;
	}
	.queue-empty {
		padding: var(--space-5) var(--space-3);
		text-align: center;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}
	.stage-empty {
		margin: auto;
	}
	.creator-dir-controls {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		gap: var(--space-2);
		align-items: center;
	}
	.creators-empty {
		margin: var(--space-4) 0;
		text-align: center;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}
	.mobile-progress {
		display: none;
	}
	@media (max-width: 1080px) {
		.desktop-keys {
			display: none;
		}
		.mobile-progress {
			display: grid;
			gap: 0.25rem;
			font-size: var(--text-xs);
			line-height: 1.35;
			overflow-wrap: anywhere;
		}
		.mobile-progress span {
			color: var(--color-status-warn);
		}
		.caption-title {
			min-width: 0;
		}
		.studio-grid {
			grid-template-columns: minmax(0, 1fr);
			grid-auto-rows: max-content;
			align-content: start;
			overflow: auto;
		}
		.stage-pane {
			min-width: 0;
			overflow: visible;
		}
		.queue-pane {
			min-width: 0;
			overflow: hidden;
		}
		.queue-list {
			flex: none;
			max-height: 60vh;
		}
		.queue-row {
			flex-shrink: 0;
		}
		.queue-meta,
		.editor-head {
			flex-wrap: wrap;
		}
		.editor-fields,
		.details-grid {
			grid-template-columns: 1fr;
		}
	}
</style>
