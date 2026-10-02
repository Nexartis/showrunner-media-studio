<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { Button } from '$lib/components/ui';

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
			text: 'Media Studio draft controls are ready. List, load and save weekly drafts, select clips, and edit sequence or transitions. Source branding and review holds are preserved. Final approval and export remain with the operator.',
			timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
			layer1: 'Director Co-Pilot ready.',
			layer2: {
				action: 'system_ready',
				tool: 'none',
				payload: {}
			},
			picker: {
				question: 'Quick Directorial Starters:',
				options: [
					{
						id: 'opt-list',
						label: 'List saved drafts',
						description: 'Show canonical weekly draft choices'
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
			const res = await fetch('/api/agent/chat', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					message: text,
					state: canvasState
				})
			});

			const data = await res.json();
			if (data.ok) {
				const agentMsg: ChatMessage = {
					id: `agent-${Date.now()}`,
					sender: 'agent',
					text: data.reply,
					timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
					receiptId: data.receiptId,
					layer1: data.layer1,
					layer2: data.layer2,
					layer3: data.layer3,
					kymIdentity: data.kymIdentity,
					toolCall: data.toolCall,
					picker: data.picker
				};
				messages = [...messages, agentMsg];

				// Dispatch action directly to compilation canvas
				if (data.action && onAction) {
					onAction(data.action);
				}
			} else {
				messages = [
					...messages,
					{
						id: `agent-${Date.now()}`,
						sender: 'agent',
						text: `Error processing directive: ${data.error || 'Unknown error'}`,
						timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
					}
				];
			}
		} catch (err) {
			messages = [
				...messages,
				{
					id: `agent-${Date.now()}`,
					sender: 'agent',
					text: `Network or host communication error: ${err instanceof Error ? err.message : String(err)}`,
					timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
				}
			];
		} finally {
			isSending = false;
			scrollToBottom();
		}
	}

	function handlePickerChoice(option: { id: string; label: string; description: string }): void {
		// Immediately trigger local canvas action if matched
		if (onAction) {
			if (option.id === 'opt-prime') {
				onAction({ type: 'apply_smart_mix', payload: { mode: 'broadcast-prime' } });
			} else if (option.id === 'opt-teaser') {
				onAction({ type: 'apply_smart_mix', payload: { mode: 'fast-teaser' } });
			} else if (option.id === 'opt-render') {
				onAction({ type: 'render_master', payload: { encoder: 'mac-hardware-h264' } });
			} else if (option.id === 'opt-duck') {
				onAction({
					type: 'set_audio_ducking',
					payload: { autoDucking: true, duckingAmountDb: -16 }
				});
			} else if (option.id === 'opt-one-click') {
				onAction({
					type: 'showrunner_one_click_package',
					payload: { smartMixMode: 'broadcast-prime' }
				});
			}
		}
		sendMessage(option.label);
	}

	function copyJson(obj: unknown): void {
		navigator.clipboard.writeText(JSON.stringify(obj, null, 2));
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
				<span class="bot-avatar">🤖</span>
				<div>
					<div class="agent-name">AI Master Director</div>
					<div class="agent-meta">Director Co-Pilot · Canvas Control</div>
				</div>
			</div>
			<div class="header-tools">
				<span
					class="status-dot"
					class:green={isPlaying}
					title={isPlaying ? 'Canvas transport: playing' : 'Canvas transport: paused'}
				></span>
				{#if onClose}
					<button type="button" class="close-drawer-btn" onclick={onClose} title="Close Co-Pilot"
						>✕</button
					>
				{/if}
			</div>
		</div>

		<!-- OAEI Multi-Tier Depth Selector -->
		<div class="depth-selector-strip" aria-label="OAEI depth level">
			<span class="depth-label">OAEI DEPTH:</span>
			<div class="depth-button-group">
				<button
					type="button"
					class="depth-btn"
					class:active={activeDepth === 'L1'}
					onclick={() => (activeDepth = 'L1')}
					title="Layer 1: Editorial Directive & Summary"
				>
					L1 Outcome
				</button>
				<button
					type="button"
					class="depth-btn"
					class:active={activeDepth === 'L2'}
					onclick={() => (activeDepth = 'L2')}
					title="Layer 2: Directorial Specs & Timing Parameters"
				>
					L2 Specs
				</button>
				<button
					type="button"
					class="depth-btn"
					class:active={activeDepth === 'L3'}
					onclick={() => (activeDepth = 'L3')}
					title="Layer 3: Cryptographic Receipts & DID Forensics"
				>
					L3 Receipts
				</button>
			</div>
		</div>

		<!-- Transport state. This panel has no audio analysis, so it reports the
		     one thing it actually knows rather than a simulated meter. -->
		{#if canvasState.projectId}
			<section class="draft-context" aria-label="Current draft evidence">
				{#if activeDepth === 'L1'}<p>
						{String(canvasState.draftTitle)} · {String(canvasState.reviewHoldCount)} review holds · {canvasState.draftDirty
							? 'Unsaved edits'
							: 'Saved'}. Final approval/export remain operator-owned.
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
		<div class="audio-dsp-monitor" aria-label="Transport and audio status">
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
					onclick={() =>
						onAction &&
						onAction({
							type: 'set_loudness_normalize',
							payload: { enabled: !canvasState.loudnessNormalize }
						})}
					title="Toggle ITU-R BS.1770-4 / EBU R128 Loudness Normalization"
				>
					🔊 -14 LUFS
				</button>
				<button
					type="button"
					class="dsp-badge"
					class:active={Boolean(canvasState.autoDucking)}
					onclick={() =>
						onAction &&
						onAction({
							type: 'set_audio_ducking',
							payload: { autoDucking: !canvasState.autoDucking, duckingAmountDb: -16 }
						})}
					title="Toggle Voiceover Sidechain Ducking"
				>
					🦆 {canvasState.duckingAmountDb || -16}dB Duck
				</button>
			</div>
		</div>

		<!-- Mini Transport Controller Bar -->
		<div class="mini-transport-bar">
			<button
				type="button"
				class="transport-mini-btn"
				onclick={() => onAction && onAction({ type: 'playback_prev_clip' })}
				title="Previous Clip"
			>
				⏮
			</button>
			<button
				type="button"
				class="transport-mini-btn play-btn"
				onclick={() =>
					onAction &&
					onAction({ type: canvasState.isPlaying ? 'playback_pause' : 'playback_play' })}
				title={canvasState.isPlaying ? 'Pause Playback' : 'Start Playback'}
			>
				{canvasState.isPlaying ? '⏸' : '▶'}
			</button>
			<button
				type="button"
				class="transport-mini-btn"
				onclick={() => onAction && onAction({ type: 'playback_next_clip' })}
				title="Next Clip"
			>
				⏭
			</button>
			<button
				type="button"
				class="transport-mini-btn"
				onclick={() => onAction && onAction({ type: 'playback_jump_start' })}
				title="Rewind to 00:00.00"
			>
				⏱ 00:00
			</button>
			<button
				type="button"
				class="transport-mini-btn render-fast-btn"
				onclick={() =>
					onAction &&
					onAction({ type: 'render_master', payload: { encoder: 'mac-hardware-h264' } })}
				title="Request a master render"
			>
				⚡ Render Master
			</button>
		</div>

		<!-- Chat Body / Messages -->
		<div class="copilot-body" bind:this={chatContainer}>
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
								<span class="specs-tool">{msg.layer2.tool || 'canvas_directive'}</span>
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
								{#if msg.layer2.tool && msg.layer2.tool !== 'none'}
									<div class="spec-item">
										<span class="s-label">Tool:</span>
										<span class="s-value">{msg.layer2.tool}</span>
									</div>
								{/if}
							</div>
						</div>
					{/if}

					<!-- Tool Call Execution Block (ABI Chat Standard) -->
					{#if msg.toolCall}
						<div class="tool-call-block">
							<div class="tool-call-header">
								<span class="tool-icon">⚙️</span>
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
									title="Copy Tool Input JSON"
								>
									📋
								</button>
							</div>
							{#if activeDepth === 'L2' || activeDepth === 'L3'}
								<pre class="tool-args-preview"><code
										>{JSON.stringify(msg.toolCall.args, null, 2)}</code
									></pre>
							{/if}
						</div>
					{/if}

					<!-- Layer 3 Cryptographic Receipts & DID Forensics -->
					{#if (activeDepth === 'L3' || msg.receiptId) && msg.receiptId}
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
									{#if msg.layer3?.agentId}
										<span class="meta-tag">KYM: {msg.layer3.agentId}</span>
									{/if}
									{#if msg.layer3?.trustTier}
										<span class="meta-tag">Trust: {msg.layer3.trustTier}</span>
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
									<button type="button" class="picker-btn" onclick={() => handlePickerChoice(opt)}>
										<span class="picker-btn-title">{opt.label}</span>
										<span class="picker-btn-desc">{opt.description}</span>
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
					<span class="typing-label">Executing directive on compilation canvas...</span>
				</div>
			{/if}
		</div>

		<!-- Quick Suggestion Chips -->
		<div class="chips-bar">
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
			<button
				type="button"
				class="chip showrunner-chip"
				onclick={() => sendMessage('Showrunner 1-click package')}>🛰️ 1-Click Pkg</button
			>
			<button
				type="button"
				class="chip showrunner-chip"
				onclick={() => sendMessage('Auto-distribute workload to team')}>👥 Auto-Assign</button
			>
			<button
				type="button"
				class="chip showrunner-chip"
				onclick={() => sendMessage('Batch download approved')}>⬇️ Downloads</button
			>
			<button
				type="button"
				class="chip showrunner-chip"
				onclick={() => sendMessage('Rebalance split sheets')}>📜 Splits</button
			>
			<button type="button" class="chip" onclick={() => sendMessage('Shuffle clips')}
				>🎲 Shuffle</button
			>
			<button type="button" class="chip" onclick={() => sendMessage('Auto choreograph transitions')}
				>✨ Transitions</button
			>
			<button type="button" class="chip" onclick={() => sendMessage('Ducking -16dB')}
				>🦆 Duck -16dB</button
			>
			<button type="button" class="chip" onclick={() => sendMessage('Toggle 9:16 shorts')}
				>📱 9:16 Shorts</button
			>
			<button type="button" class="chip roadmap-chip" onclick={() => sendMessage('Open roadmap')}
				>🗺️ Roadmap</button
			>
			<button
				type="button"
				class="chip render-chip"
				onclick={() => sendMessage('Render master now')}>🚀 Render</button
			>
		</div>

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
					placeholder="Direct the compilation (e.g. 'Move bug to left', 'Render master')..."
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
		background: #0b0d14;
		border-left: 1px solid #1f2430;
		height: 100%;
		z-index: 40;
		box-shadow: -8px 0 24px rgba(0, 0, 0, 0.6);
		position: relative;
	}

	.copilot-header {
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 12px 16px;
		background: #10131d;
		border-bottom: 1px solid #1f2430;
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
		color: #ffffff;
	}

	.agent-meta {
		font-size: 0.68rem;
		color: #a1a1aa;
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
		background: #22c55e;
		box-shadow: 0 0 8px #22c55e;
	}

	.close-drawer-btn {
		background: transparent;
		border: none;
		color: #a1a1aa;
		font-size: 1rem;
		cursor: pointer;
		padding: 2px 6px;
		border-radius: 4px;
	}

	.close-drawer-btn:hover {
		color: #ffffff;
		background: #27272a;
	}

	/* OAEI Depth Selector */
	.depth-selector-strip {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 6px 14px;
		background: #090a0f;
		border-bottom: 1px solid #1a1e29;
	}

	.depth-label {
		font-family: var(--font-mono);
		font-size: 0.65rem;
		font-weight: 700;
		color: #71717a;
		letter-spacing: 0.05em;
	}

	.depth-button-group {
		display: flex;
		align-items: center;
		gap: 4px;
	}

	.depth-btn {
		background: #141722;
		border: 1px solid #272c3d;
		color: #a1a1aa;
		font-family: var(--font-mono);
		font-size: 0.65rem;
		font-weight: 600;
		padding: 2px 8px;
		border-radius: 4px;
		cursor: pointer;
		transition: all 0.15s ease;
	}

	.depth-btn:hover {
		color: #ffffff;
		border-color: #3f475e;
	}

	.depth-btn.active {
		background: #ff582d;
		border-color: #ff582d;
		color: #ffffff;
		box-shadow: 0 0 6px rgba(255, 88, 45, 0.4);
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
		background: #0e111a;
		border-bottom: 1px solid #1a1e29;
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
		color: #38bdf8;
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
		color: #a1a1aa;
		font-weight: 600;
		width: 62px;
	}

	.dsp-badges {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.dsp-badge {
		background: #181c28;
		border: 1px solid #2e3648;
		color: #a1a1aa;
		font-family: var(--font-mono);
		font-size: 0.62rem;
		font-weight: 600;
		padding: 2px 6px;
		border-radius: 4px;
		cursor: pointer;
		transition: all 0.15s ease;
	}

	.dsp-badge.active {
		background: rgba(56, 189, 248, 0.15);
		border-color: #38bdf8;
		color: #38bdf8;
	}

	/* Mini Transport Bar */
	.mini-transport-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 6px 14px;
		background: #121520;
		border-bottom: 1px solid #1f2430;
		gap: 6px;
	}

	.transport-mini-btn {
		background: #181c28;
		border: 1px solid #2e3648;
		color: #d4d4d8;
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
		background: #252e42;
		color: #ffffff;
	}

	.transport-mini-btn.play-btn {
		background: #38bdf8;
		border-color: #7dd3fc;
		color: #09090b;
		font-weight: 700;
		padding: 4px 12px;
	}

	.transport-mini-btn.render-fast-btn {
		background: rgba(255, 88, 45, 0.15);
		border-color: rgba(255, 88, 45, 0.4);
		color: #ff582d;
		font-family: var(--font-mono);
		font-weight: 700;
		font-size: 0.65rem;
		margin-left: auto;
	}

	.transport-mini-btn.render-fast-btn:hover {
		background: #ff582d;
		color: #ffffff;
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
		background: #141824;
		border: 1px solid #242c40;
		color: #e4e4e7;
	}

	.message-bubble.user {
		align-self: flex-end;
		background: #1a2234;
		border: 1px solid #38bdf8;
		color: #ffffff;
	}

	.bubble-meta {
		display: flex;
		justify-content: space-between;
		font-size: 0.65rem;
		color: #71717a;
		font-weight: 600;
	}

	.message-bubble.user .sender-tag {
		color: #38bdf8;
	}

	.message-bubble.agent .sender-tag {
		color: #a78bfa;
	}

	.bubble-text {
		color: #f4f4f5;
	}

	/* Layer 2 Directorial Specs */
	.layer2-specs-card {
		background: #0a0c13;
		border: 1px solid #242c40;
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
		color: #38bdf8;
		margin-bottom: 6px;
	}

	.specs-tool {
		color: #a1a1aa;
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
		color: #71717a;
		font-weight: 600;
	}

	.s-value {
		color: #cbd5e1;
		font-family: var(--font-mono);
	}

	/* Tool Call Block */
	.tool-call-block {
		background: #0d0f17;
		border: 1px solid #2e1065;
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
		color: #a78bfa;
		font-family: var(--font-mono);
	}

	.tool-status {
		margin-left: auto;
		font-size: 0.65rem;
		font-family: var(--font-mono);
		color: #22c55e;
	}

	.tool-status.running {
		color: #f59e0b;
	}

	.copy-tool-btn {
		background: transparent;
		border: none;
		color: #71717a;
		cursor: pointer;
		font-size: 0.7rem;
		padding: 0 4px;
	}

	.copy-tool-btn:hover {
		color: #ffffff;
	}

	.tool-args-preview {
		background: #09090b;
		border-radius: 4px;
		padding: 6px;
		font-family: var(--font-mono);
		font-size: 0.68rem;
		color: #cbd5e1;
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
		background: #1e1b4b;
		border: 1px solid #6366f1;
		color: #c7d2fe;
		padding: 3px 8px;
		border-radius: 12px;
		font-size: 0.68rem;
		text-decoration: none;
		align-self: flex-start;
	}

	.receipt-verified {
		color: #22c55e;
		font-weight: 700;
		font-size: 0.62rem;
	}

	.layer3-forensic-meta {
		display: flex;
		align-items: center;
		gap: 6px;
		font-family: var(--font-mono);
		font-size: 0.62rem;
		color: #71717a;
	}

	.meta-tag {
		background: #181c28;
		padding: 1px 5px;
		border-radius: 3px;
		border: 1px solid #272c3d;
	}

	/* Interactive Picker */
	.picker-container {
		background: #0d0f17;
		border: 1px solid #3f3f46;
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
		color: #e4e4e7;
	}

	.picker-options {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.picker-btn {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		background: #181c28;
		border: 1px solid #2e3648;
		border-radius: 6px;
		padding: 8px 10px;
		cursor: pointer;
		text-align: left;
		transition: all 0.15s ease;
	}

	.picker-btn:hover {
		background: #252e42;
		border-color: #38bdf8;
		transform: translateX(2px);
	}

	.picker-btn-title {
		font-size: 0.78rem;
		font-weight: 700;
		color: #38bdf8;
	}

	.picker-btn-desc {
		font-size: 0.68rem;
		color: #a1a1aa;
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
		background: #38bdf8;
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
		color: #a1a1aa;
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
		overflow-x: auto;
		padding: 8px 14px;
		background: #090a0f;
		border-top: 1px solid #1a1e29;
		white-space: nowrap;
	}

	.chips-bar::-webkit-scrollbar {
		height: 4px;
	}
	.chips-bar::-webkit-scrollbar-thumb {
		background: #272c3d;
		border-radius: 2px;
	}

	.chip {
		background: #141722;
		border: 1px solid #272c3d;
		color: #cbd5e1;
		font-size: 0.72rem;
		font-weight: 600;
		padding: 4px 10px;
		border-radius: 14px;
		cursor: pointer;
		transition: all 0.15s ease;
		flex-shrink: 0;
	}

	.chip:hover {
		background: #1f2538;
		color: #ffffff;
		border-color: #38bdf8;
	}

	.chip.showrunner-chip {
		border-color: #6366f1;
		color: #c7d2fe;
	}

	.chip.showrunner-chip:hover {
		background: #312e81;
	}

	.chip.roadmap-chip {
		border-color: #38bdf8;
		color: #38bdf8;
	}

	.chip.render-chip {
		border-color: #ff582d;
		color: #ff582d;
		font-weight: 700;
	}

	.chip.render-chip:hover {
		background: #ff582d;
		color: #ffffff;
	}

	/* Footer Command Bar */
	.copilot-footer {
		padding: 10px 14px 14px;
		background: #10131d;
		border-top: 1px solid #1f2430;
	}

	.input-form {
		display: flex;
		gap: 8px;
	}

	.input-form input {
		flex: 1;
		min-width: 0;
		background: #090a0f;
		border: 1px solid #272c3d;
		border-radius: 6px;
		padding: 8px 12px;
		color: #ffffff;
		font-size: 0.82rem;
		outline: none;
	}

	.input-form input:focus {
		border-color: #38bdf8;
	}
</style>
