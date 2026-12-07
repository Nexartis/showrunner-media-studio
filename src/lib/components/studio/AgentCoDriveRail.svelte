<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<!-- Copyright (c) 2026 Nexartis, LLC. All rights reserved. -->
<script lang="ts">
	import { onDestroy, tick } from 'svelte';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import type {
		AgentChatEntry,
		AgentOsHubSnapshot,
		AgentPromptCard,
		AgentTurnState,
		DrivingMode
	} from '$lib/server/agent-os/types';
	import type {
		AgentBackendPatch,
		AgentBackendProvider,
		AgentBackendPublicView
	} from '$lib/server/agent-os/agent-backend';

	interface Props {
		open: boolean;
		snapshot: AgentOsHubSnapshot | null;
		backend?: AgentBackendPublicView | null;
		prefillPrompt?: { text: string; seq: number } | null;
		turnState?: AgentTurnState | null;
		onClose: () => void;
		onSendMessage: (text: string, signal?: AbortSignal) => Promise<void>;
		onRespondPrompt: (promptId: string, optionId: string) => Promise<void>;
		onSetMode: (mode: DrivingMode) => Promise<void>;
		onTakeWheel: () => Promise<void>;
		onResumeAgent: () => Promise<void>;
		onToggleSignals: (enabled: boolean) => Promise<void>;
		onAbortTurn?: () => Promise<void>;
		onClearThread?: () => Promise<void>;
		onSaveBackend?: (patch: AgentBackendPatch) => Promise<AgentBackendPublicView>;
		onTestBackend?: () => Promise<{ ok: boolean; latencyMs: number; replyPreview?: string; error?: string }>;
		onOpenConnectAgent?: (tab?: 'agents' | 'brain', focusProvider?: string | null) => void;
		onBackendChanged?: (next: AgentBackendPublicView) => void;
	}

	let {
		open,
		snapshot,
		backend = null,
		prefillPrompt = null,
		turnState = null,
		onClose,
		onSendMessage,
		onRespondPrompt,
		onSetMode,
		onTakeWheel,
		onResumeAgent,
		onToggleSignals,
		onAbortTurn,
		onClearThread,
		onSaveBackend,
		onTestBackend,
		onOpenConnectAgent,
		onBackendChanged
	}: Props = $props();

	type OaeiDepth = 'L1' | 'L2' | 'L3';
	type StationKey = 'inbox' | 'branding' | 'compiler' | 'master' | 'signal' | 'settings';

	interface QuickAction {
		label: string;
		text: string;
	}

	const STATION_DISPLAY_NAME: Record<StationKey, string> = {
		inbox: 'Inbox & Sync',
		branding: 'Brand & Label',
		compiler: 'Show Compiler',
		master: 'Master & Deliver',
		signal: 'SIGNAL',
		settings: 'Settings'
	};

	const STATION_CONFIG: Record<StationKey, { placeholder: string; actions: QuickAction[] }> = {
		inbox: {
			placeholder: 'Poll Showrunner, check downloads, or triage inbox…',
			actions: [
				{ label: 'Poll Showrunner', text: 'Poll Showrunner' },
				{ label: 'Check downloads', text: 'Check downloads' },
				{ label: 'Missing handles', text: 'Check missing handles' },
				{ label: 'Open Brand & Label', text: 'Open Brand & Label' }
			]
		},
		branding: {
			placeholder: 'Check outro, research handle, run QC, or re-brand…',
			actions: [
				{ label: 'Check outro', text: 'Check outro' },
				{ label: 'Run QC', text: 'Run QC' },
				{ label: 'Find handle', text: 'Research creator handle for this clip' },
				{ label: 'Re-brand clip', text: 'Re-brand this clip' }
			]
		},
		compiler: {
			placeholder: 'Draft a V4 show, analyze flow, or control playback…',
			actions: [
				{ label: 'Draft V4 from concept', text: 'Draft a V4 show from concept' },
				{ label: 'Analyze show flow', text: 'Analyze show flow and pacing' },
				{ label: 'Suggest transitions', text: 'Suggest transitions for this show' },
				{ label: 'What do you see?', text: 'What do you see?' }
			]
		},
		master: {
			placeholder: 'Check broadcast readiness, HLS status, or jump stations…',
			actions: [
				{ label: 'Broadcast status', text: 'Check broadcast readiness and HLS status' },
				{ label: 'Night overview', text: 'Show night overview' },
				{ label: 'Open Compiler', text: 'Open Show Compiler' },
				{ label: 'Open SIGNAL', text: 'Open SIGNAL' }
			]
		},
		signal: {
			placeholder: 'Research cast, inspect ontology, sync handles, or open Flipper…',
			actions: [
				{ label: 'SIGNAL overview', text: 'Inspect SIGNAL overview' },
				{ label: 'Entity ontology', text: 'Inspect SIGNAL entity ontology' },
				{ label: 'Sync handles → Brand', text: 'Sync verified SIGNAL handles to Brand Review' },
				{ label: 'Open Flipper', text: 'Open SIGNAL Flipper' }
			]
		},
		settings: {
			placeholder: 'Inspect system health, MCP status, or switch stations…',
			actions: [
				{ label: 'System health', text: 'Inspect system health and MCP status' },
				{ label: 'Poll Showrunner', text: 'Poll Showrunner' },
				{ label: 'Missing handles', text: 'Check missing handles' },
				{ label: 'Open Compiler', text: 'Open Show Compiler' }
			]
		}
	};

	let depth = $state<OaeiDepth>('L1');
	let draft = $state('');
	let sending = $state(false);
	let sendError = $state('');
	let busyPromptId = $state('');
	let promptErrors = $state<Record<string, string>>({});
	let feedEl = $state<HTMLElement | null>(null);
	let composerInputEl = $state<HTMLInputElement | null>(null);
	let activeAbortController: AbortController | null = null;

	// Two-step inline Clear Thread state (zero window.confirm)
	let clearConfirmArmed = $state(false);
	let clearingThread = $state(false);
	let clearConfirmTimer: ReturnType<typeof setTimeout> | null = null;

	// Inline Agent Backend configurator & 1-click onboarding state
	let backendPanelOpen = $state(false);
	let providerDraft = $state<AgentBackendProvider>('local');
	let geminiModelDraft = $state('gemini-2.5-flash');
	let openrouterModelDraft = $state('google/gemini-2.5-flash');
	let apiKeyDraft = $state('');
	let backendSaving = $state(false);
	let backendTesting = $state(false);
	let backendFeedback = $state<{ tone: 'ok' | 'err'; text: string } | null>(null);
	let quickConnectBusy = $state<string | null>(null);
	let quickConnectNotice = $state<{ tone: 'ok' | 'err' | 'info'; text: string } | null>(null);
	let quickOAuthPollTimer: ReturnType<typeof setInterval> | null = null;

	function stopQuickOAuthPoll(): void {
		if (quickOAuthPollTimer) {
			clearInterval(quickOAuthPollTimer);
			quickOAuthPollTimer = null;
		}
	}

	onDestroy(() => {
		stopQuickOAuthPoll();
		if (clearConfirmTimer) {
			clearTimeout(clearConfirmTimer);
			clearConfirmTimer = null;
		}
		if (activeAbortController) {
			activeAbortController.abort();
			activeAbortController = null;
		}
	});

	async function startQuickOpenRouterOAuth(): Promise<void> {
		if (quickConnectBusy) return;
		quickConnectBusy = 'openrouter-oauth';
		quickConnectNotice = null;
		try {
			const prevUpdated = backend?.updatedAt ?? '';
			const res = await fetch('/api/local/agent-os/connectors', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'start_openrouter_oauth', openInBrowser: true })
			});
			const data = (await res.json().catch(() => null)) as {
				ok?: boolean;
				authUrl?: string;
				openedInBrowser?: boolean;
				error?: string;
			} | null;
			if (!res.ok || !data?.ok || !data.authUrl) {
				quickConnectNotice = {
					tone: 'err',
					text: data?.error || 'Could not start OpenRouter sign-in. Try Connect AI to pick another option.'
				};
				return;
			}
			if (!data.openedInBrowser) {
				window.open(data.authUrl, '_blank');
			}
			quickConnectNotice = {
				tone: 'info',
				text: 'Finish approving in your browser — Co-Drive will connect automatically.'
			};
			stopQuickOAuthPoll();
			let ticks = 0;
			quickOAuthPollTimer = setInterval(async () => {
				ticks += 1;
				if (ticks > 150) {
					stopQuickOAuthPoll();
					quickConnectNotice = {
						tone: 'info',
						text: 'Still waiting for browser sign-in. Click Sign in with OpenRouter to try again.'
					};
					return;
				}
				try {
					const probe = await fetch('/api/local/agent-os/connectors', {
						headers: { accept: 'application/json' }
					});
					const body = (await probe.json().catch(() => null)) as {
						ok?: boolean;
						backend?: AgentBackendPublicView;
					} | null;
					if (
						body?.ok &&
						body.backend &&
						body.backend.provider === 'openrouter' &&
						body.backend.ready &&
						body.backend.updatedAt !== prevUpdated
					) {
						stopQuickOAuthPoll();
						onBackendChanged?.(body.backend);
						quickConnectNotice = {
							tone: 'ok',
							text: 'Connected to OpenRouter — ready to co-drive!'
						};
					}
				} catch {
					// Keep polling calmly
				}
			}, 2000);
		} catch {
			quickConnectNotice = {
				tone: 'err',
				text: 'Could not reach the local studio server. Please try again.'
			};
		} finally {
			quickConnectBusy = null;
		}
	}

	async function quickInstallDesktopAgent(connectorId: string, label: string): Promise<void> {
		if (quickConnectBusy) return;
		quickConnectBusy = connectorId;
		quickConnectNotice = null;
		try {
			const res = await fetch('/api/local/agent-os/connectors', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'install_connector', connectorId })
			});
			const data = (await res.json().catch(() => null)) as {
				ok?: boolean;
				connectorName?: string;
				restartHint?: string;
				error?: string;
			} | null;
			if (!res.ok || !data?.ok) {
				// Fall back smoothly to the full Connect modal so the user can see guided setup steps
				onOpenConnectAgent?.('agents');
				return;
			}
			quickConnectNotice = {
				tone: 'ok',
				text: `Connected ${data.connectorName ?? label}! ${data.restartHint ?? 'Open it to start co-driving.'}`
			};
		} catch {
			onOpenConnectAgent?.('agents');
		} finally {
			quickConnectBusy = null;
		}
	}

	$effect(() => {
		if (backend && !backendSaving) {
			providerDraft = backend.provider;
			geminiModelDraft = backend.geminiModel;
			openrouterModelDraft = backend.openrouterModel;
		}
	});

	const backendBadgeLabel = $derived.by(() => {
		if (!backend) return 'Backend';
		if (backend.provider === 'gemini') {
			return backend.ready ? `Gemini · ${backend.geminiModel.replace('gemini-', '')}` : 'Gemini (no key)';
		}
		if (backend.provider === 'openrouter') {
			const short = backend.openrouterModel.split('/').pop() || backend.openrouterModel;
			return backend.ready ? `OR · ${short}` : 'OpenRouter (no key)';
		}
		if (backend.provider === 'anthropic') {
			return backend.ready ? `Claude · ${backend.anthropicModel.replace('claude-', '').slice(0, 14)}` : 'Claude (no key)';
		}
		if (backend.provider === 'openai') {
			return backend.ready ? `OpenAI · ${backend.openaiModel}` : 'OpenAI (no key)';
		}
		if (backend.provider === 'fireworks') {
			const short = backend.fireworksModel.split('/').pop() || backend.fireworksModel;
			return backend.ready ? `Fireworks · ${short.slice(0, 16)}` : 'Fireworks (no key)';
		}
		if (backend.provider === 'xai') {
			return backend.ready ? `Grok · ${backend.xaiModel}` : 'xAI (no key)';
		}
		if (backend.provider === 'groq') {
			const short = backend.groqModel.split('/').pop() || backend.groqModel;
			return backend.ready ? `Groq · ${short.slice(0, 16)}` : 'Groq (no key)';
		}
		if (backend.provider === 'mistral') {
			return backend.ready ? `Mistral · ${backend.mistralModel.replace('-latest', '')}` : 'Mistral (no key)';
		}
		if (backend.provider === 'deepseek') {
			return backend.ready ? `DeepSeek · ${backend.deepseekModel}` : 'DeepSeek (no key)';
		}
		if (backend.provider === 'ollama') {
			return `Ollama · ${backend.ollamaModel}`;
		}
		if (backend.provider === 'external') return 'External MCP';
		return 'Local Director';
	});

	const isLlmBrainActive = $derived(
		Boolean(
			backend &&
				backend.provider !== 'local' &&
				backend.provider !== 'external' &&
				backend.ready
		)
	);

	const drivingMode = $derived<DrivingMode>(snapshot?.drivingMode ?? 'codrive');
	const wheelHeld = $derived(Boolean(snapshot?.wheelHeldByOperator));
	const signalsEnabled = $derived(snapshot?.signalsEnabled ?? true);
	const agents = $derived(snapshot?.agents ?? []);
	const externalAgents = $derived(agents.filter((a) => a.transport !== 'internal-director'));
	const isAiConnected = $derived(isLlmBrainActive || externalAgents.length > 0);
	const anyDriving = $derived(agents.some((a) => a.status === 'driving'));
	const activeAgent = $derived(
		agents.find((a) => a.status === 'thinking' || a.status === 'driving') ?? null
	);
	const showActiveTurnBanner = $derived(
		sending || Boolean(turnState?.active) || Boolean(activeAgent)
	);
	const activeBannerAgentLabel = $derived(
		turnState?.agentLabel ||
			activeAgent?.label ||
			(isLlmBrainActive ? backendBadgeLabel : 'Director')
	);
	const activeBannerStatusText = $derived(
		turnState?.statusText || activeAgent?.currentAction || 'Thinking & running tools…'
	);
	const activeStepBadge = $derived.by(() => {
		if (!turnState || turnState.stepIndex <= 0) return '';
		return turnState.maxSteps
			? `Step ${turnState.stepIndex}/${turnState.maxSteps}`
			: `Step ${turnState.stepIndex}`;
	});
	const recentTurnSteps = $derived((turnState?.steps ?? []).slice(-3));
	const pendingPrompts = $derived<AgentPromptCard[]>(snapshot?.pendingPrompts ?? []);
	const chatEntries = $derived<AgentChatEntry[]>(snapshot?.recentChat ?? []);
	const telemetry = $derived(snapshot?.telemetry ?? null);

	const activeStationKey = $derived.by<StationKey>(() => {
		const raw = telemetry?.station ?? 'compiler';
		if (raw in STATION_CONFIG) return raw as StationKey;
		return 'compiler';
	});
	const QUICK_ACTIONS = $derived(STATION_CONFIG[activeStationKey].actions);
	const composerPlaceholder = $derived(STATION_CONFIG[activeStationKey].placeholder);

	const agentDotStatusLabel = $derived(
		anyDriving
			? 'Co-Drive is working in the studio'
			: showActiveTurnBanner
				? 'Co-Drive is thinking'
				: isAiConnected
					? 'AI assistant connected'
					: 'Not connected — choose an AI assistant'
	);

	async function scrollBottom(): Promise<void> {
		await tick();
		if (feedEl) feedEl.scrollTop = feedEl.scrollHeight;
	}

	async function focusComposerAtEnd(): Promise<void> {
		await tick();
		if (!composerInputEl) return;
		composerInputEl.focus();
		const len = composerInputEl.value.length;
		composerInputEl.setSelectionRange(len, len);
	}

	$effect(() => {
		if (open && chatEntries.length > 0) {
			void scrollBottom();
		}
	});

	let prevOpen = false;
	$effect(() => {
		if (open && !prevOpen) {
			void focusComposerAtEnd();
		}
		prevOpen = open;
	});

	let lastPrefillSeq = 0;
	$effect(() => {
		const next = prefillPrompt;
		if (!next || next.seq <= lastPrefillSeq) return;
		lastPrefillSeq = next.seq;
		draft = next.text;
		if (open) {
			void focusComposerAtEnd();
		}
	});

	function isAbortError(cause: unknown): boolean {
		return Boolean(cause && typeof cause === 'object' && (cause as { name?: string }).name === 'AbortError');
	}

	async function submit(customText?: string): Promise<void> {
		const text = (customText ?? draft).trim();
		if (!text || sending) return;
		const ctrl = new AbortController();
		activeAbortController = ctrl;
		sending = true;
		sendError = '';
		if (!customText) draft = '';
		try {
			await onSendMessage(text, ctrl.signal);
			await scrollBottom();
		} catch (cause) {
			if (ctrl.signal.aborted || isAbortError(cause)) {
				// Clean cancellation: suppress red error banner and keep draft cleared.
			} else {
				sendError = cause instanceof Error ? cause.message : 'Could not deliver Co-Drive message.';
				if (!customText) draft = text;
			}
		} finally {
			if (activeAbortController === ctrl) {
				activeAbortController = null;
			}
			sending = false;
		}
	}

	$effect(() => {
		if (!open || !backendPanelOpen || typeof window === 'undefined') return;
		const onWindowKeydown = (e: KeyboardEvent) => {
			if (e.key !== 'Escape' || e.defaultPrevented) return;
			if (document.querySelector('dialog[open], [role="dialog"], [aria-modal="true"]')) return;
			e.preventDefault();
			e.stopPropagation();
			backendPanelOpen = false;
		};
		window.addEventListener('keydown', onWindowKeydown, { capture: true });
		return () => {
			window.removeEventListener('keydown', onWindowKeydown, { capture: true });
		};
	});

	async function abortActiveTurn(): Promise<void> {
		if (activeAbortController) {
			activeAbortController.abort();
			activeAbortController = null;
		}
		if (!onAbortTurn) return;
		try {
			await onAbortTurn();
		} catch (cause) {
			sendError = cause instanceof Error ? cause.message : 'Failed to stop active Co-Drive turn.';
		}
	}

	function resetClearConfirm(): void {
		if (clearConfirmTimer) {
			clearTimeout(clearConfirmTimer);
			clearConfirmTimer = null;
		}
		clearConfirmArmed = false;
	}

	async function handleClearClick(): Promise<void> {
		if (chatEntries.length === 0 || sending || clearingThread) return;
		if (!clearConfirmArmed) {
			clearConfirmArmed = true;
			if (clearConfirmTimer) clearTimeout(clearConfirmTimer);
			clearConfirmTimer = setTimeout(() => {
				clearConfirmArmed = false;
				clearConfirmTimer = null;
			}, 3000);
			return;
		}
		resetClearConfirm();
		clearingThread = true;
		sendError = '';
		try {
			await onClearThread?.();
		} catch (cause) {
			sendError = cause instanceof Error ? cause.message : 'Failed to clear Co-Drive thread.';
		} finally {
			clearingThread = false;
		}
	}

	function handleRailKeydown(e: KeyboardEvent): void {
		if (e.key !== 'Escape') return;
		if (backendPanelOpen) {
			e.preventDefault();
			e.stopPropagation();
			backendPanelOpen = false;
			return;
		}
		if (composerInputEl && document.activeElement === composerInputEl) {
			e.preventDefault();
			e.stopPropagation();
			composerInputEl.blur();
		}
	}

	async function saveBackendConfig(clearKey = false): Promise<void> {
		if (!onSaveBackend || backendSaving) return;
		backendSaving = true;
		backendFeedback = null;
		try {
			const patch: AgentBackendPatch = {
				provider: providerDraft,
				geminiModel: geminiModelDraft,
				openrouterModel: openrouterModelDraft
			};
			if (providerDraft === 'gemini') {
				if (clearKey) patch.clearGeminiApiKey = true;
				else if (apiKeyDraft.trim()) patch.geminiApiKey = apiKeyDraft.trim();
			} else if (providerDraft === 'openrouter') {
				if (clearKey) patch.clearOpenrouterApiKey = true;
				else if (apiKeyDraft.trim()) patch.openrouterApiKey = apiKeyDraft.trim();
			}
			const updated = await onSaveBackend(patch);
			apiKeyDraft = '';
			backendFeedback = {
				tone: updated.ready ? 'ok' : 'err',
				text: updated.statusNote
			};
		} catch (cause) {
			backendFeedback = {
				tone: 'err',
				text: cause instanceof Error ? cause.message : 'Failed to save agent backend.'
			};
		} finally {
			backendSaving = false;
		}
	}

	async function runBackendTest(): Promise<void> {
		if (!onTestBackend || backendTesting) return;
		backendTesting = true;
		backendFeedback = null;
		try {
			const res = await onTestBackend();
			backendFeedback = res.ok
				? {
						tone: 'ok',
						text: `Verified (${res.latencyMs}ms): ${res.replyPreview ?? 'OK'}`
					}
				: {
						tone: 'err',
						text: res.error || 'Connection test failed.'
					};
		} catch (cause) {
			backendFeedback = {
				tone: 'err',
				text: cause instanceof Error ? cause.message : 'Connection test failed.'
			};
		} finally {
			backendTesting = false;
		}
	}

	async function respond(card: AgentPromptCard, optionId: string): Promise<void> {
		busyPromptId = card.promptId;
		if (promptErrors[card.promptId]) {
			const nextErrors = { ...promptErrors };
			delete nextErrors[card.promptId];
			promptErrors = nextErrors;
		}
		try {
			await onRespondPrompt(card.promptId, optionId);
		} catch (cause) {
			promptErrors = {
				...promptErrors,
				[card.promptId]:
					cause instanceof Error ? cause.message : 'Could not submit approval decision.'
			};
		} finally {
			busyPromptId = '';
		}
	}

	const SHA_64_RE = /^[0-9a-f]{64}$/i;

	function formatApprovalArg(value: unknown): { display: string; full: string } {
		if (typeof value === 'string') {
			if (SHA_64_RE.test(value)) {
				return { display: `${value.slice(0, 12)}…`, full: value };
			}
			return { display: value, full: value };
		}
		if (value === null || value === undefined) {
			const text = String(value);
			return { display: text, full: text };
		}
		if (typeof value === 'number' || typeof value === 'boolean') {
			const text = String(value);
			return { display: text, full: text };
		}
		const compact = JSON.stringify(value);
		return { display: compact, full: compact };
	}

	function formatTime(iso: string): string {
		const d = new Date(iso);
		if (Number.isNaN(d.getTime())) return '';
		return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
	}

	function parseInlineBold(text: string): Array<{ bold: boolean; text: string }> {
		const parts = text.split(/(\*\*[^*]+\*\*)/gu);
		return parts
			.filter((part) => part.length > 0)
			.map((part) =>
				part.startsWith('**') && part.endsWith('**') && part.length > 4
					? { bold: true, text: part.slice(2, -2) }
					: { bold: false, text: part }
			);
	}
</script>

{#if open}
	<div class="codrive-backdrop" role="presentation" onclick={onClose}></div>

	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<aside
		class="codrive-rail"
		aria-label="Agent OS Co-Drive"
		data-testid="agent-codrive-rail"
		data-oaei-target="codrive-rail"
		onkeydown={handleRailKeydown}
	>
		<header class="rail-header">
			<div class="rail-title-block">
				<span
					class="agent-dot"
					class:live={isAiConnected}
					class:unconnected={!isAiConnected}
					class:driving={anyDriving || showActiveTurnBanner}
					title={agentDotStatusLabel}
				>
					<span class="sr-only">{agentDotStatusLabel}</span>
				</span>
				<div class="rail-title-text">
					<div class="rail-title">Co-Drive</div>
					<div class="rail-sub">
						{#if isLlmBrainActive}
							Connected · {backendBadgeLabel}{#if externalAgents.length > 0} + {externalAgents[0].label}{/if}
						{:else if externalAgents.length > 0}
							Connected · {externalAgents.map((a) => a.label).join(', ')}
						{:else}
							Not connected · Choose an AI assistant
						{/if}
					</div>
				</div>
			</div>
			<div class="rail-head-actions">
				{#if chatEntries.length > 0}
					<button
						type="button"
						class="clear-btn"
						class:armed={clearConfirmArmed}
						data-testid="codrive-clear-thread"
						disabled={sending || clearingThread}
						title={clearConfirmArmed ? 'Click again to clear messages' : 'Clear conversation'}
						onclick={() => void handleClearClick()}
						onblur={resetClearConfirm}
					>
						{clearConfirmArmed ? 'Confirm?' : 'Clear'}
					</button>
				{/if}
				{#if isAiConnected || wheelHeld || anyDriving}
					{#if wheelHeld}
						<button
							type="button"
							class="wheel-btn resume"
							data-testid="codrive-resume-wheel"
							onclick={() => void onResumeAgent()}
						>
							Resume
						</button>
					{:else}
						<button
							type="button"
							class="wheel-btn"
							class:urgent={anyDriving}
							data-testid="codrive-take-wheel"
							onclick={() => void onTakeWheel()}
							title="Pause Co-Drive actions right away"
						>
							Pause AI
						</button>
					{/if}
				{/if}
				<button
					type="button"
					class="icon-close-btn"
					aria-label="Close Co-Drive"
					onclick={onClose}
				>
					<StudioIcon name="close" size={14} />
				</button>
			</div>
		</header>

		{#if isAiConnected}
			<!-- Authority Mode + Detail Level (shown cleanly once an AI assistant is connected) -->
			<div class="rail-controls">
				<div class="segmented" role="group" aria-label="Co-Drive authority mode">
					{#each (['observe', 'codrive', 'autopilot'] as const) as mode (mode)}
						<button
							type="button"
							class="seg-btn"
							class:active={drivingMode === mode}
							aria-pressed={drivingMode === mode}
							data-testid={`codrive-mode-${mode}`}
							onclick={() => void onSetMode(mode)}
						>
							{mode === 'observe' ? 'Observe' : mode === 'codrive' ? 'Co-Drive' : 'Autopilot'}
						</button>
					{/each}
				</div>

				<div class="segmented compact" role="group" aria-label="Reply detail level">
					<button
						type="button"
						class="seg-btn"
						class:active={depth === 'L1'}
						aria-pressed={depth === 'L1'}
						onclick={() => (depth = 'L1')}
						title="Clean human-friendly summaries"
					>
						Simple
					</button>
					<button
						type="button"
						class="seg-btn"
						class:active={depth === 'L2'}
						aria-pressed={depth === 'L2'}
						onclick={() => (depth = 'L2')}
						title="Show tool steps and results"
					>
						Details
					</button>
					<button
						type="button"
						class="seg-btn"
						class:active={depth === 'L3'}
						aria-pressed={depth === 'L3'}
						onclick={() => (depth = 'L3')}
						title="Show full technical receipts"
					>
						Raw
					</button>
				</div>
			</div>

			<!-- Live Context Strip -->
			<div class="telemetry-strip" data-testid="codrive-telemetry-strip">
				<div class="telemetry-meta">
					<span class="telemetry-label">Viewing</span>
					<span class="telemetry-value">
						{#if telemetry}
							{STATION_DISPLAY_NAME[activeStationKey]}{#if telemetry.selectedTitle} · {telemetry.selectedTitle}{/if}{#if depth !== 'L1' && telemetry.player} · {telemetry.player.currentTime.toFixed(1)}s{/if}
						{:else}
							Studio
						{/if}
					</span>
				</div>
				{#if onOpenConnectAgent}
					<button
						type="button"
						class="signals-toggle on"
						data-testid="codrive-connect-agent-btn"
						onclick={() => onOpenConnectAgent('brain')}
						title="Switch AI provider, connect desktop agents, or manage 1-click OAuth"
					>
						Switch AI
					</button>
				{/if}
				<button
					type="button"
					class="signals-toggle"
					class:on={signalsEnabled}
					aria-pressed={signalsEnabled}
					data-testid="codrive-signals-toggle"
					onclick={() => void onToggleSignals(!signalsEnabled)}
					title="Share what you are viewing with your AI assistant"
				>
					{signalsEnabled ? 'Live Context' : 'Context Off'}
				</button>
			</div>
		{:else if chatEntries.length > 0}
			<!-- Slim reconnect nudge strip when user has already started using quick actions -->
			<div class="connect-nudge-bar" data-testid="codrive-telemetry-strip">
				<span>Connect an AI for full conversation</span>
				{#if onOpenConnectAgent}
					<button
						type="button"
						class="nudge-connect-btn"
						data-testid="codrive-connect-agent-btn"
						onclick={() => onOpenConnectAgent('brain')}
					>
						Connect AI
					</button>
				{/if}
			</div>
		{/if}

		{#if backendPanelOpen && onSaveBackend}
			<div class="backend-drawer" data-testid="codrive-backend-panel">
				<div class="backend-row">
					<label class="backend-label" for="codrive-backend-provider">Agent Backend</label>
					<select
						id="codrive-backend-provider"
						class="backend-input"
						data-testid="codrive-backend-provider"
						bind:value={providerDraft}
						onchange={() => {
							apiKeyDraft = '';
							backendFeedback = null;
						}}
					>
						<option value="gemini">Google Gemini (Direct)</option>
						<option value="openrouter">OpenRouter (Multi-Model)</option>
						<option value="local">Local Director (Fast Commands)</option>
						<option value="external">External MCP Only (/api/mcp)</option>
					</select>
				</div>

				{#if providerDraft === 'gemini'}
					<div class="backend-row">
						<label class="backend-label" for="codrive-gemini-model">Gemini Model</label>
						<select
							id="codrive-gemini-model"
							class="backend-input"
							bind:value={geminiModelDraft}
						>
							{#each backend?.geminiModels ?? [] as m (m.id)}
								<option value={m.id}>{m.label}</option>
							{/each}
						</select>
					</div>
					<div class="backend-row">
						<label class="backend-label" for="codrive-gemini-key">
							Gemini API Key
							{#if backend?.hasGeminiKey}
								<span class="backend-key-badge">Saved ({backend.geminiKeyPreview})</span>
							{/if}
						</label>
						<input
							id="codrive-gemini-key"
							type="password"
							class="backend-input"
							data-testid="codrive-backend-apikey"
							placeholder={backend?.hasGeminiKey ? 'Paste new key to replace…' : 'AIza…'}
							bind:value={apiKeyDraft}
							autocomplete="off"
						/>
					</div>
				{:else if providerDraft === 'openrouter'}
					<div class="backend-row">
						<label class="backend-label" for="codrive-or-model">OpenRouter Model</label>
						<input
							id="codrive-or-model"
							type="text"
							list="codrive-openrouter-models"
							class="backend-input"
							bind:value={openrouterModelDraft}
							placeholder="google/gemini-2.5-flash"
						/>
						<datalist id="codrive-openrouter-models">
							{#each backend?.openrouterModels ?? [] as m (m.id)}
								<option value={m.id}>{m.label}</option>
							{/each}
						</datalist>
					</div>
					<div class="backend-row">
						<label class="backend-label" for="codrive-or-key">
							OpenRouter API Key
							{#if backend?.hasOpenrouterKey}
								<span class="backend-key-badge">Saved ({backend.openrouterKeyPreview})</span>
							{/if}
						</label>
						<input
							id="codrive-or-key"
							type="password"
							class="backend-input"
							data-testid="codrive-backend-apikey"
							placeholder={backend?.hasOpenrouterKey ? 'Paste new key to replace…' : 'sk-or-v1-…'}
							bind:value={apiKeyDraft}
							autocomplete="off"
						/>
					</div>
				{/if}

				<div class="backend-actions">
					<button
						type="button"
						class="backend-btn primary"
						data-testid="codrive-backend-save"
						disabled={backendSaving}
						onclick={() => void saveBackendConfig(false)}
					>
						{backendSaving ? 'Saving…' : 'Save'}
					</button>
					{#if onOpenConnectAgent}
						<button
							type="button"
							class="backend-btn"
							onclick={() => {
								backendPanelOpen = false;
								onOpenConnectAgent('brain');
							}}
						>
							1-Click OAuth / All Brains…
						</button>
					{/if}
					{#if onTestBackend}
						<button
							type="button"
							class="backend-btn"
							data-testid="codrive-backend-test"
							disabled={backendTesting || backendSaving}
							onclick={() => void runBackendTest()}
						>
							{backendTesting ? 'Testing…' : 'Test'}
						</button>
					{/if}
					{#if (providerDraft === 'gemini' && backend?.geminiKeySource === 'stored') || (providerDraft === 'openrouter' && backend?.openrouterKeySource === 'stored')}
						<button
							type="button"
							class="backend-btn"
							disabled={backendSaving}
							onclick={() => void saveBackendConfig(true)}
						>
							Clear Key
						</button>
					{/if}
				</div>

				{#if backendFeedback}
					<p class="backend-feedback {backendFeedback.tone}" role="status">
						{backendFeedback.text}
					</p>
				{/if}
			</div>
		{/if}

		{#if wheelHeld}
			<div class="wheel-banner" role="status">
				<span>You have control — Co-Drive actions are paused.</span>
			</div>
		{/if}

		<!-- Live Active Execution Banner -->
		{#if showActiveTurnBanner}
			<div
				class="active-turn-banner"
				role="status"
				aria-live="polite"
				data-testid="codrive-active-turn"
			>
				<div class="active-turn-top">
					<div class="active-turn-meta">
						<span class="active-turn-dot" aria-hidden="true"></span>
						<strong class="active-turn-agent">{activeBannerAgentLabel}</strong>
						{#if activeStepBadge}
							<span class="active-turn-step-badge">{activeStepBadge}</span>
						{/if}
					</div>
					{#if sending || Boolean(turnState?.abortable)}
						<button
							type="button"
							class="abort-btn"
							data-testid="codrive-abort-btn"
							onclick={() => void abortActiveTurn()}
						>
							Stop
						</button>
					{/if}
				</div>
				<div class="active-turn-status">{activeBannerStatusText}</div>
				{#if recentTurnSteps.length > 0}
					<div class="active-turn-steps">
						{#each recentTurnSteps as step (step.stepId)}
							<span class="turn-step-chip {step.status}" title={step.summary ?? step.tool}>
								{step.label || step.tool}
							</span>
						{/each}
					</div>
				{/if}
			</div>
		{/if}

		<!-- Pinned Pending Approvals Tray -->
		{#if pendingPrompts.length > 0}
			<div
				class="pending-approvals-tray"
				data-testid="codrive-pending-approvals"
				role="region"
				aria-label="Pending agent approvals"
			>
				<div class="pending-approvals-head">
					<span class="pending-approvals-badge">Pending Approvals ({pendingPrompts.length})</span>
				</div>
				<div class="pending-approvals-list">
					{#each pendingPrompts as card (card.promptId)}
						{@const argEntries = card.actionArgs ? Object.entries(card.actionArgs) : []}
						<div class="approval-card" data-testid={`codrive-prompt-${card.promptId}`}>
							<div class="approval-head">
								<strong class="approval-title">{card.title}</strong>
								<span class="approval-agent">{card.agentLabel}</span>
							</div>
							{#if card.question}
								<p class="approval-question">{card.question}</p>
							{/if}
							{#if card.actionName}
								<div class="approval-tool-row">
									<code class="approval-tool">{card.actionName}</code>
								</div>
							{/if}
							{#if argEntries.length > 0}
								<dl class="approval-args">
									{#each argEntries as [argKey, argVal] (argKey)}
										{@const formatted = formatApprovalArg(argVal)}
										<dt>{argKey}</dt>
										<dd title={formatted.full}>{formatted.display}</dd>
									{/each}
								</dl>
							{/if}
							<div class="prompt-options">
								{#each card.options as opt (opt.id)}
									<button
										type="button"
										class="prompt-opt-btn {opt.tone ?? 'neutral'}"
										disabled={busyPromptId === card.promptId}
										onclick={() => void respond(card, opt.id)}
									>
										<span class="prompt-opt-label">{opt.label}</span>
										{#if opt.description}
											<span class="prompt-opt-desc">{opt.description}</span>
										{/if}
									</button>
								{/each}
							</div>
							{#if promptErrors[card.promptId]}
								<p class="prompt-error" role="alert">{promptErrors[card.promptId]}</p>
							{/if}
						</div>
					{/each}
				</div>
			</div>
		{/if}

		<!-- Unified Live Chat + OAEI Receipts + Approval History -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div
			class="chat-feed"
			role="log"
			tabindex="0"
			aria-live="polite"
			aria-relevant="additions text"
			aria-label="Co-Drive conversation and receipts"
			bind:this={feedEl}
		>
			{#if chatEntries.length === 0}
				{#if !isAiConnected}
					<div class="onboarding-card" data-testid="codrive-onboarding-card">
						<div class="onboarding-head">
							<h3>Connect your AI assistant</h3>
							<p>
								Sign in with 1 click, link your desktop agent, or choose a model provider to
								co-drive shows together.
							</p>
						</div>

						<!-- Path 1: 1-Click OAuth Sign-In -->
						<div class="onboarding-section">
							<span class="onboarding-kicker">Fastest · 1-Click Sign-In</span>
							<button
								type="button"
								class="onboard-primary-btn"
								data-testid="codrive-quick-openrouter-oauth"
								disabled={quickConnectBusy !== null}
								onclick={() => void startQuickOpenRouterOAuth()}
							>
								<StudioIcon name="sparkles" size={14} />
								<span>
									{quickConnectBusy === 'openrouter-oauth'
										? 'Opening browser…'
										: 'Sign in with OpenRouter'}
								</span>
							</button>
							<span class="onboarding-micro">
								Instant OAuth access to Gemini, Claude, OpenAI, Fireworks &amp; more.
							</span>
						</div>

						<!-- Path 2: Connect Your Desktop / CLI Agent -->
						<div class="onboarding-section">
							<span class="onboarding-kicker">Or Connect Your Agent (1-Click)</span>
							<div class="onboard-pill-grid">
								<button
									type="button"
									class="onboard-choice-btn"
									disabled={quickConnectBusy !== null}
									onclick={() => void quickInstallDesktopAgent('claude-desktop', 'Claude Desktop')}
								>
									Claude
								</button>
								<button
									type="button"
									class="onboard-choice-btn"
									disabled={quickConnectBusy !== null}
									onclick={() => void quickInstallDesktopAgent('cursor', 'Cursor')}
								>
									Cursor
								</button>
								<button
									type="button"
									class="onboard-choice-btn"
									disabled={quickConnectBusy !== null}
									onclick={() => void quickInstallDesktopAgent('gemini-cli', 'Gemini CLI')}
								>
									Gemini CLI
								</button>
								<button
									type="button"
									class="onboard-choice-btn"
									disabled={quickConnectBusy !== null}
									onclick={() => void quickInstallDesktopAgent('openai-codex', 'OpenAI Codex')}
								>
									Codex
								</button>
								<button
									type="button"
									class="onboard-choice-btn"
									disabled={quickConnectBusy !== null}
									onclick={() => void quickInstallDesktopAgent('antigravity', 'Antigravity')}
								>
									Antigravity
								</button>
								{#if onOpenConnectAgent}
									<button
										type="button"
										class="onboard-choice-btn accent"
										data-testid="codrive-connect-agent-btn"
										onclick={() => onOpenConnectAgent('agents')}
									>
										All Agents…
									</button>
								{/if}
							</div>
						</div>

						<!-- Path 3: Direct Model Provider -->
						<div class="onboarding-section">
							<span class="onboarding-kicker">Or Choose a Model Provider</span>
							<div class="onboard-pill-grid">
								{#if onOpenConnectAgent}
									<button
										type="button"
										class="onboard-choice-btn"
										onclick={() => onOpenConnectAgent('brain', 'gemini')}
									>
										Google Gemini
									</button>
									<button
										type="button"
										class="onboard-choice-btn"
										onclick={() => onOpenConnectAgent('brain', 'openai')}
									>
										OpenAI
									</button>
									<button
										type="button"
										class="onboard-choice-btn"
										onclick={() => onOpenConnectAgent('brain', 'fireworks')}
									>
										Fireworks AI
									</button>
									<button
										type="button"
										class="onboard-choice-btn"
										onclick={() => onOpenConnectAgent('brain', 'anthropic')}
									>
										Claude
									</button>
									<button
										type="button"
										class="onboard-choice-btn"
										onclick={() => onOpenConnectAgent('brain', 'ollama')}
									>
										Ollama (Local)
									</button>
									<button
										type="button"
										class="onboard-choice-btn accent"
										onclick={() => onOpenConnectAgent('brain', null)}
									>
										More…
									</button>
								{/if}
							</div>
						</div>

						{#if quickConnectNotice}
							<p class="onboard-notice {quickConnectNotice.tone}" role="status">
								{quickConnectNotice.text}
							</p>
						{/if}

						<p class="onboard-footnote">
							Built-in quick actions below still work right away without connecting.
						</p>
					</div>
				{:else}
					<div class="empty-chat">
						<p>Ready to help on <strong>{STATION_DISPLAY_NAME[activeStationKey]}</strong>.</p>
						<p class="empty-hint">
							Ask me to draft a show, review clips, fix labels, suggest transitions, or run QC.
						</p>
					</div>
				{/if}
			{/if}

			{#each chatEntries as entry (entry.id)}
				<article class="chat-bubble {entry.sender}">
					<div class="bubble-meta">
						<strong>
							{entry.sender === 'operator'
								? 'You'
								: entry.sender === 'system'
									? 'System'
									: (entry.agentLabel ?? 'Agent')}
						</strong>
						<span>{formatTime(entry.createdAt)}</span>
					</div>
					<p class="bubble-text">
						{#each parseInlineBold(entry.text) as seg, segIdx (segIdx)}
							{#if seg.bold}<strong>{seg.text}</strong>{:else}{seg.text}{/if}
						{/each}
					</p>

					{#if entry.receipt}
						<div class="oaei-stack">
							<div class="oaei-chip {entry.receipt.status}">
								{entry.receipt.layer1}
							</div>

							{#if depth === 'L2' || depth === 'L3'}
								<div class="oaei-detail">
									<div class="oaei-detail-head">
										<code>{entry.receipt.tool}</code>
										<span>{entry.receipt.executionLatencyMs}ms</span>
									</div>
									<pre>{JSON.stringify(entry.receipt.layer2.args, null, 2)}</pre>
									{#if entry.receipt.layer2.resultSummary && Object.keys(entry.receipt.layer2.resultSummary).length > 0}
										<div class="oaei-detail-subhead">Result</div>
										<pre>{JSON.stringify(entry.receipt.layer2.resultSummary, null, 2)}</pre>
									{/if}
								</div>
							{/if}

							{#if depth === 'L3'}
								<div class="oaei-detail oaei-detail-l3">
									<div class="oaei-detail-head">
										<code>{entry.receipt.receiptId}</code>
										<span>{entry.receipt.authorityTier} · {entry.receipt.drivingMode}</span>
									</div>
									{#if entry.receipt.layer3.errorClass}
										<div class="oaei-error-class">
											errorClass: <code>{entry.receipt.layer3.errorClass}</code>
										</div>
									{/if}
									<pre>{JSON.stringify(entry.receipt.layer3, null, 2)}</pre>
								</div>
							{/if}
						</div>
					{/if}

					{#if entry.prompt}
						{@const card = entry.prompt}
						{#if card.status === 'pending'}
							<div class="prompt-pending-ref">
								<span class="prompt-pending-ref-badge">
									Awaiting your decision in Pending Approvals above
								</span>
							</div>
						{:else}
							<div class="prompt-card" data-testid={`codrive-prompt-${card.promptId}`}>
								<div class="prompt-head">
									<strong>{card.title}</strong>
									<span class="prompt-status {card.status}">{card.status}</span>
								</div>
								{#if card.selectedOptionId}
									<div class="prompt-resolved">Selected: {card.selectedOptionId}</div>
								{/if}
							</div>
						{/if}
					{/if}
				</article>
			{/each}

			{#if sendError}
				<div class="error-banner" role="alert">
					<span>{sendError}</span>
					{#if !isAiConnected && onOpenConnectAgent}
						<button
							type="button"
							class="error-connect-btn"
							onclick={() => onOpenConnectAgent('brain')}
						>
							Connect AI
						</button>
					{/if}
				</div>
			{/if}
		</div>

		<!-- Quick Co-Drive Velocity Chips -->
		<div class="quick-chips">
			{#each QUICK_ACTIONS as act (act.label)}
				<button
					type="button"
					class="quick-chip"
					disabled={sending}
					onclick={() => void submit(act.text)}
				>
					{act.label}
				</button>
			{/each}
		</div>

		<!-- Composer -->
		<form
			class="rail-composer"
			onsubmit={(e) => {
				e.preventDefault();
				void submit();
			}}
		>
			<input
				type="text"
				class="composer-input"
				aria-label="Send Co-Drive signal or instruction"
				placeholder={composerPlaceholder}
				bind:this={composerInputEl}
				bind:value={draft}
				disabled={sending}
			/>
			<button type="submit" class="composer-send" disabled={sending || !draft.trim()}>
				{sending ? '…' : 'Send'}
			</button>
		</form>
	</aside>
{/if}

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

	.codrive-backdrop {
		display: none;
	}

	.codrive-rail {
		grid-column: 2;
		width: 100%;
		height: 100%;
		min-height: 0;
		display: flex;
		flex-direction: column;
		border-left: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
		z-index: var(--z-rail);
		overflow: hidden;
		font-family: var(--font-sans);
		color: var(--color-text-primary);
	}

	@media (max-width: 1180px) {
		.codrive-backdrop {
			display: block;
			position: fixed;
			inset: var(--shell-topbar-height) 0 0 0;
			background: var(--color-overlay-scrim-soft);
			z-index: var(--z-drawer);
		}

		.codrive-rail {
			position: fixed;
			top: var(--shell-topbar-height);
			right: 0;
			bottom: 0;
			height: auto;
			width: min(360px, 100vw);
			border-left: 1px solid var(--color-border-strong);
			background: var(--color-surface-glass-strong);
			backdrop-filter: blur(22px) saturate(165%);
			-webkit-backdrop-filter: blur(22px) saturate(165%);
			box-shadow: var(--shadow-lg);
			z-index: var(--z-drawer-panel);
		}
	}

	@media print {
		.codrive-backdrop,
		.codrive-rail {
			display: none !important;
		}
	}

	.rail-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 12px 14px;
		border-bottom: 1px solid var(--color-border-subtle);
	}

	.rail-title-block {
		display: flex;
		align-items: center;
		gap: 10px;
		flex: 1;
		min-width: 0;
		overflow: hidden;
	}

	.rail-title-text {
		min-width: 0;
		flex: 1;
	}

	.agent-dot {
		position: relative;
		width: 9px;
		height: 9px;
		border-radius: var(--radius-full);
		background: var(--color-text-faint);
		flex-shrink: 0;
	}

	.agent-dot.live {
		background: var(--color-status-ok);
	}

	.agent-dot.driving {
		background: var(--color-accent-interactive);
	}

	.rail-title {
		font-size: var(--text-sm);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-tight);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.rail-sub {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.rail-head-actions {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-shrink: 0;
	}

	.clear-btn {
		padding: 4px 8px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		white-space: nowrap;
		cursor: pointer;
	}

	.clear-btn:hover:not(:disabled) {
		border-color: var(--color-border-strong);
		color: var(--color-text-primary);
	}

	.clear-btn.armed {
		border-color: var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}

	.clear-btn:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.wheel-btn {
		padding: 4px 9px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		white-space: nowrap;
		cursor: pointer;
	}

	.wheel-btn.urgent {
		border-color: var(--color-status-warn);
		color: var(--color-status-warn);
	}

	.wheel-btn.resume {
		border-color: var(--color-status-ok);
		color: var(--color-status-ok);
	}

	.icon-close-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 26px;
		height: 26px;
		border-radius: var(--radius-full);
		border: 1px solid transparent;
		background: transparent;
		color: var(--color-text-muted);
		cursor: pointer;
	}

	.icon-close-btn:hover {
		background: var(--color-surface-card);
		color: var(--color-text-primary);
	}

	.rail-controls {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 8px 12px;
		border-bottom: 1px solid var(--color-border-subtle);
	}

	.segmented {
		display: inline-flex;
		padding: 2px;
		border-radius: var(--radius-lg);
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-border-subtle);
	}

	.seg-btn {
		padding: 4px 8px;
		border: none;
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		white-space: nowrap;
		cursor: pointer;
	}

	.seg-btn.active {
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}

	.telemetry-strip {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 7px 12px;
		background: var(--color-surface-sunken);
		border-bottom: 1px solid var(--color-border-subtle);
		font-size: var(--text-2xs);
	}

	.telemetry-meta {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}

	.telemetry-label {
		color: var(--color-text-muted);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
	}

	.telemetry-value {
		color: var(--color-text-secondary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		font-family: var(--font-mono);
	}

	.signals-toggle {
		padding: 3px 8px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		white-space: nowrap;
		cursor: pointer;
		flex-shrink: 0;
	}

	.signals-toggle.on {
		border-color: var(--color-status-ok);
		color: var(--color-status-ok);
	}

	.wheel-banner {
		padding: 6px 12px;
		background: var(--color-surface-card);
		border-bottom: 1px solid var(--color-status-warn);
		color: var(--color-status-warn);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
	}

	.active-turn-banner {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 8px 12px;
		background: var(--color-surface-card);
		border-bottom: 1px solid var(--color-accent-interactive-border);
		font-size: var(--text-2xs);
		flex-shrink: 0;
	}

	.active-turn-top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.active-turn-meta {
		display: flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
	}

	.active-turn-dot {
		width: 8px;
		height: 8px;
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive);
		flex-shrink: 0;
		animation: codrive-pulse 1.3s var(--ease-standard) infinite;
	}

	@keyframes codrive-pulse {
		0%,
		100% {
			opacity: 1;
			transform: scale(1);
		}
		50% {
			opacity: 0.4;
			transform: scale(0.85);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.active-turn-dot {
			animation: none;
		}
	}

	.active-turn-agent {
		color: var(--color-text-primary);
		font-weight: var(--weight-semibold);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.active-turn-step-badge {
		padding: 1px 6px;
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive-soft);
		border: 1px solid var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		font-family: var(--font-mono);
		white-space: nowrap;
		flex-shrink: 0;
	}

	.active-turn-status {
		color: var(--color-text-secondary);
		line-height: 1.35;
		word-break: break-word;
	}

	.active-turn-steps {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}

	.turn-step-chip {
		padding: 2px 6px;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
		color: var(--color-text-secondary);
		font-family: var(--font-mono);
		max-width: 100%;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.turn-step-chip.running {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}

	.turn-step-chip.succeeded {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}

	.turn-step-chip.awaiting_approval {
		border-color: var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}

	.turn-step-chip.failed,
	.turn-step-chip.aborted {
		border-color: var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}

	.abort-btn {
		padding: 3px 9px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		flex-shrink: 0;
	}

	.abort-btn:hover {
		border-color: var(--color-status-danger);
	}

	.pending-approvals-tray {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 12px;
		background: var(--color-surface-raised);
		border-bottom: 1px solid var(--color-status-warn-border);
		max-height: 44%;
		overflow-y: auto;
		flex-shrink: 0;
	}

	.pending-approvals-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}

	.pending-approvals-badge {
		display: inline-flex;
		align-items: center;
		padding: 2px 8px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
		text-transform: uppercase;
	}

	.pending-approvals-list {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.approval-card {
		display: flex;
		flex-direction: column;
		gap: 7px;
		padding: 9px 10px;
		border-radius: var(--radius-lg);
		border: 1px solid var(--color-status-warn-border);
		background: var(--color-surface-sunken);
	}

	.approval-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 8px;
	}

	.approval-title {
		font-size: var(--text-xs);
		font-weight: var(--weight-bold);
		color: var(--color-text-primary);
	}

	.approval-agent {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		flex-shrink: 0;
	}

	.approval-question {
		margin: 0;
		font-size: var(--text-xs);
		line-height: 1.4;
		color: var(--color-text-secondary);
		word-break: break-word;
	}

	.approval-tool-row {
		display: flex;
		align-items: center;
	}

	.approval-tool {
		padding: 2px 6px;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-inset);
		color: var(--color-accent-interactive);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
	}

	.approval-args {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		gap: 3px 8px;
		margin: 0;
		padding: 6px 8px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-inset);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
	}

	.approval-args dt {
		color: var(--color-text-muted);
		white-space: nowrap;
	}

	.approval-args dd {
		margin: 0;
		color: var(--color-text-secondary);
		word-break: break-word;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.prompt-error {
		margin: 0;
		padding: 5px 8px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
		font-size: var(--text-2xs);
		line-height: 1.35;
	}

	.backend-drawer {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 12px;
		background: var(--color-surface-card);
		border-bottom: 1px solid var(--color-border-subtle);
		flex-shrink: 0;
		max-height: 45%;
		overflow-y: auto;
	}

	.backend-row {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.backend-label {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		font-weight: var(--weight-semibold);
	}

	.backend-key-badge {
		font-family: var(--font-mono);
		color: var(--color-status-ok);
	}

	.backend-input {
		width: 100%;
		padding: 6px 8px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-sunken);
		color: var(--color-text-primary);
		font-family: var(--font-sans);
		font-size: var(--text-xs);
	}

	.backend-actions {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.backend-btn {
		padding: 5px 10px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-sunken);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
	}

	.backend-btn.primary {
		border-color: var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}

	.backend-feedback {
		margin: 0;
		font-size: var(--text-2xs);
		line-height: 1.4;
	}

	.backend-feedback.ok {
		color: var(--color-status-ok);
	}

	.backend-feedback.err {
		color: var(--color-status-danger);
	}

	.error-banner {
		padding: 7px 10px;
		border-radius: var(--radius-lg);
		border: 1px solid var(--color-status-danger);
		background: var(--color-surface-card);
		color: var(--color-status-danger);
		font-size: var(--text-xs);
	}

	.chat-feed {
		flex: 1;
		overflow-y: auto;
		padding: 12px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.empty-chat {
		padding: 16px 8px;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		line-height: 1.5;
	}

	.empty-hint {
		margin-top: 8px;
		color: var(--color-text-muted);
	}

	.chat-bubble {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 9px 11px;
		border-radius: var(--radius-xl);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		font-size: var(--text-xs);
	}

	.chat-bubble.operator {
		border-color: var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
	}

	.bubble-meta {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}

	.bubble-text {
		margin: 0;
		line-height: 1.45;
		color: var(--color-text-primary);
		word-break: break-word;
	}

	.oaei-stack {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.oaei-chip {
		padding: 4px 8px;
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-border-subtle);
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
	}

	.oaei-chip.succeeded {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}

	.oaei-chip.awaiting_approval {
		border-color: var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}

	.oaei-chip.refused {
		border-color: var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}

	.oaei-detail {
		padding: 6px 8px;
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-border-subtle);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
	}

	.oaei-detail-l3 {
		background: var(--color-surface-inset);
	}

	.oaei-detail-head {
		display: flex;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 4px;
		color: var(--color-text-muted);
	}

	.oaei-detail-subhead {
		margin-top: 6px;
		margin-bottom: 2px;
		color: var(--color-text-muted);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
	}

	.oaei-error-class {
		margin-bottom: 4px;
		color: var(--color-status-danger);
	}

	.oaei-detail pre {
		margin: 0;
		white-space: pre-wrap;
		word-break: break-word;
		color: var(--color-text-secondary);
	}

	.prompt-pending-ref {
		display: flex;
		align-items: center;
	}

	.prompt-pending-ref-badge {
		display: inline-flex;
		align-items: center;
		padding: 4px 8px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
	}

	.prompt-card {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 8px;
		border-radius: var(--radius-lg);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-sunken);
	}

	.prompt-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		font-size: var(--text-2xs);
	}

	.prompt-status {
		text-transform: uppercase;
		color: var(--color-status-warn);
	}

	.prompt-status.resolved {
		color: var(--color-status-ok);
	}

	.prompt-status.expired,
	.prompt-status.cancelled {
		color: var(--color-text-muted);
	}

	.prompt-options {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.prompt-opt-btn {
		display: inline-flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 2px;
		padding: 5px 10px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-card);
		color: var(--color-text-primary);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		text-align: left;
		cursor: pointer;
	}

	.prompt-opt-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.prompt-opt-desc {
		font-weight: var(--weight-regular);
		color: var(--color-text-muted);
	}

	.prompt-opt-btn.primary {
		border-color: var(--color-accent-interactive);
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
	}

	.prompt-opt-btn.primary .prompt-opt-desc {
		color: var(--color-text-on-accent);
	}

	.prompt-opt-btn.danger {
		border-color: var(--color-status-danger);
		color: var(--color-status-danger);
	}

	.prompt-resolved {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}

	.quick-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		padding: 8px 12px 4px;
		border-top: 1px solid var(--color-border-subtle);
	}

	.quick-chip {
		padding: 4px 8px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		cursor: pointer;
	}

	.quick-chip:hover:not(:disabled) {
		border-color: var(--color-accent-interactive);
		color: var(--color-text-primary);
	}

	.quick-chip:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.rail-composer {
		display: flex;
		gap: 6px;
		padding: 8px 12px 12px;
	}

	.composer-input {
		flex: 1;
		min-width: 0;
		padding: 7px 10px;
		border-radius: var(--radius-lg);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-sunken);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
	}

	.composer-send {
		padding: 7px 12px;
		border-radius: var(--radius-lg);
		border: 1px solid var(--color-accent-interactive);
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		font-size: var(--text-xs);
		font-weight: var(--weight-bold);
		cursor: pointer;
	}

	.composer-send:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	/* ── Friendly Disconnected Onboarding Card ────────────────────────────── */
	.agent-dot.unconnected {
		background: var(--color-status-warn);
	}

	.connect-nudge-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		padding: 8px 12px;
		border-bottom: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		font-size: var(--text-caption);
		color: var(--color-text-secondary);
	}

	.nudge-connect-btn,
	.error-connect-btn {
		padding: 3px 9px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-accent-interactive);
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		white-space: nowrap;
		flex-shrink: 0;
	}

	.error-connect-btn {
		margin-left: auto;
	}

	.onboarding-card {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		padding: var(--space-3);
		border-radius: var(--radius-lg);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
	}

	.onboarding-head h3 {
		margin: 0 0 4px;
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
		color: var(--color-text-primary);
	}

	.onboarding-head p {
		margin: 0;
		font-size: var(--text-xs);
		line-height: var(--leading-normal);
		color: var(--color-text-muted);
	}

	.onboarding-section {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding-top: var(--space-2);
		border-top: 1px solid var(--color-border-subtle);
	}

	.onboarding-kicker {
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
		color: var(--color-text-muted);
	}

	.onboard-primary-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		width: 100%;
		height: 34px;
		padding: 0 12px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-accent-interactive);
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		transition: filter var(--duration-fast) var(--ease-standard);
	}

	.onboard-primary-btn:hover:not(:disabled) {
		filter: brightness(1.08);
	}

	.onboard-primary-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.onboarding-micro {
		font-size: var(--text-2xs);
		color: var(--color-text-faint);
		line-height: var(--leading-snug);
	}

	.onboard-pill-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 6px;
	}

	.onboard-choice-btn {
		height: 30px;
		padding: 0 8px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
		font-size: var(--text-caption);
		font-weight: var(--weight-medium);
		cursor: pointer;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		transition:
			background-color var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard);
	}

	.onboard-choice-btn:hover:not(:disabled) {
		background: var(--color-surface-overlay);
		border-color: var(--color-border-strong);
		color: var(--color-text-primary);
	}

	.onboard-choice-btn.accent {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		font-weight: var(--weight-semibold);
	}

	.onboard-choice-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.onboard-notice {
		margin: 0;
		padding: 8px 10px;
		border-radius: var(--radius-md);
		font-size: var(--text-caption);
		line-height: var(--leading-snug);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
	}

	.onboard-notice.ok {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}

	.onboard-notice.err {
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}

	.onboard-notice.info {
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}

	.onboard-footnote {
		margin: 0;
		padding-top: var(--space-1);
		font-size: var(--text-2xs);
		color: var(--color-text-faint);
		text-align: center;
	}
</style>
