<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import { StationSubnav } from '$lib/components/shared';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import AgentStudioCoPilot from './AgentStudioCoPilot.svelte';
	import CompilationWorkspace from './CompilationWorkspace.svelte';
	import StudioWorkspace from './StudioWorkspace.svelte';
	import MetadataCorrectionsDrawer from './show-compiler/MetadataCorrectionsDrawer.svelte';
	import ShowCompilerModals, { type ActiveCompilerModal } from './show-compiler/ShowCompilerModals.svelte';
	import './show-compiler/studio-controls.css';
	import {
		formatDuration,
		formatTimecode,
		loadSessionDrafts,
		loadWorkingCrates,
		matchesCatalogSearch,
		saveSessionDrafts,
		saveWorkingCrates,
		showCompilerApi,
		type CatalogItem,
		type CompItemRef,
		type CompilationRecord,
		type CorrectionEntry,
		type CorrectionsState,
		type CueRole,
		type DeliveryPackageResult,
		type PlanStatusResponse,
		type ShowrunnerCloudEntry,
		type ShowrunnerDownloadJob
	} from '$lib/show-compiler/client';

	type SubView = 'order' | 'nle' | 'bumper';
	type LibrarySource = 'local' | 'published' | 'private' | 'cached';
	type PlayerSource = 'playlist' | 'review' | 'rendered';

	interface Props {
		initialSubView?: SubView;
		onDraftStateChange?: (state: { dirty: boolean; summary?: string }) => void;
		onNavigateStation?: (station: string, options?: { finalReview?: boolean; projectId?: string; tab?: string }) => void;
		embedded?: boolean;
	}

	let {
		initialSubView = 'order',
		onDraftStateChange,
		onNavigateStation,
		embedded = false
	}: Props = $props();

	let subView = $derived<SubView>(initialSubView);

	let loading = $state(true);
	let loadError = $state('');
	let resolvedOut = $state('');
	let initializing = $state(false);
	let copilotOpen = $state(false);
	let externalRevisionNotice = $state<number | null>(null);
	let statusBar = $state('');
	let busy = $state(false);

	let revision = $state(0);
	let comps = $state<CompilationRecord[]>([]);
	let savedComps = $state<Map<string, CompilationRecord>>(new Map());
	let dirtyIds = $state<Set<string>>(new Set());
	let activeCompId = $state<string | null>(null);
	let catalogItems = $state<CatalogItem[]>([]);
	let corrections = $state<CorrectionsState>({
		schema: 'aimvs-dj-sets-corrections/v1',
		revision: 0,
		updatedAt: null,
		entries: {}
	});
	let planStatus = $state<PlanStatusResponse | null>(null);
	let deliveryByComp = $state<Record<string, DeliveryPackageResult>>({});

	// Preview player state
	let playerSource = $state<PlayerSource>('playlist');
	let playerIndex = $state(0);
	let playerMuted = $state(true);
	let videoEl = $state<HTMLVideoElement | null>(null);
	let auditionItem = $state<CatalogItem | null>(null);
	let videoError = $state('');

	// Catalog & Showrunner library state
	let librarySource = $state<LibrarySource>('local');
	let searchQuery = $state('');
	let kindFilter = $state<'' | 'clip' | 'bumper'>('');
	let genreFilter = $state('');
	let durationFilter = $state<'' | 'short' | 'standard' | 'long'>('');
	let safetyFilter = $state<'' | 'clear' | 'attention'>('');
	let sortBy = $state<'title' | 'creator' | 'shortest' | 'longest'>('title');
	let reviewFilter = $state<'' | 'gaps' | 'sent_back' | 'resolved'>('');
	let syncingLocal = $state(false);
	let localPage = $state(0);
	const LOCAL_PAGE_SIZE = 100;

	let cloudItems = $state<ShowrunnerCloudEntry[]>([]);
	let cloudTotal = $state(0);
	let cloudNextOffset = $state<number | null>(null);
	let cloudNotice = $state('');
	let cloudLoading = $state(false);
	let downloadJobs = $state<Record<string, ShowrunnerDownloadJob>>({});
	let workingCrates = $state<Record<string, string[]>>({});

	// Inline cue picker state
	let pickerTarget = $state<{ compId: string; index: number | null; cueKind: 'clip' | 'bumper' | 'opening' | 'signoff' | 'premiere' } | null>(null);
	let pickerQuery = $state('');

	// Modals & Drawer state
	let modal = $state<ActiveCompilerModal>(null);
	let drawerItemId = $state<string | null>(null);
	let drawerSaving = $state(false);
	let drawerConflict = $state<CorrectionEntry | null>(null);
	let dragIndex = $state<number | null>(null);
	let pendingConflicts = $state<Array<{ id: string; local: CompilationRecord; latest: CompilationRecord }>>([]);

	let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
	let searchTimer: ReturnType<typeof setTimeout> | null = null;
	const pollTimers = new SvelteMap<string, ReturnType<typeof setInterval>>();

	const catalogById = $derived(new Map(catalogItems.map((item) => [item.id, item])));
	const planByCompId = $derived(new Map((planStatus?.comps ?? []).map((entry) => [entry.compId, entry])));
	const activeComp = $derived(comps.find((c) => c.id === activeCompId) ?? comps[0] ?? null);
	const activeSummary = $derived(activeComp ? planByCompId.get(activeComp.id) ?? null : null);
	const drawerItem = $derived(drawerItemId ? catalogById.get(drawerItemId) ?? null : null);
	const activeCrateIds = $derived(activeComp ? workingCrates[activeComp.id] ?? [] : []);

	const activeItems = $derived.by<CompItemRef[]>(() => {
		if (!activeComp) return [];
		if (Array.isArray(activeComp.items)) return activeComp.items;
		return activeComp.clipIds.map((id) => ({ id, kind: 'clip' as const }));
	});

	const availableGenres = $derived.by(() => {
		const genres = new SvelteSet<string>();
		for (const item of catalogItems) {
			const g = (corrections.entries[item.id]?.genre ?? item.genre ?? '').trim();
			if (g) genres.add(g);
		}
		return [...genres].sort((a, b) => a.localeCompare(b));
	});

	const hasActiveLocalFilters = $derived(
		Boolean(searchQuery.trim() || kindFilter || genreFilter || durationFilter || safetyFilter || reviewFilter)
	);

	function clearLocalFilters(): void {
		searchQuery = '';
		kindFilter = '';
		genreFilter = '';
		durationFilter = '';
		safetyFilter = '';
		reviewFilter = '';
		localPage = 0;
	}

	const filteredLocalCatalog = $derived.by(() => {
		const filtered = catalogItems.filter((item) => {
			if (kindFilter && item.kind !== kindFilter) return false;
			if (!matchesCatalogSearch(item, searchQuery)) return false;
			const corr = corrections.entries[item.id];
			if (genreFilter) {
				const itemGenre = (corr?.genre ?? item.genre ?? '').trim();
				if (itemGenre !== genreFilter) return false;
			}
			if (durationFilter) {
				const d = item.durationSeconds ?? 0;
				if (durationFilter === 'short' && !(d > 0 && d < 180)) return false;
				if (durationFilter === 'standard' && !(d >= 180 && d <= 360)) return false;
				if (durationFilter === 'long' && !(d > 360)) return false;
			}
			if (safetyFilter) {
				const safety = (item.safetyStatus ?? item.safety ?? 'unknown').toLowerCase();
				if (safetyFilter === 'clear' && safety !== 'clear') return false;
				if (safetyFilter === 'attention' && safety !== 'needs_review' && safety !== 'blocked') {
					return false;
				}
			}
			if (reviewFilter === 'sent_back') return corr?.review?.state === 'sent_back';
			if (reviewFilter === 'resolved') return corr?.review?.state === 'resolved';
			if (reviewFilter === 'gaps') {
				if (item.kind !== 'clip') return false;
				const creator = corr?.creatorName ?? item.creatorName ?? item.artist;
				const cDid = corr?.creatorDid ?? item.creatorDid;
				const contentDid = corr?.contentDid ?? item.contentDid;
				return !creator || !cDid || !contentDid;
			}
			return true;
		});
		return filtered.sort((a, b) => {
			if (sortBy === 'shortest') return (a.durationSeconds ?? 0) - (b.durationSeconds ?? 0);
			if (sortBy === 'longest') return (b.durationSeconds ?? 0) - (a.durationSeconds ?? 0);
			if (sortBy === 'creator') {
				const ca = a.creatorName || a.artist || '';
				const cb = b.creatorName || b.artist || '';
				return ca.localeCompare(cb) || (a.title || a.name).localeCompare(b.title || b.name);
			}
			return (a.title || a.name).localeCompare(b.title || b.name);
		});
	});

	const pagedLocalCatalog = $derived(
		filteredLocalCatalog.slice(localPage * LOCAL_PAGE_SIZE, (localPage + 1) * LOCAL_PAGE_SIZE)
	);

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
		const cue = activeItems[playerIndex];
		if (!cue) return '';
		const item = catalogById.get(cue.id);
		if (!item) return '';
		return showCompilerApi.mediaUrlForPath(item.browserPreview?.path || item.path);
	});

	const activeCueLabel = $derived.by(() => {
		if (auditionItem) return `Auditioning: ${auditionItem.title || auditionItem.name}`;
		if (playerSource === 'review') return 'Review render';
		if (playerSource === 'rendered') return 'Broadcast / draft render';
		const cue = activeItems[playerIndex];
		if (!cue) return 'No cues in order';
		const item = catalogById.get(cue.id);
		return `${playerIndex + 1}/${activeItems.length} · ${item?.title || item?.name || cue.id}`;
	});

	$effect(() => {
		void activePlayerUrl;
		videoError = '';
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

	async function loadAll() {
		loading = true;
		loadError = '';
		try {
			const [stateRes, catRes, corrRes, planRes] = await Promise.all([
				showCompilerApi.fetchState(),
				showCompilerApi.fetchCatalog(),
				showCompilerApi.fetchCorrections(),
				showCompilerApi.fetchPlan()
			]);
			if (!stateRes.ok || !catRes.ok) {
				resolvedOut = stateRes.data?.out ?? '';
				loadError =
					stateRes.status === 404
						? 'No show-compiler drafts directory initialized yet (missing state-v2.json / catalog-v2.json in DJ_SETS_OUT).'
						: 'Could not load show compiler state from local Studio API.';
				loading = false;
				return;
			}
			resolvedOut = stateRes.data.out ?? '';
			externalRevisionNotice = null;
			revision = stateRes.data.revision;
			comps = stateRes.data.comps;
			savedComps = new Map(stateRes.data.comps.map((c) => [c.id, cloneComp(c)]));
			catalogItems = catRes.data.items ?? [];
			if (corrRes.ok) corrections = corrRes.data;
			if (planRes.ok) planStatus = planRes.data;
			if (!activeCompId || !comps.some((c) => c.id === activeCompId)) {
				activeCompId = comps[0]?.id ?? null;
			}
			restoreDraftsFromSession();
			attachRunningRenderWatchers();
		} catch (error) {
			loadError = error instanceof Error ? error.message : 'Failed to connect to local show compiler.';
		} finally {
			loading = false;
		}
	}

	function restoreDraftsFromSession() {
		const drafts = loadSessionDrafts();
		if (!drafts.length) return;
		const nextDirty = new SvelteSet(dirtyIds);
		comps = comps.map((comp) => {
			const match = drafts.find((d) => d.after.id === comp.id);
			if (!match) return comp;
			nextDirty.add(comp.id);
			return match.after;
		});
		dirtyIds = nextDirty;
	}

	function attachRunningRenderWatchers() {
		for (const summary of planStatus?.comps ?? []) {
			if (summary.renderJob?.status === 'running' && summary.renderJob.log) {
				watchRenderJob(summary.renderJob.log);
			}
		}
	}

	function watchRenderJob(log: string) {
		if (pollTimers.has(log)) return;
		const timer = setInterval(async () => {
			const res = await showCompilerApi.fetchRenderJob(log);
			if (!res.ok || res.data.status !== 'running') {
				clearInterval(timer);
				pollTimers.delete(log);
				const planRes = await showCompilerApi.fetchPlan();
				if (planRes.ok) planStatus = planRes.data;
				statusBar =
					res.data?.status === 'complete'
						? 'Render job complete.'
						: `Render job finished (${res.data?.status ?? 'done'}).`;
			}
		}, 3000);
		pollTimers.set(log, timer);
	}

	function markDirty(compId: string) {
		const next = new SvelteSet(dirtyIds);
		next.add(compId);
		dirtyIds = next;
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
			if (dragIndex === null) void flushSave();
		}, 700);
	}

	async function refreshPreviewPlan(comp: CompilationRecord, rotateBumpers = false) {
		const res = await showCompilerApi.previewPlan(
			rotateBumpers ? { ...comp, rotateBumpers: true } : comp,
			{ expectedRevision: revision, expectedCompilation: savedComps.get(comp.id) }
		);
		if (!res.ok) return;
		if (rotateBumpers && res.data.plan) {
			const rotatedItems: CompItemRef[] = res.data.plan.segments
				.filter((s) => s.kind === 'clip' || s.kind === 'bumper')
				.map((s) => ({
					id: s.id,
					kind: s.kind as 'clip' | 'bumper',
					...(s.role === 'intro' || s.role === 'end' || s.role === 'premiere' ? { role: s.role } : {})
				}));
			mutateActiveComp((draft) => ({
				...draft,
				items: rotatedItems,
				clipIds: rotatedItems.filter((i) => i.kind === 'clip').map((i) => i.id),
				explicitStationCues: true
			}));
			statusBar = 'Bumpers rotated for review.';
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
								runtimeSeconds: res.data.plan ? res.data.plan.totalFrames / res.data.plan.fps : null,
								technicalIssues: res.data.technicalIssues ?? [],
								deliveryReadiness: res.data.deliveryReadiness ?? entry.deliveryReadiness
							}
						: entry
				)
			};
		}
	}

	function mutateActiveComp(updater: (draft: CompilationRecord) => CompilationRecord) {
		if (!activeComp) return;
		const id = activeComp.id;
		let updated: CompilationRecord | null = null;
		comps = comps.map((c) => {
			if (c.id !== id) return c;
			const base: CompilationRecord = {
				...c,
				items: Array.isArray(c.items) ? [...c.items] : c.clipIds.map((cid) => ({ id: cid, kind: 'clip' as const })),
				explicitStationCues: true
			};
			updated = updater(base);
			return updated;
		});
		if (updated) {
			markDirty(id);
			void refreshPreviewPlan(updated);
		}
	}

	async function flushSave(): Promise<boolean> {
		if (dirtyIds.size === 0) return true;
		if (autosaveTimer) {
			clearTimeout(autosaveTimer);
			autosaveTimer = null;
		}
		const updates = [...dirtyIds]
			.map((id) => {
				const before = savedComps.get(id);
				const after = comps.find((c) => c.id === id);
				return before && after ? { before, after } : null;
			})
			.filter((u): u is { before: CompilationRecord; after: CompilationRecord } => Boolean(u));
		if (!updates.length) return true;

		statusBar = 'Saving order…';
		const res = await showCompilerApi.saveStateUpdates(revision, updates);
		if (res.ok && res.data.revision !== undefined) {
			revision = res.data.revision;
			const nextSaved = new SvelteMap(savedComps);
			for (const savedComp of res.data.saved ?? updates.map((u) => u.after)) {
				nextSaved.set(savedComp.id, cloneComp(savedComp));
			}
			savedComps = nextSaved;
			dirtyIds = new Set();
			pendingConflicts = [];
			saveSessionDrafts([]);
			statusBar = `Saved order (rev ${revision})`;
			const planRes = await showCompilerApi.fetchPlan();
			if (planRes.ok) planStatus = planRes.data;
			return true;
		}
		if (res.status === 409 && res.data.conflicts?.length) {
			if (res.data.revision !== undefined) revision = res.data.revision;
			pendingConflicts = res.data.conflicts.map((conflict) => ({
				id: conflict.id,
				local: comps.find((c) => c.id === conflict.id) ?? conflict.latest,
				latest: conflict.latest
			}));
			statusBar = 'Save conflict detected — review changes.';
			return false;
		}
		statusBar = `Save failed: ${res.data.error ?? `HTTP ${res.status}`}`;
		return false;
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
				statusBar = 'Loaded latest saved order.';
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

	function addCueToActive(item: CatalogItem, role?: CueRole, insertAt?: number | null) {
		mutateActiveComp((draft) => {
			const items = [...(draft.items ?? [])];
			const nextItem: CompItemRef = {
				id: item.id,
				kind: item.kind,
				...(role && item.kind === 'bumper' ? { role } : {})
			};
			if (insertAt !== undefined && insertAt !== null && insertAt >= 0 && insertAt < items.length) {
				items[insertAt] = nextItem;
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

	function swapCues(from: number, to: number) {
		if (from === to || from < 0 || to < 0 || from >= activeItems.length || to >= activeItems.length) return;
		mutateActiveComp((draft) => {
			const items = [...(draft.items ?? [])];
			[items[from], items[to]] = [items[to], items[from]];
			return {
				...draft,
				items,
				clipIds: items.filter((i) => i.kind === 'clip').map((i) => i.id)
			};
		});
	}

	async function loadCloudLibrary(offset = 0, append = false) {
		if (librarySource === 'local') return;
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
			cloudItems = append ? [...cloudItems, ...(res.data.items ?? [])] : res.data.items ?? [];
			cloudTotal = res.data.total ?? cloudItems.length;
			cloudNextOffset = res.data.nextOffset ?? null;
			cloudNotice = res.data.notice ?? '';
		} finally {
			cloudLoading = false;
		}
	}

	function scheduleCloudSearch() {
		if (librarySource === 'local') {
			localPage = 0;
			return;
		}
		if (searchTimer) clearTimeout(searchTimer);
		searchTimer = setTimeout(() => void loadCloudLibrary(0, false), 250);
	}

	async function downloadAndOptionalAction(entry: ShowrunnerCloudEntry, action: 'add' | 'audition' | 'cache') {
		const res = await showCompilerApi.startShowrunnerDownload(entry.key);
		if (!res.ok || !res.data.job) {
			statusBar = res.data.message ?? res.data.error ?? 'Download failed.';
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
				statusBar = `Cached locally: ${job.item.title || job.item.name}`;
				if (action === 'audition') auditionItem = job.item;
				else if (action === 'add') addCueToActive(job.item);
			} else if (job.phase === 'failed') {
				clearInterval(timer);
				pollTimers.delete(pollKey);
				statusBar = job.message ?? job.error ?? 'Download failed.';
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

	async function handleCreateCompilation(title: string) {
		busy = true;
		try {
			const savedOk = await flushSave();
			if (!savedOk) return;
			const res = await showCompilerApi.createCompilation(title, revision);
			if (!res.ok || !res.data.compilation || res.data.revision === undefined) {
				statusBar = res.data.message ?? res.data.error ?? 'Could not create compilation.';
				return;
			}
			revision = res.data.revision;
			comps = [...comps, res.data.compilation];
			const nextSaved = new SvelteMap(savedComps);
			nextSaved.set(res.data.compilation.id, cloneComp(res.data.compilation));
			savedComps = nextSaved;
			activeCompId = res.data.compilation.id;
			modal = null;
			statusBar = `Created ${res.data.compilation.id}: ${res.data.compilation.title}`;
			const planRes = await showCompilerApi.fetchPlan();
			if (planRes.ok) planStatus = planRes.data;
		} finally {
			busy = false;
		}
	}

	async function openAuditModal() {
		const res = await showCompilerApi.fetchAudit();
		modal = {
			kind: 'audit',
			issues: res.ok ? res.data.issues : planStatus?.programming.issues ?? [],
			deliveryIssues: activeSummary?.deliveryReadiness.issues ?? []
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
	}) {
		busy = true;
		try {
			const savedOk = await flushSave();
			if (!savedOk) return;
			const expectedDigests: Record<string, string> = {};
			for (const id of opts.comps) {
				const digest = planByCompId.get(id)?.plan?.digest;
				if (!digest) {
					statusBar = `Cannot render ${id}: missing compiled plan digest.`;
					return;
				}
				expectedDigests[id] = digest;
			}
			const res = await showCompilerApi.startRender({
				comps: opts.comps,
				revision,
				expectedDigests,
				purpose: opts.purpose,
				audio: opts.audio,
				video: opts.video,
				target: 'broadcast'
			});
			if (!res.ok) {
				statusBar = res.data.message ?? res.data.error ?? 'Render refused.';
				return;
			}
			if (res.data.current) {
				statusBar = 'Render is already up to date for this exact order.';
				modal = null;
				return;
			}
			if (res.data.log) watchRenderJob(res.data.log);
			statusBar = `Started ${opts.purpose} render (${opts.comps.join(', ')}).`;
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
			statusBar = 'No compiled plan digest for this compilation.';
			return;
		}
		const res = await showCompilerApi.fetchShowrunnerPlaylist({ compId, revision, digest, handoff });
		if (!res.ok) {
			statusBar = res.data.message ?? res.data.error ?? 'Could not load Showrunner track list.';
			return;
		}
		modal = { kind: 'playlist', data: res.data, handoff };
	}

	let syncingSignal = $state(false);

	async function openSignalMagazineForActiveShow(): Promise<void> {
		if (!activeComp) return;
		syncingSignal = true;
		try {
			const tracks = activeItems.map((cue, position) => {
				const item = catalogById.get(cue.id);
				const corr = item ? corrections.entries[item.id] : undefined;
				return {
					title: corr?.label || item?.label || item?.title || cue.id,
					artist: corr?.artist || corr?.creatorName || item?.artist || item?.creatorName || '',
					handle: item?.brandingCredits || '',
					contentDid: corr?.contentDid || item?.contentDid,
					sourceSha256: item?.sha256,
					durationSeconds: item?.durationSeconds,
					genre: corr?.genre || item?.genre,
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
				statusBar = data.message ?? 'Could not sync show to SIGNAL Magazine.';
				return;
			}
			const issueNum = data.workspace?.issue?.issueNumber;
			statusBar = `Synced "${activeComp.title || activeComp.name}" → SIGNAL Issue ${data.workspace?.issue?.label ?? ''}.`;
			if (typeof window !== 'undefined' && issueNum) {
				const url = new URL(window.location.href);
				url.searchParams.set('station', 'signal');
				url.searchParams.set('issue', String(issueNum));
				window.history.replaceState(null, '', url.toString());
			}
			onNavigateStation?.('signal');
		} catch (err) {
			statusBar = err instanceof Error ? err.message : 'SIGNAL Magazine sync failed.';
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
				statusBar = res.data.message ?? res.data.error ?? 'Prepare delivery refused.';
				return;
			}
			deliveryByComp = { ...deliveryByComp, [compId]: res.data };
			statusBar = `Delivery package ready: ${res.data.version.slice(0, 12)}`;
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
				statusBar = 'Correction saved.';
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
			}
		} finally {
			drawerSaving = false;
		}
	}

	function handleVideoEnded() {
		if (auditionItem || playerSource !== 'playlist') return;
		if (playerIndex + 1 < activeItems.length) {
			playerIndex += 1;
		}
	}

	async function handleInitWorkspace() {
		initializing = true;
		statusBar = '';
		try {
			const res = await showCompilerApi.initWorkspace();
			if (!res.ok) {
				statusBar = res.data.error ?? 'Could not initialize show workspace.';
				return;
			}
			resolvedOut = res.data.out;
			statusBar = res.data.alreadyExists
				? 'Found existing show workspace — reloading.'
				: 'Initialized empty show workspace.';
			await loadAll();
		} finally {
			initializing = false;
		}
	}

	async function handleSyncLocalMedia() {
		syncingLocal = true;
		statusBar = '';
		try {
			const res = await showCompilerApi.syncLocalMedia();
			if (!res.ok) {
				statusBar = res.data.error ?? 'Could not sync local media into Show Compiler.';
				return;
			}
			statusBar = `Synced ${res.data.synced} local video(s) into Show Compiler (${res.data.total} total in catalog).`;
			await loadAll();
		} finally {
			syncingLocal = false;
		}
	}

	let externalSyncTimer: ReturnType<typeof setInterval> | null = null;

	async function syncExternalRevision() {
		if (
			typeof document === 'undefined' ||
			document.visibilityState !== 'visible' ||
			busy ||
			loading ||
			Boolean(loadError) ||
			subView !== 'order'
		) {
			return;
		}
		try {
			const stateRes = await showCompilerApi.fetchState();
			if (!stateRes.ok) return;
			const serverRev = stateRes.data.revision;
			if (serverRev <= revision) return;
			if (dirtyIds.size === 0) {
				revision = serverRev;
				comps = stateRes.data.comps;
				savedComps = new Map(stateRes.data.comps.map((c) => [c.id, cloneComp(c)]));
				externalRevisionNotice = null;
				const [planRes, corrRes] = await Promise.all([
					showCompilerApi.fetchPlan(),
					showCompilerApi.fetchCorrections()
				]);
				if (planRes.ok) planStatus = planRes.data;
				if (corrRes.ok) corrections = corrRes.data;
				statusBar = `Synced external update (r${serverRev}).`;
			} else {
				externalRevisionNotice = serverRev;
			}
		} catch {
			// Best-effort background sync; explicit saves still enforce optimistic revision fencing.
		}
	}

	const copilotCanvasState = $derived({
		station: 'compiler',
		subView,
		compId: activeComp?.id ?? null,
		compTitle: activeComp?.title || activeComp?.name || null,
		revision,
		itemCount: activeItems.length,
		totalDuration: activeSummary?.plan
			? activeSummary.plan.totalFrames / (activeSummary.plan.fps || 30)
			: 0,
		planDigest: activeSummary?.plan?.digest ?? null,
		blockerCount: planStatus?.programming?.issues?.length ?? 0,
		dirty: dirtyIds.size > 0,
		isPlaying: false
	});

	function handleCopilotAction(action: { type: string; payload?: Record<string, unknown> }) {
		switch (action.type) {
			case 'open_programming_audit':
				void openAuditModal();
				break;
			case 'open_create_compilation':
				modal = { kind: 'create' };
				break;
			case 'open_render_queue':
				void openQueueModal();
				break;
			case 'open_publish_handoff':
				if (activeComp) void openPlaylistModal(activeComp.id, true);
				break;
			case 'request_export_review':
			case 'open_render_dialog':
				// Operator-gated: open the Review Render modal, never auto-start ffmpeg.
				modal = { kind: 'render', purpose: 'review' };
				break;
			case 'refresh_show_compiler':
				void loadAll();
				break;
			case 'switch_compiler_subview': {
				const target = action.payload?.subView;
				if (target === 'order' || target === 'nle' || target === 'bumper') {
					subView = target;
				}
				break;
			}
			case 'navigate_station': {
				const station = typeof action.payload?.station === 'string' ? action.payload.station : null;
				const tab = typeof action.payload?.tab === 'string' ? action.payload.tab : undefined;
				if (station) onNavigateStation?.(station, { tab });
				break;
			}
		}
	}

	onMount(() => {
		workingCrates = loadWorkingCrates();
		void loadAll();
		const onFocus = () => void syncExternalRevision();
		window.addEventListener('focus', onFocus);
		externalSyncTimer = setInterval(() => void syncExternalRevision(), 10_000);
		return () => {
			window.removeEventListener('focus', onFocus);
		};
	});

	onDestroy(() => {
		if (autosaveTimer) clearTimeout(autosaveTimer);
		if (searchTimer) clearTimeout(searchTimer);
		if (externalSyncTimer) clearInterval(externalSyncTimer);
		for (const timer of pollTimers.values()) clearInterval(timer);
		pollTimers.clear();
	});
</script>

<div class="compiler-shell" class:embedded>
	<h1 class="sr-only">Show Compiler</h1>
	<StationSubnav
		label="Show Compiler modes"
		tabs={[
			{ id: 'order', label: 'Running Order' },
			{ id: 'nle', label: 'Multi-Track NLE' },
			{ id: 'bumper', label: 'AI Bumper & Fill-In' }
		]}
		activeId={subView}
		onSelect={(id) => (subView = id as SubView)}
	>
		{#snippet actions()}
			{#if subView === 'order' && !loadError}
				{#if comps.length > 0}
					<select
						aria-label="Select compilation"
						value={activeComp?.id ?? ''}
						onchange={(e) => {
							activeCompId = e.currentTarget.value;
							playerIndex = 0;
							auditionItem = null;
						}}
					>
						{#each comps as comp (comp.id)}
							<option value={comp.id}>{comp.id} · {comp.title || comp.name}</option>
						{/each}
					</select>
				{/if}
				<button type="button" class="btn-ghost toolbar-btn" onclick={() => (modal = { kind: 'create' })}>
					New compilation
				</button>
				<button type="button" class="btn-ghost toolbar-btn" onclick={() => void openAuditModal()}>
					Audit
				</button>
				<button type="button" class="btn-ghost toolbar-btn" onclick={() => (modal = { kind: 'render', purpose: 'review' })}>
					Render preview
				</button>
				<button
					type="button"
					class="btn-primary toolbar-btn"
					onclick={() => (modal = { kind: 'render', purpose: 'broadcast' })}
				>
					Render master
				</button>
				<button type="button" class="btn-ghost toolbar-btn" onclick={() => void openQueueModal()}>
					Queue
				</button>
				<button
					type="button"
					class="btn-ghost toolbar-btn"
					disabled={syncingSignal || !activeComp}
					onclick={() => void openSignalMagazineForActiveShow()}
					title="Sync this show lineup into its companion SIGNAL Magazine issue & creator research"
				>
					{syncingSignal ? 'Syncing SIGNAL…' : 'SIGNAL'}
				</button>
				<button
					type="button"
					class="btn-ghost toolbar-btn"
					aria-pressed={copilotOpen}
					onclick={() => (copilotOpen = !copilotOpen)}
				>
					Director
				</button>
				{#if pendingConflicts.length > 0}
					<button
						type="button"
						class="btn-warn"
						onclick={() => (modal = { kind: 'conflict', conflicts: pendingConflicts })}
					>
						Review save conflict
					</button>
				{:else if dirtyIds.size > 0}
					<button type="button" class="btn-ghost" onclick={() => void flushSave()}>
						Save now ({dirtyIds.size})
					</button>
				{/if}
			{/if}
		{/snippet}
	</StationSubnav>

	{#if statusBar}
		<div class="status-banner" role="status">{statusBar}</div>
	{/if}
	{#if externalRevisionNotice !== null}
		<div class="external-sync-banner" role="status">
			<span>
				External update r{externalRevisionNotice} arrived while you have unsaved edits. Your local
				changes are preserved.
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

	{#if subView === 'nle'}
		<div class="subview-body">
			<CompilationWorkspace {onDraftStateChange} {onNavigateStation} embedded={true} />
		</div>
	{:else if subView === 'bumper'}
		<div class="subview-body">
			<StudioWorkspace embedded={true} />
		</div>
	{:else if loading}
		<div class="empty-state" role="status">Loading show compiler…</div>
	{:else if loadError}
		<div class="empty-state">
			<h3>Show Compiler Drafts Not Initialized</h3>
			<p>{loadError}</p>
			{#if resolvedOut}
				<p class="hint">Active drafts path: <code>{resolvedOut}</code></p>
			{/if}
			<p class="hint">
				Initialize a clean empty show workspace here, point <code>DJ_SETS_OUT</code> to an existing
				drafts directory containing <code>state-v2.json</code> and <code>catalog-v2.json</code>, or
				switch to the <strong>Multi-Track NLE</strong> or <strong>AI Bumper &amp; Fill-In</strong> tabs
				above.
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
		<div class="compiler-grid" class:with-copilot={copilotOpen}>
			<!-- Left column: Preview player + Active compilation running order -->
			<section class="order-pane">
				<div class="player-card">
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
								Current order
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
									Review render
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
									Last render
								</button>
							{/if}
						</div>
						<div class="transport">
							{#if auditionItem}
								<button type="button" class="btn-warn" onclick={() => (auditionItem = null)}>
									Back to compilation
								</button>
							{/if}
							<button
								type="button"
								class="btn-ghost"
								disabled={playerSource !== 'playlist' || playerIndex <= 0}
								onclick={() => (playerIndex = Math.max(0, playerIndex - 1))}
							>
								Prev
							</button>
							<button
								type="button"
								class="btn-ghost"
								onclick={() => {
									if (!videoEl) return;
									if (videoEl.paused) void videoEl.play();
									else videoEl.pause();
								}}
							>
								Play / Pause
							</button>
							<button
								type="button"
								class="btn-ghost"
								disabled={playerSource !== 'playlist' || playerIndex + 1 >= activeItems.length}
								onclick={() => (playerIndex = Math.min(activeItems.length - 1, playerIndex + 1))}
							>
								Next
							</button>
							<button type="button" class="btn-ghost" onclick={() => (playerMuted = !playerMuted)}>
								{playerMuted ? 'Sound on' : 'Mute'}
							</button>
						</div>
					</div>
					{#if activePlayerUrl}
						<video
							bind:this={videoEl}
							src={activePlayerUrl}
							muted={playerMuted}
							controls
							playsinline
							preload="metadata"
							onended={handleVideoEnded}
							onerror={() =>
								(videoError =
									'Source media file is offline on disk. Connect the source archive drive or download from Showrunner.')}
						></video>
						{#if videoError}
							<p class="video-offline-note" role="status">{videoError}</p>
						{/if}
					{:else}
						<div class="video-empty">Add cues to preview playback.</div>
					{/if}
					<div class="player-caption">
						<span>{activeCueLabel}</span>
						{#if activeSummary?.broadcastMaster}
							<span>
								Master: {activeSummary.broadcastMaster.integratedLufs.toFixed(1)} LUFS ·
								{activeSummary.broadcastMaster.truePeakDbtp.toFixed(1)} dBTP
							</span>
						{/if}
					</div>
				</div>

				{#if activeComp}
					<div class="comp-card">
						<header class="comp-head">
							<input
								class="comp-title-input"
								type="text"
								maxlength="200"
								value={activeComp.title || activeComp.name}
								onchange={(e) => {
									const nextTitle = e.currentTarget.value.trim();
									mutateActiveComp((draft) => ({ ...draft, title: nextTitle, name: nextTitle || draft.name }));
								}}
								aria-label="Compilation title"
							/>
							<div class="comp-meta">
								<span>{activeComp.id}</span>
								<span>{activeItems.filter((i) => i.kind === 'clip').length} videos</span>
								<span>{activeItems.filter((i) => i.kind === 'bumper').length} bumpers</span>
								<strong>Runtime {formatDuration(activeSummary?.runtimeSeconds)}</strong>
								{#if dirtyIds.has(activeComp.id)}
									<span class="chip warn">Unsaved</span>
								{:else if activeSummary?.matchesRender}
									<span class="chip ok">Matches render</span>
								{:else}
									<span class="chip">Awaiting render</span>
								{/if}
							</div>
							<div class="comp-actions">
								<button
									type="button"
									class="btn-ghost"
									onclick={() => void refreshPreviewPlan(activeComp, true)}
								>
									Rotate bumpers
								</button>
								<button
									type="button"
									class="btn-ghost"
									disabled={!activeSummary?.planned}
									onclick={() => void openPlaylistModal(activeComp.id, false)}
								>
									Showrunner track list
								</button>
								{#if activeSummary?.matchesRender && activeSummary?.broadcastMaster?.profileCurrent}
									<button
										type="button"
										class="btn-ghost"
										onclick={() => void openPlaylistModal(activeComp.id, true)}
									>
										Publish handoff
									</button>
									<button
										type="button"
										class="btn-primary"
										disabled={busy || dirtyIds.has(activeComp.id)}
										onclick={() => void handlePrepareDelivery(activeComp.id)}
									>
										Prepare delivery
									</button>
								{/if}
							</div>
						</header>

						{#if deliveryByComp[activeComp.id]}
							{@const pkg = deliveryByComp[activeComp.id]}
							<div class="delivery-box">
								<strong>Delivery package ready ({pkg.version.slice(0, 12)})</strong>
								<input type="text" readonly value={pkg.masterPath} aria-label="Broadcast master path" />
								<div class="delivery-links">
									<a href={pkg.playlistUrl}>Download playlist CSV</a>
									<a href={pkg.cuesUrl}>Download cue sheet JSON</a>
									<span class="hint">Ready for Showrunner upload · this action does not publish.</span>
								</div>
							</div>
						{/if}

						<ol class="cue-list">
							{#each activeItems as cue, index (`${cue.id}-${index}`)}
								{@const item = catalogById.get(cue.id)}
								{@const corr = corrections.entries[cue.id]}
								{@const seg = activeSummary?.plan?.segments.find(
									(s, sIdx) => s.id === cue.id && sIdx >= index
								)}
								<li
									class="cue-row"
									class:active={playerSource === 'playlist' && !auditionItem && playerIndex === index}
									draggable="true"
									ondragstart={() => (dragIndex = index)}
									ondragover={(e) => e.preventDefault()}
									ondrop={(e) => {
										e.preventDefault();
										if (dragIndex !== null) {
											swapCues(dragIndex, index);
											dragIndex = null;
										}
									}}
									ondragend={() => (dragIndex = null)}
								>
									<span class="drag-handle" aria-hidden="true">⋮⋮</span>
									<span class="cue-idx">{index + 1}</span>
									<button
										type="button"
										class="cue-main"
										onclick={() => {
											auditionItem = null;
											playerSource = 'playlist';
											playerIndex = index;
										}}
									>
										<span class="cue-name">{item?.title || item?.name || cue.id}</span>
										<span class="cue-sub">
											{cue.role ?? cue.kind} ·
											{corr?.creatorName || item?.creatorName || item?.artist || 'Unknown creator'}
											{#if corr?.review?.state === 'sent_back'} · sent back{/if}
										</span>
									</button>
									<span class="cue-clock">
										{seg ? formatTimecode(seg.startFrame / (activeSummary?.plan?.fps ?? 30)) : '--:--'}
									</span>
									<span class="cue-dur">{formatDuration(item?.durationSeconds)}</span>
									<div class="cue-buttons">
										<button
											type="button"
											class="btn-mini"
											onclick={() =>
												(pickerTarget = {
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
												})}
										>
											Replace
										</button>
										<button
											type="button"
											class="btn-mini"
											disabled={index === 0}
											onclick={() => moveCue(index, -1)}
											aria-label="Move cue up"
										>
											<StudioIcon name="arrow-up" size={14} />
										</button>
										<button
											type="button"
											class="btn-mini"
											disabled={index + 1 >= activeItems.length}
											onclick={() => moveCue(index, 1)}
											aria-label="Move cue down"
										>
											<StudioIcon name="arrow-down" size={14} />
										</button>
										<button
											type="button"
											class="btn-mini"
											onclick={() => (drawerItemId = cue.id)}
											aria-label="Inspect metadata"
										>
											<StudioIcon name="info" size={14} />
										</button>
										<button
											type="button"
											class="btn-mini"
											onclick={() => removeCue(index)}
											aria-label="Remove cue"
										>
											<StudioIcon name="close" size={14} />
										</button>
									</div>
								</li>
							{/each}
						</ol>

						<div class="add-row">
							<button
								type="button"
								class="btn-ghost"
								onclick={() =>
									(pickerTarget = { compId: activeComp.id, index: null, cueKind: 'clip' })}
							>
								+ Add cue
							</button>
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
											placeholder="Search local media for slot…"
										/>
										<button type="button" class="btn-mini" onclick={() => (pickerTarget = null)}>
											Close
										</button>
									</div>
									<ul class="picker-results">
										{#each catalogItems
											.filter((item) => {
												const wantKind = pickerTarget?.cueKind === 'clip' ? 'clip' : 'bumper';
												return item.kind === wantKind && matchesCatalogSearch(item, pickerQuery);
											})
											.slice(0, 25) as choice (choice.id)}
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
														addCueToActive(choice, role, pickerTarget?.index);
													}}
												>
													<span>{choice.title || choice.name}</span>
													<span>{formatDuration(choice.durationSeconds)}</span>
												</button>
											</li>
										{/each}
									</ul>
								</div>
							{/if}
						</div>
					</div>
				{/if}
			</section>

			<!-- Right column: Working Crate + 4-mode Library -->
			<aside class="catalog-pane" aria-label="Media library and working crate">
				{#if activeCrateIds.length > 0}
					<section class="crate-card">
						<h4>Working Crate ({activeCrateIds.length})</h4>
						<ul class="catalog-list">
							{#each activeCrateIds as itemId (itemId)}
								{@const item = catalogById.get(itemId)}
								{#if item}
									<li class="catalog-row">
										<div class="cat-info">
											<strong>{item.title || item.name}</strong>
											<span>{item.kind} · {formatDuration(item.durationSeconds)}</span>
										</div>
										<div class="cat-actions">
											<button type="button" class="btn-mini" onclick={() => (auditionItem = item)}>▶</button>
											<button type="button" class="btn-mini" onclick={() => toggleCrate(item.id)}>★</button>
											<button type="button" class="btn-mini" onclick={() => addCueToActive(item)}>+</button>
										</div>
									</li>
								{/if}
							{/each}
						</ul>
					</section>
				{/if}

				<section class="library-card">
					<div class="library-filters">
						<select
							aria-label="Library source"
							value={librarySource}
							onchange={(e) => {
								librarySource = e.currentTarget.value as LibrarySource;
								localPage = 0;
								if (librarySource !== 'local') void loadCloudLibrary(0, false);
							}}
						>
							<option value="local">Local media ({catalogItems.length})</option>
							<option value="published">Published Showrunner</option>
							<option value="private">Private Showrunner</option>
							<option value="cached">Cached Showrunner library</option>
						</select>
						<input
							type="search"
							bind:value={searchQuery}
							oninput={scheduleCloudSearch}
							placeholder="Search title, creator, DID, tag…"
						/>
						<div class="filter-row">
							<select
								aria-label="Filter by kind"
								value={kindFilter}
								onchange={(e) => {
									kindFilter = e.currentTarget.value as typeof kindFilter;
									scheduleCloudSearch();
								}}
							>
								<option value="">All media</option>
								<option value="clip">Videos</option>
								<option value="bumper">Bumpers</option>
							</select>
							{#if librarySource === 'local'}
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
							{:else}
								<button type="button" class="btn-mini" onclick={() => void loadCloudLibrary(0, false)}>
									Refresh
								</button>
							{/if}
						</div>
						{#if librarySource === 'local'}
							<div class="filter-row">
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
							</div>
							<div class="filter-row">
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
								<select
									aria-label="Sort catalog"
									value={sortBy}
									onchange={(e) => {
										sortBy = e.currentTarget.value as typeof sortBy;
										localPage = 0;
									}}
								>
									<option value="title">Sort: Title</option>
									<option value="creator">Sort: Creator</option>
									<option value="shortest">Sort: Shortest</option>
									<option value="longest">Sort: Longest</option>
								</select>
							</div>
							<div class="filter-row">
								<button
									type="button"
									class="btn-mini"
									disabled={syncingLocal}
									onclick={() => void handleSyncLocalMedia()}
								>
									{syncingLocal ? 'Syncing…' : 'Sync local intake'}
								</button>
								{#if hasActiveLocalFilters}
									<button type="button" class="btn-mini" onclick={clearLocalFilters}>
										Clear filters
									</button>
								{/if}
							</div>
						{/if}
					</div>

					{#if librarySource === 'local'}
						<div class="list-meta">
							Showing {pagedLocalCatalog.length} of {filteredLocalCatalog.length}
							{#if filteredLocalCatalog.length > LOCAL_PAGE_SIZE}
								<span>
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
						<ul class="catalog-list">
							{#each pagedLocalCatalog as item (item.id)}
								{@const inActive = activeItems.some((c) => c.id === item.id)}
								<li class="catalog-row">
									<div class="cat-info">
										<strong>{item.title || item.name}</strong>
										<span>
											{item.kind} · {formatDuration(item.durationSeconds)}
											{#if item.creatorName || item.artist} · {item.creatorName || item.artist}{/if}
											{#if item.genre} · {item.genre}{/if}
											{#if item.safetyStatus && item.safetyStatus !== 'unknown'} · QC:{item.safetyStatus}{/if}
											{#if inActive} · in this order{/if}
										</span>
									</div>
									<div class="cat-actions">
										<button type="button" class="btn-mini" onclick={() => (auditionItem = item)} aria-label="Audition">
											<StudioIcon name="play" size={14} />
										</button>
										<button
											type="button"
											class="btn-mini"
											onclick={() => toggleCrate(item.id)}
											aria-label="Toggle working crate"
										>
											<StudioIcon name={activeCrateIds.includes(item.id) ? 'star-filled' : 'star'} size={14} />
										</button>
										<button type="button" class="btn-mini" onclick={() => (drawerItemId = item.id)} aria-label="Metadata">
											<StudioIcon name="info" size={14} />
										</button>
										<button type="button" class="btn-mini" onclick={() => addCueToActive(item)} aria-label="Add to order">
											<StudioIcon name="plus" size={14} />
										</button>
									</div>
								</li>
							{/each}
						</ul>
					{:else}
						{#if cloudNotice}<p class="cloud-notice" role="status">{cloudNotice}</p>{/if}
						{#if cloudLoading && cloudItems.length === 0}
							<p class="hint">Searching Showrunner…</p>
						{:else}
							<div class="list-meta">{cloudItems.length} of {cloudTotal} Showrunner results</div>
							<ul class="catalog-list">
								{#each cloudItems as entry (entry.key)}
									{@const dl = downloadJobs[entry.key]}
									<li class="catalog-row">
										<div class="cat-info">
											<strong>{entry.title || entry.name}</strong>
											<span>
												{entry.kind} · {formatDuration(entry.durationSeconds)} · {entry.creatorName || 'Showrunner'}
												{#if entry.cachedLocally} · cached{/if}
												{#if dl} · {dl.phase}{/if}
											</span>
										</div>
										<div class="cat-actions">
											<button
												type="button"
												class="btn-mini"
												onclick={() => void downloadAndOptionalAction(entry, 'audition')}
												aria-label="Download and audition"
											>
												<StudioIcon name={entry.cachedLocally ? 'play' : 'download'} size={14} />
											</button>
											<button
												type="button"
												class="btn-mini"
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
			{#if copilotOpen}
				<div class="copilot-column">
					<AgentStudioCoPilot
						isOpen={copilotOpen}
						onClose={() => (copilotOpen = false)}
						canvasState={copilotCanvasState}
						onAction={handleCopilotAction}
					/>
				</div>
			{/if}
		</div>
	{/if}
</div>

<MetadataCorrectionsDrawer
	item={drawerItem}
	correction={drawerItem ? corrections.entries[drawerItem.id] ?? null : null}
	conflictLatest={drawerConflict}
	saving={drawerSaving}
	onClose={() => {
		drawerItemId = null;
		drawerConflict = null;
	}}
	onSave={handleSaveCorrection}
	onAudition={(item) => (auditionItem = item)}
/>

<ShowCompilerModals
	{modal}
	{comps}
	{planByCompId}
	activeCompId={activeComp?.id ?? null}
	approvalPending={planStatus?.approvalPending ?? false}
	{busy}
	statusMessage={statusBar}
	onClose={() => (modal = null)}
	onCreateCompilation={handleCreateCompilation}
	onStartRender={handleStartRender}
	onRefreshQueue={openQueueModal}
	onRemoveJob={async (log) => {
		const res = await showCompilerApi.removeRenderJob(log);
		if (!res.ok) statusBar = res.data.message ?? res.data.error ?? 'Could not remove job.';
		await openQueueModal();
	}}
	onPlayRendered={(compId, purpose) => {
		activeCompId = compId;
		auditionItem = null;
		playerSource = purpose === 'review' ? 'review' : 'rendered';
		modal = null;
	}}
	onOpenHandoff={async (compId) => openPlaylistModal(compId, true)}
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
		padding: 0.45rem 0.65rem;
		font-size: var(--text-xs);
		color: var(--color-status-warn);
		background: var(--color-status-warn-soft);
		border: 1px solid var(--color-status-warn-border);
		border-radius: var(--radius-sm);
	}
	.subview-body {
		flex: 1;
		min-height: 0;
		overflow: auto;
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
		grid-template-columns: minmax(0, 1fr) 410px;
		gap: 0.75rem;
		padding: 0.75rem 1rem;
		overflow: hidden;
	}
	.compiler-grid.with-copilot {
		grid-template-columns: minmax(0, 1fr) 360px 340px;
	}
	.copilot-column {
		min-height: 0;
		display: flex;
		flex-direction: column;
		overflow: hidden;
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
	@media (max-width: 1080px) {
		.compiler-grid,
		.compiler-grid.with-copilot {
			grid-template-columns: 1fr;
			overflow-y: auto;
		}
	}
	.order-pane,
	.catalog-pane {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		min-height: 0;
		overflow-y: auto;
	}
	.player-card,
	.comp-card,
	.crate-card,
	.library-card {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		padding: 0.75rem;
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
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
		max-height: 280px;
		background: var(--color-surface-sunken);
		border-radius: var(--radius-sm);
	}
	.video-empty {
		height: 160px;
		display: flex;
		align-items: center;
		justify-content: center;
		background: var(--color-surface-sunken);
		color: var(--color-text-muted);
		font-size: var(--text-sm);
		border-radius: var(--radius-sm);
	}
	.player-caption {
		display: flex;
		justify-content: space-between;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}
	.comp-head {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}
	.comp-title-input {
		font-size: var(--text-lg);
		font-weight: var(--weight-semibold);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		color: var(--color-text-primary);
		padding: 0.35rem 0.55rem;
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
	.chip.warn {
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}
	.chip.ok {
		background: var(--color-accent-signal-soft);
		color: var(--color-accent-signal);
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
	.catalog-list,
	.picker-results {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}
	.cue-row {
		display: grid;
		grid-template-columns: auto 24px minmax(0, 1fr) auto auto auto;
		align-items: center;
		gap: 0.45rem;
		padding: 0.4rem 0.55rem;
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-sm);
	}
	.cue-row.active {
		border-color: var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
	}
	.drag-handle {
		cursor: grab;
		color: var(--color-text-faint);
		font-size: var(--text-xs);
	}
	.cue-idx,
	.cue-clock,
	.cue-dur {
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}
	.cue-main {
		text-align: left;
		background: transparent;
		border: none;
		padding: 0;
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.cue-name {
		font-size: var(--text-sm);
		color: var(--color-text-primary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.cue-sub {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.add-row {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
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
	.picker-choice {
		width: 100%;
		display: flex;
		justify-content: space-between;
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		border: 1px solid var(--color-border-subtle);
		padding: 0.35rem 0.5rem;
	}
	.library-filters {
		display: flex;
		flex-direction: column;
		gap: 0.45rem;
	}
	.filter-row {
		display: flex;
		gap: 0.4rem;
	}
	.filter-row select {
		flex: 1;
	}
	.list-meta {
		display: flex;
		justify-content: space-between;
		align-items: center;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}
	.catalog-row {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
		padding: 0.4rem 0.5rem;
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-sm);
	}
	.cat-info {
		min-width: 0;
		flex: 1;
		display: flex;
		flex-direction: column;
	}
	.cat-info strong {
		font-size: var(--text-xs);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.cat-info span {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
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
</style>
