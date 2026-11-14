<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { Button } from '$lib/components/ui';
	import { onDestroy } from 'svelte';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import { readDirectorReply } from '$lib/agent/client';

	export type OaeiDepth = 'L1' | 'L2' | 'L3';

	interface ChatMessage {
		id: string;
		sender: 'user' | 'agent';
		text: string;
		timestamp: string;
		receiptId?: string;
		layer1?: string;
		layer2?: {
			action?: string;
			payload?: Record<string, unknown>;
			tool?: string;
			stateSnapshot?: Record<string, unknown>;
		};
		layer3?: {
			receiptId?: string;
			timestamp?: string;
			agentId?: string;
			trustTier?: string;
			doorUrl?: string;
			executionLatencyMs?: number;
		};
		kymIdentity?: {
			agentId?: string;
			role?: string;
			trustTier?: string;
			authorityScope?: string[];
		};
		toolCall?: {
			name: string;
			args: Record<string, unknown>;
			status: 'completed' | 'running' | 'proposed';
		};
		picker?: {
			question: string;
			options: Array<{ id: string; label: string; description: string }>;
		};
	}

	interface Props {
		isOpen?: boolean;
		onClose?: () => void;
		onAction?: (action: { type: string; payload?: Record<string, unknown> }) => void;
		canvasState?: Record<string, unknown>;
	}

	let { isOpen = true, onClose, onAction, canvasState = {} }: Props = $props();

	// OAEI Depth Mode: L1 (Outcome), L2 (Directorial Specs), L3 (Cryptographic Forensics & Receipts)
	let activeDepth = $state<OaeiDepth>('L1');

	// No audio analysis runs in this component, so there is no meter to show.
	// A fabricated meter is worse than none — the operator would read a random
	// number as measured loudness. Transport state is real, so it is shown instead.
	let isPlaying = $derived(Boolean(canvasState.isPlaying));

	let messages = $state<ChatMessage[]>([
		{
			id: 'msg-init',
			sender: 'agent',
			text: 'Preview and edit your compilation draft here. Source branding and review holds stay intact. You approve the final export.',
			timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
			layer1: 'Director Co-Pilot ready.',
			layer2: {
				action: 'system_ready',
				tool: 'none',
				payload: {}
			},
			picker: {
				question: 'Draft controls',
				options: [
					{
						id: 'opt-list',
						label: 'List saved drafts',
						description: 'Show canonical compilation draft choices'
					},
					{
						id: 'opt-load',
						label: 'Load draft 1',
						description: 'Open full-length sources with review holds'
					},
					{
						id: 'opt-save',
						label: 'Save draft',
						description: 'Save a new immutable revision, not an approval'
					},
					{
						id: 'opt-help',
						label: 'Show capabilities',
						description: 'Read-only; no render or export'
					}
				]
			}
		}
	]);

	let inputText = $state('');
	let isSending = $state(false);
	let chatContainer = $state<HTMLElement | null>(null);
	let requestAbort: AbortController | undefined;
	let clipboardStatus = $state('');
	onDestroy(() => requestAbort?.abort());

	function scrollToBottom(): void {
		if (chatContainer) {
			setTimeout(() => {
				if (chatContainer) chatContainer.scrollTop = chatContainer.scrollHeight;
			}, 50);
		}
	}

	async function sendMessage(textToSend?: string): Promise<void> {
		const text = (textToSend || inputText).trim();
		if (!text || isSending) return;

		const userMsg: ChatMessage = {
			id: `user-${Date.now()}`,
			sender: 'user',
			text,
			timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
		};

		messages = [...messages, userMsg];
		inputText = '';
		isSending = true;
		scrollToBottom();

		try {
			requestAbort = new AbortController();
			const res = await fetch('/api/agent/chat', {
				method: 'POST',
				signal: AbortSignal.any([requestAbort.signal, AbortSignal.timeout(20000)]),
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					message: text,
					state: canvasState
				})
			});

			const data = await readDirectorReply(res);
			if (data.ok) {
				const agentMsg: ChatMessage = {
					id: `agent-${Date.now()}`,
					sender: 'agent',
					text: data.action
						? `Canvas request: ${data.action.type.replaceAll('_', ' ')}. The workspace reports its result. No final approval or export was granted.`
						: data.reply,
					timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
					layer1: data.layer1,
					layer2: data.layer2,
					layer3: data.layer3,
					receiptId: data.requestId ?? data.layer3?.requestId,
					kymIdentity: data.kymIdentity,
					toolCall: data.toolCall ?? undefined,
					picker: data.picker ?? undefined
				};
				messages = [...messages, agentMsg];

				// Dispatch action directly to compilation canvas
				if (data.action && onAction) {
					onAction(data.action);
				}
			}
		} catch (err) {
			messages = [
				...messages,
				{
					id: `agent-${Date.now()}`,
					sender: 'agent',
					text: `Request not applied (${err instanceof Error ? (err.name === 'TimeoutError' ? 'director_timeout' : err.message) : 'director_connection_failed'}). Check the local connection, then submit again.`,
					timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
				}
			];
		} finally {
			isSending = false;
			scrollToBottom();
		}
	}

	function handlePickerChoice(option: { id: string; label: string; description: string }): void {
		// One request path only: the validated reply dispatches at most one action.
		void sendMessage(option.label);
	}

	async function copyJson(obj: unknown): Promise<void> {
		try {
			await navigator.clipboard.writeText(JSON.stringify(obj, null, 2));
			clipboardStatus = 'Copied tool inputs.';
		} catch {
			clipboardStatus = 'Copy failed. Select the displayed JSON to copy manually.';
		}
	}

	function formatMessageText(text: string): string {
		const escaped = text
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;')
			.replace(/'/g, '&#39;');
		return escaped
			.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
			.replace(/\*(.*?)\*/g, '<em>$1</em>')
			.replace(/\n/g, '<br/>');
	}
</script>

{#if isOpen}
	<aside class="copilot-drawer" aria-label="AI Master Director & Flow Co-Pilot">
		<!-- Header -->
		<div class="copilot-header">
			<div class="agent-title-row">
				<span class="bot-avatar" aria-hidden="true"><StudioIcon name="command" size={20} /></span>
				<div>
					<div class="agent-name">Director</div>
					<div class="agent-meta">Draft assistant</div>
				</div>
			</div>
			<div class="header-tools">
				<span
					class="status-dot"
					class:green={isPlaying}
					title={isPlaying ? 'Canvas transport: playing' : 'Canvas transport: paused'}
				></span>
				{#if onClose}
					<button
						type="button"
						class="close-drawer-btn"
						onclick={onClose}
						aria-label="Close Director"
						title="Close Co-Pilot"><StudioIcon name="close" /></button
					>
				{/if}
			</div>
		</div>

		<!-- OAEI Multi-Tier Depth Selector -->
		<div class="depth-selector-strip" aria-label="OAEI depth level">
			<span class="depth-label">View</span>
			<div class="depth-button-group">
				<button
					type="button"
					class="depth-btn"
					class:active={activeDepth === 'L1'}
					aria-pressed={activeDepth === 'L1'}
					onclick={() => (activeDepth = 'L1')}
					title="Layer 1: Editorial Directive & Summary"
				>
					Outcome
				</button>
				<button
					type="button"
					class="depth-btn"
					class:active={activeDepth === 'L2'}
					aria-pressed={activeDepth === 'L2'}
					onclick={() => (activeDepth = 'L2')}
					title="Layer 2: Directorial Specs & Timing Parameters"
				>
					Details
				</button>
				<button
					type="button"
					class="depth-btn"
					class:active={activeDepth === 'L3'}
					aria-pressed={activeDepth === 'L3'}
					onclick={() => (activeDepth = 'L3')}
					title="Layer 3: Cryptographic Receipts & DID Forensics"
				>
					Evidence
				</button>
			</div>
		</div>

		<!-- Transport state. This panel has no audio analysis, so it reports the
		     one thing it actually knows rather than a simulated meter. -->
		{#if canvasState.projectId}
			<section class="draft-context" aria-label="Current draft evidence">
				{#if activeDepth === 'L1'}<p>
						{`${String(canvasState.reviewHoldCount)} ${
							Number(canvasState.reviewHoldCount) === 1 ? 'clip with holds' : 'clips with holds'
						} · ${canvasState.draftDirty ? 'Unsaved edits' : 'Saved'}. Final export requires your approval.`}
					</p>
				{:else if activeDepth === 'L2'}<p>
						{String(canvasState.clipCount)} full-length/explicitly trimmed videos · {Number(
							canvasState.totalDuration
						).toFixed(2)} seconds · source branding preserved. This monitor previews sources, not rendered
						transitions.
					</p>
				{:else}<p>
						Canonical SQLite revision {String(canvasState.draftRevision)} · SHA-256 {String(
							canvasState.draftSha256
						)}. Saved-spec digest, not a signed approval receipt.
					</p>{/if}
			</section>
		{/if}
		{#if activeDepth !== 'L1'}
			<div class="audio-dsp-monitor" aria-label="Transport and audio configuration">
				<div class="dsp-metric-group">
					<span class="dsp-title">TRANSPORT</span>
					<div class="vu-visualizer">
						<span class="vu-db-text">{isPlaying ? 'PLAYING' : 'PAUSED'}</span>
					</div>
				</div>

				<div class="dsp-badges">
					<button
						type="button"
						class="dsp-badge"
						class:active={Boolean(canvasState.loudnessNormalize)}
						aria-pressed={Boolean(canvasState.loudnessNormalize)}
						disabled={isSending}
						onclick={() =>
							onAction &&
							onAction({
								type: 'set_loudness_normalize',
								payload: { enabled: !canvasState.loudnessNormalize }
							})}
						title="Toggle ITU-R BS.1770-4 / EBU R128 Loudness Normalization"
					>
						Normalize target
					</button>
					<button
						type="button"
						class="dsp-badge"
						class:active={Boolean(canvasState.autoDucking)}
						aria-pressed={Boolean(canvasState.autoDucking)}
						disabled={isSending}
						onclick={() =>
							onAction &&
							onAction({
								type: 'set_audio_ducking',
								payload: { autoDucking: !canvasState.autoDucking, duckingAmountDb: -16 }
							})}
						title="Toggle Voiceover Sidechain Ducking"
					>
						Ducking {canvasState.autoDucking ? 'on' : 'off'} (depth fixed)
					</button>
				</div>
			</div>

			<!-- Mini Transport Controller Bar -->
			<div class="mini-transport-bar">
				<button
					type="button"
					class="transport-mini-btn"
					onclick={() => onAction && onAction({ type: 'playback_prev_clip' })}
					aria-label="Previous clip"
					title="Previous Clip"
				>
					<StudioIcon name="back" />
				</button>
				<button
					type="button"
					class="transport-mini-btn play-btn"
					onclick={() =>
						onAction &&
						onAction({ type: canvasState.isPlaying ? 'playback_pause' : 'playback_play' })}
					title={canvasState.isPlaying ? 'Pause Playback' : 'Start Playback'}
					aria-label={canvasState.isPlaying ? 'Pause playback' : 'Start playback'}
				>
					<StudioIcon name={canvasState.isPlaying ? 'pause' : 'play'} />
				</button>
				<button
					type="button"
					class="transport-mini-btn"
					onclick={() => onAction && onAction({ type: 'playback_next_clip' })}
					aria-label="Next clip"
					title="Next Clip"
				>
					<StudioIcon name="forward" />
				</button>
				<button
					type="button"
					class="transport-mini-btn"
					onclick={() => onAction && onAction({ type: 'playback_jump_start' })}
					title="Rewind to 00:00.00"
				>
					<StudioIcon name="start" /> Start
				</button>
				<button
					type="button"
					class="transport-mini-btn render-fast-btn"
					onclick={() => sendMessage('Explain export review holds')}
					title="Read-only export requirements"
				>
					Review export
				</button>
			</div>
		{/if}

		<!-- Chat Body / Messages -->
		<div
			class="copilot-body"
			bind:this={chatContainer}
			role="log"
			aria-label="Director conversation"
			aria-live="polite"
			aria-relevant="additions text"
		>
			{#each messages as msg (msg.id)}
				<div
					class="message-bubble"
					class:user={msg.sender === 'user'}
					class:agent={msg.sender === 'agent'}
				>
					<div class="bubble-meta">
						<span class="sender-tag">{msg.sender === 'agent' ? 'DIRECTOR' : 'OPERATOR'}</span>
						<span class="time-tag">{msg.timestamp}</span>
					</div>

					<!-- Layer 1 Text Body (Default) -->
					<div class="bubble-text">
						<!-- eslint-disable-next-line svelte/no-at-html-tags -->
						{@html formatMessageText(msg.text)}
					</div>

					<!-- Layer 2 Directorial & Technical Specs -->
					{#if (activeDepth === 'L2' || activeDepth === 'L3') && msg.sender === 'agent' && msg.layer2}
						<div class="layer2-specs-card">
							<div class="specs-header">
								<span class="specs-badge">L2 DIRECTORIAL SPECS</span>
								{#if activeDepth === 'L3'}<span class="specs-tool"
										>{msg.layer2.tool || 'canvas_directive'}</span
									>{/if}
							</div>
							<div class="specs-grid">
								<div class="spec-item">
									<span class="s-label">Action:</span>
									<span class="s-value">{msg.layer2.action}</span>
								</div>
								<!-- Only what the message actually carries. No canned spec sheet. -->
								{#each Object.entries(msg.layer2.payload ?? {}) as [key, value] (key)}
									<div class="spec-item">
										<span class="s-label">{key}:</span>
										<span class="s-value">{String(value)}</span>
									</div>
								{/each}
								{#if activeDepth === 'L3' && msg.layer2.tool && msg.layer2.tool !== 'none'}
									<div class="spec-item">
										<span class="s-label">Tool:</span>
										<span class="s-value">{msg.layer2.tool}</span>
									</div>
								{/if}
							</div>
						</div>
					{/if}

					<!-- Tool Call Execution Block (ABI Chat Standard) -->
					{#if activeDepth === 'L3' && msg.toolCall}
						<div class="tool-call-block">
							<div class="tool-call-header">
								<span class="tool-icon" aria-hidden="true"><StudioIcon name="settings" /></span>
								<span class="tool-name">{msg.toolCall.name}</span>
								<span class="tool-status" class:running={msg.toolCall.status === 'running'}>
									{msg.toolCall.status === 'running'
										? 'RUNNING...'
										: msg.toolCall.status === 'proposed'
											? 'PROPOSED — NOT EXECUTED'
											: 'COMPLETED'}
								</span>
								<button
									type="button"
									class="copy-tool-btn"
									onclick={() => copyJson(msg.toolCall?.args)}
									title="Copy tool input JSON"
									aria-label="Copy tool input JSON"
								>
									<StudioIcon name="copy" />
								</button>
							</div>
							<pre class="tool-args-preview"><code
									>{JSON.stringify(msg.toolCall.args, null, 2)}</code
								></pre>
						</div>
					{/if}

					<!-- Layer 3 Cryptographic Receipts & DID Forensics -->
					{#if activeDepth === 'L3' && msg.receiptId}
						<div class="receipt-row">
							<a
								href={`https://product.nexartis.com/receipts/${msg.receiptId}`}
								target="_blank"
								rel="noreferrer"
								class="receipt-chip door-link"
								title={`Open canonical operator door for receipt ${msg.receiptId}`}
							>
								<span class="receipt-icon">🔐</span>
								<span class="receipt-id mono">{msg.receiptId.slice(0, 16)}...</span>
								<span class="receipt-verified">DOOR ↗</span>
							</a>

							{#if activeDepth === 'L3'}
								<div class="layer3-forensic-meta">
									{#if msg.layer3?.agentId ?? msg.kymIdentity?.agentId}
										<span class="meta-tag"
											>KYM: {msg.layer3?.agentId ?? msg.kymIdentity?.agentId}</span
										>
									{/if}
									{#if msg.layer3?.trustTier ?? msg.kymIdentity?.trustTier}
										<span class="meta-tag"
											>Trust: {msg.layer3?.trustTier ?? msg.kymIdentity?.trustTier}</span
										>
									{/if}
									{#if typeof msg.layer3?.executionLatencyMs === 'number'}
										<span class="meta-tag">Latency: {msg.layer3.executionLatencyMs}ms</span>
									{/if}
								</div>
							{/if}
						</div>
					{/if}

					<!-- Interactive Option Picker (ABI Chat Standard) -->
					{#if msg.picker}
						<div class="picker-container">
							<div class="picker-question">{msg.picker.question}</div>
							<div class="picker-options">
								{#each msg.picker.options as opt (opt.id)}
									<button
										type="button"
										class="picker-btn"
										disabled={isSending}
										aria-label={opt.label}
										title={opt.description}
										onclick={() => handlePickerChoice(opt)}
									>
										<span class="picker-btn-title">{opt.label}</span>
										{#if activeDepth !== 'L1'}<span class="picker-btn-desc">{opt.description}</span
											>{/if}
									</button>
								{/each}
							</div>
						</div>
					{/if}
				</div>
			{/each}

			{#if isSending}
				<div class="message-bubble agent typing-indicator">
					<span class="typing-dot"></span>
					<span class="typing-dot"></span>
					<span class="typing-dot"></span>
					<span class="typing-label" role="status">Checking request…</span>
				</div>
			{/if}
		</div>

		<!-- Quick Suggestion Chips -->
		<details class="command-choices">
			<summary>More commands</summary>
			<div class="chips-bar">
				{#if !canvasState.projectId}
					<button type="button" class="chip" onclick={() => sendMessage('Apply broadcast prime')}
						>📻 Prime</button
					>
					<button type="button" class="chip" onclick={() => sendMessage('Fast teaser')}
						>⚡ Teaser</button
					>
					<button type="button" class="chip" onclick={() => sendMessage('Ambient flow')}
						>🌊 Ambient</button
					>
					<button type="button" class="chip" onclick={() => sendMessage('Premiere showcase')}
						>🏆 Showcase</button
					>
				{/if}
				<button
					type="button"
					class="chip showrunner-chip"
					title="1-Click Package is operator-owned; the Director cannot package or export"
					onclick={() => sendMessage('Showrunner 1-click package')}>🛰️ 1-Click Package</button
				>
				<button
					type="button"
					class="chip showrunner-chip"
					title="Opens the Command station; the Director cannot assign work"
					onclick={() => sendMessage('Auto-distribute workload to team')}>👥 Command</button
				>
				<button
					type="button"
					class="chip showrunner-chip"
					title="Opens the Downloads station; the Director cannot queue downloads"
					onclick={() => sendMessage('Batch download approved')}>⬇️ Downloads</button
				>
				<button
					type="button"
					class="chip showrunner-chip"
					title="Opens the Command station; splits are not computed here"
					onclick={() => sendMessage('Rebalance split sheets')}>📜 Command</button
				>
				<button type="button" class="chip" onclick={() => sendMessage('Shuffle clips')}
					>🎲 Shuffle</button
				>
				<button
					type="button"
					class="chip"
					onclick={() => sendMessage('Auto choreograph transitions')}>✨ Transitions</button
				>
				<button type="button" class="chip" onclick={() => sendMessage('Ducking -16dB')}
					>🦆 Duck -16dB</button
				>
				<button type="button" class="chip" onclick={() => sendMessage('Toggle 9:16 shorts')}
					>📱 9:16 Shorts</button
				>
				<button
					type="button"
					class="chip render-chip"
					title="Render and export stay operator-owned"
					onclick={() => sendMessage('Explain export review holds')}>Review export</button
				>
			</div>
		</details>
		{#if clipboardStatus}<p class="clipboard-status" role="status">{clipboardStatus}</p>{/if}

		<!-- Command Bar -->
		<div class="copilot-footer">
			<form
				class="input-form"
				onsubmit={(e) => {
					e.preventDefault();
					sendMessage();
				}}
			>
				<input
					type="text"
					bind:value={inputText}
					aria-label="Director request"
					placeholder="Ask about drafts or describe an edit…"
					disabled={isSending}
				/>
				<Button size="sm" variant="primary" type="submit" disabled={isSending || !inputText.trim()}>
					<span>Send</span>
				</Button>
			</form>
		</div>
	</aside>
{/if}

<style>
	.copilot-drawer {
		display: flex;
		flex-direction: column;
		width: 100%;
		min-width: 0;
		min-height: 0;
		overflow: hidden;
		background: var(--color-surface-bg);
		border-left: 1px solid var(--color-border-subtle);
		height: 100%;
		z-index: 40;
		box-shadow: none;
		position: relative;
	}

	.copilot-header {
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 12px 16px;
		background: var(--color-surface-card);
		border-bottom: 1px solid var(--color-border-subtle);
	}

	.agent-title-row {
		display: flex;
		align-items: center;
		gap: 10px;
	}

	.bot-avatar {
		font-size: 1.4rem;
	}

	.agent-name {
		font-size: 0.9rem;
		font-weight: 700;
		color: var(--color-text-primary);
	}

	.agent-meta {
		font-size: 0.68rem;
		color: var(--color-text-muted);
		font-family: var(--font-mono);
	}

	.header-tools {
		display: flex;
		align-items: center;
		gap: 10px;
	}

	.status-dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
	}

	.status-dot.green {
		background: var(--color-status-ok);
		box-shadow: 0 0 8px var(--color-status-ok);
	}

	.close-drawer-btn {
		background: transparent;
		border: none;
		color: var(--color-text-muted);
		font-size: 1rem;
		cursor: pointer;
		padding: 2px 6px;
		border-radius: 4px;
	}

	.close-drawer-btn:hover {
		color: var(--color-text-primary);
		background: var(--color-border-subtle);
	}

	/* OAEI Depth Selector */
	.depth-selector-strip {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 6px 14px;
		background: var(--color-surface-bg);
		border-bottom: 1px solid var(--color-border-subtle);
	}

	.depth-label {
		font-family: var(--font-mono);
		font-size: 0.65rem;
		font-weight: 700;
		color: var(--color-text-muted);
		letter-spacing: 0.05em;
	}

	.depth-button-group {
		display: flex;
		align-items: center;
		gap: 4px;
	}

	.depth-btn {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-muted);
		font-family: var(--font-mono);
		font-size: 0.65rem;
		font-weight: 600;
		padding: 2px 8px;
		border-radius: 4px;
		cursor: pointer;
		transition: all 0.15s ease;
	}

	.depth-btn:hover {
		color: var(--color-text-primary);
		border-color: var(--color-border-strong);
	}

	.depth-btn.active {
		background: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive);
		color: var(--color-text-inverse);
	}

	/* Audio DSP Monitor */
	.draft-context {
		padding: 8px 14px;
		font-size: 0.75rem;
		line-height: 1.4;
		overflow-wrap: anywhere;
	}

	.draft-context p {
		margin: 0;
	}

	.audio-dsp-monitor {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 6px 14px;
		background: var(--color-surface-bg);
		border-bottom: 1px solid var(--color-border-subtle);
	}

	.dsp-metric-group {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.dsp-title {
		font-family: var(--font-mono);
		font-size: 0.62rem;
		font-weight: 700;
		color: var(--color-accent-interactive);
		letter-spacing: 0.05em;
	}

	.vu-visualizer {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.vu-db-text {
		font-family: var(--font-mono);
		font-size: 0.62rem;
		color: var(--color-text-muted);
		font-weight: 600;
		width: 62px;
	}

	.dsp-badges {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.dsp-badge {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-muted);
		font-family: var(--font-mono);
		font-size: 0.62rem;
		font-weight: 600;
		padding: 2px 6px;
		border-radius: 4px;
		cursor: pointer;
		transition: all 0.15s ease;
	}

	.dsp-badge.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive);
		color: var(--color-accent-interactive);
	}

	/* Mini Transport Bar */
	.mini-transport-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 6px 14px;
		background: var(--color-surface-card);
		border-bottom: 1px solid var(--color-border-subtle);
		gap: 6px;
	}

	.transport-mini-btn {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-secondary);
		font-size: 0.72rem;
		font-weight: 600;
		padding: 4px 8px;
		border-radius: 5px;
		cursor: pointer;
		transition: all 0.15s ease;
		display: inline-flex;
		align-items: center;
		justify-content: center;
	}

	.transport-mini-btn:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.transport-mini-btn.play-btn {
		background: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive);
		color: var(--color-surface-bg);
		font-weight: 700;
		padding: 4px 12px;
	}

	.transport-mini-btn.render-fast-btn {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		font-family: var(--font-mono);
		font-weight: 700;
		font-size: 0.65rem;
		margin-left: auto;
	}

	.transport-mini-btn.render-fast-btn:hover {
		background: var(--color-accent-interactive);
		color: var(--color-text-primary);
	}

	/* Body & Messages */
	.copilot-body {
		flex: 1;
		min-height: 0;
		padding: 14px;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.message-bubble {
		display: flex;
		flex-direction: column;
		gap: 6px;
		max-width: 95%;
		border-radius: 8px;
		padding: 10px 12px;
		font-size: 0.82rem;
		line-height: 1.45;
	}

	.message-bubble.agent {
		align-self: flex-start;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-primary);
	}

	.message-bubble.user {
		align-self: flex-end;
		background: var(--color-surface-card);
		border: 1px solid var(--color-accent-interactive);
		color: var(--color-text-primary);
	}

	.bubble-meta {
		display: flex;
		justify-content: space-between;
		font-size: 0.65rem;
		color: var(--color-text-muted);
		font-weight: 600;
	}

	.message-bubble.user .sender-tag {
		color: var(--color-accent-interactive);
	}

	.message-bubble.agent .sender-tag {
		color: var(--color-accent-interactive);
	}

	.bubble-text {
		color: var(--color-text-primary);
	}

	/* Layer 2 Directorial Specs */
	.layer2-specs-card {
		background: var(--color-surface-bg);
		border: 1px solid var(--color-border-subtle);
		border-radius: 6px;
		padding: 8px 10px;
		margin-top: 4px;
	}

	.specs-header {
		display: flex;
		justify-content: space-between;
		font-family: var(--font-mono);
		font-size: 0.65rem;
		font-weight: 700;
		color: var(--color-accent-interactive);
		margin-bottom: 6px;
	}

	.specs-tool {
		color: var(--color-text-muted);
	}

	.specs-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 4px 10px;
		font-size: 0.7rem;
	}

	.spec-item {
		display: flex;
		justify-content: space-between;
		gap: 4px;
	}

	.s-label {
		color: var(--color-text-muted);
		font-weight: 600;
	}

	.s-value {
		color: var(--color-text-secondary);
		font-family: var(--font-mono);
	}

	/* Tool Call Block */
	.tool-call-block {
		background: var(--color-surface-bg);
		border: 1px solid var(--color-border-subtle);
		border-radius: 6px;
		padding: 8px 10px;
		margin-top: 4px;
	}

	.tool-call-header {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 0.72rem;
		font-weight: 600;
	}

	.tool-name {
		color: var(--color-accent-interactive);
		font-family: var(--font-mono);
	}

	.tool-status {
		margin-left: auto;
		font-size: 0.65rem;
		font-family: var(--font-mono);
		color: var(--color-status-ok);
	}

	.tool-status.running {
		color: var(--color-status-warn);
	}

	.copy-tool-btn {
		background: transparent;
		border: none;
		color: var(--color-text-muted);
		cursor: pointer;
		font-size: 0.7rem;
		padding: 0 4px;
	}

	.copy-tool-btn:hover {
		color: var(--color-text-primary);
	}

	.tool-args-preview {
		background: var(--color-surface-bg);
		border-radius: 4px;
		padding: 6px;
		font-family: var(--font-mono);
		font-size: 0.68rem;
		color: var(--color-text-secondary);
		margin: 6px 0 0;
		overflow-x: auto;
		max-height: 120px;
	}

	/* Layer 3 Receipts & Forensics */
	.receipt-row {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin-top: 4px;
	}

	.receipt-chip {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-strong);
		color: var(--color-text-secondary);
		padding: 3px 8px;
		border-radius: 12px;
		font-size: 0.68rem;
		text-decoration: none;
		align-self: flex-start;
	}

	.receipt-verified {
		color: var(--color-status-ok);
		font-weight: 700;
		font-size: 0.62rem;
	}

	.layer3-forensic-meta {
		display: flex;
		align-items: center;
		gap: 6px;
		font-family: var(--font-mono);
		font-size: 0.62rem;
		color: var(--color-text-muted);
	}

	.meta-tag {
		background: var(--color-surface-card);
		padding: 1px 5px;
		border-radius: 3px;
		border: 1px solid var(--color-border-subtle);
	}

	/* Interactive Picker */
	.picker-container {
		background: var(--color-surface-bg);
		border: 1px solid var(--color-border-strong);
		border-radius: 6px;
		padding: 10px;
		margin-top: 6px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.picker-question {
		font-size: 0.75rem;
		font-weight: 600;
		color: var(--color-text-primary);
	}

	.picker-options {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 6px;
	}

	.picker-btn {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: 6px;
		padding: 8px 10px;
		cursor: pointer;
		text-align: left;
		transition: all 0.15s ease;
	}

	.picker-btn:hover {
		background: var(--color-surface-overlay);
		border-color: var(--color-accent-interactive);
	}

	.picker-btn-title {
		font-size: 0.78rem;
		font-weight: 700;
		color: var(--color-accent-interactive);
	}

	.picker-btn-desc {
		font-size: 0.68rem;
		color: var(--color-text-muted);
		margin-top: 2px;
	}

	/* Typing Indicator */
	.typing-indicator {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 8px 12px;
	}

	.typing-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: var(--color-accent-interactive);
		animation: pulse 1s infinite alternate;
	}

	.typing-dot:nth-child(2) {
		animation-delay: 0.2s;
	}
	.typing-dot:nth-child(3) {
		animation-delay: 0.4s;
	}

	.typing-label {
		font-size: 0.7rem;
		color: var(--color-text-muted);
		font-family: var(--font-mono);
		margin-left: 4px;
	}

	@keyframes pulse {
		from {
			opacity: 0.3;
			transform: scale(0.8);
		}
		to {
			opacity: 1;
			transform: scale(1.1);
		}
	}

	/* Quick Chips */
	.chips-bar {
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
		max-height: 150px;
		overflow: auto;
		padding: 8px 14px;
		background: var(--color-surface-bg);
		border-top: 1px solid var(--color-border-subtle);
		white-space: nowrap;
	}

	.chip {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-secondary);
		font-size: 0.72rem;
		font-weight: 600;
		padding: 4px 10px;
		border-radius: 14px;
		cursor: pointer;
		transition: all 0.15s ease;
		flex-shrink: 0;
	}

	.chip:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
		border-color: var(--color-accent-interactive);
	}

	.chip.showrunner-chip {
		border-color: var(--color-border-strong);
		color: var(--color-text-secondary);
	}

	.chip.showrunner-chip:hover {
		background: var(--color-surface-overlay);
	}

	.chip.render-chip {
		border-color: var(--color-accent-interactive);
		color: var(--color-accent-interactive);
		font-weight: 700;
	}

	.chip.render-chip:hover {
		background: var(--color-accent-interactive);
		color: var(--color-text-primary);
	}

	/* Footer Command Bar */
	.copilot-footer {
		padding: 10px 14px 14px;
		background: var(--color-surface-card);
		border-top: 1px solid var(--color-border-subtle);
	}

	.input-form {
		display: flex;
		gap: 8px;
	}

	.input-form input {
		flex: 1;
		min-width: 0;
		background: var(--color-surface-bg);
		border: 1px solid var(--color-border-subtle);
		border-radius: 6px;
		padding: 8px 12px;
		color: var(--color-text-primary);
		font-size: 0.82rem;
		outline: none;
	}

	.input-form input:focus {
		border-color: var(--color-accent-interactive);
	}
	.command-choices summary {
		padding: 0.5rem 1rem;
		min-height: 44px;
		cursor: pointer;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}
	.clipboard-status {
		margin: 0;
		padding: 0.5rem 1rem;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
	}
	.depth-btn,
	.close-drawer-btn,
	.transport-mini-btn,
	.dsp-badge,
	.copy-tool-btn,
	.picker-btn,
	.chip {
		min-height: 44px;
	}
	.close-drawer-btn,
	.copy-tool-btn {
		min-width: 44px;
	}
	.picker-btn:disabled {
		opacity: 0.5;
		cursor: wait;
	}
	.depth-label,
	.bubble-meta,
	.s-label,
	.layer3-forensic-meta {
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}
	.agent-meta,
	.depth-btn,
	.picker-btn-title,
	.picker-btn-desc,
	.typing-label,
	.chip {
		font-size: var(--text-xs);
	}
	.message-bubble {
		max-width: 100%;
	}
</style>
