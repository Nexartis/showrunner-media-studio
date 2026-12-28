<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import { TimelineRulerHeader, VideoScrubOverlay, WorkspaceHeader } from '$lib/components/shared';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import { formatBytes } from '$lib/utils/format';
	import { pauseAndReleaseMedia, releaseMediaOnDestroy } from '$lib/studio/media-cleanup';
	import ReviewQueue from './ReviewQueue.svelte';
	import StudioWorkspace from './StudioWorkspace.svelte';
	import MetadataCorrectionsDrawer from './show-compiler/MetadataCorrectionsDrawer.svelte';
	import CompilationInsightsPanel from './show-compiler/CompilationInsightsPanel.svelte';
	import CompilationBuilderStudio from './show-compiler/CompilationBuilderStudio.svelte';
	import ConceptArchitectDrawer from './show-compiler/ConceptArchitectDrawer.svelte';
	import ShowCompilerModals, {
		type ActiveCompilerModal
	} from './show-compiler/ShowCompilerModals.svelte';
	import HorizontalCueStrip from './show-compiler/HorizontalCueStrip.svelte';
	import TransitionConfiguratorPopover from './show-compiler/TransitionConfiguratorPopover.svelte';
	import {
		DEFAULT_CATALOG_WIDTH,
		DEFAULT_STUDIO_MONITOR_HEIGHT,
		DEFAULT_TIMELINE_ZOOM,
		MAX_TIMELINE_ZOOM,
		MIN_TIMELINE_ZOOM,
		studioLayout
	} from '$lib/studio/workspace-preferences.svelte';
	import { clearOperatorContext, publishOperatorContext } from '$lib/agent/telemetry';
	import {
		classifyStorage503,
		notifyStorageUnavailable,
		STUDIO_STORAGE_RECOVERED_EVENT
	} from '$lib/studio/storage-recovery';
	import './show-compiler/studio-controls.css';
	import {
		analyzeCatalogIntelligence,
		analyzeNightLineup,
		computeAutoSeparatedCueIndex,
		effectiveCatalogItem,
		clearPlaylistMetadata,
		fetchBroadcastHistory,
		fetchTransitionSuggestions,
		formatDuration,
		formatTimecode,
		humanAssetTypeLabel,
		humanCueRoleLabel,
		hydrateCompilationRecord,
		isBroadcastRecordCurrent,
		keepAdvisoryChoice,
		loadSessionDrafts,
		loadWorkingCrates,
		matchesCatalogSearch,
		knowledgeGraphSearch,
		missingMetadataFields,
		programmeMediaSegments,
		saveSessionDrafts,
		saveWorkingCrates,
		showCompilerApi,
		synthesizedTags,
		type BroadcastChannelSummary,
		type BroadcastTransitionTemplateId,
		type CatalogItem,
		type CompItemRef,
		type CompilationBroadcastRecord,
		type CompilationRecord,
		type CorrectionEntry,
		type CorrectionsState,
		type CueRole,
		type CueTransitionSpec,
		type DeliveryPackageResult,
		type ExternalDriveEntry,
		type ExternalDriveVolumeInfo,
		type KnowledgeGraphVideoHit,
		type PlanStatusResponse,
		type ShowrunnerCloudEntry,
		type ShowrunnerDownloadJob,
		type TransitionSuggestionsResponse
	} from '$lib/show-compiler/client';
	import {
		BROADCAST_TRANSITION_TEMPLATES,
		formatTransitionGlyph,
		formatTransitionSummaryBadge,
		getTransitionTemplate,
		isCustomTransitionSpec,
		resolveBoundaryTransition
	} from '$lib/show-compiler/transition-templates';

	type SubView = 'order' | 'builder' | 'bumper' | 'review';
	type LibrarySource =
		'local' | 'recent_30d' | 'bumpers' | 'external_drive' | 'published' | 'private' | 'cached';
	type PlayerSource = 'playlist' | 'review' | 'rendered';
	type StatusTone = 'info' | 'ok' | 'warn' | 'error';

	interface DragPayload {
		kind: 'cue' | 'catalog' | 'cloud';
		cueIndex?: number;
		itemId?: string;
		cloudKey?: string;
	}

	interface Props {
		initialSubView?: SubView;
		initialCompId?: string | null;
		showrunnerBaseUrl?: string | null;
		desktopNeedsReconnect?: boolean;
		onOpenConnect?: () => void;
		onRefreshConnection?: () => void;
		onActiveCompChange?: (compId: string | null) => void;
		onDraftStateChange?: (state: { dirty: boolean; summary?: string }) => void;
		onNavigateStation?: (
			station: string,
			options?: { finalReview?: boolean; projectId?: string; tab?: string }
		) => void;
		onOpenCodrive?: (prefillPrompt?: string) => void;
		embedded?: boolean;
	}

	let {
		initialSubView = 'order',
		initialCompId = null,
		showrunnerBaseUrl = null,
		desktopNeedsReconnect = false,
		onOpenConnect,
		onRefreshConnection,
		onActiveCompChange,
		onDraftStateChange,
		onNavigateStation,
		onOpenCodrive,
		embedded = false
	}: Props = $props();

	let subView = $derived<SubView>(initialSubView);

	let loading = $state(true);
	let loadError = $state('');
	let loadErrorKind = $state<'storage' | 'not_initialized' | 'error' | null>(null);
	let storageRecoveryLabel = $state<string | null>(null);
	let storageRetryAttempt = $state(0);
	let storageRetryTimer: ReturnType<typeof setTimeout> | null = null;
	let videoRetryTimer: ReturnType<typeof setTimeout> | null = null;
	let saveRetryTimer: ReturnType<typeof setTimeout> | null = null;
	let broadcastLoadInFlight: Promise<void> | null = null;
	let externalDriveLoadedOnce = false;
	let resolvedOut = $state('');
	let initializing = $state(false);
	let showSafeGuides = $state(false);
	let showShortsGuide = $state(false);
	let externalRevisionNotice = $state<number | null>(null);
	let statusBar = $state('');
	let statusTone = $state<StatusTone>('info');
	let busy = $state(false);
	let rotatingBumpers = $state(false);

	function setStatus(message: string, tone: StatusTone = 'info') {
		statusBar = message;
		statusTone = tone;
	}

	let revision = $state(0);
	let comps = $state<CompilationRecord[]>([]);
	let savedComps = $state<Map<string, CompilationRecord>>(new Map());
	let dirtyIds = $state<Set<string>>(new Set());
	let activeCompId = $state<string | null>(untrack(() => initialCompId));
	let catalogItems = $state<CatalogItem[]>([]);
	let corrections = $state<CorrectionsState>({
		schema: 'aimvs-dj-sets-corrections/v1',
		revision: 0,
		updatedAt: null,
		entries: {}
	});
	let planStatus = $state<PlanStatusResponse | null>(null);
	let deliveryByComp = $state<Record<string, DeliveryPackageResult>>({});
	let broadcastChannels = $state<BroadcastChannelSummary[]>([]);
	let defaultChannelId = $state<string | null>(null);
	let broadcastRecords = $state<Record<string, CompilationBroadcastRecord>>({});
	let insightsExpanded = $state(false);
	let conceptDrawerOpen = $state(false);
	let pullingConceptRemote = $state(false);
	let refiningCompV4 = $state(false);

	// Progressive-disclosure menus, boundary overrides, and resizable splitters
	let subnavMenuOpen = $state(false);
	let openCueMenuKey = $state<string | null>(null);
	let openTagMenuKey = $state<string | null>(null);
	let savingQuickTagId = $state<string | null>(null);
	const QUICK_TAG_OPTIONS: ReadonlyArray<{ id: string; label: string }> = [
		{ id: 'short_film', label: 'Short Film' },
		{ id: 'episodic_short', label: 'Episodic Short' },
		{ id: 'bumper', label: 'Bumper' },
		{ id: 'drug_use', label: 'Drug Use' },
		{ id: 'explicit_language', label: 'Explicit Language' },
		{ id: 'suggestive_nudity', label: 'Partial Nudity' },
		{ id: 'sexually_explicit', label: 'Sexually Explicit' },
		{ id: 'violence', label: 'Violence' }
	];

	async function toggleQuickTag(itemId: string, tagId: string) {
		if (reviewOnly || savingQuickTagId) return;
		const existing = catalogItems.find((entry) => entry.id === itemId);
		const currentTags = Array.isArray(existing?.tags) ? existing.tags.map((t) => String(t)) : [];
		const hasTag = currentTags.some((t) => t.toLowerCase() === tagId);
		const nextTags = hasTag
			? currentTags.filter((t) => t.toLowerCase() !== tagId)
			: [...currentTags, tagId];
		savingQuickTagId = `${itemId}:${tagId}`;
		try {
			const res = await fetch('/api/local/show-compiler/quick-tag', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ itemId, tags: nextTags })
			});
			const data = (await res.json()) as { ok?: boolean; tags?: string[] };
			if (res.ok && data?.ok && Array.isArray(data.tags)) {
				catalogItems = catalogItems.map((entry) =>
					entry.id === itemId ? { ...entry, tags: data.tags } : entry
				);
			}
		} catch {
			// Best-effort quick tag
		} finally {
			savingQuickTagId = null;
		}
	}
	let revealedBoundaries = new SvelteSet<number>();
	let resizingCatalog = $state(false);
	let resizingMonitor = $state(false);

	const monitorMode = $derived(studioLayout.compiler.monitorMode);
	const previewCollapsed = $derived(monitorMode === 'mini');
	const previewExpanded = $derived(monitorMode === 'theater');
	const showTimelineScrubber = $derived(studioLayout.compiler.scrubberOpen);
	const nightStripOpen = $derived(studioLayout.compiler.nightOpen);
	const catalogOpen = $derived(studioLayout.compiler.catalogOpen);
	const orderView = $derived(studioLayout.compiler.orderView);
	const timelineZoom = $derived(studioLayout.compiler.timelineZoom);

	function ensureMonitorVisible(): void {
		if (studioLayout.compiler.monitorMode === 'mini') {
			studioLayout.patchCompiler({ monitorMode: 'standard' });
		}
	}

	function revealBoundaryEditor(index: number): void {
		revealedBoundaries.add(index);
	}

	function startCatalogResize(ev: PointerEvent): void {
		if (!studioLayout.compiler.catalogOpen) return;
		ev.preventDefault();
		const startX = ev.clientX;
		const startWidth = studioLayout.compiler.catalogWidth;
		resizingCatalog = true;
		const onMove = (moveEv: PointerEvent) => {
			const delta = startX - moveEv.clientX;
			studioLayout.patchCompiler({ catalogWidth: startWidth + delta });
		};
		const onUp = () => {
			resizingCatalog = false;
			window.removeEventListener('pointermove', onMove);
			window.removeEventListener('pointerup', onUp);
		};
		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
	}

	function startMonitorResize(ev: PointerEvent): void {
		if (studioLayout.compiler.monitorMode === 'mini') return;
		ev.preventDefault();
		const startY = ev.clientY;
		const startHeight = studioLayout.compiler.monitorHeight;
		resizingMonitor = true;
		const onMove = (moveEv: PointerEvent) => {
			const nextH = startHeight + (moveEv.clientY - startY);
			studioLayout.patchCompiler({
				monitorHeight: nextH,
				monitorMode: nextH >= 490 ? 'theater' : 'standard'
			});
		};
		const onUp = () => {
			resizingMonitor = false;
			window.removeEventListener('pointermove', onMove);
			window.removeEventListener('pointerup', onUp);
		};
		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
	}

	// Preview player state
	let playerSource = $state<PlayerSource>('playlist');
	let playerIndex = $state(0);
	let playerMuted = $state(true);
	let isPlaying = $state(false);
	let playerCurrentTime = $state(0);
	let playerDuration = $state(0);
	let videoStageHovered = $state(false);
	let lastTelemetryTimeBucket = -1;
	let videoEl = $state<HTMLVideoElement | null>(null);
	let auditionItem = $state<CatalogItem | null>(null);
	let savedBeforeAudition = $state<{ source: PlayerSource; index: number; time: number } | null>(
		null
	);
	let pendingSeekSeconds = $state<number | null>(null);
	let pendingSeekAction = $state<'intro' | 'outro' | null>(null);
	let pendingAutoplay = $state(false);
	let pendingSelectItemId = $state<string | null>(null);
	let videoError = $state('');
	let videoErrorReason = $state<'auth' | 'storage' | 'retry' | null>(null);
	let videoRepairing = $state(false);
	let playerRetryNonce = $state(0);
	const retriedMediaUrls = new SvelteSet<string>();

	// Catalog & Showrunner library state
	let librarySource = $state<LibrarySource>('local');
	let searchQuery = $state('');
	let kindFilter = $state<'' | 'clip' | 'bumper'>('');
	let genreFilter = $state('');
	let tagFilter = $state('');
	let durationFilter = $state<'' | 'short' | 'standard' | 'long'>('');
	let safetyFilter = $state<'' | 'clear' | 'attention'>('');
	let historyFilter = $state<
		'' | 'bumpers' | 'premieres' | 'unplayed' | 'greatest_hits' | 'favorites' | 'seasonal'
	>('');
	let sortBy = $state<
		| 'title'
		| 'creator'
		| 'newest'
		| 'shortest'
		| 'longest'
		| 'most_played'
		| 'least_played'
		| 'bpm'
		| 'energy'
	>('title');
	let reviewFilter = $state<'' | 'gaps' | 'sent_back' | 'resolved'>('');
	let syncingLocal = $state(false);
	let syncingHistory = $state(false);
	let analyzingPacing = $state(false);
	let historySummary = $state('');
	let transitionAdvice = $state<TransitionSuggestionsResponse | null>(null);
	let localPage = $state(0);
	const LOCAL_PAGE_SIZE = 100;

	let cloudItems = $state<ShowrunnerCloudEntry[]>([]);
	let cloudTotal = $state(0);
	let cloudNextOffset = $state<number | null>(null);
	let cloudNotice = $state('');
	let cloudLoading = $state(false);
	let driveConnected = $state(false);
	let driveVolume = $state<ExternalDriveVolumeInfo | null>(null);
	let driveVolumes = $state<
		Array<{ id: string; name: string; root: string; kind: 'local' | 'external' | 'nas' }>
	>([]);
	let selectedDriveVolume = $state('');
	let driveItems = $state<ExternalDriveEntry[]>([]);
	let driveTotal = $state(0);
	let driveNextOffset = $state<number | null>(null);
	let driveFolder = $state('');
	let driveLoading = $state(false);
	let driveNotice = $state('');
	let driveAdmittingPath = $state<string | null>(null);
	let downloadJobs = $state<Record<string, ShowrunnerDownloadJob>>({});
	let workingCrates = $state<Record<string, string[]>>({});
	let crateExpanded = $state(false);

	// Inline cue picker & inline track metadata accordion state
	let pickerTarget = $state<{
		compId: string;
		index: number | null;
		cueKind: 'clip' | 'bumper' | 'opening' | 'signoff' | 'premiere';
	} | null>(null);
	let pickerQuery = $state('');
	let expandedCueKey = $state<string | null>(null);
	let inlineMetaDraft = $state<{
		creatorName: string;
		creatorDid: string;
		contentDid: string;
		genre: string;
	}>({
		creatorName: '',
		creatorDid: '',
		contentDid: '',
		genre: ''
	});

	// Modals, Drawer & Drag state
	let modal = $state<ActiveCompilerModal>(null);
	let drawerItemId = $state<string | null>(null);
	let drawerSaving = $state(false);
	let drawerConflict = $state<CorrectionEntry | null>(null);
	let dragPayload = $state<DragPayload | null>(null);
	let dragOverIndex = $state<number | 'end' | null>(null);
	let pendingConflicts = $state<
		Array<{ id: string; local: CompilationRecord; latest: CompilationRecord }>
	>([]);

	let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
	let searchTimer: ReturnType<typeof setTimeout> | null = null;
	let previewPlanTimer: ReturnType<typeof setTimeout> | null = null;
	let previewPlanAbort: AbortController | null = null;
	let externalSyncInFlight = false;
	let hideOffline = $state(true);
	let pruningOffline = $state(false);
	let saveInFlightPromise: Promise<boolean> | null = null;
	const pollTimers = new SvelteMap<string, ReturnType<typeof setInterval>>();

	const reviewOnly = $derived(Boolean(planStatus?.reviewOnly));
	const catalogById = $derived(new Map(catalogItems.map((item) => [item.id, item])));
	const effectiveCatalogById = $derived(
		new Map(
			catalogItems.map((item) => [
				item.id,
				effectiveCatalogItem(item, corrections.entries[item.id])
			])
		)
	);
	const planByCompId = $derived(
		new Map((planStatus?.comps ?? []).map((entry) => [entry.compId, entry]))
	);
	const activeComp = $derived(comps.find((c) => c.id === activeCompId) ?? comps[0] ?? null);
	const activeSummary = $derived(activeComp ? (planByCompId.get(activeComp.id) ?? null) : null);
	const drawerItem = $derived(drawerItemId ? (catalogById.get(drawerItemId) ?? null) : null);
	const activeCrateIds = $derived(activeComp ? (workingCrates[activeComp.id] ?? []) : []);
	const activeMediaSegments = $derived(programmeMediaSegments(activeSummary?.plan));

	const activeItems = $derived.by<CompItemRef[]>(() => {
		if (!activeComp) return [];
		const hydrated = hydrateCompilationRecord(activeComp);
		if (Array.isArray(hydrated.items)) return hydrated.items;
		return hydrated.clipIds.map((id) => ({ id, kind: 'clip' as const }));
	});
	const activeItemIdSet = $derived(new SvelteSet<string>(activeItems.map((c) => c.id)));
	const offlineCatalogCount = $derived(
		catalogItems.filter((item) => item.playable === false).length
	);
	const catalogSearchIndex = $derived.by(() => {
		const map = new SvelteMap<string, string>();
		for (const item of catalogItems) {
			const eff = effectiveCatalogById.get(item.id) ?? item;
			const corr = corrections.entries[item.id];
			const parts = [
				item.id,
				eff.title,
				eff.name,
				eff.creatorName,
				eff.artist,
				eff.genre,
				eff.handle,
				eff.brandingLabel,
				corr?.note,
				...(eff.tags ?? []),
				...(eff.moods ?? []),
				...(eff.themes ?? []),
				...(eff.seasonalTags ?? [])
			];
			map.set(item.id, parts.filter(Boolean).join(' ').toLowerCase());
		}
		return map;
	});

	const otherCompUsageByItemId = $derived.by(() => {
		const map = new SvelteMap<string, string[]>();
		for (const comp of comps) {
			if (comp.id === activeComp?.id) continue;
			const hydrated = hydrateCompilationRecord(comp);
			const ids = new SvelteSet<string>([
				...(hydrated.items ?? []).map((i) => i.id),
				...(hydrated.clipIds ?? [])
			]);
			for (const id of ids) {
				const list = map.get(id) ?? [];
				list.push(comp.title || comp.name || comp.id);
				map.set(id, list);
			}
		}
		return map;
	});

	const availableGenres = $derived.by(() => {
		const genres = new SvelteSet<string>();
		for (const item of catalogItems) {
			const eff = effectiveCatalogById.get(item.id) ?? item;
			const g = (eff.genre ?? '').trim();
			if (g) genres.add(g);
		}
		return [...genres].sort((a, b) => a.localeCompare(b));
	});

	const availableTags = $derived.by(() => {
		const tags = new SvelteSet<string>();
		for (const item of catalogItems) {
			const eff = effectiveCatalogById.get(item.id) ?? item;
			for (const t of synthesizedTags(eff)) tags.add(t);
		}
		return [...tags].sort((a, b) => a.localeCompare(b));
	});

	let filtersOpen = $state(false);
	let autoBuilding = $state(false);

	const activeFilterCount = $derived(
		[
			kindFilter,
			genreFilter,
			tagFilter,
			durationFilter,
			safetyFilter,
			reviewFilter,
			historyFilter
		].filter(Boolean).length
	);

	const hasActiveLocalFilters = $derived(Boolean(searchQuery.trim() || activeFilterCount > 0));

	function cycleBumperRole(index: number) {
		if (reviewOnly) return;
		const cue = activeItems[index];
		if (!cue || cue.kind !== 'bumper') return;
		const order: Array<CueRole | undefined> = [undefined, 'intro', 'premiere', 'end'];
		const nextRole = order[(order.indexOf(cue.role) + 1) % order.length];
		mutateActiveComp((draft) => {
			const items = [...(draft.items ?? [])];
			items[index] = nextRole
				? { id: cue.id, kind: 'bumper', role: nextRole }
				: { id: cue.id, kind: 'bumper' };
			return {
				...draft,
				items,
				clipIds: items.filter((i) => i.kind === 'clip').map((i) => i.id),
				explicitStationCues: true
			};
		});
		setStatus(`Updated bumper role to ${humanCueRoleLabel(nextRole) || 'Interlude bumper'}.`, 'ok');
	}

	function isBackToBackCreator(index: number): boolean {
		if (index <= 0) return false;
		const cur = activeItems[index];
		if (!cur || cur.kind !== 'clip') return false;
		const curItem = effectiveCatalogById.get(cur.id);
		const curArtist = (curItem?.creatorName || curItem?.artist || '').trim().toLowerCase();
		if (!curArtist) return false;
		// Look back to the immediately preceding clip (even across an interlude bumper? Check immediate clip)
		for (let i = index - 1; i >= 0; i--) {
			if (activeItems[i].kind === 'clip') {
				const prevItem = effectiveCatalogById.get(activeItems[i].id);
				const prevArtist = (prevItem?.creatorName || prevItem?.artist || '').trim().toLowerCase();
				return Boolean(prevArtist && prevArtist === curArtist);
			}
		}
		return false;
	}

	function isPremiereClip(item: CatalogItem | undefined | null): boolean {
		if (!item) return false;
		return (
			Boolean(item.isPremiere) ||
			Boolean(item.tags?.some((t) => t.toLowerCase() === 'premiere')) ||
			(item.genre ?? '').toLowerCase() === 'premiere'
		);
	}

	function buildBalancedDraftItems(existing: CompItemRef[], targetSeconds = 3540): CompItemRef[] {
		const usedIds = new SvelteSet<string>(existing.map((c) => c.id));
		let totalSec = existing.reduce(
			(sum, c) => sum + (catalogById.get(c.id)?.durationSeconds ?? 0),
			0
		);
		const result: CompItemRef[] = [...existing];

		const eligibleClips = catalogItems
			.filter((raw) => {
				if (raw.kind !== 'clip') return false;
				if (usedIds.has(raw.id)) return false;
				const corr = corrections.entries[raw.id];
				if (corr?.review?.state === 'sent_back') return false;
				const safety = (raw.safetyStatus ?? raw.safety ?? 'unknown').toLowerCase();
				if (safety === 'blocked') return false;
				return (raw.durationSeconds ?? 0) >= 45 && (raw.durationSeconds ?? 0) <= 720;
			})
			.sort((a, b) => {
				const ca = corrections.entries[a.id];
				const cb = corrections.entries[b.id];
				const gapDiff = missingMetadataFields(a, ca).length - missingMetadataFields(b, cb).length;
				if (gapDiff !== 0) return gapDiff;
				const otherDiff =
					(otherCompUsageByItemId.get(a.id)?.length ?? 0) -
					(otherCompUsageByItemId.get(b.id)?.length ?? 0);
				if (otherDiff !== 0) return otherDiff;
				const premA = isPremiereClip(a) ? 0 : 1;
				const premB = isPremiereClip(b) ? 0 : 1;
				if (premA !== premB) return premA - premB;
				return (a.title || a.name).localeCompare(b.title || b.name);
			});

		const eligibleBumpers = catalogItems.filter((raw) => {
			if (raw.kind !== 'bumper') return false;
			const safety = (raw.safetyStatus ?? raw.safety ?? 'unknown').toLowerCase();
			return safety !== 'blocked' && (raw.durationSeconds ?? 0) > 0;
		});

		const premiereBumper = eligibleBumpers.find((b) =>
			/premiere|drop/iu.test(`${b.title || ''} ${b.name || ''}`)
		);

		// Group by creator and round-robin so consecutive clips never repeat the same artist
		const buckets = new SvelteMap<string, CatalogItem[]>();
		for (const clip of eligibleClips) {
			const eff = effectiveCatalogById.get(clip.id) ?? clip;
			const key = (eff.creatorName || eff.artist || clip.id).trim().toLowerCase();
			const list = buckets.get(key) ?? [];
			list.push(clip);
			buckets.set(key, list);
		}
		const bucketKeys = [...buckets.keys()];
		let lastArtist = '';
		for (let i = result.length - 1; i >= 0; i--) {
			if (result[i].kind === 'clip') {
				const prev = effectiveCatalogById.get(result[i].id);
				lastArtist = (prev?.creatorName || prev?.artist || '').trim().toLowerCase();
				break;
			}
		}

		let insertedPremiere = result.some((c) => c.role === 'premiere');
		let progress = true;
		while (progress && totalSec < targetSeconds) {
			progress = false;
			for (const key of bucketKeys) {
				if (totalSec >= targetSeconds) break;
				const queue = buckets.get(key);
				if (!queue?.length) continue;
				if (
					key === lastArtist &&
					bucketKeys.some((k) => k !== key && (buckets.get(k)?.length ?? 0) > 0)
				) {
					continue;
				}
				const candidate = queue.shift()!;
				const dur = candidate.durationSeconds ?? 0;
				if (totalSec + dur > targetSeconds + 180 && totalSec >= targetSeconds - 240) {
					continue;
				}
				if (
					!insertedPremiere &&
					premiereBumper &&
					!usedIds.has(premiereBumper.id) &&
					isPremiereClip(candidate)
				) {
					result.push({ id: premiereBumper.id, kind: 'bumper', role: 'premiere' });
					usedIds.add(premiereBumper.id);
					totalSec += premiereBumper.durationSeconds ?? 0;
					insertedPremiere = true;
				}
				result.push({ id: candidate.id, kind: 'clip' });
				usedIds.add(candidate.id);
				totalSec += dur;
				lastArtist = key;
				progress = true;
			}
		}

		if (
			!insertedPremiere &&
			premiereBumper &&
			!usedIds.has(premiereBumper.id) &&
			result.length > 0
		) {
			result.splice(0, 0, { id: premiereBumper.id, kind: 'bumper', role: 'premiere' });
		}
		return result;
	}

	async function handleAutoBuildWeeklyDraft() {
		if (reviewOnly || autoBuilding) return;
		autoBuilding = true;
		try {
			if (!activeComp) {
				const weekLabel = new Date().toLocaleDateString(undefined, {
					month: 'short',
					day: 'numeric',
					year: 'numeric'
				});
				await handleCreateCompilation(`Weekly Show · Week of ${weekLabel}`);
			}
			const targetComp = comps.find((c) => c.id === activeCompId) ?? comps[0] ?? null;
			if (!targetComp) return;
			const hydrated = hydrateCompilationRecord(targetComp);
			const existing = Array.isArray(hydrated.items) ? hydrated.items : [];
			const built = buildBalancedDraftItems(existing, (targetComp.targetMinutes ?? 30) * 60);
			if (built.length === existing.length) {
				setStatus(
					'Show is already at target runtime or no additional eligible videos available.',
					'info'
				);
				return;
			}
			mutateActiveComp((draft) => ({
				...draft,
				items: built,
				clipIds: built.filter((i) => i.kind === 'clip').map((i) => i.id),
				explicitStationCues: true
			}));
			const added = built.length - existing.length;
			setStatus(`Auto-built running order (+${added} cues, diverse creators, QC-clear).`, 'ok');
		} finally {
			autoBuilding = false;
		}
	}

	function clearLocalFilters(): void {
		searchQuery = '';
		kindFilter = '';
		genreFilter = '';
		tagFilter = '';
		durationFilter = '';
		safetyFilter = '';
		reviewFilter = '';
		historyFilter = '';
		localPage = 0;
	}

	async function handleSyncBroadcastHistory(): Promise<void> {
		if (syncingHistory) return;
		syncingHistory = true;
		setStatus('Syncing Showrunner playlists and channel lineups…', 'info');
		try {
			const report = await fetchBroadcastHistory({ refresh: true });
			catalogItems = catalogItems.map(clearPlaylistMetadata);
			const catalogRes = await showCompilerApi.fetchCatalog();
			if (catalogRes.ok) catalogItems = catalogRes.data.items ?? [];
			if (report.source === 'offline') {
				historySummary = 'Playlists unavailable';
				setStatus(report.warnings[0] ?? historySummary, 'warn');
				return;
			}
			const label = report.source === 'cache' ? 'Cached lineups' : 'Synced lineups';
			historySummary = `${label} · ${report.totals.episodes} shows`;
			setStatus(
				`${historySummary}. ${report.warnings[0] ?? 'Check individual airings in Showrunner.'}`,
				report.warnings.length || !catalogRes.ok ? 'warn' : 'ok'
			);
		} catch (error) {
			catalogItems = catalogItems.map(clearPlaylistMetadata);
			historySummary = 'Playlists unavailable';
			setStatus(
				error instanceof Error ? error.message : 'Unable to sync playlists.',
				'error'
			);
		} finally {
			syncingHistory = false;
		}
	}

	function setDefaultTransitionTemplate(templateId: BroadcastTransitionTemplateId): void {
		if (reviewOnly || !activeComp) return;
		mutateActiveComp((draft) => ({
			...draft,
			defaultTransitionTemplate: templateId
		}));
		setStatus(`Default show transition set to ${getTransitionTemplate(templateId).label}.`, 'ok');
	}

	let listTransitionPopover = $state<{ index: number; x: number; y: number } | null>(null);

	function openListTransitionPopover(index: number, event: MouseEvent): void {
		event.preventDefault();
		event.stopPropagation();
		if (listTransitionPopover?.index === index) {
			listTransitionPopover = null;
			return;
		}
		const target = event.currentTarget as HTMLElement | null;
		const rect = target?.getBoundingClientRect();
		const popW = 376;
		const popH = Math.min(560, window.innerHeight - 24);
		const rawX = rect ? rect.left : event.clientX;
		const x = Math.max(12, Math.min(window.innerWidth - popW - 12, rawX));
		const belowY = rect ? rect.bottom + 6 : event.clientY + 6;
		const y =
			belowY + popH <= window.innerHeight - 12
				? belowY
				: Math.max(12, (rect?.top ?? event.clientY) - popH - 6);
		listTransitionPopover = { index, x, y };
	}

	$effect(() => {
		if (!listTransitionPopover || typeof document === 'undefined') return;
		const onDocDown = (ev: MouseEvent) => {
			const el = ev.target instanceof Element ? ev.target : null;
			if (el?.closest('.transition-popover, .boundary-select')) return;
			listTransitionPopover = null;
		};
		const onKey = (ev: KeyboardEvent) => {
			if (ev.key === 'Escape') {
				ev.preventDefault();
				ev.stopPropagation();
				listTransitionPopover = null;
			}
		};
		document.addEventListener('mousedown', onDocDown);
		document.addEventListener('keydown', onKey, true);
		return () => {
			document.removeEventListener('mousedown', onDocDown);
			document.removeEventListener('keydown', onKey, true);
		};
	});

	function setBoundaryTransitionSpec(index: number, spec: CueTransitionSpec | null): void {
		if (reviewOnly || !activeComp) return;
		mutateActiveComp((draft) => {
			const items = [...(draft.items ?? activeItems)];
			const cue = items[index];
			if (!cue) return draft;
			if (!spec) {
				const nextCue: CompItemRef = {
					id: cue.id,
					kind: cue.kind,
					...(cue.role ? { role: cue.role } : {})
				};
				items[index] = nextCue;
			} else {
				items[index] = {
					...cue,
					transitionToNext: { ...spec, source: spec.source ?? 'operator' }
				};
			}
			return { ...draft, items };
		});
	}

	function applyBoundaryTransitionToAll(spec: CueTransitionSpec | null): void {
		if (reviewOnly || !activeComp) return;
		const count = Math.max(0, activeItems.length - 1);
		if (count === 0) return;
		mutateActiveComp((draft) => {
			const items = [...(draft.items ?? activeItems)];
			for (let i = 0; i < items.length - 1; i += 1) {
				const cue = items[i];
				if (!spec) {
					items[i] = { id: cue.id, kind: cue.kind, ...(cue.role ? { role: cue.role } : {}) };
				} else {
					items[i] = {
						...cue,
						transitionToNext: { ...spec, source: 'operator' }
					};
				}
			}
			return { ...draft, items };
		});
		if (!spec) {
			setStatus(`Reset all ${count} transitions to Show Default.`, 'ok');
		} else {
			const resolved = resolveBoundaryTransition(
				spec,
				activeSummary?.plan?.fps ?? 30,
				activeComp.defaultTransitionTemplate ?? 'standard_broadcast'
			);
			setStatus(
				`Applied ${resolved.label} (${formatTransitionSummaryBadge(resolved)}) to all ${count} boundaries.`,
				'ok'
			);
		}
	}

	async function handleSuggestPacing(): Promise<void> {
		if (!activeComp || analyzingPacing) return;
		analyzingPacing = true;
		setStatus(
			'Analyzing clip endings, silence tails, energy & pacing for transition suggestions…',
			'info'
		);
		try {
			const unanalyzedIds = activeItems
				.map((cue) => cue.id)
				.filter((id) => !effectiveCatalogById.get(id)?.intelligenceAnalyzedAt);
			if (unanalyzedIds.length > 0) {
				await analyzeCatalogIntelligence({ ids: unanalyzedIds.slice(0, 24), limit: 24 });
				const catalogRes = await showCompilerApi.fetchCatalog();
				if (catalogRes.ok) catalogItems = catalogRes.data.items ?? [];
			}
			const advice = await fetchTransitionSuggestions(activeComp.id);
			transitionAdvice = advice;
			setStatus(advice.summary, advice.recommendedChanges.length > 0 ? 'info' : 'ok');
		} catch (error) {
			setStatus(
				error instanceof Error ? error.message : 'Unable to compute transition suggestions.',
				'error'
			);
		} finally {
			analyzingPacing = false;
		}
	}

	function applyAllTransitionSuggestions(): void {
		if (reviewOnly || !activeComp || !transitionAdvice) return;
		const suggestions = transitionAdvice.suggestions;
		mutateActiveComp((draft) => {
			const items = [...(draft.items ?? activeItems)];
			for (const s of suggestions) {
				if (items[s.index]) {
					items[s.index] = {
						...items[s.index],
						transitionToNext: { ...s.suggested, source: 'auto' }
					};
				}
			}
			return { ...draft, items };
		});
		setStatus(
			`Applied ${transitionAdvice.recommendedChanges.length} pacing transition suggestion(s) (${transitionAdvice.totalRuntimeDeltaSeconds >= 0 ? '+' : ''}${transitionAdvice.totalRuntimeDeltaSeconds.toFixed(1)}s). Save order to lock.`,
			'ok'
		);
		transitionAdvice = null;
	}

	const RECENT_30D_MS = 30 * 24 * 60 * 60 * 1000;
	const isLocalLibraryView = $derived(
		librarySource === 'local' || librarySource === 'recent_30d' || librarySource === 'bumpers'
	);

	function itemUploadTimestampMs(item: CatalogItem | undefined | null): number {
		if (!item) return 0;
		const raw =
			item.uploadedAt ??
			item.publishedAt ??
			item.approvalUpdatedAt ??
			item.browserPreview?.mtimeMs ??
			null;
		if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
		if (typeof raw === 'string') {
			const parsed = Date.parse(raw);
			if (Number.isFinite(parsed)) return parsed;
		}
		return 0;
	}

	function isUploadedLast30Days(item: CatalogItem | undefined | null): boolean {
		const ts = itemUploadTimestampMs(item);
		if (ts <= 0) return false;
		return Date.now() - ts <= RECENT_30D_MS;
	}

	function formatShortUploadDate(item: CatalogItem | undefined | null): string | null {
		const ts = itemUploadTimestampMs(item);
		if (ts <= 0) return null;
		return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	}

	const recent30dCount = $derived(
		catalogItems.filter(
			(item) =>
				item.kind !== 'bumper' && isUploadedLast30Days(effectiveCatalogById.get(item.id) ?? item)
		).length
	);
	const bumperCatalogCount = $derived(catalogItems.filter((item) => item.kind === 'bumper').length);

	const filteredLocalCatalog = $derived.by(() => {
		const qLower = searchQuery.trim().toLowerCase();
		const qTokens = qLower ? qLower.split(/\s+/u).filter(Boolean) : [];
		const filtered = catalogItems.filter((item) => {
			if (hideOffline && item.playable === false) return false;
			if (kindFilter && item.kind !== kindFilter) return false;
			const corr = corrections.entries[item.id];
			const eff = effectiveCatalogById.get(item.id) ?? item;
			if (librarySource === 'bumpers' && eff.kind !== 'bumper') return false;
			if (librarySource === 'recent_30d') {
				if (eff.kind === 'bumper' && kindFilter !== 'bumper') return false;
				if (!isUploadedLast30Days(eff)) return false;
			}
			if (qTokens.length > 0) {
				const hay = catalogSearchIndex.get(item.id) ?? '';
				const fastMatch = qTokens.every((t) => hay.includes(t));
				if (!fastMatch && !matchesCatalogSearch(item, searchQuery, corr)) return false;
			}
			if (genreFilter && (eff.genre ?? '').trim() !== genreFilter) return false;
			if (tagFilter && !synthesizedTags(eff).includes(tagFilter)) return false;
			if (durationFilter) {
				const d = eff.durationSeconds ?? 0;
				if (durationFilter === 'short' && !(d > 0 && d < 180)) return false;
				if (durationFilter === 'standard' && !(d >= 180 && d <= 360)) return false;
				if (durationFilter === 'long' && !(d > 360)) return false;
			}
			if (safetyFilter) {
				const safety = (eff.safetyStatus ?? eff.safety ?? 'unknown').toLowerCase();
				if (safetyFilter === 'clear' && safety !== 'clear') return false;
				if (safetyFilter === 'attention' && safety !== 'needs_review' && safety !== 'blocked') {
					return false;
				}
			}
			if (historyFilter === 'bumpers' && eff.kind !== 'bumper') return false;
			if (historyFilter === 'premieres' && !isPremiereClip(eff)) return false;
			if (historyFilter === 'unplayed') {
				if (eff.kind === 'bumper') return false;
				if (
					eff.neverAired !== true || (eff.airingCount ?? 0) > 0
				) {
					return false;
				}
			}
			if (historyFilter === 'greatest_hits') {
				if ((eff.airingCount ?? 0) <= 0) {
					return false;
				}
			}
			if (historyFilter === 'favorites' && !eff.isFavorite) return false;
			if (historyFilter === 'seasonal' && !(eff.seasonalTags && eff.seasonalTags.length > 0))
				return false;
			if (reviewFilter === 'sent_back') return corr?.review?.state === 'sent_back';
			if (reviewFilter === 'resolved') return corr?.review?.state === 'resolved';
			if (reviewFilter === 'gaps') {
				return missingMetadataFields(item, corr).length > 0;
			}
			return true;
		});
		return filtered.sort((a, b) => {
			const ea = effectiveCatalogById.get(a.id) ?? a;
			const eb = effectiveCatalogById.get(b.id) ?? b;
			if (sortBy === 'newest') {
				return (
					itemUploadTimestampMs(eb) - itemUploadTimestampMs(ea) ||
					(ea.title || ea.name).localeCompare(eb.title || eb.name)
				);
			}
			if (sortBy === 'most_played' || sortBy === 'least_played') {
				const aCount = ea.neverAired === true ? 0 : ea.airingCount;
				const bCount = eb.neverAired === true ? 0 : eb.airingCount;
				const direction = sortBy === 'most_played' ? -1 : 1;
				return (
					Number(aCount == null) - Number(bCount == null) ||
					(aCount != null && bCount != null ? direction * (aCount - bCount) : 0) ||
					(ea.title || ea.name).localeCompare(eb.title || eb.name)
				);
			}
			if (sortBy === 'bpm') return (eb.bpm ?? 0) - (ea.bpm ?? 0);
			if (sortBy === 'energy') return (eb.energy ?? 0) - (ea.energy ?? 0);
			if (sortBy === 'shortest') return (ea.durationSeconds ?? 0) - (eb.durationSeconds ?? 0);
			if (sortBy === 'longest') return (eb.durationSeconds ?? 0) - (ea.durationSeconds ?? 0);
			if (sortBy === 'creator') {
				const ca = ea.creatorName || ea.artist || '';
				const cb = eb.creatorName || eb.artist || '';
				return ca.localeCompare(cb) || (ea.title || ea.name).localeCompare(eb.title || eb.name);
			}
			return (ea.title || ea.name).localeCompare(eb.title || eb.name);
		});
	});

	const pagedLocalCatalog = $derived(
		filteredLocalCatalog.slice(localPage * LOCAL_PAGE_SIZE, (localPage + 1) * LOCAL_PAGE_SIZE)
	);

	const activePlayerItem = $derived.by(() => {
		if (auditionItem) return auditionItem;
		if (!activeComp || playerSource !== 'playlist') return null;
		const cue = activeItems[playerIndex];
		return cue ? (catalogById.get(cue.id) ?? null) : null;
	});

	const activePlayerUrl = $derived.by(() => {
		if (auditionItem) {
			const file = auditionItem.browserPreview?.path || auditionItem.path;
			return showCompilerApi.mediaUrlForPath(file);
		}
		if (!activeComp) return '';
		if (playerSource === 'review') return showCompilerApi.mediaUrlForComp(activeComp.id, 'review');
		if (playerSource === 'rendered') {
			return showCompilerApi.mediaUrlForComp(
				activeComp.id,
				activeSummary?.broadcastMaster ? 'broadcast' : 'draft'
			);
		}
		if (!activePlayerItem) return '';
		return showCompilerApi.mediaUrlForPath(
			activePlayerItem.browserPreview?.path || activePlayerItem.path
		);
	});

	const activePlayerSrc = $derived.by(() => {
		if (!activePlayerUrl) return '';
		if (playerRetryNonce <= 0) return activePlayerUrl;
		const sep = activePlayerUrl.includes('?') ? '&' : '?';
		return `${activePlayerUrl}${sep}r=${playerRetryNonce}`;
	});

	const activeChapterIndex = $derived.by(() => {
		if (auditionItem) return -1;
		if (playerSource === 'playlist') return playerIndex;
		const fps = activeSummary?.plan?.fps || 30;
		const segs = activeMediaSegments;
		if (!segs.length) return -1;
		for (let i = segs.length - 1; i >= 0; i--) {
			if (playerCurrentTime + 0.15 >= segs[i].startFrame / fps) return i;
		}
		return 0;
	});

	const programmeTotalSeconds = $derived.by(() => {
		if (activeSummary?.runtimeSeconds) return activeSummary.runtimeSeconds;
		return activeItems.reduce(
			(sum, cue) => sum + (catalogById.get(cue.id)?.durationSeconds ?? 0),
			0
		);
	});

	const programmeElapsedSeconds = $derived.by(() => {
		if (auditionItem) return playerCurrentTime;
		if (playerSource === 'review' || playerSource === 'rendered') return playerCurrentTime;
		const fps = activeSummary?.plan?.fps || 30;
		const seg = activeMediaSegments[playerIndex];
		const base = seg
			? seg.startFrame / fps
			: activeItems
					.slice(0, playerIndex)
					.reduce((sum, cue) => sum + (catalogById.get(cue.id)?.durationSeconds ?? 0), 0);
		return base + playerCurrentTime;
	});

	$effect(() => {
		onActiveCompChange?.(activeCompId || null);
	});

	const activePub = $derived(activeComp ? (broadcastRecords[activeComp.id] ?? null) : null);
	const activePubCurrent = $derived(
		Boolean(
			activeComp &&
			!dirtyIds.has(activeComp.id) &&
			isBroadcastRecordCurrent(activePub, activeSummary?.plan?.digest, {
				matchesRender: activeSummary?.matchesRender
			})
		)
	);

	const activeTargetMinutes = $derived(activeComp?.targetMinutes ?? 30);
	const activeTargetSeconds = $derived(activeTargetMinutes * 60);
	const durationMeterPct = $derived(
		Math.min(100, Math.round((programmeTotalSeconds / Math.max(60, activeTargetSeconds)) * 100))
	);
	const durationMeterState = $derived<'short' | 'target' | 'over'>(
		programmeTotalSeconds >= activeTargetSeconds * 0.85 &&
			programmeTotalSeconds <= activeTargetSeconds * 1.15
			? 'target'
			: programmeTotalSeconds > activeTargetSeconds * 1.15
				? 'over'
				: 'short'
	);

	// Live isomorphic Programming Intelligence & Analytics (updates instantaneously on every edit, never blocks)
	const nightAnalytics = $derived.by(() =>
		analyzeNightLineup({
			comps: comps.map((c) => {
				const hydrated = hydrateCompilationRecord(c);
				return {
					id: hydrated.id,
					title: hydrated.title || hydrated.name || hydrated.id,
					name: hydrated.name,
					targetMinutes: hydrated.targetMinutes,
					defaultTransitionTemplate: hydrated.defaultTransitionTemplate,
					advisoryDispositions: hydrated.advisoryDispositions,
					items: Array.isArray(hydrated.items)
						? hydrated.items
						: hydrated.clipIds.map((id) => ({ id, kind: 'clip' as const }))
				};
			}),
			catalog: catalogItems.map((item) => {
				const eff = effectiveCatalogById.get(item.id) ?? item;
				return {
					...eff,
					sentBack: corrections.entries[item.id]?.review?.state === 'sent_back'
				};
			}),
			externalAuditFindings: (planStatus?.programming?.issues ?? []).map((iss) => ({
				code: iss.code,
				message: iss.message,
				compIds: iss.compIds,
				itemId: iss.id,
				severity: iss.severity
			}))
		})
	);

	const activeShowAnalytics = $derived(
		activeComp ? (nightAnalytics.shows.find((s) => s.compId === activeComp.id) ?? null) : null
	);

	async function handleKeepAdvisory(insightId: string, keep: boolean) {
		if (!activeComp) return;
		const compId = activeComp.id;
		try {
			const res = await keepAdvisoryChoice({ compId, insightId, keep });
			if (res.ok) {
				comps = comps.map((c) =>
					c.id === compId ? { ...c, advisoryDispositions: res.advisoryDispositions } : c
				);
				revision = res.revision;
				setStatus(
					keep
						? 'Curator choice kept — advisory acknowledged and remembered.'
						: 'Advisory reopened for review.',
					'ok'
				);
			}
		} catch (err) {
			setStatus(err instanceof Error ? err.message : 'Could not save curator choice.', 'error');
		}
	}

	function handleAutoSeparateCue(cueIndex: number) {
		if (reviewOnly || !activeComp) return;
		const dest = computeAutoSeparatedCueIndex(activeItems, effectiveCatalogById, cueIndex);
		if (dest === null) {
			setStatus(
				'No non-adjacent slot found in this show — you can keep this double-feature as intended.',
				'info'
			);
			return;
		}
		reorderCue(cueIndex, dest > cueIndex ? dest + 1 : dest);
		setStatus(`Moved cue #${cueIndex + 1} to #${dest + 1} to space out the creator.`, 'ok');
	}

	function handleApplySingleTransition(
		suggestion: import('$lib/show-compiler/client').TransitionSuggestion
	) {
		if (reviewOnly || !activeComp) return;
		mutateActiveComp((draft) => {
			const items = [...(draft.items ?? activeItems)];
			if (items[suggestion.index]) {
				items[suggestion.index] = {
					...items[suggestion.index],
					transitionToNext: { ...suggestion.suggested, source: 'auto' }
				};
			}
			return { ...draft, items };
		});
		setStatus(
			`Applied ${suggestion.suggested.templateId.replaceAll('_', ' ')} after cue #${suggestion.index + 1}.`,
			'ok'
		);
	}

	function handleApplyAnalyticsTransitions() {
		if (reviewOnly || !activeComp || !activeShowAnalytics) return;
		const changes = activeShowAnalytics.pacing.transitionSuggestions.filter(
			(s) => s.suggested.templateId !== s.currentTemplateId
		);
		if (!changes.length) return;
		mutateActiveComp((draft) => {
			const items = [...(draft.items ?? activeItems)];
			for (const s of changes) {
				if (items[s.index]) {
					items[s.index] = {
						...items[s.index],
						transitionToNext: { ...s.suggested, source: 'auto' }
					};
				}
			}
			return { ...draft, items };
		});
		setStatus(`Applied ${changes.length} transition pacing suggestion(s).`, 'ok');
	}

	const nightOverview = $derived.by(() => {
		const seenClips = new SvelteMap<string, string[]>();
		let totalRuntimeSec = 0;
		const cards = comps.map((comp, idx) => {
			const hydrated = hydrateCompilationRecord(comp);
			const items = Array.isArray(hydrated.items)
				? hydrated.items
				: hydrated.clipIds.map((id) => ({ id, kind: 'clip' as const }));
			const clips = items.filter((i) => i.kind === 'clip');
			const bumpers = items.filter((i) => i.kind === 'bumper');
			const summary = planByCompId.get(comp.id);
			const runtimeSec =
				summary?.runtimeSeconds ??
				items.reduce((sum, cue) => sum + (catalogById.get(cue.id)?.durationSeconds ?? 0), 0);
			totalRuntimeSec += runtimeSec;
			let energySum = 0;
			let energyCount = 0;
			let bpmSum = 0;
			let bpmCount = 0;
			let premiereCount = 0;
			for (const c of clips) {
				const list = seenClips.get(c.id) ?? [];
				list.push(comp.id);
				seenClips.set(c.id, list);
				const meta = effectiveCatalogById.get(c.id) ?? catalogById.get(c.id);
				if (typeof meta?.energy === 'number') {
					energySum += meta.energy;
					energyCount += 1;
				}
				if (typeof meta?.bpm === 'number') {
					bpmSum += meta.bpm;
					bpmCount += 1;
				}
				if (isPremiereClip(meta)) premiereCount += 1;
			}
			const avgEnergy = energyCount ? energySum / energyCount : null;
			const avgBpm = bpmCount ? Math.round(bpmSum / bpmCount) : null;
			const energyLabel =
				premiereCount > 0 && premiereCount >= clips.length * 0.5
					? 'Premieres'
					: avgEnergy === null
						? 'Draft'
						: avgEnergy >= 0.72
							? 'Peak'
							: avgEnergy >= 0.58
								? 'Upbeat'
								: avgEnergy >= 0.45
									? 'Mid'
									: 'Chill';
			const pub = broadcastRecords[comp.id] ?? null;
			const isRendering = summary?.renderJob?.status === 'running';
			const isDirty = dirtyIds.has(comp.id);
			const pubCurrent =
				!isDirty &&
				isBroadcastRecordCurrent(pub, summary?.plan?.digest, {
					matchesRender: summary?.matchesRender
				});
			const stageTone: 'signal' | 'ok' | 'info' | 'warn' | 'danger' | 'muted' = isRendering
				? 'info'
				: isDirty
					? 'warn'
					: pubCurrent && pub?.phase === 'failed'
						? 'danger'
						: pubCurrent && pub?.channelAttachStatus === 'failed'
							? pub?.channelAttachRetryable
								? 'warn'
								: 'danger'
							: pubCurrent && pub?.phase === 'published_to_broadcaster'
								? 'signal'
								: pubCurrent && (pub?.phase === 'encoding_hls' || pub?.phase === 'uploading_wheel')
									? 'info'
									: pubCurrent && pub?.phase === 'ready_for_broadcast'
										? 'ok'
										: summary?.broadcastMaster?.profileCurrent && summary?.matchesRender
											? 'ok'
											: summary?.matchesRender
												? 'muted'
												: 'muted';
			const stageLabel = isRendering
				? 'Rendering…'
				: isDirty
					? 'Unsaved'
					: pubCurrent && pub?.phase === 'failed'
						? 'Publish failed'
						: pubCurrent && pub?.channelAttachStatus === 'failed'
							? pub?.channelAttachRetryable
								? 'Reconciling attach…'
								: 'Attach failed'
							: pubCurrent && pub?.phase === 'published_to_broadcaster'
								? 'On Broadcaster'
								: pubCurrent && pub?.phase === 'encoding_hls'
									? `HLS ${pub.hlsPercent ?? 0}%`
									: pubCurrent && pub?.phase === 'uploading_wheel'
										? `Upload ${pub.percent}%`
										: pubCurrent && pub?.phase === 'ready_for_broadcast'
											? 'HLS Ready'
											: summary?.broadcastMaster?.profileCurrent && summary?.matchesRender
												? 'Mastered'
												: summary?.matchesRender
													? 'Rendered'
													: 'Draft';
			return {
				order: idx + 1,
				comp,
				targetMinutes: comp.targetMinutes ?? 30,
				runtimeSec,
				clipCount: clips.length,
				bumperCount: bumpers.length,
				premiereCount,
				avgBpm,
				energyLabel,
				stageLabel,
				stageTone,
				isMastered: Boolean(summary?.broadcastMaster?.profileCurrent && summary?.matchesRender),
				isPublished: Boolean(pubCurrent && pub?.phase === 'published_to_broadcaster'),
				deliveryOk: Boolean(summary?.deliveryReadiness?.ok)
			};
		});
		const duplicateCount = [...seenClips.values()].filter((list) => list.length > 1).length;
		const totalCatalogClips = catalogItems.filter((i) => i.kind === 'clip').length;
		return {
			cards,
			totalRuntimeSec,
			uniqueScheduledClips: seenClips.size,
			totalCatalogClips,
			duplicateCount
		};
	});

	const activeCueLabel = $derived.by(() => {
		if (auditionItem) {
			const eff = effectiveCatalogById.get(auditionItem.id) ?? auditionItem;
			return `Auditioning: ${eff.title || eff.name}`;
		}
		if (playerSource === 'review' || playerSource === 'rendered') {
			const mode = playerSource === 'review' ? 'Review render' : 'Broadcast / draft render';
			const chIdx = activeChapterIndex;
			const chCue = chIdx >= 0 ? activeItems[chIdx] : null;
			const chItem = chCue ? effectiveCatalogById.get(chCue.id) : null;
			return chItem
				? `${mode} · Ch ${chIdx + 1}/${activeItems.length} ${chItem.title || chItem.name}`
				: mode;
		}
		const cue = activeItems[playerIndex];
		if (!cue) return 'No cues in order';
		const item = effectiveCatalogById.get(cue.id) ?? catalogById.get(cue.id);
		return `${playerIndex + 1}/${activeItems.length} · ${item?.title || item?.name || cue.id}`;
	});

	const activeDeliveryPackage = $derived.by(() => {
		if (!activeComp) return null;
		const pkg = deliveryByComp[activeComp.id];
		if (!pkg) return null;
		if (dirtyIds.has(activeComp.id)) return null;
		if (
			activeSummary?.plan?.digest &&
			pkg.planDigest &&
			pkg.planDigest !== activeSummary.plan.digest
		) {
			return null;
		}
		return pkg;
	});

	const eligiblePickerChoices = $derived.by(() => {
		if (!pickerTarget) return [];
		const wantKind = pickerTarget.cueKind === 'clip' ? 'clip' : 'bumper';
		const replacingId =
			pickerTarget.index !== null ? (activeItems[pickerTarget.index]?.id ?? null) : null;
		return catalogItems
			.filter((item) => {
				if (item.kind !== wantKind) return false;
				if (replacingId && item.id === replacingId) return false;
				const safety = (item.safetyStatus ?? item.safety ?? '').toLowerCase();
				if (safety === 'blocked') return false;
				return matchesCatalogSearch(item, pickerQuery, corrections.entries[item.id]);
			})
			.slice(0, 200);
	});

	$effect(() => {
		void activePlayerUrl;
		videoError = '';
		videoErrorReason = null;
		videoRepairing = false;
		playerRetryNonce = 0;
		isPlaying = false;
		if (playerSource === 'playlist') playerCurrentTime = 0;
	});

	$effect(() => {
		if (subView === 'order') {
			onDraftStateChange?.({
				dirty: dirtyIds.size > 0,
				summary: dirtyIds.size > 0 ? `${dirtyIds.size} unsaved compilation edit(s)` : undefined
			});
		}
	});

	function cloneComp(comp: CompilationRecord): CompilationRecord {
		return JSON.parse(JSON.stringify(comp));
	}

	function triggerVideoPlay() {
		if (!videoEl) return;
		const promise = videoEl.play();
		if (promise && typeof promise.catch === 'function') {
			promise.catch(() => {
				// Autoplay may be blocked before user gesture; ignore gracefully.
			});
		}
	}

	async function repairAndRetryCurrentVideo(force = false) {
		if (videoRepairing || !activePlayerUrl) return;
		const targetItem = activePlayerItem;
		const targetUrl = activePlayerUrl;
		videoRepairing = true;
		videoErrorReason = null;
		videoError = 'Cloud link looks outdated — resolving and retrying automatically…';
		try {
			const res = await fetch('/api/local/show-compiler/repair-media', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				cache: 'no-store',
				body: JSON.stringify({
					...(targetItem?.path ? { path: targetItem.path } : {}),
					...(targetItem?.contentDid ? { contentDid: targetItem.contentDid } : {}),
					force
				})
			});
			const data = (await res.json().catch(() => null)) as {
				ok?: boolean;
				needsReconnect?: boolean;
				catalogUpgraded?: number;
				error?: string;
			} | null;
			if (activePlayerUrl !== targetUrl) return;
			if (res.status === 503 || data?.error === 'working_storage_offline') {
				videoError = 'Working storage is offline. Reconnect your drive in Settings to continue.';
				videoErrorReason = 'storage';
				return;
			}
			if (res.status === 401 || data?.needsReconnect) {
				videoError = 'Showrunner session needs reconnecting to stream this cloud clip.';
				videoErrorReason = 'auth';
				return;
			}
			if (res.ok) {
				if ((data?.catalogUpgraded ?? 0) > 0) {
					void fetch('/api/local/show-compiler/catalog', { cache: 'no-store' })
						.then((r) => (r.ok ? r.json() : null))
						.then((cat: { items?: CatalogItem[] } | null) => {
							if (cat && Array.isArray(cat.items)) catalogItems = cat.items;
						})
						.catch(() => undefined);
				}
				videoError = '';
				videoErrorReason = null;
				playerRetryNonce += 1;
				return;
			}
			videoError = 'This clip could not be streamed from disk or Showrunner.';
			videoErrorReason = 'retry';
		} catch {
			if (activePlayerUrl === targetUrl) {
				videoError = 'This clip could not be streamed from disk or Showrunner.';
				videoErrorReason = 'retry';
			}
		} finally {
			videoRepairing = false;
		}
	}

	async function handleVideoError(failedUrl: string) {
		if (!failedUrl || videoRepairing) return;
		if (
			playerSource === 'rendered' &&
			activeComp &&
			activePubCurrent &&
			activePub?.phase === 'published_to_broadcaster'
		) {
			videoErrorReason = null;
			videoError =
				'Published broadcast wheel was pruned locally after publishing to the channel. Switch to Order to preview tracks via Showrunner cloud.';
			return;
		}
		let status = 0;
		let reason = '';
		try {
			const probe = await fetch(failedUrl, { method: 'HEAD', cache: 'no-store' });
			status = probe.status;
			reason = (probe.headers.get('x-show-compiler-media-reason') || '').trim();
			if (probe.ok && activePlayerUrl === failedUrl && !retriedMediaUrls.has(failedUrl)) {
				retriedMediaUrls.add(failedUrl);
				playerRetryNonce += 1;
				return;
			}
		} catch {
			// Fall through to repair or generic retry message.
		}
		if (activePlayerUrl !== failedUrl) return;
		if (
			status === 401 ||
			reason === 'cloud_session_expired' ||
			reason === 'cloud_session_disconnected'
		) {
			videoError = 'Showrunner session needs reconnecting to stream this cloud clip.';
			videoErrorReason = 'auth';
			return;
		}
		if (status === 503 || reason === 'working_storage_offline' || status === 0) {
			videoError =
				status === 503 || reason === 'working_storage_offline'
					? 'Reconnecting to working storage — preview will resume automatically…'
					: 'Preview stream interrupted — retrying automatically…';
			videoErrorReason = 'storage';
			notifyStorageUnavailable({ state: 'reconnecting', recoverable: true });
			if (videoRetryTimer) clearTimeout(videoRetryTimer);
			videoRetryTimer = setTimeout(() => {
				videoRetryTimer = null;
				if (activePlayerUrl === failedUrl && videoErrorReason === 'storage') {
					retriedMediaUrls.delete(failedUrl);
					playerRetryNonce += 1;
				}
			}, 3_000);
			return;
		}
		if (playerSource !== 'rendered' && activePlayerItem?.cloudBacked && !retriedMediaUrls.has(failedUrl)) {
			retriedMediaUrls.add(failedUrl);
			await repairAndRetryCurrentVideo(false);
			return;
		}
		videoError =
			'This clip could not be streamed from disk or Showrunner. Retry repair or check your source archive drive.';
		videoErrorReason = 'retry';
	}

	function handleVideoLoadedMetadata() {
		videoError = '';
		videoErrorReason = null;
		videoRepairing = false;
		if (videoEl && Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
			playerDuration = videoEl.duration;
		}
		if (videoEl && pendingSeekAction !== null) {
			const action = pendingSeekAction;
			pendingSeekAction = null;
			pendingSeekSeconds = null;
			try {
				if (action === 'intro') {
					videoEl.currentTime = 0;
					playerCurrentTime = 0;
				} else if (action === 'outro') {
					const currentCue = activeItems[playerIndex];
					const dur =
						Number.isFinite(videoEl.duration) && videoEl.duration > 0
							? videoEl.duration
							: (auditionItem?.durationSeconds ??
								(currentCue ? catalogById.get(currentCue.id)?.durationSeconds : undefined) ??
								programmeTotalSeconds);
					const targetSec = Math.max(0, dur - 5.5);
					videoEl.currentTime = targetSec;
					playerCurrentTime = targetSec;
				}
			} catch {
				// ignore seek errors before duration ready
			}
		} else if (videoEl && pendingSeekSeconds !== null) {
			try {
				const maxDur =
					Number.isFinite(videoEl.duration) && videoEl.duration > 0 ? videoEl.duration : Infinity;
				const clamped = Math.min(Math.max(0, pendingSeekSeconds), maxDur);
				videoEl.currentTime = clamped;
				playerCurrentTime = clamped;
			} catch {
				// ignore seek errors before duration ready
			}
			pendingSeekSeconds = null;
		}
		if (pendingAutoplay) {
			pendingAutoplay = false;
			triggerVideoPlay();
		}
	}

	function scrollActiveRowIntoView(selector: string) {
		if (typeof document === 'undefined') return;
		requestAnimationFrame(() => {
			document
				.querySelector<HTMLElement>(selector)
				?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
		});
	}

	function startAudition(item: CatalogItem) {
		ensureMonitorVisible();
		if (auditionItem?.id === item.id && videoEl) {
			if (videoEl.paused) triggerVideoPlay();
			else videoEl.pause();
			return;
		}
		if (!auditionItem) {
			savedBeforeAudition = {
				source: playerSource,
				index: playerIndex,
				time: videoEl?.currentTime ?? 0
			};
		}
		videoError = '';
		playerCurrentTime = 0;
		playerDuration = item.durationSeconds ?? 0;
		pendingAutoplay = true;
		auditionItem = item;
		void tick().then(() => {
			if (videoEl && videoEl.paused) triggerVideoPlay();
		});
		scrollActiveRowIntoView(
			`[data-oaei-target="compiler-catalog-item"][data-oaei-item-id="${CSS.escape(item.id)}"]`
		);
	}

	function returnFromAudition() {
		auditionItem = null;
		if (savedBeforeAudition) {
			playerSource = savedBeforeAudition.source;
			playerIndex = Math.min(
				Math.max(0, savedBeforeAudition.index),
				Math.max(0, activeItems.length - 1)
			);
			pendingSeekSeconds = savedBeforeAudition.time;
			savedBeforeAudition = null;
		}
	}

	function selectCueForPlayback(index: number, autoplay = true) {
		if (index < 0 || index >= activeItems.length) return;
		const wasAuditioning = auditionItem !== null;
		auditionItem = null;
		ensureMonitorVisible();
		if (playerSource === 'review' || playerSource === 'rendered') {
			const fps = activeSummary?.plan?.fps || 30;
			const seg = activeMediaSegments[index];
			if (seg && videoEl) {
				videoEl.currentTime = seg.startFrame / fps;
				playerCurrentTime = seg.startFrame / fps;
				if (autoplay) triggerVideoPlay();
			}
			scrollActiveRowIntoView('[data-oaei-target="compiler-cue-row"].active');
			return;
		}
		const sameIndex = playerIndex === index;
		const cueId = activeItems[index]?.id ?? '';
		const nextItem = catalogById.get(cueId);
		playerIndex = index;
		if (!nextItem) {
			playerCurrentTime = 0;
			playerDuration = 0;
			pendingAutoplay = false;
			videoError =
				'This clip is missing from the synced local library — approve & sync it in Brand & Label, or remove it from the running order.';
			scrollActiveRowIntoView('[data-oaei-target="compiler-cue-row"].active');
			return;
		}
		videoError = '';
		if (sameIndex && !wasAuditioning) {
			if (videoEl) {
				if (videoEl.paused) {
					if (videoEl.ended) videoEl.currentTime = 0;
					triggerVideoPlay();
				} else if (!autoplay) {
					videoEl.pause();
				} else {
					videoEl.currentTime = 0;
					triggerVideoPlay();
				}
			}
		} else {
			playerCurrentTime = 0;
			playerDuration = nextItem?.durationSeconds ?? 0;
			pendingAutoplay = autoplay;
			if (autoplay) {
				void tick().then(() => {
					if (videoEl && videoEl.paused) triggerVideoPlay();
				});
			}
		}
		scrollActiveRowIntoView('[data-oaei-target="compiler-cue-row"].active');
	}

	function stepPlayback(delta: -1 | 1) {
		if (auditionItem) {
			const list = isLocalLibraryView ? pagedLocalCatalog : [];
			if (list.length > 0) {
				const curIdx = list.findIndex((it) => it.id === auditionItem?.id);
				const nextIdx = curIdx < 0 ? 0 : Math.max(0, Math.min(list.length - 1, curIdx + delta));
				if (nextIdx !== curIdx || curIdx < 0) {
					startAudition(list[nextIdx]);
				}
			}
			return;
		}
		if (playerSource === 'review' || playerSource === 'rendered') {
			const current = activeChapterIndex >= 0 ? activeChapterIndex : 0;
			const next = Math.max(0, Math.min(activeItems.length - 1, current + delta));
			selectCueForPlayback(next, true);
			return;
		}
		const next = Math.max(0, Math.min(activeItems.length - 1, playerIndex + delta));
		if (next !== playerIndex) selectCueForPlayback(next, true);
		else if (activeItems.length > 0) selectCueForPlayback(next, true);
	}

	function scrubActiveVideoBy(deltaSec: number) {
		if (!videoEl || !activePlayerUrl) return;
		const maxDur =
			Number.isFinite(videoEl.duration) && videoEl.duration > 0 ? videoEl.duration : Infinity;
		const nextTime = Math.min(maxDur, Math.max(0, videoEl.currentTime + deltaSec));
		videoEl.currentTime = nextTime;
		playerCurrentTime = nextTime;
	}

	function jumpActiveVideoBoundary(which: 'intro' | 'outro') {
		if (!videoEl || !activePlayerUrl) return;
		const currentCue = activeItems[playerIndex];
		const dur =
			Number.isFinite(videoEl.duration) && videoEl.duration > 0
				? videoEl.duration
				: (auditionItem?.durationSeconds ??
					(currentCue ? catalogById.get(currentCue.id)?.durationSeconds : undefined) ??
					programmeTotalSeconds);
		const targetSec = which === 'intro' ? 0 : Math.max(0, dur - 5.5);
		videoEl.currentTime = targetSec;
		playerCurrentTime = targetSec;
		triggerVideoPlay();
	}

	function openPopoutPlayer() {
		if (!activeComp || typeof window === 'undefined') return;
		const url = `/show-compiler/player?comp=${encodeURIComponent(activeComp.id)}&source=${encodeURIComponent(playerSource)}`;
		window.open(url, 'show-compiler-player', 'width=1280,height=820,menubar=no,toolbar=no');
	}

	function clearStorageRetryTimer() {
		if (storageRetryTimer) {
			clearTimeout(storageRetryTimer);
			storageRetryTimer = null;
		}
	}

	function scheduleStorageRetry(retryAfterMs = 2_500) {
		clearStorageRetryTimer();
		const schedule = [1_500, 3_000, 5_000, 8_000, 15_000];
		const idx = Math.min(storageRetryAttempt, schedule.length - 1);
		const delay = Math.max(1_500, Math.min(15_000, storageRetryAttempt === 0 ? retryAfterMs : schedule[idx]!));
		storageRetryAttempt += 1;
		storageRetryTimer = setTimeout(() => {
			storageRetryTimer = null;
			void loadAll();
		}, delay);
	}

	async function loadAll() {
		clearStorageRetryTimer();
		loading = loadErrorKind !== 'storage';
		if (loadErrorKind !== 'storage') loadError = '';
		try {
			const [stateRes, catRes, corrRes, planRes] = await Promise.all([
				showCompilerApi.fetchState(),
				showCompilerApi.fetchCatalog(),
				showCompilerApi.fetchCorrections(),
				showCompilerApi.fetchPlan()
			]);
			if (!stateRes.ok || !catRes.ok) {
				const s503 = !stateRes.ok
					? classifyStorage503(stateRes.status, stateRes.data)
					: classifyStorage503(catRes.status, catRes.data);
				if (s503.isStorage503) {
					loadErrorKind = 'storage';
					storageRecoveryLabel = s503.label;
					loadError = s503.message;
					notifyStorageUnavailable(s503);
					scheduleStorageRetry(s503.retryAfterMs);
					loading = false;
					return;
				}
				resolvedOut = stateRes.data?.out ?? '';
				loadErrorKind = stateRes.status === 404 ? 'not_initialized' : 'error';
				loadError =
					stateRes.status === 404
						? 'Show compiler workspace is not initialized yet.'
						: 'Could not load show compiler state from local Studio API.';
				loading = false;
				return;
			}
			loadErrorKind = null;
			loadError = '';
			storageRecoveryLabel = null;
			storageRetryAttempt = 0;
			resolvedOut = stateRes.data.out ?? '';
			externalRevisionNotice = null;
			revision = stateRes.data.revision;
			const hydratedComps = stateRes.data.comps.map((c) => hydrateCompilationRecord(c));
			comps = hydratedComps;
			// Preserve raw server records as `before` snapshots so legacy clipIds-only comps never false-conflict
			savedComps = new Map(stateRes.data.comps.map((c) => [c.id, cloneComp(c)]));
			catalogItems = catRes.data.items ?? [];
			if (corrRes.ok) corrections = corrRes.data;
			if (planRes.ok) planStatus = planRes.data;
			if (!activeCompId || !comps.some((c) => c.id === activeCompId)) {
				activeCompId = comps[0]?.id ?? null;
			}
			restoreDraftsFromSession();
			attachRunningRenderWatchers();
			void loadBroadcastState(false);
			if (pendingSelectItemId) {
				const targetId = pendingSelectItemId;
				pendingSelectItemId = null;
				if (comps.some((c) => c.id === targetId)) {
					activeCompId = targetId;
					playerIndex = 0;
					auditionItem = null;
				} else {
					const cueIdx = activeItems.findIndex((c) => c.id === targetId);
					if (cueIdx >= 0) {
						selectCueForPlayback(cueIdx, false);
					}
					if (cueIdx >= 0 || catalogById.has(targetId)) {
						drawerItemId = targetId;
					}
				}
			}
		} catch (error) {
			loadErrorKind = 'storage';
			loadError =
				error instanceof Error
					? `Connecting to local Studio API (${error.message}) — retrying automatically…`
					: 'Connecting to local Studio API — retrying automatically…';
			notifyStorageUnavailable({ state: 'reconnecting', recoverable: true });
			scheduleStorageRetry(2_000);
		} finally {
			loading = false;
		}
	}

	function restoreDraftsFromSession() {
		const drafts = loadSessionDrafts();
		if (!drafts.length) return;
		const nextDirty = new SvelteSet(dirtyIds);
		comps = comps.map((comp) => {
			const match = drafts.find((d) => d?.after?.id === comp.id);
			if (!match?.after) return comp;
			nextDirty.add(comp.id);
			return hydrateCompilationRecord(match.after);
		});
		dirtyIds = nextDirty;
	}

	function startBroadcastPoll(compId: string) {
		const pollKey = `pub:${compId}`;
		if (pollTimers.has(pollKey)) clearInterval(pollTimers.get(pollKey)!);
		let inFlight = false;
		const timer = setInterval(async () => {
			if (inFlight) return;
			inFlight = true;
			try {
				// Passive poll lets the 30s server HLS watcher handle remote transcode & auto-attach without racing
				const pollRes = await showCompilerApi.fetchBroadcastStatus({ compId, poll: false });
				if (pollRes.ok && pollRes.data.records?.[compId]) {
					const rec = pollRes.data.records[compId];
					broadcastRecords = { ...broadcastRecords, [compId]: rec };
					if (
						rec.phase === 'published_to_broadcaster' ||
						rec.phase === 'failed' ||
						(rec.phase === 'ready_for_broadcast' && !rec.channelAttachRetryable)
					) {
						clearInterval(timer);
						pollTimers.delete(pollKey);
						setStatus(
							rec.message,
							rec.phase === 'failed' || rec.channelAttachStatus === 'failed' ? 'error' : 'ok'
						);
					}
				}
			} catch {
				// Ignore transient poll glitches
			} finally {
				inFlight = false;
			}
		}, 4000);
		pollTimers.set(pollKey, timer);
	}

	function attachRunningRenderWatchers() {
		for (const summary of planStatus?.comps ?? []) {
			if (summary.renderJob?.status === 'running' && summary.renderJob.log) {
				watchRenderJob(summary.renderJob.log, [summary.compId]);
			}
		}
	}

	function watchRenderJob(log: string, compIds: string[] = [], autoPublish = false) {
		if (pollTimers.has(log)) return;
		let inFlight = false;
		let transientMisses = 0;
		const timer = setInterval(async () => {
			if (inFlight) return;
			inFlight = true;
			try {
				const res = await showCompilerApi.fetchRenderJob(log);
				if (!res.ok && (res.status === 503 || res.status >= 500) && transientMisses < 6) {
					transientMisses += 1;
					return;
				}
				transientMisses = 0;
				if (!res.ok || res.data.status !== 'running') {
					clearInterval(timer);
					pollTimers.delete(log);
					const planRes = await showCompilerApi.fetchPlan();
					if (planRes.ok) planStatus = planRes.data;
					if (modal?.kind === 'queue') {
						await openQueueModal();
					}
					if (res.data?.status === 'complete') {
						setStatus(
							autoPublish
								? 'Render complete — autonomous broadcast publish started.'
								: 'Render job complete.',
							'ok'
						);
						if (autoPublish) {
							void loadBroadcastState(false);
							for (const id of compIds) startBroadcastPoll(id);
						}
					} else {
						setStatus(`Render job finished (${res.data?.status ?? 'done'}).`, 'warn');
					}
				}
			} catch {
				// Ignore transient poll glitches
			} finally {
				inFlight = false;
			}
		}, 3000);
		pollTimers.set(log, timer);
	}

	function markDirty(compId: string) {
		if (reviewOnly) return;
		const next = new SvelteSet(dirtyIds);
		next.add(compId);
		dirtyIds = next;
		if (deliveryByComp[compId]) {
			deliveryByComp = Object.fromEntries(
				Object.entries(deliveryByComp).filter(([k]) => k !== compId)
			);
		}
		const updates = [...next]
			.map((id) => {
				const before = savedComps.get(id);
				const after = comps.find((c) => c.id === id);
				return before && after ? { before, after } : null;
			})
			.filter((u): u is { before: CompilationRecord; after: CompilationRecord } => Boolean(u));
		saveSessionDrafts(updates);
		if (autosaveTimer) clearTimeout(autosaveTimer);
		autosaveTimer = setTimeout(() => {
			if (dragPayload === null) void flushSave();
		}, 400);
	}

	function schedulePreviewPlan(comp: CompilationRecord) {
		if (previewPlanTimer) clearTimeout(previewPlanTimer);
		previewPlanTimer = setTimeout(() => {
			previewPlanTimer = null;
			void refreshPreviewPlan(comp, false);
		}, 250);
	}

	async function refreshPreviewPlan(comp: CompilationRecord, rotateBumpers = false) {
		if (rotateBumpers) {
			if (rotatingBumpers || reviewOnly) return;
			rotatingBumpers = true;
		}
		if (previewPlanTimer) {
			clearTimeout(previewPlanTimer);
			previewPlanTimer = null;
		}
		previewPlanAbort?.abort();
		const controller = new AbortController();
		previewPlanAbort = controller;
		try {
			const res = await showCompilerApi.previewPlan(
				rotateBumpers ? { ...comp, rotateBumpers: true } : comp,
				{
					expectedRevision: revision,
					expectedCompilation: savedComps.get(comp.id),
					signal: controller.signal
				}
			);
			if (controller.signal.aborted) return;
			if (!res.ok) {
				if (rotateBumpers) {
					setStatus(res.data?.error ?? 'Could not rotate bumpers.', 'error');
				}
				return;
			}
			if (rotateBumpers && res.data.plan) {
				const rotatedItems: CompItemRef[] = res.data.plan.segments
					.filter((s) => s.kind === 'clip' || s.kind === 'bumper')
					.map((s) => ({
						id: s.id,
						kind: s.kind as 'clip' | 'bumper',
						...(s.role === 'intro' || s.role === 'end' || s.role === 'premiere'
							? { role: s.role }
							: {})
					}));
				mutateActiveComp((draft) => ({
					...draft,
					items: rotatedItems,
					clipIds: rotatedItems.filter((i) => i.kind === 'clip').map((i) => i.id),
					explicitStationCues: true
				}));
				setStatus('Bumpers rotated for review.', 'ok');
			}
			if (planStatus) {
				planStatus = {
					...planStatus,
					comps: planStatus.comps.map((entry) =>
						entry.compId === comp.id
							? {
									...entry,
									plan: res.data.plan,
									refusal: res.data.refusal,
									planned: Boolean(res.data.plan),
									runtimeSeconds: res.data.plan
										? res.data.plan.totalFrames / res.data.plan.fps
										: null,
									technicalIssues: res.data.technicalIssues ?? [],
									deliveryReadiness: res.data.deliveryReadiness ?? entry.deliveryReadiness
								}
							: entry
					)
				};
			}
		} catch (err) {
			if ((err as { name?: string })?.name === 'AbortError') return;
			if (rotateBumpers) {
				setStatus(err instanceof Error ? err.message : 'Bumper rotation failed.', 'error');
			}
		} finally {
			if (previewPlanAbort === controller) previewPlanAbort = null;
			if (rotateBumpers) rotatingBumpers = false;
		}
	}

	function mutateActiveComp(
		updater: (draft: CompilationRecord) => CompilationRecord,
		opts?: { skipPreview?: boolean }
	) {
		if (!activeComp || reviewOnly) return;
		const id = activeComp.id;
		let updated: CompilationRecord | null = null;
		comps = comps.map((c) => {
			if (c.id !== id) return c;
			const hydrated = hydrateCompilationRecord(c);
			const base: CompilationRecord = {
				...hydrated,
				items: Array.isArray(hydrated.items)
					? [...hydrated.items]
					: hydrated.clipIds.map((cid) => ({ id: cid, kind: 'clip' as const })),
				explicitStationCues: true
			};
			updated = updater(base);
			return updated;
		});
		if (updated) {
			markDirty(id);
			if (!opts?.skipPreview) {
				schedulePreviewPlan(updated);
			}
		}
	}

	async function flushSave(): Promise<boolean> {
		if (dirtyIds.size === 0 || reviewOnly) return true;
		if (saveInFlightPromise) return saveInFlightPromise;
		if (autosaveTimer) {
			clearTimeout(autosaveTimer);
			autosaveTimer = null;
		}
		const run = (async (): Promise<boolean> => {
			while (dirtyIds.size > 0) {
				const updates = [...dirtyIds]
					.map((id) => {
						const before = savedComps.get(id);
						const after = comps.find((c) => c.id === id);
						return before && after ? { before, after: cloneComp(after) } : null;
					})
					.filter((u): u is { before: CompilationRecord; after: CompilationRecord } => Boolean(u));
				if (!updates.length) return true;

				const sentSnapshots = new Map(updates.map((u) => [u.after.id, JSON.stringify(u.after)]));
				let res: Awaited<ReturnType<typeof showCompilerApi.saveStateUpdates>>;
				try {
					res = await showCompilerApi.saveStateUpdates(revision, updates);
				} catch {
					setStatus('Waiting for working storage to save your edits…', 'info');
					notifyStorageUnavailable({ state: 'reconnecting', recoverable: true });
					if (saveRetryTimer) clearTimeout(saveRetryTimer);
					saveRetryTimer = setTimeout(() => {
						saveRetryTimer = null;
						if (dirtyIds.size > 0) void flushSave();
					}, 3_000);
					return false;
				}
				if (res.status === 503 || res.status === 502 || res.status === 504) {
					const s503 = classifyStorage503(res.status, res.data);
					setStatus(
						s503.isStorage503
							? 'Working storage is reconnecting — your edits are buffered and will auto-save.'
							: 'Temporary save interruption — retrying automatically…',
						'info'
					);
					if (s503.isStorage503) notifyStorageUnavailable(s503);
					if (saveRetryTimer) clearTimeout(saveRetryTimer);
					saveRetryTimer = setTimeout(() => {
						saveRetryTimer = null;
						if (dirtyIds.size > 0) void flushSave();
					}, s503.retryAfterMs);
					return false;
				}
				if (res.ok && res.data.revision !== undefined) {
					revision = res.data.revision;
					externalRevisionNotice = null;
					const nextSaved = new SvelteMap(savedComps);
					for (const savedComp of res.data.saved ?? updates.map((u) => u.after)) {
						nextSaved.set(savedComp.id, cloneComp(savedComp));
					}
					savedComps = nextSaved;

					// Only clear IDs whose live state still matches what we just persisted (C2 race protection).
					const stillDirty = new SvelteSet<string>();
					for (const id of dirtyIds) {
						const sent = sentSnapshots.get(id);
						const current = comps.find((c) => c.id === id);
						if (!sent || !current || JSON.stringify(current) !== sent) {
							stillDirty.add(id);
						}
					}
					dirtyIds = stillDirty;
					pendingConflicts = [];
					const remainingDrafts = [...stillDirty]
						.map((id) => {
							const before = nextSaved.get(id);
							const after = comps.find((c) => c.id === id);
							return before && after ? { before, after } : null;
						})
						.filter((u): u is { before: CompilationRecord; after: CompilationRecord } =>
							Boolean(u)
						);
					saveSessionDrafts(remainingDrafts);
					if (stillDirty.size === 0) {
						const planRes = await showCompilerApi.fetchPlan();
						if (planRes.ok) planStatus = planRes.data;
						return true;
					}
					// Loop to flush edits made while the previous PUT was in flight.
					continue;
				}
				if (res.status === 409 && res.data.conflicts?.length) {
					if (res.data.revision !== undefined) revision = res.data.revision;
					pendingConflicts = res.data.conflicts.map((conflict) => ({
						id: conflict.id,
						local: comps.find((c) => c.id === conflict.id) ?? conflict.latest,
						latest: cloneComp(conflict.latest)
					}));
					setStatus('Save conflict detected — review changes.', 'warn');
					return false;
				}
				setStatus(`Save failed: ${res.data.error ?? `HTTP ${res.status}`}`, 'error');
				return false;
			}
			return true;
		})().finally(() => {
			saveInFlightPromise = null;
		});
		saveInFlightPromise = run;
		return run;
	}

	async function resolveConflicts(keepLocal: boolean) {
		busy = true;
		try {
			if (!keepLocal) {
				dirtyIds = new Set();
				saveSessionDrafts([]);
				pendingConflicts = [];
				modal = null;
				await loadAll();
				setStatus('Loaded latest saved order.', 'ok');
				return;
			}
			const nextSaved = new SvelteMap(savedComps);
			for (const c of pendingConflicts) {
				nextSaved.set(c.id, cloneComp(c.latest));
			}
			savedComps = nextSaved;
			modal = null;
			await flushSave();
		} finally {
			busy = false;
		}
	}

	async function handlePruneOfflineCatalog() {
		if (reviewOnly || pruningOffline) return;
		pruningOffline = true;
		try {
			const res = await showCompilerApi.pruneOfflineCatalog();
			if (!res.ok || !res.data.ok) {
				setStatus(res.data.message ?? res.data.error ?? 'Could not prune offline items.', 'error');
				return;
			}
			const catRes = await showCompilerApi.fetchCatalog();
			if (catRes.ok) catalogItems = catRes.data.items ?? [];
			const pruned = res.data.prunedCount ?? 0;
			const skipped = res.data.skippedReferencedCount ?? 0;
			setStatus(
				pruned > 0
					? `Pruned ${pruned} offline drive item${pruned === 1 ? '' : 's'}${skipped > 0 ? ` (${skipped} kept because referenced in a compilation)` : ''}.`
					: skipped > 0
						? `No unreferenced offline items to prune (${skipped} referenced in active compilations).`
						: 'No offline catalog items to prune.',
				'ok'
			);
		} finally {
			pruningOffline = false;
		}
	}

	function removeUnreadableFromActive() {
		if (reviewOnly || !activeSummary?.technicalIssues?.length) return;
		const badIds = new SvelteSet<string>(
			activeSummary.technicalIssues
				.filter((t) => t.code === 'render_source_not_readable' || t.code === 'source_missing')
				.map((t) => t.id)
				.filter(Boolean)
		);
		if (badIds.size === 0) return;
		mutateActiveComp((draft) => {
			const items = (draft.items ?? []).filter((cue) => !badIds.has(cue.id));
			return {
				...draft,
				items,
				clipIds: items.filter((i) => i.kind === 'clip').map((i) => i.id),
				explicitStationCues: true
			};
		});
		setStatus(`Removed ${badIds.size} unreadable cue(s) from running order.`, 'ok');
	}

	function addCueToActive(
		item: CatalogItem,
		role?: CueRole,
		insertAt?: number | null,
		mode: 'replace' | 'insert' = 'replace'
	) {
		if (reviewOnly) return;
		if (item.playable === false) {
			const vol = item.offlineVolume ? ` (${item.offlineVolume})` : '';
			setStatus(
				`"${item.title || item.name}" is on an offline volume${vol}. Mount the drive or download a cloud copy before adding it.`,
				'warn'
			);
			return;
		}
		mutateActiveComp((draft) => {
			const items = [...(draft.items ?? [])];
			const nextItem: CompItemRef = {
				id: item.id,
				kind: item.kind,
				...(role && item.kind === 'bumper' ? { role } : {})
			};
			if (
				insertAt !== undefined &&
				insertAt !== null &&
				insertAt >= 0 &&
				insertAt <= items.length
			) {
				if (mode === 'insert') {
					items.splice(insertAt, 0, nextItem);
				} else if (insertAt < items.length) {
					items[insertAt] = nextItem;
				} else {
					items.push(nextItem);
				}
			} else {
				items.push(nextItem);
			}
			return {
				...draft,
				items,
				clipIds: items.filter((i) => i.kind === 'clip').map((i) => i.id),
				explicitStationCues: true
			};
		});
		pickerTarget = null;
	}

	function removeCue(index: number) {
		if (reviewOnly) return;
		mutateActiveComp((draft) => {
			const items = (draft.items ?? []).filter((_, i) => i !== index);
			return {
				...draft,
				items,
				clipIds: items.filter((i) => i.kind === 'clip').map((i) => i.id)
			};
		});
	}

	function moveCue(index: number, delta: -1 | 1) {
		if (reviewOnly) return;
		const target = index + delta;
		if (target < 0 || target >= activeItems.length) return;
		mutateActiveComp((draft) => {
			const items = [...(draft.items ?? [])];
			[items[index], items[target]] = [items[target], items[index]];
			return {
				...draft,
				items,
				clipIds: items.filter((i) => i.kind === 'clip').map((i) => i.id)
			};
		});
	}

	function reorderCue(from: number, to: number) {
		if (reviewOnly) return;
		if (from === to || from < 0 || to < 0 || from >= activeItems.length || to > activeItems.length)
			return;
		mutateActiveComp((draft) => {
			const items = [...(draft.items ?? [])];
			const [moved] = items.splice(from, 1);
			const dest = to > from ? to - 1 : to;
			items.splice(Math.min(dest, items.length), 0, moved);
			return {
				...draft,
				items,
				clipIds: items.filter((i) => i.kind === 'clip').map((i) => i.id)
			};
		});
	}

	async function handleDropOnTimeline(targetIndex: number | 'end') {
		const payload = dragPayload;
		dragPayload = null;
		dragOverIndex = null;
		if (!payload || reviewOnly) return;
		if (payload.kind === 'cue' && payload.cueIndex !== undefined) {
			const dest = targetIndex === 'end' ? activeItems.length : targetIndex;
			reorderCue(payload.cueIndex, dest);
			return;
		}
		if (payload.kind === 'catalog' && payload.itemId) {
			const item = catalogById.get(payload.itemId);
			if (item) {
				if (item.playable === false) {
					const vol = item.offlineVolume ? ` (${item.offlineVolume})` : '';
					setStatus(
						`"${item.title || item.name}" is on an offline volume${vol}. Mount the drive before adding it.`,
						'warn'
					);
					return;
				}
				addCueToActive(item, undefined, targetIndex === 'end' ? null : targetIndex, 'insert');
				setStatus(`Added "${item.title || item.name}" to running order.`, 'ok');
			}
			return;
		}
		if (payload.kind === 'cloud' && payload.cloudKey) {
			const entry = cloudItems.find((e) => e.key === payload.cloudKey);
			if (entry) {
				await downloadAndOptionalAction(entry, 'add', targetIndex === 'end' ? null : targetIndex);
			}
		}
	}

	async function loadCloudLibrary(offset = 0, append = false) {
		if (isLocalLibraryView || librarySource === 'external_drive') return;
		cloudLoading = true;
		cloudNotice = '';
		try {
			const res = await showCompilerApi.searchShowrunnerLibrary({
				q: searchQuery,
				kind: kindFilter,
				offset,
				cache: librarySource === 'cached',
				published: librarySource === 'published'
			});
			if (!res.ok) {
				cloudNotice = res.data.message ?? res.data.error ?? `HTTP ${res.status}`;
				if (!append) cloudItems = [];
				return;
			}
			cloudItems = append ? [...cloudItems, ...(res.data.items ?? [])] : (res.data.items ?? []);
			cloudTotal = res.data.total ?? cloudItems.length;
			cloudNextOffset = res.data.nextOffset ?? null;
			cloudNotice = res.data.notice ?? '';
		} finally {
			cloudLoading = false;
		}
	}

	async function loadExternalDrive(offset = 0, append = false, refresh = false) {
		driveLoading = true;
		driveNotice = '';
		try {
			const res = await showCompilerApi.listExternalDrive({
				q: searchQuery,
				folder: driveFolder,
				kind: kindFilter,
				volume: selectedDriveVolume,
				offset,
				limit: 60,
				refresh
			});
			if (!res.ok) {
				driveNotice = res.data.message ?? res.data.error ?? `HTTP ${res.status}`;
				if (!append) driveItems = [];
				return;
			}
			driveConnected = Boolean(res.data.connected);
			driveVolume = res.data.volume ?? null;
			driveVolumes = res.data.volumes ?? [];
			if (!selectedDriveVolume && driveVolume?.id) {
				selectedDriveVolume = driveVolume.id;
			}
			driveItems = append ? [...driveItems, ...(res.data.items ?? [])] : (res.data.items ?? []);
			driveTotal = res.data.total ?? driveItems.length;
			driveNextOffset = res.data.nextOffset ?? null;
			if (!driveConnected) {
				driveNotice = 'No external media drive mounted under /Volumes.';
			}
		} finally {
			driveLoading = false;
		}
	}

	async function admitAndUseDriveEntry(
		entry: ExternalDriveEntry,
		action: 'audition' | 'crate' | 'add'
	) {
		if (driveAdmittingPath) return;
		driveAdmittingPath = entry.path;
		try {
			let item: CatalogItem | undefined = entry.admittedId
				? catalogItems.find((c) => c.id === entry.admittedId)
				: undefined;
			if (!item) {
				setStatus(
					`Importing "${entry.title}" from ${driveVolume?.name ?? 'external drive'}…`,
					'info'
				);
				const res = await showCompilerApi.admitExternalDriveFile(entry.path);
				if (!res.ok || !res.data.item) {
					setStatus(res.data.message ?? res.data.error ?? 'Could not import drive video.', 'error');
					return;
				}
				item = res.data.item;
				if (!catalogItems.some((c) => c.id === item!.id)) {
					catalogItems = [...catalogItems, item];
				}
				driveItems = driveItems.map((d) =>
					d.path === entry.path ? { ...d, admittedId: item!.id } : d
				);
			}
			if (action === 'audition') {
				startAudition(item);
				setStatus(
					`Auditioning "${item.title || item.name}" from ${driveVolume?.name ?? 'drive'}.`,
					'ok'
				);
			} else if (action === 'crate') {
				toggleCrate(item.id);
				setStatus(`Updated working crate with "${item.title || item.name}".`, 'ok');
			} else if (action === 'add') {
				addCueToActive(item);
				setStatus(
					`Added "${item.title || item.name}" to ${activeComp?.name ?? 'compilation'}.`,
					'ok'
				);
			}
		} finally {
			driveAdmittingPath = null;
		}
	}

	let aiSearchMode = $state(false);
	let aiSearchLoading = $state(false);
	let aiSearchHits = $state<KnowledgeGraphVideoHit[]>([]);
	let aiSearchElapsedMs = $state<number | null>(null);
	let aiSearchTimer: ReturnType<typeof setTimeout> | null = null;

	function resolveCatalogItemForGraphHit(ref: {
		itemKey: string;
		localCatalogId: string | null;
		contentDid: string | null;
		title: string;
	}): CatalogItem | null {
		if (ref.localCatalogId) {
			const exact = catalogById.get(ref.localCatalogId);
			if (exact) return exact;
		}
		if (ref.contentDid) {
			const byDid = catalogItems.find((c) => c.contentDid === ref.contentDid);
			if (byDid) return byDid;
		}
		const normTitle = ref.title.trim().toLowerCase();
		return (
			catalogItems.find((c) => (c.title || c.name || '').trim().toLowerCase() === normTitle) ?? null
		);
	}

	function handleSelectRelatedClip(
		ref: {
			itemKey: string;
			localCatalogId: string | null;
			contentDid: string | null;
			title: string;
		},
		action: 'audition' | 'add'
	): void {
		const matched = resolveCatalogItemForGraphHit(ref);
		if (!matched) {
			setStatus(
				`"${ref.title}" is in Showrunner Cloud — switch to Showrunner Cloud tab to download it locally.`,
				'info'
			);
			return;
		}
		if (action === 'audition') {
			startAudition(matched);
		} else if (!reviewOnly && activeComp) {
			addCueToActive(matched);
			setStatus(`Added "${matched.title || matched.name}" to ${activeComp.name}.`, 'ok');
		}
	}

	async function runAiKnowledgeSearch(): Promise<void> {
		const q = searchQuery.trim();
		if (!aiSearchMode || q.length < 2) {
			aiSearchHits = [];
			aiSearchElapsedMs = null;
			return;
		}
		aiSearchLoading = true;
		try {
			const res = await knowledgeGraphSearch({
				query: q,
				limit: 12,
				includeVisualSearch: true,
				includeSignalSearch: true,
				rerank: true,
				onlyShowrunnerCloud: librarySource === 'published' || librarySource === 'private',
				kind: kindFilter === 'clip' || kindFilter === 'bumper' ? kindFilter : undefined
			});
			aiSearchHits = res.videoHits ?? [];
			aiSearchElapsedMs = res.elapsedMs ?? null;
		} catch {
			aiSearchHits = [];
		} finally {
			aiSearchLoading = false;
		}
	}

	function scheduleCloudSearch() {
		if (aiSearchMode) {
			if (aiSearchTimer) clearTimeout(aiSearchTimer);
			aiSearchTimer = setTimeout(() => void runAiKnowledgeSearch(), 280);
		}
		if (isLocalLibraryView) {
			localPage = 0;
			return;
		}
		if (searchTimer) clearTimeout(searchTimer);
		if (librarySource === 'external_drive') {
			searchTimer = setTimeout(() => void loadExternalDrive(0, false, false), 200);
			return;
		}
		searchTimer = setTimeout(() => void loadCloudLibrary(0, false), 250);
	}

	function formatDownloadProgress(job?: ShowrunnerDownloadJob): string {
		if (!job) return '';
		if (job.phase === 'complete') return 'cached';
		if (job.phase === 'failed') return 'failed';
		if (job.bytes && job.received && job.bytes > 0) {
			const pct = Math.min(99, Math.round((job.received / job.bytes) * 100));
			return `${pct}%`;
		}
		if (job.received && job.received > 0) {
			return `${(job.received / 1_048_576).toFixed(1)} MB`;
		}
		return job.phase;
	}

	async function downloadAndOptionalAction(
		entry: ShowrunnerCloudEntry,
		action: 'add' | 'audition' | 'cache' | 'crate',
		insertAt: number | null = null
	) {
		const existing = downloadJobs[entry.key];
		if (existing && existing.phase !== 'complete' && existing.phase !== 'failed') {
			setStatus(`Already downloading "${entry.title || entry.name}"…`, 'info');
			return;
		}
		const res = await showCompilerApi.startShowrunnerDownload(entry.key);
		if (!res.ok || !res.data.job) {
			setStatus(res.data.message ?? res.data.error ?? 'Download failed.', 'error');
			return;
		}
		downloadJobs = { ...downloadJobs, [entry.key]: res.data.job };
		const pollKey = `dl:${entry.key}`;
		if (pollTimers.has(pollKey)) clearInterval(pollTimers.get(pollKey)!);
		const timer = setInterval(async () => {
			const poll = await showCompilerApi.pollShowrunnerDownload(entry.key);
			if (!poll.ok || !poll.data.job) {
				clearInterval(timer);
				pollTimers.delete(pollKey);
				return;
			}
			const job = poll.data.job;
			downloadJobs = { ...downloadJobs, [entry.key]: job };
			if (job.phase === 'complete' && job.item) {
				clearInterval(timer);
				pollTimers.delete(pollKey);
				const catRes = await showCompilerApi.fetchCatalog();
				if (catRes.ok) catalogItems = catRes.data.items ?? [];
				setStatus(`Cached locally: ${job.item.title || job.item.name}`, 'ok');
				if (action === 'audition') startAudition(job.item);
				else if (action === 'add') addCueToActive(job.item, undefined, insertAt, 'insert');
				else if (action === 'crate') toggleCrate(job.item.id);
			} else if (job.phase === 'failed') {
				clearInterval(timer);
				pollTimers.delete(pollKey);
				setStatus(job.message ?? job.error ?? 'Download failed.', 'error');
			}
		}, 850);
		pollTimers.set(pollKey, timer);
	}

	function toggleCrate(itemId: string) {
		if (!activeComp) return;
		const existing = workingCrates[activeComp.id] ?? [];
		const next = existing.includes(itemId)
			? existing.filter((id) => id !== itemId)
			: [...existing, itemId];
		workingCrates = { ...workingCrates, [activeComp.id]: next };
		saveWorkingCrates(workingCrates);
	}

	function clearActiveCrate() {
		if (!activeComp) return;
		workingCrates = { ...workingCrates, [activeComp.id]: [] };
		saveWorkingCrates(workingCrates);
	}

	function toggleInlineMeta(cueKey: string, item: CatalogItem | undefined) {
		if (expandedCueKey === cueKey) {
			expandedCueKey = null;
			return;
		}
		if (!item) return;
		const eff = effectiveCatalogById.get(item.id) ?? item;
		inlineMetaDraft = {
			creatorName: eff.creatorName || eff.artist || '',
			creatorDid: eff.creatorDid || '',
			contentDid: eff.contentDid || '',
			genre: eff.genre || ''
		};
		expandedCueKey = cueKey;
	}

	async function saveInlineMeta(item: CatalogItem, closeAfter = false) {
		const existing = corrections.entries[item.id] ?? {};
		await handleSaveCorrection(item.id, {
			...existing,
			...(item.sha256 ? { sha256: item.sha256 } : {}),
			creatorName: inlineMetaDraft.creatorName.trim() || undefined,
			creatorDid: inlineMetaDraft.creatorDid.trim() || undefined,
			contentDid: inlineMetaDraft.contentDid.trim() || undefined,
			genre: inlineMetaDraft.genre.trim() || undefined
		});
		if (closeAfter) expandedCueKey = null;
	}

	let lastChannelsBaseUrl: string | null = null;
	let lastNeedsReconnect = false;

	$effect(() => {
		const nextBase = showrunnerBaseUrl?.replace(/\/+$/u, '').toLowerCase() ?? null;
		const reconnected = lastNeedsReconnect && !desktopNeedsReconnect;
		if (nextBase !== lastChannelsBaseUrl || reconnected) {
			lastChannelsBaseUrl = nextBase;
			broadcastChannels = [];
			defaultChannelId = null;
			if (nextBase && !desktopNeedsReconnect) {
				void loadBroadcastState(false, true);
			}
		}
		lastNeedsReconnect = desktopNeedsReconnect;
	});

	async function loadBroadcastState(poll = false, forceChannels = false) {
		if (broadcastLoadInFlight && !poll && !forceChannels) {
			return broadcastLoadInFlight;
		}
		const run = (async () => {
			try {
				const shouldFetchChannels =
					!desktopNeedsReconnect && (forceChannels || broadcastChannels.length === 0);
				const [statusRes, chRes] = await Promise.all([
					showCompilerApi.fetchBroadcastStatus({ poll }),
					shouldFetchChannels ? showCompilerApi.fetchBroadcastChannels() : Promise.resolve(null)
				]);
				if (statusRes.ok && statusRes.data.records) {
					broadcastRecords = statusRes.data.records;
				}
				if (chRes) {
					if (chRes.ok) {
						broadcastChannels = chRes.data.channels ?? [];
						defaultChannelId = chRes.data.defaultChannelId ?? null;
					} else if (chRes.status === 401 || chRes.data?.needsReconnect) {
						broadcastChannels = [];
						defaultChannelId = null;
						onRefreshConnection?.();
					}
				}
			} catch {
				// non-fatal offline check
			}
		})().finally(() => {
			if (broadcastLoadInFlight === run) broadcastLoadInFlight = null;
		});
		broadcastLoadInFlight = run;
		return run;
	}

	function setActiveTargetMinutes(minutes: number) {
		if (reviewOnly || !activeComp) return;
		mutateActiveComp((draft) => ({ ...draft, targetMinutes: minutes }));
		setStatus(`Target runtime set to ${minutes} minutes.`, 'ok');
	}

	async function handleDeleteCompilation(compId: string) {
		if (reviewOnly || busy) return;
		const target = comps.find((c) => c.id === compId);
		if (!target) return;
		if (
			typeof window !== 'undefined' &&
			!window.confirm(`Delete compilation "${target.title || target.name}" (${compId})?`)
		) {
			return;
		}
		busy = true;
		try {
			const savedOk = await flushSave();
			if (!savedOk) return;
			const res = await showCompilerApi.deleteCompilation(compId, revision);
			if (!res.ok || res.data.revision === undefined) {
				setStatus(res.data.message ?? res.data.error ?? 'Could not delete compilation.', 'error');
				return;
			}
			revision = res.data.revision;
			const nextComps = (res.data.comps ?? comps.filter((c) => c.id !== compId)).map((c) =>
				hydrateCompilationRecord(c)
			);
			comps = nextComps;
			savedComps = new Map(nextComps.map((c) => [c.id, cloneComp(c)]));
			if (activeCompId === compId) {
				activeCompId = nextComps[0]?.id ?? null;
				playerIndex = 0;
				auditionItem = null;
			}
			setStatus(`Deleted ${compId}.`, 'ok');
			const planRes = await showCompilerApi.fetchPlan();
			if (planRes.ok) planStatus = planRes.data;
		} finally {
			busy = false;
		}
	}

	async function handleReorderCompilation(compId: string, delta: -1 | 1) {
		if (reviewOnly || busy) return;
		const idx = comps.findIndex((c) => c.id === compId);
		const dest = idx + delta;
		if (idx < 0 || dest < 0 || dest >= comps.length) return;
		busy = true;
		try {
			const savedOk = await flushSave();
			if (!savedOk) return;
			const order = comps.map((c) => c.id);
			const [moved] = order.splice(idx, 1);
			order.splice(dest, 0, moved);
			const res = await showCompilerApi.reorderCompilations(revision, order);
			if (!res.ok || res.data.revision === undefined || !res.data.comps) {
				setStatus(res.data.message ?? res.data.error ?? 'Could not reorder compilations.', 'error');
				return;
			}
			revision = res.data.revision;
			const nextComps = res.data.comps.map((c) => hydrateCompilationRecord(c));
			comps = nextComps;
			savedComps = new Map(nextComps.map((c) => [c.id, cloneComp(c)]));
			setStatus(`Moved ${compId} to position #${dest + 1} in tonight’s lineup.`, 'ok');
			const planRes = await showCompilerApi.fetchPlan();
			if (planRes.ok) planStatus = planRes.data;
		} finally {
			busy = false;
		}
	}

	async function handleMoveCueToComp(fromIndex: number, toCompId: string) {
		if (reviewOnly || busy || !activeComp || !toCompId || toCompId === activeComp.id) return;
		busy = true;
		try {
			const savedOk = await flushSave();
			if (!savedOk) return;
			const res = await showCompilerApi.moveCueAcrossCompilations({
				revision,
				fromCompId: activeComp.id,
				fromIndex,
				toCompId
			});
			if (!res.ok || res.data.revision === undefined || !res.data.comps) {
				setStatus(res.data.message ?? res.data.error ?? 'Could not move cue.', 'error');
				return;
			}
			revision = res.data.revision;
			const nextComps = res.data.comps.map((c) => hydrateCompilationRecord(c));
			comps = nextComps;
			savedComps = new Map(nextComps.map((c) => [c.id, cloneComp(c)]));
			const destComp = nextComps.find((c) => c.id === toCompId);
			setStatus(`Moved cue to ${destComp?.title || toCompId}.`, 'ok');
			const planRes = await showCompilerApi.fetchPlan();
			if (planRes.ok) planStatus = planRes.data;
		} finally {
			busy = false;
		}
	}

	async function handlePublishToBroadcast(opts: {
		compId: string;
		channelId: string | null;
		channelName: string | null;
		publishToBroadcaster: boolean;
	}) {
		const savedOk = await flushSave();
		if (!savedOk) return;
		busy = true;
		try {
			const digest = planByCompId.get(opts.compId)?.plan?.digest;
			const res = await showCompilerApi.publishToBroadcast({
				compId: opts.compId,
				revision,
				expectedDigest: digest,
				channelId: opts.channelId,
				channelName: opts.channelName,
				publishToBroadcaster: opts.publishToBroadcaster
			});
			if (!res.ok || !res.data.record) {
				setStatus(res.data.message ?? res.data.error ?? 'Broadcast publish refused.', 'error');
				return;
			}
			broadcastRecords = { ...broadcastRecords, [opts.compId]: res.data.record };
			setStatus(`Broadcast upload & registration started for ${opts.compId}.`, 'ok');
			startBroadcastPoll(opts.compId);
		} finally {
			busy = false;
		}
	}

	async function handleAttachChannel(
		compId: string,
		channelId: string,
		channelName: string | null
	) {
		busy = true;
		try {
			const res = await showCompilerApi.attachBroadcastChannel({ compId, channelId, channelName });
			if (!res.ok || !res.data.record) {
				if (res.status === 401 || res.data?.needsReconnect) {
					onRefreshConnection?.();
				}
				const latest = await showCompilerApi.fetchBroadcastStatus({ compId }).catch(() => null);
				if (latest?.ok && latest.data.records?.[compId]) {
					broadcastRecords = { ...broadcastRecords, [compId]: latest.data.records[compId] };
				}
				setStatus(res.data.message ?? res.data.error ?? 'Could not attach channel.', 'error');
				return;
			}
			broadcastRecords = { ...broadcastRecords, [compId]: res.data.record };
			if (res.data.record.channelAttachStatus === 'deferred_pending_hls') {
				startBroadcastPoll(compId);
			}
			setStatus(res.data.record.message, 'ok');
		} finally {
			busy = false;
		}
	}

	async function handleCreateCompilation(title: string, targetMinutes = 30) {
		if (reviewOnly) return;
		busy = true;
		try {
			const savedOk = await flushSave();
			if (!savedOk) return;
			const res = await showCompilerApi.createCompilation(title, revision, targetMinutes);
			if (!res.ok || !res.data.compilation || res.data.revision === undefined) {
				setStatus(res.data.message ?? res.data.error ?? 'Could not create compilation.', 'error');
				return;
			}
			revision = res.data.revision;
			const created = hydrateCompilationRecord(res.data.compilation);
			comps = [...comps, created];
			const nextSaved = new SvelteMap(savedComps);
			nextSaved.set(created.id, cloneComp(created));
			savedComps = nextSaved;
			activeCompId = created.id;
			playerIndex = 0;
			playerSource = 'playlist';
			auditionItem = null;
			modal = null;
			setStatus(`Created ${created.id}: ${created.title || created.name}`, 'ok');
			const planRes = await showCompilerApi.fetchPlan();
			if (planRes.ok) planStatus = planRes.data;
		} finally {
			busy = false;
		}
	}

	async function openAuditModal() {
		const isDraft = dirtyIds.size > 0;
		if (isDraft && activeComp) {
			await refreshPreviewPlan(activeComp, false);
		}
		const res = await showCompilerApi.fetchAudit();
		const planRefusals = (planStatus?.comps ?? [])
			.filter((c) => c.refusal)
			.map((c) => ({
				compId: c.compId,
				code: c.refusal!.code,
				message: c.refusal!.message
			}));
		const technicalIssues = (planStatus?.comps ?? []).flatMap((c) =>
			(c.technicalIssues ?? []).map((t) => ({
				compId: c.compId,
				code: t.code,
				message: t.message
			}))
		);
		const deliveryIssues = (planStatus?.comps ?? []).flatMap((c) =>
			(c.deliveryReadiness?.issues ?? []).map((issue) => ({
				compId: c.compId,
				code: issue.code,
				message: issue.message
			}))
		);
		modal = {
			kind: 'audit',
			issues: res.ok ? res.data.issues : (planStatus?.programming.issues ?? []),
			deliveryIssues,
			planRefusals,
			technicalIssues,
			revision,
			isDraft
		};
	}

	async function openQueueModal() {
		const res = await showCompilerApi.fetchRenderQueue();
		modal = { kind: 'queue', jobs: res.ok ? res.data.jobs : [] };
	}

	async function handleStartRender(opts: {
		comps: string[];
		purpose: 'broadcast' | 'review';
		audio: boolean;
		video: boolean;
		target?: 'broadcast' | 'publication';
		autoPublish?: boolean;
		channelId?: string | null;
		channelName?: string | null;
	}) {
		busy = true;
		try {
			const savedOk = await flushSave();
			if (!savedOk) return;
			const submitRevision = revision;
			const expectedDigests: Record<string, string> = {};
			for (const id of opts.comps) {
				const digest = planByCompId.get(id)?.plan?.digest;
				if (!digest) {
					setStatus(`Cannot render ${id}: missing compiled plan digest.`, 'error');
					return;
				}
				expectedDigests[id] = digest;
			}
			const sendRender = (digests: Record<string, string>) =>
				showCompilerApi.startRender({
					comps: opts.comps,
					revision: submitRevision,
					expectedDigests: digests,
					purpose: opts.purpose,
					audio: opts.audio,
					video: opts.video,
					target: opts.target ?? 'broadcast',
					autoPublish: opts.autoPublish,
					channelId: opts.channelId,
					channelName: opts.channelName
				});
			let res = await sendRender(expectedDigests);
			if (
				!res.ok &&
				res.status === 409 &&
				res.data.error === 'render_plan_changed' &&
				res.data.refreshedDigests &&
				typeof res.data.refreshedDigests === 'object'
			) {
				// Hydrating cloud clips updates cached SHA-256 digests without changing the saved running order.
				// Re-check state.revision and retry once automatically only when the revision is unchanged.
				setStatus('Cloud clips hydrated — confirming updated digest and starting render…', 'info');
				const [stateRes, planRes] = await Promise.all([
					showCompilerApi.fetchState(),
					showCompilerApi.fetchPlan()
				]);
				if (stateRes.ok && planRes.ok && stateRes.data.revision === submitRevision) {
					planStatus = planRes.data;
					const freshComps = planRes.data.comps ?? [];
					const refreshedDigests: Record<string, string> = {};
					let allValid = true;
					for (const id of opts.comps) {
						const digest = freshComps.find((entry) => entry.compId === id)?.plan?.digest;
						if (typeof digest === 'string' && digest) {
							refreshedDigests[id] = digest;
						} else {
							allValid = false;
							break;
						}
					}
					if (allValid) {
						res = await sendRender(refreshedDigests);
					}
				}
			}
			if (!res.ok) {
				setStatus(res.data.message ?? res.data.error ?? 'Render refused.', 'error');
				return;
			}
			if (res.data.current && !res.data.autoPublish) {
				setStatus('Render is already up to date for this exact order.', 'ok');
				modal = null;
				return;
			}
			if (res.data.log) {
				watchRenderJob(res.data.log, opts.comps, Boolean(opts.autoPublish));
			} else if (res.data.autoPublish) {
				void loadBroadcastState(false);
				for (const compId of opts.comps) startBroadcastPoll(compId);
			}
			setStatus(
				opts.autoPublish
					? `Approved & started autonomous render → master → HLS → channel publish (${opts.comps.join(', ')}).`
					: `Started ${opts.purpose} render (${opts.comps.join(', ')}).`,
				'ok'
			);
			await openQueueModal();
		} finally {
			busy = false;
		}
	}

	async function openPlaylistModal(compId: string, handoff: boolean) {
		const savedOk = await flushSave();
		if (!savedOk) return;
		const digest = planByCompId.get(compId)?.plan?.digest;
		if (!digest) {
			setStatus('No compiled plan digest for this compilation.', 'warn');
			return;
		}
		const res = await showCompilerApi.fetchShowrunnerPlaylist({
			compId,
			revision,
			digest,
			handoff
		});
		if (!res.ok) {
			setStatus(
				res.data.message ?? res.data.error ?? 'Could not load Showrunner track list.',
				'error'
			);
			return;
		}
		modal = { kind: 'playlist', data: res.data, handoff };
		if (handoff) {
			void loadBroadcastState(true).then(() => {
				const rec = broadcastRecords[compId];
				if (
					rec &&
					(rec.phase === 'uploading_wheel' ||
						rec.phase === 'encoding_hls' ||
						rec.phase === 'attaching_channel' ||
						rec.channelAttachStatus === 'deferred_pending_hls' ||
						rec.channelAttachRetryable)
				) {
					startBroadcastPoll(compId);
				}
			});
		}
	}

	let syncingSignal = $state(false);

	async function openSignalMagazineForActiveShow(): Promise<void> {
		if (!activeComp) return;
		syncingSignal = true;
		try {
			const tracks = activeItems.map((cue, position) => {
				const item = catalogById.get(cue.id);
				const eff = item ? (effectiveCatalogById.get(item.id) ?? item) : undefined;
				return {
					title: eff?.label || eff?.title || cue.id,
					artist: eff?.artist || eff?.creatorName || '',
					handle: eff?.handle || eff?.brandingCredits || '',
					contentDid: eff?.contentDid,
					sourceSha256: eff?.sha256,
					durationSeconds: eff?.durationSeconds,
					genre: eff?.genre,
					isPremiere: String(cue.role ?? cue.kind) === 'premiere',
					position
				};
			});
			const res = await fetch('/api/local/signal/issues/sync-show', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					compId: activeComp.id,
					showTitle: activeComp.title || activeComp.name || activeComp.id,
					tracks,
					autoResearch: true
				})
			});
			const data = (await res.json()) as {
				ok?: boolean;
				workspace?: { issue?: { issueNumber?: number; label?: string } };
				message?: string;
			};
			if (!res.ok || !data.ok) {
				setStatus(data.message ?? 'Could not sync show to SIGNAL Magazine.', 'error');
				return;
			}
			const issueNum = data.workspace?.issue?.issueNumber;
			setStatus(
				`Synced "${activeComp.title || activeComp.name}" → SIGNAL Issue ${data.workspace?.issue?.label ?? ''}.`,
				'ok'
			);
			if (typeof window !== 'undefined' && issueNum) {
				const url = new URL(window.location.href);
				url.searchParams.set('station', 'signal');
				url.searchParams.set('issue', String(issueNum));
				window.history.replaceState(null, '', url.toString());
			}
			onNavigateStation?.('signal');
		} catch (err) {
			setStatus(err instanceof Error ? err.message : 'SIGNAL Magazine sync failed.', 'error');
		} finally {
			syncingSignal = false;
		}
	}

	async function handlePrepareDelivery(compId: string) {
		const savedOk = await flushSave();
		if (!savedOk) return;
		busy = true;
		try {
			const digest = planByCompId.get(compId)?.plan?.digest;
			const res = await showCompilerApi.prepareDeliveryPackage({
				compId,
				revision,
				expectedDigest: digest
			});
			if (!res.ok) {
				setStatus(res.data.message ?? res.data.error ?? 'Prepare delivery refused.', 'error');
				return;
			}
			deliveryByComp = { ...deliveryByComp, [compId]: res.data };
			const libNote = res.data.brandedLibraryUpload?.started
				? ' · Branded library upload started.'
				: res.data.brandedLibraryUpload?.reason
					? ` · ${res.data.brandedLibraryUpload.reason}`
					: '';
			setStatus(`Delivery package ready: ${res.data.version.slice(0, 12)}${libNote}`, 'ok');
		} finally {
			busy = false;
		}
	}

	async function handleSaveCorrection(itemId: string, patch: CorrectionEntry) {
		drawerSaving = true;
		drawerConflict = null;
		try {
			const res = await showCompilerApi.saveCorrections(corrections.revision, { [itemId]: patch });
			if (res.ok) {
				corrections = {
					schema: res.data.schema,
					revision: res.data.revision,
					updatedAt: res.data.updatedAt,
					entries: res.data.entries
				};
				const planRes = await showCompilerApi.fetchPlan();
				if (planRes.ok) planStatus = planRes.data;
			} else if (res.status === 409) {
				corrections = {
					schema: corrections.schema,
					revision: res.data.revision,
					updatedAt: corrections.updatedAt,
					entries: res.data.entries
				};
				drawerConflict = res.data.entries[itemId] ?? null;
				setStatus('Correction conflict — review latest saved values in drawer.', 'warn');
			}
		} finally {
			drawerSaving = false;
		}
	}

	function handleVideoEnded() {
		isPlaying = false;
		if (auditionItem || playerSource !== 'playlist') return;
		if (playerIndex + 1 < activeItems.length) {
			pendingAutoplay = true;
			playerIndex += 1;
		}
	}

	async function handleInitWorkspace() {
		initializing = true;
		setStatus('');
		try {
			const res = await showCompilerApi.initWorkspace();
			if (!res.ok) {
				setStatus(res.data.error ?? 'Could not initialize show workspace.', 'error');
				return;
			}
			resolvedOut = res.data.out;
			setStatus(
				res.data.alreadyExists
					? 'Found existing show workspace — reloading.'
					: 'Initialized empty show workspace.',
				'ok'
			);
			await loadAll();
		} finally {
			initializing = false;
		}
	}

	async function handleSyncLocalMedia() {
		syncingLocal = true;
		setStatus('');
		try {
			const res = await showCompilerApi.syncLocalMedia();
			if (!res.ok) {
				setStatus(res.data.error ?? 'Could not sync local media into Show Compiler.', 'error');
				return;
			}
			setStatus(
				`Synced ${res.data.synced} local video(s) into Show Compiler (${res.data.total} total in catalog).`,
				'ok'
			);
			await loadAll();
		} finally {
			syncingLocal = false;
		}
	}

	let externalSyncTimer: ReturnType<typeof setInterval> | null = null;

	async function syncExternalRevision() {
		if (
			externalSyncInFlight ||
			typeof document === 'undefined' ||
			document.visibilityState !== 'visible' ||
			busy ||
			loading ||
			Boolean(loadError) ||
			subView !== 'order'
		) {
			return;
		}
		externalSyncInFlight = true;
		try {
			const stateRes = await showCompilerApi.fetchState();
			if (!stateRes.ok) return;
			const serverRev = stateRes.data.revision;
			if (serverRev <= revision) return;
			if (dirtyIds.size === 0) {
				revision = serverRev;
				const hydrated = stateRes.data.comps.map((c) => hydrateCompilationRecord(c));
				comps = hydrated;
				savedComps = new Map(hydrated.map((c) => [c.id, cloneComp(c)]));
				externalRevisionNotice = null;
				const [planRes, corrRes, catRes] = await Promise.all([
					showCompilerApi.fetchPlan(),
					showCompilerApi.fetchCorrections(),
					showCompilerApi.fetchCatalog()
				]);
				if (planRes.ok) planStatus = planRes.data;
				if (corrRes.ok) corrections = corrRes.data;
				if (catRes.ok) catalogItems = catRes.data.items ?? [];
				setStatus(`Synced external update (r${serverRev}).`, 'info');
			} else {
				externalRevisionNotice = serverRev;
			}
		} catch {
			// Best-effort background sync; explicit saves still enforce optimistic revision fencing.
		} finally {
			externalSyncInFlight = false;
		}
	}

	function seekProgrammeTime(targetSeconds: number) {
		const clamped = Math.max(0, Math.min(programmeTotalSeconds, targetSeconds));
		if (playerSource === 'review' || playerSource === 'rendered') {
			if (videoEl) {
				videoEl.currentTime = clamped;
				playerCurrentTime = clamped;
			}
			return;
		}
		auditionItem = null;
		let cursor = 0;
		for (let i = 0; i < activeItems.length; i++) {
			const dur = Math.max(1, catalogById.get(activeItems[i].id)?.durationSeconds ?? 10);
			if (clamped <= cursor + dur || i === activeItems.length - 1) {
				const offset = Math.max(0, Math.min(dur, clamped - cursor));
				if (playerIndex !== i) {
					playerIndex = i;
					pendingSeekSeconds = offset;
				} else if (videoEl) {
					videoEl.currentTime = offset;
					playerCurrentTime = offset;
				}
				return;
			}
			cursor += dur;
		}
	}

	async function copyRenderPlanJson() {
		if (!activeSummary?.plan) {
			setStatus('No compiled render plan yet for this show.', 'warn');
			return;
		}
		const payload = JSON.stringify(
			{
				compId: activeComp?.id ?? null,
				title: activeComp?.title || activeComp?.name || null,
				revision,
				plan: activeSummary.plan,
				broadcastMaster: activeSummary.broadcastMaster,
				deliveryReadiness: activeSummary.deliveryReadiness
			},
			null,
			2
		);
		try {
			await navigator.clipboard.writeText(payload);
			setStatus(
				`Copied deterministic render plan JSON (#${activeSummary.plan.digest.slice(0, 8)}) to clipboard.`,
				'ok'
			);
		} catch {
			setStatus('Clipboard access unavailable in this window.', 'warn');
		}
	}

	function handleGlobalKeydown(e: KeyboardEvent) {
		if (e.defaultPrevented) return;
		if (document.querySelector('dialog[open]')) return;
		const targetEl = e.target instanceof Element ? e.target : null;
		const inCodriveRail = Boolean(targetEl?.closest('.codrive-rail'));
		if (targetEl?.closest('.dock-stage, .dock-peek-shell, dialog')) return;
		if (modal !== null) return;
		if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey) {
			if (subnavMenuOpen || openCueMenuKey !== null || openTagMenuKey !== null) {
				e.preventDefault();
				subnavMenuOpen = false;
				openCueMenuKey = null;
				openTagMenuKey = null;
				return;
			}
			if (conceptDrawerOpen) {
				e.preventDefault();
				conceptDrawerOpen = false;
				return;
			}
			if (drawerItemId !== null) {
				e.preventDefault();
				drawerItemId = null;
				drawerConflict = null;
				return;
			}
			if (pickerTarget) {
				e.preventDefault();
				pickerTarget = null;
				return;
			}
		}
		if (inCodriveRail) return;
		if (subView !== 'order') return;
		if (drawerItemId !== null || conceptDrawerOpen) return;
		if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
			e.preventDefault();
			studioLayout.patchCompiler({ catalogOpen: !studioLayout.compiler.catalogOpen });
			return;
		}
		const target = e.target as HTMLElement | null;
		const tag = target?.tagName ?? '';
		if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
			return;
		}
		if (!e.metaKey && !e.ctrlKey && !e.altKey) {
			if (e.key === ']') {
				e.preventDefault();
				studioLayout.patchCompiler({ catalogOpen: !studioLayout.compiler.catalogOpen });
				return;
			}
			if (e.key === 'v') {
				e.preventDefault();
				studioLayout.cycleMonitorMode();
				return;
			}
			if (e.key === 'V') {
				e.preventDefault();
				studioLayout.patchCompiler({
					monitorMode: studioLayout.compiler.monitorMode === 'mini' ? 'standard' : 'mini'
				});
				return;
			}
			if (e.key === 't') {
				e.preventDefault();
				studioLayout.patchCompiler({ scrubberOpen: !studioLayout.compiler.scrubberOpen });
				return;
			}
			if (e.key === 'N' && e.shiftKey) {
				e.preventDefault();
				studioLayout.patchCompiler({ nightOpen: !studioLayout.compiler.nightOpen });
				return;
			}
			if (e.key === 'i') {
				e.preventDefault();
				const nextExp = !insightsExpanded;
				insightsExpanded = nextExp;
				if (nextExp && !studioLayout.compiler.insightsVisible) {
					studioLayout.patchCompiler({ insightsVisible: true });
				}
				return;
			}
		}
		if (e.key === 'ArrowDown' && !e.metaKey && !e.ctrlKey && !e.altKey) {
			if (target?.closest('[role="menu"], [role="listbox"]')) return;
			e.preventDefault();
			stepPlayback(1);
			return;
		}
		if (e.key === 'ArrowUp' && !e.metaKey && !e.ctrlKey && !e.altKey) {
			if (target?.closest('[role="menu"], [role="listbox"]')) return;
			e.preventDefault();
			stepPlayback(-1);
			return;
		}
		if (e.key === ' ' && activePlayerUrl) {
			const isRowPlayBtn = Boolean(target?.closest('.cue-main, .cat-play-body'));
			if (!isRowPlayBtn && target?.closest('button, a, [role="tab"], [role="button"], summary')) {
				return;
			}
			e.preventDefault();
			if (!videoEl) {
				ensureMonitorVisible();
				pendingAutoplay = true;
				return;
			}
			if (videoEl.paused) triggerVideoPlay();
			else videoEl.pause();
		} else if (e.key === 'ArrowLeft') {
			if (target?.closest('[role="tablist"], [role="slider"]')) return;
			e.preventDefault();
			if (e.shiftKey) {
				jumpActiveVideoBoundary('intro');
			} else {
				scrubActiveVideoBy(-10);
			}
		} else if (e.key === 'ArrowRight') {
			if (target?.closest('[role="tablist"], [role="slider"]')) return;
			e.preventDefault();
			if (e.shiftKey) {
				jumpActiveVideoBoundary('outro');
			} else {
				scrubActiveVideoBy(10);
			}
		}
	}

	function recoverFromStorageOnline() {
		clearStorageRetryTimer();
		if (loadError || loadErrorKind === 'storage' || comps.length === 0) {
			void loadAll();
		} else {
			void syncExternalRevision();
		}
		if (dirtyIds.size > 0) {
			void flushSave();
		}
		if (videoError && !videoRepairing && activePlayerUrl) {
			retriedMediaUrls.clear();
			videoError = '';
			videoErrorReason = null;
			playerRetryNonce += 1;
		}
		if (librarySource === 'external_drive' || externalDriveLoadedOnce) {
			void loadExternalDrive(0, false, false);
		}
	}

	function handleAgentUiCommand(event: Event) {
		const cmd = (event as CustomEvent<{ type?: string; payload?: Record<string, unknown> }>).detail;
		if (!cmd || !cmd.type) return;
		if (cmd.payload?.station && cmd.payload.station !== 'compiler') return;
		const p = cmd.payload ?? {};
		if (cmd.type === 'refresh_station') {
			recoverFromStorageOnline();
		} else if (cmd.type === 'select_item') {
			const compTarget =
				typeof p.compId === 'string'
					? p.compId
					: typeof p.itemId === 'string' && /^comp-\d{2,}$/u.test(p.itemId)
						? p.itemId
						: '';
			if (compTarget) {
				if (loading || comps.length === 0) {
					pendingSelectItemId = compTarget;
				} else {
					pendingSelectItemId = null;
					activeCompId = compTarget;
					playerIndex = 0;
					auditionItem = null;
					void syncExternalRevision();
				}
			} else if (typeof p.itemId === 'string' && p.itemId) {
				if (loading || (comps.length === 0 && catalogById.size === 0)) {
					pendingSelectItemId = p.itemId;
				} else {
					pendingSelectItemId = null;
					const cueIdx = activeItems.findIndex((c) => c.id === p.itemId);
					if (cueIdx >= 0) {
						selectCueForPlayback(cueIdx, false);
					}
					drawerItemId = p.itemId;
				}
			}
		} else if (cmd.type === 'player_control') {
			const action = String(p.action ?? '');
			if (action === 'next') {
				stepPlayback(1);
			} else if (action === 'prev') {
				stepPlayback(-1);
			} else if (action === 'play') {
				ensureMonitorVisible();
				if (videoEl) triggerVideoPlay();
				else pendingAutoplay = true;
			} else if (action === 'pause') {
				videoEl?.pause();
			} else if (action === 'intro') {
				ensureMonitorVisible();
				if (videoEl && videoEl.readyState >= 1) {
					pendingSeekAction = null;
					pendingSeekSeconds = null;
					videoEl.currentTime = 0;
					playerCurrentTime = 0;
					triggerVideoPlay();
				} else {
					pendingSeekAction = 'intro';
					pendingSeekSeconds = null;
					pendingAutoplay = true;
				}
			} else if (action === 'outro') {
				ensureMonitorVisible();
				if (videoEl && videoEl.readyState >= 1) {
					pendingSeekAction = null;
					pendingSeekSeconds = null;
					const currentCue = activeItems[playerIndex];
					const dur =
						Number.isFinite(videoEl.duration) && videoEl.duration > 0
							? videoEl.duration
							: (auditionItem?.durationSeconds ??
								(currentCue ? catalogById.get(currentCue.id)?.durationSeconds : undefined) ??
								programmeTotalSeconds);
					const targetSec = Math.max(0, dur - 5.5);
					videoEl.currentTime = targetSec;
					playerCurrentTime = targetSec;
					triggerVideoPlay();
				} else {
					pendingSeekAction = 'outro';
					pendingSeekSeconds = null;
					pendingAutoplay = true;
				}
			} else if (action === 'seek' && typeof p.seconds === 'number') {
				ensureMonitorVisible();
				pendingSeekAction = null;
				const targetSec = Math.max(0, p.seconds);
				if (videoEl && videoEl.readyState >= 1) {
					const maxDur =
						Number.isFinite(videoEl.duration) && videoEl.duration > 0 ? videoEl.duration : Infinity;
					const clamped = Math.min(targetSec, maxDur);
					videoEl.currentTime = clamped;
					playerCurrentTime = clamped;
				} else {
					pendingSeekSeconds = targetSec;
				}
			}
		} else if (cmd.type === 'open_drawer') {
			const d = typeof p.drawer === 'string' ? p.drawer : '';
			if (d === 'concept' || d === 'concept_architect') conceptDrawerOpen = true;
			else if (d === 'insights') insightsExpanded = true;
			else if (d === 'metadata') {
				drawerItemId =
					typeof p.itemId === 'string' && p.itemId
						? p.itemId
						: (drawerItemId ?? activeItems[playerIndex]?.id ?? null);
			} else if (typeof p.itemId === 'string') {
				drawerItemId = p.itemId;
			}
		} else if (cmd.type === 'close_drawers') {
			conceptDrawerOpen = false;
			drawerItemId = null;
			drawerConflict = null;
			insightsExpanded = false;
		} else if (cmd.type === 'set_filter') {
			if (typeof p.search === 'string') searchQuery = p.search;
			if (typeof p.query === 'string') searchQuery = p.query;
		}
	}

	onMount(() => {
		workingCrates = loadWorkingCrates();
		void loadAll();
		const onFocus = () => {
			if (loadErrorKind === 'storage') void loadAll();
			else void syncExternalRevision();
		};
		const onStorageRecovered = () => recoverFromStorageOnline();
		const onBeforeUnload = (event: BeforeUnloadEvent) => {
			if (dirtyIds.size > 0) {
				event.preventDefault();
				event.returnValue = '';
			}
		};
		window.addEventListener('focus', onFocus);
		window.addEventListener(STUDIO_STORAGE_RECOVERED_EVENT, onStorageRecovered);
		window.addEventListener('keydown', handleGlobalKeydown);
		window.addEventListener('beforeunload', onBeforeUnload);
		window.addEventListener('agent-os:ui-command', handleAgentUiCommand);
		window.dispatchEvent(
			new CustomEvent('agent-os:station-ready', { detail: { station: 'compiler' } })
		);
		externalSyncTimer = setInterval(() => void syncExternalRevision(), 10_000);
		return () => {
			window.removeEventListener('focus', onFocus);
			window.removeEventListener(STUDIO_STORAGE_RECOVERED_EVENT, onStorageRecovered);
			window.removeEventListener('keydown', handleGlobalKeydown);
			window.removeEventListener('beforeunload', onBeforeUnload);
			window.removeEventListener('agent-os:ui-command', handleAgentUiCommand);
			window.dispatchEvent(
				new CustomEvent('agent-os:station-unmounted', { detail: { station: 'compiler' } })
			);
			clearOperatorContext();
		};
	});

	$effect(() => {
		const drawers: string[] = [];
		if (conceptDrawerOpen) drawers.push('concept_architect');
		if (insightsExpanded) drawers.push('insights');
		if (drawerItemId) drawers.push('metadata');
		const selectedCue = activeItems[playerIndex];
		const selectedCatalog = selectedCue ? catalogById.get(selectedCue.id) : null;
		const snapshotTime = untrack(() => Math.round(playerCurrentTime * 10) / 10);
		const playerDuration =
			auditionItem?.durationSeconds ??
			(playerSource === 'playlist'
				? (selectedCatalog?.durationSeconds ?? 0)
				: programmeTotalSeconds);
		publishOperatorContext({
			station: 'compiler',
			subTab: subView,
			activeCompId: activeComp?.id ?? null,
			selectedItemId: selectedCue?.id ?? null,
			selectedTitle: selectedCatalog?.title ?? selectedCatalog?.name ?? activeComp?.title ?? null,
			selectedArtist: selectedCatalog?.creatorName ?? selectedCatalog?.artist ?? null,
			search: searchQuery || null,
			dirty: dirtyIds.size > 0,
			openDrawers: drawers,
			player: activePlayerUrl
				? {
						currentTime: snapshotTime,
						duration: playerDuration,
						isPlaying,
						muted: playerMuted,
						variant: 'branded'
					}
				: null
		});
	});

	async function handleRefineCompToV4(compId: string) {
		const target = comps.find((c) => c.id === compId);
		if (!target) return;
		refiningCompV4 = true;
		setStatus(
			`Running 3 review rounds with deep visual/audio analysis & fresh challengers for ${target.title}…`,
			'info'
		);
		try {
			const siblingGroup = target.concept?.companionGroup;
			const excludeCompIds = siblingGroup
				? comps
						.filter((c) => c.id !== compId && c.concept?.companionGroup === siblingGroup)
						.map((c) => c.id)
				: undefined;
			const res = await showCompilerApi.refineConceptV4({
				mode: 'apply',
				compId,
				excludeCompIds
			});
			if (res.ok && res.data.ok) {
				const tr = res.data.refinementTrace;
				await loadAll();
				setStatus(
					`Polished ${target.title} to V${tr?.version ?? 4} after ${tr?.roundsCompleted ?? 3} rounds (score ${tr?.initialScore ?? 0} → ${tr?.finalScore ?? 0}/100, ${tr?.totalNewChallengersEvaluated ?? 0} fresh challengers, ${tr?.totalClipsAnalyzed ?? 0} clips v2 visual analyzed).`,
					'ok'
				);
			} else {
				setStatus(res.data.error ?? 'Could not refine compilation to V4.', 'error');
			}
		} catch (err) {
			setStatus(err instanceof Error ? err.message : 'V4 refinement failed.', 'error');
		} finally {
			refiningCompV4 = false;
		}
	}

	async function handlePullCompRemotePending(compId: string) {
		pullingConceptRemote = true;
		try {
			const res = await showCompilerApi.pullRemoteClips({ compId });
			if (res.ok && res.data.ok) {
				setStatus(
					`Queued ${res.data.added ?? 0} remote gem(s) for local download (${res.data.skipped ?? 0} already present).`,
					'ok'
				);
			} else {
				setStatus(res.data.message ?? res.data.code ?? 'Could not pull remote clips.', 'error');
			}
		} finally {
			pullingConceptRemote = false;
		}
	}

	$effect(() => {
		if (!subnavMenuOpen && openCueMenuKey === null) return;
		if (typeof document === 'undefined') return;
		const onDocDown = (ev: MouseEvent) => {
			const el = ev.target instanceof Element ? ev.target : null;
			if (el?.closest('[data-compiler-menu]')) return;
			subnavMenuOpen = false;
			openCueMenuKey = null;
		};
		document.addEventListener('mousedown', onDocDown);
		return () => document.removeEventListener('mousedown', onDocDown);
	});

	onDestroy(() => {
		pauseAndReleaseMedia(videoEl);
		clearStorageRetryTimer();
		if (videoRetryTimer) clearTimeout(videoRetryTimer);
		if (saveRetryTimer) clearTimeout(saveRetryTimer);
		if (autosaveTimer) clearTimeout(autosaveTimer);
		if (searchTimer) clearTimeout(searchTimer);
		if (aiSearchTimer) clearTimeout(aiSearchTimer);
		if (previewPlanTimer) clearTimeout(previewPlanTimer);
		previewPlanAbort?.abort();
		if (externalSyncTimer) clearInterval(externalSyncTimer);
		for (const timer of pollTimers.values()) clearInterval(timer);
		pollTimers.clear();
	});
</script>

<div
	class="compiler-shell"
	class:embedded
	class:resizing={resizingCatalog || resizingMonitor}
	data-testid="show-compiler-shell"
>
	<h1 class="sr-only">Show Compiler</h1>
	<WorkspaceHeader
		label="Show Compiler modes"
		tabs={[
			{ id: 'order', label: 'Running Order' },
			{ id: 'builder', label: 'Source Builder' },
			{ id: 'bumper', label: 'AI Bumper' },
			{ id: 'review', label: 'Clip Review' }
		]}
		activeId={subView}
		onSelect={(id) => {
			if (id !== subView) pauseAndReleaseMedia(videoEl);
			subView = id as SubView;
			onNavigateStation?.('compiler', { tab: id });
		}}
	>
		{#snippet center()}
			{#if subView === 'order' && !loadError && comps.length > 0}
				<select
					class="wh-select comp-select"
					aria-label="Select compilation"
					data-oaei-target="compiler-comp-select"
					value={activeComp?.id ?? ''}
					onchange={(e) => {
						activeCompId = e.currentTarget.value;
						playerIndex = 0;
						auditionItem = null;
					}}
				>
					{#each comps as comp (comp.id)}
						{@const compPlan = planByCompId.get(comp.id)}
						<option value={comp.id}>
							{comp.id} · {comp.title || comp.name}{compPlan?.runtimeSeconds
								? ` (${formatDuration(compPlan.runtimeSeconds)})`
								: ''}
						</option>
					{/each}
				</select>
				<button
					type="button"
					class="wh-pill night-pill-btn wh-center-opt"
					class:active={nightStripOpen}
					aria-expanded={nightStripOpen}
					data-testid="compiler-night-toggle"
					onclick={() => studioLayout.patchCompiler({ nightOpen: !nightStripOpen })}
					title="Toggle Night Lineup strip (⇧N)"
				>
					Night · {comps.length} ({formatDuration(nightOverview.totalRuntimeSec)})
				</button>
			{/if}
		{/snippet}

		{#snippet actions()}
			{#if subView === 'order' && !loadError}
				<button
					type="button"
					class="wh-btn concept-btn"
					data-oaei-target="compiler-concept-btn"
					onclick={() => (conceptDrawerOpen = true)}
					title="Draft a show from a concept using full multi-source catalog & play history"
				>
					<StudioIcon name="sparkles" size={13} />
					<span class="wh-label-opt">Concept</span>
				</button>
				<button
					type="button"
					class="wh-btn-primary"
					data-oaei-target="compiler-render-master-btn"
					disabled={comps.length === 0}
					title={comps.length === 0 ? 'Create a compilation first' : 'Render broadcast master'}
					onclick={() => (modal = { kind: 'render', purpose: 'broadcast' })}
				>
					Render Master
				</button>
				{#if reviewOnly}
					<span class="chip warn">Read-only</span>
				{:else if pendingConflicts.length > 0}
					<button
						type="button"
						class="btn-warn toolbar-btn"
						onclick={() => (modal = { kind: 'conflict', conflicts: pendingConflicts })}
					>
						Conflict
					</button>
				{:else if dirtyIds.size > 0}
					<span class="wh-meta-pill" role="status">Saving…</span>
				{/if}
				<button
					type="button"
					class="wh-btn"
					class:active={catalogOpen}
					aria-pressed={catalogOpen}
					data-testid="compiler-library-toggle"
					onclick={() => studioLayout.patchCompiler({ catalogOpen: !catalogOpen })}
					title="Hide or expand Media Library rail (⌘B or ])"
				>
					<StudioIcon name="library" size={13} />
					<span class="wh-label-opt">Library</span>
				</button>
				<div class="overflow-menu-wrap" data-compiler-menu="subnav">
					<button
						type="button"
						class="wh-icon-btn"
						aria-expanded={subnavMenuOpen}
						aria-haspopup="menu"
						aria-label="More show and compilation actions"
						data-testid="compiler-more-menu-btn"
						onclick={() => {
							subnavMenuOpen = !subnavMenuOpen;
							openCueMenuKey = null;
						}}
						title="More show & compilation actions"
					>
						<StudioIcon name="more" size={15} />
					</button>
					{#if subnavMenuOpen}
						<div class="dropdown-menu wide" role="menu">
							<button
								type="button"
								class="dropdown-item"
								role="menuitem"
								disabled={reviewOnly}
								onclick={() => {
									subnavMenuOpen = false;
									modal = { kind: 'create' };
								}}
							>
								<span>+ New Compilation</span>
							</button>
							<button
								type="button"
								class="dropdown-item"
								role="menuitem"
								disabled={comps.length === 0}
								onclick={() => {
									subnavMenuOpen = false;
									modal = { kind: 'render', purpose: 'review' };
								}}
							>
								<span>Render Review Preview</span>
							</button>
							<button
								type="button"
								class="dropdown-item"
								role="menuitem"
								onclick={() => {
									subnavMenuOpen = false;
									void openQueueModal();
								}}
							>
								<span>Render Queue</span>
							</button>
							<button
								type="button"
								class="dropdown-item"
								role="menuitem"
								onclick={() => {
									subnavMenuOpen = false;
									void openAuditModal();
								}}
							>
								<span>Night Advisory Report</span>
							</button>
							<button
								type="button"
								class="dropdown-item"
								role="menuitem"
								data-oaei-target="compiler-signal-btn"
								disabled={syncingSignal || !activeComp}
								onclick={() => {
									subnavMenuOpen = false;
									void openSignalMagazineForActiveShow();
								}}
							>
								<span>{syncingSignal ? 'Syncing SIGNAL…' : 'Sync to SIGNAL Magazine'}</span>
							</button>
							<button
								type="button"
								class="dropdown-item"
								role="menuitem"
								onclick={() => {
									subnavMenuOpen = false;
									void loadBroadcastState(true);
								}}
							>
								<span>Refresh Broadcast Status</span>
							</button>
							{#if activeComp}
								<div class="dropdown-divider"></div>
								{#if programmeTotalSeconds < activeTargetSeconds * 0.85}
									<button
										type="button"
										class="dropdown-item"
										role="menuitem"
										disabled={reviewOnly || autoBuilding || catalogItems.length === 0}
										onclick={() => {
											subnavMenuOpen = false;
											void handleAutoBuildWeeklyDraft();
										}}
									>
										<span>{autoBuilding ? 'Filling…' : `Auto-fill to ${activeTargetMinutes}m`}</span
										>
									</button>
								{/if}
								<button
									type="button"
									class="dropdown-item"
									role="menuitem"
									disabled={reviewOnly || rotatingBumpers || activeItems.length === 0}
									onclick={() => {
										subnavMenuOpen = false;
										void refreshPreviewPlan(activeComp, true);
									}}
								>
									<span>{rotatingBumpers ? 'Rotating…' : 'Rotate bumpers'}</span>
								</button>
								<button
									type="button"
									class="dropdown-item"
									role="menuitem"
									disabled={reviewOnly || analyzingPacing || activeItems.length < 2}
									onclick={() => {
										subnavMenuOpen = false;
										void handleSuggestPacing();
									}}
								>
									<span>{analyzingPacing ? 'Analyzing pacing…' : 'Suggest transition pacing'}</span>
								</button>
								<div class="dropdown-field">
									<label for="comp-default-pacing">Default transition</label>
									<select
										id="comp-default-pacing"
										class="transition-default-select"
										disabled={reviewOnly}
										value={activeComp.defaultTransitionTemplate ?? 'standard_broadcast'}
										onchange={(e) =>
											setDefaultTransitionTemplate(
												e.currentTarget.value as BroadcastTransitionTemplateId
											)}
									>
										{#each BROADCAST_TRANSITION_TEMPLATES as tpl (tpl.id)}
											<option value={tpl.id}>{tpl.label}</option>
										{/each}
									</select>
								</div>
								<div class="dropdown-divider"></div>
								<button
									type="button"
									class="dropdown-item"
									role="menuitem"
									disabled={!activeSummary?.planned}
									onclick={() => {
										subnavMenuOpen = false;
										void openPlaylistModal(activeComp.id, false);
									}}
								>
									<span>Showrunner track list</span>
								</button>
								{#if activeSummary?.plan?.digest}
									<button
										type="button"
										class="dropdown-item"
										role="menuitem"
										onclick={() => {
											subnavMenuOpen = false;
											void copyRenderPlanJson();
										}}
									>
										<span>Copy Plan #{activeSummary.plan.digest.slice(0, 8)}</span>
									</button>
								{/if}
								{#if activeSummary?.matchesRender && activeSummary?.broadcastMaster?.profileCurrent}
									{#if onNavigateStation}
										<button
											type="button"
											class="dropdown-item"
											role="menuitem"
											onclick={() => {
												subnavMenuOpen = false;
												onNavigateStation('master', { tab: 'final-review' });
											}}
										>
											<span>Open Final Review →</span>
										</button>
									{/if}
									<button
										type="button"
										class="dropdown-item"
										role="menuitem"
										disabled={busy || dirtyIds.has(activeComp.id)}
										onclick={() => {
											subnavMenuOpen = false;
											void handlePrepareDelivery(activeComp.id);
										}}
									>
										<span>Prepare local delivery package</span>
									</button>
								{/if}
							{/if}
						</div>
					{/if}
				</div>
			{/if}
		{/snippet}
	</WorkspaceHeader>

	{#if statusBar}
		<div
			class="status-banner sc-status-banner"
			class:ok={statusTone === 'ok'}
			class:warn={statusTone === 'warn'}
			class:error={statusTone === 'error'}
			role={statusTone === 'error' ? 'alert' : 'status'}
		>
			<span>{statusBar}</span>
			<button
				type="button"
				class="status-dismiss"
				aria-label="Dismiss status message"
				onclick={() => (statusBar = '')}
			>
				×
			</button>
		</div>
	{/if}
	{#if externalRevisionNotice !== null}
		<div class="external-sync-banner" role="status">
			<span>
				External update r{externalRevisionNotice} arrived while you have unsaved edits. Your local changes
				are preserved.
			</span>
			<button
				type="button"
				class="btn-mini"
				onclick={() => {
					externalRevisionNotice = null;
					dirtyIds = new Set();
					saveSessionDrafts([]);
					void loadAll();
				}}
			>
				Reload latest
			</button>
		</div>
	{/if}

	{#if subView === 'builder'}
		<div class="subview-body">
			<CompilationBuilderStudio
				{comps}
				onStatus={(msg, tone) => setStatus(msg, tone === 'err' ? 'error' : (tone ?? 'info'))}
				onMaterialized={(compId) => {
					void loadAll().then(() => {
						activeCompId = compId;
						subView = 'order';
						onNavigateStation?.('compiler', { tab: 'order' });
					});
				}}
			/>
		</div>
	{:else if subView === 'bumper'}
		<div class="subview-body">
			<StudioWorkspace
				embedded={true}
				onBumperRegistered={(info) => {
					setStatus(
						`Registered AI bumper “${info.title}” — refreshing Show Compiler catalog…`,
						'ok'
					);
					void loadAll();
				}}
			/>
		</div>
	{:else if subView === 'review'}
		<div class="subview-body review-host">
			<ReviewQueue embedded={true} />
		</div>
	{:else if loading}
		<div class="empty-state" role="status">Loading show compiler…</div>
	{:else if loadErrorKind === 'storage'}
		<div class="empty-state" role="status" aria-live="polite">
			<h2>Reconnecting to {storageRecoveryLabel ?? 'working storage'}…</h2>
			<p>{loadError || 'Waiting for storage to respond — Show Compiler will load automatically.'}</p>
			<div class="empty-actions">
				<button type="button" class="btn-ghost" onclick={() => void loadAll()}>Retry now</button>
			</div>
		</div>
	{:else if loadError}
		<div class="empty-state">
			<h2>Choose a workspace for your drafts</h2>
			<p>{loadError}</p>
			{#if resolvedOut}
				<p class="hint">Active drafts path: <code>{resolvedOut}</code></p>
			{/if}
			<p class="hint">
				Sync downloaded videos or start a blank show. To change where files are stored, open
				Settings → Storage &amp; NAS.
			</p>
			<div class="empty-actions">
				<button
					type="button"
					class="btn-primary"
					disabled={syncingLocal}
					onclick={() => void handleSyncLocalMedia()}
				>
					{syncingLocal ? 'Syncing local videos…' : 'Sync downloaded & branded videos'}
				</button>
				<button
					type="button"
					class="btn-ghost"
					disabled={initializing}
					onclick={() => void handleInitWorkspace()}
				>
					{initializing ? 'Initializing…' : 'Initialize empty show workspace'}
				</button>
				<button type="button" class="btn-ghost" onclick={() => void loadAll()}>Retry</button>
			</div>
		</div>
	{:else}
		{#if comps.length > 0 && nightStripOpen}
			<section
				class="night-lineup-bar"
				aria-label="Night lineup compilations"
				data-oaei-target="compiler-night-lineup"
			>
				<div class="night-lineup-head">
					<div class="night-summary-pills">
						<strong>Night Lineup</strong>
						<span class="chip tabular">{comps.length} show{comps.length === 1 ? '' : 's'}</span>
						<span class="chip tabular">{formatDuration(nightOverview.totalRuntimeSec)} total</span>
						<span class="chip ok tabular">
							{nightOverview.uniqueScheduledClips}/{nightOverview.totalCatalogClips} videos
						</span>
						{#if nightOverview.duplicateCount > 0}
							<span class="chip warn tabular"
								>{nightOverview.duplicateCount} dup{nightOverview.duplicateCount === 1
									? ''
									: 's'}</span
							>
						{:else}
							<span class="chip ok">0 duplicates</span>
						{/if}
					</div>
					<div class="night-head-actions">
						<button
							type="button"
							class="btn-icon-ghost"
							onclick={() => void loadBroadcastState(true)}
							title="Refresh Showrunner playlist registration & HLS transcode status"
						>
							<StudioIcon name="refresh" size={13} />
							Refresh
						</button>
						<button
							type="button"
							class="btn-icon-ghost"
							onclick={() => studioLayout.patchCompiler({ nightOpen: false })}
							title="Hide Night Lineup (⇧N)"
						>
							<StudioIcon name="close" size={13} />
						</button>
					</div>
				</div>
				<div class="night-cards-scroll">
					{#each nightOverview.cards as card, idx (card.comp.id)}
						<div class="night-card" class:active={activeComp?.id === card.comp.id}>
							<button
								type="button"
								class="night-card-select"
								onclick={() => {
									activeCompId = card.comp.id;
									playerIndex = 0;
									auditionItem = null;
								}}
							>
								<div class="night-card-top">
									<span class="night-order-num">#{card.order}</span>
									<strong class="night-card-title" title={card.comp.title || card.comp.name}>
										{card.comp.title || card.comp.name}
									</strong>
								</div>
								<div class="night-card-meta">
									<span>{formatDuration(card.runtimeSec)} / {card.targetMinutes}m</span>
									<span>· {card.clipCount}v / {card.bumperCount}b</span>
									{#if card.avgBpm}<span>· {card.avgBpm} BPM</span>{/if}
								</div>
								<div class="night-card-badges">
									<span class="mini-badge muted">{card.energyLabel}</span>
									<span class="mini-badge {card.stageTone}">
										{card.stageLabel}
									</span>
								</div>
							</button>
							{#if !reviewOnly}
								<div class="night-card-controls">
									<button
										type="button"
										class="btn-mini"
										disabled={busy || idx === 0}
										onclick={() => void handleReorderCompilation(card.comp.id, -1)}
										title="Move earlier in the night"
									>
										←
									</button>
									<button
										type="button"
										class="btn-mini"
										disabled={busy || idx === nightOverview.cards.length - 1}
										onclick={() => void handleReorderCompilation(card.comp.id, 1)}
										title="Move later in the night"
									>
										→
									</button>
									<button
										type="button"
										class="btn-mini"
										disabled={busy}
										onclick={() => void handleDeleteCompilation(card.comp.id)}
										title="Delete this draft compilation"
									>
										×
									</button>
								</div>
							{/if}
						</div>
					{/each}
				</div>
			</section>
		{/if}
		<div
			class="compiler-grid"
			class:catalog-collapsed={!catalogOpen}
			style:--catalog-col-width={`${studioLayout.compiler.catalogWidth}px`}
		>
			<!-- Left column: Preview player + Active compilation running order -->
			<section class="order-pane">
				{#if comps.length === 0 && !auditionItem}
					<div class="guided-empty-card">
						{#if catalogItems.length === 0}
							<div class="guided-head">
								<h2>Build your first running order</h2>
								<p class="hint">
									Connect your Showrunner or sync downloaded videos to fill the library. Start a
									blank compilation to plan the order first.
								</p>
							</div>
							<div class="empty-actions">
								{#if onOpenConnect && !showrunnerBaseUrl}
									<button type="button" class="btn-primary" onclick={() => onOpenConnect()}>
										Connect Showrunner
									</button>
								{/if}
								{#if onNavigateStation}
									<button
										type="button"
										class={onOpenConnect && !showrunnerBaseUrl ? 'btn-ghost' : 'btn-primary'}
										onclick={() => onNavigateStation('settings', { tab: 'storage' })}
									>
										Configure Storage
									</button>
								{/if}
								<button
									type="button"
									class="btn-ghost"
									disabled={syncingLocal}
									onclick={() => void handleSyncLocalMedia()}
								>
									{syncingLocal ? 'Syncing…' : 'Sync local intake'}
								</button>
								<button
									type="button"
									class="btn-ghost"
									disabled={reviewOnly}
									onclick={() => (modal = { kind: 'create' })}
								>
									+ New compilation
								</button>
							</div>
						{:else}
							<div class="guided-head">
								<h2>Start your first compilation</h2>
								<p class="hint">
									Preview any of the <strong>{catalogItems.length}</strong> items in the library, or start
									a compilation to arrange clips.
								</p>
							</div>
							<div class="empty-actions">
								<button
									type="button"
									class="btn-primary"
									disabled={reviewOnly || autoBuilding || catalogItems.length === 0}
									onclick={() => void handleAutoBuildWeeklyDraft()}
								>
									{autoBuilding ? 'Building draft…' : 'Auto-build weekly show'}
								</button>
								<button
									type="button"
									class="btn-ghost"
									disabled={reviewOnly}
									onclick={() => (modal = { kind: 'create' })}
								>
									+ New compilation
								</button>
								<button
									type="button"
									class="btn-ghost"
									disabled={syncingLocal}
									onclick={() => void handleSyncLocalMedia()}
								>
									{syncingLocal ? 'Syncing…' : 'Sync local intake'}
								</button>
							</div>
						{/if}
					</div>
				{:else}
					<div
						class="player-card"
						class:mini={previewCollapsed}
						class:expanded={previewExpanded}
						style:--monitor-max-h={`${studioLayout.compiler.monitorHeight}px`}
						data-oaei-target="compiler-video-monitor"
					>
						{#if previewCollapsed}
							<!-- 34px single-line Mini Transport Bar -->
							<div class="player-mini-bar" data-testid="compiler-player-mini">
								<div class="mini-transport">
									<button
										type="button"
										class="btn-icon-ghost"
										disabled={Boolean(auditionItem) || activeChapterIndex <= 0}
										onclick={() => stepPlayback(-1)}
										title="Previous cue (←)"
										aria-label="Previous cue"
									>
										<StudioIcon name="back" size={13} />
									</button>
									<button
										type="button"
										class="btn-icon-ghost mini-play-btn"
										disabled={!activePlayerUrl}
										onclick={() => {
											if (!videoEl) {
												ensureMonitorVisible();
												pendingAutoplay = true;
												return;
											}
											if (videoEl.paused) triggerVideoPlay();
											else videoEl.pause();
										}}
										title="Play or pause (Space)"
										aria-label={isPlaying ? 'Pause' : 'Play'}
									>
										<StudioIcon name={isPlaying ? 'pause' : 'play'} size={13} />
									</button>
									<button
										type="button"
										class="btn-icon-ghost"
										disabled={Boolean(auditionItem) ||
											activeChapterIndex < 0 ||
											activeChapterIndex + 1 >= activeItems.length}
										onclick={() => stepPlayback(1)}
										title="Next cue (→)"
										aria-label="Next cue"
									>
										<StudioIcon name="forward" size={13} />
									</button>
								</div>
								<span class="mini-caption" title={activeCueLabel}>{activeCueLabel}</span>
								<div class="mini-right">
									<span class="prog-clock">
										{formatDuration(programmeElapsedSeconds)} / {formatDuration(
											programmeTotalSeconds
										)}
									</span>
									{#if activeComp}
										<button
											type="button"
											class="btn-icon-ghost"
											onclick={openPopoutPlayer}
											title="Open full-window QC player"
										>
											Pop out
										</button>
									{/if}
									<button
										type="button"
										class="btn-mini"
										data-testid="compiler-player-expand"
										onclick={() => studioLayout.patchCompiler({ monitorMode: 'standard' })}
										title="Expand preview monitor (V)"
									>
										Show Monitor
									</button>
								</div>
							</div>
						{:else}
							<div class="player-bar">
								<div class="source-tabs" role="tablist" aria-label="Preview source">
									<button
										type="button"
										role="tab"
										aria-selected={playerSource === 'playlist' && !auditionItem}
										class:active={playerSource === 'playlist' && !auditionItem}
										onclick={() => {
											auditionItem = null;
											playerSource = 'playlist';
										}}
									>
										Order
									</button>
									{#if activeSummary?.reviewRender}
										<button
											type="button"
											role="tab"
											aria-selected={playerSource === 'review' && !auditionItem}
											class:active={playerSource === 'review' && !auditionItem}
											onclick={() => {
												auditionItem = null;
												playerSource = 'review';
											}}
										>
											Review
										</button>
									{/if}
									{#if activeSummary?.rendered}
										<button
											type="button"
											role="tab"
											aria-selected={playerSource === 'rendered' && !auditionItem}
											class:active={playerSource === 'rendered' && !auditionItem}
											onclick={() => {
												auditionItem = null;
												playerSource = 'rendered';
											}}
										>
											Render
										</button>
									{/if}
								</div>
								<div class="transport">
									{#if auditionItem}
										<button type="button" class="btn-warn" onclick={returnFromAudition}>
											Back to order
										</button>
									{/if}
									<button
										type="button"
										class="btn-icon-ghost"
										disabled={Boolean(auditionItem) || activeChapterIndex <= 0}
										onclick={() => stepPlayback(-1)}
										title="Previous cue (←)"
										aria-label="Previous cue"
									>
										<StudioIcon name="back" size={13} />
									</button>
									<button
										type="button"
										class="btn-icon-ghost"
										disabled={!activePlayerUrl}
										onclick={() => {
											if (!videoEl) return;
											if (videoEl.paused) triggerVideoPlay();
											else videoEl.pause();
										}}
										title="Play or pause (Space)"
										aria-label={isPlaying ? 'Pause' : 'Play'}
									>
										<StudioIcon name={isPlaying ? 'pause' : 'play'} size={13} />
									</button>
									<button
										type="button"
										class="btn-icon-ghost"
										disabled={Boolean(auditionItem) ||
											activeChapterIndex < 0 ||
											activeChapterIndex + 1 >= activeItems.length}
										onclick={() => stepPlayback(1)}
										title="Next cue (→)"
										aria-label="Next cue"
									>
										<StudioIcon name="forward" size={13} />
									</button>
									<button
										type="button"
										class="btn-icon-ghost"
										onclick={() => {
											playerMuted = !playerMuted;
											if (videoEl) videoEl.muted = playerMuted;
										}}
										title={playerMuted ? 'Unmute preview' : 'Mute preview'}
									>
										{playerMuted ? 'Unmute' : 'Mute'}
									</button>
									<span class="bar-sep" aria-hidden="true"></span>
									<button
										type="button"
										class="btn-icon-ghost"
										class:active-pill={showSafeGuides}
										aria-pressed={showSafeGuides}
										onclick={() => (showSafeGuides = !showSafeGuides)}
										title="Toggle Action (90%) and Title (80%) broadcast safe-area guides"
									>
										Safe
									</button>
									<button
										type="button"
										class="btn-icon-ghost"
										class:active-pill={showShortsGuide}
										aria-pressed={showShortsGuide}
										onclick={() => (showShortsGuide = !showShortsGuide)}
										title="Toggle 9:16 vertical Shorts/Reels crop guide"
									>
										9:16
									</button>
									<button
										type="button"
										class="btn-icon-ghost"
										class:active-pill={showTimelineScrubber}
										aria-pressed={showTimelineScrubber}
										onclick={() =>
											studioLayout.patchCompiler({ scrubberOpen: !showTimelineScrubber })}
										title="Toggle horizontal programme timeline scrubber (T)"
									>
										Timeline
									</button>
									{#if activeComp}
										<button
											type="button"
											class="btn-icon-ghost"
											onclick={openPopoutPlayer}
											title="Open full-window QC player"
										>
											Pop out
										</button>
									{/if}
									<button
										type="button"
										class="btn-icon-ghost"
										onclick={() => studioLayout.cycleMonitorMode()}
										title="Cycle monitor size: Mini / Standard / Theater (V)"
									>
										{previewExpanded ? 'Standard' : 'Theater'}
									</button>
									<button
										type="button"
										class="btn-icon-ghost"
										data-testid="compiler-player-collapse"
										onclick={() => studioLayout.patchCompiler({ monitorMode: 'mini' })}
										title="Collapse to mini transport bar (⇧V)"
									>
										Hide
									</button>
								</div>
							</div>
							{#if activePlayerUrl}
								{@const fallbackMediaDuration =
									auditionItem?.durationSeconds ??
									(playerSource === 'playlist'
										? catalogById.get(activeItems[playerIndex]?.id ?? '')?.durationSeconds
										: programmeTotalSeconds) ??
									0}
								{@const effectiveMediaDuration =
									playerDuration > 0 ? playerDuration : fallbackMediaDuration}
								<div class="video-stage">
									<!-- svelte-ignore a11y_click_events_have_key_events -->
									<!-- svelte-ignore a11y_no_static_element_interactions -->
									<div
										class="video-frame-box"
										onpointerenter={() => (videoStageHovered = true)}
										onpointerleave={() => (videoStageHovered = false)}
										onclick={() => {
											if (!videoEl) return;
											if (videoEl.paused) triggerVideoPlay();
											else videoEl.pause();
										}}
									>
										{#key activePlayerSrc}
											<video
												bind:this={videoEl}
												use:releaseMediaOnDestroy
												src={activePlayerSrc}
												muted={playerMuted}
												autoplay={pendingAutoplay}
												playsinline
												preload="auto"
												onloadedmetadata={handleVideoLoadedMetadata}
												oncanplay={() => {
													if (pendingAutoplay && videoEl && videoEl.paused) {
														pendingAutoplay = false;
														triggerVideoPlay();
													}
												}}
												ondurationchange={() => {
													if (
														videoEl &&
														Number.isFinite(videoEl.duration) &&
														videoEl.duration > 0
													) {
														playerDuration = videoEl.duration;
													}
												}}
												onplay={() => {
													isPlaying = true;
													pendingAutoplay = false;
												}}
												onpause={() => (isPlaying = false)}
												ontimeupdate={() => {
													if (!videoEl) return;
													const nextTime = videoEl.currentTime;
													playerCurrentTime = nextTime;
													const bucket = Math.floor(nextTime / 2);
													if (bucket !== lastTelemetryTimeBucket && activePlayerUrl) {
														lastTelemetryTimeBucket = bucket;
														const dur =
															Number.isFinite(videoEl.duration) && videoEl.duration > 0
																? videoEl.duration
																: programmeTotalSeconds;
														publishOperatorContext({
															player: {
																currentTime: Math.round(nextTime * 10) / 10,
																duration: dur,
																isPlaying,
																muted: playerMuted,
																variant: 'branded'
															}
														});
													}
												}}
												onvolumechange={() => {
													if (videoEl) playerMuted = videoEl.muted;
												}}
												onended={handleVideoEnded}
												onerror={() => void handleVideoError(activePlayerUrl)}
											></video>
										{/key}
										{#if showSafeGuides}
											<div class="sc-safe-action" aria-hidden="true"></div>
											<div class="sc-safe-title" aria-hidden="true"></div>
										{/if}
										{#if showShortsGuide}
											<div class="sc-safe-vertical" aria-hidden="true"></div>
										{/if}
										<VideoScrubOverlay
											currentTime={playerCurrentTime}
											duration={effectiveMediaDuration}
											hoverText={activeCueLabel}
											stageHovered={videoStageHovered}
											onSeek={(sec) => {
												if (!videoEl) return;
												videoEl.currentTime = sec;
												playerCurrentTime = sec;
											}}
										/>
									</div>
								</div>
								{#if videoError}
									<div class="video-offline-note" role="status">
										<span class="video-offline-text">{videoError}</span>
										<div class="video-offline-actions">
											{#if videoErrorReason === 'auth' && onOpenConnect}
												<button
													type="button"
													class="video-offline-btn"
													onclick={() => onOpenConnect()}
												>
													Reconnect Showrunner
												</button>
											{:else if videoErrorReason === 'storage' && onNavigateStation}
												<button
													type="button"
													class="video-offline-btn"
													onclick={() => onNavigateStation('settings', { tab: 'storage' })}
												>
													Open Storage
												</button>
											{/if}
											{#if playerSource !== 'rendered' && !videoRepairing && videoErrorReason !== 'storage'}
												<button
													type="button"
													class="video-offline-btn"
													onclick={() => void repairAndRetryCurrentVideo(true)}
												>
													Retry &amp; repair
												</button>
											{/if}
										</div>
									</div>
								{/if}
							{:else}
								<div class="video-empty">
									Drag videos from Library or click <strong>+ Add cue</strong> to preview playback.
								</div>
							{/if}
							{#if showTimelineScrubber && activeItems.length > 0 && programmeTotalSeconds > 0}
								<div class="sc-timeline-scrubber" aria-label="Programme timeline scrubber">
									<TimelineRulerHeader
										currentTime={programmeElapsedSeconds}
										duration={programmeTotalSeconds}
										fps={activeSummary?.plan?.fps ?? 30}
										formatTime={formatDuration}
										onSeek={seekProgrammeTime}
										playheadExtent={36}
										label="Programme timeline"
									/>
									<div class="sc-timeline-blocks">
										{#each activeItems as cue, cueIdx (`${cue.id}-${cueIdx}`)}
											{@const item = catalogById.get(cue.id)}
											{@const dur = Math.max(1, item?.durationSeconds ?? 10)}
											{@const widthPct = (dur / Math.max(1, programmeTotalSeconds)) * 100}
											<button
												type="button"
												class="sc-tl-block"
												class:bumper={cue.kind === 'bumper'}
												class:active={activeChapterIndex === cueIdx && !auditionItem}
												style={`flex: 0 0 ${widthPct.toFixed(3)}%;`}
												title={`#${cueIdx + 1} ${item?.title || item?.name || cue.id} (${formatDuration(dur)})`}
												onclick={() => {
													auditionItem = null;
													if (playerSource === 'playlist') {
														playerIndex = cueIdx;
														pendingSeekSeconds = 0;
														triggerVideoPlay();
													} else {
														const seg = activeMediaSegments[cueIdx];
														const fps = activeSummary?.plan?.fps || 30;
														if (seg && videoEl) {
															videoEl.currentTime = seg.startFrame / fps;
														}
													}
												}}
											>
												<span>{cueIdx + 1}. {item?.title || item?.name || cue.id}</span>
											</button>
										{/each}
									</div>
								</div>
							{/if}
							<div class="player-caption">
								<span class="caption-label">{activeCueLabel}</span>
								<div class="caption-right">
									<span class="kbd-hint" title="Keyboard shortcuts"
										>↑/↓ Video · ←/→ ±10s · ⇧←/→ Intro/Outro · Space Play</span
									>
									<span class="prog-clock" title="Cumulative programme time">
										{formatDuration(programmeElapsedSeconds)} / {formatDuration(
											programmeTotalSeconds
										)}
									</span>
									{#if activeSummary?.broadcastMaster}
										<span class="lufs-readout">
											{activeSummary.broadcastMaster.integratedLufs.toFixed(1)} LUFS
										</span>
									{/if}
								</div>
							</div>
							<div
								class="monitor-resize-handle"
								role="separator"
								aria-orientation="horizontal"
								aria-label="Drag to resize preview monitor height"
								title="Drag to resize monitor height (double-click to reset)"
								onpointerdown={startMonitorResize}
								ondblclick={() =>
									studioLayout.patchCompiler({
										monitorHeight: DEFAULT_STUDIO_MONITOR_HEIGHT,
										monitorMode: 'standard'
									})}
							></div>
						{/if}
					</div>
				{/if}

				{#if activeComp}
					<div class="comp-card">
						<header class="comp-head">
							<div class="comp-title-row">
								<input
									class="comp-title-input"
									type="text"
									maxlength="200"
									disabled={reviewOnly}
									value={activeComp.title || activeComp.name}
									oninput={(e) => {
										const nextTitle = e.currentTarget.value;
										mutateActiveComp(
											(draft) => ({
												...draft,
												title: nextTitle,
												name: draft.name || nextTitle.trim()
											}),
											{ skipPreview: true }
										);
									}}
									onblur={() => void flushSave()}
									aria-label="Compilation title"
								/>
								<div
									class="duration-meter"
									title={`Programme runtime ${formatDuration(programmeTotalSeconds)} toward ${activeTargetMinutes}:00 broadcast target`}
								>
									<div class="meter-head-row">
										<span class="meter-label"
											>{formatDuration(programmeTotalSeconds)} / {activeTargetMinutes}:00</span
										>
										{#if !reviewOnly}
											<select
												class="target-min-select"
												aria-label="Target runtime minutes"
												value={activeTargetMinutes}
												onchange={(e) => setActiveTargetMinutes(Number(e.currentTarget.value))}
											>
												<option value={30}>30m</option>
												<option value={45}>45m</option>
												<option value={60}>60m</option>
											</select>
										{/if}
									</div>
									<div class="meter-track">
										<div
											class="meter-fill"
											class:target={durationMeterState === 'target'}
											class:over={durationMeterState === 'over'}
											style={`width: ${durationMeterPct}%`}
										></div>
									</div>
								</div>
								<div class="comp-quick-actions">
									{#if activeSummary?.matchesRender && activeSummary?.broadcastMaster?.profileCurrent}
										<button
											type="button"
											class="btn-primary"
											disabled={busy || dirtyIds.has(activeComp.id)}
											onclick={() => void openPlaylistModal(activeComp.id, true)}
											title="Register playlist, upload mastered wheel to RIC/Showrunner, encode HLS, and send to broadcaster"
										>
											Publish
										</button>
									{/if}
								</div>
							</div>
							<div class="comp-inline-meta">
								<div class="comp-meta-left">
									<span class="mono-id meta-subtle">{activeComp.id}</span>
									<span class="meta-subtle tabular">
										{activeItems.filter((i) => i.kind === 'clip').length} videos · {activeItems.filter(
											(i) => i.kind === 'bumper'
										).length} bumpers
									</span>
									{#if activeSummary?.renderJob?.status === 'running'}
										<span class="chip info">Rendering…</span>
									{:else if dirtyIds.size > 0 && dirtyIds.has(activeComp.id)}
										<span class="chip info" role="status">Saving…</span>
									{:else if activePubCurrent && activePub?.phase === 'published_to_broadcaster'}
										<span class="chip signal">On Broadcaster</span>
									{:else if activePubCurrent && activePub?.phase === 'failed'}
										<span class="chip danger">Publish failed</span>
									{:else if activePubCurrent && activePub?.phase === 'encoding_hls'}
										<span class="chip info tabular">HLS {activePub.hlsPercent ?? 0}%</span>
									{:else if activePubCurrent && activePub?.phase === 'uploading_wheel'}
										<span class="chip info tabular">Uploading {activePub.percent}%</span>
									{:else if activePubCurrent && activePub?.phase === 'ready_for_broadcast' && activePub.channelAttachStatus === 'failed'}
										<span
											class={activePub.channelAttachRetryable ? 'chip warn' : 'chip danger'}
											title={activePub.error ?? 'Channel attach failed'}
										>
											{activePub.channelAttachRetryable
												? 'Reconciling attach…'
												: activePub.channelAttachRemoteState === 'published-never-aired'
													? 'Awaiting receipt'
													: 'Attach failed'}
										</span>
										<button
											type="button"
											class="btn-mini"
											disabled={busy}
											onclick={() => {
												const chId = activePub.channelId || defaultChannelId;
												if (chId) {
													void handleAttachChannel(
														activeComp.id,
														chId,
														activePub.channelName ||
															broadcastChannels.find((c) => c.id === chId)?.name ||
															null
													);
												} else {
													void openPlaylistModal(activeComp.id, true);
												}
											}}
											title="Reconcile with Showrunner /airings and retry channel attachment without re-uploading"
										>
											Reconcile &amp; Retry Attach
										</button>
									{:else if activePubCurrent && activePub?.phase === 'ready_for_broadcast'}
										<span class="chip ok">HLS Ready</span>
									{:else if activeSummary?.broadcastMaster?.profileCurrent && activeSummary?.matchesRender}
										<span class="chip ok">Master ready</span>
									{:else if activeSummary?.matchesRender}
										<span class="chip ok">Rendered</span>
									{:else}
										<span class="chip">Draft</span>
									{/if}
									{#if activeShowAnalytics}
										<button
											type="button"
											class="chip clickable-chip"
											class:warn={activeShowAnalytics.openAdvisoryCount > 0}
											class:ok={activeShowAnalytics.openAdvisoryCount === 0}
											data-oaei-target="compiler-insights-btn"
											onclick={() => {
												const nextExp = !insightsExpanded;
												insightsExpanded = nextExp;
												if (nextExp && !studioLayout.compiler.insightsVisible) {
													studioLayout.patchCompiler({ insightsVisible: true });
												}
											}}
											title="Toggle Compilation Intelligence & Pacing Insights (I)"
										>
											{activeShowAnalytics.openAdvisoryCount > 0
												? `${activeShowAnalytics.openAdvisoryCount} note${activeShowAnalytics.openAdvisoryCount === 1 ? '' : 's'}`
												: 'Balanced ✓'}
										</button>
									{/if}
								</div>

								<div class="comp-layout-controls" aria-label="Running order layout options">
									{#if orderView === 'strip'}
										<div class="timeline-zoom-cluster" aria-label="Timeline zoom">
											<button
												type="button"
												class="zoom-step-btn"
												disabled={timelineZoom <= MIN_TIMELINE_ZOOM}
												onclick={() =>
													studioLayout.patchCompiler({ timelineZoom: timelineZoom - 0.2 })}
												aria-label="Zoom out timeline"
												title="Zoom out timeline"
											>
												<StudioIcon name="minus" size={11} />
											</button>
											<input
												class="timeline-zoom-slider"
												type="range"
												min={MIN_TIMELINE_ZOOM}
												max={MAX_TIMELINE_ZOOM}
												step="0.05"
												value={timelineZoom}
												aria-label="Timeline zoom level"
												oninput={(e) =>
													studioLayout.patchCompiler({
														timelineZoom: Number(e.currentTarget.value)
													})}
											/>
											<button
												type="button"
												class="zoom-pct-btn"
												onclick={() =>
													studioLayout.patchCompiler({ timelineZoom: DEFAULT_TIMELINE_ZOOM })}
												title="Reset timeline zoom to 100%"
											>
												{Math.round(timelineZoom * 100)}%
											</button>
											<button
												type="button"
												class="zoom-step-btn"
												disabled={timelineZoom >= MAX_TIMELINE_ZOOM}
												onclick={() =>
													studioLayout.patchCompiler({ timelineZoom: timelineZoom + 0.2 })}
												aria-label="Zoom in timeline"
												title="Zoom in timeline"
											>
												<StudioIcon name="plus" size={11} />
											</button>
										</div>
									{/if}

									<div class="order-view-switch" role="group" aria-label="Running order layout">
										<button
											type="button"
											class="view-switch-btn"
											class:active={orderView === 'list'}
											aria-pressed={orderView === 'list'}
											data-testid="compiler-layout-list"
											onclick={() => studioLayout.patchCompiler({ orderView: 'list' })}
											title="Vertical cue list"
										>
											<StudioIcon name="list" size={12} />
											<span>List</span>
										</button>
										<button
											type="button"
											class="view-switch-btn"
											class:active={orderView === 'strip'}
											aria-pressed={orderView === 'strip'}
											data-testid="compiler-layout-strip"
											onclick={() => studioLayout.patchCompiler({ orderView: 'strip' })}
											title="Horizontal scrolling card timeline with transition cards"
										>
											<StudioIcon name="columns" size={12} />
											<span>Strip</span>
										</button>
									</div>
								</div>
							</div>
						</header>

						{#if activeComp.concept}
							{@const trace = activeComp.concept.refinementTrace}
							<div
								class="concept-ribbon"
								class:collapsed={!studioLayout.compiler.conceptExpanded}
								role="region"
								aria-label="Show concept brief"
							>
								<div class="concept-ribbon-main">
									<div class="concept-ribbon-head">
										<button
											type="button"
											class="concept-toggle-btn"
											aria-expanded={studioLayout.compiler.conceptExpanded}
											onclick={() =>
												studioLayout.patchCompiler({
													conceptExpanded: !studioLayout.compiler.conceptExpanded
												})}
										>
											<StudioIcon name="sparkles" size={12} />
											<span>{activeComp.concept.companionGroup || 'Concept Draft'}</span>
											{#if trace}
												<span class="concept-v4-pill">
													V{trace.version} · {trace.initialScore}→{trace.finalScore}
												</span>
											{/if}
											<span class="concept-chevron">
												{studioLayout.compiler.conceptExpanded ? '▴' : '▾'}
											</span>
										</button>
										{#if studioLayout.compiler.conceptExpanded && activeComp.concept.curatorialNotes}
											<span class="concept-notes">{activeComp.concept.curatorialNotes}</span>
										{/if}
									</div>
									{#if studioLayout.compiler.conceptExpanded}
										<p class="concept-brief">{activeComp.concept.brief}</p>
										{#if trace && trace.rounds.length > 0}
											<details class="concept-trace-details">
												<summary>
													Inspect 3-round review log ({trace.totalNewChallengersEvaluated} fresh challengers
													· {trace.totalClipsAnalyzed} clips deep-analyzed)
												</summary>
												<div class="concept-trace-list">
													{#each trace.rounds as r (r.round)}
														<div class="concept-trace-item">
															<strong>R{r.round} → V{r.resultingVersion}:</strong>
															<span>{r.focus} — {r.summary}</span>
														</div>
													{/each}
												</div>
											</details>
										{/if}
									{/if}
								</div>
								<div class="concept-ribbon-actions">
									{#if !reviewOnly}
										<button
											type="button"
											class="btn-icon-ghost btn-concept-pull"
											disabled={refiningCompV4 || busy}
											onclick={() => void handleRefineCompToV4(activeComp.id)}
											title="Run 3 automated rounds of deep visual/audio analysis and fresh untouched challengers to produce Version 4"
										>
											{refiningCompV4 ? 'Refining…' : trace ? 'Re-run V4' : 'Polish V4'}
										</button>
									{/if}
									{#if (activeComp.concept.remotePending?.length ?? 0) > 0}
										<button
											type="button"
											class="btn-icon-ghost btn-concept-pull"
											disabled={pullingConceptRemote}
											onclick={() => void handlePullCompRemotePending(activeComp.id)}
											title="Queue recommended remote clips for local download"
										>
											{pullingConceptRemote
												? 'Queuing…'
												: `Pull ${activeComp.concept.remotePending!.length} Gem${activeComp.concept.remotePending!.length === 1 ? '' : 's'}`}
										</button>
									{/if}
								</div>
							</div>
						{/if}

						{#if activeShowAnalytics && (studioLayout.compiler.insightsVisible || insightsExpanded)}
							<CompilationInsightsPanel
								analytics={activeShowAnalytics}
								crossShowOverlaps={nightAnalytics.crossShowOverlaps}
								expanded={insightsExpanded}
								{busy}
								onToggleExpanded={() => (insightsExpanded = !insightsExpanded)}
								onSelectCue={(idx) => {
									auditionItem = null;
									playerSource = 'playlist';
									playerIndex = idx;
									ensureMonitorVisible();
								}}
								onKeepAdvisory={(id, keep) => void handleKeepAdvisory(id, keep)}
								onAutoSeparateCue={(idx) => handleAutoSeparateCue(idx)}
								onApplyTransition={(sug) => handleApplySingleTransition(sug)}
								onApplyAllTransitions={() => handleApplyAnalyticsTransitions()}
								onAnalyzeAudio={() => void handleSuggestPacing()}
								onInspectItem={(id) => (drawerItemId = id)}
								onFilterLibrary={(q) => {
									searchQuery = q;
									librarySource = 'local';
									studioLayout.patchCompiler({ catalogOpen: true });
								}}
							/>
						{/if}

						{#if activeSummary?.refusal}
							<div class="diag-banner warn" role="status">
								<strong>Plan note ({activeSummary.refusal.code}):</strong>
								<span>{activeSummary.refusal.message}</span>
							</div>
						{/if}
						{#if (activeSummary?.technicalIssues?.length ?? 0) > 0}
							{@const hasUnreadable = activeSummary!.technicalIssues.some(
								(t) => t.code === 'render_source_not_readable' || t.code === 'source_missing'
							)}
							<div class="diag-banner warn" role="status">
								<strong>{activeSummary!.technicalIssues.length} media integrity note(s):</strong>
								<span>{activeSummary!.technicalIssues.map((t) => t.message).join(' · ')}</span>
								{#if hasUnreadable && !reviewOnly}
									<button
										type="button"
										class="btn-mini"
										onclick={removeUnreadableFromActive}
										title="Remove unreadable or offline cues from this compilation"
									>
										Remove unreadable
									</button>
								{/if}
							</div>
						{/if}

						{#if activeDeliveryPackage}
							{@const pkg = activeDeliveryPackage}
							<div class="delivery-box">
								<strong>Delivery package ready ({pkg.version.slice(0, 12)})</strong>
								<input
									type="text"
									readonly
									value={pkg.masterPath}
									onclick={(e) => e.currentTarget.select()}
									aria-label="Broadcast master path"
								/>
								<div class="delivery-links">
									<a href={pkg.playlistUrl} download>Download playlist CSV</a>
									<a href={pkg.cuesUrl} download>Download cue sheet JSON</a>
									{#if pkg.brandedLibraryUpload}
										<span class="chip ok">
											Branded library: {pkg.brandedLibraryUpload.started
												? 'Uploading'
												: (pkg.brandedLibraryUpload.reason ?? 'Checked')}
										</span>
									{:else}
										<span class="hint"
											>Ready for Showrunner upload · this action does not publish.</span
										>
									{/if}
								</div>
							</div>
						{/if}

						{#if transitionAdvice && transitionAdvice.compId === activeComp.id}
							<div class="pacing-advice-banner" role="status">
								<div class="pacing-advice-head">
									<div>
										<strong>Transition Pacing Advisor</strong>
										<span class="pacing-advice-summary">{transitionAdvice.summary}</span>
									</div>
									<div class="pacing-advice-btns">
										{#if transitionAdvice.recommendedChanges.length > 0}
											<button
												type="button"
												class="btn-primary"
												disabled={reviewOnly}
												onclick={applyAllTransitionSuggestions}
											>
												Apply {transitionAdvice.recommendedChanges.length} suggestion{transitionAdvice
													.recommendedChanges.length === 1
													? ''
													: 's'}
											</button>
										{/if}
										<button
											type="button"
											class="btn-mini"
											onclick={() => (transitionAdvice = null)}
										>
											Dismiss
										</button>
									</div>
								</div>
								{#if transitionAdvice.recommendedChanges.length > 0}
									<ul class="pacing-advice-list">
										{#each transitionAdvice.recommendedChanges.slice(0, 6) as rec (rec.index)}
											<li>
												<span class="mini-badge ok">
													#{rec.index + 1} → {getTransitionTemplate(rec.suggested.templateId).label}
												</span>
												<span>{rec.reason}</span>
											</li>
										{/each}
									</ul>
								{/if}
							</div>
						{/if}

						{#if orderView === 'strip'}
							<HorizontalCueStrip
								items={activeItems}
								{catalogById}
								{effectiveCatalogById}
								{corrections}
								segments={activeMediaSegments}
								fps={activeSummary?.plan?.fps ?? 30}
								defaultTransitionTemplate={activeComp.defaultTransitionTemplate ??
									'standard_broadcast'}
								rationaleByClipId={activeComp.concept?.rationaleByClipId}
								{activeChapterIndex}
								auditionActive={Boolean(auditionItem)}
								{playerCurrentTime}
								{reviewOnly}
								zoom={timelineZoom}
								showCueRationales={studioLayout.compiler.showCueRationales}
								{dragOverIndex}
								onSelectCue={(idx, play) => selectCueForPlayback(idx, play)}
								onOpenMetadata={(itemId) => (drawerItemId = itemId)}
								onMoveCue={(idx, delta) => moveCue(idx, delta)}
								onRemoveCue={(idx) => removeCue(idx)}
								onCycleBumperRole={(idx) => cycleBumperRole(idx)}
								onUpdateBoundaryTransition={(idx, nextSpec) =>
									setBoundaryTransitionSpec(idx, nextSpec)}
								onApplyTransitionToAll={(nextSpec) => applyBoundaryTransitionToAll(nextSpec)}
								onZoomChange={(nextZoom) => studioLayout.patchCompiler({ timelineZoom: nextZoom })}
								onDragStartCue={(idx) => (dragPayload = { kind: 'cue', cueIndex: idx })}
								onDragOverTarget={(target) => (dragOverIndex = target)}
								onDropOnTarget={(target) => void handleDropOnTimeline(target)}
								onDragEnd={() => {
									dragPayload = null;
									dragOverIndex = null;
								}}
								onOpenAddPicker={() => {
									pickerQuery = '';
									pickerTarget = { compId: activeComp.id, index: null, cueKind: 'clip' };
								}}
							/>
						{:else}
							<ol class="cue-list" data-oaei-target="compiler-running-order">
								{#each activeItems as cue, index (`${cue.id}-${index}`)}
									{@const rawItem = catalogById.get(cue.id)}
									{@const item = rawItem
										? (effectiveCatalogById.get(rawItem.id) ?? rawItem)
										: undefined}
									{@const corr = corrections.entries[cue.id]}
									{@const seg = activeMediaSegments[index]}
									{@const gaps = rawItem ? missingMetadataFields(rawItem, corr) : []}
									{@const safety = (item?.safetyStatus ?? item?.safety ?? 'unknown').toLowerCase()}
									{@const repeatArtist = isBackToBackCreator(index)}
									{@const cueKey = `${cue.id}-${index}`}
									{@const isExpanded = expandedCueKey === cueKey}
									<li
										class="cue-row-wrap"
										class:is-bumper={cue.kind === 'bumper'}
										class:active={!auditionItem && activeChapterIndex === index}
										class:drag-over={dragOverIndex === index}
										class:is-dragging={dragPayload?.kind === 'cue' &&
											dragPayload.cueIndex === index}
										data-oaei-target="compiler-cue-row"
										data-oaei-item-id={cue.id}
										draggable={!reviewOnly}
										ondragstart={() => (dragPayload = { kind: 'cue', cueIndex: index })}
										ondragover={(e) => {
											e.preventDefault();
											dragOverIndex = index;
										}}
										ondragleave={(e) => {
											if (
												!e.currentTarget.contains(e.relatedTarget as Node | null) &&
												dragOverIndex === index
											) {
												dragOverIndex = null;
											}
										}}
										ondrop={(e) => {
											e.preventDefault();
											void handleDropOnTimeline(index);
										}}
										ondragend={() => {
											dragPayload = null;
											dragOverIndex = null;
										}}
									>
										<div
											class="cue-row"
											class:review-only={reviewOnly}
											class:menu-open={openCueMenuKey === cueKey}
											role="presentation"
											onclick={(e) => {
												const el = e.target instanceof Element ? e.target : null;
												if (el?.closest('.cue-buttons, .role-pill, button, select, input')) return;
												selectCueForPlayback(index, true);
											}}
											ondblclick={(e) => {
												const el = e.target instanceof Element ? e.target : null;
												if (el?.closest('.cue-buttons, .role-pill, button, select, input')) return;
												e.preventDefault();
												e.stopPropagation();
												drawerItemId = cue.id;
											}}
											oncontextmenu={(e) => {
												e.preventDefault();
												e.stopPropagation();
												drawerItemId = cue.id;
											}}
										>
											{#if !reviewOnly}<span class="drag-handle" aria-hidden="true">⋮⋮</span>{/if}
											<span class="cue-idx">{index + 1}</span>
											<button
												type="button"
												class="cue-main"
												onclick={() => selectCueForPlayback(index, true)}
											>
												<span class="cue-name">
													{#if safety === 'clear' || safety === 'needs_review' || safety === 'blocked'}
														<span
															class="safety-dot"
															class:clear={safety === 'clear'}
															class:warn={safety === 'needs_review'}
															class:danger={safety === 'blocked'}
															title={`QC safety: ${safety}`}
														></span>
													{/if}
													<span class="cue-title-text" title={item?.title || item?.name || cue.id}>
														{item?.title || item?.name || cue.id}
													</span>
												</span>
												<span class="cue-sub">
													{#if !item}
														Missing from library · approve in Brand &amp; Label or remove
													{:else}
														{item.creatorName || item.artist || 'Unknown creator'}
													{/if}
													{#if item?.genre}
														· {item.genre}{/if}
													{#if corr?.review?.state === 'sent_back'}
														· sent back{/if}
												</span>
												{#if studioLayout.compiler.showCueRationales && activeComp.concept?.rationaleByClipId?.[cue.id]}
													<span class="cue-rationale">
														{activeComp.concept.rationaleByClipId[cue.id]}
													</span>
												{/if}
											</button>
											<div class="cue-badges">
												{#if cue.kind === 'bumper'}
													<button
														type="button"
														class="role-pill bumper"
														disabled={reviewOnly}
														onclick={() => cycleBumperRole(index)}
														title="Click to cycle bumper role (Interlude → Opening → Premiere → Sign-off)"
													>
														{humanCueRoleLabel(cue.role) || 'Bumper'}
													</button>
												{:else if cue.role}
													<span class="role-pill">{humanCueRoleLabel(cue.role)}</span>
												{/if}
												{#if repeatArtist}
													<span
														class="gap-chip"
														title="Back-to-back tracks by the same creator — drag to separate"
													>
														Repeat
													</span>
												{/if}
												{#if gaps.length > 0}
													<span class="gap-chip">
														{gaps.length} gap{gaps.length === 1 ? '' : 's'}
													</span>
												{/if}
											</div>
											<span class="cue-clock">
												{seg
													? formatTimecode(seg.startFrame / (activeSummary?.plan?.fps ?? 30))
													: '--:--'}
											</span>
											<span class="cue-dur">{formatDuration(item?.durationSeconds)}</span>
											<div class="cue-buttons" class:menu-open={openCueMenuKey === cueKey}>
												<button
													type="button"
													class="btn-icon-ghost"
													disabled={reviewOnly || index === 0}
													onclick={() => moveCue(index, -1)}
													aria-label="Move cue up"
													title="Move up"
												>
													<StudioIcon name="arrow-up" size={13} />
												</button>
												<button
													type="button"
													class="btn-icon-ghost"
													disabled={reviewOnly || index + 1 >= activeItems.length}
													onclick={() => moveCue(index, 1)}
													aria-label="Move cue down"
													title="Move down"
												>
													<StudioIcon name="arrow-down" size={13} />
												</button>
												<button
													type="button"
													class="btn-icon-ghost"
													disabled={reviewOnly}
													onclick={() => {
														pickerQuery = '';
														pickerTarget = {
															compId: activeComp.id,
															index,
															cueKind:
																cue.role === 'intro'
																	? 'opening'
																	: cue.role === 'end'
																		? 'signoff'
																		: cue.role === 'premiere'
																			? 'premiere'
																			: cue.kind
														};
													}}
													title="Replace cue"
												>
													Replace
												</button>
												<div class="overflow-menu-wrap" data-compiler-menu={`tag-${cueKey}`}>
													<button
														type="button"
														class="btn-icon-ghost"
														disabled={reviewOnly}
														aria-expanded={openTagMenuKey === cueKey}
														aria-haspopup="menu"
														onclick={() => {
															openTagMenuKey = openTagMenuKey === cueKey ? null : cueKey;
															openCueMenuKey = null;
															subnavMenuOpen = false;
														}}
														title="Quick-tag this video (Short Film, Episodic Short, Bumper, Advisory)"
													>
														Tag{#if (item?.tags ?? []).some( (t) => QUICK_TAG_OPTIONS.some((q) => q.id === String(t).toLowerCase()) )}
															•{/if}
													</button>
													{#if openTagMenuKey === cueKey}
														<div class="dropdown-menu" role="menu">
															{#each QUICK_TAG_OPTIONS as tagOpt (tagOpt.id)}
																{@const activeTag = (item?.tags ?? []).some(
																	(t) => String(t).toLowerCase() === tagOpt.id
																)}
																<button
																	type="button"
																	class="dropdown-item"
																	role="menuitemcheckbox"
																	aria-checked={activeTag}
																	disabled={savingQuickTagId === `${cue.id}:${tagOpt.id}`}
																	onclick={() => void toggleQuickTag(cue.id, tagOpt.id)}
																>
																	{activeTag ? '✓ ' : '+ '}{tagOpt.label}
																</button>
															{/each}
														</div>
													{/if}
												</div>
												<div class="overflow-menu-wrap" data-compiler-menu={`cue-${cueKey}`}>
													<button
														type="button"
														class="btn-icon-ghost"
														aria-expanded={openCueMenuKey === cueKey}
														aria-haspopup="menu"
														aria-label="More cue actions"
														onclick={() => {
															openCueMenuKey = openCueMenuKey === cueKey ? null : cueKey;
															subnavMenuOpen = false;
														}}
														title="More cue actions (inspect, quick edit, move to show, remove)"
													>
														⋯
													</button>
													{#if openCueMenuKey === cueKey}
														<div class="dropdown-menu" role="menu">
															<button
																type="button"
																class="dropdown-item"
																role="menuitem"
																onclick={() => {
																	openCueMenuKey = null;
																	toggleInlineMeta(cueKey, rawItem);
																}}
															>
																<span>{isExpanded ? 'Hide quick edit' : 'Quick edit metadata'}</span
																>
															</button>
															<button
																type="button"
																class="dropdown-item"
																role="menuitem"
																onclick={() => {
																	openCueMenuKey = null;
																	drawerItemId = cue.id;
																}}
															>
																<span>Full metadata inspector…</span>
															</button>
															{#if index < activeItems.length - 1}
																<button
																	type="button"
																	class="dropdown-item"
																	role="menuitem"
																	onclick={() => {
																		openCueMenuKey = null;
																		revealBoundaryEditor(index);
																	}}
																>
																	<span>Edit transition after cue</span>
																</button>
															{/if}
															{#if !reviewOnly && comps.length > 1}
																<div class="dropdown-field">
																	<label for={`move-comp-${cueKey}`}>Move to show</label>
																	<select
																		id={`move-comp-${cueKey}`}
																		class="move-comp-select"
																		value=""
																		disabled={busy}
																		onchange={(e) => {
																			const targetId = e.currentTarget.value;
																			e.currentTarget.value = '';
																			openCueMenuKey = null;
																			if (targetId) void handleMoveCueToComp(index, targetId);
																		}}
																	>
																		<option value="">Choose compilation…</option>
																		{#each comps as targetComp (targetComp.id)}
																			{#if targetComp.id !== activeComp.id}
																				<option value={targetComp.id}>
																					{targetComp.id} · {targetComp.title || targetComp.name}
																				</option>
																			{/if}
																		{/each}
																	</select>
																</div>
															{/if}
															<div class="dropdown-divider"></div>
															<button
																type="button"
																class="dropdown-item danger"
																role="menuitem"
																disabled={reviewOnly}
																onclick={() => {
																	openCueMenuKey = null;
																	removeCue(index);
																}}
															>
																<span>Remove from order</span>
															</button>
														</div>
													{/if}
												</div>
											</div>
										</div>
										{#if isExpanded && rawItem}
											<div class="inline-meta-panel">
												<label>
													<span>Creator</span>
													<input
														type="text"
														disabled={reviewOnly}
														bind:value={inlineMetaDraft.creatorName}
														placeholder="Creator / artist"
														onchange={() => void saveInlineMeta(rawItem)}
														onblur={() => void saveInlineMeta(rawItem)}
													/>
												</label>
												<label>
													<span>Genre</span>
													<input
														type="text"
														disabled={reviewOnly}
														bind:value={inlineMetaDraft.genre}
														placeholder="Genre"
														onchange={() => void saveInlineMeta(rawItem)}
														onblur={() => void saveInlineMeta(rawItem)}
													/>
												</label>
												<label>
													<span>Creator DID</span>
													<input
														type="text"
														disabled={reviewOnly}
														bind:value={inlineMetaDraft.creatorDid}
														placeholder="did:webvh:…"
														onchange={() => void saveInlineMeta(rawItem)}
														onblur={() => void saveInlineMeta(rawItem)}
													/>
												</label>
												<label>
													<span>Content DID</span>
													<input
														type="text"
														disabled={reviewOnly}
														bind:value={inlineMetaDraft.contentDid}
														placeholder="did:webvh:…"
														onchange={() => void saveInlineMeta(rawItem)}
														onblur={() => void saveInlineMeta(rawItem)}
													/>
												</label>
												<div class="inline-meta-actions">
													<span class="meta-subtle"
														>{drawerSaving ? 'Saving…' : 'Changes auto-save'}</span
													>
													<button
														type="button"
														class="btn-ghost"
														onclick={() => (drawerItemId = rawItem.id)}
													>
														Full inspector…
													</button>
													<button
														type="button"
														class="btn-mini"
														onclick={() => void saveInlineMeta(rawItem, true)}
													>
														Done
													</button>
												</div>
											</div>
										{/if}
										{#if index < activeItems.length - 1}
											{@const boundarySpec = cue.transitionToNext}
											{@const defaultTplId =
												activeComp.defaultTransitionTemplate ?? 'standard_broadcast'}
											{@const isCustomBoundary =
												isCustomTransitionSpec(boundarySpec, defaultTplId) ||
												Boolean(boundarySpec?.rationale)}
											{@const showBoundaryRow =
												isCustomBoundary ||
												studioLayout.compiler.showAllBoundaries ||
												revealedBoundaries.has(index)}
											{@const resolvedTr = resolveBoundaryTransition(
												boundarySpec,
												activeSummary?.plan?.fps ?? 30,
												defaultTplId
											)}
											{#if showBoundaryRow}
												<div class="cue-boundary-strip">
													<span class="boundary-arrow" aria-hidden="true">↳</span>
													<button
														type="button"
														class="boundary-select"
														class:custom={isCustomTransitionSpec(boundarySpec, defaultTplId)}
														aria-label={`Configure transition after cue ${index + 1}`}
														aria-haspopup="dialog"
														aria-expanded={listTransitionPopover?.index === index}
														disabled={reviewOnly}
														onclick={(e) => openListTransitionPopover(index, e)}
														title={boundarySpec?.rationale ||
															`${resolvedTr.label} · ${formatTransitionSummaryBadge(resolvedTr)} — Click to configure`}
													>
														<span class="boundary-glyph" aria-hidden="true"
															>{formatTransitionGlyph(resolvedTr)}</span
														>
														<span
															>{isCustomTransitionSpec(boundarySpec, defaultTplId)
																? resolvedTr.label
																: 'Default'}</span
														>
														<span class="boundary-badge"
															>· {formatTransitionSummaryBadge(resolvedTr)}</span
														>
													</button>
													{#if boundarySpec?.rationale}
														<span class="boundary-note" title={boundarySpec.rationale}>
															{boundarySpec.rationale}
														</span>
													{/if}
												</div>
											{/if}
										{/if}
									</li>
								{/each}
							</ol>

							{#if listTransitionPopover && activeComp}
								{@const popIdx = listTransitionPopover.index}
								{@const popCue = activeItems[popIdx]}
								{@const nextCue = activeItems[popIdx + 1]}
								{@const fromItem =
									effectiveCatalogById.get(popCue?.id ?? '') ?? catalogById.get(popCue?.id ?? '')}
								{@const toItem =
									effectiveCatalogById.get(nextCue?.id ?? '') ?? catalogById.get(nextCue?.id ?? '')}
								<TransitionConfiguratorPopover
									boundaryIndex={popIdx}
									fromTitle={fromItem?.title ||
										fromItem?.name ||
										popCue?.id ||
										`Cue #${popIdx + 1}`}
									toTitle={toItem?.title || toItem?.name || nextCue?.id || `Cue #${popIdx + 2}`}
									spec={popCue?.transitionToNext}
									defaultTemplateId={activeComp.defaultTransitionTemplate ?? 'standard_broadcast'}
									totalBoundaries={Math.max(0, activeItems.length - 1)}
									x={listTransitionPopover.x}
									y={listTransitionPopover.y}
									{reviewOnly}
									onUpdateSpec={(nextSpec) => setBoundaryTransitionSpec(popIdx, nextSpec)}
									onApplyToAll={(nextSpec) => applyBoundaryTransitionToAll(nextSpec)}
									onClose={() => (listTransitionPopover = null)}
								/>
							{/if}

							{#if !reviewOnly}
								<div
									class="drop-end-zone"
									class:drag-over={dragOverIndex === 'end'}
									role="region"
									aria-label="Drop media here to append to running order"
									ondragover={(e) => {
										e.preventDefault();
										dragOverIndex = 'end';
									}}
									ondragleave={() => {
										if (dragOverIndex === 'end') dragOverIndex = null;
									}}
									ondrop={(e) => {
										e.preventDefault();
										void handleDropOnTimeline('end');
									}}
								>
									<span>Drop media from catalog or crate here to append</span>
									<button
										type="button"
										class="btn-ghost"
										onclick={() => {
											pickerQuery = '';
											pickerTarget = { compId: activeComp.id, index: null, cueKind: 'clip' };
										}}
									>
										+ Add cue
									</button>
								</div>
							{/if}
						{/if}

						{#if pickerTarget && pickerTarget.compId === activeComp.id}
							<div class="inline-picker">
								<div class="picker-head">
									<select
										aria-label="Cue kind"
										value={pickerTarget.cueKind}
										onchange={(e) => {
											if (pickerTarget) {
												pickerTarget = {
													...pickerTarget,
													cueKind: e.currentTarget.value as typeof pickerTarget.cueKind
												};
											}
										}}
									>
										<option value="clip">Music video</option>
										<option value="bumper">Interlude bumper</option>
										<option value="opening">Opening</option>
										<option value="premiere">Premiere ident</option>
										<option value="signoff">Show sign-off</option>
									</select>
									<input
										type="search"
										bind:value={pickerQuery}
										placeholder={`Search eligible ${pickerTarget.cueKind === 'clip' ? 'videos' : 'bumpers'}… (${eligiblePickerChoices.length})`}
									/>
									<button type="button" class="btn-mini" onclick={() => (pickerTarget = null)}>
										Close
									</button>
								</div>
								<ul class="picker-results">
									{#each eligiblePickerChoices as choice (choice.id)}
										{@const eff = effectiveCatalogById.get(choice.id) ?? choice}
										<li>
											<button
												type="button"
												class="picker-choice"
												onclick={() => {
													const role: CueRole | undefined =
														pickerTarget?.cueKind === 'opening'
															? 'intro'
															: pickerTarget?.cueKind === 'signoff'
																? 'end'
																: pickerTarget?.cueKind === 'premiere'
																	? 'premiere'
																	: undefined;
													addCueToActive(choice, role, pickerTarget?.index, 'replace');
												}}
											>
												<span class="picker-choice-main">
													<strong>{eff.title || eff.name}</strong>
													{#if eff.creatorName || eff.artist}
														<small>{eff.creatorName || eff.artist}</small>
													{/if}
												</span>
												<span class="mono-dur">{formatDuration(eff.durationSeconds)}</span>
											</button>
										</li>
									{:else}
										<li class="hint">No eligible media matches your search.</li>
									{/each}
								</ul>
							</div>
						{/if}
					</div>
				{/if}
			</section>

			{#if catalogOpen}
				<!-- Draggable horizontal splitter between Running Order and Media Library -->
				<div
					class="catalog-resize-handle"
					role="separator"
					aria-orientation="vertical"
					aria-label="Drag to resize Media Library rail"
					title="Drag to resize Library width (double-click to reset)"
					onpointerdown={startCatalogResize}
					ondblclick={() => studioLayout.patchCompiler({ catalogWidth: DEFAULT_CATALOG_WIDTH })}
				></div>

				<!-- Right column: Collapsible Working Crate + Sticky-filter Media Library -->
				<aside
					class="catalog-pane"
					aria-label="Media library and working crate"
					data-oaei-target="compiler-catalog-rail"
				>
					{#if activeCrateIds.length > 0}
						<section class="crate-card">
							<header class="crate-head">
								<button
									type="button"
									class="crate-toggle"
									aria-expanded={crateExpanded}
									onclick={() => (crateExpanded = !crateExpanded)}
								>
									<span>{crateExpanded ? '▾' : '▸'} Working Crate ({activeCrateIds.length})</span>
								</button>
								<button
									type="button"
									class="btn-mini"
									onclick={clearActiveCrate}
									title="Clear crate"
								>
									Clear
								</button>
							</header>
							{#if crateExpanded}
								<ul class="crate-list">
									{#each activeCrateIds as itemId (itemId)}
										{@const raw = catalogById.get(itemId)}
										{@const item = raw ? (effectiveCatalogById.get(raw.id) ?? raw) : undefined}
										{#if raw && item}
											<li
												class="catalog-row"
												class:auditioning={auditionItem?.id === raw.id}
												data-oaei-target="compiler-catalog-item"
												data-oaei-item-id={item.id}
												draggable={!reviewOnly}
												ondragstart={() => (dragPayload = { kind: 'catalog', itemId: raw.id })}
												ondragend={() => {
													dragPayload = null;
													dragOverIndex = null;
												}}
											>
												<button
													type="button"
													class="cat-play-body"
													onclick={() => startAudition(raw)}
													ondblclick={(e) => {
														e.preventDefault();
														e.stopPropagation();
														drawerItemId = raw.id;
													}}
													oncontextmenu={(e) => {
														e.preventDefault();
														e.stopPropagation();
														drawerItemId = raw.id;
													}}
												>
													<span class="cat-title-line">
														<strong title={item.title || item.name}
															>{item.title || item.name}</strong
														>
														<span class="mono-dur">{formatDuration(item.durationSeconds)}</span>
													</span>
													<span class="cat-sub-line">
														<span class="cat-sub-text">
															{item.kind === 'bumper' ? 'Bumper' : 'Video'}
															{#if item.creatorName || item.artist}
																· {item.creatorName || item.artist}{/if}
														</span>
													</span>
												</button>
												<div class="cat-actions">
													<button
														type="button"
														class="btn-icon-ghost cat-reveal-btn"
														onclick={() => toggleCrate(raw.id)}
														aria-label="Remove from crate"
														title="Remove from crate"
													>
														<StudioIcon name="star-filled" size={13} />
													</button>
													<button
														type="button"
														class="btn-icon-ghost cat-add-btn"
														disabled={reviewOnly || !activeComp}
														onclick={() => addCueToActive(raw)}
														aria-label="Add to order"
														title="Add to running order"
													>
														<StudioIcon name="plus" size={13} />
													</button>
												</div>
											</li>
										{/if}
									{/each}
								</ul>
							{/if}
						</section>
					{/if}

					<section class="library-card">
						<div class="library-filters">
							<div class="filter-row">
								<select
									aria-label="Library source"
									value={librarySource}
									onchange={(e) => {
										const nextSource = e.currentTarget.value as LibrarySource;
										librarySource = nextSource;
										localPage = 0;
										if (nextSource === 'recent_30d' || nextSource === 'bumpers') {
											sortBy = 'newest';
										} else if (nextSource === 'external_drive') {
											void loadExternalDrive(0, false, false);
										} else if (nextSource !== 'local') {
											void loadCloudLibrary(0, false);
										}
									}}
								>
									<option value="local">Local media ({catalogItems.length})</option>
									<option value="recent_30d"
										>Recent uploads · last 30 days ({recent30dCount})</option
									>
									<option value="bumpers">Bumpers &amp; Assets ({bumperCatalogCount})</option>
									<option value="external_drive">
										{driveVolume
											? `Storage: ${driveVolume.name} (${driveVolume.totalFiles.toLocaleString()})`
											: 'External & NAS Storage'}
									</option>
									<option value="published">Published Showrunner</option>
									<option value="private">Private Showrunner</option>
									<option value="cached">Cached Showrunner library</option>
								</select>
								{#if isLocalLibraryView}
									<button
										type="button"
										class="btn-mini"
										disabled={syncingLocal}
										onclick={() => void handleSyncLocalMedia()}
										title="Sync newly branded & downloaded videos into Show Compiler"
									>
										<StudioIcon name="refresh" size={14} />
										{syncingLocal ? 'Syncing…' : 'Sync'}
									</button>
								{:else if librarySource === 'external_drive'}
									<button
										type="button"
										class="btn-mini"
										disabled={driveLoading}
										onclick={() => void loadExternalDrive(0, false, true)}
										title="Rescan external hard drive"
									>
										<StudioIcon name="refresh" size={14} />
										{driveLoading ? 'Scanning…' : 'Rescan'}
									</button>
								{:else}
									<button
										type="button"
										class="btn-mini"
										onclick={() => void loadCloudLibrary(0, false)}
									>
										<StudioIcon name="refresh" size={14} />
										Refresh
									</button>
								{/if}
							</div>

							<div class="filter-row search-bar-row">
								<input
									class="search-flex"
									type="search"
									aria-label="Search library catalog"
									bind:value={searchQuery}
									oninput={scheduleCloudSearch}
									placeholder={aiSearchMode
										? 'Describe visuals, lyrics, mood, or AI tool…'
										: librarySource === 'external_drive'
											? `Search ${driveVolume?.totalFiles.toLocaleString() ?? ''} drive files…`
											: 'Search title, creator, DID, tag…'}
								/>
								{#if librarySource !== 'external_drive'}
									<button
										type="button"
										class="btn-mini"
										class:active-filter-btn={aiSearchMode}
										aria-pressed={aiSearchMode}
										onclick={() => {
											aiSearchMode = !aiSearchMode;
											if (aiSearchMode && searchQuery.trim().length >= 2) {
												void runAiKnowledgeSearch();
											} else {
												aiSearchHits = [];
											}
										}}
										title="Toggle Multimodal AI Search (CLIP visuals + Whisper lyrics + SIGNAL graph)"
									>
										<StudioIcon name="sparkles" size={13} />
										AI
									</button>
								{/if}
								{#if isLocalLibraryView}
									<button
										type="button"
										class="btn-mini"
										class:active-filter-btn={filtersOpen || activeFilterCount > 0}
										aria-expanded={filtersOpen}
										onclick={() => (filtersOpen = !filtersOpen)}
										title="Toggle advanced catalog filters"
									>
										<StudioIcon name="sliders" size={14} />
										Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
									</button>
								{:else}
									<select
										aria-label="Filter assets"
										value={kindFilter}
										onchange={(e) => {
											kindFilter = e.currentTarget.value as typeof kindFilter;
											scheduleCloudSearch();
										}}
									>
										<option value="">All assets</option>
										<option value="clip">Music videos</option>
										<option value="bumper">Bumpers &amp; idents</option>
									</select>
								{/if}
							</div>

							{#if librarySource === 'external_drive'}
								{#if driveVolumes.length > 1}
									<div class="filter-row">
										<select
											aria-label="Select storage volume"
											value={selectedDriveVolume}
											onchange={(e) => {
												selectedDriveVolume = e.currentTarget.value;
												driveFolder = '';
												void loadExternalDrive(0, false, false);
											}}
										>
											{#each driveVolumes as vol (vol.id)}
												<option value={vol.id}>[{vol.kind.toUpperCase()}] {vol.name}</option>
											{/each}
										</select>
									</div>
								{/if}
								<div class="filter-row">
									<select
										aria-label="Filter drive folder"
										value={driveFolder}
										onchange={(e) => {
											driveFolder = e.currentTarget.value;
											void loadExternalDrive(0, false, false);
										}}
									>
										<option value=""
											>All folders ({driveVolume?.totalFiles.toLocaleString() ?? 0})</option
										>
										{#each driveVolume?.folders ?? [] as f (f.name)}
											<option value={f.name}>{f.name} ({f.count.toLocaleString()})</option>
										{/each}
									</select>
								</div>
							{/if}

							{#if isLocalLibraryView && filtersOpen}
								<div class="advanced-filters">
									<div class="filter-row">
										<select
											aria-label="Filter by kind"
											value={kindFilter}
											onchange={(e) => {
												kindFilter = e.currentTarget.value as typeof kindFilter;
												localPage = 0;
											}}
										>
											<option value="">All media</option>
											<option value="clip">Videos</option>
											<option value="bumper">Bumpers</option>
										</select>
										<select
											aria-label="Filter by genre"
											value={genreFilter}
											onchange={(e) => {
												genreFilter = e.currentTarget.value;
												localPage = 0;
											}}
										>
											<option value="">All genres</option>
											{#each availableGenres as genre (genre)}
												<option value={genre}>{genre}</option>
											{/each}
										</select>
									</div>
									<div class="filter-row">
										<select
											aria-label="Filter by tag"
											value={tagFilter}
											onchange={(e) => {
												tagFilter = e.currentTarget.value;
												localPage = 0;
											}}
										>
											<option value="">All tags</option>
											{#each availableTags as tag (tag)}
												<option value={tag}>{tag}</option>
											{/each}
										</select>
										<select
											aria-label="Filter by duration"
											value={durationFilter}
											onchange={(e) => {
												durationFilter = e.currentTarget.value as typeof durationFilter;
												localPage = 0;
											}}
										>
											<option value="">Any length</option>
											<option value="short">Under 3m</option>
											<option value="standard">3m – 6m</option>
											<option value="long">Over 6m</option>
										</select>
									</div>
									<div class="filter-row">
										<select
											aria-label="Filter by safety"
											value={safetyFilter}
											onchange={(e) => {
												safetyFilter = e.currentTarget.value as typeof safetyFilter;
												localPage = 0;
											}}
										>
											<option value="">Any QC</option>
											<option value="clear">QC clear</option>
											<option value="attention">Needs review</option>
										</select>
										<select
											aria-label="Filter by review state"
											value={reviewFilter}
											onchange={(e) => {
												reviewFilter = e.currentTarget.value as typeof reviewFilter;
												localPage = 0;
											}}
										>
											<option value="">Any metadata</option>
											<option value="gaps">Metadata gaps</option>
											<option value="sent_back">Sent back</option>
											<option value="resolved">Reviewed</option>
										</select>
									</div>
									<div class="filter-row">
										<select
											aria-label="Sort catalog"
											value={sortBy}
											onchange={(e) => {
												sortBy = e.currentTarget.value as typeof sortBy;
												localPage = 0;
											}}
										>
											<option value="title">Sort: Title</option>
											<option value="newest">Sort: Newest uploads first</option>
											<option value="creator">Sort: Creator</option>
											<option value="most_played">Sort: Greatest Hits (Most played)</option>
											<option value="least_played">Sort: Unplayed First</option>
											<option value="bpm">Sort: Tempo (BPM)</option>
											<option value="energy">Sort: Energy</option>
											<option value="shortest">Sort: Shortest</option>
											<option value="longest">Sort: Longest</option>
										</select>
										{#if hasActiveLocalFilters}
											<button type="button" class="btn-mini" onclick={clearLocalFilters}>
												Clear all
											</button>
										{/if}
									</div>
								</div>
							{:else if isLocalLibraryView && hasActiveLocalFilters}
								<div class="active-filter-strip">
									<span
										>{activeFilterCount > 0
											? `${activeFilterCount} filter(s) active`
											: 'Search active'}</span
									>
									<button type="button" class="btn-mini" onclick={clearLocalFilters}>Clear</button>
								</div>
							{/if}

							{#if isLocalLibraryView}
								<div class="discovery-pill-row">
									<button
										type="button"
										class="btn-mini"
										class:active-filter-btn={historyFilter === ''}
										onclick={() => {
											historyFilter = '';
											localPage = 0;
										}}
									>
										All
									</button>
									<button
										type="button"
										class="btn-mini"
										class:active-filter-btn={historyFilter === 'bumpers'}
										onclick={() => {
											historyFilter = historyFilter === 'bumpers' ? '' : 'bumpers';
											localPage = 0;
										}}
										title="Station bumpers, holiday bumpers, premiere drops, intros & end caps"
									>
										Bumpers &amp; Assets
									</button>
									<button
										type="button"
										class="btn-mini"
										class:active-filter-btn={historyFilter === 'premieres'}
										onclick={() => {
											historyFilter = historyFilter === 'premieres' ? '' : 'premieres';
											localPage = 0;
										}}
										title="Videos tagged as World Premiere in Brand & Label Review"
									>
										Premieres
									</button>
									<button
										type="button"
										class="btn-mini"
										class:active-filter-btn={historyFilter === 'unplayed'}
										onclick={() => {
											historyFilter = historyFilter === 'unplayed' ? '' : 'unplayed';
											localPage = 0;
										}}
										title="Videos that have never aired in a prior Showrunner broadcast"
									>
										Unplayed gems
									</button>
									<button
										type="button"
										class="btn-mini"
										class:active-filter-btn={historyFilter === 'greatest_hits'}
										onclick={() => {
											historyFilter = historyFilter === 'greatest_hits' ? '' : 'greatest_hits';
											sortBy = historyFilter === 'greatest_hits' ? 'most_played' : 'title';
											localPage = 0;
										}}
										title="Most-played tracks across prior Showrunner broadcasts"
									>
										Greatest hits
									</button>
									<button
										type="button"
										class="btn-mini"
										class:active-filter-btn={historyFilter === 'favorites'}
										onclick={() => {
											historyFilter = historyFilter === 'favorites' ? '' : 'favorites';
											localPage = 0;
										}}
									>
										Favorites
									</button>
									<button
										type="button"
										class="btn-mini"
										class:active-filter-btn={historyFilter === 'seasonal'}
										onclick={() => {
											historyFilter = historyFilter === 'seasonal' ? '' : 'seasonal';
											localPage = 0;
										}}
										title="Christmas, holiday, winter, Halloween, summer & seasonal videos"
									>
										Seasonal
									</button>
									<button
										type="button"
										class="btn-mini"
										disabled={syncingHistory}
										onclick={() => void handleSyncBroadcastHistory()}
										title={historySummary ||
											'Sync Showrunner playlists and channel lineups'}
									>
										{syncingHistory ? 'Syncing…' : 'Sync playlists'}
									</button>
								</div>
							{/if}
						</div>

						{#if isLocalLibraryView}
							<div class="list-meta">
								<span>Showing {pagedLocalCatalog.length} of {filteredLocalCatalog.length}</span>
								{#if offlineCatalogCount > 0}
									<span class="offline-pill">
										{offlineCatalogCount} offline {hideOffline ? 'hidden' : 'shown'}
										<button
											type="button"
											class="btn-mini"
											onclick={() => (hideOffline = !hideOffline)}
										>
											{hideOffline ? 'Show' : 'Hide'}
										</button>
										{#if !reviewOnly}
											<button
												type="button"
												class="btn-mini"
												disabled={pruningOffline}
												onclick={() => void handlePruneOfflineCatalog()}
												title="Remove unreferenced offline external-drive items from catalog"
											>
												{pruningOffline ? 'Pruning…' : 'Prune'}
											</button>
										{/if}
									</span>
								{/if}
								{#if filteredLocalCatalog.length > LOCAL_PAGE_SIZE}
									<span class="pager-btns">
										<button
											type="button"
											class="btn-mini"
											disabled={localPage === 0}
											onclick={() => (localPage -= 1)}
										>
											Prev
										</button>
										<button
											type="button"
											class="btn-mini"
											disabled={(localPage + 1) * LOCAL_PAGE_SIZE >= filteredLocalCatalog.length}
											onclick={() => (localPage += 1)}
										>
											Next
										</button>
									</span>
								{/if}
							</div>
							{#if aiSearchMode && searchQuery.trim().length >= 2}
								<div class="ai-hits-panel" role="region" aria-label="AI Multimodal search results">
									<div class="ai-hits-head">
										<span>
											AI Visual + Lyric + SIGNAL Matches
											{#if aiSearchElapsedMs !== null}
												· {aiSearchElapsedMs}ms
											{/if}
										</span>
										{#if aiSearchLoading}
											<span class="ai-hits-muted">Searching…</span>
										{:else}
											<span class="ai-hits-muted">{aiSearchHits.length} hit(s)</span>
										{/if}
									</div>
									{#if !aiSearchLoading && aiSearchHits.length === 0}
										<p class="ai-hits-muted">
											No multimodal matches yet — sync Knowledge Graph in SIGNAL or try another
											phrase.
										</p>
									{:else if aiSearchHits.length > 0}
										<ul class="ai-hits-list">
											{#each aiSearchHits.slice(0, 8) as hit (hit.itemKey)}
												{@const localMatch = resolveCatalogItemForGraphHit(hit)}
												<li class="ai-hit-row" title={hit.matchReasons.join(' · ')}>
													<div class="ai-hit-main">
														<strong>{hit.title}</strong>
														<span class="ai-hit-sub">
															{hit.creatorName}
															{#if hit.bpm}
																· {Math.round(hit.bpm)} BPM{/if}
															{#if hit.visualTone}
																· {hit.visualTone.replace(/_/g, ' ')}{/if}
															{#if hit.scores.visualClip >= 0.2}
																· CLIP {Math.round(hit.scores.visualClip * 100)}%{/if}
															{#if hit.scores.semanticVector >= 0.5}
																· Sem {Math.round(hit.scores.semanticVector * 100)}%{/if}
														</span>
														{#if hit.oneLinePitch}
															<span class="ai-hit-pitch">{hit.oneLinePitch}</span>
														{/if}
													</div>
													<div class="ai-hit-actions">
														{#if localMatch}
															<button
																type="button"
																class="btn-mini"
																onclick={() => startAudition(localMatch)}
															>
																Play
															</button>
															<button
																type="button"
																class="btn-mini"
																onclick={() => {
																	drawerItemId = localMatch.id;
																	drawerConflict = null;
																}}
															>
																Dossier
															</button>
															{#if !reviewOnly && activeComp}
																<button
																	type="button"
																	class="btn-mini"
																	onclick={() => addCueToActive(localMatch)}
																>
																	+
																</button>
															{/if}
														{:else}
															<span class="mini-badge muted">Cloud</span>
														{/if}
													</div>
												</li>
											{/each}
										</ul>
									{/if}
								</div>
							{/if}
							<ul class="catalog-list">
								{#each pagedLocalCatalog as rawItem (rawItem.id)}
									{@const item = effectiveCatalogById.get(rawItem.id) ?? rawItem}
									{@const corr = corrections.entries[rawItem.id]}
									{@const inActive = activeItemIdSet.has(rawItem.id)}
									{@const isOffline = rawItem.playable === false}
									{@const otherComps = otherCompUsageByItemId.get(rawItem.id) ?? []}
									{@const gaps = missingMetadataFields(rawItem, corr)}
									{@const safety = (item.safetyStatus ?? item.safety ?? 'unknown').toLowerCase()}
									<li
										class="catalog-row"
										class:in-order={inActive}
										class:auditioning={auditionItem?.id === rawItem.id}
										class:offline-item={isOffline}
										data-oaei-target="compiler-catalog-item"
										data-oaei-item-id={item.id}
										draggable={!reviewOnly && !isOffline}
										ondragstart={() => (dragPayload = { kind: 'catalog', itemId: rawItem.id })}
										ondragend={() => {
											dragPayload = null;
											dragOverIndex = null;
										}}
									>
										<button
											type="button"
											class="cat-play-body"
											onclick={() => startAudition(rawItem)}
											ondblclick={(e) => {
												e.preventDefault();
												e.stopPropagation();
												drawerItemId = rawItem.id;
											}}
											oncontextmenu={(e) => {
												e.preventDefault();
												e.stopPropagation();
												drawerItemId = rawItem.id;
											}}
										>
											<span class="cat-title-line">
												{#if safety === 'clear' || safety === 'needs_review' || safety === 'blocked'}
													<span
														class="safety-dot"
														class:clear={safety === 'clear'}
														class:warn={safety === 'needs_review'}
														class:danger={safety === 'blocked'}
														title={`QC safety: ${safety}`}
													></span>
												{/if}
												<strong title={item.title || item.name}>{item.title || item.name}</strong>
												<span class="mono-dur">{formatDuration(item.durationSeconds)}</span>
											</span>
											<span class="cat-sub-line">
												<span class="cat-sub-text">
													{item.creatorName ||
														item.artist ||
														(item.kind === 'bumper' ? 'Bumper' : 'Video')}
													{#if item.bpm}
														· {item.bpm} BPM{/if}
													{#if (item.airingCount ?? 0) > 0}
														· {item.airingCount}×{/if}
													{#if formatShortUploadDate(item)}
														· {formatShortUploadDate(item)}{/if}
												</span>
												{#if isOffline}
													<span
														class="mini-badge warn"
														title={rawItem.offlineVolume
															? `Offline volume: ${rawItem.offlineVolume}`
															: 'Media file is currently unavailable on disk'}
													>
														Offline
													</span>
												{:else if inActive}
													<span class="mini-badge ok">In order</span>
												{:else if otherComps.length > 0}
													<span
														class="mini-badge warn"
														title={`Also used in: ${otherComps.join(', ')}`}
													>
														+{otherComps.length} show
													</span>
												{:else if isPremiereClip(item)}
													<span
														class="mini-badge ok"
														title="Tagged as World Premiere in Brand & Label Review"
														>★ Premiere</span
													>
												{:else if item.neverAired === true && item.kind !== 'bumper'}
													<span
														class="mini-badge ok"
														title="Never aired in prior synced broadcasts"
													>
														Unplayed
													</span>
												{:else if item.isFavorite}
													<span class="mini-badge ok" title="Showrunner curator favorite"
														>★ Fav</span
													>
												{:else if gaps.length > 0}
													<span class="mini-badge muted" title={`Missing: ${gaps.join(', ')}`}>
														{gaps.length} gap
													</span>
												{/if}
											</span>
										</button>
										<div class="cat-actions">
											<button
												type="button"
												class="btn-icon-ghost cat-reveal-btn"
												onclick={() => toggleCrate(rawItem.id)}
												aria-label="Toggle working crate"
												title="Toggle working crate"
											>
												<StudioIcon
													name={activeCrateIds.includes(rawItem.id) ? 'star-filled' : 'star'}
													size={13}
												/>
											</button>
											<button
												type="button"
												class="btn-icon-ghost cat-add-btn"
												disabled={reviewOnly || !activeComp || isOffline}
												onclick={() => addCueToActive(rawItem)}
												aria-label={isOffline ? 'Unavailable while volume is offline' : 'Add to order'}
												title={isOffline
													? `Offline volume${rawItem.offlineVolume ? ` (${rawItem.offlineVolume})` : ''}`
													: 'Add to running order'}
											>
												<StudioIcon name="plus" size={13} />
											</button>
										</div>
									</li>
								{/each}
							</ul>
							{#if catalogItems.length === 0}
								<p class="hint">
									No local media cataloged yet. Connect your Showrunner or configure storage
									locations in Settings to import videos.
								</p>
							{/if}
						{:else if librarySource === 'external_drive'}
							{#if driveNotice}<p class="cloud-notice" role="status">{driveNotice}</p>{/if}
							{#if driveLoading && driveItems.length === 0}
								<p class="hint">Scanning {driveVolume?.name ?? 'external drive'}…</p>
							{:else if !driveConnected}
								<p class="hint">
									Connect an external drive or NAS volume in Settings → Storage Locations and click
									Rescan.
								</p>
							{:else}
								<div class="list-meta">
									Showing {driveItems.length} of {driveTotal.toLocaleString()} on {driveVolume?.name ??
										'drive'}
								</div>
								{#if aiSearchMode && searchQuery.trim().length >= 2}
									<div
										class="ai-hits-panel"
										role="region"
										aria-label="AI Multimodal search results"
									>
										<div class="ai-hits-head">
											<span>
												AI Visual + Lyric + SIGNAL Matches
												{#if aiSearchElapsedMs !== null}
													· {aiSearchElapsedMs}ms
												{/if}
											</span>
											{#if aiSearchLoading}
												<span class="ai-hits-muted">Searching…</span>
											{:else}
												<span class="ai-hits-muted">{aiSearchHits.length} hit(s)</span>
											{/if}
										</div>
										{#if !aiSearchLoading && aiSearchHits.length === 0}
											<p class="ai-hits-muted">
												No multimodal matches yet — sync Knowledge Graph in SIGNAL or try another
												phrase.
											</p>
										{:else if aiSearchHits.length > 0}
											<ul class="ai-hits-list">
												{#each aiSearchHits.slice(0, 8) as hit (hit.itemKey)}
													{@const localMatch = resolveCatalogItemForGraphHit(hit)}
													<li class="ai-hit-row" title={hit.matchReasons.join(' · ')}>
														<div class="ai-hit-main">
															<strong>{hit.title}</strong>
															<span class="ai-hit-sub">
																{hit.creatorName}
																{#if hit.bpm}
																	· {Math.round(hit.bpm)} BPM{/if}
																{#if hit.visualTone}
																	· {hit.visualTone.replace(/_/g, ' ')}{/if}
																{#if hit.scores.visualClip >= 0.2}
																	· CLIP {Math.round(hit.scores.visualClip * 100)}%{/if}
																{#if hit.scores.semanticVector >= 0.5}
																	· Sem {Math.round(hit.scores.semanticVector * 100)}%{/if}
															</span>
															{#if hit.oneLinePitch}
																<span class="ai-hit-pitch">{hit.oneLinePitch}</span>
															{/if}
														</div>
														<div class="ai-hit-actions">
															{#if localMatch}
																<button
																	type="button"
																	class="btn-mini"
																	onclick={() => startAudition(localMatch)}
																>
																	Play
																</button>
																<button
																	type="button"
																	class="btn-mini"
																	onclick={() => {
																		drawerItemId = localMatch.id;
																		drawerConflict = null;
																	}}
																>
																	Dossier
																</button>
																{#if !reviewOnly && activeComp}
																	<button
																		type="button"
																		class="btn-mini"
																		onclick={() => addCueToActive(localMatch)}
																	>
																		+
																	</button>
																{/if}
															{:else}
																<span class="mini-badge muted">Cloud</span>
															{/if}
														</div>
													</li>
												{/each}
											</ul>
										{/if}
									</div>
								{/if}
								<ul class="catalog-list">
									{#each driveItems as entry (entry.path)}
										{@const busyHere = driveAdmittingPath === entry.path}
										<li
											class="catalog-row"
											data-oaei-target="compiler-catalog-item"
											data-oaei-item-id={entry.admittedId ?? entry.path}
										>
											<div class="cat-info">
												<div class="cat-title-line">
													<strong title={entry.relPath}>{entry.title}</strong>
													<span class="mono-dur">{formatBytes(entry.bytes, '')}</span>
												</div>
												<div class="cat-sub-line">
													<span class="cat-sub-text">
														{entry.kind === 'bumper' ? 'Bumper' : 'Video'} · {entry.artist}
													</span>
													<span class="mini-badge muted">{entry.folder}</span>
													{#if entry.admittedId}
														<span class="mini-badge ok">ready</span>
													{/if}
												</div>
											</div>
											<div class="cat-actions">
												<button
													type="button"
													class="btn-mini"
													disabled={busyHere}
													onclick={() => void admitAndUseDriveEntry(entry, 'audition')}
													aria-label="Audition from drive"
													title="Preview from drive"
												>
													<StudioIcon name="play" size={14} />
												</button>
												<button
													type="button"
													class="btn-mini"
													disabled={busyHere || !activeComp}
													onclick={() => void admitAndUseDriveEntry(entry, 'crate')}
													aria-label="Add drive file to crate"
													title="Import and add to crate"
												>
													<StudioIcon name="star" size={14} />
												</button>
												<button
													type="button"
													class="btn-mini"
													disabled={busyHere || reviewOnly || !activeComp}
													onclick={() => void admitAndUseDriveEntry(entry, 'add')}
													aria-label="Add drive file to compilation"
													title="Import and add to compilation"
												>
													<StudioIcon name="plus" size={14} />
												</button>
											</div>
										</li>
									{/each}
								</ul>
								{#if driveNextOffset !== null}
									<button
										type="button"
										class="btn-ghost"
										disabled={driveLoading}
										onclick={() => void loadExternalDrive(driveNextOffset!, true, false)}
									>
										More drive results
									</button>
								{/if}
							{/if}
						{:else}
							{#if cloudNotice}<p class="cloud-notice" role="status">{cloudNotice}</p>{/if}
							{#if cloudLoading && cloudItems.length === 0}
								<p class="hint">Searching Showrunner…</p>
							{:else}
								<div class="list-meta">{cloudItems.length} of {cloudTotal} Showrunner results</div>
								{#if aiSearchMode && searchQuery.trim().length >= 2}
									<div
										class="ai-hits-panel"
										role="region"
										aria-label="AI Multimodal search results"
									>
										<div class="ai-hits-head">
											<span>
												AI Visual + Lyric + SIGNAL Matches
												{#if aiSearchElapsedMs !== null}
													· {aiSearchElapsedMs}ms
												{/if}
											</span>
											{#if aiSearchLoading}
												<span class="ai-hits-muted">Searching…</span>
											{:else}
												<span class="ai-hits-muted">{aiSearchHits.length} hit(s)</span>
											{/if}
										</div>
										{#if !aiSearchLoading && aiSearchHits.length === 0}
											<p class="ai-hits-muted">
												No multimodal matches yet — sync Knowledge Graph in SIGNAL or try another
												phrase.
											</p>
										{:else if aiSearchHits.length > 0}
											<ul class="ai-hits-list">
												{#each aiSearchHits.slice(0, 8) as hit (hit.itemKey)}
													{@const localMatch = resolveCatalogItemForGraphHit(hit)}
													<li class="ai-hit-row" title={hit.matchReasons.join(' · ')}>
														<div class="ai-hit-main">
															<strong>{hit.title}</strong>
															<span class="ai-hit-sub">
																{hit.creatorName}
																{#if hit.bpm}
																	· {Math.round(hit.bpm)} BPM{/if}
																{#if hit.visualTone}
																	· {hit.visualTone.replace(/_/g, ' ')}{/if}
																{#if hit.scores.visualClip >= 0.2}
																	· CLIP {Math.round(hit.scores.visualClip * 100)}%{/if}
																{#if hit.scores.semanticVector >= 0.5}
																	· Sem {Math.round(hit.scores.semanticVector * 100)}%{/if}
															</span>
															{#if hit.oneLinePitch}
																<span class="ai-hit-pitch">{hit.oneLinePitch}</span>
															{/if}
														</div>
														<div class="ai-hit-actions">
															{#if localMatch}
																<button
																	type="button"
																	class="btn-mini"
																	onclick={() => startAudition(localMatch)}
																>
																	Play
																</button>
																<button
																	type="button"
																	class="btn-mini"
																	onclick={() => {
																		drawerItemId = localMatch.id;
																		drawerConflict = null;
																	}}
																>
																	Dossier
																</button>
																{#if !reviewOnly && activeComp}
																	<button
																		type="button"
																		class="btn-mini"
																		onclick={() => addCueToActive(localMatch)}
																	>
																		+
																	</button>
																{/if}
															{:else}
																<span class="mini-badge muted">Cloud</span>
															{/if}
														</div>
													</li>
												{/each}
											</ul>
										{/if}
									</div>
								{/if}
								<ul class="catalog-list">
									{#each cloudItems as entry (entry.key)}
										{@const dl = downloadJobs[entry.key]}
										{@const dlProgress = formatDownloadProgress(dl)}
										{@const isCached = Boolean(entry.cachedLocally || dl?.phase === 'complete')}
										<li
											class="catalog-row"
											data-oaei-target="compiler-catalog-item"
											data-oaei-item-id={entry.key}
											draggable={!reviewOnly}
											ondragstart={() => (dragPayload = { kind: 'cloud', cloudKey: entry.key })}
											ondragend={() => {
												dragPayload = null;
												dragOverIndex = null;
											}}
										>
											<div class="cat-info">
												<div class="cat-title-line">
													<strong title={entry.title || entry.name}
														>{entry.title || entry.name}</strong
													>
													<span class="mono-dur">{formatDuration(entry.durationSeconds)}</span>
												</div>
												<div class="cat-sub-line">
													<span class="cat-sub-text">
														{humanAssetTypeLabel(entry.assetType, entry.kind)} · {entry.creatorName ||
															'Showrunner'}
													</span>
													{#if entry.kind === 'bumper'}
														<span class="mini-badge warn"
															>{humanAssetTypeLabel(entry.assetType, entry.kind)}</span
														>
													{/if}
													{#if dlProgress}
														<span class="mini-badge ok">{dlProgress}</span>
													{:else if isCached}
														<span class="mini-badge ok">cached</span>
													{/if}
												</div>
											</div>
											<div class="cat-actions">
												<button
													type="button"
													class="btn-mini"
													onclick={() => void downloadAndOptionalAction(entry, 'audition')}
													aria-label={isCached ? 'Audition cached media' : 'Download and audition'}
												>
													<StudioIcon name={isCached ? 'play' : 'download'} size={14} />
												</button>
												<button
													type="button"
													class="btn-mini"
													disabled={!activeComp}
													onclick={() => void downloadAndOptionalAction(entry, 'crate')}
													aria-label="Download and add to crate"
												>
													<StudioIcon name="star" size={14} />
												</button>
												<button
													type="button"
													class="btn-mini"
													disabled={reviewOnly || !activeComp}
													onclick={() => void downloadAndOptionalAction(entry, 'add')}
													aria-label="Download and add to compilation"
												>
													<StudioIcon name="plus" size={14} />
												</button>
											</div>
										</li>
									{/each}
								</ul>
								{#if cloudNextOffset !== null}
									<button
										type="button"
										class="btn-ghost"
										disabled={cloudLoading}
										onclick={() => void loadCloudLibrary(cloudNextOffset!, true)}
									>
										More Showrunner results
									</button>
								{/if}
							{/if}
						{/if}
					</section>
				</aside>
			{/if}
		</div>
	{/if}
</div>

<ConceptArchitectDrawer
	open={conceptDrawerOpen}
	{comps}
	activeCompId={activeComp?.id ?? null}
	readOnly={reviewOnly}
	onClose={() => (conceptDrawerOpen = false)}
	onDraftMaterialized={async (compId, compTitle) => {
		await loadAll();
		activeCompId = compId;
		playerIndex = 0;
		auditionItem = null;
		conceptDrawerOpen = false;
		setStatus(`Opened drafted show ${compId} (${compTitle}).`, 'ok');
	}}
	onAddLocalClip={(catalogId) => {
		const target = catalogById.get(catalogId);
		if (target) {
			addCueToActive(target);
			setStatus(
				`Added "${target.title || target.name}" to ${activeComp?.id ?? 'active show'}.`,
				'ok'
			);
		}
	}}
	onOpenCodrive={onOpenCodrive
		? (prefillPrompt) => {
				conceptDrawerOpen = false;
				onOpenCodrive(prefillPrompt);
			}
		: undefined}
/>

<MetadataCorrectionsDrawer
	item={drawerItem}
	correction={drawerItem ? (corrections.entries[drawerItem.id] ?? null) : null}
	conflictLatest={drawerConflict}
	saving={drawerSaving}
	readOnly={reviewOnly}
	onClose={() => {
		drawerItemId = null;
		drawerConflict = null;
	}}
	onSave={handleSaveCorrection}
	onAudition={(item) => startAudition(item)}
	onSelectRelated={handleSelectRelatedClip}
/>

<ShowCompilerModals
	{modal}
	{comps}
	{catalogById}
	{planByCompId}
	programmingIssues={planStatus?.programming?.issues ?? []}
	activeCompId={activeComp?.id ?? null}
	approvalPending={planStatus?.approvalPending ?? false}
	{busy}
	statusMessage={statusBar}
	{broadcastChannels}
	{defaultChannelId}
	{broadcastRecords}
	{showrunnerBaseUrl}
	onClose={() => (modal = null)}
	onCreateCompilation={handleCreateCompilation}
	onStartRender={handleStartRender}
	onOpenAudit={openAuditModal}
	onOpenQueue={openQueueModal}
	onOpenRender={(purpose) => (modal = { kind: 'render', purpose })}
	onRefreshQueue={openQueueModal}
	onRemoveJob={async (log) => {
		const res = await showCompilerApi.removeRenderJob(log);
		if (!res.ok) setStatus(res.data.message ?? res.data.error ?? 'Could not remove job.', 'error');
		await openQueueModal();
	}}
	onPlayRendered={(compId, purpose) => {
		activeCompId = compId;
		auditionItem = null;
		playerSource = purpose === 'review' ? 'review' : 'rendered';
		ensureMonitorVisible();
		pendingAutoplay = true;
		modal = null;
	}}
	onOpenHandoff={async (compId) => openPlaylistModal(compId, true)}
	onPublishToBroadcast={handlePublishToBroadcast}
	onRefreshBroadcastStatus={async (compId) => {
		const res = await showCompilerApi.fetchBroadcastStatus({ compId, poll: true });
		if (res.ok && res.data.records?.[compId]) {
			broadcastRecords = { ...broadcastRecords, [compId]: res.data.records[compId] };
		}
	}}
	onAttachChannel={handleAttachChannel}
	onResolveConflict={resolveConflicts}
/>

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
	.compiler-shell {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		container-type: inline-size;
		container-name: compiler;
	}
	.compiler-shell.resizing {
		user-select: none;
	}
	.tabular {
		font-variant-numeric: tabular-nums;
	}
	.active-pill {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}
	.night-pill-btn {
		font-variant-numeric: tabular-nums;
	}
	.bar-sep {
		width: 1px;
		height: 14px;
		background: var(--color-border-subtle);
		margin: 0 0.1rem;
	}
	.overflow-menu-wrap {
		position: relative;
		display: inline-flex;
	}
	.dropdown-menu {
		position: absolute;
		top: calc(100% + var(--space-1));
		right: 0;
		z-index: var(--z-popover);
		min-width: 196px;
		padding: var(--space-1);
		border-radius: var(--radius-lg);
		background: var(--color-surface-glass-strong);
		border: 1px solid var(--color-border-strong);
		box-shadow: var(--shadow-dock);
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.dropdown-menu.wide {
		min-width: 230px;
	}
	.dropdown-item {
		width: 100%;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		padding: var(--space-1) var(--space-2);
		border: none;
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		text-align: left;
		cursor: pointer;
		white-space: nowrap;
	}
	.dropdown-item:hover:not(:disabled) {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}
	.dropdown-item.accent {
		color: var(--color-accent-interactive);
	}
	.dropdown-item.danger {
		color: var(--color-status-danger);
	}
	.dropdown-item:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
	.dropdown-divider {
		height: 1px;
		background: var(--color-border-subtle);
		margin: var(--space-1) 0;
	}
	.dropdown-field {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		padding: var(--space-1) var(--space-2);
	}
	.dropdown-field label {
		font-size: var(--text-2xs);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
		color: var(--color-text-muted);
	}
	.dropdown-field select {
		width: 100%;
		max-width: none;
	}
	.source-tabs,
	.transport,
	.comp-actions,
	.cue-buttons {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		flex-wrap: wrap;
	}
	.cat-actions {
		display: flex;
		align-items: center;
		gap: 0.3rem;
		flex-wrap: nowrap;
		flex-shrink: 0;
	}
	.source-tabs button.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}
	.video-offline-note {
		margin: 0;
		padding: var(--space-2) var(--space-3);
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		flex-wrap: wrap;
		font-size: var(--text-xs);
		color: var(--color-status-warn);
		background: var(--color-status-warn-soft);
		border: 1px solid var(--color-status-warn-border);
		border-radius: var(--radius-sm);
	}
	.video-offline-text {
		flex: 1 1 auto;
		min-width: 0;
	}
	.video-offline-actions {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-shrink: 0;
	}
	.video-offline-btn {
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-status-warn-border);
		background: var(--color-surface-raised);
		color: var(--color-text-primary);
		font: inherit;
		font-size: var(--text-caption);
		font-weight: var(--weight-semibold);
		cursor: pointer;
	}
	.video-offline-btn:hover {
		background: var(--color-surface-overlay);
	}
	.subview-body {
		flex: 1;
		min-height: 0;
		overflow: auto;
	}
	.subview-body.review-host {
		display: flex;
		flex-direction: column;
		overflow: hidden;
	}
	.empty-state {
		padding: 2rem;
		max-width: 600px;
		margin: 2rem auto;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
	}
	.compiler-grid {
		flex: 1;
		min-height: 0;
		display: grid;
		grid-template-columns: minmax(0, 1fr) 6px var(--catalog-col-width, 336px);
		gap: 0;
		padding: var(--density-pad-grid) var(--space-3);
		overflow: hidden;
	}
	.compiler-grid.catalog-collapsed {
		grid-template-columns: minmax(0, 1fr);
	}
	.catalog-resize-handle {
		cursor: col-resize;
		display: flex;
		align-items: center;
		justify-content: center;
		position: relative;
		z-index: var(--z-chrome);
	}
	.catalog-resize-handle::after {
		content: '';
		width: 2px;
		height: 36px;
		border-radius: var(--radius-full);
		background: var(--color-border-subtle);
		transition:
			background var(--duration-fast) var(--ease-standard),
			height var(--duration-fast) var(--ease-standard);
	}
	.catalog-resize-handle:hover::after {
		background: var(--color-accent-interactive);
		height: 56px;
	}
	.monitor-resize-handle {
		height: 6px;
		cursor: row-resize;
		display: flex;
		align-items: center;
		justify-content: center;
		margin: 0 calc(var(--density-pad-panel) * -1) calc(var(--density-pad-panel) * -1);
	}
	.monitor-resize-handle::after {
		content: '';
		width: 40px;
		height: 2px;
		border-radius: var(--radius-full);
		background: var(--color-border-subtle);
		transition:
			background var(--duration-fast) var(--ease-standard),
			width var(--duration-fast) var(--ease-standard);
	}
	.monitor-resize-handle:hover::after {
		background: var(--color-accent-interactive);
		width: 64px;
	}
	.video-stage {
		position: relative;
		width: 100%;
		display: flex;
		align-items: center;
		justify-content: center;
		overflow: hidden;
		background: var(--color-surface-sunken);
		border-radius: var(--radius-sm);
	}
	.video-frame-box {
		position: relative;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		max-height: var(--monitor-max-h, 430px);
		height: var(--monitor-max-h, 430px);
		aspect-ratio: 16 / 9;
		max-width: min(100%, calc(var(--monitor-max-h, 430px) * 16 / 9));
		overflow: hidden;
		cursor: pointer;
	}
	.sc-safe-action,
	.sc-safe-title,
	.sc-safe-vertical {
		position: absolute;
		pointer-events: none;
		z-index: 3;
	}
	.sc-safe-action {
		inset: 5%;
		border: 1px dashed var(--color-accent-interactive);
		opacity: 0.7;
	}
	.sc-safe-title {
		inset: 10%;
		border: 1px dashed var(--color-accent-signal);
		opacity: 0.65;
	}
	.sc-safe-vertical {
		top: 0;
		bottom: 0;
		left: 34.18%;
		right: 34.18%;
		border-left: 1px dashed var(--color-status-warn);
		border-right: 1px dashed var(--color-status-warn);
		opacity: 0.85;
	}
	.sc-timeline-scrubber {
		padding: 0.35rem 0.6rem 0.5rem;
		border-top: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
	}
	.sc-timeline-blocks {
		display: flex;
		width: 100%;
		height: 26px;
		border-radius: var(--radius-sm);
		overflow: hidden;
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-inset);
	}
	.sc-tl-block {
		min-width: 2px;
		flex-shrink: 1;
		height: 100%;
		padding: 0 0.35rem;
		border: 0;
		border-right: 1px solid var(--color-surface-bg);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		font-weight: var(--weight-medium);
		cursor: pointer;
		overflow: hidden;
		text-align: left;
		display: flex;
		align-items: center;
		transition:
			background var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard);
	}
	.sc-tl-block span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.sc-tl-block.bumper {
		background: var(--color-surface-tint-violet);
		color: var(--color-text-primary);
	}
	.sc-tl-block:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}
	.sc-tl-block.active {
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		font-weight: var(--weight-semibold);
	}
	.external-sync-banner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		padding: 0.45rem 1rem;
		font-size: var(--text-xs);
		background: var(--color-status-warn-soft);
		border-bottom: 1px solid var(--color-border-subtle);
		color: var(--color-status-warn);
	}
	.empty-actions {
		display: flex;
		gap: 0.5rem;
		flex-wrap: wrap;
		margin-top: 0.75rem;
	}
	@container compiler (max-width: 960px) {
		.compiler-grid {
			grid-template-columns: minmax(0, 1fr);
			gap: var(--density-gap-panel);
			overflow-y: auto;
		}
		.catalog-resize-handle {
			display: none;
		}
	}
	@container compiler (max-width: 740px) {
		.kbd-hint,
		.lufs-readout {
			display: none;
		}
		.cue-clock {
			display: none;
		}
	}
	.order-pane {
		display: flex;
		flex-direction: column;
		gap: var(--density-gap-panel);
		min-height: 0;
		overflow: hidden;
	}
	.order-pane > .player-card {
		flex-shrink: 0;
	}
	.order-pane > .comp-card {
		flex: 1;
		min-height: 0;
		overflow: hidden;
	}
	.catalog-pane {
		display: flex;
		flex-direction: column;
		gap: var(--density-gap-panel);
		min-height: 0;
		overflow: hidden;
	}
	.player-card,
	.comp-card,
	.crate-card,
	.library-card,
	.guided-empty-card {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		padding: var(--density-pad-panel);
		display: flex;
		flex-direction: column;
		gap: var(--density-gap-panel);
	}
	.player-card.mini {
		padding: 0.25rem var(--density-pad-panel);
		gap: 0;
	}
	.player-mini-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		min-height: 28px;
	}
	.mini-transport,
	.mini-right {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		flex-shrink: 0;
	}
	.mini-play-btn {
		color: var(--color-accent-interactive);
	}
	.mini-caption {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}
	.guided-empty-card {
		background:
			linear-gradient(102deg, var(--color-surface-card) 52%, var(--color-surface-tint-violet)),
			var(--color-surface-card);
		border-radius: var(--radius-xl);
		padding: clamp(1.25rem, 3vw, 2.2rem);
		gap: 0.85rem;
	}
	.guided-head h2 {
		margin: 0 0 0.35rem;
		font-size: var(--text-lg);
		font-weight: var(--weight-semibold);
		color: var(--color-text-primary);
	}
	.crate-card {
		flex-shrink: 0;
		max-height: 220px;
		overflow: hidden;
	}
	.crate-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
	}
	.crate-toggle {
		background: transparent;
		border: none;
		padding: 0;
		color: var(--color-text-primary);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.crate-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
		overflow-y: auto;
		min-height: 0;
	}
	.library-card {
		flex: 1;
		min-height: 0;
		overflow: hidden;
	}
	.player-bar {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
		flex-wrap: wrap;
	}
	.player-card video {
		width: 100%;
		height: 100%;
		max-height: var(--monitor-max-h, 430px);
		object-fit: contain;
		display: block;
		background: var(--color-surface-sunken);
		border-radius: var(--radius-sm);
	}
	.player-card.expanded video {
		max-height: var(--monitor-max-h, 540px);
	}
	.video-empty {
		height: 78px;
		padding: 0 1rem;
		text-align: center;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.3rem;
		background: var(--color-surface-sunken);
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		border-radius: var(--radius-sm);
	}
	.player-caption {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
		flex-wrap: wrap;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}
	.caption-label {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.caption-right {
		display: flex;
		align-items: center;
		gap: 0.65rem;
		flex-shrink: 0;
	}
	.prog-clock,
	.mono-dur,
	.mono-id {
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums;
	}
	.prog-clock {
		color: var(--color-text-secondary);
		font-weight: var(--weight-medium);
	}
	.comp-head {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		flex-shrink: 0;
		padding-bottom: var(--space-2);
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.comp-title-row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		flex-wrap: wrap;
	}
	.comp-title-input {
		flex: 1 1 200px;
		min-width: 160px;
		font-size: var(--text-md);
		font-weight: var(--weight-semibold);
		line-height: var(--leading-snug);
		background: transparent;
		border: 1px solid transparent;
		border-radius: var(--radius-sm);
		color: var(--color-text-primary);
		padding: 0.25rem 0.45rem;
		transition:
			background var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard);
	}
	.comp-title-input:hover:not(:disabled),
	.comp-title-input:focus {
		background: var(--color-surface-inset);
		border-color: var(--color-border-strong);
	}
	.comp-inline-meta {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		flex-wrap: wrap;
		font-size: var(--text-caption);
		color: var(--color-text-muted);
	}
	.comp-meta-left {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
		min-width: 0;
	}
	.comp-layout-controls {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		margin-left: auto;
		flex-shrink: 0;
	}
	.timeline-zoom-cluster {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 2px 6px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
	}
	.zoom-step-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 20px;
		height: 20px;
		padding: 0;
		border: none;
		border-radius: var(--radius-sm);
		background: transparent;
		color: var(--color-text-muted);
		cursor: pointer;
	}
	.zoom-step-btn:hover:not(:disabled) {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}
	.zoom-step-btn:disabled {
		opacity: 0.35;
		cursor: not-allowed;
	}
	.timeline-zoom-slider {
		width: 72px;
		height: 4px;
		accent-color: var(--color-accent-interactive);
		cursor: pointer;
		margin: 0;
	}
	.zoom-pct-btn {
		border: none;
		background: transparent;
		padding: 0 3px;
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		font-variant-numeric: tabular-nums;
		color: var(--color-text-secondary);
		cursor: pointer;
		min-width: 34px;
		text-align: center;
	}
	.zoom-pct-btn:hover {
		color: var(--color-accent-interactive);
	}
	.order-view-switch {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		padding: 2px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
	}
	.view-switch-btn {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		height: 22px;
		padding: 0 8px;
		border: 1px solid transparent;
		border-radius: var(--radius-sm);
		background: transparent;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		font-weight: var(--weight-medium);
		cursor: pointer;
		white-space: nowrap;
		transition:
			background-color var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard);
	}
	.view-switch-btn:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}
	.view-switch-btn.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		font-weight: var(--weight-semibold);
	}
	.meta-subtle {
		font-size: var(--text-caption);
		color: var(--color-text-muted);
		white-space: nowrap;
	}
	.clickable-chip {
		cursor: pointer;
	}
	.comp-quick-actions {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		flex-shrink: 0;
	}
	.duration-meter {
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
		min-width: 122px;
	}
	.meter-label {
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums;
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
		text-align: right;
	}
	.meter-track {
		height: 6px;
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-full);
		overflow: hidden;
	}
	.meter-fill {
		height: 100%;
		background: var(--color-accent-interactive);
		border-radius: var(--radius-full);
		transition: width var(--duration-base) var(--ease-standard);
	}
	.meter-fill.target {
		background: var(--color-status-ok);
	}
	.meter-fill.over {
		background: var(--color-status-warn);
	}
	.comp-meta {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		flex-wrap: wrap;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}
	.chip {
		padding: 0.1rem 0.5rem;
		border-radius: var(--radius-full);
		background: var(--color-surface-overlay);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
	}
	.sc-status-banner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
	}
	.status-dismiss {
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
	.status-dismiss:hover {
		opacity: 1;
		background: var(--color-surface-overlay);
	}
	.chip.warn {
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}
	.chip.ok {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}
	.chip.signal {
		background: var(--color-accent-signal-soft);
		color: var(--color-accent-signal);
	}
	.chip.danger {
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}
	.chip.info {
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}
	.diag-banner {
		display: flex;
		align-items: baseline;
		gap: 0.45rem;
		flex-wrap: wrap;
		padding: 0.45rem 0.65rem;
		border-radius: var(--radius-sm);
		font-size: var(--text-xs);
		border: 1px solid var(--color-border-subtle);
	}
	.diag-banner.error {
		background: var(--color-status-danger-soft);
		border-color: var(--color-status-danger-border);
		color: var(--color-status-danger);
	}
	.diag-banner.warn {
		background: var(--color-status-warn-soft);
		border-color: var(--color-status-warn-border);
		color: var(--color-status-warn);
	}
	.delivery-box {
		background: var(--color-surface-raised);
		border: 1px solid var(--color-accent-signal);
		border-radius: var(--radius-sm);
		padding: 0.6rem;
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		font-size: var(--text-xs);
	}
	.delivery-links {
		display: flex;
		gap: 0.75rem;
		flex-wrap: wrap;
		align-items: center;
	}
	.delivery-links a {
		color: var(--color-accent-interactive);
	}
	.cue-list,
	.picker-results {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}
	.cue-list {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
		overflow-x: hidden;
	}
	.catalog-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0;
		flex: 1;
		min-height: 0;
		overflow-y: auto;
	}
	@container compiler (max-width: 1180px) {
		/* Scroll the workspace when the monitor and controls exceed the available
		   height. Reserve space for two cues instead of collapsing the lists. */
		.compiler-grid {
			overflow-y: auto;
		}
		.video-frame-box {
			height: auto;
		}
		.order-pane,
		.catalog-pane {
			min-height: auto;
			overflow: visible;
		}
		.order-pane > .comp-card,
		.catalog-pane > .library-card {
			min-height: min-content;
		}
		.cue-list,
		.catalog-list {
			flex: 1 0 120px;
		}
	}
	.cue-row-wrap {
		display: flex;
		flex-direction: column;
		background: transparent;
		border: none;
		border-bottom: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-none);
		transition:
			background-color var(--duration-fast) var(--ease-standard),
			opacity var(--duration-fast) var(--ease-standard);
	}
	.cue-row-wrap:hover {
		background: var(--color-surface-raised);
	}
	.cue-row-wrap.is-dragging {
		opacity: 0.45;
	}
	.cue-row-wrap.active {
		background: var(--color-accent-interactive-soft);
	}
	.cue-row-wrap.drag-over {
		border-top: 2px solid var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
	}
	.cue-row {
		position: relative;
		display: grid;
		grid-template-columns: 16px 24px minmax(0, 1fr) auto auto auto;
		align-items: center;
		gap: 0.6rem;
		padding: var(--density-row-py) var(--density-row-px);
		line-height: var(--leading-snug);
		cursor: pointer;
	}
	.cue-row.review-only {
		grid-template-columns: 24px minmax(0, 1fr) auto auto auto;
	}
	.drag-handle {
		cursor: grab;
		color: var(--color-text-muted);
		font-size: var(--text-caption);
		opacity: 0;
		transition: opacity var(--duration-fast) var(--ease-standard);
	}
	.cue-row-wrap:hover .drag-handle,
	.cue-row-wrap:focus-within .drag-handle,
	.cue-row-wrap.active .drag-handle {
		opacity: 0.75;
	}
	.cue-buttons {
		position: absolute;
		right: var(--density-row-px);
		top: 50%;
		transform: translateY(-50%);
		display: inline-flex;
		align-items: center;
		gap: 3px;
		padding: 2px var(--space-2);
		border-radius: var(--radius-md);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-strong);
		opacity: 0;
		pointer-events: none;
		transition: opacity var(--duration-fast) var(--ease-standard);
		z-index: var(--z-sticky);
	}
	.cue-row-wrap:hover .cue-buttons,
	.cue-row-wrap:focus-within .cue-buttons,
	.cue-buttons.menu-open {
		opacity: 1;
		pointer-events: auto;
	}
	.cue-row-wrap:hover .cue-badges,
	.cue-row-wrap:hover .cue-clock,
	.cue-row-wrap:hover .cue-dur,
	.cue-row-wrap:focus-within .cue-badges,
	.cue-row-wrap:focus-within .cue-clock,
	.cue-row-wrap:focus-within .cue-dur,
	.cue-row.menu-open .cue-badges,
	.cue-row.menu-open .cue-clock,
	.cue-row.menu-open .cue-dur {
		opacity: 0;
		pointer-events: none;
	}
	.cue-idx,
	.cue-clock,
	.cue-dur {
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums;
		font-size: var(--text-caption);
		color: var(--color-text-muted);
		transition: opacity var(--duration-fast) var(--ease-standard);
	}
	.cue-main {
		text-align: left;
		background: transparent;
		border: none;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.18rem;
		min-width: 0;
		cursor: pointer;
	}
	.cue-name {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		min-width: 0;
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
		line-height: 1.32;
		color: var(--color-text-primary);
	}
	.cue-title-text {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.cue-sub {
		font-size: var(--text-caption);
		line-height: 1.32;
		color: var(--color-text-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.safety-dot {
		display: inline-block;
		width: 7px;
		height: 7px;
		border-radius: var(--radius-full);
		flex-shrink: 0;
		background: var(--color-text-faint);
	}
	.safety-dot.clear {
		background: var(--color-status-ok);
	}
	.safety-dot.warn {
		background: var(--color-status-warn);
	}
	.safety-dot.danger {
		background: var(--color-status-danger);
	}
	.gap-chip {
		padding: 0.1rem 0.42rem;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
		font-size: var(--text-2xs);
		font-weight: var(--weight-medium);
		cursor: pointer;
		white-space: nowrap;
	}
	.inline-meta-panel {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.45rem 0.65rem;
		padding: 0.55rem 0.65rem;
		border-top: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		border-bottom-left-radius: var(--radius-sm);
		border-bottom-right-radius: var(--radius-sm);
	}
	.inline-meta-panel label {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.inline-meta-actions {
		grid-column: 1 / -1;
		display: flex;
		justify-content: flex-end;
		gap: 0.45rem;
	}
	.drop-end-zone {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.6rem;
		padding: 0.5rem 0.7rem;
		border: 1px dashed var(--color-border-strong);
		border-radius: var(--radius-sm);
		font-size: var(--text-xs);
		color: var(--color-text-muted);
		background: var(--color-surface-inset);
		transition:
			border-color var(--duration-fast) var(--ease-standard),
			background-color var(--duration-fast) var(--ease-standard);
	}
	.drop-end-zone.drag-over {
		border-color: var(--color-accent-signal);
		background: var(--color-accent-signal-soft);
		color: var(--color-text-primary);
	}
	.inline-picker {
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		padding: 0.6rem;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}
	.picker-head {
		display: flex;
		gap: 0.4rem;
		align-items: center;
	}
	.picker-head input {
		flex: 1;
	}
	.picker-results {
		max-height: 240px;
		overflow-y: auto;
	}
	.picker-choice {
		width: 100%;
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
		text-align: left;
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-sm);
		padding: 0.35rem 0.5rem;
		cursor: pointer;
	}
	.picker-choice:hover {
		border-color: var(--color-accent-interactive);
	}
	.picker-choice-main {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.picker-choice-main strong {
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.picker-choice-main small {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.library-filters {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		flex-shrink: 0;
	}
	.filter-row {
		display: flex;
		gap: 0.35rem;
	}
	.filter-row select {
		flex: 1;
		min-width: 0;
	}
	.list-meta {
		display: flex;
		justify-content: space-between;
		align-items: center;
		font-size: var(--text-caption);
		font-variant-numeric: tabular-nums;
		color: var(--color-text-muted);
		flex-shrink: 0;
	}
	.pager-btns {
		display: inline-flex;
		gap: 0.3rem;
	}
	.catalog-row {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.45rem;
		padding: var(--density-row-py) var(--density-row-px);
		background: transparent;
		border: none;
		border-bottom: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-none);
		line-height: 1.35;
		transition: background-color var(--duration-fast) var(--ease-standard);
	}
	.catalog-row:hover {
		background: var(--color-surface-raised);
	}
	.catalog-row[draggable='true'] {
		cursor: grab;
	}
	.catalog-row[draggable='true']:active {
		cursor: grabbing;
	}
	.catalog-row.in-order {
		background: var(--color-surface-tint-subtle);
	}
	.catalog-row.auditioning {
		background: var(--color-accent-interactive-soft);
	}
	.cat-info,
	.cat-play-body {
		min-width: 0;
		flex: 1;
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
	}
	.cat-play-body {
		text-align: left;
		background: transparent;
		border: none;
		padding: 0;
		color: inherit;
		cursor: pointer;
	}
	.cat-play-body:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: 2px;
		border-radius: var(--radius-sm);
	}
	.cat-reveal-btn {
		opacity: 0;
		transition: opacity var(--duration-fast) var(--ease-standard);
	}
	.catalog-row:hover .cat-reveal-btn,
	.catalog-row:focus-within .cat-reveal-btn,
	.catalog-row.auditioning .cat-reveal-btn {
		opacity: 1;
	}
	.cat-add-btn {
		opacity: 0.8;
		color: var(--color-accent-interactive);
	}
	.catalog-row:hover .cat-add-btn {
		opacity: 1;
	}
	.cat-title-line {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		min-width: 0;
		line-height: 1.32;
	}
	.cat-title-line strong {
		flex: 1;
		min-width: 0;
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		color: var(--color-text-primary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.cat-title-line .mono-dur {
		font-size: var(--text-caption);
		color: var(--color-text-muted);
		flex-shrink: 0;
	}
	.cat-sub-line {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		flex-wrap: nowrap;
		font-size: var(--text-caption);
		line-height: 1.32;
		color: var(--color-text-muted);
		min-width: 0;
	}
	.cat-sub-text {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}
	.mini-badge {
		padding: 0.04rem 0.34rem;
		border-radius: var(--radius-full);
		background: var(--color-surface-overlay);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		white-space: nowrap;
	}
	.mini-badge.ok {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}
	.mini-badge.signal {
		background: var(--color-accent-signal-soft);
		color: var(--color-accent-signal);
	}
	.mini-badge.info {
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}
	.mini-badge.warn {
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}
	.mini-badge.danger {
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}
	.mini-badge.muted {
		background: var(--color-surface-overlay);
		color: var(--color-text-secondary);
	}
	.cloud-notice,
	.hint {
		font-size: var(--text-xs);
		color: var(--color-text-muted);
		margin: 0;
	}
	select,
	input[type='search'],
	input[type='text'] {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		color: var(--color-text-primary);
		padding: 0.35rem 0.5rem;
		font-size: var(--text-xs);
	}
	.toolbar-btn {
		white-space: nowrap;
		flex-shrink: 0;
	}
	.comp-select {
		max-width: 240px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.source-tabs button {
		cursor: pointer;
		border-radius: var(--radius-sm);
		padding: 0.32rem 0.62rem;
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
	}
	.kbd-hint {
		font-size: var(--text-caption);
		color: var(--color-text-muted);
		white-space: nowrap;
	}
	.cue-row-wrap.is-bumper {
		background: var(--color-surface-tint-violet-subtle);
		border-color: var(--color-border-tint-violet);
	}
	.cue-badges {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		flex-shrink: 0;
	}
	.role-pill {
		padding: 0.1rem 0.45rem;
		border-radius: var(--radius-full);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-overlay);
		color: var(--color-text-secondary);
		white-space: nowrap;
	}
	.role-pill.bumper {
		border-color: var(--color-border-tint-violet);
		background: var(--color-surface-tint-violet);
		color: var(--color-brand-accent);
		cursor: pointer;
	}
	.search-bar-row {
		align-items: center;
	}
	.search-flex {
		flex: 1;
		min-width: 0;
	}
	.active-filter-btn {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}
	.advanced-filters {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		padding: 0.45rem;
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-sm);
	}
	.active-filter-strip {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.4rem;
		padding: 0.25rem 0.45rem;
		font-size: var(--text-2xs);
		color: var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
		border-radius: var(--radius-sm);
	}
	.discovery-pill-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.3rem;
		padding-top: 0.15rem;
	}
	.transition-default-select {
		max-width: 14rem;
		padding: 0.28rem 0.5rem;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-raised);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
	}
	.pacing-advice-banner {
		margin-bottom: 0.5rem;
		padding: 0.6rem 0.75rem;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		display: flex;
		flex-direction: column;
		gap: 0.45rem;
	}
	.pacing-advice-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.6rem;
		flex-wrap: wrap;
	}
	.pacing-advice-summary {
		display: block;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		margin-top: 0.1rem;
	}
	.pacing-advice-btns {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
	}
	.pacing-advice-list {
		margin: 0;
		padding: 0;
		list-style: none;
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}
	.pacing-advice-list li {
		display: flex;
		align-items: baseline;
		gap: 0.45rem;
	}
	.cue-boundary-strip {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		padding: 0.25rem 0.65rem 0.3rem 2.4rem;
		border-top: 1px dashed var(--color-border-subtle);
		font-size: var(--text-caption);
		color: var(--color-text-muted);
	}
	.boundary-arrow {
		opacity: 0.65;
	}
	.boundary-select {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		max-width: 19rem;
		padding: 0.16rem 0.5rem;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-bg);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		cursor: pointer;
	}
	.boundary-select:hover:not(:disabled) {
		border-color: var(--color-border-strong);
		color: var(--color-text-primary);
	}
	.boundary-select.custom {
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
	}
	.boundary-glyph {
		font-size: var(--text-xs);
		line-height: 1;
	}
	.boundary-badge {
		font-family: var(--font-mono);
		opacity: 0.85;
	}
	.boundary-note {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.night-lineup-bar {
		padding: 0.55rem 1rem;
		border-bottom: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
		display: flex;
		flex-direction: column;
		gap: 0.45rem;
		flex-shrink: 0;
	}
	.night-lineup-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		flex-wrap: wrap;
	}
	.night-summary-pills,
	.night-head-actions {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		flex-wrap: wrap;
		font-size: var(--text-xs);
	}
	.night-cards-scroll {
		display: flex;
		gap: 0.45rem;
		overflow-x: auto;
		padding-bottom: 0.2rem;
	}
	.night-card {
		flex: 0 0 auto;
		width: 14.5rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface-card);
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		overflow: hidden;
		transition:
			border-color var(--duration-fast) var(--ease-standard),
			background-color var(--duration-fast) var(--ease-standard);
	}
	.night-card:hover {
		border-color: var(--color-border-strong);
	}
	.night-card.active {
		border-color: var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
	}
	.night-card-select {
		all: unset;
		box-sizing: border-box;
		width: 100%;
		min-width: 0;
		cursor: pointer;
		padding: 0.45rem 0.55rem;
		display: flex;
		flex-direction: column;
		gap: 0.22rem;
	}
	.night-card-select:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: -2px;
	}
	.night-card-top {
		display: flex;
		align-items: baseline;
		gap: 0.35rem;
		min-width: 0;
		font-size: var(--text-xs);
	}
	.night-order-num {
		font-size: var(--text-2xs);
		font-variant-numeric: tabular-nums;
		color: var(--color-text-muted);
		font-weight: var(--weight-bold);
	}
	.night-card-title {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: var(--text-xs);
	}
	.night-card-meta {
		font-size: var(--text-caption);
		font-variant-numeric: tabular-nums;
		color: var(--color-text-muted);
		display: flex;
		gap: 0.25rem;
		flex-wrap: wrap;
	}
	.night-card-badges {
		display: flex;
		gap: 0.28rem;
		flex-wrap: wrap;
	}
	.night-card-controls {
		display: flex;
		justify-content: flex-end;
		gap: 0.2rem;
		padding: 0.2rem 0.4rem;
		border-top: 1px solid var(--color-border-subtle);
		background: var(--color-surface-inset);
	}
	.meter-head-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.35rem;
	}
	.target-min-select,
	.move-comp-select {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-sm);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		padding: 0.1rem 0.28rem;
	}
	.move-comp-select {
		max-width: 6.2rem;
	}
	.concept-btn {
		border-color: var(--color-border-tint-violet);
		background: var(--color-surface-tint-violet-subtle);
		color: var(--color-brand-accent);
	}
	.concept-ribbon {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-tint-violet);
		background: var(--color-surface-tint-violet-subtle);
		flex-shrink: 0;
	}
	.concept-toggle-btn {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		background: transparent;
		border: none;
		padding: 0;
		font-size: var(--text-caption);
		font-weight: var(--weight-semibold);
		color: var(--color-brand-accent);
		cursor: pointer;
	}
	.concept-chevron {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
	}
	.concept-ribbon-main {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		min-width: 0;
	}
	.concept-ribbon-head {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}
	.concept-notes {
		font-size: var(--text-caption);
		color: var(--color-text-muted);
	}
	.concept-brief {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		line-height: var(--leading-snug);
	}
	.btn-concept-pull {
		flex-shrink: 0;
		font-size: var(--text-caption);
	}
	.concept-ribbon-actions {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		flex-wrap: wrap;
		flex-shrink: 0;
	}
	.concept-v4-pill {
		display: inline-flex;
		align-items: center;
		padding: 1px var(--space-2);
		border-radius: var(--radius-full);
		font-size: var(--text-2xs);
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums;
		font-weight: var(--weight-semibold);
		color: var(--color-brand-accent);
		background: var(--color-surface-tint-violet);
		border: 1px solid var(--color-border-tint-violet);
	}
	.concept-trace-details {
		margin-top: var(--space-1);
		font-size: var(--text-caption);
		color: var(--color-text-muted);
	}
	.concept-trace-details summary {
		cursor: pointer;
		color: var(--color-text-secondary);
	}
	.concept-trace-list {
		display: flex;
		flex-direction: column;
		gap: 2px;
		margin-top: var(--space-1);
		padding-left: var(--space-2);
		border-left: 2px solid var(--color-border-tint-violet);
	}
	.concept-trace-item strong {
		color: var(--color-brand-accent);
		font-family: var(--font-mono);
		margin-right: var(--space-1);
	}
	.cue-rationale {
		display: block;
		font-size: var(--text-2xs);
		color: var(--color-brand-accent);
		margin-top: 2px;
	}
	.ai-hits-panel {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-2);
		margin-bottom: var(--space-2);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-tint-violet);
		background: var(--color-surface-sunken);
	}
	.ai-hits-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: var(--text-caption);
		font-weight: var(--weight-semibold);
		color: var(--color-brand-accent);
	}
	.ai-hits-muted {
		font-size: var(--text-caption);
		color: var(--color-text-muted);
		margin: 0;
	}
	.ai-hits-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		max-height: 260px;
		overflow-y: auto;
	}
	.ai-hit-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		padding: var(--space-2);
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
	}
	.ai-hit-main {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}
	.ai-hit-main strong {
		font-size: var(--text-xs);
		color: var(--color-text-primary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.ai-hit-sub,
	.ai-hit-pitch {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.ai-hit-actions {
		display: flex;
		gap: var(--space-1);
		flex-shrink: 0;
	}
	.offline-pill {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.catalog-row.offline-item {
		opacity: 0.62;
	}
</style>
