<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { mediaSha256 } from '$lib/intake/media-digest';
	import { onDestroy, onMount } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import {
		type ShowrunnerContentItem,
		computeCompilationSplitSheet,
		SplitSheetIdentityError
	} from '$lib/showrunner/contracts';
	import { formatBytes } from '$lib/utils/format';
	import { clearOperatorContext, publishOperatorContext } from '$lib/agent/telemetry';
	import type { AgentUiCommand } from '$lib/server/agent-os/types';
	import type {
		DownloadQueueSummary,
		ShowrunnerDownloadJob
	} from '$lib/server/showrunner-downloads';
	import type { AutopilotSnapshot } from '$lib/server/showrunner-autopilot';
	import type { ConfiguredContentSource } from '$lib/server/local-showrunner-session';
	import type { SourceFetchSummary } from '$lib/server/multi-source-catalog';
	import type { DesktopShowrunnerConnection } from './auth/DesktopShowrunnerConnectModal.svelte';
	import ShowrunnerToast from './showrunner-workspace/showrunner-toast.svelte';
	import ShowrunnerKpiStrip from './showrunner-workspace/showrunner-kpi-strip.svelte';
	import ShowrunnerSubmissionsPanel from './showrunner-workspace/showrunner-submissions-panel.svelte';
	import ShowrunnerDownloadsPanel from './showrunner-workspace/showrunner-downloads-panel.svelte';
	import ShowrunnerIngestPanel from './showrunner-workspace/showrunner-ingest-panel.svelte';
	import ShowrunnerSplitsheetsPanel from './showrunner-workspace/showrunner-splitsheets-panel.svelte';
	import ShowrunnerPreviewModal from './showrunner-workspace/showrunner-preview-modal.svelte';

	const SHOWRUNNER_TABS = ['submissions', 'downloads', 'ingest', 'splitsheets'] as const;
	type ShowrunnerTab = (typeof SHOWRUNNER_TABS)[number];
	function isShowrunnerTab(value: string | null): value is ShowrunnerTab {
		return value !== null && (SHOWRUNNER_TABS as readonly string[]).includes(value);
	}

	const EMPTY_SUMMARY: DownloadQueueSummary = {
		total: 0,
		activeCount: 0,
		queuedCount: 0,
		completedCount: 0,
		failedCount: 0,
		cancelledCount: 0,
		bytesDownloaded: 0,
		totalBytes: 0,
		overallPercent: null,
		aggregateSpeedBytesPerSec: 0,
		etaSeconds: null
	};

	interface Props {
		initialTab?: ShowrunnerTab;
		onNavigateStation?: (station: string, options?: { tab: string }) => void;
		embedded?: boolean;
		hideTabs?: boolean;
		desktopConnection?: DesktopShowrunnerConnection | null;
		onOpenConnect?: () => void;
		onRefreshConnection?: () => void;
		onDownloadSummaryChange?: (summary: DownloadQueueSummary) => void;
		onOpenCodrive?: (prefillPrompt?: string) => void;
		oaeiStation?: 'inbox' | null;
	}

	let {
		initialTab = 'submissions',
		onNavigateStation,
		embedded = false,
		hideTabs = false,
		desktopConnection = null,
		onOpenConnect,
		onRefreshConnection,
		onDownloadSummaryChange,
		oaeiStation = 'inbox'
	}: Props = $props();

	let toastMessage = $state('');
	let toastTimer: ReturnType<typeof setTimeout> | null = null;

	function showToast(msg: string): void {
		toastMessage = msg;
		if (toastTimer) clearTimeout(toastTimer);
		toastTimer = setTimeout(() => {
			toastMessage = '';
		}, 3500);
	}

	function readTabFromUrl(): ShowrunnerTab {
		if (hideTabs || typeof window === 'undefined') return initialTab;
		const raw = new URLSearchParams(window.location.search).get('tab');
		return isShowrunnerTab(raw) ? raw : initialTab;
	}

	let activeTab = $state<ShowrunnerTab>('submissions');

	$effect(() => {
		if (hideTabs) {
			activeTab = initialTab;
		}
	});

	function syncTabFromUrl(): void {
		activeTab = readTabFromUrl();
	}

	function selectTab(tab: ShowrunnerTab): void {
		if (!isShowrunnerTab(tab) || tab === activeTab) return;
		activeTab = tab;
		if (hideTabs || typeof window === 'undefined') return;
		const url = new URL(window.location.href);
		if (tab === 'submissions') url.searchParams.delete('tab');
		else url.searchParams.set('tab', tab);
		void goto(resolve(`/${url.search}` as '/'), { state: { tab }, shallow: true });
	}

	let contentItems = $state<ShowrunnerContentItem[]>([]);
	let pendingSelectItemId = $state<string | null>(null);
	let commandSource = $state<'connecting' | 'live' | 'preview'>('connecting');
	let commandErrorCode = $state<string | null>(null);
	let commandErrorMessage = $state<string | null>(null);

	// Real server-backed download queue state
	let downloadJobs = $state<ShowrunnerDownloadJob[]>([]);
	let downloadSummary = $state<DownloadQueueSummary>({ ...EMPTY_SUMMARY });
	let intakeDir = $state('');
	let downloadBusy = $state(false);
	let pollTimer: ReturnType<typeof setInterval> | null = null;
	let autopilot = $state<AutopilotSnapshot | null>(null);
	let autopilotBusy = $state(false);
	let configuredSources = $state<ConfiguredContentSource[]>([]);
	let sourcesSummary = $state<SourceFetchSummary[]>([]);
	let sourcesDrawerOpen = $state(false);
	let sourcesBusy = $state(false);
	let ocmeTagsDraft = $state('ocme, aimv');
	let customSourceUrl = $state('');

	const authExpired = $derived(
		Boolean(desktopConnection?.needsReconnect) || commandErrorCode === 'showrunner_auth_required'
	);
	const isConnected = $derived(
		(Boolean(desktopConnection?.connected) && !authExpired) || commandSource === 'live'
	);
	const showrunnerDisplayName = $derived(
		desktopConnection?.showrunnerName ?? desktopConnection?.showrunnerBaseUrl ?? null
	);

	const downloadJobsByDid = $derived.by(() => {
		const map = new SvelteMap<string, ShowrunnerDownloadJob>();
		for (const job of downloadJobs) {
			if (!map.has(job.contentDid)) {
				map.set(job.contentDid, job);
			}
		}
		return map;
	});

	function scheduleDownloadPoll(): void {
		const active = downloadSummary.activeCount > 0 || downloadSummary.queuedCount > 0;
		if (active && !pollTimer) {
			pollTimer = setInterval(() => {
				void loadDownloads();
			}, 1200);
		} else if (!active && pollTimer) {
			clearInterval(pollTimer);
			pollTimer = null;
		}
	}

	async function loadConfiguredSources(): Promise<void> {
		try {
			const res = await fetch('/api/local/showrunner/connection', {
				headers: { accept: 'application/json' }
			});
			if (!res.ok) return;
			const body = (await res.json()) as {
				ok?: boolean;
				session?: { sources?: ConfiguredContentSource[] };
			};
			if (body.ok && Array.isArray(body.session?.sources)) {
				configuredSources = body.session.sources;
				const ocme = configuredSources.find((s) => s.type === 'ocmeco');
				if (ocme?.tags?.length) ocmeTagsDraft = ocme.tags.join(', ');
			}
		} catch {
			// Ignore when not running local control plane
		}
	}

	async function discoverAllShowrunners(): Promise<void> {
		sourcesBusy = true;
		try {
			const res = await fetch('/api/local/showrunner/connection', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'discover_sources', autoEnableAccessible: false })
			});
			const body = (await res.json()) as {
				ok?: boolean;
				session?: { sources?: ConfiguredContentSource[] };
				accessibleCount?: number;
				checkedCount?: number;
				message?: string;
			};
			if (!res.ok || !body.ok) {
				showToast(body.message ?? 'Could not scan Showrunner directory.');
				return;
			}
			configuredSources = body.session?.sources ?? configuredSources;
			showToast(
				`Verified producer access on ${body.accessibleCount ?? 0} of ${body.checkedCount ?? 0} sources.`
			);
			void loadLiveCommand();
		} catch {
			showToast('Showrunner discovery failed.');
		} finally {
			sourcesBusy = false;
		}
	}

	async function updateContentSource(
		source: ConfiguredContentSource,
		patch: Partial<ConfiguredContentSource>
	): Promise<void> {
		sourcesBusy = true;
		try {
			const res = await fetch('/api/local/showrunner/connection', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					action: 'upsert_source',
					id: source.id,
					type: source.type,
					name: source.name,
					baseUrl: source.baseUrl,
					slug: source.slug,
					showrunnerDid: source.showrunnerDid,
					enabled: patch.enabled ?? source.enabled,
					autoDownload: patch.autoDownload ?? source.autoDownload,
					...(source.type === 'ocmeco'
						? {
								tags: patch.tags ?? source.tags,
								includeAllOriginUploads:
									patch.includeAllOriginUploads ?? source.includeAllOriginUploads
							}
						: {})
				})
			});
			const body = (await res.json()) as {
				ok?: boolean;
				session?: { sources?: ConfiguredContentSource[] };
				message?: string;
			};
			if (!res.ok || !body.ok) {
				showToast(body.message ?? 'Could not update source.');
				return;
			}
			configuredSources = body.session?.sources ?? configuredSources;
			showToast(`Updated source "${source.name}".`);
			void loadLiveCommand();
		} catch {
			showToast('Source update failed.');
		} finally {
			sourcesBusy = false;
		}
	}

	async function addCustomShowrunnerSource(): Promise<void> {
		const url = customSourceUrl.trim();
		if (!url) return;
		sourcesBusy = true;
		try {
			const res = await fetch('/api/local/showrunner/connection', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					action: 'upsert_source',
					type: 'showrunner',
					baseUrl: url,
					enabled: true,
					autoDownload: true
				})
			});
			const body = (await res.json()) as {
				ok?: boolean;
				session?: { sources?: ConfiguredContentSource[] };
				message?: string;
			};
			if (!res.ok || !body.ok) {
				showToast(body.message ?? 'Could not add Showrunner URL.');
				return;
			}
			configuredSources = body.session?.sources ?? configuredSources;
			customSourceUrl = '';
			showToast(`Added source ${url}.`);
			void loadLiveCommand();
		} catch {
			showToast('Could not add Showrunner source.');
		} finally {
			sourcesBusy = false;
		}
	}

	async function loadAutopilot(): Promise<void> {
		try {
			const res = await fetch('/api/local/showrunner/autopilot', {
				headers: { accept: 'application/json' }
			});
			if (!res.ok) return;
			const body = (await res.json()) as AutopilotSnapshot & { ok?: boolean };
			if (body.ok) autopilot = body;
		} catch {
			// Ignore when not running on local control plane
		}
	}

	async function runAutopilotAction(action: 'poll_now' | 'pause' | 'resume'): Promise<void> {
		autopilotBusy = true;
		try {
			const res = await fetch('/api/local/showrunner/autopilot', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action })
			});
			const body = (await res.json()) as AutopilotSnapshot & { ok?: boolean; message?: string };
			if (!res.ok || !body.ok) {
				showToast(body.message ?? 'Auto-Pilot action failed.');
				return;
			}
			autopilot = body;
			if (action === 'poll_now') {
				showToast(body.recentEvents[0]?.message ?? 'Checked Showrunner for new uploads.');
				void loadLiveCommand();
				void loadDownloads();
			} else {
				showToast(action === 'pause' ? 'Source sync paused.' : 'Auto-Pilot resumed.');
			}
		} catch {
			showToast('Could not reach Auto-Pilot service.');
		} finally {
			autopilotBusy = false;
		}
	}

	async function loadDownloads(): Promise<void> {
		try {
			const res = await fetch('/api/local/showrunner/downloads', {
				headers: { accept: 'application/json' }
			});
			if (!res.ok) return;
			const body = (await res.json()) as {
				ok?: boolean;
				intakeDir?: string;
				summary?: DownloadQueueSummary;
				jobs?: ShowrunnerDownloadJob[];
			};
			if (!body.ok) return;
			intakeDir = body.intakeDir ?? '';
			downloadJobs = Array.isArray(body.jobs) ? body.jobs : [];
			downloadSummary = body.summary ?? { ...EMPTY_SUMMARY };
			onDownloadSummaryChange?.(downloadSummary);
			scheduleDownloadPoll();
		} catch {
			// Local download API unreachable; keep last known state.
		}
	}

	async function loadLiveCommand(): Promise<void> {
		commandSource = 'connecting';
		try {
			const response = await fetch('/api/showrunner/command', {
				headers: { accept: 'application/json' }
			});
			const data = (await response.json()) as {
				source?: 'live' | 'preview';
				items?: ShowrunnerContentItem[];
				sourcesSummary?: SourceFetchSummary[];
				code?: string;
				message?: string;
			};
			if (Array.isArray(data.sourcesSummary)) {
				sourcesSummary = data.sourcesSummary;
			}
			if (data.source === 'live' && Array.isArray(data.items)) {
				const wasExpired = authExpired;
				contentItems = data.items.map((item) => ({
					...item,
					splitSheet: item.splitSheet
						? { allocations: [...item.splitSheet.allocations] }
						: undefined
				}));
				commandErrorCode = null;
				commandErrorMessage = null;
				commandSource = 'live';
				if (pendingSelectItemId) {
					const targetId = pendingSelectItemId;
					pendingSelectItemId = null;
					const match = contentItems.find(
						(item) => item.contentDid === targetId || item.mediaDid === targetId
					);
					if (match) {
						inspectContent(match);
					}
				}
				if (wasExpired) onRefreshConnection?.();
				return;
			}
			contentItems = [];
			commandErrorCode = data.code ?? 'showrunner_unreachable';
			commandErrorMessage =
				data.message ?? 'Could not load live submissions from your configured Showrunner.';
			commandSource = 'preview';
			if (commandErrorCode === 'showrunner_auth_required') {
				onRefreshConnection?.();
			}
		} catch {
			contentItems = [];
			commandErrorCode = 'showrunner_unreachable';
			commandErrorMessage = 'Could not reach the local Showrunner sync service.';
			commandSource = 'preview';
		}
	}

	let lastConnectionKey = '';
	$effect(() => {
		const key = `${desktopConnection?.connected ? '1' : '0'}:${desktopConnection?.needsReconnect ? '1' : '0'}:${desktopConnection?.showrunnerBaseUrl ?? ''}:${desktopConnection?.updatedAt ?? ''}`;
		if (key !== lastConnectionKey) {
			lastConnectionKey = key;
			void loadLiveCommand();
			void loadDownloads();
			void loadAutopilot();
			void loadConfiguredSources();
		}
	});

	async function postDownloadAction(payload: Record<string, unknown>): Promise<{
		ok: boolean;
		added?: number;
		skipped?: number;
		message?: string;
	}> {
		downloadBusy = true;
		try {
			const res = await fetch('/api/local/showrunner/downloads', {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				body: JSON.stringify(payload)
			});
			const body = (await res.json()) as {
				ok?: boolean;
				added?: number;
				skipped?: number;
				intakeDir?: string;
				summary?: DownloadQueueSummary;
				jobs?: ShowrunnerDownloadJob[];
				message?: string;
				error?: string;
			};
			if (!res.ok || !body.ok) {
				showToast(body.message ?? body.error ?? 'Download request failed.');
				return { ok: false, message: body.message ?? body.error };
			}
			if (typeof body.intakeDir === 'string') intakeDir = body.intakeDir;
			if (Array.isArray(body.jobs)) downloadJobs = body.jobs;
			if (body.summary) {
				downloadSummary = body.summary;
				onDownloadSummaryChange?.(downloadSummary);
			}
			scheduleDownloadPoll();
			return { ok: true, added: body.added, skipped: body.skipped };
		} catch {
			showToast('Could not reach local download manager.');
			return { ok: false };
		} finally {
			downloadBusy = false;
		}
	}

	async function enqueueItems(items: ShowrunnerContentItem[]): Promise<void> {
		if (items.length === 0) {
			showToast('No submissions available to download.');
			return;
		}
		const result = await postDownloadAction({
			action: 'enqueue',
			items: items.map((item) => ({
				contentDid: item.contentDid,
				mediaDid: item.mediaDid,
				title: item.title,
				creatorName: item.creatorName,
				creatorEmail: item.creatorEmail,
				creatorDid: item.creatorDid,
				description: item.description,
				keywords: item.tags,
				genre: item.genre,
				sourceType: item.sourceType,
				sourceBaseUrl: item.sourceBaseUrl,
				sourceName: item.sourceName,
				kind: 'original'
			}))
		});
		if (result.ok) {
			const added = result.added ?? 0;
			const skipped = result.skipped ?? 0;
			showToast(
				added > 0
					? `Started downloading ${added} ${added === 1 ? 'video' : 'videos'}${skipped > 0 ? ` (${skipped} already queued or verified)` : ''}.`
					: 'All selected videos are already queued or verified on disk.'
			);
			if (!hideTabs) selectTab('downloads');
		}
	}

	// Filters
	let searchQuery = $state('');
	let statusFilter = $state<string>('all');
	let genreFilter = $state<string>('all');
	let sourceFilter = $state<string>('all');

	// Selected Item for Detail / Preview
	let selectedContent = $state<ShowrunnerContentItem | null>(null);
	let showPreviewModal = $state(false);
	const resolvedSelectedContent = $derived.by(() => {
		if (!selectedContent) return null;
		if (selectedContent.sourceFilePath) return selectedContent;
		const dlJob = downloadJobsByDid.get(selectedContent.contentDid);
		return dlJob?.localPath
			? { ...selectedContent, sourceFilePath: dlJob.localPath }
			: selectedContent;
	});

	// Ingest state
	let ingestTitle = $state('');
	let ingestArtist = $state('');
	let ingestCreatorEmail = $state('');
	let ingestCreatorDid = $state('');
	let ingestGenre = $state('Cyberpunk / Synthwave');
	let ingestFile = $state<File | null>(null);
	let intakeBusy = $state(false);
	type IngestNotice = { code: string; message: string };
	let ingestAnalysisNotice = $state<IngestNotice | null>(null);
	let intakeNotice = $state<IngestNotice | null>(null);
	let intakeBrandingReady = $state<boolean | null>(null);
	let intakeBrandingError = $state<string | null>(null);

	// Split Sheet Global Calculation State
	let splitMode = $state<'pro-rata' | 'equal'>('pro-rata');
	let curatorReservePercent = $state(10);

	function applySplitPreferences(value: unknown): void {
		if (!value || typeof value !== 'object') return;
		const data = value as Record<string, unknown>;
		if (data.splitMode === 'pro-rata' || data.splitMode === 'equal') splitMode = data.splitMode;
		if (
			typeof data.curatorReservePercent === 'number' &&
			Number.isFinite(data.curatorReservePercent) &&
			data.curatorReservePercent >= 0 &&
			data.curatorReservePercent <= 30
		) {
			curatorReservePercent = data.curatorReservePercent;
		}
	}

	function readSplitPreferences(): void {
		const saved = localStorage.getItem('showrunner_studio_prefs');
		if (!saved) return;
		try {
			applySplitPreferences(JSON.parse(saved));
		} catch {
			// Invalid browser preferences never replace server-resolved identity.
		}
	}

	function handleSettingsUpdated(event: Event): void {
		applySplitPreferences((event as CustomEvent<unknown>).detail);
	}

	const activeCompilationSplit = $derived.by(() => {
		const identityState = page.data.showrunnerIdentity;
		if (!identityState || identityState.status !== 'resolved') {
			return {
				status: 'unavailable' as const,
				code: identityState?.code ?? 'showrunner_identity_required'
			};
		}
		try {
			return {
				status: 'resolved' as const,
				value: computeCompilationSplitSheet(
					contentItems.filter((c) => c.status === 'approved'),
					{
						showrunnerIdentity: identityState.identity,
						showrunnerFeePercent: curatorReservePercent,
						mode: splitMode
					}
				)
			};
		} catch (error) {
			return {
				status: 'unavailable' as const,
				code: error instanceof SplitSheetIdentityError ? error.code : 'split_sheet_identity_invalid'
			};
		}
	});

	const genreOptions = $derived(
		[...new Set(contentItems.map((item) => item.genre.trim()).filter(Boolean))].sort((a, b) =>
			a.localeCompare(b)
		)
	);

	const sourceOptions = $derived.by(() => {
		const map = new SvelteMap<string, string>();
		for (const s of configuredSources.filter((src) => src.enabled)) {
			map.set(s.id, s.name);
		}
		for (const item of contentItems) {
			if (item.sourceId && item.sourceName && !map.has(item.sourceId)) {
				map.set(item.sourceId, item.sourceName);
			}
		}
		return [...map.entries()].map(([id, name]) => ({ id, name }));
	});

	const filteredContent = $derived(
		contentItems.filter((item) => {
			if (statusFilter !== 'all' && item.status !== statusFilter) return false;
			if (genreFilter !== 'all' && item.genre !== genreFilter) return false;
			if (sourceFilter !== 'all' && item.sourceId !== sourceFilter) return false;
			if (searchQuery.trim()) {
				const q = searchQuery.trim().toLowerCase();
				return (
					item.title.toLowerCase().includes(q) ||
					item.creatorName.toLowerCase().includes(q) ||
					item.genre.toLowerCase().includes(q) ||
					(item.sourceName ?? '').toLowerCase().includes(q) ||
					(item.tags ?? []).some((t) => t.toLowerCase().includes(q)) ||
					item.creatorDid?.toLowerCase().includes(q) ||
					item.contentDid.toLowerCase().includes(q)
				);
			}
			return true;
		})
	);

	const approvedCount = $derived(contentItems.filter((c) => c.status === 'approved').length);
	const pendingCount = $derived(contentItems.filter((c) => c.status === 'pending_review').length);
	const activeDownloadsCount = $derived(downloadSummary.activeCount + downloadSummary.queuedCount);

	function openLabelReview() {
		if (onNavigateStation) {
			onNavigateStation('branding');
			return;
		}
		void goto(resolve('/?station=branding'));
	}

	function inspectContent(item: ShowrunnerContentItem) {
		selectedContent = item;
		showPreviewModal = true;
	}

	function queueDownloadFromPreview(item: ShowrunnerContentItem) {
		showPreviewModal = false;
		void enqueueItems([item]);
	}

	function analyzeIngestSource() {
		if (!ingestTitle.trim() || !ingestArtist.trim()) return;
		ingestAnalysisNotice = {
			code: 'technical_probe_requires_source',
			message: ingestFile
				? 'Admit the selected source to measure it. The intake API returns real ffprobe evidence after custody; this panel never invents resolution, framerate or loudness.'
				: 'Select a source media file, then admit it. Technical QC is measured by the intake custody route, never estimated in the browser.'
		};
		showToast('technical_probe_requires_source — no measurements were produced.');
	}

	interface IntakeRefusal {
		code: string;
		message: string;
	}

	async function finalizeUpload(): Promise<void> {
		if (intakeBusy) return;
		if (
			!ingestTitle.trim() ||
			!ingestArtist.trim() ||
			!ingestCreatorEmail.trim().includes('@') ||
			!ingestCreatorDid.trim().startsWith('did:')
		)
			return;
		if (!ingestFile) {
			intakeNotice = {
				code: 'intake_source_required',
				message:
					'No source file was chosen. Select the media file to stream it to the local intake custody route; metadata alone is never admitted.'
			};
			showToast('intake_source_required — choose a source file.');
			return;
		}
		const file = ingestFile;
		intakeBusy = true;
		intakeBrandingReady = null;
		intakeBrandingError = null;
		intakeNotice = {
			code: 'intake_uploading',
			message: `Streaming ${file.name} (${formatBytes(file.size)}) to the local intake custody route…`
		};
		try {
			const sha256 = await mediaSha256(file).catch(() => undefined);
			if (!sha256) {
				intakeNotice = {
					code: 'intake_digest_unavailable',
					message:
						'The browser could not compute the SHA-256 custody digest, so the source was not admitted.'
				};
				return;
			}
			const headers: Record<string, string> = {
				'content-type': file.type || 'application/octet-stream',
				'x-source-file-name': file.name,
				'x-source-sha256': sha256
			};
			const response = await fetch('/api/local/intake/source/stream', {
				method: 'POST',
				headers,
				body: file
			});
			const body = (await response.json()) as {
				ok?: boolean;
				data?: {
					sourceFileName: string;
					sourceSha256: string;
					sourceByteLength: number;
					brandingReady?: boolean;
					brandingErrorClass?: string;
					probe?: { width?: number; height?: number; framesPerSecond?: number };
				};
				error?: string;
				message?: string;
			};
			if (!response.ok || !body.data) {
				const refusal = new Error(
					body.message ?? 'The source was refused before custody.'
				) as Error & IntakeRefusal;
				refusal.code = body.error ?? `intake_http_${response.status}`;
				throw refusal;
			}
			const admitted = body.data;
			const probe = admitted.probe;
			intakeBrandingReady = admitted.brandingReady !== false;
			intakeBrandingError = admitted.brandingErrorClass ?? null;
			const probeCopy =
				probe?.width && probe?.height
					? ` · ${probe.width}×${probe.height}${probe.framesPerSecond ? ` ${probe.framesPerSecond}fps` : ''}`
					: '';
			intakeNotice = {
				code: 'intake_source_admitted',
				message: `Admitted ${admitted.sourceFileName} · ${formatBytes(admitted.sourceByteLength)} · SHA-256 ${admitted.sourceSha256.slice(0, 12)}…${probeCopy}. ${
					admitted.brandingReady === false
						? `Label Review is not linked (${admitted.brandingErrorClass ?? 'incoming_root_unavailable'}).`
						: 'Ready for Label Review.'
				} Metadata fields remain declared, not verified.`
			};
			showToast(`intake_source_admitted — ${admitted.sourceFileName}`);
		} catch (error) {
			const classified = error as Error & Partial<IntakeRefusal>;
			intakeBrandingReady = null;
			intakeBrandingError = null;
			intakeNotice = {
				code: classified.code ?? 'intake_transport_failed',
				message: classified.message ?? 'The source could not be admitted.'
			};
			showToast(`${intakeNotice.code} — source was not admitted.`);
		} finally {
			intakeBusy = false;
		}
	}

	function handleAgentUiCommand(event: Event): void {
		if (oaeiStation !== 'inbox') return;
		const cmd = (event as CustomEvent<AgentUiCommand>).detail;
		if (!cmd || !cmd.type) return;
		const p = cmd.payload ?? {};
		if (p.station && p.station !== 'inbox') return;
		if (cmd.type === 'refresh_station') {
			void loadLiveCommand();
			void loadDownloads();
			void loadAutopilot();
			void loadConfiguredSources();
		} else if (cmd.type === 'set_filter') {
			if (typeof p.searchQuery === 'string') searchQuery = p.searchQuery;
			else if (typeof p.search === 'string') searchQuery = p.search;
			else if (typeof p.query === 'string') searchQuery = p.query;
			if (typeof p.statusFilter === 'string') statusFilter = p.statusFilter;
			else if (typeof p.status === 'string') statusFilter = p.status;
			else if (typeof p.filter === 'string') statusFilter = p.filter;
			if (typeof p.genreFilter === 'string') genreFilter = p.genreFilter;
			else if (typeof p.genre === 'string') genreFilter = p.genre;
			if (typeof p.sourceFilter === 'string') sourceFilter = p.sourceFilter;
			else if (typeof p.source === 'string') sourceFilter = p.source;
		} else if (cmd.type === 'select_item') {
			const targetId =
				typeof p.contentDid === 'string'
					? p.contentDid
					: typeof p.mediaDid === 'string'
						? p.mediaDid
						: typeof p.itemId === 'string'
							? p.itemId
							: '';
			if (targetId) {
				const match = contentItems.find(
					(item) => item.contentDid === targetId || item.mediaDid === targetId
				);
				if (match) {
					pendingSelectItemId = null;
					inspectContent(match);
				} else if (commandSource === 'connecting' || contentItems.length === 0) {
					pendingSelectItemId = targetId;
				}
			}
		} else if (cmd.type === 'open_drawer') {
			const drawer = typeof p.drawer === 'string' ? p.drawer : '';
			if (drawer === 'sources' || drawer === 'content_sources') {
				sourcesDrawerOpen = true;
			} else if (drawer === 'preview' && selectedContent) {
				showPreviewModal = true;
			}
		} else if (cmd.type === 'close_drawers') {
			sourcesDrawerOpen = false;
			showPreviewModal = false;
		}
	}

	$effect(() => {
		if (oaeiStation !== 'inbox') return;
		const openDrawers: string[] = [];
		if (sourcesDrawerOpen) openDrawers.push('sources');
		if (showPreviewModal) openDrawers.push('preview');
		const activeFilterParts = [
			statusFilter !== 'all' ? `status:${statusFilter}` : '',
			genreFilter !== 'all' ? `genre:${genreFilter}` : '',
			sourceFilter !== 'all' ? `source:${sourceFilter}` : ''
		].filter(Boolean);
		const ingestDirty =
			activeTab === 'ingest' &&
			Boolean(
				ingestTitle.trim() ||
				ingestArtist.trim() ||
				ingestCreatorEmail.trim() ||
				ingestCreatorDid.trim() ||
				ingestFile
			);
		publishOperatorContext({
			station: 'inbox',
			subTab: activeTab,
			selectedItemId: selectedContent?.contentDid ?? selectedContent?.mediaDid ?? null,
			selectedTitle: selectedContent?.title ?? null,
			selectedArtist: selectedContent?.creatorName ?? null,
			filter: activeFilterParts.length > 0 ? activeFilterParts.join(',') : null,
			search: searchQuery.trim() || null,
			dirty: ingestDirty,
			openDrawers
		});
	});

	function handleGlobalKeydown(e: KeyboardEvent): void {
		if (e.defaultPrevented || e.key !== 'Escape') return;
		if (showPreviewModal) {
			e.preventDefault();
			showPreviewModal = false;
			return;
		}
		if (document.querySelector('dialog[open]')) return;
		if (sourcesDrawerOpen) {
			e.preventDefault();
			sourcesDrawerOpen = false;
		}
	}

	onMount(() => {
		readSplitPreferences();
		if (!hideTabs) {
			const rawTab = new URLSearchParams(window.location.search).get('tab');
			if (rawTab && !isShowrunnerTab(rawTab)) {
				const url = new URL(window.location.href);
				url.searchParams.delete('tab');
				window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
			}
		}
		activeTab = readTabFromUrl();
		window.addEventListener('popstate', syncTabFromUrl);
		window.addEventListener('showrunner-settings-updated', handleSettingsUpdated);
		const oaeiEnabled = oaeiStation === 'inbox';
		if (oaeiEnabled) {
			window.addEventListener('keydown', handleGlobalKeydown);
			window.addEventListener('agent-os:ui-command', handleAgentUiCommand);
			window.dispatchEvent(
				new CustomEvent('agent-os:station-ready', { detail: { station: 'inbox' } })
			);
		}
		void loadLiveCommand();
		void loadDownloads();
		void loadAutopilot();
		void loadConfiguredSources();

		return () => {
			if (toastTimer) clearTimeout(toastTimer);
			if (pollTimer) clearInterval(pollTimer);
			window.removeEventListener('popstate', syncTabFromUrl);
			window.removeEventListener('showrunner-settings-updated', handleSettingsUpdated);
			if (oaeiEnabled) {
				window.removeEventListener('keydown', handleGlobalKeydown);
				window.removeEventListener('agent-os:ui-command', handleAgentUiCommand);
				window.dispatchEvent(
					new CustomEvent('agent-os:station-unmounted', { detail: { station: 'inbox' } })
				);
				clearOperatorContext();
			}
		};
	});

	onDestroy(() => {
		if (pollTimer) clearInterval(pollTimer);
	});
</script>

<div class="showrunner-station-shell">
	{#if embedded}<h1 class="sr-only">Showrunner Inbox and Downloads</h1>{/if}
	<ShowrunnerToast message={toastMessage} />

	{#if activeTab === 'submissions'}
		<ShowrunnerKpiStrip
			contentCount={contentItems.length}
			{approvedCount}
			{pendingCount}
			{activeDownloadsCount}
			completedDownloadsCount={downloadSummary.completedCount}
			connected={isConnected}
			needsReconnect={authExpired}
			showrunnerName={showrunnerDisplayName}
			{activeTab}
			onConnect={onOpenConnect}
			onDownloadAll={() => void enqueueItems(contentItems)}
			onViewDownloads={() =>
				onNavigateStation ? onNavigateStation('downloads') : selectTab('downloads')}
			onOpenBrandReview={openLabelReview}
		/>
	{/if}

	<section class="tab-viewport" aria-label="Showrunner workspace">
		{#if activeTab === 'downloads' && autopilot}
			<div
				class="autopilot-strip"
				role="status"
				data-oaei-target={oaeiStation === 'inbox' ? 'inbox-autopilot-strip' : undefined}
			>
				<div class="autopilot-strip-info">
					<span
						class="autopilot-dot"
						class:active={autopilot.config.enabled && autopilot.state !== 'error'}
						class:warn={autopilot.running ||
							autopilot.state === 'polling' ||
							autopilot.state === 'processing'}
					></span>
					<strong>
						{#if autopilot.running && autopilot.currentStage && autopilot.currentStage !== 'idle'}
							Source sync · {autopilot.currentStage.replace(/_/g, ' ')}…
						{:else if autopilot.config.enabled}
							Source sync · every {autopilot.config.intervalMinutes}m
						{:else}
							Source sync paused
						{/if}
					</strong>
					<span class="autopilot-detail">
						{#if autopilot.recentEvents[0]}
							{autopilot.recentEvents[0].message}
						{:else}
							{autopilot.config.autoDownload
								? 'Downloads new submissions from enabled sources.'
								: 'Checks enabled sources for submissions.'}
						{/if}
						{#if autopilot.health}
							· {autopilot.health.intake.unbranded} unbranded
						{/if}
					</span>
				</div>
				<div class="autopilot-strip-actions">
					{#if onNavigateStation && autopilot.directorManaged}
						<button
							type="button"
							class="btn-flow-secondary"
							onclick={() => onNavigateStation?.('settings', { tab: 'automation' })}
							>Hourly review</button
						>
					{/if}
					{#if authExpired && onOpenConnect}
						<button type="button" class="btn-flow-primary" onclick={onOpenConnect}>
							Reconnect
						</button>
					{/if}
					{#if configuredSources.length > 0}
						<button
							type="button"
							class="btn-flow-secondary"
							data-oaei-target={oaeiStation === 'inbox' ? 'inbox-sources-btn' : undefined}
							aria-expanded={sourcesDrawerOpen}
							onclick={() => (sourcesDrawerOpen = !sourcesDrawerOpen)}
						>
							Sources ({configuredSources.filter((s) => s.enabled).length})
						</button>
					{/if}
					<button
						type="button"
						class="btn-flow-secondary"
						data-oaei-target={oaeiStation === 'inbox' ? 'inbox-poll-btn' : undefined}
						disabled={autopilotBusy || autopilot.running}
						onclick={() => void runAutopilotAction('poll_now')}
					>
						{autopilotBusy || autopilot.running ? 'Polling…' : 'Poll now'}
					</button>
					<button
						type="button"
						class="btn-flow-secondary"
						disabled={autopilotBusy}
						onclick={() => void runAutopilotAction(autopilot?.config.enabled ? 'pause' : 'resume')}
					>
						{autopilot.config.enabled ? 'Pause sync' : 'Resume sync'}
					</button>
				</div>
			</div>

			{#if sourcesDrawerOpen}
				<div
					class="sources-drawer"
					role="region"
					aria-label="Connected content sources"
					data-oaei-target={oaeiStation === 'inbox' ? 'inbox-sources-drawer' : undefined}
					data-oaei-drawer-open={oaeiStation === 'inbox' ? 'true' : undefined}
				>
					<div class="sources-drawer-head">
						<div>
							<strong>Connected sources</strong>
							<span class="autopilot-detail">
								Your Sentinel session connects across every Showrunner you produce for plus
								ocmeco.org tag feeds.
							</span>
						</div>
						<button
							type="button"
							class="btn-flow-secondary"
							disabled={sourcesBusy}
							onclick={() => void discoverAllShowrunners()}
						>
							{sourcesBusy ? 'Scanning…' : 'Discover All Accessible Showrunners'}
						</button>
					</div>

					<div class="sources-list">
						{#each configuredSources as src (src.id)}
							{@const summary = sourcesSummary.find((s) => s.sourceId === src.id)}
							<div class="source-row">
								<div class="source-row-main">
									<label class="source-check">
										<input
											type="checkbox"
											checked={src.enabled}
											disabled={sourcesBusy}
											onchange={(e) =>
												void updateContentSource(src, { enabled: e.currentTarget.checked })}
										/>
										<strong>{src.name}</strong>
									</label>
									<span class="source-url">{src.baseUrl}</span>
									{#if summary}
										<span class="source-status" class:ok={summary.ok}>
											{summary.ok ? `${summary.itemCount} matched` : summary.code || 'offline'}
										</span>
									{:else if src.accessStatus && src.accessStatus !== 'unknown'}
										<span class="source-status" class:ok={src.accessStatus === 'verified'}>
											{src.accessStatus}
										</span>
									{/if}
								</div>

								<div class="source-row-controls">
									<label class="source-check">
										<input
											type="checkbox"
											checked={src.autoDownload}
											disabled={sourcesBusy || !src.enabled}
											onchange={(e) =>
												void updateContentSource(src, { autoDownload: e.currentTarget.checked })}
										/>
										<span>Auto-download</span>
									</label>

									{#if src.type === 'ocmeco'}
										<label class="tag-filter-field">
											<span>Tags</span>
											<input
												type="text"
												aria-label="ocmeco.org tag filter"
												bind:value={ocmeTagsDraft}
												placeholder="ocme, aimv"
											/>
											<button
												type="button"
												class="btn-flow-secondary"
												disabled={sourcesBusy}
												onclick={() =>
													void updateContentSource(src, {
														tags: ocmeTagsDraft
															.split(',')
															.map((t) => t.trim())
															.filter(Boolean)
													})}
											>
												Apply
											</button>
										</label>
										<label class="source-check">
											<input
												type="checkbox"
												checked={Boolean(src.includeAllOriginUploads)}
												disabled={sourcesBusy}
												onchange={(e) =>
													void updateContentSource(src, {
														includeAllOriginUploads: e.currentTarget.checked
													})}
											/>
											<span>All ocmeco.org uploads</span>
										</label>
									{/if}
								</div>
							</div>
						{/each}
					</div>

					<div class="add-source-row">
						<input
							type="url"
							aria-label="Add additional Showrunner URL"
							bind:value={customSourceUrl}
							placeholder="Add another Showrunner URL (e.g. https://dropasignal.link)"
						/>
						<button
							type="button"
							class="btn-flow-secondary"
							disabled={sourcesBusy || !customSourceUrl.trim()}
							onclick={() => void addCustomShowrunnerSource()}
						>
							Add Source
						</button>
					</div>
				</div>
			{/if}
		{/if}

		{#if activeTab === 'downloads'}
			<div data-oaei-target={oaeiStation === 'inbox' ? 'inbox-downloads-panel' : undefined}>
				<ShowrunnerDownloadsPanel
					jobs={downloadJobs}
					summary={downloadSummary}
					{intakeDir}
					connected={isConnected}
					needsReconnect={authExpired}
					showrunnerName={showrunnerDisplayName}
					availableSubmissionCount={contentItems.length}
					busy={downloadBusy}
					onConnect={onOpenConnect}
					onDownloadAll={() => void enqueueItems(contentItems)}
					onRetry={(id) => void postDownloadAction({ action: 'retry', ...(id ? { id } : {}) })}
					onCancel={(id) => void postDownloadAction({ action: 'cancel', ...(id ? { id } : {}) })}
					onClearFinished={() => void postDownloadAction({ action: 'clear_finished' })}
					onOpenFolder={(path) =>
						void postDownloadAction({ action: 'open_folder', ...(path ? { path } : {}) })}
					onOpenBrandReview={openLabelReview}
				/>
			</div>
		{/if}

		{#if activeTab === 'submissions'}
			<div data-oaei-target={oaeiStation === 'inbox' ? 'inbox-submissions-panel' : undefined}>
				{#if activeDownloadsCount > 0}
					<div class="inline-download-banner" role="status">
						<span>
							<strong>Downloading {downloadSummary.activeCount}</strong>
							{#if downloadSummary.queuedCount > 0}
								· {downloadSummary.queuedCount} queued
							{/if}
							{#if downloadSummary.overallPercent !== null}
								· {downloadSummary.overallPercent.toFixed(0)}% complete
							{/if}
						</span>
						<button
							type="button"
							class="btn-flow-secondary"
							onclick={() =>
								onNavigateStation ? onNavigateStation('downloads') : selectTab('downloads')}
						>
							Watch Downloads
						</button>
					</div>
				{/if}

				<ShowrunnerSubmissionsPanel
					{filteredContent}
					totalCount={contentItems.length}
					bind:searchQuery
					bind:statusFilter
					bind:genreFilter
					bind:sourceFilter
					genres={genreOptions}
					sources={sourceOptions}
					{downloadJobsByDid}
					connected={isConnected}
					loading={commandSource === 'connecting'}
					{authExpired}
					errorMessage={commandErrorMessage}
					onRefresh={() => void loadLiveCommand()}
					onConnect={onOpenConnect}
					onDownloadItem={(item) => void enqueueItems([item])}
					onDownloadAll={() => void enqueueItems(filteredContent)}
					onInspect={inspectContent}
				/>

				{#if autopilot}
					<footer
						class="autopilot-strip autopilot-footer"
						role="status"
						data-oaei-target={oaeiStation === 'inbox' ? 'inbox-autopilot-strip' : undefined}
					>
						<div class="autopilot-strip-info">
							<span
								class="autopilot-dot"
								class:active={autopilot.config.enabled && autopilot.state !== 'error'}
								class:warn={autopilot.running ||
									autopilot.state === 'polling' ||
									autopilot.state === 'processing'}
							></span>
							<strong>
								{#if autopilot.running && autopilot.currentStage && autopilot.currentStage !== 'idle'}
									Source sync · {autopilot.currentStage.replace(/_/g, ' ')}…
								{:else if autopilot.config.enabled}
									Source sync · every {autopilot.config.intervalMinutes}m
								{:else}
									Source sync paused
								{/if}
							</strong>
							{#if autopilot.health}
								<span class="autopilot-detail">· {autopilot.health.intake.unbranded} unbranded</span
								>
							{/if}
						</div>
						<div class="autopilot-strip-actions">
							{#if onNavigateStation && autopilot.directorManaged}
								<button
									type="button"
									class="btn-flow-secondary"
									onclick={() => onNavigateStation?.('settings', { tab: 'automation' })}
									>Hourly review</button
								>
							{/if}
							{#if configuredSources.length > 0}
								<button
									type="button"
									class="btn-flow-secondary"
									data-oaei-target={oaeiStation === 'inbox' ? 'inbox-sources-btn' : undefined}
									aria-expanded={sourcesDrawerOpen}
									onclick={() => (sourcesDrawerOpen = !sourcesDrawerOpen)}
								>
									Sources ({configuredSources.filter((s) => s.enabled).length})
								</button>
							{/if}
							<button
								type="button"
								class="btn-flow-secondary"
								data-oaei-target={oaeiStation === 'inbox' ? 'inbox-poll-btn' : undefined}
								disabled={autopilotBusy || autopilot.running}
								onclick={() => void runAutopilotAction('poll_now')}
							>
								{autopilotBusy || autopilot.running ? 'Polling…' : 'Poll now'}
							</button>
							<button
								type="button"
								class="btn-flow-secondary"
								disabled={autopilotBusy}
								onclick={() =>
									void runAutopilotAction(autopilot?.config.enabled ? 'pause' : 'resume')}
							>
								{autopilot.config.enabled ? 'Pause sync' : 'Resume sync'}
							</button>
						</div>
					</footer>

					{#if sourcesDrawerOpen}
						<div
							class="sources-drawer"
							role="region"
							aria-label="Connected content sources"
							data-oaei-target={oaeiStation === 'inbox' ? 'inbox-sources-drawer' : undefined}
							data-oaei-drawer-open={oaeiStation === 'inbox' ? 'true' : undefined}
						>
							<div class="sources-drawer-head">
								<div>
									<strong>Connected sources</strong>
									<span class="autopilot-detail">
										Your Sentinel session connects across every Showrunner you produce for plus
										ocmeco.org tag feeds.
									</span>
								</div>
								<button
									type="button"
									class="btn-flow-secondary"
									disabled={sourcesBusy}
									onclick={() => void discoverAllShowrunners()}
								>
									{sourcesBusy ? 'Scanning…' : 'Discover All Accessible Showrunners'}
								</button>
							</div>

							<div class="sources-list">
								{#each configuredSources as src (src.id)}
									{@const summary = sourcesSummary.find((s) => s.sourceId === src.id)}
									<div class="source-row">
										<div class="source-row-main">
											<label class="source-check">
												<input
													type="checkbox"
													checked={src.enabled}
													disabled={sourcesBusy}
													onchange={(e) =>
														void updateContentSource(src, { enabled: e.currentTarget.checked })}
												/>
												<strong>{src.name}</strong>
											</label>
											<span class="source-url">{src.baseUrl}</span>
											{#if summary}
												<span class="source-status" class:ok={summary.ok}>
													{summary.ok ? `${summary.itemCount} matched` : summary.code || 'offline'}
												</span>
											{:else if src.accessStatus && src.accessStatus !== 'unknown'}
												<span class="source-status" class:ok={src.accessStatus === 'verified'}>
													{src.accessStatus}
												</span>
											{/if}
										</div>

										<div class="source-row-controls">
											<label class="source-check">
												<input
													type="checkbox"
													checked={src.autoDownload}
													disabled={sourcesBusy || !src.enabled}
													onchange={(e) =>
														void updateContentSource(src, {
															autoDownload: e.currentTarget.checked
														})}
												/>
												<span>Auto-download</span>
											</label>
										</div>
									</div>
								{/each}
							</div>

							<div class="add-source-row">
								<input
									type="url"
									aria-label="Add additional Showrunner URL"
									bind:value={customSourceUrl}
									placeholder="Add another Showrunner URL (e.g. https://dropasignal.link)"
								/>
								<button
									type="button"
									class="btn-flow-secondary"
									disabled={sourcesBusy || !customSourceUrl.trim()}
									onclick={() => void addCustomShowrunnerSource()}
								>
									Add Source
								</button>
							</div>
						</div>
					{/if}
				{/if}
			</div>
		{/if}

		{#if activeTab === 'ingest'}
			<div data-oaei-target={oaeiStation === 'inbox' ? 'inbox-ingest-panel' : undefined}>
				<ShowrunnerIngestPanel
					bind:ingestTitle
					bind:ingestArtist
					bind:ingestCreatorEmail
					bind:ingestCreatorDid
					bind:ingestGenre
					bind:ingestFile
					{intakeBusy}
					{ingestAnalysisNotice}
					{intakeNotice}
					onAnalyze={analyzeIngestSource}
					onFinalize={finalizeUpload}
				/>
				{#if intakeBrandingReady !== null}
					<div class="label-review-handoff">
						{#if intakeBrandingReady}
							<button type="button" class="btn-flow-primary" onclick={openLabelReview}>
								Open Label Review
							</button>
						{:else}
							<button
								type="button"
								class="btn-flow-primary"
								disabled
								aria-describedby="label-review-unavailable"
							>
								Open Label Review
							</button>
							<span id="label-review-unavailable" class="label-review-reason">
								Label Review is unavailable: the custody route reported {intakeBrandingError ??
									'incoming_root_unavailable'}.
							</span>
						{/if}
					</div>
				{/if}
			</div>
		{/if}

		{#if activeTab === 'splitsheets'}
			<div data-oaei-target={oaeiStation === 'inbox' ? 'inbox-splitsheets-panel' : undefined}>
				<ShowrunnerSplitsheetsPanel {activeCompilationSplit} {curatorReservePercent} {splitMode} />
			</div>
		{/if}
	</section>

	<ShowrunnerPreviewModal
		open={showPreviewModal}
		item={resolvedSelectedContent}
		onClose={() => (showPreviewModal = false)}
		onQueueDownload={queueDownloadFromPreview}
		onOpenBrandReview={openLabelReview}
	/>
</div>

<style>
	.showrunner-station-shell {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
		background: var(--color-surface-bg);
		color: var(--color-text-secondary);
		font-family: var(--font-sans);
		overflow: hidden;
	}

	.inline-download-banner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		margin-bottom: var(--space-3);
		padding: var(--space-2) var(--space-4);
		border: 1px solid var(--color-accent-interactive-border);
		border-radius: var(--radius-lg);
		background: var(--color-accent-interactive-soft);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
	}

	.autopilot-strip {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		margin-bottom: var(--space-3);
		padding: var(--space-2) var(--space-4);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-card);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
	}

	.autopilot-strip-info,
	.autopilot-strip-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
	}

	.autopilot-dot {
		width: 0.45rem;
		height: 0.45rem;
		border-radius: var(--radius-full);
		background: var(--color-text-muted);
		flex-shrink: 0;
	}

	.autopilot-dot.active {
		background: var(--color-status-ok);
	}

	.autopilot-dot.warn {
		background: var(--color-status-warn);
	}

	.autopilot-detail {
		color: var(--color-text-secondary);
	}

	.sources-drawer {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		margin-bottom: var(--space-3);
		padding: var(--space-3) var(--space-4);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-raised);
		font-size: var(--text-xs);
	}

	.sources-drawer-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
	}

	.sources-drawer-head > div {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.sources-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.source-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface-card);
	}

	.source-row-main,
	.source-row-controls {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
	}

	.source-check {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		color: var(--color-text-primary);
		cursor: pointer;
	}

	.source-url {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}

	.source-status {
		font-size: var(--text-2xs);
		padding: 1px 6px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-secondary);
	}

	.source-status.ok {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok-border);
		color: var(--color-status-ok);
	}

	.tag-filter-field {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
	}

	.tag-filter-field input,
	.add-source-row input {
		font: inherit;
		font-size: var(--text-xs);
		padding: 4px 8px;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
	}

	.add-source-row {
		display: flex;
		gap: var(--space-2);
		align-items: center;
	}

	.add-source-row input {
		flex: 1;
	}

	.showrunner-station-shell :global(.panel-section) {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.showrunner-station-shell :global(.panel-header-row) {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.showrunner-station-shell :global(.panel-heading) {
		font-size: var(--text-md);
		font-weight: var(--weight-bold);
		color: var(--color-text-primary);
		margin: 0;
	}

	.showrunner-station-shell :global(.panel-subheading) {
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}

	.showrunner-station-shell :global(.btn-flow-primary) {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		border: 1px solid var(--color-accent-interactive);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		font-weight: var(--weight-bold);
		padding: 8px 14px;
		cursor: pointer;
		transition:
			filter var(--duration-fast) var(--ease-standard),
			opacity var(--duration-fast) var(--ease-standard);
	}

	.showrunner-station-shell :global(.btn-flow-primary:hover:not(:disabled)) {
		filter: brightness(1.08);
	}

	.showrunner-station-shell :global(.btn-flow-secondary) {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		padding: 8px 14px;
		cursor: pointer;
		transition:
			background var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard),
			opacity var(--duration-fast) var(--ease-standard);
	}

	.showrunner-station-shell :global(.btn-flow-secondary:hover:not(:disabled)) {
		background: var(--color-surface-overlay);
		border-color: var(--color-border-glass-strong);
		color: var(--color-text-primary);
	}

	.showrunner-station-shell :global(.btn-flow-primary:disabled),
	.showrunner-station-shell :global(.btn-flow-secondary:disabled) {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.showrunner-station-shell :global(.btn-flow-secondary.green) {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
		border-color: var(--color-status-ok-border);
	}

	.showrunner-station-shell :global(.modal-header) {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: var(--space-4) var(--space-5);
		background: var(--color-surface-inset);
		border-bottom: 1px solid var(--color-border-subtle);
	}

	.showrunner-station-shell :global(.btn-close) {
		background: transparent;
		border: none;
		color: var(--color-text-muted);
		font-size: var(--text-md);
		cursor: pointer;
	}

	.showrunner-station-shell :global(.modal-body) {
		padding: var(--space-5);
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.showrunner-station-shell :global(.modal-actions-bar) {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
	}

	.showrunner-station-shell :global(.mono) {
		font-family: var(--font-mono);
	}

	.autopilot-footer {
		margin-top: var(--space-4);
		margin-bottom: 0;
		background: transparent;
		border: none;
		border-top: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-none);
		padding: var(--space-3) 0 0;
	}

	.tab-viewport {
		flex: 1;
		overflow-y: auto;
		padding: var(--space-4) var(--space-5);
	}

	.label-review-handoff {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		margin-top: var(--space-3);
		padding: var(--space-3) var(--space-4);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-card);
	}

	.label-review-reason {
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}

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
</style>
