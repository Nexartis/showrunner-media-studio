<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script module lang="ts">
	/**
	 * The station registry — the single source of truth for order, labels,
	 * hotkeys and the Alt+N mapping. The nav, the keyboard handler, the
	 * deep-link validator and other operator surfaces (HomeDashboard) read it.
	 */
	export type ShowrunnerStation =
		| 'inbox'
		| 'branding'
		| 'library'
		| 'compiler'
		| 'master'
		| 'settings'
		| 'dj-mix'
		| 'publishing'
		// Legacy aliases preserved for bookmarks, deep links, and protocol handlers
		| 'home'
		| 'command'
		| 'compilation'
		| 'curation'
		| 'studio'
		| 'intake'
		| 'downloads'
		| 'review';

	export interface ShowrunnerStationDef {
		id: ShowrunnerStation;
		label: string;
		title: string;
		hotkey: string;
	}

	/** Primary 5-station AIMVS Media Studio navigation + Settings. */
	export const STATIONS: ShowrunnerStationDef[] = [
		{
			id: 'inbox',
			label: 'Inbox & Sync',
			title: 'Showrunner Submissions, Local Media Ingest, Review Queue & Weekly Overview',
			hotkey: 'Alt+1'
		},
		{
			id: 'branding',
			label: 'Brand & Label',
			title: 'Curator Branding Review, SIGNAL Research & Finishing Overlay Designer',
			hotkey: 'Alt+2'
		},
		{
			id: 'library',
			label: 'Library & Curation',
			title: 'Local Curation Inventory & Showrunner Branded Library',
			hotkey: 'Alt+3'
		},
		{
			id: 'compiler',
			label: 'Show Compiler',
			title: 'Broadcast Running Order, Multi-Track NLE & AI Bumper / Fill-In Studio',
			hotkey: 'Alt+4'
		},
		{
			id: 'master',
			label: 'Master & Deliver',
			title: 'Broadcast Masters, Final Review, Split Sheets & Showrunner Delivery',
			hotkey: 'Alt+5'
		},
		{
			id: 'settings',
			label: 'Settings',
			title: 'Operator Preferences, Providers & Desktop Runtime',
			hotkey: 'Alt+9'
		}
	];

	const VALID_STATION_IDS = new Set<string>([
		'inbox',
		'branding',
		'library',
		'compiler',
		'master',
		'settings',
		'dj-mix',
		'publishing',
		'home',
		'command',
		'compilation',
		'curation',
		'studio',
		'intake',
		'downloads',
		'review'
	]);

	/** KeyboardEvent.code → station. Option+digit yields ¡™£… on macOS, so the
	 * physical code is the only reliable selector. Numpad codes are accepted. */
	export const STATION_BY_CODE = new Map<string, ShowrunnerStation>(
		STATIONS.flatMap((station) => {
			if (!station.hotkey) return [];
			const digit = station.hotkey.replace(/^Alt\+/, '');
			return [
				[`Digit${digit}`, station.id] as [string, ShowrunnerStation],
				[`Numpad${digit}`, station.id] as [string, ShowrunnerStation]
			];
		})
	);

	export function isShowrunnerStation(value: string): value is ShowrunnerStation {
		return VALID_STATION_IDS.has(value);
	}

	export const SHOWRUNNER_TAB_IDS = [
		'submissions',
		'downloads',
		'ingest',
		'team',
		'splitsheets'
	] as const;
	export type ShowrunnerTabId = (typeof SHOWRUNNER_TAB_IDS)[number];
	export function isShowrunnerTab(value: string): value is ShowrunnerTabId {
		return (SHOWRUNNER_TAB_IDS as readonly string[]).includes(value);
	}
</script>

<script lang="ts">
	import { onDestroy, onMount, untrack } from 'svelte';
	import { pushState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import CurationWorkspace from './CurationWorkspace.svelte';
	import DjMixWorkspace from './DjMixWorkspace.svelte';
	import { StationSubnav } from '$lib/components/shared';
	import FinishingWorkspace from './FinishingWorkspace.svelte';
	import { createShowFinishingProfile, type FinishingProfile } from '$lib/finishing';
	import MasterDeliverWorkspace from './MasterDeliverWorkspace.svelte';
	import PublishingWorkspace from './PublishingWorkspace.svelte';
	import ShowCompilerWorkspace from './ShowCompilerWorkspace.svelte';
	import ShowrunnerWorkspace from './ShowrunnerWorkspace.svelte';
	import ReviewQueue from './ReviewQueue.svelte';
	import BrandingReview from './BrandingReview.svelte';
	import HomeDashboard from './HomeDashboard.svelte';
	import CommandPalette from './CommandPalette.svelte';
	import ShowrunnerSettings from './ShowrunnerSettings.svelte';
	import EnvironmentBadge from './auth/EnvironmentBadge.svelte';
	import EnvironmentSwitcher from './auth/EnvironmentSwitcher.svelte';
	import SignInPanel from './auth/SignInPanel.svelte';
	import ShowrunnerBadge from './auth/ShowrunnerBadge.svelte';
	import ShowrunnerPicker from './auth/ShowrunnerPicker.svelte';
	import DesktopShowrunnerConnectModal, {
		type DesktopShowrunnerConnection
	} from './auth/DesktopShowrunnerConnectModal.svelte';
	import type { DownloadQueueSummary } from '$lib/server/showrunner-downloads';
	import {
		envBadgeLabel,
		hasSiteStep,
		siteLabelFor,
		sortSitesDomainFirst
	} from './auth/environment';
	import type {
		DeploymentStudioEnv,
		SelectedStudioEnv,
		SelectionView,
		ShowrunnerSite,
		StudioSelection
	} from './auth/types';

	interface Props {
		initialStation?: ShowrunnerStation;
		/** Resolved environment from the layout load (SSR value, no flash). */
		studioEnv?: SelectedStudioEnv;
		deploymentEnv?: DeploymentStudioEnv;
		authenticated?: boolean;
		userEmail?: string | null;
		/** The server-owned selection (cookie v2: did + slug), never an address. */
		selection?: StudioSelection | null;
	}

	const DEFAULT_STATION: ShowrunnerStation = 'compiler';
	let {
		initialStation = DEFAULT_STATION,
		studioEnv = 'local',
		deploymentEnv = studioEnv,
		authenticated = studioEnv === 'local',
		userEmail = null,
		selection = null
	}: Props = $props();

	const remote = $derived(studioEnv !== 'local');
	const envLabel = $derived(envBadgeLabel(studioEnv));
	let selected = $state<SelectionView | null>(
		untrack(() =>
			selection
				? {
						did: selection.did,
						slug: selection.slug,
						name: selection.slug,
						siteSlug: selection.siteSlug ?? null,
						siteLabel: selection.siteLabel ?? null
					}
				: null
		)
	);
	let switcherOpen = $state(false);
	let pickerOpen = $state(false);
	let desktopConnectOpen = $state(false);
	let desktopConnection = $state<DesktopShowrunnerConnection | null>(null);
	let downloadSummary = $state<DownloadQueueSummary | null>(null);
	let pickerAutoOpened = false;
	let designerProfile = $state<FinishingProfile>(
		createShowFinishingProfile({ presetId: 'music-video', durationSeconds: 180 })
	);

	interface CatalogSiteHint {
		siteDid?: string;
		siteSlug?: string;
		name?: string;
		domain?: string;
		siteOrigin?: string;
		addressState?: string;
		status?: string;
	}

	interface CatalogRowHint {
		did: string;
		slug?: string;
		name?: string;
		sites?: CatalogSiteHint[];
	}

	/** Active sites only; a leaked archived row is never a display or a target. */
	function readSites(row: CatalogRowHint): ShowrunnerSite[] {
		return (Array.isArray(row.sites) ? row.sites : [])
			.filter((site) => site.status !== 'archived')
			.map((site) => ({
				siteDid: site.siteDid ?? '',
				siteSlug: site.siteSlug ?? '',
				name: site.name ?? '',
				domain: site.domain ?? '',
				siteOrigin: site.siteOrigin ?? '',
				addressState:
					site.addressState === 'ready' || site.addressState === 'invalid'
						? site.addressState
						: 'missing'
			}));
	}

	/**
	 * The site label for the badge. The selection cookie carries no site; the
	 * server re-resolves the primary site on every read (domain-first), so the
	 * domain-first ready site is the honest default when no site hint is present.
	 */
	function resolvedSiteLabel(row: CatalogRowHint, current: StudioSelection): string | null {
		const sites = readSites(row);
		if (!hasSiteStep({ sites })) return null;
		if (current.siteSlug) {
			const match = sites.find((site) => site.siteSlug === current.siteSlug);
			if (match) return siteLabelFor({ sites }, match);
		}
		const primary = sortSitesDomainFirst(sites.filter((site) => site.addressState === 'ready'))[0];
		return primary ? siteLabelFor({ sites }, primary) : null;
	}

	async function resolveSelectionName(): Promise<void> {
		if (!selection || !remote) return;
		try {
			const response = await fetch('/api/showrunners', { headers: { accept: 'application/json' } });
			if (!response.ok) return;
			const body = (await response.json()) as { showrunners?: CatalogRowHint[] };
			const match = body.showrunners?.find((row) => row.did === selection.did);
			if (match) {
				selected = {
					did: selection.did,
					slug: selection.slug,
					name: match.name || selection.slug,
					siteSlug: selection.siteSlug ?? null,
					siteLabel: resolvedSiteLabel(match, selection)
				};
			}
		} catch {
			// The slug remains the honest fallback; the picker refreshes the row.
		}
	}

	function focusBadge(): void {
		if (typeof document === 'undefined') return;
		requestAnimationFrame(() => {
			document.getElementById('showrunner-badge-button')?.focus();
		});
	}

	/** Open the picker once when Command is first visited with no selection. */
	function maybeAutoOpenPicker(station: ShowrunnerStation): void {
		if (station !== 'command' || !remote || !authenticated) return;
		if (selected || pickerAutoOpened) return;
		pickerAutoOpened = true;
		pickerOpen = true;
	}

	let currentStation = $state<ShowrunnerStation>(DEFAULT_STATION);
	let inboxSubTab = $state<'downloads' | 'submissions' | 'ingest' | 'review' | 'overview'>('downloads');
	let brandingSubTab = $state<'review' | 'designer'>('review');
	let librarySubTab = $state<'curation' | 'branded'>('curation');
	let compilerSubView = $state<'order' | 'nle' | 'bumper'>('order');
	let masterSubTab = $state<'wheels' | 'final-review' | 'splitsheets'>('wheels');
	let paletteOpen = $state(false);
	let compilationDraftState = $state({ dirty: false, busy: false });
	let brandingDraftState = $state({ dirty: false, busy: false });
	let djMixDraftState = $state({ dirty: false, busy: false });
	let publishingDraftState = $state({ dirty: false, busy: false });
	let stationNotice = $state('');
	let admittedUrl = '';

	function normalizeStation(
		raw: ShowrunnerStation,
		tab?: string,
		finalReview?: boolean
	): { station: ShowrunnerStation } {
		if (raw === 'home') {
			inboxSubTab = 'overview';
			return { station: 'inbox' };
		}
		if (raw === 'command') {
			inboxSubTab = 'submissions';
			return { station: 'inbox' };
		}
		if (raw === 'downloads') {
			inboxSubTab = 'downloads';
			return { station: 'inbox' };
		}
		if (raw === 'intake') {
			inboxSubTab = 'ingest';
			return { station: 'inbox' };
		}
		if (raw === 'review') {
			inboxSubTab = 'review';
			return { station: 'inbox' };
		}
		if (raw === 'curation') {
			librarySubTab = 'curation';
			return { station: 'library' };
		}
		if (raw === 'compilation') {
			compilerSubView = 'nle';
			return { station: 'compiler' };
		}
		if (raw === 'studio') {
			compilerSubView = 'bumper';
			return { station: 'compiler' };
		}
		if (raw === 'inbox') {
			if (
				tab === 'downloads' ||
				tab === 'ingest' ||
				tab === 'review' ||
				tab === 'overview' ||
				tab === 'submissions'
			) {
				inboxSubTab = tab;
			}
			return { station: 'inbox' };
		}
		if (raw === 'branding') {
			if (tab === 'designer' || tab === 'review') brandingSubTab = tab;
			return { station: 'branding' };
		}
		if (raw === 'library') {
			if (tab === 'branded' || tab === 'curation') librarySubTab = tab;
			return { station: 'library' };
		}
		if (raw === 'compiler') {
			if (finalReview) compilerSubView = 'nle';
			else if (tab === 'nle' || tab === 'bumper' || tab === 'order') compilerSubView = tab;
			return { station: 'compiler' };
		}
		if (raw === 'master') {
			if (tab === 'wheels' || tab === 'final-review' || tab === 'splitsheets') masterSubTab = tab;
			return { station: 'master' };
		}
		return { station: raw };
	}

	function admitStation(station: ShowrunnerStation): boolean {
		if (currentStation === station) return true;
		const leavingCompilation = currentStation === 'compiler';
		const leavingBranding = currentStation === 'branding';
		const leavingDjMix = currentStation === 'dj-mix';
		const leavingPublishing = currentStation === 'publishing';
		if (!leavingCompilation && !leavingBranding && !leavingDjMix && !leavingPublishing) return true;
		const draftState = leavingPublishing
			? publishingDraftState
			: leavingDjMix
				? djMixDraftState
				: leavingCompilation
					? compilationDraftState
					: brandingDraftState;
		if (draftState.busy) {
			stationNotice = 'Wait for the current operation to finish before changing stations.';
			return false;
		}
		if (
			draftState.dirty &&
			!window.confirm(
				leavingBranding ? 'Leave with unsaved label edits?' : 'Leave with unsaved draft edits?'
			)
		) {
			stationNotice = 'Stayed in the editor. Your unsaved edits are preserved.';
			return false;
		}
		if (leavingCompilation) compilationDraftState = { dirty: false, busy: false };
		if (leavingBranding) brandingDraftState = { dirty: false, busy: false };
		if (leavingDjMix) djMixDraftState = { dirty: false, busy: false };
		if (leavingPublishing) publishingDraftState = { dirty: false, busy: false };
		stationNotice = '';
		return true;
	}

	/**
	 * Local runtime health. Rendered as the header status cluster, so it must
	 * reflect a real probe — never a decorative always-green badge.
	 */
	interface RuntimeHealth {
		state: 'checking' | 'ok' | 'degraded' | 'offline';
		runtime?: string;
		environment?: string;
		platform?: string;
		hardwareAcceleration?: 'videotoolbox' | 'nvenc' | 'vaapi' | 'software' | 'unknown';
		checkedAt?: string;
	}

	let health = $state<RuntimeHealth>({ state: 'checking' });

	const HEALTH_LABEL: Record<RuntimeHealth['state'], string> = {
		checking: 'Checking runtime',
		ok: 'Runtime checked',
		degraded: 'Runtime needs attention',
		offline: 'Runtime unavailable'
	};

	let accelerationLabel = $derived.by(() => {
		switch (health.hardwareAcceleration) {
			case 'videotoolbox':
				return { text: 'VIDEOTOOLBOX HW', title: 'Apple VideoToolbox hardware encoding available' };
			case 'nvenc':
				return { text: 'NVENC HW', title: 'NVIDIA NVENC hardware encoding available' };
			case 'vaapi':
				return { text: 'VAAPI HW', title: 'Linux VA-API hardware encoding available' };
			case 'software':
				return { text: 'SOFTWARE ENCODE', title: 'CPU software encoding — libx264' };
			default:
				return { text: 'ENCODER UNKNOWN', title: 'Encoder capability not yet reported' };
		}
	});

	async function probeHealth(signal: AbortSignal): Promise<void> {
		try {
			const response = await fetch('/api/health', {
				headers: { accept: 'application/json' },
				signal
			});
			if (!response.ok) {
				health = { state: 'degraded' };
				return;
			}
			const body = (await response.json()) as {
				data?: {
					runtime?: string;
					environment?: string;
					checkedAt?: string;
					capabilities?: {
						platform?: string;
						hardwareAcceleration?: RuntimeHealth['hardwareAcceleration'];
					};
				};
			};
			if (!body.data || typeof body.data.runtime !== 'string' || !body.data.checkedAt) {
				health = { state: 'degraded' };
				return;
			}
			health = {
				state: 'ok',
				runtime: body.data?.runtime,
				environment: body.data?.environment,
				checkedAt: body.data?.checkedAt,
				platform: body.data?.capabilities?.platform,
				hardwareAcceleration: body.data?.capabilities?.hardwareAcceleration
			};
		} catch (error) {
			if (error instanceof DOMException && error.name === 'AbortError') return;
			health = { state: 'offline' };
		}
	}

	function readStationFromUrl(): ShowrunnerStation | null {
		if (typeof window === 'undefined') return null;
		const params = new URLSearchParams(window.location.search);
		const stationParam = params.get('station');
		if (stationParam && isShowrunnerStation(stationParam)) return stationParam;
		const protocolTarget = params.get('url') || params.get('protocol') || params.get('uri');
		if (protocolTarget) {
			try {
				const parsed = new URL(protocolTarget);
				if (parsed.protocol === 'showrunner:' || parsed.protocol === 'aimvs:') {
					const targetStation = parsed.host || parsed.pathname.replace(/^\//, '');
					if (targetStation && isShowrunnerStation(targetStation)) return targetStation;
				}
			} catch {
				// invalid URL target
			}
		}
		return null;
	}

	/** Remove station/deep-link params that no longer describe a real door. */
	function cleanStationUrl(): string {
		const url = new URL(window.location.href);
		for (const key of ['station', 'url', 'protocol', 'uri']) url.searchParams.delete(key);
		return resolve(`/${url.search}` as '/');
	}

	/**
	 * URL cleanup must not abort mount. A native replace is the safe primitive
	 * here: the target is a dynamic path with query params, which typed SvelteKit
	 * route resolution cannot express, and the invalid station is not a router
	 * destination we ever want to reload.
	 */
	function replaceUrlSafely(path: string): void {
		window.setTimeout(() => {
			window.history.replaceState(null, '', path);
		}, 0);
	}

	function stationLabel(station: ShowrunnerStation): string {
		return STATIONS.find((entry) => entry.id === station)?.label ?? 'Home';
	}

	function syncFromUrl(): void {
		const params = new URLSearchParams(window.location.search);
		const rawStation = params.get('station');
		const tabParam = params.get('tab') ?? undefined;
		const finalReviewParam = params.get('finalReview') === '1';
		const fromUrl = readStationFromUrl();
		const unknownStation = rawStation && !isShowrunnerStation(rawStation) ? rawStation : null;
		if (unknownStation) replaceUrlSafely(cleanStationUrl());
		const rawRequested =
			fromUrl ??
			(params.has('project')
				? 'studio'
				: unknownStation
					? DEFAULT_STATION
					: isShowrunnerStation(initialStation)
						? initialStation
						: DEFAULT_STATION);
		const { station: requested } = normalizeStation(rawRequested, tabParam, finalReviewParam);
		if (!admitStation(requested)) {
			if (admittedUrl) replaceUrlSafely(resolve(`/${admittedUrl}` as '/'));
			return;
		}
		currentStation = requested;
		if (unknownStation) {
			stationNotice = `Unknown station “${unknownStation}”. Showing ${stationLabel(currentStation)}.`;
		} else {
			stationNotice = '';
		}
		maybeAutoOpenPicker(currentStation);
		if (typeof window !== 'undefined') admittedUrl = unknownStation ? '' : window.location.search;
	}

	function handleGlobalKeys(event: KeyboardEvent): void {
		if (document.querySelector('dialog[open]')) return;
		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
			event.preventDefault();
			paletteOpen = true;
			return;
		}
		const target = event.target as HTMLElement | null;
		if (
			target instanceof HTMLInputElement ||
			target instanceof HTMLTextAreaElement ||
			target instanceof HTMLSelectElement ||
			target?.isContentEditable
		) {
			return;
		}
		// Station switching is Alt-only and must not fire while another
		// modifier is engaged (⌘/Ctrl+digit belongs to the host OS/browser).
		if (!event.altKey || event.ctrlKey || event.metaKey) return;
		// Use the physical key code: macOS Option+digit produces ¡™£… as
		// event.key, so key lookup silently never matches.
		const station = STATION_BY_CODE.get(event.code);
		if (station) {
			event.preventDefault();
			setStation(station);
		}
	}

	let healthAbort: AbortController | undefined;
	let headerDownloadPoll: ReturnType<typeof setInterval> | null = null;

	async function probeDesktopConnection(): Promise<void> {
		if (remote) return;
		try {
			const res = await fetch('/api/local/showrunner/connection', {
				headers: { accept: 'application/json' }
			});
			if (!res.ok) return;
			const body = (await res.json()) as {
				ok?: boolean;
				session?: DesktopShowrunnerConnection;
			};
			if (body.ok && body.session) {
				desktopConnection = body.session;
			}
		} catch {
			// Local connection endpoint unavailable; stay disconnected.
		}
	}

	async function probeDesktopDownloads(): Promise<void> {
		if (remote) return;
		try {
			const res = await fetch('/api/local/showrunner/downloads', {
				headers: { accept: 'application/json' }
			});
			if (!res.ok) return;
			const body = (await res.json()) as {
				ok?: boolean;
				summary?: DownloadQueueSummary;
			};
			if (body.ok && body.summary) {
				downloadSummary = body.summary;
			}
		} catch {
			// Ignore transient poll errors.
		}
	}

	onMount(() => {
		// Test sentinel: a full document reload increments this counter. SPA
		// station/tab changes must leave it untouched (no-full-reload invariant).
		const bootWindow = window as Window & { __studioBoots?: number };
		bootWindow.__studioBoots = (bootWindow.__studioBoots ?? 0) + 1;
		syncFromUrl();
		window.addEventListener('popstate', syncFromUrl);
		window.addEventListener('keydown', handleGlobalKeys);
		healthAbort = new AbortController();
		void probeHealth(healthAbort.signal);
		void resolveSelectionName();
		void probeDesktopConnection();
		void probeDesktopDownloads();
		if (!remote) {
			headerDownloadPoll = setInterval(() => {
				if (
					downloadSummary &&
					(downloadSummary.activeCount > 0 || downloadSummary.queuedCount > 0)
				) {
					void probeDesktopDownloads();
				}
			}, 2500);
		}
	});

	onDestroy(() => {
		if (typeof window !== 'undefined') {
			window.removeEventListener('popstate', syncFromUrl);
			window.removeEventListener('keydown', handleGlobalKeys);
		}
		if (headerDownloadPoll) clearInterval(headerDownloadPoll);
		healthAbort?.abort();
	});

	function activeProjectId(): string | undefined {
		if (typeof window === 'undefined') return undefined;
		const params = new URLSearchParams(window.location.search);
		return params.get('projectId') ?? params.get('project') ?? undefined;
	}

	/**
	 * Station changes push a real history entry so the operator's back/forward
	 * gestures walk the stations they actually visited. Deep-link extras (a
	 * project + final-review intent) ride the same SPA history entry so the
	 * station swap never reloads the document.
	 */
	const STATION_ALIASES: Record<
		string,
		{ station: ShowrunnerStation; tab?: string; label: string }
	> = {
		splitsheets: { station: 'master', tab: 'splitsheets', label: 'Split Sheets tab' },
		'final-review': { station: 'master', tab: 'final-review', label: 'Final Review tab' },
		team: { station: 'inbox', tab: 'submissions', label: 'Inbox & Sync' }
	};

	function setStation(
		station: ShowrunnerStation,
		options: {
			projectId?: string;
			finalReview?: boolean;
			tab?: string;
		} = {}
	): void {
		let fallbackNotice = '';
		const rawStation = station as string;
		if (!isShowrunnerStation(rawStation)) {
			const alias = STATION_ALIASES[rawStation];
			if (alias) {
				station = alias.station;
				options = { ...options, tab: alias.tab };
			} else {
				station = DEFAULT_STATION;
				fallbackNotice = `Unknown station “${rawStation}”. Showing ${stationLabel(DEFAULT_STATION)}.`;
			}
		}
		const normalized = normalizeStation(station, options.tab, options.finalReview);
		station = normalized.station;
		if (!admitStation(station)) return;
		stationNotice = fallbackNotice;
		currentStation = station;
		maybeAutoOpenPicker(station);
		if (typeof window === 'undefined') return;
		const url = new URL(window.location.href);
		if (station === DEFAULT_STATION) {
			url.searchParams.delete('station');
		} else {
			url.searchParams.set('station', station);
		}
		if (options.tab) url.searchParams.set('tab', options.tab);
		else url.searchParams.delete('tab');
		if (options.projectId) url.searchParams.set('projectId', options.projectId);
		if (options.finalReview) url.searchParams.set('finalReview', '1');
		else url.searchParams.delete('finalReview');
		pushState(resolve(`/${url.search}` as '/'), { station });
		admittedUrl = url.search;
	}
</script>

<div class="showrunner-media-studio-app">
	<!-- Unified Desktop Command Header -->
	<header class="master-header">
		<div class="brand-block">
			<a
				href={resolve('/')}
				class="brand-link"
				onclick={(event) => {
					event.preventDefault();
					setStation('compiler');
				}}
			>
				<div class="brand-avatar" aria-hidden="true">
					<img src="/assets/channel-logo.png" alt="Showrunner Logo" class="brand-logo-img" />
				</div>
				<div class="brand-text">
					<div class="brand-headline">
						<span class="brand-title">Media Studio</span>
					</div>
				</div>
			</a>
			<EnvironmentBadge
				{studioEnv}
				{deploymentEnv}
				{authenticated}
				{userEmail}
				onSwitch={() => (switcherOpen = true)}
			/>
		</div>

		<!-- Master Station Switcher -->
		<nav class="master-station-nav" aria-label="Showrunner workstation stations">
			{#each STATIONS as station (station.id)}
				<button
					type="button"
					class="station-nav-btn"
					class:active={currentStation === station.id}
					aria-current={currentStation === station.id ? 'page' : undefined}
					aria-keyshortcuts={station.hotkey || undefined}
					aria-label={station.label}
					onclick={() => setStation(station.id)}
					title={station.hotkey ? `${station.title} (${station.hotkey})` : station.title}
				>
					<span class="btn-text">{station.label}</span>
				</button>
			{/each}
		</nav>

		<button
			type="button"
			class="palette-trigger"
			aria-label="Open command palette"
			onclick={() => (paletteOpen = true)}
			title="Search stations and actions (⌘K)"
		>
			<span>Search</span><kbd>⌘K</kbd>
		</button>

		{#if remote && authenticated}
			<ShowrunnerBadge
				name={selected?.name ?? null}
				siteLabel={selected?.siteLabel ?? null}
				{envLabel}
				onOpen={() => (pickerOpen = true)}
			/>
		{:else if !remote}
			<button
				type="button"
				class="desktop-showrunner-pill"
				class:connected={Boolean(desktopConnection?.connected)}
				data-testid="desktop-showrunner-button"
				onclick={() => (desktopConnectOpen = true)}
				title={desktopConnection?.connected
					? `Connected to ${desktopConnection.showrunnerName ?? desktopConnection.showrunnerBaseUrl} — click to switch Showrunner`
					: 'Connect to your Showrunner'}
			>
				<span class="conn-dot" aria-hidden="true"></span>
				<span class="conn-label">
					{desktopConnection?.connected
						? (desktopConnection.showrunnerName ?? desktopConnection.showrunnerBaseUrl)
						: 'Connect Showrunner'}
				</span>
			</button>

			{#if downloadSummary && (downloadSummary.activeCount > 0 || downloadSummary.queuedCount > 0)}
				<button
					type="button"
					class="download-activity-pill"
					onclick={() => setStation('inbox', { tab: 'downloads' })}
					title="Open live video download monitor"
				>
					↓ {downloadSummary.activeCount}/{downloadSummary.activeCount + downloadSummary.queuedCount}
					{#if downloadSummary.overallPercent !== null}
						· {downloadSummary.overallPercent.toFixed(0)}%
					{/if}
				</button>
			{/if}
		{/if}

		<!-- System State & Hardware Status — probed, never asserted -->
		<div class="system-status-cluster" aria-live="polite" aria-atomic="true">
			<div class="status-pill-group">
				<span class="status-indicator {health.state}">
					<span class="pulse-dot" aria-hidden="true"></span>
					{HEALTH_LABEL[health.state]}
				</span>
				<details class="runtime-details">
					<summary>Runtime</summary><span
						class="hardware-pill"
						class:unknown={health.hardwareAcceleration === 'unknown' || !health.hardwareAcceleration}
						title={accelerationLabel.title}
					>
						{accelerationLabel.text}
					</span>
					<p>Last checked: {health.checkedAt ?? 'Not yet reported'}</p>
				</details>
			</div>
		</div>
	</header>
	{#if stationNotice}<p class="station-notice" role="status">{stationNotice}</p>{/if}
	<CommandPalette
		open={paletteOpen}
		onClose={() => (paletteOpen = false)}
		onNavigate={(intent) => {
			const station = isShowrunnerStation(intent.station) ? intent.station : 'command';
			setStation(station, {
				finalReview: intent.finalReview,
				projectId: intent.finalReview ? activeProjectId() : intent.projectId,
				tab: intent.tab
			});
		}}
	/>

	<!-- Master Viewport Area -->
	<main class="master-viewport" aria-label="Active station">
		{#if currentStation === 'inbox'}
			<StationSubnav
				label="Inbox and Sync views"
				tabs={[
					{
						id: 'downloads',
						label:
							downloadSummary && downloadSummary.activeCount > 0
								? `Downloads (${downloadSummary.activeCount} active)`
								: 'Downloads'
					},
					{ id: 'submissions', label: 'Submissions' },
					{ id: 'ingest', label: 'Media Ingest' },
					{ id: 'review', label: 'Review Queue' },
					{ id: 'overview', label: 'Weekly Overview' }
				]}
				activeId={inboxSubTab}
				onSelect={(id) => (inboxSubTab = id as typeof inboxSubTab)}
			/>
			<div class="station-subbody">
				{#if inboxSubTab === 'overview'}
					<HomeDashboard
						onNavigateStation={(st, options) => setStation(st as ShowrunnerStation, options)}
					/>
				{:else if inboxSubTab === 'review'}
					<ReviewQueue embedded={true} />
				{:else if inboxSubTab === 'ingest'}
					<ShowrunnerWorkspace
						initialTab="ingest"
						onNavigateStation={(st) => setStation(st as ShowrunnerStation)}
						embedded={true}
						hideTabs={true}
					/>
				{:else if !authenticated}
					<SignInPanel {studioEnv} redirectTo="/?station=inbox" />
				{:else}
					{#if remote}
						<p class="read-only-banner" role="status" data-testid="read-only-banner">
							Release 1 is read-only — Showrunner writes are closed (<code>write_path_not_open</code
							>). Reads use your signed-in session.
						</p>
					{/if}
					<ShowrunnerWorkspace
						initialTab={inboxSubTab === 'downloads' ? 'downloads' : 'submissions'}
						onNavigateStation={(st) => setStation(st as ShowrunnerStation)}
						embedded={true}
						hideTabs={true}
						{desktopConnection}
						onOpenConnect={() => (desktopConnectOpen = true)}
						onDownloadSummaryChange={(next) => (downloadSummary = next)}
					/>
				{/if}
			</div>
		{:else if currentStation === 'branding'}
			<StationSubnav
				label="Brand and Label views"
				tabs={[
					{ id: 'review', label: 'Branding Review & SIGNAL' },
					{ id: 'designer', label: 'Overlay & Template Designer' }
				]}
				activeId={brandingSubTab}
				onSelect={(id) => (brandingSubTab = id as typeof brandingSubTab)}
			/>
			<div class="station-subbody">
				{#if brandingSubTab === 'designer'}
					<h1 class="sr-only">Overlay and Template Designer</h1>
					<FinishingWorkspace
						profile={designerProfile}
						durationSeconds={180}
						onchange={(next) => (designerProfile = next)}
					/>
				{:else}
					<BrandingReview
						onDraftStateChange={(state) => (brandingDraftState = state)}
						onNavigateStation={(st) => setStation(st as ShowrunnerStation)}
						embedded={true}
					/>
				{/if}
			</div>
		{:else if currentStation === 'library'}
			<StationSubnav
				label="Library and Curation views"
				tabs={[
					{ id: 'curation', label: 'Local Curation' },
					{ id: 'branded', label: 'Showrunner Branded Library' }
				]}
				activeId={librarySubTab}
				onSelect={(id) => (librarySubTab = id as typeof librarySubTab)}
			/>
			<div class="station-subbody">
				{#if librarySubTab === 'branded'}
					<ShowrunnerWorkspace
						initialTab="branded"
						onNavigateStation={(st) => setStation(st as ShowrunnerStation)}
						embedded={true}
						hideTabs={true}
					/>
				{:else}
					<CurationWorkspace embedded={true} />
				{/if}
			</div>
		{:else if currentStation === 'compiler'}
			<ShowCompilerWorkspace
				initialSubView={compilerSubView}
				onDraftStateChange={(state) => (compilationDraftState = { dirty: state.dirty, busy: false })}
				onNavigateStation={(st, options) => setStation(st as ShowrunnerStation, options)}
				embedded={true}
			/>
		{:else if currentStation === 'master'}
			<MasterDeliverWorkspace
				initialTab={masterSubTab}
				onNavigateStation={(st, options) => setStation(st as ShowrunnerStation, options)}
				embedded={true}
			/>
		{:else if currentStation === 'dj-mix'}
			<DjMixWorkspace
				onDraftStateChange={(state) => (djMixDraftState = state)}
				onNavigateStation={(st) => setStation(st as ShowrunnerStation)}
				embedded={true}
			/>
		{:else if currentStation === 'publishing'}
			<PublishingWorkspace onDraftStateChange={(state) => (publishingDraftState = state)} />
		{:else if currentStation === 'settings'}
			<ShowrunnerSettings
				onNavigateStation={(st) => setStation(st as ShowrunnerStation)}
				embedded={true}
			/>
		{/if}
	</main>

	{#if remote}
		<EnvironmentSwitcher
			open={switcherOpen}
			current={studioEnv === 'prod' ? 'prod' : 'dev'}
			{deploymentEnv}
			{authenticated}
			onClose={() => (switcherOpen = false)}
		/>
	{/if}
	<ShowrunnerPicker
		open={pickerOpen}
		{studioEnv}
		{authenticated}
		preselectedDid={selected?.did ?? null}
		onClose={() => {
			pickerOpen = false;
			focusBadge();
		}}
		onSelected={(choice) => {
			selected = choice;
		}}
		onSwitchEnvironment={() => {
			pickerOpen = false;
			switcherOpen = true;
		}}
		onSignedOut={() => window.location.assign('/api/auth/logout')}
	/>
	{#if !remote}
		<DesktopShowrunnerConnectModal
			open={desktopConnectOpen}
			connection={desktopConnection}
			onClose={() => (desktopConnectOpen = false)}
			onConnected={(next) => {
				desktopConnection = next;
				if (next.connected) {
					setStation('inbox', { tab: 'downloads' });
				}
			}}
		/>
	{/if}
</div>

<style>
	.station-notice {
		margin: 0;
		padding: 0.5rem 1rem;
		color: var(--color-status-warn);
		background: var(--color-status-warn-soft);
		font-size: var(--text-sm);
	}
	.station-subbody {
		flex: 1;
		min-height: 0;
		overflow: auto;
	}
	/* Palette is token-only. `scripts/design-token-gate.mjs` pins raw-hex debt. */
	.showrunner-media-studio-app {
		display: flex;
		flex-direction: column;
		height: 100vh;
		background: var(--color-surface-bg);
		color: var(--color-text-secondary);
		font-family: var(--font-sans);
		overflow: hidden;
	}

	.master-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 10px 16px;
		background: var(--color-surface-sunken);
		border-bottom: 1px solid var(--color-border-subtle);
		flex-shrink: 0;
		gap: 12px;
	}

	.brand-block {
		display: flex;
		align-items: center;
		gap: 10px;
		min-width: 0;
	}

	.read-only-banner {
		margin: 0;
		padding: 0.45rem 1rem;
		background: var(--color-status-warn-soft);
		border-bottom: 1px solid var(--color-status-warn-border);
		color: var(--color-status-warn);
		font-size: var(--text-xs);
	}
	.read-only-banner code {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
	}

	.brand-link {
		display: flex;
		align-items: center;
		gap: 12px;
		text-decoration: none;
		color: inherit;
		min-width: 0;
	}

	.brand-avatar {
		width: 34px;
		height: 34px;
		flex-shrink: 0;
		border-radius: var(--radius-lg);
		background: var(--color-surface-card);
		display: flex;
		align-items: center;
		justify-content: center;
		overflow: hidden;
	}

	.brand-logo-img {
		width: 24px;
		height: 24px;
		object-fit: contain;
	}

	.brand-text {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.brand-headline {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.brand-title {
		font-size: var(--text-sm);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
		color: var(--color-text-primary);
		white-space: nowrap;
	}

	/* Master Station Switcher */
	.master-station-nav {
		display: flex;
		background: var(--color-surface-card);
		padding: 3px;
		border-radius: var(--radius-lg);
		border: 1px solid var(--color-border-subtle);
		gap: 3px;
		overflow-x: auto;
		max-width: 100%;
		scrollbar-width: none;
	}

	.master-station-nav::-webkit-scrollbar {
		display: none;
	}

	.station-nav-btn {
		min-height: 44px;
		display: flex;
		align-items: center;
		gap: 6px;
		background: transparent;
		border: 1px solid transparent;
		color: var(--color-text-muted);
		font-family: var(--font-sans);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		padding: 6px 10px;
		border-radius: var(--radius-md);
		cursor: pointer;
		white-space: nowrap;
		user-select: none;
		transition:
			background var(--duration-base) var(--ease-standard),
			color var(--duration-base) var(--ease-standard),
			border-color var(--duration-base) var(--ease-standard);
	}

	.station-nav-btn:hover {
		color: var(--color-text-primary);
		background: var(--color-surface-overlay);
	}

	.station-nav-btn:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: 1px;
	}

	.station-nav-btn.active,
	.station-nav-btn[aria-current='page'] {
		color: var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
	}

	.runtime-details {
		position: relative;
		font-size: var(--text-xs);
	}
	.runtime-details summary {
		cursor: pointer;
		min-height: 44px;
		display: flex;
		align-items: center;
		color: var(--color-text-secondary);
	}
	.runtime-details[open] {
		padding: 0.5rem;
		background: var(--color-surface-card);
	}
	.runtime-details p {
		margin: 0.5rem 0 0;
		font-size: var(--text-xs);
	}

	.palette-trigger {
		display: flex;
		align-items: center;
		gap: 0.35rem;
		min-height: 44px;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface-card);
		color: var(--color-text-muted);
		padding: 0.25rem 0.55rem;
		font: inherit;
		font-size: var(--text-xs);
		cursor: pointer;
	}
	.palette-trigger:hover {
		color: var(--color-text-primary);
		border-color: var(--color-border-strong);
	}
	.palette-trigger kbd {
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		background: var(--color-surface-sunken);
		padding: 0.05rem 0.25rem;
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
	}

	.desktop-showrunner-pill {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		min-height: 36px;
		max-width: 16rem;
		padding: 0.25rem 0.65rem;
		border: 1px solid var(--color-accent-interactive-border);
		border-radius: var(--radius-md);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
	}
	.desktop-showrunner-pill.connected {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}
	.conn-dot {
		width: 7px;
		height: 7px;
		border-radius: var(--radius-full);
		background: currentColor;
		flex-shrink: 0;
	}
	.conn-label {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.download-activity-pill {
		display: inline-flex;
		align-items: center;
		min-height: 36px;
		padding: 0.25rem 0.6rem;
		border: 1px solid var(--color-accent-interactive-border);
		border-radius: var(--radius-md);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		cursor: pointer;
		white-space: nowrap;
	}

	/* System Status Cluster */
	.system-status-cluster {
		display: flex;
		align-items: center;
		gap: 12px;
		flex-shrink: 0;
	}

	.status-pill-group {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.status-indicator {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: var(--text-2xs);
		font-family: var(--font-mono);
		font-weight: var(--weight-bold);
		padding: 4px 8px;
		border-radius: var(--radius-md);
		white-space: nowrap;
	}

	.status-indicator.checking,
	.status-indicator.degraded {
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
		border: 1px solid var(--color-status-warn-border);
	}

	.status-indicator.ok {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
		border: 1px solid var(--color-status-ok-border);
	}

	.status-indicator.offline {
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
		border: 1px solid var(--color-status-danger-border);
	}

	.status-indicator.offline .pulse-dot,
	.status-indicator.degraded .pulse-dot {
		background: currentColor;
		box-shadow: none;
	}

	.pulse-dot {
		width: 6px;
		height: 6px;
		border-radius: var(--radius-full);
		background: var(--color-status-ok);
	}

	.hardware-pill {
		font-size: var(--text-2xs);
		font-family: var(--font-mono);
		font-weight: var(--weight-bold);
		padding: 4px 8px;
		border-radius: var(--radius-md);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		border: 1px solid var(--color-border-strong);
		white-space: nowrap;
	}

	.hardware-pill.unknown {
		color: var(--color-text-faint);
		border-color: var(--color-border-subtle);
	}

	.master-viewport {
		flex: 1;
		overflow: hidden;
		position: relative;
		display: flex;
		flex-direction: column;
	}

	/* Narrow / mobile: the nav owns its own horizontal scroll, branding yields. */
	@media (max-width: 900px) {
		.master-header {
			flex-wrap: wrap;
		}
		.master-station-nav {
			order: 3;
			width: 100%;
		}
	}

	@media (max-width: 640px) {
		.brand-title {
			font-size: var(--text-xs);
		}
		.station-nav-btn {
			padding: 6px 9px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.station-nav-btn {
			transition: none;
		}
	}
</style>
