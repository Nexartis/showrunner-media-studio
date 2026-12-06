// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Uniform Agent OS & OAEI Co-Driving Contracts.
// Shared across external Streamable HTTP MCP clients, stdio MCP bridge,
// internal roadmap agents, and the app-wide desktop OAEI Co-Drive HUD.

export type DrivingMode = 'observe' | 'codrive' | 'autopilot';

export type AuthorityTier = 'read' | 'codrive_safe' | 'operator_confirm';

export type AgentPresenceStatus = 'idle' | 'thinking' | 'driving' | 'waiting_for_operator';

export interface OperatorPointerState {
	/** Normalized horizontal position within viewport (0..100). */
	xPct: number;
	/** Normalized vertical position within viewport (0..100). */
	yPct: number;
	viewportWidth: number;
	viewportHeight: number;
	/** Semantic target identifier from closest `[data-oaei-target]` element. */
	hoveredTarget: string | null;
	/** Semantic item identifier from closest `[data-oaei-item-id]` element. */
	hoveredItemId: string | null;
	/** Human-readable label of the hovered element (aria-label or compact text). */
	hoveredLabel: string | null;
	/** Milliseconds the operator has dwelled on the current hovered target. */
	dwellMs: number;
	/** Last pointer movement ISO timestamp. */
	movedAt: string;
}

export interface OperatorPlayerState {
	variant: 'branded' | 'original';
	currentTime: number;
	duration: number;
	isPlaying: boolean;
	muted: boolean;
}

export interface OperatorTelemetrySnapshot {
	station: string;
	subTab: string | null;
	selectedItemId: string | null;
	selectedTitle: string | null;
	selectedArtist: string | null;
	selectedHandle: string | null;
	filter: string | null;
	search: string | null;
	dirty: boolean;
	openDrawers: string[];
	focusedTarget: string | null;
	scrollYPct: number;
	pointer: OperatorPointerState | null;
	player: OperatorPlayerState | null;
	activeCompId: string | null;
	activeIssueNumber: number | null;
	activeTopicId: string | null;
	activeSpreadId: string | null;
	flipperSpreadIndex: number | null;
	signalsEnabled: boolean;
	updatedAt: string;
}

export interface OperatorGestureEvent {
	seq: number;
	at: string;
	kind:
		| 'click'
		| 'hotkey'
		| 'edit'
		| 'seek'
		| 'navigate'
		| 'select'
		| 'dwell'
		| 'chat'
		| 'take_wheel'
		| 'resume_agent'
		| 'mode_change'
		| 'prompt_response';
	station: string;
	target?: string | null;
	itemId?: string | null;
	label?: string | null;
	detail?: Record<string, unknown>;
}

export interface AgentCursorState {
	visible: boolean;
	agentId: string;
	agentLabel: string;
	/** Optional semantic `[data-oaei-target]` for exact DOM spotlight alignment. */
	target: string | null;
	/** Optional semantic `[data-oaei-item-id]` for item-level DOM spotlight alignment. */
	itemId?: string | null;
	/** Fallback normalized viewport coordinates (0..100). */
	xPct: number;
	yPct: number;
	caption: string;
	updatedAt: string;
}

export interface AgentSessionPresence {
	agentId: string;
	label: string;
	transport: 'http-mcp' | 'stdio-mcp' | 'internal-director';
	status: AgentPresenceStatus;
	currentAction: string | null;
	connectedAt: string;
	lastSeenAt: string;
}

export interface AgentPromptOption {
	id: string;
	label: string;
	description?: string;
	tone?: 'primary' | 'danger' | 'neutral';
}

export interface AgentPromptCard {
	promptId: string;
	kind: 'choice' | 'approval';
	agentId: string;
	agentLabel: string;
	transport?: 'http-mcp' | 'stdio-mcp' | 'internal-director';
	title: string;
	question: string;
	actionName?: string;
	actionArgs?: Record<string, unknown>;
	options: AgentPromptOption[];
	status: 'pending' | 'resolved' | 'expired' | 'cancelled';
	selectedOptionId?: string | null;
	operatorNote?: string | null;
	createdAt: string;
	resolvedAt?: string | null;
	consumedAt?: string | null;
}

export interface OaeiReceiptEnvelope {
	receiptId: string;
	timestamp: string;
	agentId: string;
	agentLabel: string;
	transport: 'http-mcp' | 'stdio-mcp' | 'internal-director';
	tool: string;
	authorityTier: AuthorityTier;
	drivingMode: DrivingMode;
	status: 'succeeded' | 'refused' | 'awaiting_approval';
	executionLatencyMs: number;
	layer1: string;
	layer2: {
		action: string;
		args: Record<string, unknown>;
		resultSummary?: Record<string, unknown>;
	};
	layer3: {
		receiptId: string;
		timestamp: string;
		agentId: string;
		authorityTier: AuthorityTier;
		drivingMode: DrivingMode;
		executionLatencyMs: number;
		errorClass?: string;
	};
}

export interface AgentChatEntry {
	id: string;
	seq: number;
	sender: 'operator' | 'agent' | 'system';
	agentId?: string;
	agentLabel?: string;
	text: string;
	createdAt: string;
	receipt?: OaeiReceiptEnvelope;
	prompt?: AgentPromptCard;
}

export interface AgentUiCommand {
	commandId: string;
	at: string;
	agentId: string;
	agentLabel: string;
	type:
		| 'navigate_station'
		| 'select_item'
		| 'open_drawer'
		| 'close_drawers'
		| 'player_control'
		| 'refresh_station'
		| 'set_filter'
		| 'toast';
	payload: Record<string, unknown>;
}

export type AgentTurnPhase =
	| 'idle'
	| 'thinking'
	| 'calling_tool'
	| 'synthesizing'
	| 'awaiting_approval'
	| 'aborted'
	| 'completed'
	| 'error';

export interface AgentTurnStep {
	stepId: string;
	tool: string;
	label: string;
	status: 'running' | 'succeeded' | 'failed' | 'awaiting_approval' | 'aborted';
	startedAt: string;
	finishedAt: string | null;
	durationMs: number | null;
	summary: string | null;
	receiptId?: string;
}

export interface AgentTurnState {
	turnId: string;
	active: boolean;
	agentId: string;
	agentLabel: string;
	transport: 'http-mcp' | 'stdio-mcp' | 'internal-director';
	phase: AgentTurnPhase;
	statusText: string;
	stepIndex: number;
	maxSteps: number | null;
	activeTool: string | null;
	steps: AgentTurnStep[];
	startedAt: string;
	updatedAt: string;
	abortable: boolean;
}

export interface AgentBackendUpdatedEventData {
	provider:
		| 'gemini'
		| 'openrouter'
		| 'anthropic'
		| 'openai'
		| 'fireworks'
		| 'xai'
		| 'groq'
		| 'mistral'
		| 'deepseek'
		| 'ollama'
		| 'local'
		| 'external';
	activeModel: string;
	ready: boolean;
	statusNote: string;
	geminiModel: string;
	openrouterModel: string;
	anthropicModel?: string;
	openaiModel?: string;
	fireworksModel?: string;
	xaiModel?: string;
	groqModel?: string;
	mistralModel?: string;
	deepseekModel?: string;
	ollamaModel?: string;
	ollamaBaseUrl?: string;
	hasGeminiKey: boolean;
	geminiKeySource: 'stored' | 'env' | 'none';
	geminiKeyPreview: string | null;
	hasOpenrouterKey: boolean;
	openrouterKeySource: 'stored' | 'env' | 'none';
	openrouterKeyPreview: string | null;
	hasAnthropicKey?: boolean;
	anthropicKeySource?: 'stored' | 'env' | 'none';
	anthropicKeyPreview?: string | null;
	hasOpenaiKey?: boolean;
	openaiKeySource?: 'stored' | 'env' | 'none';
	openaiKeyPreview?: string | null;
	hasFireworksKey?: boolean;
	fireworksKeySource?: 'stored' | 'env' | 'none';
	fireworksKeyPreview?: string | null;
	hasXaiKey?: boolean;
	xaiKeySource?: 'stored' | 'env' | 'none';
	xaiKeyPreview?: string | null;
	hasGroqKey?: boolean;
	groqKeySource?: 'stored' | 'env' | 'none';
	groqKeyPreview?: string | null;
	hasMistralKey?: boolean;
	mistralKeySource?: 'stored' | 'env' | 'none';
	mistralKeyPreview?: string | null;
	hasDeepseekKey?: boolean;
	deepseekKeySource?: 'stored' | 'env' | 'none';
	deepseekKeyPreview?: string | null;
	temperature: number;
	maxToolSteps: number;
	updatedAt: string | null;
}

export interface AgentOsHubSnapshot {
	seq: number;
	drivingMode: DrivingMode;
	wheelHeldByOperator: boolean;
	wheelHeldReason: string | null;
	wheelHeldUntil: string | null;
	signalsEnabled: boolean;
	telemetry: OperatorTelemetrySnapshot;
	recentGestures: OperatorGestureEvent[];
	agents: AgentSessionPresence[];
	activeTurns: AgentTurnState[];
	cursor: AgentCursorState | null;
	pendingPrompts: AgentPromptCard[];
	recentChat: AgentChatEntry[];
	recentReceipts: OaeiReceiptEnvelope[];
}

export type AgentOsStreamEvent =
	| { type: 'snapshot'; data: AgentOsHubSnapshot }
	| { type: 'mode'; data: { drivingMode: DrivingMode; wheelHeldByOperator: boolean; wheelHeldReason: string | null; wheelHeldUntil: string | null; signalsEnabled: boolean } }
	| { type: 'presence'; data: { agents: AgentSessionPresence[] } }
	| { type: 'turn_state'; data: AgentTurnState }
	| { type: 'backend_updated'; data: AgentBackendUpdatedEventData }
	| { type: 'chat_cleared'; data: { at: string } }
	| { type: 'cursor'; data: AgentCursorState | null }
	| { type: 'ui_command'; data: AgentUiCommand }
	| { type: 'chat'; data: AgentChatEntry }
	| { type: 'prompt'; data: AgentPromptCard }
	| { type: 'receipt'; data: OaeiReceiptEnvelope }
	| { type: 'telemetry'; data: OperatorTelemetrySnapshot }
	| { type: 'heartbeat'; data: { at: string; seq: number } };
