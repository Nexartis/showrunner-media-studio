<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<!-- Copyright (c) 2026 Nexartis, LLC. All rights reserved. -->
<script lang="ts">
	import { tick } from 'svelte';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import type {
		AgentChatEntry,
		AgentOsHubSnapshot,
		AgentPromptCard,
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
		onClose: () => void;
		onSendMessage: (text: string) => Promise<void>;
		onRespondPrompt: (promptId: string, optionId: string) => Promise<void>;
		onSetMode: (mode: DrivingMode) => Promise<void>;
		onTakeWheel: () => Promise<void>;
		onResumeAgent: () => Promise<void>;
		onToggleSignals: (enabled: boolean) => Promise<void>;
		onSaveBackend?: (patch: AgentBackendPatch) => Promise<AgentBackendPublicView>;
		onTestBackend?: () => Promise<{ ok: boolean; latencyMs: number; replyPreview?: string; error?: string }>;
	}

	let {
		open,
		snapshot,
		backend = null,
		onClose,
		onSendMessage,
		onRespondPrompt,
		onSetMode,
		onTakeWheel,
		onResumeAgent,
		onToggleSignals,
		onSaveBackend,
		onTestBackend
	}: Props = $props();

	type OaeiDepth = 'L1' | 'L2' | 'L3';
	let depth = $state<OaeiDepth>('L1');
	let draft = $state('');
	let sending = $state(false);
	let sendError = $state('');
	let busyPromptId = $state('');
	let feedEl = $state<HTMLElement | null>(null);

	// Inline Agent Backend configurator (Google Gemini / OpenRouter / Local Director / External MCP)
	let backendPanelOpen = $state(false);
	let providerDraft = $state<AgentBackendProvider>('local');
	let geminiModelDraft = $state('gemini-2.5-flash');
	let openrouterModelDraft = $state('google/gemini-2.5-flash');
	let apiKeyDraft = $state('');
	let backendSaving = $state(false);
	let backendTesting = $state(false);
	let backendFeedback = $state<{ tone: 'ok' | 'err'; text: string } | null>(null);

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
		if (backend.provider === 'external') return 'External MCP';
		return 'Local Director';
	});

	const drivingMode = $derived<DrivingMode>(snapshot?.drivingMode ?? 'codrive');
	const wheelHeld = $derived(Boolean(snapshot?.wheelHeldByOperator));
	const signalsEnabled = $derived(snapshot?.signalsEnabled ?? true);
	const agents = $derived(snapshot?.agents ?? []);
	const externalAgents = $derived(agents.filter((a) => a.transport !== 'internal-director'));
	const anyDriving = $derived(agents.some((a) => a.status === 'driving'));
	const chatEntries = $derived<AgentChatEntry[]>(snapshot?.recentChat ?? []);
	const telemetry = $derived(snapshot?.telemetry ?? null);

	const QUICK_ACTIONS = $derived(
		telemetry?.station === 'signal'
			? [
					{ label: 'Assemble show issue', text: 'Inspect SIGNAL overview and research unverified cast' },
					{ label: 'Entity ontology', text: 'Inspect SIGNAL entity ontology graph' },
					{ label: 'Sync handles → Brand', text: 'Sync verified SIGNAL handles to Brand Review' },
					{ label: 'Open Flipper', text: 'Switch SIGNAL to Flipper view' }
				]
			: telemetry?.station === 'compiler'
				? [
						{ label: 'Draft from concept', text: 'Use compiler_draft_from_concept to propose a themed compilation from unplayed & rested gems' },
						{ label: 'Search all sources', text: 'Query compiler_contextual_catalog across all local and remote sources for narrative & cinematic tracks' },
						{ label: 'Analyze show flow', text: 'Run compiler_programming_analytics on the active show and suggest pacing improvements' },
						{ label: 'Suggest transitions', text: 'Run compiler_suggest_transitions on the active show and recommend boundary fades' }
					]
				: [
						{ label: 'What do you see?', text: 'What do you see?' },
						{ label: 'Check outro', text: 'Check outro' },
						{ label: 'Creator handles', text: 'Open creator directory' },
						{ label: 'Poll Showrunner', text: 'Poll showrunner' }
					]
	);

	async function scrollBottom(): Promise<void> {
		await tick();
		if (feedEl) feedEl.scrollTop = feedEl.scrollHeight;
	}

	$effect(() => {
		if (open && chatEntries.length > 0) {
			void scrollBottom();
		}
	});

	async function submit(customText?: string): Promise<void> {
		const text = (customText ?? draft).trim();
		if (!text || sending) return;
		sending = true;
		sendError = '';
		if (!customText) draft = '';
		try {
			await onSendMessage(text);
			await scrollBottom();
		} catch (cause) {
			sendError = cause instanceof Error ? cause.message : 'Could not deliver Co-Drive message.';
			if (!customText) draft = text;
		} finally {
			sending = false;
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
		try {
			await onRespondPrompt(card.promptId, optionId);
		} finally {
			busyPromptId = '';
		}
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
	<aside
		class="codrive-rail"
		aria-label="Agent OS Co-Drive"
		data-testid="agent-codrive-rail"
		data-oaei-target="codrive-rail"
	>
		<header class="rail-header">
			<div class="rail-title-block">
				<span class="agent-dot" class:live={externalAgents.length > 0} class:driving={anyDriving}></span>
				<div>
					<div class="rail-title">Agent OS Co-Drive</div>
					<div class="rail-sub">
						{#if backend?.provider === 'gemini' || backend?.provider === 'openrouter'}
							{backendBadgeLabel}{#if externalAgents.length > 0} · MCP live{/if}
						{:else if externalAgents.length > 0}
							{externalAgents.map((a) => a.label).join(', ')} · MCP live
						{:else}
							Director ready · HTTP MCP active
						{/if}
					</div>
				</div>
			</div>
			<div class="rail-head-actions">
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
						title="Immediately pause agent UI control"
					>
						Take Wheel
					</button>
				{/if}
				<button
					type="button"
					class="icon-close-btn"
					aria-label="Close Agent OS Co-Drive"
					onclick={onClose}
				>
					<StudioIcon name="close" size={14} />
				</button>
			</div>
		</header>

		<!-- Shared-wheel Authority Switcher + OAEI Depth -->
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

			<div class="segmented compact" role="group" aria-label="OAEI evidence depth">
				<button
					type="button"
					class="seg-btn"
					class:active={depth === 'L1'}
					aria-pressed={depth === 'L1'}
					onclick={() => (depth = 'L1')}
				>
					L1
				</button>
				<button
					type="button"
					class="seg-btn"
					class:active={depth === 'L2'}
					aria-pressed={depth === 'L2'}
					onclick={() => (depth = 'L2')}
				>
					L2
				</button>
				<button
					type="button"
					class="seg-btn"
					class:active={depth === 'L3'}
					aria-pressed={depth === 'L3'}
					onclick={() => (depth = 'L3')}
				>
					L3
				</button>
			</div>
		</div>

		<!-- Live Operator Telemetry Context Bar -->
		<div class="telemetry-strip" data-testid="codrive-telemetry-strip">
			<div class="telemetry-meta">
				<span class="telemetry-label">Agent sees</span>
				<span class="telemetry-value">
					{#if telemetry}
						{telemetry.station}{#if telemetry.selectedTitle} · {telemetry.selectedTitle}{/if}{#if telemetry.player} · {telemetry.player.currentTime.toFixed(1)}s{/if}{#if telemetry.pointer && signalsEnabled} · ({telemetry.pointer.xPct.toFixed(0)}%,{telemetry.pointer.yPct.toFixed(0)}%){/if}
					{:else}
						Connecting…
					{/if}
				</span>
			</div>
			<button
				type="button"
				class="signals-toggle"
				class:on={backendPanelOpen || Boolean(backend && (backend.provider === 'gemini' || backend.provider === 'openrouter') && backend.ready)}
				aria-expanded={backendPanelOpen}
				data-testid="codrive-backend-toggle"
				onclick={() => (backendPanelOpen = !backendPanelOpen)}
				title="Configure Agent LLM backend (Google Gemini, OpenRouter, Local Director, or External MCP)"
			>
				Backend
			</button>
			<button
				type="button"
				class="signals-toggle"
				class:on={signalsEnabled}
				aria-pressed={signalsEnabled}
				data-testid="codrive-signals-toggle"
				onclick={() => void onToggleSignals(!signalsEnabled)}
				title="Stream pointer, hover target, and station telemetry to connected agents"
			>
				{signalsEnabled ? 'Signals: Live' : 'Signals: Off'}
			</button>
		</div>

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
				<span>Human holds the wheel — agent UI driving paused.</span>
			</div>
		{/if}

		<!-- Unified Live Chat + OAEI Receipts + Approval Cards -->
		<div class="chat-feed" bind:this={feedEl}>
			{#if chatEntries.length === 0}
				<div class="empty-chat">
					<p>
						Shared channel for you, internal Director, and any external MCP agent attached to
						<code>/api/mcp</code>.
					</p>
					<p class="empty-hint">
						Point at any clip or control and ask to inspect, fix, research, or re-brand.
					</p>
				</div>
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
						{#if depth === 'L1'}
							<div class="oaei-chip {entry.receipt.status}">
								{entry.receipt.layer1}
							</div>
						{:else if depth === 'L2'}
							<div class="oaei-detail">
								<div class="oaei-detail-head">
									<code>{entry.receipt.tool}</code>
									<span>{entry.receipt.executionLatencyMs}ms</span>
								</div>
								<pre>{JSON.stringify(entry.receipt.layer2.args, null, 2)}</pre>
							</div>
						{:else}
							<div class="oaei-detail">
								<div class="oaei-detail-head">
									<code>{entry.receipt.receiptId}</code>
									<span>{entry.receipt.authorityTier} · {entry.receipt.drivingMode}</span>
								</div>
								<pre>{JSON.stringify(entry.receipt.layer3, null, 2)}</pre>
							</div>
						{/if}
					{/if}

					{#if entry.prompt}
						{@const card = entry.prompt}
						<div class="prompt-card" data-testid={`codrive-prompt-${card.promptId}`}>
							<div class="prompt-head">
								<strong>{card.title}</strong>
								<span class="prompt-status {card.status}">{card.status}</span>
							</div>
							{#if card.status === 'pending'}
								<div class="prompt-options">
									{#each card.options as opt (opt.id)}
										<button
											type="button"
											class="prompt-opt-btn {opt.tone ?? 'neutral'}"
											disabled={busyPromptId === card.promptId}
											onclick={() => void respond(card, opt.id)}
										>
											{opt.label}
										</button>
									{/each}
								</div>
							{:else if card.selectedOptionId}
								<div class="prompt-resolved">Selected: {card.selectedOptionId}</div>
							{/if}
						</div>
					{/if}
				</article>
			{/each}

			{#if sending}
				<div class="thinking-pill" role="status">
					Thinking &amp; running tools…
				</div>
			{/if}
			{#if sendError}
				<div class="error-banner" role="alert">
					{sendError}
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
				placeholder="Guide agent or ask about this clip…"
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
		.codrive-rail {
			position: fixed;
			top: var(--shell-topbar-height);
			right: 0;
			bottom: 0;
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
		min-width: 0;
	}

	.agent-dot {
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
	}

	.rail-sub {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		max-width: 175px;
	}

	.rail-head-actions {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-shrink: 0;
	}

	.wheel-btn {
		padding: 4px 9px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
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

	.backend-drawer {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 12px;
		background: var(--color-surface-card);
		border-bottom: 1px solid var(--color-border-subtle);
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

	.thinking-pill {
		align-self: flex-start;
		padding: 5px 10px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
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

	.oaei-chip {
		padding: 4px 8px;
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-border-subtle);
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
	}

	.oaei-chip.refused {
		border-color: var(--color-status-danger);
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

	.oaei-detail-head {
		display: flex;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 4px;
		color: var(--color-text-muted);
	}

	.oaei-detail pre {
		margin: 0;
		white-space: pre-wrap;
		word-break: break-word;
		color: var(--color-text-secondary);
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

	.prompt-options {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.prompt-opt-btn {
		padding: 5px 10px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-card);
		color: var(--color-text-primary);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
	}

	.prompt-opt-btn.primary {
		border-color: var(--color-accent-interactive);
		background: var(--color-accent-interactive);
		color: var(--color-surface-sunken);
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

	.quick-chip:hover {
		border-color: var(--color-accent-interactive);
		color: var(--color-text-primary);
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
		color: var(--color-surface-sunken);
		font-size: var(--text-xs);
		font-weight: var(--weight-bold);
		cursor: pointer;
	}

	.composer-send:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
</style>
