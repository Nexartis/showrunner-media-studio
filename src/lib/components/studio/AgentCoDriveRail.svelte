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

	interface Props {
		open: boolean;
		snapshot: AgentOsHubSnapshot | null;
		onClose: () => void;
		onSendMessage: (text: string) => Promise<void>;
		onRespondPrompt: (promptId: string, optionId: string) => Promise<void>;
		onSetMode: (mode: DrivingMode) => Promise<void>;
		onTakeWheel: () => Promise<void>;
		onResumeAgent: () => Promise<void>;
		onToggleSignals: (enabled: boolean) => Promise<void>;
	}

	let {
		open,
		snapshot,
		onClose,
		onSendMessage,
		onRespondPrompt,
		onSetMode,
		onTakeWheel,
		onResumeAgent,
		onToggleSignals
	}: Props = $props();

	type OaeiDepth = 'L1' | 'L2' | 'L3';
	let depth = $state<OaeiDepth>('L1');
	let draft = $state('');
	let sending = $state(false);
	let busyPromptId = $state('');
	let feedEl = $state<HTMLElement | null>(null);

	const drivingMode = $derived<DrivingMode>(snapshot?.drivingMode ?? 'codrive');
	const wheelHeld = $derived(Boolean(snapshot?.wheelHeldByOperator));
	const signalsEnabled = $derived(snapshot?.signalsEnabled ?? true);
	const agents = $derived(snapshot?.agents ?? []);
	const externalAgents = $derived(agents.filter((a) => a.transport !== 'internal-director'));
	const anyDriving = $derived(agents.some((a) => a.status === 'driving'));
	const chatEntries = $derived<AgentChatEntry[]>(snapshot?.recentChat ?? []);
	const telemetry = $derived(snapshot?.telemetry ?? null);

	const QUICK_ACTIONS = [
		{ label: 'What do you see?', text: 'What do you see?' },
		{ label: 'Check outro', text: 'Check outro' },
		{ label: 'Creator handles', text: 'Open creator directory' },
		{ label: 'Poll Showrunner', text: 'Poll showrunner' }
	];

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
		if (!customText) draft = '';
		try {
			await onSendMessage(text);
			await scrollBottom();
		} finally {
			sending = false;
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
						{#if externalAgents.length > 0}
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
				class:on={signalsEnabled}
				aria-pressed={signalsEnabled}
				data-testid="codrive-signals-toggle"
				onclick={() => void onToggleSignals(!signalsEnabled)}
				title="Stream pointer, hover target, and station telemetry to connected agents"
			>
				{signalsEnabled ? 'Signals: Live' : 'Signals: Off'}
			</button>
		</div>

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
					<p class="bubble-text">{entry.text}</p>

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
		position: fixed;
		top: 64px;
		right: 12px;
		bottom: 12px;
		width: 360px;
		max-width: calc(100vw - 24px);
		display: flex;
		flex-direction: column;
		border: 1px solid var(--color-border-glass-strong);
		border-radius: var(--radius-2xl);
		background: var(--color-surface-glass);
		backdrop-filter: blur(22px) saturate(165%);
		-webkit-backdrop-filter: blur(22px) saturate(165%);
		box-shadow: var(--shadow-dock);
		z-index: var(--z-overlay);
		overflow: hidden;
		font-family: var(--font-sans);
		color: var(--color-text-primary);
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
