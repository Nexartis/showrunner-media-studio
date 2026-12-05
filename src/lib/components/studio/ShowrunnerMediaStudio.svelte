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
		| 'signal'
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
			id: 'signal',
			label: 'Research & SIGNAL',
			title: 'Embedded SIGNAL Research Monster, Creator Dossiers & Show Magazine Publishing',
			hotkey: 'Alt+6'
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
		'signal',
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
	import SignalMagazineWorkspace from './SignalMagazineWorkspace.svelte';
	import HomeDashboard from './HomeDashboard.svelte';
	import CommandPalette from './CommandPalette.svelte';
	import ShowrunnerSettings from './ShowrunnerSettings.svelte';
	import TopNavigationDock from './TopNavigationDock.svelte';
	import AgentCoDriveRail from './AgentCoDriveRail.svelte';
	import AgentPresenceOverlay from './AgentPresenceOverlay.svelte';
	import {
		createOperatorTelemetryController,
		type OperatorTelemetryController
	} from '$lib/agent/telemetry';
	import type {
		AgentOsHubSnapshot,
		AgentOsStreamEvent,
		AgentUiCommand,
		DrivingMode
	} from '$lib/server/agent-os/types';
	import type {
		AgentBackendPatch,
		AgentBackendPublicView
	} from '$lib/server/agent-os/agent-backend';
	import EnvironmentSwitcher from './auth/EnvironmentSwitcher.svelte';
	import SignInPanel from './auth/SignInPanel.svelte';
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
	let codriveOpen = $state(false);
	let agentOsSnapshot = $state<AgentOsHubSnapshot | null>(null);
	let agentBackend = $state<AgentBackendPublicView | null>(null);
	let compilationDraftState = $state({ dirty: false, busy: false });
	let brandingDraftState = $state({ dirty: false, busy: false });
	let djMixDraftState = $state({ dirty: false, busy: false });
	let publishingDraftState = $state({ dirty: false, busy: false });
	let stationNotice = $state('');
	let admittedUrl = '';
	let telemetryController: OperatorTelemetryController | null = null;
	let agentOsStream: EventSource | null = null;
	let agentOsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
	let pendingStationUiCommands: AgentUiCommand[] = [];
	let brandingReviewMounted = false;

	const codriveAgentConnected = $derived(
		Boolean(agentOsSnapshot?.agents.some((a) => a.transport !== 'internal-director'))
	);
	const codrivePendingPrompts = $derived(agentOsSnapshot?.pendingPrompts.length ?? 0);

	const activeSubTab = $derived(
		currentStation === 'inbox'
			? inboxSubTab
			: currentStation === 'branding'
				? brandingSubTab
				: currentStation === 'library'
					? librarySubTab
					: currentStation === 'compiler'
						? compilerSubView
						: currentStation === 'master'
							? masterSubTab
							: null
	);

	$effect(() => {
		if (!remote && telemetryController) {
			telemetryController.updateContext({
				station: currentStation,
				subTab: activeSubTab
			});
		}
	});

	function applyAgentOsEvent(event: AgentOsStreamEvent): void {
		if (event.type === 'snapshot') {
			agentOsSnapshot = event.data;
			telemetryController?.setSignalsEnabled(event.data.signalsEnabled);
			return;
		}
		if (!agentOsSnapshot) return;
		if (event.type === 'mode') {
			agentOsSnapshot = {
				...agentOsSnapshot,
				drivingMode: event.data.drivingMode,
				wheelHeldByOperator: event.data.wheelHeldByOperator,
				wheelHeldReason: event.data.wheelHeldReason,
				wheelHeldUntil: event.data.wheelHeldUntil,
				signalsEnabled: event.data.signalsEnabled
			};
			telemetryController?.setSignalsEnabled(event.data.signalsEnabled);
		} else if (event.type === 'presence') {
			agentOsSnapshot = { ...agentOsSnapshot, agents: event.data.agents };
		} else if (event.type === 'cursor') {
			agentOsSnapshot = { ...agentOsSnapshot, cursor: event.data };
		} else if (event.type === 'telemetry') {
			agentOsSnapshot = { ...agentOsSnapshot, telemetry: event.data };
		} else if (event.type === 'receipt') {
			const nextReceipts = [event.data, ...agentOsSnapshot.recentReceipts].slice(0, 80);
			agentOsSnapshot = { ...agentOsSnapshot, recentReceipts: nextReceipts };
		} else if (event.type === 'chat') {
			const existingIdx = agentOsSnapshot.recentChat.findIndex((c) => c.id === event.data.id);
			const nextChat =
				existingIdx >= 0
					? agentOsSnapshot.recentChat.map((c, idx) => (idx === existingIdx ? event.data : c))
					: [...agentOsSnapshot.recentChat, event.data].slice(-120);
			agentOsSnapshot = { ...agentOsSnapshot, recentChat: nextChat };
			if (event.data.prompt?.status === 'pending') {
				codriveOpen = true;
			}
		} else if (event.type === 'prompt') {
			const prompt = event.data;
			const nextPending =
				prompt.status === 'pending'
					? [...agentOsSnapshot.pendingPrompts.filter((p) => p.promptId !== prompt.promptId), prompt]
					: agentOsSnapshot.pendingPrompts.filter((p) => p.promptId !== prompt.promptId);
			const nextChat = agentOsSnapshot.recentChat.map((entry) =>
				entry.prompt?.promptId === prompt.promptId ? { ...entry, prompt } : entry
			);
			agentOsSnapshot = { ...agentOsSnapshot, pendingPrompts: nextPending, recentChat: nextChat };
			if (prompt.status === 'pending') {
				codriveOpen = true;
			}
		} else if (event.type === 'ui_command') {
			handleAgentUiCommand(event.data);
		}
	}

	function flushPendingStationUiCommands(): void {
		if (typeof window === 'undefined' || pendingStationUiCommands.length === 0) return;
		const queued = pendingStationUiCommands.splice(0, 20);
		for (const cmd of queued) {
			window.dispatchEvent(new CustomEvent('agent-os:ui-command', { detail: cmd }));
		}
	}

	function handleStationReady(event: Event): void {
		const station = (event as CustomEvent<{ station?: string }>).detail?.station;
		if (station === 'branding') {
			brandingReviewMounted = true;
			flushPendingStationUiCommands();
		}
	}

	function handleStationUnmounted(event: Event): void {
		const station = (event as CustomEvent<{ station?: string }>).detail?.station;
		if (station === 'branding') {
			brandingReviewMounted = false;
		}
	}

	function handleAgentUiCommand(cmd: AgentUiCommand): void {
		if (cmd.type === 'navigate_station') {
			const targetStation = typeof cmd.payload.station === 'string' ? cmd.payload.station : '';
			const tab =
				typeof cmd.payload.subTab === 'string'
					? cmd.payload.subTab
					: typeof cmd.payload.tab === 'string'
						? cmd.payload.tab
						: undefined;
			if (targetStation) {
				const admitted = setStation(targetStation as ShowrunnerStation, {
					tab,
					agentInitiated: true
				});
				if (!admitted) return;
			}
			return;
		}
		if (cmd.type === 'toast') {
			const msg = typeof cmd.payload.message === 'string' ? cmd.payload.message : '';
			if (msg) stationNotice = msg;
			return;
		}
		// Station-scoped commands targeting BrandingReview wait cleanly if it is mounting
		const needsBrandingReview =
			cmd.type === 'open_drawer' ||
			cmd.type === 'close_drawers' ||
			cmd.type === 'select_item' ||
			cmd.type === 'set_filter' ||
			cmd.type === 'player_control' ||
			cmd.type === 'refresh_station';
		if (needsBrandingReview && (currentStation !== 'branding' || brandingSubTab !== 'review' || !brandingReviewMounted)) {
			pendingStationUiCommands.push(cmd);
			if (pendingStationUiCommands.length > 20) {
				pendingStationUiCommands = pendingStationUiCommands.slice(-20);
			}
			if (currentStation === 'branding' && brandingSubTab !== 'review') {
				setStation('branding', { tab: 'review', agentInitiated: true });
			}
			return;
		}
		if (typeof window !== 'undefined') {
			window.dispatchEvent(new CustomEvent('agent-os:ui-command', { detail: cmd }));
		}
	}

	function connectAgentOsStream(): void {
		if (remote || typeof window === 'undefined' || typeof EventSource === 'undefined') return;
		if (agentOsReconnectTimer) {
			clearTimeout(agentOsReconnectTimer);
			agentOsReconnectTimer = null;
		}
		agentOsStream?.close();
		const es = new EventSource('/api/local/agent-os/stream');
		es.onmessage = (msg) => {
			try {
				const parsed = JSON.parse(msg.data) as AgentOsStreamEvent;
				applyAgentOsEvent(parsed);
			} catch {
				// Ignore malformed frames
			}
		};
		es.onerror = () => {
			if (es.readyState === EventSource.CLOSED && !agentOsReconnectTimer) {
				agentOsReconnectTimer = setTimeout(() => {
					agentOsReconnectTimer = null;
					connectAgentOsStream();
				}, 2000);
			}
		};
		agentOsStream = es;
	}

	async function probeAgentBackend(): Promise<void> {
		if (remote) return;
		try {
			const res = await fetch('/api/local/agent-os/backend', {
				headers: { accept: 'application/json' }
			});
			if (!res.ok) return;
			const body = (await res.json()) as { ok?: boolean; backend?: AgentBackendPublicView };
			if (body.ok && body.backend) {
				agentBackend = body.backend;
			}
		} catch {
			// Local backend config unavailable on remote builds
		}
	}

	async function saveAgentBackend(patch: AgentBackendPatch): Promise<AgentBackendPublicView> {
		const res = await fetch('/api/local/agent-os/backend', {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(patch)
		});
		const body = (await res.json().catch(() => null)) as {
			ok?: boolean;
			backend?: AgentBackendPublicView;
			message?: string;
		} | null;
		if (!res.ok || !body?.ok || !body.backend) {
			throw new Error(body?.message || `Failed to save agent backend (HTTP ${res.status}).`);
		}
		agentBackend = body.backend;
		return body.backend;
	}

	async function testAgentBackend(): Promise<{
		ok: boolean;
		latencyMs: number;
		replyPreview?: string;
		error?: string;
	}> {
		const res = await fetch('/api/local/agent-os/backend', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({})
		});
		const body = (await res.json().catch(() => null)) as {
			ok?: boolean;
			backend?: AgentBackendPublicView;
			test?: { ok: boolean; latencyMs: number; replyPreview?: string; error?: string };
		} | null;
		if (body?.backend) agentBackend = body.backend;
		if (!body?.test) {
			return { ok: false, latencyMs: 0, error: `Backend test failed (HTTP ${res.status}).` };
		}
		return body.test;
	}

	async function sendCodriveMessage(text: string): Promise<void> {
		const res = await fetch('/api/local/agent-os/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ kind: 'message', text })
		});
		const body = (await res.json().catch(() => null)) as {
			ok?: boolean;
			message?: string;
			entry?: AgentOsHubSnapshot['recentChat'][number];
			reply?: AgentOsHubSnapshot['recentChat'][number] | null;
		} | null;
		if (!res.ok || !body?.ok) {
			throw new Error(body?.message || `Co-Drive chat failed (HTTP ${res.status}).`);
		}
		// Ensure both operator message and agent reply appear immediately even if SSE lags
		if (agentOsSnapshot) {
			const incoming = [body.entry, body.reply].filter(
				(e): e is AgentOsHubSnapshot['recentChat'][number] => Boolean(e)
			);
			if (incoming.length > 0) {
				let nextChat = [...agentOsSnapshot.recentChat];
				for (const item of incoming) {
					const idx = nextChat.findIndex((c) => c.id === item.id);
					if (idx >= 0) nextChat[idx] = item;
					else nextChat.push(item);
				}
				agentOsSnapshot = { ...agentOsSnapshot, recentChat: nextChat.slice(-120) };
			}
		}
	}

	async function respondCodrivePrompt(promptId: string, optionId: string): Promise<void> {
		const res = await fetch('/api/local/agent-os/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ kind: 'prompt_response', promptId, optionId })
		});
		const body = (await res.json().catch(() => null)) as {
			ok?: boolean;
			message?: string;
			prompt?: AgentOsHubSnapshot['pendingPrompts'][number];
		} | null;
		if (body?.prompt && agentOsSnapshot) {
			const updated = body.prompt;
			agentOsSnapshot = {
				...agentOsSnapshot,
				pendingPrompts: agentOsSnapshot.pendingPrompts.filter((p) => p.promptId !== updated.promptId),
				recentChat: agentOsSnapshot.recentChat.map((entry) =>
					entry.prompt?.promptId === updated.promptId ? { ...entry, prompt: updated } : entry
				)
			};
		}
		if (!res.ok) {
			throw new Error(body?.message || `Prompt response failed (HTTP ${res.status}).`);
		}
	}

	async function postCodriveMode(payload: Record<string, unknown>): Promise<void> {
		await fetch('/api/local/agent-os/mode', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(payload)
		});
	}

	async function setCodriveMode(drivingMode: DrivingMode): Promise<void> {
		await postCodriveMode({ drivingMode });
	}

	async function takeCodriveWheel(): Promise<void> {
		await postCodriveMode({ action: 'take_wheel' });
	}

	async function resumeCodriveAgent(): Promise<void> {
		await postCodriveMode({ action: 'resume_agent' });
	}

	async function toggleCodriveSignals(enabled: boolean): Promise<void> {
		telemetryController?.setSignalsEnabled(enabled);
		await postCodriveMode({ signalsEnabled: enabled });
	}

	interface NormalizedStation {
		station: ShowrunnerStation;
		inboxSubTab?: typeof inboxSubTab;
		brandingSubTab?: typeof brandingSubTab;
		librarySubTab?: typeof librarySubTab;
		compilerSubView?: typeof compilerSubView;
		masterSubTab?: typeof masterSubTab;
	}

	/** Pure station + sub-tab resolver — never mutates state until admitStation succeeds. */
	function normalizeStation(
		raw: ShowrunnerStation,
		tab?: string,
		finalReview?: boolean
	): NormalizedStation {
		if (raw === 'home') return { station: 'inbox', inboxSubTab: 'overview' };
		if (raw === 'command') return { station: 'inbox', inboxSubTab: 'submissions' };
		if (raw === 'downloads') return { station: 'inbox', inboxSubTab: 'downloads' };
		if (raw === 'intake') return { station: 'inbox', inboxSubTab: 'ingest' };
		if (raw === 'review') return { station: 'inbox', inboxSubTab: 'review' };
		if (raw === 'curation') return { station: 'library', librarySubTab: 'curation' };
		if (raw === 'compilation') return { station: 'compiler', compilerSubView: 'nle' };
		if (raw === 'studio') return { station: 'compiler', compilerSubView: 'bumper' };
		if (raw === 'inbox') {
			return {
				station: 'inbox',
				...(tab === 'downloads' ||
				tab === 'ingest' ||
				tab === 'review' ||
				tab === 'overview' ||
				tab === 'submissions'
					? { inboxSubTab: tab }
					: {})
			};
		}
		if (raw === 'branding') {
			return {
				station: 'branding',
				...(tab === 'designer' || tab === 'review' ? { brandingSubTab: tab } : {})
			};
		}
		if (raw === 'library') {
			return {
				station: 'library',
				...(tab === 'branded' || tab === 'curation' ? { librarySubTab: tab } : {})
			};
		}
		if (raw === 'compiler') {
			return {
				station: 'compiler',
				...(finalReview
					? { compilerSubView: 'nle' as const }
					: tab === 'nle' || tab === 'bumper' || tab === 'order'
						? { compilerSubView: tab }
						: {})
			};
		}
		if (raw === 'master') {
			return {
				station: 'master',
				...(tab === 'wheels' || tab === 'final-review' || tab === 'splitsheets'
					? { masterSubTab: tab }
					: {})
			};
		}
		return { station: raw };
	}

	function applyNormalizedSubTabs(normalized: NormalizedStation): void {
		if (normalized.inboxSubTab) inboxSubTab = normalized.inboxSubTab;
		if (normalized.brandingSubTab) brandingSubTab = normalized.brandingSubTab;
		if (normalized.librarySubTab) librarySubTab = normalized.librarySubTab;
		if (normalized.compilerSubView) compilerSubView = normalized.compilerSubView;
		if (normalized.masterSubTab) masterSubTab = normalized.masterSubTab;
	}

	function admitStation(
		station: ShowrunnerStation,
		options: { nextBrandingSubTab?: typeof brandingSubTab; agentInitiated?: boolean } = {}
	): boolean {
		const leavingBrandingReview =
			currentStation === 'branding' &&
			brandingSubTab === 'review' &&
			(station !== 'branding' || options.nextBrandingSubTab === 'designer');
		if (currentStation === station && !leavingBrandingReview) return true;
		const leavingCompilation = currentStation === 'compiler' && station !== 'compiler';
		const leavingBranding = leavingBrandingReview;
		const leavingDjMix = currentStation === 'dj-mix' && station !== 'dj-mix';
		const leavingPublishing = currentStation === 'publishing' && station !== 'publishing';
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
		if (draftState.dirty) {
			// NEVER freeze the WebView with blocking window.confirm() on agent-initiated navigation!
			if (options.agentInitiated) {
				stationNotice = `Kept you in the editor — save or discard unsaved edits before switching to ${stationLabel(station)}.`;
				return false;
			}
			if (
				!window.confirm(
					leavingBranding ? 'Leave with unsaved label edits?' : 'Leave with unsaved draft edits?'
				)
			) {
				stationNotice = 'Stayed in the editor. Your unsaved edits are preserved.';
				return false;
			}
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
		const normalized = normalizeStation(rawRequested, tabParam, finalReviewParam);
		const requested = normalized.station;
		if (!admitStation(requested, { nextBrandingSubTab: normalized.brandingSubTab })) {
			if (admittedUrl) replaceUrlSafely(resolve(`/${admittedUrl}` as '/'));
			return;
		}
		applyNormalizedSubTabs(normalized);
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
		if (!remote && (event.metaKey || event.ctrlKey) && event.key === '.') {
			event.preventDefault();
			codriveOpen = !codriveOpen;
			return;
		}
		if (!remote && codriveOpen && event.key === 'Escape') {
			event.preventDefault();
			codriveOpen = false;
			document.querySelector<HTMLElement>('[data-testid="dock-codrive-button"]')?.focus();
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
		window.addEventListener('agent-os:station-ready', handleStationReady);
		window.addEventListener('agent-os:station-unmounted', handleStationUnmounted);
		healthAbort = new AbortController();
		void probeHealth(healthAbort.signal);
		void resolveSelectionName();
		void probeDesktopConnection();
		void probeDesktopDownloads();
		if (!remote) {
			telemetryController = createOperatorTelemetryController({
				initialStation: currentStation
			});
			connectAgentOsStream();
			void probeAgentBackend();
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
			window.removeEventListener('agent-os:station-ready', handleStationReady);
			window.removeEventListener('agent-os:station-unmounted', handleStationUnmounted);
		}
		if (agentOsReconnectTimer) clearTimeout(agentOsReconnectTimer);
		telemetryController?.destroy();
		telemetryController = null;
		agentOsStream?.close();
		agentOsStream = null;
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
			agentInitiated?: boolean;
		} = {}
	): boolean {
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
		if (
			!admitStation(station, {
				nextBrandingSubTab: normalized.brandingSubTab,
				agentInitiated: options.agentInitiated
			})
		) {
			return false;
		}
		applyNormalizedSubTabs(normalized);
		stationNotice = fallbackNotice;
		currentStation = station;
		maybeAutoOpenPicker(station);
		if (typeof window === 'undefined') return true;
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
		return true;
	}
</script>

<div class="showrunner-media-studio-app">
	<!-- Auto-Hiding Sliding Top Navigation Dock with Magnification -->
	<TopNavigationDock
		stations={STATIONS}
		{currentStation}
		{studioEnv}
		{deploymentEnv}
		{authenticated}
		{userEmail}
		{remote}
		{selected}
		{envLabel}
		{desktopConnection}
		{downloadSummary}
		{health}
		healthLabel={HEALTH_LABEL[health.state]}
		{accelerationLabel}
		onSelectStation={(station) => setStation(station)}
		onOpenPalette={() => (paletteOpen = true)}
		onOpenSwitcher={() => (switcherOpen = true)}
		onOpenPicker={() => (pickerOpen = true)}
		onOpenDesktopConnect={() => (desktopConnectOpen = true)}
		onOpenDownloads={() => setStation('inbox', { tab: 'downloads' })}
		{codriveOpen}
		{codriveAgentConnected}
		{codrivePendingPrompts}
		onToggleCodrive={() => (codriveOpen = !codriveOpen)}
	/>
	{#if stationNotice}
		<div class="station-notice" role="status">
			<span>{stationNotice}</span>
			<button
				type="button"
				class="station-notice-dismiss"
				aria-label="Dismiss notice"
				onclick={() => (stationNotice = '')}
			>
				×
			</button>
		</div>
	{/if}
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
						label: 'Downloads',
						...(downloadSummary && downloadSummary.activeCount > 0
							? { badge: downloadSummary.activeCount }
							: {})
					},
					{ id: 'submissions', label: 'Submissions' },
					{ id: 'ingest', label: 'Media Ingest' },
					{ id: 'review', label: 'Review Queue' },
					{ id: 'overview', label: 'Weekly Overview' }
				]}
				activeId={inboxSubTab}
				onSelect={(id) => setStation('inbox', { tab: id })}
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
						onRefreshConnection={() => void probeDesktopConnection()}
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
				onSelect={(id) => {
					const nextTab = id as typeof brandingSubTab;
					if (admitStation('branding', { nextBrandingSubTab: nextTab })) {
						setStation('branding', { tab: nextTab });
					}
				}}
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
				onSelect={(id) => setStation('library', { tab: id })}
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
				showrunnerBaseUrl={desktopConnection?.showrunnerBaseUrl ?? null}
				showrunnerName={desktopConnection?.showrunnerName ?? null}
				onNavigateStation={(st, options) => setStation(st as ShowrunnerStation, options)}
				embedded={true}
			/>
		{:else if currentStation === 'signal'}
			<SignalMagazineWorkspace
				onNavigateStation={(st) => setStation(st as ShowrunnerStation)}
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
		<AgentPresenceOverlay cursor={agentOsSnapshot?.cursor ?? null} />
		<AgentCoDriveRail
			open={codriveOpen}
			snapshot={agentOsSnapshot}
			backend={agentBackend}
			onClose={() => (codriveOpen = false)}
			onSendMessage={sendCodriveMessage}
			onRespondPrompt={respondCodrivePrompt}
			onSetMode={setCodriveMode}
			onTakeWheel={takeCodriveWheel}
			onResumeAgent={resumeCodriveAgent}
			onToggleSignals={toggleCodriveSignals}
			onSaveBackend={saveAgentBackend}
			onTestBackend={testAgentBackend}
		/>
	{/if}
</div>

<style>
	.station-notice {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		margin: 0;
		padding: 0.45rem 1.25rem;
		color: var(--color-status-warn);
		background: var(--color-status-warn-soft);
		border-bottom: 1px solid var(--color-status-warn-border);
		font-size: var(--text-xs);
	}
	.station-notice-dismiss {
		border: 0;
		background: transparent;
		color: inherit;
		font-size: var(--text-base);
		line-height: 1;
		padding: 0 0.25rem;
		cursor: pointer;
		border-radius: var(--radius-sm);
	}
	.station-notice-dismiss:hover {
		background: var(--color-surface-overlay);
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
		height: 100dvh;
		background: var(--color-surface-bg);
		color: var(--color-text-secondary);
		font-family: var(--font-sans);
		overflow: hidden;
	}

	.read-only-banner {
		margin: 0;
		padding: 0.45rem 1.25rem;
		background: var(--color-status-warn-soft);
		border-bottom: 1px solid var(--color-status-warn-border);
		color: var(--color-status-warn);
		font-size: var(--text-xs);
	}
	.read-only-banner code {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
	}

	.master-viewport {
		flex: 1;
		overflow: hidden;
		position: relative;
		display: flex;
		flex-direction: column;
		min-height: 0;
	}
</style>
