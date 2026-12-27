<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import DirectorAutomation from './DirectorAutomation.svelte';
	import { onDestroy, onMount } from 'svelte';
	import { page } from '$app/state';
	import { WorkspaceHeader } from '$lib/components/shared';
	import ProviderSettingsPanel from './ProviderSettingsPanel.svelte';
	import StorageLocationsPanel from './StorageLocationsPanel.svelte';
	import BrandingFontLibrary from './BrandingFontLibrary.svelte';
	import type { DesktopShowrunnerConnection } from './auth/DesktopShowrunnerConnectModal.svelte';
	import type {
		AgentBackendPatch,
		AgentBackendProvider,
		AgentBackendPublicView
	} from '$lib/server/agent-os/agent-backend';
	import { clearOperatorContext, publishOperatorContext } from '$lib/agent/telemetry';
	import type { AgentUiCommand } from '$lib/server/agent-os/types';

	type SettingsTab = 'general' | 'automation' | 'storage' | 'providers' | 'agent' | 'runtime';

	interface Props {
		initialTab?: SettingsTab;
		desktopConnection?: DesktopShowrunnerConnection | null;
		onOpenConnect?: () => void;
		onNavigateStation?: (
			station: string,
			options?: { finalReview?: boolean; projectId?: string; tab?: string }
		) => void;
		onOpenCodrive?: (prefillPrompt?: string) => void;
		onOpenConnectAgent?: (tab?: 'agents' | 'brain') => void;
		embedded?: boolean;
	}

	let {
		initialTab = 'general',
		desktopConnection = null,
		onOpenConnect,
		onNavigateStation,
		onOpenCodrive,
		onOpenConnectAgent,
		embedded = false
	}: Props = $props();

	let activeTab = $derived<SettingsTab>(initialTab);

	function selectTab(next: SettingsTab): void {
		activeTab = next;
		onNavigateStation?.('settings', { tab: next });
	}

	let splitMode = $state<'pro-rata' | 'equal'>('pro-rata');
	let curatorReservePercent = $state(10);
	let registryDomain = $state('did.ocmeregistry.com');

	let saveStatus = $state<'saved' | 'saving' | 'dirty'>('saved');
	let hydrated = $state(false);
	let preferencesReadBack = $state(false);
	let loadNotice = $state('');
	let toastMessage = $state<string | null>(null);
	let toastTimer: ReturnType<typeof setTimeout> | undefined;

	interface HostCapabilities {
		platform: string;
		arch?: string;
		hardwareAcceleration: string;
		ffmpegDrawtext?: boolean;
		ffmpegPath?: string;
	}
	let hostCapabilities = $state<HostCapabilities | null>(null);
	let hostCheckedAt = $state<string | null>(null);

	interface AgentOsSettingsInfo {
		mcpUrl: string;
		toolCount: number;
		tokenPreview: string;
		drivingState: {
			drivingMode: 'observe' | 'codrive' | 'autopilot';
			wheelHeldByOperator: boolean;
			signalsEnabled: boolean;
		};
		agents: Array<{
			agentId: string;
			label: string;
			transport: string;
			status: string;
		}>;
		mcpClientConfig: Record<string, unknown>;
	}
	interface SelfDevSettingsInfo {
		ok: boolean;
		available?: boolean;
		repoRoot: string;
		activeBranch: string;
		headShort: string;
		dirtyFileCount: number;
		worktrees: Array<{
			slug: string;
			path: string;
			branch: string;
			head: string;
			verified: boolean;
		}>;
		ghAuthenticated: boolean;
		signingReady: boolean;
		installStatus: {
			jobId: string;
			mode: 'install' | 'rollback';
			slug: string | null;
			branch: string | null;
			commitSha: string | null;
			phase: string;
			updatedAt: string;
			error?: string;
			backupAvailable?: string | null;
		} | null;
		pullRequests: Record<
			string,
			{ url: string; number: number | null; openedAt: string; headSha: string }
		>;
	}

	let agentOsInfo = $state<AgentOsSettingsInfo | null>(null);
	let selfDevInfo = $state<SelfDevSettingsInfo | null>(null);
	let agentBackend = $state<AgentBackendPublicView | null>(null);
	let backendProviderDraft = $state<AgentBackendProvider>('local');
	let backendGeminiModelDraft = $state('gemini-2.5-flash');
	let backendOpenrouterModelDraft = $state('google/gemini-2.5-flash');
	let backendApiKeyDraft = $state('');
	let backendBusy = $state(false);
	let backendStatusText = $state('');
	let backendStatusTone = $state<'info' | 'ok' | 'error'>('info');
	let confirmClearBackendKey = $state(false);

	interface ProfileBundlePreview {
		mode: 'merge' | 'replace';
		restored: {
			sources: number;
			autopilot: boolean;
			storageLocations: number;
			storagePathsMissingOnHost: string[];
			agentBackend: boolean;
			compilations: number;
			creatorAttributions: number;
			brandingReviews: number;
			catalogIntelligenceItems: number;
			signalRows: number;
			uiPreferencesKeys: string[];
		};
		nextSteps: string[];
	}
	let profileBusy = $state(false);
	let profileMode = $state<'merge' | 'replace'>('merge');
	let profileNotice = $state('');
	let profileNoticeTone = $state<'info' | 'ok' | 'error'>('info');
	let pendingImportBundle = $state<unknown>(null);
	let pendingImportName = $state('');
	let pendingImportPreview = $state<ProfileBundlePreview | null>(null);
	let profileFileInputEl = $state<HTMLInputElement | null>(null);

	const showrunnerIdentity = $derived(page.data.showrunnerIdentity);

	function showToast(msg: string) {
		if (toastTimer) clearTimeout(toastTimer);
		toastMessage = msg;
		toastTimer = setTimeout(() => {
			toastMessage = null;
			toastTimer = undefined;
		}, 3000);
	}

	let prefsAutosaveTimer: ReturnType<typeof setTimeout> | undefined;

	onDestroy(() => {
		if (toastTimer) clearTimeout(toastTimer);
		if (prefsAutosaveTimer) clearTimeout(prefsAutosaveTimer);
	});

	const PREFERENCES_KEY = 'showrunner_studio_prefs';

	function saveSettings(silent = false) {
		saveStatus = 'saving';
		if (typeof window === 'undefined') {
			saveStatus = 'dirty';
			return;
		}
		const payload = {
			registryDomain,
			splitMode,
			curatorReservePercent
		};
		try {
			localStorage.setItem(PREFERENCES_KEY, JSON.stringify(payload));
		} catch {
			saveStatus = 'dirty';
			if (!silent) showToast('Could not save preferences to browser storage.');
			return;
		}
		window.dispatchEvent(new CustomEvent('showrunner-settings-updated', { detail: payload }));
		preferencesReadBack = true;
		saveStatus = 'saved';
		if (!silent) showToast('Preferences saved.');
	}

	let lastAutosavedPrefs = '';
	$effect(() => {
		if (!hydrated) return;
		const sig = `${registryDomain}|${splitMode}|${curatorReservePercent}`;
		if (!lastAutosavedPrefs) {
			lastAutosavedPrefs = sig;
			return;
		}
		if (sig === lastAutosavedPrefs) return;
		lastAutosavedPrefs = sig;
		saveStatus = 'dirty';
		if (prefsAutosaveTimer) clearTimeout(prefsAutosaveTimer);
		prefsAutosaveTimer = setTimeout(() => {
			saveSettings(true);
		}, 500);
	});

	function resetDefaults() {
		registryDomain = 'did.ocmeregistry.com';
		splitMode = 'pro-rata';
		curatorReservePercent = 10;
		saveSettings();
	}

	function copyProtocolLink() {
		if (typeof navigator !== 'undefined' && navigator.clipboard) {
			void navigator.clipboard
				.writeText('showrunner://downloads')
				.then(() => showToast('Copied showrunner://downloads protocol URI.'))
				.catch(() => showToast('Could not copy protocol URI to clipboard.'));
		}
	}

	async function probeHost(): Promise<void> {
		try {
			const res = await fetch('/api/health', { headers: { accept: 'application/json' } });
			if (!res.ok) return;
			const body = (await res.json()) as {
				data?: {
					checkedAt?: string;
					capabilities?: HostCapabilities;
				};
			};
			if (body.data?.capabilities) {
				hostCapabilities = body.data.capabilities;
				hostCheckedAt = body.data.checkedAt ?? null;
			}
		} catch {
			// Keep null when unavailable.
		}
	}

	async function probeAgentOs(): Promise<void> {
		try {
			const [modeRes, backendRes, selfDevRes] = await Promise.all([
				fetch('/api/local/agent-os/mode', { headers: { accept: 'application/json' } }),
				fetch('/api/local/agent-os/backend', { headers: { accept: 'application/json' } }),
				fetch('/api/local/agent-os/self-dev', { headers: { accept: 'application/json' } }).catch(
					() => null
				)
			]);
			if (modeRes.ok) {
				const body = (await modeRes.json()) as Partial<AgentOsSettingsInfo> & { ok?: boolean };
				if (body.ok && body.mcpUrl) {
					agentOsInfo = body as AgentOsSettingsInfo;
				}
			}
			if (backendRes.ok) {
				const bBody = (await backendRes.json()) as {
					ok?: boolean;
					backend?: AgentBackendPublicView;
				};
				if (bBody.ok && bBody.backend) {
					agentBackend = bBody.backend;
					backendProviderDraft = bBody.backend.provider;
					backendGeminiModelDraft = bBody.backend.geminiModel;
					backendOpenrouterModelDraft = bBody.backend.openrouterModel;
				}
			}
			if (selfDevRes && selfDevRes.ok) {
				const sdBody = (await selfDevRes.json()) as Partial<SelfDevSettingsInfo>;
				if (sdBody.ok && sdBody.available !== false && sdBody.repoRoot) {
					selfDevInfo = sdBody as SelfDevSettingsInfo;
				} else {
					selfDevInfo = null;
				}
			}
		} catch {
			// Local Agent OS control plane unavailable on remote builds.
		}
	}

	async function saveAgentBackendSettings(clearKey = false): Promise<void> {
		backendBusy = true;
		backendStatusText = '';
		try {
			const patch: AgentBackendPatch = {
				provider: backendProviderDraft,
				geminiModel: backendGeminiModelDraft,
				openrouterModel: backendOpenrouterModelDraft
			};
			if (backendProviderDraft === 'gemini') {
				if (clearKey) patch.clearGeminiApiKey = true;
				else if (backendApiKeyDraft.trim()) patch.geminiApiKey = backendApiKeyDraft.trim();
			} else if (backendProviderDraft === 'openrouter') {
				if (clearKey) patch.clearOpenrouterApiKey = true;
				else if (backendApiKeyDraft.trim()) patch.openrouterApiKey = backendApiKeyDraft.trim();
			}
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
				throw new Error(body?.message || 'Failed to save Agent OS backend.');
			}
			agentBackend = body.backend;
			if (typeof window !== 'undefined') {
				window.dispatchEvent(new CustomEvent('agent-os:backend-updated', { detail: body.backend }));
			}
			backendApiKeyDraft = '';
			confirmClearBackendKey = false;
			backendStatusTone = body.backend.ready ? 'ok' : 'error';
			backendStatusText = body.backend.statusNote;
			showToast('Agent OS backend saved.');
		} catch (cause) {
			backendStatusTone = 'error';
			backendStatusText = cause instanceof Error ? cause.message : 'Save failed.';
		} finally {
			backendBusy = false;
		}
	}

	async function testAgentBackendSettings(): Promise<void> {
		backendBusy = true;
		backendStatusText = '';
		try {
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
			if (body?.backend) {
				agentBackend = body.backend;
				if (typeof window !== 'undefined') {
					window.dispatchEvent(
						new CustomEvent('agent-os:backend-updated', { detail: body.backend })
					);
				}
			}
			if (body?.test?.ok) {
				backendStatusTone = 'ok';
				backendStatusText = `Verified (${body.test.latencyMs}ms): ${body.test.replyPreview ?? 'OK'}`;
				showToast('Agent OS backend verified.');
			} else {
				backendStatusTone = 'error';
				backendStatusText = body?.test?.error || 'Backend verification failed.';
			}
		} catch (cause) {
			backendStatusTone = 'error';
			backendStatusText = cause instanceof Error ? cause.message : 'Backend verification failed.';
		} finally {
			backendBusy = false;
		}
	}

	function copyMcpClientConfig() {
		if (!agentOsInfo || typeof navigator === 'undefined' || !navigator.clipboard) return;
		const payload = JSON.stringify(agentOsInfo.mcpClientConfig, null, 2);
		void navigator.clipboard
			.writeText(payload)
			.then(() => showToast('Copied live MCP client config JSON (with loopback Bearer token).'))
			.catch(() => showToast('Could not copy MCP config to clipboard.'));
	}

	function copyMcpUrl() {
		if (!agentOsInfo || typeof navigator === 'undefined' || !navigator.clipboard) return;
		const url = agentOsInfo.mcpUrl;
		void navigator.clipboard
			.writeText(url)
			.then(() => showToast(`Copied ${url}`))
			.catch(() => showToast('Could not copy MCP endpoint URL.'));
	}

	function collectUiPreferencesForExport(): Record<string, unknown> {
		const out: Record<string, unknown> = {};
		if (typeof window === 'undefined') return out;
		for (const key of [PREFERENCES_KEY, 'show_compiler_layout_v1']) {
			try {
				const raw = localStorage.getItem(key);
				if (raw) out[key] = JSON.parse(raw);
			} catch {
				// ignore malformed localStorage key
			}
		}
		return out;
	}

	function applyRestoredUiPreferences(uiPrefs: Record<string, unknown> | undefined): void {
		if (!uiPrefs || typeof window === 'undefined') return;
		for (const [key, val] of Object.entries(uiPrefs)) {
			if (key !== PREFERENCES_KEY && key !== 'show_compiler_layout_v1') continue;
			try {
				localStorage.setItem(key, JSON.stringify(val));
			} catch {
				// ignore storage quota errors
			}
		}
		const studioPrefs = uiPrefs[PREFERENCES_KEY] as Record<string, unknown> | undefined;
		if (studioPrefs && typeof studioPrefs === 'object') {
			if (typeof studioPrefs.registryDomain === 'string')
				registryDomain = studioPrefs.registryDomain;
			if (studioPrefs.splitMode === 'pro-rata' || studioPrefs.splitMode === 'equal') {
				splitMode = studioPrefs.splitMode;
			}
			if (typeof studioPrefs.curatorReservePercent === 'number') {
				curatorReservePercent = studioPrefs.curatorReservePercent;
			}
		}
	}

	async function exportPortableProfile(): Promise<void> {
		profileBusy = true;
		profileNotice = '';
		try {
			const res = await fetch('/api/local/studio/profile-bundle', {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				body: JSON.stringify({
					action: 'export',
					includeBranding: true,
					includeCatalogIntelligence: true,
					includeSignal: true,
					uiPreferences: collectUiPreferencesForExport()
				})
			});
			const body = (await res.json().catch(() => null)) as {
				ok?: boolean;
				bundle?: {
					counts?: {
						compilations?: number;
						creatorAttributions?: number;
						catalogIntelligenceItems?: number;
						signalRows?: number;
					};
					payload?: { identity?: { showrunnerSlug?: string | null } };
				};
				message?: string;
			} | null;
			if (!res.ok || !body?.ok || !body.bundle) {
				throw new Error(body?.message || 'Failed to export Studio profile bundle.');
			}
			const slug = (body.bundle.payload?.identity?.showrunnerSlug || 'showrunner')
				.replace(/[^a-z0-9-]+/giu, '-')
				.toLowerCase();
			const day = new Date().toISOString().slice(0, 10);
			const fileName = `showrunner-studio-profile-${slug}-${day}.json`;
			const blob = new Blob([`${JSON.stringify(body.bundle, null, 2)}\n`], {
				type: 'application/json'
			});
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = fileName;
			document.body.appendChild(a);
			a.click();
			a.remove();
			URL.revokeObjectURL(url);
			const c = body.bundle.counts ?? {};
			profileNoticeTone = 'ok';
			profileNotice = `Exported ${fileName} (${c.compilations ?? 0} compilations, ${c.creatorAttributions ?? 0} creator attributions, ${c.catalogIntelligenceItems ?? 0} analyzed catalog items, ${c.signalRows ?? 0} SIGNAL records — zero secrets included).`;
			showToast('Studio configuration & data exported.');
		} catch (cause) {
			profileNoticeTone = 'error';
			profileNotice = cause instanceof Error ? cause.message : 'Export failed.';
		} finally {
			profileBusy = false;
		}
	}

	async function handleProfileFilePicked(event: Event): Promise<void> {
		const input = event.currentTarget as HTMLInputElement | null;
		const file = input?.files?.[0];
		if (!file) return;
		profileBusy = true;
		profileNotice = '';
		pendingImportBundle = null;
		pendingImportPreview = null;
		pendingImportName = file.name;
		try {
			const text = await file.text();
			const parsed = JSON.parse(text) as unknown;
			const res = await fetch('/api/local/studio/profile-bundle', {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				body: JSON.stringify({
					action: 'preview',
					mode: profileMode,
					bundle: parsed
				})
			});
			const body = (await res.json().catch(() => null)) as
				| (ProfileBundlePreview & {
						ok?: boolean;
						message?: string;
				  })
				| null;
			if (!res.ok || !body?.ok) {
				throw new Error(body?.message || 'Invalid Studio profile bundle.');
			}
			pendingImportBundle = parsed;
			pendingImportPreview = body;
			profileNoticeTone = 'info';
			profileNotice = `Verified "${file.name}" checksum — review contents below and click Apply & Restore.`;
		} catch (cause) {
			profileNoticeTone = 'error';
			profileNotice =
				cause instanceof Error ? cause.message : 'Could not read Studio profile bundle.';
		} finally {
			profileBusy = false;
			if (input) input.value = '';
		}
	}

	async function confirmImportPortableProfile(): Promise<void> {
		if (!pendingImportBundle) return;
		profileBusy = true;
		profileNotice = '';
		try {
			const res = await fetch('/api/local/studio/profile-bundle', {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				body: JSON.stringify({
					action: 'import',
					mode: profileMode,
					includeBranding: true,
					includeCatalogIntelligence: true,
					includeSignal: true,
					bundle: pendingImportBundle
				})
			});
			const body = (await res.json().catch(() => null)) as {
				ok?: boolean;
				restored?: ProfileBundlePreview['restored'];
				uiPreferences?: Record<string, unknown>;
				nextSteps?: string[];
				message?: string;
			} | null;
			if (!res.ok || !body?.ok || !body.restored) {
				throw new Error(body?.message || 'Failed to restore Studio profile bundle.');
			}
			applyRestoredUiPreferences(body.uiPreferences);
			pendingImportBundle = null;
			pendingImportPreview = null;
			pendingImportName = '';
			const r = body.restored;
			profileNoticeTone = 'ok';
			profileNotice = `Restored ${r.compilations} compilations, ${r.creatorAttributions} creator attributions, ${r.catalogIntelligenceItems} catalog dossiers, ${r.storageLocations} storage locations, and presets. ${body.nextSteps?.[0] ?? ''}`;
			showToast('Studio profile restored! Pre-import backup saved.');
			void probeAgentOs();
		} catch (cause) {
			profileNoticeTone = 'error';
			profileNotice = cause instanceof Error ? cause.message : 'Restore failed.';
		} finally {
			profileBusy = false;
		}
	}

	function handleAgentUiCommand(event: Event): void {
		const cmd = (event as CustomEvent<AgentUiCommand>).detail;
		if (!cmd || !cmd.type) return;
		const p = cmd.payload ?? {};
		if (p.station && p.station !== 'settings') return;
		if (cmd.type === 'refresh_station') {
			void probeHost();
			void probeAgentOs();
		}
	}

	function handleBackendUpdated(event: Event): void {
		const detail = (event as CustomEvent<Partial<AgentBackendPublicView> | null>).detail;
		if (!detail || typeof detail !== 'object') {
			void probeAgentOs();
			return;
		}
		if (agentBackend) {
			agentBackend = {
				...agentBackend,
				...detail,
				geminiModels: detail.geminiModels ?? agentBackend.geminiModels,
				openrouterModels: detail.openrouterModels ?? agentBackend.openrouterModels
			};
		} else if (Array.isArray(detail.geminiModels) && Array.isArray(detail.openrouterModels)) {
			agentBackend = detail as AgentBackendPublicView;
		} else {
			void probeAgentOs();
		}
		if (!backendBusy) {
			if (detail.provider) backendProviderDraft = detail.provider;
			if (typeof detail.geminiModel === 'string') backendGeminiModelDraft = detail.geminiModel;
			if (typeof detail.openrouterModel === 'string') {
				backendOpenrouterModelDraft = detail.openrouterModel;
			}
		}
	}

	$effect(() => {
		const backendDirty = Boolean(
			agentBackend &&
			(backendProviderDraft !== agentBackend.provider ||
				backendGeminiModelDraft !== agentBackend.geminiModel ||
				backendOpenrouterModelDraft !== agentBackend.openrouterModel ||
				backendApiKeyDraft.trim().length > 0)
		);
		publishOperatorContext({
			station: 'settings',
			subTab: activeTab,
			dirty: saveStatus === 'dirty' || backendDirty
		});
	});

	onMount(() => {
		window.addEventListener('agent-os:ui-command', handleAgentUiCommand);
		window.addEventListener('agent-os:backend-updated', handleBackendUpdated);
		window.dispatchEvent(
			new CustomEvent('agent-os:station-ready', { detail: { station: 'settings' } })
		);
		void probeHost();
		void probeAgentOs();
		let saved: string | null = null;
		let storageAvailable = true;
		try {
			saved = localStorage.getItem(PREFERENCES_KEY);
		} catch {
			storageAvailable = false;
			loadNotice = 'Browser storage is unavailable; defaults are shown.';
		}
		if (storageAvailable && saved) {
			try {
				const data = JSON.parse(saved) as Record<string, unknown>;
				if (typeof data.registryDomain === 'string') registryDomain = data.registryDomain;
				if (data.splitMode === 'pro-rata' || data.splitMode === 'equal') {
					splitMode = data.splitMode;
				}
				if (
					typeof data.curatorReservePercent === 'number' &&
					Number.isFinite(data.curatorReservePercent)
				) {
					curatorReservePercent = data.curatorReservePercent;
				}
				preferencesReadBack = true;
			} catch {
				loadNotice = 'Stored preferences could not be parsed; defaults are shown.';
			}
		}
		hydrated = true;
		return () => {
			window.removeEventListener('agent-os:ui-command', handleAgentUiCommand);
			window.removeEventListener('agent-os:backend-updated', handleBackendUpdated);
			window.dispatchEvent(
				new CustomEvent('agent-os:station-unmounted', { detail: { station: 'settings' } })
			);
			clearOperatorContext();
		};
	});
</script>

<div class="settings-shell" class:embedded>
	<h1 class="sr-only">Workstation Settings</h1>
	<WorkspaceHeader
		label="Settings sections"
		tabs={[
			{ id: 'general', label: 'General & Account' },
			{ id: 'automation', label: 'Automation' },
			{ id: 'storage', label: 'Storage & NAS' },
			{ id: 'providers', label: 'API Keychain' },
			{
				id: 'agent',
				label: 'Agent OS & MCP',
				...(agentOsInfo?.toolCount ? { badge: agentOsInfo.toolCount } : {})
			},
			{ id: 'runtime', label: 'Runtime' }
		]}
		activeId={activeTab}
		onSelect={(id) => selectTab(id as SettingsTab)}
	/>

	<div class="settings-viewport">
		{#if toastMessage}
			<div class="studio-toast" role="status">
				<span>{toastMessage}</span>
			</div>
		{/if}

		{#if loadNotice}<p class="prefs-error" role="alert">{loadNotice}</p>{/if}

		{#if activeTab === 'general'}
			<div class="settings-content-grid">
				<!-- Showrunner Account & Connection -->
				<section class="settings-card" data-oaei-target="settings-showrunner-connection">
					<div class="card-header">
						<div>
							<h2 class="card-title">Showrunner connection</h2>
							<p class="card-desc">
								Manage the connected Showrunner workspace used for Inbox downloads, branded library
								sync, and broadcast publishing.
							</p>
						</div>
					</div>
					<dl class="runtime-facts">
						<div class="fact-row">
							<dt>Connection Status</dt>
							<dd class="mono">
								{desktopConnection?.needsReconnect
									? 'Session expired — reconnect required'
									: desktopConnection?.connected
										? 'Connected'
										: 'Not connected'}
							</dd>
						</div>
						<div class="fact-row">
							<dt>Showrunner</dt>
							<dd class="mono">
								{desktopConnection?.showrunnerName ?? desktopConnection?.showrunnerBaseUrl ?? '—'}
							</dd>
						</div>
						<div class="fact-row">
							<dt>Operator Email</dt>
							<dd class="mono">{desktopConnection?.email ?? '—'}</dd>
						</div>
					</dl>
					<div class="card-actions-bar">
						{#if onOpenConnect}
							<button type="button" class="btn-primary" onclick={onOpenConnect}>
								{desktopConnection?.needsReconnect
									? 'Reconnect Showrunner'
									: desktopConnection?.connected
										? 'Switch Showrunner'
										: 'Connect Showrunner'}
							</button>
						{/if}
						{#if onNavigateStation}
							<button
								type="button"
								class="btn-chip"
								onclick={() => onNavigateStation('inbox', { tab: 'downloads' })}
							>
								Open Downloads
							</button>
						{/if}
					</div>
				</section>

				<!-- Broadcast Typography / Custom Font Library -->
				<section class="settings-card" data-oaei-target="settings-branding-fonts">
					<div class="card-header">
						<div>
							<h2 class="card-title">Broadcast fonts library</h2>
							<p class="card-desc">
								Drag and drop custom <code>.ttf</code>, <code>.otf</code>, or <code>.zip</code> font
								packs to use on Brand &amp; Label broadcast overlays. Also accessible directly from
								the
								<strong>Fonts</strong> button on Brand &amp; Label.
							</p>
						</div>
					</div>
					<BrandingFontLibrary />
				</section>

				<!-- OCME Registry & W3C Split Sheets -->
				<section class="settings-card" data-oaei-target="settings-ocme-splits">
					<div class="card-header">
						<div>
							<h2 class="card-title">OCME registry and creator splits</h2>
							<p class="card-desc">
								OCME-bound did:webvh attribution and default split calculation parameters (autosaved
								locally).
							</p>
						</div>
						<div class="inline-card-actions">
							<span class="autosave-pill">
								{saveStatus === 'saving' ? 'Saving…' : 'Autosaved'}
							</span>
							<button type="button" class="btn-chip" onclick={resetDefaults}> Reset Splits </button>
						</div>
					</div>

					<div class="options-list">
						<div class="field-row">
							<label class="field-label" for="registry-domain">OCME Registry Domain</label>
							<input
								id="registry-domain"
								type="text"
								class="settings-input mono"
								bind:value={registryDomain}
								readonly
							/>
						</div>

						<div class="field-row">
							<label class="field-label" for="showrunner-curator-did">Showrunner Curator DID</label>
							<input
								id="showrunner-curator-did"
								type="text"
								class="settings-input mono"
								value={showrunnerIdentity?.status === 'resolved'
									? showrunnerIdentity.identity.did
									: 'Not resolved'}
								title={showrunnerIdentity?.status === 'resolved'
									? showrunnerIdentity.identity.did
									: (showrunnerIdentity?.code ?? 'showrunner_identity_required')}
								readonly
							/>
						</div>

						<div class="field-row">
							<label class="field-label" for="ocme-verified-operator">OCME-Verified Operator</label>
							<input
								id="ocme-verified-operator"
								type="text"
								class="settings-input mono"
								value={showrunnerIdentity?.status === 'resolved'
									? showrunnerIdentity.identity.email
									: 'Identity unavailable'}
								readonly
							/>
						</div>

						<div class="field-row">
							<label class="field-label" for="creator-allocation-mode"
								>Creator Allocation Mode</label
							>
							<select
								id="creator-allocation-mode"
								class="settings-input"
								bind:value={splitMode}
								onchange={() => saveSettings(true)}
							>
								<option value="pro-rata">Pro-rata by airtime</option>
								<option value="equal">Equal shares</option>
							</select>
						</div>

						<div class="field-row">
							<label class="field-label" for="showrunner-reserve-share">
								Showrunner Reserve Share (%)
							</label>
							<div class="range-row">
								<input
									id="showrunner-reserve-share"
									type="range"
									min="0"
									max="30"
									step="1"
									bind:value={curatorReservePercent}
									onchange={() => saveSettings(true)}
								/>
								<span class="range-val mono">{curatorReservePercent}%</span>
							</div>
						</div>
					</div>
				</section>

				<!-- Portable Configuration & Machine Migration -->
				<section
					class="settings-card"
					data-testid="portable-profile-settings-card"
					data-oaei-target="settings-portable-profile"
				>
					<div class="card-header">
						<div>
							<h2 class="card-title">Back up or move Studio</h2>
							<p class="card-desc">
								Export your presets, Autopilot settings, storage topology, Show Compiler lineups
								&amp; transitions, creator attributions, SIGNAL research, and Catalog Intelligence
								dossiers into a single portable file (zero API keys or auth tokens included).
							</p>
						</div>
					</div>

					<div class="options-list">
						<div class="field-row">
							<label class="field-label" for="profile-import-mode">Import Mode</label>
							<select
								id="profile-import-mode"
								class="settings-input"
								bind:value={profileMode}
								disabled={profileBusy}
							>
								<option value="merge">Merge with existing workstation data (recommended)</option>
								<option value="replace"
									>Replace workstation data (automatic pre-import backup)</option
								>
							</select>
						</div>

						<div class="card-actions-bar">
							<button
								type="button"
								class="btn-primary"
								data-testid="export-profile-bundle-btn"
								disabled={profileBusy}
								onclick={() => void exportPortableProfile()}
							>
								{profileBusy ? 'Working…' : 'Export Studio Profile (.json)'}
							</button>
							<button
								type="button"
								class="btn-secondary"
								data-testid="import-profile-bundle-btn"
								disabled={profileBusy}
								onclick={() => profileFileInputEl?.click()}
							>
								Load Studio Profile (.json)…
							</button>
							<input
								bind:this={profileFileInputEl}
								type="file"
								accept="application/json,.json"
								style="display:none"
								onchange={handleProfileFilePicked}
							/>
						</div>

						{#if pendingImportPreview}
							<dl class="runtime-facts">
								<div class="fact-row">
									<dt>Selected Bundle</dt>
									<dd class="mono">{pendingImportName}</dd>
								</div>
								<div class="fact-row">
									<dt>Compilations &amp; Transitions</dt>
									<dd class="mono">{pendingImportPreview.restored.compilations}</dd>
								</div>
								<div class="fact-row">
									<dt>Creator Attributions &amp; Reviews</dt>
									<dd class="mono">
										{pendingImportPreview.restored.creatorAttributions} attributions ·
										{pendingImportPreview.restored.brandingReviews} reviews
									</dd>
								</div>
								<div class="fact-row">
									<dt>Catalog Dossiers &amp; SIGNAL</dt>
									<dd class="mono">
										{pendingImportPreview.restored.catalogIntelligenceItems} catalog ·
										{pendingImportPreview.restored.signalRows} SIGNAL rows
									</dd>
								</div>
								<div class="fact-row">
									<dt>Storage &amp; Presets</dt>
									<dd class="mono">
										{pendingImportPreview.restored.storageLocations} storage ·
										{pendingImportPreview.restored.sources} sources ·
										{pendingImportPreview.restored.autopilot ? 'autopilot' : 'no autopilot'}
									</dd>
								</div>
								{#if pendingImportPreview.restored.storagePathsMissingOnHost.length > 0}
									<div class="fact-row">
										<dt>Volumes to Reconnect</dt>
										<dd class="mono">
											{pendingImportPreview.restored.storagePathsMissingOnHost.join(', ')}
										</dd>
									</div>
								{/if}
							</dl>
							<div class="card-actions-bar">
								<button
									type="button"
									class="btn-primary"
									disabled={profileBusy}
									onclick={() => void confirmImportPortableProfile()}
								>
									Apply &amp; Restore ({profileMode})
								</button>
								<button
									type="button"
									class="btn-secondary"
									disabled={profileBusy}
									onclick={() => {
										pendingImportBundle = null;
										pendingImportPreview = null;
										pendingImportName = '';
									}}
								>
									Cancel
								</button>
							</div>
						{/if}

						{#if profileNotice}
							<p
								class="backend-alert {profileNoticeTone}"
								role={profileNoticeTone === 'error' ? 'alert' : 'status'}
							>
								{profileNotice}
							</p>
						{/if}
					</div>
				</section>
			</div>
		{:else if activeTab === 'automation'}<DirectorAutomation />
		{:else if activeTab === 'storage'}
			<div data-oaei-target="settings-storage">
				<StorageLocationsPanel />
			</div>
		{:else if activeTab === 'providers'}
			<div data-oaei-target="settings-providers">
				<ProviderSettingsPanel {onNavigateStation} />
			</div>
		{:else if activeTab === 'agent'}
			<div class="settings-content-single">
				<!-- Agent OS & Live Streamable HTTP MCP Control Plane -->
				{#if agentOsInfo}
					<section
						class="settings-card"
						data-testid="agent-os-settings-card"
						data-oaei-target="settings-agent-os"
					>
						<div class="card-header">
							<div>
								<h2 class="card-title">Agent connections</h2>
								<p class="card-desc">
									Connect a Co-Drive agent, manage its access and check which tools it can use.
								</p>
							</div>
							<button type="button" class="btn-chip" onclick={() => selectTab('providers')}>
								Manage AI Keychain →
							</button>
						</div>

						<dl class="runtime-facts">
							<div class="fact-row">
								<dt>Live MCP Endpoint</dt>
								<dd class="mono">{agentOsInfo.mcpUrl}</dd>
							</div>
							<div class="fact-row">
								<dt>Unified Studio Tools</dt>
								<dd class="mono">{agentOsInfo.toolCount} registered (OAEI L1/L2/L3)</dd>
							</div>
							<div class="fact-row">
								<dt>Co-Drive Mode</dt>
								<dd class="mono">
									{agentOsInfo.drivingState.drivingMode}
									{agentOsInfo.drivingState.wheelHeldByOperator ? ' · wheel held' : ''}
									{agentOsInfo.drivingState.signalsEnabled ? ' · signals live' : ' · signals off'}
								</dd>
							</div>
							<div class="fact-row">
								<dt>Loopback Bearer Token</dt>
								<dd class="mono">{agentOsInfo.tokenPreview}</dd>
							</div>
							<div class="fact-row">
								<dt>Active Agents</dt>
								<dd class="mono">
									{#if agentOsInfo.agents.length > 0}
										{agentOsInfo.agents.map((a) => `${a.label} (${a.status})`).join(', ')}
									{:else}
										Internal Director ready · awaiting external MCP client
									{/if}
								</dd>
							</div>
						</dl>

						<div class="card-actions-bar">
							{#if onOpenConnectAgent}
								<button
									type="button"
									class="btn-chip"
									data-testid="settings-connect-agent-btn"
									onclick={() => onOpenConnectAgent('agents')}
								>
									1-Click Connect Agent (OAuth 2.1)
								</button>
								<button type="button" class="btn-chip" onclick={() => onOpenConnectAgent('brain')}>
									Choose AI provider or test Nexartis AI Gateway
								</button>
							{/if}
							<button
								type="button"
								class="btn-chip"
								data-testid="copy-mcp-config-btn"
								data-oaei-target="settings-mcp-config-btn"
								onclick={copyMcpClientConfig}
							>
								Copy MCP Client Config JSON
							</button>
							<button type="button" class="btn-chip" onclick={copyMcpUrl}>
								Copy Endpoint URL
							</button>
							<button type="button" class="btn-chip" onclick={() => void probeAgentOs()}>
								Refresh Status
							</button>
						</div>

						{#if agentBackend}
							<div
								class="options-list"
								data-testid="settings-agent-backend"
								data-oaei-target="settings-agent-backend"
							>
								<div class="field-row">
									<label class="field-label" for="settings-agent-provider">
										In-App Co-Drive LLM Backend
									</label>
									<select
										id="settings-agent-provider"
										class="settings-input"
										data-testid="settings-agent-provider"
										bind:value={backendProviderDraft}
										onchange={() => {
											backendApiKeyDraft = '';
											backendStatusText = '';
										}}
									>
										<option value="nexartis">Nexartis AI Gateway (Default)</option>
										<option value="gemini">Google Gemini (Direct REST + Tool Calling)</option>
										<option value="openrouter">OpenRouter (Multi-Model Tool Calling)</option>
										<option value="local">Local Director (Instant Rule Commands)</option>
										<option value="external">External MCP Only (/api/mcp)</option>
									</select>
								</div>

								{#if backendProviderDraft === 'gemini'}
									<div class="field-row">
										<label class="field-label" for="settings-gemini-model"
											>Google Gemini Model</label
										>
										<select
											id="settings-gemini-model"
											class="settings-input mono"
											bind:value={backendGeminiModelDraft}
										>
											{#each agentBackend.geminiModels as m (m.id)}
												<option value={m.id}>{m.label} — {m.note}</option>
											{/each}
										</select>
									</div>
									<div class="field-row">
										<label class="field-label" for="settings-gemini-key">
											Gemini API Key ({agentBackend.hasGeminiKey
												? `${agentBackend.geminiKeySource}: ${agentBackend.geminiKeyPreview}`
												: 'not configured'})
										</label>
										<input
											id="settings-gemini-key"
											type="password"
											class="settings-input mono"
											placeholder={agentBackend.hasGeminiKey
												? 'Paste a new key to replace stored key…'
												: 'AIza…'}
											bind:value={backendApiKeyDraft}
											autocomplete="off"
										/>
									</div>
								{:else if backendProviderDraft === 'openrouter'}
									<div class="field-row">
										<label class="field-label" for="settings-openrouter-model">
											OpenRouter Model ID
										</label>
										<input
											id="settings-openrouter-model"
											type="text"
											list="settings-openrouter-models"
											class="settings-input mono"
											bind:value={backendOpenrouterModelDraft}
											placeholder="google/gemini-2.5-flash"
										/>
										<datalist id="settings-openrouter-models">
											{#each agentBackend.openrouterModels as m (m.id)}
												<option value={m.id}>{m.label}</option>
											{/each}
										</datalist>
									</div>
									<div class="field-row">
										<label class="field-label" for="settings-openrouter-key">
											OpenRouter API Key ({agentBackend.hasOpenrouterKey
												? `${agentBackend.openrouterKeySource}: ${agentBackend.openrouterKeyPreview}`
												: 'not configured'})
										</label>
										<input
											id="settings-openrouter-key"
											type="password"
											class="settings-input mono"
											placeholder={agentBackend.hasOpenrouterKey
												? 'Paste a new key to replace stored key…'
												: 'sk-or-v1-…'}
											bind:value={backendApiKeyDraft}
											autocomplete="off"
										/>
									</div>
								{/if}

								<div class="card-actions-bar">
									<button
										type="button"
										class="btn-primary"
										disabled={backendBusy}
										onclick={() => void saveAgentBackendSettings(false)}
									>
										{backendBusy ? 'Working…' : 'Save Agent Backend'}
									</button>
									<button
										type="button"
										class="btn-secondary"
										disabled={backendBusy || backendProviderDraft !== agentBackend.provider}
										onclick={() => void testAgentBackendSettings()}
									>
										Test Connection
									</button>
									{#if (backendProviderDraft === 'gemini' && agentBackend.geminiKeySource === 'stored') || (backendProviderDraft === 'openrouter' && agentBackend.openrouterKeySource === 'stored')}
										{#if confirmClearBackendKey}
											<button
												type="button"
												class="btn-danger"
												disabled={backendBusy}
												onclick={() => void saveAgentBackendSettings(true)}
											>
												Confirm Clear Key
											</button>
											<button
												type="button"
												class="btn-secondary"
												disabled={backendBusy}
												onclick={() => (confirmClearBackendKey = false)}
											>
												Cancel
											</button>
										{:else}
											<button
												type="button"
												class="btn-danger"
												disabled={backendBusy}
												onclick={() => (confirmClearBackendKey = true)}
											>
												Clear Stored Key
											</button>
										{/if}
									{/if}
								</div>

								{#if backendStatusText}
									<p
										class="backend-alert {backendStatusTone}"
										role={backendStatusTone === 'error' ? 'alert' : 'status'}
									>
										{backendStatusText}
									</p>
								{:else if agentBackend.statusNote}
									<p class="checked-at" role="status">{agentBackend.statusNote}</p>
								{/if}
							</div>
						{/if}
					</section>
					{#if selfDevInfo}
						<section
							class="settings-card"
							data-testid="self-dev-settings-card"
							data-oaei-target="settings-self-dev"
						>
							<div class="card-header">
								<div>
									<h2 class="card-title">Desktop updates with Co-Drive</h2>
									<p class="card-desc">
										Co-Drive can inspect the source and test updates in an isolated workspace.
										Installation and pull requests require operator approval.
									</p>
								</div>
							</div>

							<dl class="runtime-facts">
								<div class="fact-row">
									<dt>Studio Source Branch</dt>
									<dd class="mono">
										{selfDevInfo.activeBranch} @ {selfDevInfo.headShort}{selfDevInfo.dirtyFileCount >
										0
											? ` · ${selfDevInfo.dirtyFileCount} local change${selfDevInfo.dirtyFileCount === 1 ? '' : 's'}`
											: ' · clean'}
									</dd>
								</div>
								<div class="fact-row">
									<dt>GitHub PR Delivery</dt>
									<dd class="mono">
										{selfDevInfo.ghAuthenticated
											? 'Authenticated (operator_confirm gated)'
											: 'Sign in via gh auth login to enable PRs'}
									</dd>
								</div>
								<div class="fact-row">
									<dt>Signed Desktop Updater</dt>
									<dd class="mono">
										{selfDevInfo.signingReady
											? 'Ready (detached handoff + health-probe rollback)'
											: 'Signing workspace root not detected'}
									</dd>
								</div>
								<div class="fact-row">
									<dt>Isolated Worktrees</dt>
									<dd class="mono">
										{#if selfDevInfo.worktrees.length > 0}
											{selfDevInfo.worktrees
												.map(
													(w) =>
														`${w.branch} (${w.head}${w.verified ? ', verified' : ', unverified'})`
												)
												.join(', ')}
										{:else}
											None active (created on demand under codrive/&lt;slug&gt;)
										{/if}
									</dd>
								</div>
								{#if Object.keys(selfDevInfo.pullRequests).length > 0}
									<div class="fact-row">
										<dt>Co-Drive Pull Requests</dt>
										<dd class="mono">
											{#each Object.entries(selfDevInfo.pullRequests) as [slug, pr] (slug)}
												<div>
													<a href={pr.url} target="_blank" rel="noopener noreferrer">
														{slug}{pr.number ? ` (#${pr.number})` : ''}
													</a>
												</div>
											{/each}
										</dd>
									</div>
								{/if}
								{#if selfDevInfo.installStatus}
									<div class="fact-row">
										<dt>Last Self-Update Handoff</dt>
										<dd class="mono">
											{selfDevInfo.installStatus.mode} · {selfDevInfo.installStatus.phase}
											{#if selfDevInfo.installStatus.branch}
												· {selfDevInfo.installStatus.branch}
											{/if}
											{#if selfDevInfo.installStatus.error}
												· {selfDevInfo.installStatus.error}
											{/if}
										</dd>
									</div>
								{/if}
							</dl>

							<div class="card-actions-bar">
								{#if onOpenCodrive}
									<button
										type="button"
										class="btn-chip"
										onclick={() =>
											onOpenCodrive?.(
												'Inspect the Studio codebase with studio_dev_status and propose one high-impact improvement we can verify in an isolated codrive worktree.'
											)}
									>
										Ask Co-Drive to Audit &amp; Improve App
									</button>
								{/if}
								<button type="button" class="btn-chip" onclick={() => void probeAgentOs()}>
									Refresh Self-Dev Status
								</button>
							</div>
						</section>
					{/if}
				{:else}
					<section class="settings-card">
						<p class="card-desc">Agent OS MCP status is loading or unavailable on this host.</p>
					</section>
				{/if}
			</div>
		{:else if activeTab === 'runtime'}
			<div class="settings-content-single">
				<section class="settings-card" data-oaei-target="settings-runtime">
					<div class="card-header">
						<div>
							<h2 class="card-title">Desktop and media capabilities</h2>
							<p class="card-desc">
								Live probed capabilities for this workstation (macOS &amp; Linux).
							</p>
						</div>
					</div>

					<dl class="runtime-facts">
						<div class="fact-row">
							<dt>Platform</dt>
							<dd class="mono">
								{#if hostCapabilities}
									{hostCapabilities.platform}{hostCapabilities.arch
										? ` (${hostCapabilities.arch})`
										: ''}
								{:else}
									Checking…
								{/if}
							</dd>
						</div>
						<div class="fact-row">
							<dt>Video Encoder</dt>
							<dd class="mono">{hostCapabilities?.hardwareAcceleration ?? 'Checking…'}</dd>
						</div>
						<div class="fact-row">
							<dt>FFmpeg Text Overlays (drawtext)</dt>
							<dd class="mono">
								{#if hostCapabilities?.ffmpegDrawtext === true}
									Available
								{:else if hostCapabilities?.ffmpegDrawtext === false}
									Missing — install ffmpeg with libfreetype
								{:else}
									Checking…
								{/if}
							</dd>
						</div>
						<div class="fact-row">
							<dt>FFmpeg Binary</dt>
							<dd class="mono">{hostCapabilities?.ffmpegPath ?? 'ffmpeg'}</dd>
						</div>
						<div class="fact-row">
							<dt>Protocol Schemes</dt>
							<dd class="mono">showrunner:// · aimvs://</dd>
						</div>
						<div class="fact-row">
							<dt>Preference Store</dt>
							<dd class="mono">
								{hydrated ? (preferencesReadBack ? 'Saved locally' : 'Defaults') : 'Loading…'}
							</dd>
						</div>
					</dl>

					{#if hostCheckedAt}
						<p class="checked-at">Last probed: {new Date(hostCheckedAt).toLocaleString()}</p>
					{/if}

					<div class="card-actions-bar">
						<button type="button" class="btn-chip" onclick={copyProtocolLink}>
							Copy <code>showrunner://downloads</code>
						</button>
						{#if onNavigateStation}
							<button
								type="button"
								class="btn-chip"
								onclick={() => onNavigateStation('inbox', { tab: 'downloads' })}
							>
								Open Downloads
							</button>
							<button type="button" class="btn-chip" onclick={() => onNavigateStation('branding')}>
								Open Brand &amp; Label
							</button>
						{/if}
					</div>
				</section>
			</div>
		{/if}
	</div>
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

	.settings-shell {
		display: flex;
		flex-direction: column;
		flex: 1;
		height: 100%;
		min-height: 0;
		overflow: hidden;
		background: var(--color-surface-bg);
	}

	.settings-viewport {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		background: var(--color-surface-bg);
		color: var(--color-text-secondary);
		padding: var(--space-5) var(--space-6);
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
	}

	.settings-content-single {
		max-width: 880px;
		width: 100%;
	}

	.inline-card-actions {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		flex-shrink: 0;
	}

	.autosave-pill {
		padding: 2px 8px;
		border-radius: var(--radius-full);
		background: var(--color-status-ok-soft);
		border: 1px solid var(--color-status-ok-border);
		color: var(--color-status-ok);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
	}

	.settings-header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-4);
		flex-wrap: wrap;
		padding-bottom: var(--space-5);
		border-bottom: 1px solid var(--color-border-subtle);
	}

	.brand-tag-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		margin-bottom: var(--space-1);
	}

	.brand-eyebrow {
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
		color: var(--color-accent-interactive);
	}

	.prefs-error {
		margin: 0;
		padding: var(--space-3) var(--space-4);
		border: 1px solid var(--color-status-danger-border);
		border-radius: var(--radius-md);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
		font-size: var(--text-sm);
	}

	.settings-title {
		font-size: var(--text-xl);
		font-weight: var(--weight-bold);
		color: var(--color-text-primary);
		margin: 0 0 var(--space-1);
	}

	.settings-sub {
		font-size: var(--text-sm);
		color: var(--color-text-muted);
		margin: 0;
		max-width: 720px;
	}

	.settings-header-actions {
		display: flex;
		gap: var(--space-2);
	}

	.btn-primary {
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		border: 1px solid var(--color-accent-interactive);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		font-weight: var(--weight-bold);
		padding: var(--space-2) var(--space-4);
		cursor: pointer;
		transition:
			filter var(--duration-fast) var(--ease-standard),
			opacity var(--duration-fast) var(--ease-standard);
	}

	.btn-primary:hover:not(:disabled) {
		filter: brightness(1.08);
	}

	.btn-secondary {
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		padding: var(--space-2) var(--space-3);
		cursor: pointer;
		transition:
			background var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard);
	}

	.btn-secondary:hover:not(:disabled) {
		background: var(--color-surface-overlay);
		border-color: var(--color-border-glass-strong);
		color: var(--color-text-primary);
	}

	.btn-danger {
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
		border: 1px solid var(--color-status-danger-border);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		padding: var(--space-2) var(--space-3);
		cursor: pointer;
		transition: filter var(--duration-fast) var(--ease-standard);
	}

	.btn-danger:hover:not(:disabled) {
		filter: brightness(1.12);
	}

	.btn-primary:disabled,
	.btn-secondary:disabled,
	.btn-danger:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.backend-alert {
		margin: 0;
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
		color: var(--color-text-secondary);
	}

	.backend-alert.ok {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}

	.backend-alert.error {
		border-color: var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}

	.settings-content-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr));
		gap: var(--space-5);
	}

	.settings-card {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		padding: var(--space-5);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-xl);
		background: var(--color-surface-card);
	}

	.card-header {
		display: flex;
		align-items: flex-start;
		gap: var(--space-3);
	}

	.card-title {
		margin: 0;
		font-size: var(--text-md);
		font-weight: var(--weight-bold);
		color: var(--color-text-primary);
	}

	.card-desc {
		margin: var(--space-1) 0 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}

	.runtime-facts {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin: 0;
		padding: var(--space-3);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-sunken);
	}

	.fact-row {
		display: flex;
		justify-content: space-between;
		gap: var(--space-3);
		font-size: var(--text-xs);
	}

	.fact-row dt {
		color: var(--color-text-muted);
	}

	.fact-row dd {
		margin: 0;
		color: var(--color-text-primary);
		text-align: right;
		overflow-wrap: anywhere;
	}

	.checked-at {
		margin: 0;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}

	.card-actions-bar {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}

	.btn-chip {
		padding: 6px 10px;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		cursor: pointer;
	}

	.btn-chip:hover {
		color: var(--color-text-primary);
	}

	.options-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.field-row {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.field-label {
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		color: var(--color-text-secondary);
	}

	.settings-input {
		min-height: 38px;
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
	}

	.settings-input[readonly] {
		background: var(--color-surface-sunken);
		border-color: var(--color-border-subtle);
		color: var(--color-text-secondary);
		cursor: default;
	}

	.range-row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}

	.range-row input {
		flex: 1;
		accent-color: var(--color-accent-interactive);
	}

	.range-val {
		min-width: 3rem;
		text-align: right;
		color: var(--color-text-primary);
		font-size: var(--text-xs);
		font-weight: var(--weight-bold);
	}

	.mono {
		font-family: var(--font-mono);
	}
</style>
