<!-- SPDX-License-Identifier: MIT -->
<script module lang="ts">
	export * from '$lib/studio/stations';
</script>

<script lang="ts">
	import { onDestroy, onMount, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import {
		STATIONS,
		STATION_BY_CODE,
		isShowrunnerStation,
		type ShowrunnerStation
	} from '$lib/studio/stations';
	import { WorkspaceHeader } from '$lib/components/shared';
	import HomeDashboard from './HomeDashboard.svelte';
	import CommandPalette from './CommandPalette.svelte';
	import StudioSidebarRail from './StudioSidebarRail.svelte';
	import type DjMixWorkspaceType from './DjMixWorkspace.svelte';
	import type MasterDeliverWorkspaceType from './MasterDeliverWorkspace.svelte';
	import type ShowCompilerWorkspaceType from './ShowCompilerWorkspace.svelte';
	import type ShowrunnerWorkspaceType from './ShowrunnerWorkspace.svelte';
	import type MediaVaultCustodyPanelType from './MediaVaultCustodyPanel.svelte';
	import type BrandingReviewType from './BrandingReview.svelte';
	import type SignalMagazineWorkspaceType from './SignalMagazineWorkspace.svelte';
	import type ShowrunnerSettingsType from './ShowrunnerSettings.svelte';
	import type AgentCoDriveRailType from './AgentCoDriveRail.svelte';
	import type ConnectAgentModalType from './ConnectAgentModal.svelte';
	import { studioLayout } from '$lib/studio/workspace-preferences.svelte';
	import { setStudioShellHeaderContext } from '$lib/studio/shell-header-context';
	import { pauseAllDocumentMedia } from '$lib/studio/media-cleanup';
	import AgentPresenceOverlay from './AgentPresenceOverlay.svelte';
	import {
		createOperatorTelemetryController,
		type OperatorTelemetryController
	} from '$lib/agent/telemetry';
	import type {
		AgentOsHubSnapshot,
		AgentOsStreamEvent,
		AgentTurnState,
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
	import ShowrunnerPairingModal, {
		type PendingShowrunnerPairing
	} from './auth/ShowrunnerPairingModal.svelte';
	import StartupReadiness from './StartupReadiness.svelte';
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

	const DEFAULT_STATION: ShowrunnerStation = 'home';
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
	let pendingConnectSiteUrl = $state<string | null>(null);
	let pendingPairing = $state<PendingShowrunnerPairing | null>(null);
	let desktopConnection = $state<DesktopShowrunnerConnection | null>(null);
	let downloadSummary = $state<DownloadQueueSummary | null>(null);
	let pickerAutoOpened = false;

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

	/** Open the picker once when Inbox is first visited with no selection on remote deployments. */
	function maybeAutoOpenPicker(station: ShowrunnerStation): void {
		if (station !== 'inbox' || !remote || !authenticated) return;
		if (selected || pickerAutoOpened) return;
		pickerAutoOpened = true;
		pickerOpen = true;
	}

	let currentStation = $state<ShowrunnerStation>(DEFAULT_STATION);
	let inboxSubTab = $state<'downloads' | 'submissions' | 'ingest' | 'vault'>('submissions');
	let compilerSubView = $state<'order' | 'builder' | 'bumper' | 'review'>('order');
	let masterSubTab = $state<'final-review' | 'splitsheets' | 'wheels'>('final-review');
	let signalSubTab = $state<'research' | 'composer' | 'flipper'>('research');
	let settingsSubTab = $state<
		'general' | 'automation' | 'storage' | 'providers' | 'agent' | 'runtime'
	>('general');
	// Sidebar rail collapse state lives in studioLayout.sidebarExpanded (default slim 52px).
	let activeShowCompId = $state<string | null>(null);
	let paletteOpen = $state(false);
	let codriveOpen = $state(false);
	let connectAgentOpen = $state(false);
	let connectAgentInitialTab = $state<'agents' | 'brain'>('agents');
	let connectAgentFocusProvider = $state<string | null>(null);

	function openConnectAgentModal(
		tab: 'agents' | 'brain' = 'agents',
		focusProvider: string | null = null
	): void {
		connectAgentInitialTab = tab;
		connectAgentFocusProvider = focusProvider;
		connectAgentOpen = true;
	}
	let codrivePrefill = $state<{ text: string; seq: number } | null>(null);
	let activeTurnState = $state<AgentTurnState | null>(null);
	let agentOsSnapshot = $state<AgentOsHubSnapshot | null>(null);
	let agentBackend = $state<AgentBackendPublicView | null>(null);
	let compilationDraftState = $state({ dirty: false, busy: false });
	let brandingDraftState = $state({ dirty: false, busy: false });
	let signalDraftState = $state({ dirty: false, busy: false });
	let djMixDraftState = $state({ dirty: false, busy: false });
	let stationNotice = $state('');
	let readinessVersion = $state(0);
	let sharedReadinessReport = $state<any>(null);
	let setupGuideRequest = $state(0);
	let setupGuideStepId = $state<
		'media_engine' | 'working_storage' | 'showrunner_connection' | 'catalog_health' | 'codrive_and_automation' | null
	>(null);
	let admittedUrl = '';
	let telemetryController: OperatorTelemetryController | null = null;
	let agentOsStream: EventSource | null = null;
	let agentOsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
	let pendingStationUiCommands: Array<{ station: string; cmd: AgentUiCommand }> = [];
	const MOUNT_BUFFERED_STATIONS = new Set<string>([
		'home',
		'inbox',
		'branding',
		'compiler',
		'master',
		'signal',
		'settings'
	]);
	const mountedStations: Record<string, number> = {};
	let inboxPendingSubSwap = false;

	type LazySurfaceKey =
		| 'compiler'
		| 'branding'
		| 'dj-mix'
		| 'signal'
		| 'master'
		| 'settings'
		| 'showrunner'
		| 'vault'
		| 'connect-agent'
		| 'codrive';

	interface LazyComponentRegistry {
		compiler?: typeof ShowCompilerWorkspaceType;
		branding?: typeof BrandingReviewType;
		'dj-mix'?: typeof DjMixWorkspaceType;
		signal?: typeof SignalMagazineWorkspaceType;
		master?: typeof MasterDeliverWorkspaceType;
		settings?: typeof ShowrunnerSettingsType;
		showrunner?: typeof ShowrunnerWorkspaceType;
		vault?: typeof MediaVaultCustodyPanelType;
		'connect-agent'?: typeof ConnectAgentModalType;
		codrive?: typeof AgentCoDriveRailType;
	}

	const LAZY_LOADERS: {
		[K in LazySurfaceKey]: () => Promise<{ default: NonNullable<LazyComponentRegistry[K]> }>;
	} = {
		compiler: () => import('./ShowCompilerWorkspace.svelte'),
		branding: () => import('./BrandingReview.svelte'),
		'dj-mix': () => import('./DjMixWorkspace.svelte'),
		signal: () => import('./SignalMagazineWorkspace.svelte'),
		master: () => import('./MasterDeliverWorkspace.svelte'),
		settings: () => import('./ShowrunnerSettings.svelte'),
		showrunner: () => import('./ShowrunnerWorkspace.svelte'),
		vault: () => import('./MediaVaultCustodyPanel.svelte'),
		'connect-agent': () => import('./ConnectAgentModal.svelte'),
		codrive: () => import('./AgentCoDriveRail.svelte')
	};

	let loadedComponents = $state.raw<LazyComponentRegistry>({});
	let lazyLoadErrors = $state.raw<Partial<Record<LazySurfaceKey, string>>>({});
	const inflightLoads: Partial<Record<LazySurfaceKey, Promise<void>>> = {};

	function ensureLazyComponent(key: LazySurfaceKey): void {
		if (untrack(() => loadedComponents[key]) || inflightLoads[key]) return;
		const pending = LAZY_LOADERS[key]()
			.then((mod) => {
				loadedComponents = { ...loadedComponents, [key]: mod.default };
				if (lazyLoadErrors[key]) {
					const nextErrors = { ...lazyLoadErrors };
					delete nextErrors[key];
					lazyLoadErrors = nextErrors;
				}
			})
			.catch((error: unknown) => {
				const message = error instanceof Error ? error.message : String(error);
				lazyLoadErrors = { ...lazyLoadErrors, [key]: message };
			})
			.finally(() => {
				delete inflightLoads[key];
			});
		inflightLoads[key] = pending;
	}

	$effect(() => {
		if (currentStation === 'compiler') ensureLazyComponent('compiler');
		else if (currentStation === 'branding') ensureLazyComponent('branding');
		else if (currentStation === 'dj-mix') ensureLazyComponent('dj-mix');
		else if (currentStation === 'signal') ensureLazyComponent('signal');
		else if (currentStation === 'master') ensureLazyComponent('master');
		else if (currentStation === 'settings') ensureLazyComponent('settings');
		else if (currentStation === 'inbox') {
			if (inboxSubTab === 'vault') ensureLazyComponent('vault');
			else if (inboxSubTab === 'ingest' || authenticated) ensureLazyComponent('showrunner');
		}
	});

	$effect(() => {
		if (!remote && codriveOpen) ensureLazyComponent('codrive');
	});

	$effect(() => {
		if (!remote && connectAgentOpen) ensureLazyComponent('connect-agent');
	});

	function inboxBranchKey(tab: typeof inboxSubTab): 'ingest' | 'vault' | 'workspace' {
		if (tab === 'ingest') return 'ingest';
		if (tab === 'vault') return 'vault';
		return 'workspace';
	}

	function updateInboxPendingSubSwap(
		prevStation: ShowrunnerStation,
		prevTab: typeof inboxSubTab,
		nextStation: ShowrunnerStation,
		nextTab: typeof inboxSubTab
	): void {
		if (nextStation !== 'inbox') {
			inboxPendingSubSwap = false;
			return;
		}
		if (prevStation === 'inbox' && inboxBranchKey(prevTab) !== inboxBranchKey(nextTab)) {
			// Only mark pending when the incoming branch emits `agent-os:station-ready`
			inboxPendingSubSwap = nextTab === 'ingest' || authenticated;
		}
	}

	const codriveAgentConnected = $derived(
		Boolean(agentOsSnapshot?.agents.some((a) => a.transport !== 'internal-director'))
	);
	const codrivePendingPrompts = $derived(agentOsSnapshot?.pendingPrompts.length ?? 0);

	const activeSubTab = $derived(
		currentStation === 'inbox'
			? inboxSubTab
			: currentStation === 'compiler'
				? compilerSubView
				: currentStation === 'master'
					? masterSubTab
					: currentStation === 'signal'
						? signalSubTab
						: currentStation === 'settings'
							? settingsSubTab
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

	function openCodrive(prefillPrompt?: string): void {
		if (remote) return;
		codriveOpen = true;
		const trimmed = prefillPrompt?.trim();
		if (trimmed) {
			codrivePrefill = {
				text: trimmed,
				seq: (codrivePrefill?.seq ?? 0) + 1
			};
		}
	}

	function applyAgentOsEvent(event: AgentOsStreamEvent): void {
		if (event.type === 'snapshot') {
			agentOsSnapshot = event.data;
			activeTurnState = event.data.activeTurns?.find((t) => t.active) ?? null;
			telemetryController?.setSignalsEnabled(event.data.signalsEnabled);
			return;
		}
		if (event.type === 'backend_updated') {
			const incoming = event.data as Partial<AgentBackendPublicView>;
			agentBackend = {
				...event.data,
				anthropicModel:
					incoming.anthropicModel ?? agentBackend?.anthropicModel ?? 'claude-sonnet-4-20250514',
				openaiModel: incoming.openaiModel ?? agentBackend?.openaiModel ?? 'gpt-4.1-mini',
				fireworksModel:
					incoming.fireworksModel ??
					agentBackend?.fireworksModel ??
					'accounts/fireworks/models/kimi-k2-instruct-0905',
				xaiModel: incoming.xaiModel ?? agentBackend?.xaiModel ?? 'grok-3',
				groqModel: incoming.groqModel ?? agentBackend?.groqModel ?? 'llama-3.3-70b-versatile',
				mistralModel: incoming.mistralModel ?? agentBackend?.mistralModel ?? 'mistral-large-latest',
				deepseekModel: incoming.deepseekModel ?? agentBackend?.deepseekModel ?? 'deepseek-chat',
				ollamaModel: incoming.ollamaModel ?? agentBackend?.ollamaModel ?? 'llama3.2',
				ollamaBaseUrl:
					incoming.ollamaBaseUrl ?? agentBackend?.ollamaBaseUrl ?? 'http://127.0.0.1:11434',
				hasAnthropicKey: incoming.hasAnthropicKey ?? agentBackend?.hasAnthropicKey ?? false,
				anthropicKeySource:
					incoming.anthropicKeySource ?? agentBackend?.anthropicKeySource ?? 'none',
				anthropicKeyPreview:
					incoming.anthropicKeyPreview ?? agentBackend?.anthropicKeyPreview ?? null,
				hasOpenaiKey: incoming.hasOpenaiKey ?? agentBackend?.hasOpenaiKey ?? false,
				openaiKeySource: incoming.openaiKeySource ?? agentBackend?.openaiKeySource ?? 'none',
				openaiKeyPreview: incoming.openaiKeyPreview ?? agentBackend?.openaiKeyPreview ?? null,
				hasFireworksKey: incoming.hasFireworksKey ?? agentBackend?.hasFireworksKey ?? false,
				fireworksKeySource:
					incoming.fireworksKeySource ?? agentBackend?.fireworksKeySource ?? 'none',
				fireworksKeyPreview:
					incoming.fireworksKeyPreview ?? agentBackend?.fireworksKeyPreview ?? null,
				hasXaiKey: incoming.hasXaiKey ?? agentBackend?.hasXaiKey ?? false,
				xaiKeySource: incoming.xaiKeySource ?? agentBackend?.xaiKeySource ?? 'none',
				xaiKeyPreview: incoming.xaiKeyPreview ?? agentBackend?.xaiKeyPreview ?? null,
				hasGroqKey: incoming.hasGroqKey ?? agentBackend?.hasGroqKey ?? false,
				groqKeySource: incoming.groqKeySource ?? agentBackend?.groqKeySource ?? 'none',
				groqKeyPreview: incoming.groqKeyPreview ?? agentBackend?.groqKeyPreview ?? null,
				hasMistralKey: incoming.hasMistralKey ?? agentBackend?.hasMistralKey ?? false,
				mistralKeySource: incoming.mistralKeySource ?? agentBackend?.mistralKeySource ?? 'none',
				mistralKeyPreview: incoming.mistralKeyPreview ?? agentBackend?.mistralKeyPreview ?? null,
				hasDeepseekKey: incoming.hasDeepseekKey ?? agentBackend?.hasDeepseekKey ?? false,
				deepseekKeySource: incoming.deepseekKeySource ?? agentBackend?.deepseekKeySource ?? 'none',
				deepseekKeyPreview: incoming.deepseekKeyPreview ?? agentBackend?.deepseekKeyPreview ?? null,
				geminiModels: incoming.geminiModels ?? agentBackend?.geminiModels ?? [],
				openrouterModels: incoming.openrouterModels ?? agentBackend?.openrouterModels ?? [],
				anthropicModels: incoming.anthropicModels ?? agentBackend?.anthropicModels ?? [],
				openaiModels: incoming.openaiModels ?? agentBackend?.openaiModels ?? [],
				fireworksModels: incoming.fireworksModels ?? agentBackend?.fireworksModels ?? [],
				xaiModels: incoming.xaiModels ?? agentBackend?.xaiModels ?? [],
				groqModels: incoming.groqModels ?? agentBackend?.groqModels ?? [],
				mistralModels: incoming.mistralModels ?? agentBackend?.mistralModels ?? [],
				deepseekModels: incoming.deepseekModels ?? agentBackend?.deepseekModels ?? []
			};
			if (typeof window !== 'undefined') {
				window.dispatchEvent(new CustomEvent('agent-os:backend-updated', { detail: event.data }));
			}
			return;
		}
		if (event.type === 'turn_state') {
			if (agentOsSnapshot) {
				const others = (agentOsSnapshot.activeTurns ?? []).filter(
					(t) => t.turnId !== event.data.turnId
				);
				const nextTurns = event.data.active ? [...others, event.data] : others;
				agentOsSnapshot = {
					...agentOsSnapshot,
					activeTurns: nextTurns
				};
				activeTurnState = event.data.active
					? event.data
					: (nextTurns.find((t) => t.active) ?? null);
			} else {
				activeTurnState = event.data.active
					? event.data
					: activeTurnState?.turnId === event.data.turnId
						? null
						: activeTurnState;
			}
			return;
		}
		if (event.type === 'chat_cleared') {
			activeTurnState = null;
			if (agentOsSnapshot) {
				agentOsSnapshot = { ...agentOsSnapshot, recentChat: [] };
			}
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
					? [
							...agentOsSnapshot.pendingPrompts.filter((p) => p.promptId !== prompt.promptId),
							prompt
						]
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

	function flushPendingStationUiCommands(readyStation: string): void {
		if (typeof window === 'undefined' || pendingStationUiCommands.length === 0) return;
		const remaining: Array<{ station: string; cmd: AgentUiCommand }> = [];
		for (const entry of pendingStationUiCommands) {
			if (entry.station === readyStation) {
				window.dispatchEvent(new CustomEvent('agent-os:ui-command', { detail: entry.cmd }));
			} else {
				remaining.push(entry);
			}
		}
		pendingStationUiCommands = remaining;
	}

	function handleStationReady(event: Event): void {
		const station = (event as CustomEvent<{ station?: string }>).detail?.station;
		if (station) {
			mountedStations[station] = (mountedStations[station] ?? 0) + 1;
			if (station === 'inbox') {
				inboxPendingSubSwap = false;
			}
			flushPendingStationUiCommands(station);
		}
	}

	function handleStationUnmounted(event: Event): void {
		const station = (event as CustomEvent<{ station?: string }>).detail?.station;
		if (station) {
			const next = (mountedStations[station] ?? 0) - 1;
			if (next <= 0) {
				delete mountedStations[station];
			} else {
				mountedStations[station] = next;
			}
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
		const requestedStation =
			typeof cmd.payload.station === 'string' && cmd.payload.station
				? cmd.payload.station
				: currentStation;
		if (cmd.type === 'refresh_station' && currentStation !== requestedStation) {
			return;
		}
		const isStationScoped =
			cmd.type === 'open_drawer' ||
			cmd.type === 'close_drawers' ||
			cmd.type === 'select_item' ||
			cmd.type === 'set_filter' ||
			cmd.type === 'player_control' ||
			cmd.type === 'refresh_station';
		const waitsForMount = MOUNT_BUFFERED_STATIONS.has(requestedStation);
		const waitingOnInboxSwap = requestedStation === 'inbox' && inboxPendingSubSwap;
		if (
			isStationScoped &&
			waitsForMount &&
			(currentStation !== requestedStation ||
				(mountedStations[requestedStation] ?? 0) <= 0 ||
				waitingOnInboxSwap)
		) {
			pendingStationUiCommands.push({ station: requestedStation, cmd });
			if (pendingStationUiCommands.length > 20) {
				pendingStationUiCommands = pendingStationUiCommands.slice(-20);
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

	async function sendCodriveMessage(text: string, signal?: AbortSignal): Promise<void> {
		const res = await fetch('/api/local/agent-os/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ kind: 'message', text }),
			signal
		});
		const body = (await res.json().catch((error: unknown) => {
			if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
				throw error;
			}
			return null;
		})) as {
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

	async function abortCodriveTurn(): Promise<void> {
		const res = await fetch('/api/local/agent-os/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ kind: 'abort' })
		});
		const body = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
		if (!res.ok || body?.ok === false) {
			throw new Error(body?.message || `Failed to abort Co-Drive turn (HTTP ${res.status}).`);
		}
		activeTurnState = null;
	}

	async function clearCodriveThread(): Promise<void> {
		const res = await fetch('/api/local/agent-os/chat', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ kind: 'clear_history' })
		});
		const body = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
		if (!res.ok || body?.ok === false) {
			throw new Error(body?.message || `Failed to clear Co-Drive thread (HTTP ${res.status}).`);
		}
		activeTurnState = null;
		if (agentOsSnapshot) {
			agentOsSnapshot = { ...agentOsSnapshot, recentChat: [] };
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
				pendingPrompts: agentOsSnapshot.pendingPrompts.filter(
					(p) => p.promptId !== updated.promptId
				),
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
		compilerSubView?: typeof compilerSubView;
		masterSubTab?: typeof masterSubTab;
		signalSubTab?: typeof signalSubTab;
		settingsSubTab?: typeof settingsSubTab;
	}

	/** Pure station + sub-tab resolver — never mutates state until admitStation succeeds. */
	function normalizeStation(
		raw: ShowrunnerStation,
		tab?: string,
		finalReview?: boolean
	): NormalizedStation {
		if (raw === 'home' || ((raw === 'inbox' || raw === 'command') && tab === 'overview'))
			return { station: 'home' };
		if (raw === 'command') {
			if (tab === 'splitsheets') return { station: 'master', masterSubTab: 'splitsheets' };
			if (tab === 'downloads' || tab === 'ingest' || tab === 'vault') {
				return { station: 'inbox', inboxSubTab: tab };
			}
			return { station: 'inbox', inboxSubTab: 'submissions' };
		}
		if (raw === 'downloads') return { station: 'inbox', inboxSubTab: 'downloads' };
		if (raw === 'intake') return { station: 'inbox', inboxSubTab: 'ingest' };
		if (raw === 'review') return { station: 'compiler', compilerSubView: 'review' };
		if (raw === 'library' || raw === 'curation') {
			return { station: 'compiler', compilerSubView: 'order' };
		}
		if (raw === 'compilation') {
			return finalReview
				? { station: 'master', masterSubTab: 'final-review' }
				: { station: 'compiler', compilerSubView: 'order' };
		}
		if (raw === 'studio') return { station: 'compiler', compilerSubView: 'bumper' };
		if (raw === 'splitsheets') return { station: 'master', masterSubTab: 'splitsheets' };
		if (raw === 'final-review') return { station: 'master', masterSubTab: 'final-review' };
		if (raw === 'inbox') {
			if (tab === 'review') return { station: 'compiler', compilerSubView: 'review' };
			return {
				station: 'inbox',
				...(tab === 'downloads' || tab === 'ingest' || tab === 'submissions' || tab === 'vault'
					? { inboxSubTab: tab }
					: {})
			};
		}
		if (raw === 'branding') {
			return { station: 'branding' };
		}
		if (raw === 'compiler') {
			if (finalReview) return { station: 'master', masterSubTab: 'final-review' };
			return {
				station: 'compiler',
				...(tab === 'bumper' || tab === 'builder' || tab === 'order' || tab === 'review'
					? { compilerSubView: tab }
					: tab === 'nle'
						? { compilerSubView: 'order' as const }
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
		if (raw === 'signal') {
			return {
				station: 'signal',
				...(tab === 'research' || tab === 'composer' || tab === 'flipper'
					? { signalSubTab: tab }
					: tab === 'magazine'
						? { signalSubTab: 'composer' as const }
						: {})
			};
		}
		if (raw === 'settings') {
			return {
				station: 'settings',
				...(tab === 'general' ||
				tab === 'automation' ||
				tab === 'storage' ||
				tab === 'providers' ||
				tab === 'agent' ||
				tab === 'runtime'
					? { settingsSubTab: tab }
					: {})
			};
		}
		return { station: raw };
	}

	function applyNormalizedSubTabs(normalized: NormalizedStation): void {
		if (normalized.inboxSubTab) inboxSubTab = normalized.inboxSubTab;
		if (normalized.compilerSubView) compilerSubView = normalized.compilerSubView;
		if (normalized.masterSubTab) masterSubTab = normalized.masterSubTab;
		if (normalized.signalSubTab) signalSubTab = normalized.signalSubTab;
		if (normalized.settingsSubTab) settingsSubTab = normalized.settingsSubTab;
	}

	function activeTabForUrl(station: ShowrunnerStation): string | undefined {
		if (station === 'inbox') return inboxSubTab === 'submissions' ? undefined : inboxSubTab;
		if (station === 'compiler') return compilerSubView === 'order' ? undefined : compilerSubView;
		if (station === 'master') return masterSubTab === 'final-review' ? undefined : masterSubTab;
		if (station === 'signal') return signalSubTab === 'research' ? undefined : signalSubTab;
		if (station === 'settings') return settingsSubTab === 'general' ? undefined : settingsSubTab;
		return undefined;
	}

	function admitStation(
		station: ShowrunnerStation,
		options: { agentInitiated?: boolean } = {}
	): boolean {
		if (currentStation === station) return true;
		const leavingCompilation = currentStation === 'compiler' && station !== 'compiler';
		const leavingBranding = currentStation === 'branding' && station !== 'branding';
		const leavingSignal = currentStation === 'signal' && station !== 'signal';
		const leavingDjMix = currentStation === 'dj-mix' && station !== 'dj-mix';
		if (!leavingCompilation && !leavingBranding && !leavingSignal && !leavingDjMix) return true;
		const draftState = leavingDjMix
			? djMixDraftState
			: leavingSignal
				? signalDraftState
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
					leavingBranding
						? 'Leave with unsaved label edits?'
						: leavingSignal
							? 'Leave with unsaved SIGNAL editorial edits?'
							: 'Leave with unsaved draft edits?'
				)
			) {
				stationNotice = 'Stayed in the editor. Your unsaved edits are preserved.';
				return false;
			}
		}
		if (leavingCompilation) compilationDraftState = { dirty: false, busy: false };
		if (leavingBranding) brandingDraftState = { dirty: false, busy: false };
		if (leavingSignal) signalDraftState = { dirty: false, busy: false };
		if (leavingDjMix) djMixDraftState = { dirty: false, busy: false };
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
		for (const key of ['station', 'url', 'protocol', 'uri', 'connect', 'site', 'pair']) {
			url.searchParams.delete(key);
		}
		return resolve(`/${url.search}` as '/');
	}

	function parseConnectSiteParam(raw: string | null): string | null {
		if (!raw) return null;
		try {
			const parsed = new URL(raw.trim());
			if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
				return parsed.origin;
			}
		} catch {
			// Ignore malformed deep-link site parameter.
		}
		return null;
	}

	// Wait for hydration, then discard cleanup work if the operator has moved on.
	function replaceUrlSafely(path: string): void {
		const original = window.location.href;
		window.setTimeout(() => {
			if (original === window.location.href)
				void goto(resolve(path as '/'), { replace: true, shallow: true });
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
		const compIdParam = params.get('compId')?.trim() || null;
		if (compIdParam) activeShowCompId = compIdParam;

		// Handle 1-click AEAD browser pairing handoff (`?pair=1#site=...&code=...&k=...`).
		if (params.get('pair') === '1') {
			const hashParams = new URLSearchParams(
				window.location.hash.startsWith('#') ? window.location.hash.slice(1) : ''
			);
			const siteUrl = hashParams.get('site')?.trim() ?? '';
			const pairCode = hashParams.get('code')?.trim() ?? '';
			const ephemeralKey = hashParams.get('k')?.trim() ?? '';
			// Immediately scrub `#fragment` and `?pair=1` from browser history so `#k` never lingers.
			window.history.replaceState(null, '', cleanStationUrl());
			if (!remote && siteUrl && pairCode && ephemeralKey) {
				pendingPairing = { siteUrl, pairCode, ephemeralKey };
			}
			if (currentStation !== 'inbox') pauseAllDocumentMedia();
			currentStation = 'inbox';
			stationNotice = '';
			if (typeof window !== 'undefined') admittedUrl = '';
			return;
		}

		// Handle `showrunner://connect?site=https://...` deep link from Showrunner v2.
		if (rawStation === 'connect' || params.get('connect') === '1') {
			const siteOrigin = parseConnectSiteParam(params.get('site'));
			if (!remote) {
				pendingConnectSiteUrl = siteOrigin;
				desktopConnectOpen = true;
			}
			replaceUrlSafely(cleanStationUrl());
			if (currentStation !== 'inbox') pauseAllDocumentMedia();
			currentStation = 'inbox';
			stationNotice = '';
			if (typeof window !== 'undefined') admittedUrl = '';
			return;
		}

		const fromUrl = readStationFromUrl();
		const aliasFromUrl =
			rawStation && !isShowrunnerStation(rawStation) ? STATION_ALIASES[rawStation] : null;
		const unknownStation =
			rawStation && !isShowrunnerStation(rawStation) && !aliasFromUrl ? rawStation : null;
		if (unknownStation) replaceUrlSafely(cleanStationUrl());
		const rawRequested =
			fromUrl ??
			aliasFromUrl?.station ??
			(params.has('project')
				? 'studio'
				: unknownStation
					? DEFAULT_STATION
					: compIdParam ||
						  params.has('projectId') ||
						  finalReviewParam ||
						  ['order', 'bumper', 'nle', 'review'].includes(tabParam ?? '')
						? 'compiler'
						: isShowrunnerStation(initialStation)
							? initialStation
							: DEFAULT_STATION);
		const normalized = normalizeStation(
			rawRequested,
			tabParam ?? aliasFromUrl?.tab,
			finalReviewParam
		);
		const requested = normalized.station;
		if (!admitStation(requested)) {
			if (admittedUrl) replaceUrlSafely(resolve(`/${admittedUrl}` as '/'));
			return;
		}
		const prevStation = currentStation;
		const prevTab = activeTabForUrl(prevStation);
		const prevInboxTab = inboxSubTab;
		// An unqualified URL represents the first tab even after visiting another tab.
		if (!tabParam && !aliasFromUrl?.tab) {
			if (requested === 'inbox' && !normalized.inboxSubTab) inboxSubTab = 'submissions';
			if (requested === 'settings' && !normalized.settingsSubTab) settingsSubTab = 'general';
			if (requested === 'compiler' && !normalized.compilerSubView) compilerSubView = 'order';
			if (requested === 'master' && !normalized.masterSubTab) masterSubTab = 'final-review';
			if (requested === 'signal' && !normalized.signalSubTab) signalSubTab = 'research';
		}
		applyNormalizedSubTabs(normalized);
		if (requested !== prevStation || activeTabForUrl(requested) !== prevTab) {
			pauseAllDocumentMedia();
		}
		updateInboxPendingSubSwap(prevStation, prevInboxTab, requested, inboxSubTab);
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
		if (event.defaultPrevented) return;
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
		if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'f') {
			event.preventDefault();
			studioLayout.toggleFocusMode();
			return;
		}
		if ((event.metaKey || event.ctrlKey) && event.key === '\\') {
			event.preventDefault();
			studioLayout.toggleSidebar();
			return;
		}
		if ((event.metaKey || event.ctrlKey) && event.key === ',') {
			event.preventDefault();
			setStation('settings');
			return;
		}
		const target = event.target as HTMLElement | null;
		const isEditable =
			target instanceof HTMLInputElement ||
			target instanceof HTMLTextAreaElement ||
			target instanceof HTMLSelectElement ||
			Boolean(target?.isContentEditable);
		if (!remote && codriveOpen && event.key === 'Escape') {
			if (isEditable) return;
			// Yield to modals, popovers, backend panel, and any open station drawer
			// (`[data-oaei-drawer-open="true"]`) — including when focus is inside
			// `.codrive-rail`, so the station closes its open drawer cleanly first.
			if (
				paletteOpen ||
				switcherOpen ||
				pickerOpen ||
				desktopConnectOpen ||
				Boolean(pendingPairing) ||
				document.querySelector(
					'dialog[open], [role="dialog"], [aria-modal="true"], [data-testid="codrive-backend-panel"], .runtime-popover, [data-oaei-drawer-open="true"]'
				)
			) {
				return;
			}
			event.preventDefault();
			codriveOpen = false;
			document.querySelector<HTMLElement>('[data-testid="dock-codrive-button"]')?.focus();
			return;
		}
		if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.code === 'KeyL' && !remote) {
			event.preventDefault();
			desktopConnectOpen = true;
			return;
		}
		if (isEditable) {
			return;
		}
		// Station switching is Alt-only and must not fire while another
		// modifier is engaged (⌘/Ctrl+digit belongs to the host OS/browser).
		if (!event.altKey || event.ctrlKey || event.metaKey) return;
		// Alt+- / Alt+= steps global UI font scale smoothly (92%..116%)
		if (event.code === 'Digit0' || event.code === 'Numpad0') {
			event.preventDefault();
			setStation('home');
			return;
		}
		if (event.code === 'Minus') {
			event.preventDefault();
			studioLayout.stepScale(-1);
			return;
		}
		if (event.code === 'Equal') {
			event.preventDefault();
			studioLayout.stepScale(1);
			return;
		}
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
	let lastConnectionProbeAt = 0;

	async function probeDesktopConnection(force = false): Promise<void> {
		if (remote) return;
		const now = Date.now();
		if (!force && now - lastConnectionProbeAt < 15_000) return;
		lastConnectionProbeAt = now;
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
		const handlePageHide = (event: PageTransitionEvent) => pauseAllDocumentMedia(document, event);
		window.addEventListener('popstate', syncFromUrl);
		window.addEventListener('pagehide', handlePageHide);
		window.addEventListener('keydown', handleGlobalKeys);
		window.addEventListener('agent-os:station-ready', handleStationReady);
		window.addEventListener('agent-os:station-unmounted', handleStationUnmounted);
		healthAbort = new AbortController();
		void probeHealth(healthAbort.signal);
		void resolveSelectionName();
		void probeDesktopConnection(true);
		void probeDesktopDownloads();
		const handleConnectionFocus = () => {
			if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
			void probeDesktopConnection(false);
		};
		if (!remote && typeof window !== 'undefined') {
			window.addEventListener('focus', handleConnectionFocus);
			document.addEventListener('visibilitychange', handleConnectionFocus);
		}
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
		return () => {
			if (typeof window !== 'undefined') {
				window.removeEventListener('pagehide', handlePageHide);
			}
			pauseAllDocumentMedia();
			if (!remote && typeof window !== 'undefined') {
				window.removeEventListener('focus', handleConnectionFocus);
				document.removeEventListener('visibilitychange', handleConnectionFocus);
			}
		};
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

	$effect(() => {
		if (desktopConnectOpen && !remote) {
			void probeDesktopConnection(true);
		}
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
			compId?: string;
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
				agentInitiated: options.agentInitiated
			})
		) {
			return false;
		}
		const prevStation = currentStation;
		const prevInboxTab = inboxSubTab;
		const subTabChanged =
			(station === 'inbox' && Boolean(normalized.inboxSubTab && normalized.inboxSubTab !== inboxSubTab)) ||
			(station === 'compiler' &&
				Boolean(normalized.compilerSubView && normalized.compilerSubView !== compilerSubView)) ||
			(station === 'master' &&
				Boolean(normalized.masterSubTab && normalized.masterSubTab !== masterSubTab)) ||
			(station === 'signal' &&
				Boolean(normalized.signalSubTab && normalized.signalSubTab !== signalSubTab)) ||
			(station === 'settings' &&
				Boolean(normalized.settingsSubTab && normalized.settingsSubTab !== settingsSubTab));
		if (station !== prevStation || subTabChanged) {
			pauseAllDocumentMedia();
		}
		applyNormalizedSubTabs(normalized);
		updateInboxPendingSubSwap(prevStation, prevInboxTab, station, inboxSubTab);
		if (station === 'compiler' && options.compId) activeShowCompId = options.compId;
		stationNotice = fallbackNotice;
		currentStation = station;
		maybeAutoOpenPicker(station);
		if (typeof window === 'undefined') return true;
		const url = new URL(window.location.href);
		if (station === DEFAULT_STATION) {
			url.searchParams.delete('station');
			for (const key of ['compId', 'projectId', 'url', 'protocol', 'uri'])
				url.searchParams.delete(key);
		} else {
			url.searchParams.set('station', station);
		}
		if (station === 'compiler' && activeShowCompId)
			url.searchParams.set('compId', activeShowCompId);
		else if (station !== 'signal') url.searchParams.delete('compId');
		const effectiveTab = station === 'home' ? undefined : (options.tab ?? activeTabForUrl(station));
		if (effectiveTab) url.searchParams.set('tab', effectiveTab);
		else url.searchParams.delete('tab');
		if (station !== 'home' && options.projectId)
			url.searchParams.set('projectId', options.projectId);
		if (options.finalReview) url.searchParams.set('finalReview', '1');
		else url.searchParams.delete('finalReview');
		void goto(resolve(`/${url.search}` as '/'), { state: { station }, shallow: true });
		admittedUrl = url.search;
		return true;
	}
	setStudioShellHeaderContext({
		get codriveAvailable() {
			return !remote;
		},
		get codriveOpen() {
			return codriveOpen;
		},
		get codriveAgentConnected() {
			return codriveAgentConnected;
		},
		get codrivePendingPrompts() {
			return codrivePendingPrompts;
		},
		onToggleCodrive: () => {
			if (!remote) codriveOpen = !codriveOpen;
		}
	});

	onMount(() => {
		studioLayout.hydrate();
	});
</script>

{#snippet lazyStationFallback(key: LazySurfaceKey, label: string)}
	<div class="station-loading" role="status" aria-live="polite">
		{#if lazyLoadErrors[key]}
			<p class="station-loading-error">Could not load workspace: {lazyLoadErrors[key]}</p>
			<button
				type="button"
				class="home-settings"
				onclick={() => {
					const nextErrors = { ...lazyLoadErrors };
					delete nextErrors[key];
					lazyLoadErrors = nextErrors;
					ensureLazyComponent(key);
				}}>Retry</button
			>
		{:else}
			<span>{label}</span>
		{/if}
	</div>
{/snippet}

<svelte:head
	><title
		>{currentStation === 'dj-mix' ? 'DJ Mix' : stationLabel(currentStation)} · Showrunner Media Studio</title
	></svelte:head
>
<div
	class="showrunner-media-studio-app"
	data-ui-density={studioLayout.preset}
	style:--ui-scale={studioLayout.uiScale}
	class:sidebar-expanded={studioLayout.sidebarExpanded}
	class:codrive-open={!remote && codriveOpen}
>
	<a
		href="#active-station"
		class="skip"
		onclick={(event) => {
			event.preventDefault();
			document.getElementById('active-station')?.focus();
		}}>Skip to workspace</a
	>
	<!-- Collapsible Left Studio Sidebar Rail (52px icons ↔ 208px expanded, ⌘\) -->
	<StudioSidebarRail
		stations={STATIONS}
		{currentStation}
		{studioEnv}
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
		expanded={studioLayout.sidebarExpanded}
		onToggleExpanded={() => studioLayout.toggleSidebar()}
		onSelectStation={(station) => setStation(station)}
		onOpenPalette={() => (paletteOpen = true)}
		onOpenSwitcher={() => (switcherOpen = true)}
		onOpenPicker={() => (pickerOpen = true)}
		onOpenDesktopConnect={() => (desktopConnectOpen = true)}
		onOpenDownloads={() => setStation('inbox', { tab: 'downloads' })}
	/>

	<div class="studio-main-column">
		{#if !remote}
			<StartupReadiness
				refreshVersion={readinessVersion}
				openGuideRequest={setupGuideRequest}
				openStepId={setupGuideStepId}
				externalNotice={stationNotice}
				onDismissExternalNotice={() => (stationNotice = '')}
				onOpenConnect={() => (desktopConnectOpen = true)}
				onOpenStorage={() => setStation('settings', { tab: 'storage' })}
				onOpenCodriveSettings={() => openConnectAgentModal('brain')}
				onOpenAutomation={() => setStation('settings', { tab: 'automation' })}
				onConnectionRefreshed={() => void probeDesktopConnection(true)}
				onReportChange={(next) => (sharedReadinessReport = next)}
				onStatusRecovered={() => {
					healthAbort?.abort();
					healthAbort = new AbortController();
					void probeHealth(healthAbort.signal);
					void probeDesktopConnection(true);
					void probeDesktopDownloads();
					window.dispatchEvent(
						new CustomEvent('agent-os:ui-command', {
							detail: { type: 'refresh_station', payload: { station: currentStation } }
						})
					);
				}}
				onCatalogRepaired={() => {
					window.dispatchEvent(
						new CustomEvent('agent-os:ui-command', {
							detail: { type: 'refresh_station', payload: { station: 'compiler' } }
						})
					);
				}}
			/>
		{:else if stationNotice}
			<div class="station-notice" role="region" aria-label="Station notice">
				<span role="status">{stationNotice}</span>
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
		{#if !remote}
			{#if !codriveOpen && codrivePendingPrompts > 0}
				<div class="codrive-approval-strip" role="region" aria-label="Pending Co-Drive approvals">
					<span role="status">
						{codrivePendingPrompts} pending Co-Drive
						{codrivePendingPrompts === 1 ? 'approval' : 'approvals'} waiting for your sign-off.
					</span>
					<button
						type="button"
						class="codrive-approval-btn"
						onclick={() => (codriveOpen = true)}
					>
						Review &amp; approve
					</button>
				</div>
			{/if}
		{/if}
		<CommandPalette
			open={paletteOpen}
			onClose={() => (paletteOpen = false)}
			onNavigate={(intent) => {
				if (intent.command === 'toggle-codrive') {
					if (!remote) codriveOpen = !codriveOpen;
					return;
				}
				if (intent.command === 'connect-showrunner') {
					if (remote) pickerOpen = true;
					else desktopConnectOpen = true;
					return;
				}
				if (intent.command === 'toggle-sidebar' || intent.command === 'toggle-compact-topbar') {
					studioLayout.toggleSidebar();
					return;
				}
				if (intent.command === 'toggle-focus-mode') {
					studioLayout.toggleFocusMode();
					return;
				}
				const station = isShowrunnerStation(intent.station) ? intent.station : DEFAULT_STATION;
				setStation(station, {
					finalReview: intent.finalReview,
					projectId: intent.finalReview ? activeProjectId() : intent.projectId,
					tab: intent.tab
				});
			}}
		/>

		<!-- Deterministic Push-Layout Workspace Frame (Master Viewport + Docked Co-Drive Rail) -->
		<div class="workspace-frame" class:codrive-open={!remote && codriveOpen}>
			<main class="master-viewport" id="active-station" tabindex="-1" aria-label="Active station">
				<span class="sr-only" role="status" aria-live="polite" aria-atomic="true"
					>{currentStation === 'dj-mix' ? 'DJ Mix' : stationLabel(currentStation)}</span
				>
				{#if currentStation === 'home'}
					<WorkspaceHeader label="Studio home" title="Production home">
						{#snippet actions()}
							{#if !remote}
								<button
									class="home-settings"
									title="Inspect startup readiness and storage setup guide"
									type="button"
									onclick={() => {
										setupGuideStepId = null;
										setupGuideRequest += 1;
									}}>Setup guide</button
								>
								<button
									class="home-settings"
									title="Manage the hourly review check"
									type="button"
									onclick={() => setStation('settings', { tab: 'automation' })}>Automation</button
								>
							{/if}
						{/snippet}
					</WorkspaceHeader>
					<div class="station-subbody">
						<HomeDashboard
							showDirector={!remote}
							sharedReadiness={sharedReadinessReport}
							sharedHealth={health}
							onRecheckReadiness={() => (readinessVersion += 1)}
							onNavigateStation={(st, options) => setStation(st as ShowrunnerStation, options)}
							onOpenCodrive={remote ? undefined : openCodrive}
							onOpenStorageGuide={remote
								? undefined
								: () => {
										setupGuideStepId = 'working_storage';
										setupGuideRequest += 1;
									}}
						/>
					</div>
				{:else if currentStation === 'inbox'}
					<WorkspaceHeader
						label="Inbox and Sync views"
						tabs={[
							{ id: 'submissions', label: 'Submissions' },
							{
								id: 'downloads',
								label: 'Downloads',
								...(downloadSummary && downloadSummary.activeCount > 0
									? { badge: downloadSummary.activeCount }
									: {})
							},
							{ id: 'ingest', label: 'Ingest' },
							{ id: 'vault', label: 'Media Vault' }
						]}
						activeId={inboxSubTab}
						onSelect={(id) => setStation('inbox', { tab: id })}
					/>
					<div class="station-subbody">
						{#if inboxSubTab === 'vault'}
							{#if loadedComponents.vault}
								{@const MediaVaultCustodyPanel = loadedComponents.vault}
								<MediaVaultCustodyPanel />
							{:else}
								{@render lazyStationFallback('vault', 'Loading Media Vault…')}
							{/if}
						{:else if inboxSubTab === 'ingest'}
							{#if loadedComponents.showrunner}
								{@const ShowrunnerWorkspace = loadedComponents.showrunner}
								<ShowrunnerWorkspace
									initialTab="ingest"
									onNavigateStation={(st, options) => setStation(st as ShowrunnerStation, options)}
									onOpenCodrive={remote ? undefined : openCodrive}
									embedded={true}
									hideTabs={true}
								/>
							{:else}
								{@render lazyStationFallback('showrunner', 'Loading Inbox & Sync…')}
							{/if}
						{:else if !authenticated}
							<SignInPanel {studioEnv} redirectTo="/?station=inbox" />
						{:else}
							{#if remote}
								<p class="read-only-banner" role="status" data-testid="read-only-banner">
									Release 1 is read-only — Showrunner writes are closed (<code
										>write_path_not_open</code
									>). Reads use your signed-in session.
								</p>
							{/if}
							{#if loadedComponents.showrunner}
								{@const ShowrunnerWorkspace = loadedComponents.showrunner}
								<ShowrunnerWorkspace
									initialTab={inboxSubTab === 'downloads' ? 'downloads' : 'submissions'}
									onNavigateStation={(st, options) => setStation(st as ShowrunnerStation, options)}
									onOpenCodrive={remote ? undefined : openCodrive}
									embedded={true}
									hideTabs={true}
									{desktopConnection}
									onOpenConnect={() => (desktopConnectOpen = true)}
									onRefreshConnection={() => void probeDesktopConnection(true)}
									onDownloadSummaryChange={(next) => (downloadSummary = next)}
								/>
							{:else}
								{@render lazyStationFallback('showrunner', 'Loading Inbox & Sync…')}
							{/if}
						{/if}
					</div>
				{:else if currentStation === 'branding'}
					{#if loadedComponents.branding}
						{@const BrandingReview = loadedComponents.branding}
						<BrandingReview
							onDraftStateChange={(state) => (brandingDraftState = state)}
							onNavigateStation={(st, options) => setStation(st as ShowrunnerStation, options)}
							onOpenCodrive={remote ? undefined : openCodrive}
							embedded={true}
						/>
					{:else}
						{@render lazyStationFallback('branding', 'Loading Brand & Label…')}
					{/if}
				{:else if currentStation === 'compiler'}
					{#if loadedComponents.compiler}
						{@const ShowCompilerWorkspace = loadedComponents.compiler}
						<ShowCompilerWorkspace
							initialSubView={compilerSubView}
							initialCompId={activeShowCompId}
							showrunnerBaseUrl={desktopConnection?.showrunnerBaseUrl ?? null}
							desktopNeedsReconnect={Boolean(desktopConnection?.needsReconnect)}
							onOpenConnect={remote ? undefined : () => (desktopConnectOpen = true)}
							onRefreshConnection={remote ? undefined : () => void probeDesktopConnection(true)}
							onActiveCompChange={(compId) => (activeShowCompId = compId)}
							onDraftStateChange={(state) =>
								(compilationDraftState = { dirty: state.dirty, busy: false })}
							onNavigateStation={(st, options) => setStation(st as ShowrunnerStation, options)}
							onOpenCodrive={remote ? undefined : openCodrive}
							embedded={true}
						/>
					{:else}
						{@render lazyStationFallback('compiler', 'Loading Show Compiler…')}
					{/if}
				{:else if currentStation === 'master'}
					{#if loadedComponents.master}
						{@const MasterDeliverWorkspace = loadedComponents.master}
						<MasterDeliverWorkspace
							initialTab={masterSubTab}
							showrunnerBaseUrl={desktopConnection?.showrunnerBaseUrl ?? null}
							showrunnerName={desktopConnection?.showrunnerName ?? null}
							onNavigateStation={(st, options) => setStation(st as ShowrunnerStation, options)}
							onOpenCodrive={remote ? undefined : openCodrive}
							embedded={true}
						/>
					{:else}
						{@render lazyStationFallback('master', 'Loading Master & Deliver…')}
					{/if}
				{:else if currentStation === 'signal'}
					{#if loadedComponents.signal}
						{@const SignalMagazineWorkspace = loadedComponents.signal}
						<SignalMagazineWorkspace
							boundCompId={activeShowCompId}
							initialTab={signalSubTab}
							onDraftStateChange={(state) => (signalDraftState = state)}
							onNavigateStation={(st, options) => setStation(st as ShowrunnerStation, options)}
							onOpenCodrive={remote ? undefined : openCodrive}
							embedded={true}
						/>
					{:else}
						{@render lazyStationFallback('signal', 'Loading Research & SIGNAL…')}
					{/if}
				{:else if currentStation === 'dj-mix'}
					<WorkspaceHeader label="DJ Mix workstation" title="DJ Mix Workstation" />
					<div class="station-subbody">
						{#if loadedComponents['dj-mix']}
							{@const DjMixWorkspace = loadedComponents['dj-mix']}
							<DjMixWorkspace
								onDraftStateChange={(state) => (djMixDraftState = state)}
								onNavigateStation={(st) => setStation(st as ShowrunnerStation)}
								embedded={true}
							/>
						{:else}
							{@render lazyStationFallback('dj-mix', 'Loading DJ Mix Workstation…')}
						{/if}
					</div>
				{:else if currentStation === 'settings'}
					{#if loadedComponents.settings}
						{@const ShowrunnerSettings = loadedComponents.settings}
						<ShowrunnerSettings
							initialTab={settingsSubTab}
							{desktopConnection}
							onOpenConnect={() => (desktopConnectOpen = true)}
							onNavigateStation={(st, options) => setStation(st as ShowrunnerStation, options)}
							onOpenCodrive={remote ? undefined : openCodrive}
							onOpenConnectAgent={remote ? undefined : openConnectAgentModal}
							embedded={true}
						/>
					{:else}
						{@render lazyStationFallback('settings', 'Loading Settings…')}
					{/if}
				{/if}
			</main>

			{#if !remote && loadedComponents.codrive}
				{@const AgentCoDriveRail = loadedComponents.codrive}
				<AgentCoDriveRail
					open={codriveOpen}
					snapshot={agentOsSnapshot}
					backend={agentBackend}
					prefillPrompt={codrivePrefill}
					turnState={activeTurnState}
					onClose={() => (codriveOpen = false)}
					onSendMessage={sendCodriveMessage}
					onAbortTurn={abortCodriveTurn}
					onClearThread={clearCodriveThread}
					onRespondPrompt={respondCodrivePrompt}
					onSetMode={setCodriveMode}
					onTakeWheel={takeCodriveWheel}
					onResumeAgent={resumeCodriveAgent}
					onToggleSignals={toggleCodriveSignals}
					onSaveBackend={saveAgentBackend}
					onTestBackend={testAgentBackend}
					onOpenConnectAgent={openConnectAgentModal}
					onBackendChanged={(nextBackend) => {
						agentBackend = nextBackend;
					}}
				/>
			{:else if !remote && codriveOpen && lazyLoadErrors.codrive}
				{@render lazyStationFallback('codrive', 'Loading Co-Drive…')}
			{/if}
		</div>
	</div>

	{#if !remote && loadedComponents['connect-agent']}
		{@const ConnectAgentModal = loadedComponents['connect-agent']}
		<ConnectAgentModal
			open={connectAgentOpen}
			initialTab={connectAgentInitialTab}
			focusProvider={connectAgentFocusProvider}
			onClose={() => {
				connectAgentOpen = false;
				connectAgentFocusProvider = null;
			}}
			onBackendChanged={(nextBackend) => {
				agentBackend = nextBackend;
			}}
		/>
	{:else if !remote && connectAgentOpen && lazyLoadErrors['connect-agent']}
		{@render lazyStationFallback('connect-agent', 'Loading Connect Agent…')}
	{/if}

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
			initialSiteUrl={pendingConnectSiteUrl}
			onClose={() => {
				desktopConnectOpen = false;
				pendingConnectSiteUrl = null;
			}}
			onConnected={(next) => {
				desktopConnection = next;
				pendingConnectSiteUrl = null;
				readinessVersion += 1;
				if (next.connected && !next.needsReconnect) {
					setStation('inbox', { tab: 'downloads' });
				}
			}}
		/>
		<ShowrunnerPairingModal
			pending={pendingPairing}
			onClose={() => {
				pendingPairing = null;
			}}
			onPaired={(next, siteOrigin) => {
				desktopConnection = next;
				pendingPairing = null;
				readinessVersion += 1;
				stationNotice = `Paired with ${siteOrigin}.`;
				if (next.connected && !next.needsReconnect) {
					setStation('inbox', { tab: 'downloads' });
				}
			}}
		/>
		<AgentPresenceOverlay cursor={agentOsSnapshot?.cursor ?? null} />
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
	.codrive-approval-strip {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-5);
		background: var(--color-accent-interactive-soft);
		color: var(--color-text-primary);
		border-bottom: 1px solid var(--color-accent-interactive-border);
		font-size: var(--text-xs);
		flex-wrap: wrap;
	}
	.codrive-approval-btn {
		padding: var(--space-1) var(--space-3);
		border-radius: var(--radius-md);
		border: 1px solid transparent;
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		font: inherit;
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
	}
	.skip {
		position: fixed;
		inset: 0.6rem auto auto 0.6rem;
		transform: translateY(-180%);
		z-index: var(--z-toast);
		background: var(--color-text-primary);
		color: var(--color-text-inverse);
		font: inherit;
		padding: 0.6rem 1rem;
		border-radius: var(--radius-lg);
		text-decoration: none;
	}
	.skip:focus {
		transform: none;
	}
	#active-station:focus-visible {
		outline-offset: -3px;
	}
	.home-settings {
		color: var(--color-text-secondary);
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		font: inherit;
		font-weight: var(--weight-semibold);
		font-size: var(--text-sm);
		padding: 0.42rem 0.8rem;
		cursor: pointer;
	}
	.home-settings:hover {
		color: var(--color-text-primary);
		border-color: var(--color-accent-interactive-border);
	}
	.station-subbody {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-height: 0;
		overflow: hidden;
	}
	.station-loading {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: var(--space-3);
		padding: var(--space-6);
		color: var(--color-text-muted);
		font-size: var(--text-sm);
	}
	.station-loading-error {
		margin: 0;
		color: var(--color-status-warn);
	}
	/* Palette is token-only. `scripts/design-token-gate.mjs` pins raw-hex debt. */
	.showrunner-media-studio-app {
		--codrive-active-width: 0px;
		display: flex;
		flex-direction: row;
		height: 100vh;
		height: 100dvh;
		background: var(--color-surface-bg);
		color: var(--color-text-secondary);
		font-family: var(--font-sans);
		overflow: hidden;
	}

	.studio-main-column {
		flex: 1 1 auto;
		min-width: 0;
		min-height: 0;
		display: flex;
		flex-direction: column;
		overflow: hidden;
	}

	.showrunner-media-studio-app.codrive-open {
		--codrive-active-width: clamp(320px, 26vw, var(--shell-codrive-width));
	}

	@media (max-width: 1180px) {
		.showrunner-media-studio-app.codrive-open {
			--codrive-active-width: 0px;
		}
	}

	.workspace-frame {
		flex: 1;
		min-height: 0;
		display: grid;
		grid-template-columns: minmax(0, 1fr) var(--codrive-active-width);
		overflow: hidden;
		transition: grid-template-columns var(--duration-slow) var(--ease-dock);
	}

	.read-only-banner {
		margin: 0;
		padding: 0.45rem 1.25rem;
		background: var(--color-status-warn-soft);
		border-bottom: 1px solid var(--color-status-warn-border);
		color: var(--color-status-warn);
		font-size: var(--text-xs);
		flex-shrink: 0;
	}
	.read-only-banner code {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
	}

	.master-viewport {
		grid-column: 1;
		min-width: 0;
		min-height: 0;
		overflow: hidden;
		position: relative;
		display: flex;
		flex-direction: column;
	}

	@media print {
		.showrunner-media-studio-app,
		.workspace-frame,
		.master-viewport {
			display: block !important;
			height: auto !important;
			overflow: visible !important;
		}
		.station-notice,
		.read-only-banner {
			display: none !important;
		}
	}
</style>
