// SPDX-FileCopyrightText: 2026 Nexartis, LLC
// SPDX-License-Identifier: MIT

import type { RiskClass } from './authority-contracts';

export type { RiskClass };

export const AGENT_EVENTS_VERSION = 1 as const;
export type AgentEventsVersion = typeof AGENT_EVENTS_VERSION;

export const INTENT_REF_EVIDENCE_KINDS = [
	'receipt',
	'occupancy_locator',
	'harness_run',
	'uri'
] as const;

export type IntentRefEvidenceKind = (typeof INTENT_REF_EVIDENCE_KINDS)[number];

export interface IntentRef {
	intent_id: string;
	evidence_kind: IntentRefEvidenceKind;
	evidence_value: string;
	parent_intent_id?: string;
}

export type AgentEventType =
	| 'init'
	| 'status'
	| 'token'
	| 'thinking'
	| 'tool_use'
	| 'tool_result'
	| 'job_progress'
	| 'approval_request'
	| 'narration'
	| 'annotation'
	| 'result'
	| 'error'
	| 'done';

export interface UsageBlock {
	inputTokens?: number;
	outputTokens?: number;
	cacheReadTokens?: number;
	cacheCreationTokens?: number;
	thinkingTokens?: number;
	costUsd?: number;
}

export type ClassifiedErrorCode =
	| 'egress_denied'
	| 'capability_denied'
	| 'approval_expired'
	| 'budget_exceeded'
	| 'privacy_plane_unavailable'
	| 'engine_containment_unsupported'
	| 'expert_corpus_missing'
	| 'receipt_signer_unavailable'
	| 'migration_blocked_inflight_deploy'
	| 'upstream_unavailable'
	| 'contract_violation';

export type DoneReason = 'complete' | 'aborted' | 'error' | 'budget_exceeded';
export type JobProgressStatus = 'queued' | 'running' | 'awaiting_user' | 'succeeded' | 'failed';

export interface AgentEventPayloadInit {
	agent: { id: string; cardUrl?: string };
	configVersion: string;
	sessionTitle?: string;
}

export interface AgentEventPayloadStatus {
	phase: string;
}

export interface AgentEventPayloadToken {
	text: string;
}

export interface AgentEventPayloadThinking {
	text: string;
}

export interface AgentEventPayloadToolUse {
	tool: string;
	callId: string;
	argsSummary: string;
}

export interface AgentEventPayloadToolResult {
	callId: string;
	ok: boolean;
	summary: string;
	durationMs?: number;
}

export interface AgentEventPayloadJobProgress {
	jobId: string;
	parentJobId?: string;
	label: string;
	status: JobProgressStatus;
	costUsd?: number;
	detail?: string;
}

export interface AgentEventPayloadApprovalRequest {
	approvalId: string;
	capability: string;
	action: string;
	riskClass: RiskClass;
	detail: string;
	expiresAtMs: number;
}

export interface AgentEventPayloadNarration {
	text: string;
	source?: string;
}

export interface AgentEventPayloadAnnotation {
	kind: string;
	data: Record<string, unknown>;
}

export interface AgentEventPayloadResult {
	ok: boolean;
	output?: unknown;
	usage?: UsageBlock;
}

export interface AgentEventPayloadError {
	code: ClassifiedErrorCode;
	message: string;
	retryable: boolean;
}

export interface AgentEventPayloadDone {
	reason: DoneReason;
	usage?: UsageBlock;
}

export interface AgentEventPayloadMap {
	init: AgentEventPayloadInit;
	status: AgentEventPayloadStatus;
	token: AgentEventPayloadToken;
	thinking: AgentEventPayloadThinking;
	tool_use: AgentEventPayloadToolUse;
	tool_result: AgentEventPayloadToolResult;
	job_progress: AgentEventPayloadJobProgress;
	approval_request: AgentEventPayloadApprovalRequest;
	narration: AgentEventPayloadNarration;
	annotation: AgentEventPayloadAnnotation;
	result: AgentEventPayloadResult;
	error: AgentEventPayloadError;
	done: AgentEventPayloadDone;
}

export interface AgentEvent<T extends AgentEventType = AgentEventType> {
	v: AgentEventsVersion;
	id: string;
	session: string;
	seq: number;
	ts: number;
	type: T;
	payload: AgentEventPayloadMap[T];
	trace?: { workflow?: string; node?: string; tier?: number };
	intent_ref?: IntentRef;
}

const AGENT_EVENT_TYPES = new Set<string>([
	'init',
	'status',
	'token',
	'thinking',
	'tool_use',
	'tool_result',
	'job_progress',
	'approval_request',
	'narration',
	'annotation',
	'result',
	'error',
	'done'
]);

export function isIntentRef(value: unknown): value is IntentRef {
	if (value === null || typeof value !== 'object') return false;
	const obj = value as Record<string, unknown>;
	if (typeof obj.intent_id !== 'string' || obj.intent_id.length === 0) return false;
	if (typeof obj.evidence_kind !== 'string') return false;
	if (!INTENT_REF_EVIDENCE_KINDS.includes(obj.evidence_kind as IntentRefEvidenceKind)) return false;
	if (typeof obj.evidence_value !== 'string' || obj.evidence_value.length === 0) return false;
	if (obj.parent_intent_id !== undefined) {
		if (typeof obj.parent_intent_id !== 'string' || obj.parent_intent_id.length === 0) return false;
	}
	return true;
}

export function encodeSseFrame<T extends AgentEventType>(event: AgentEvent<T>): string {
	return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export function parseSseFrame(chunk: string): AgentEvent | null {
	if (typeof chunk !== 'string') return null;
	const trimmed = chunk.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
	if (trimmed.length === 0) return null;
	const lines = trimmed.split('\n');
	let type: string | null = null;
	let dataJson: string | null = null;
	for (const line of lines) {
		if (line.startsWith('event: ')) {
			type = line.slice('event: '.length);
		} else if (line.startsWith('data: ')) {
			if (dataJson !== null) return null;
			dataJson = line.slice('data: '.length);
		} else if (line.length === 0) {
			return null;
		} else if (!line.startsWith(':')) {
			return null;
		}
	}
	if (dataJson === null) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(dataJson);
	} catch {
		return null;
	}
	if (!isAgentEvent(parsed)) return null;
	if (type !== null && parsed.type !== type) return null;
	return parsed;
}

export function isAgentEvent(value: unknown): value is AgentEvent {
	if (value === null || typeof value !== 'object') return false;
	const obj = value as Record<string, unknown>;
	if (obj.v !== AGENT_EVENTS_VERSION) return false;
	if (typeof obj.id !== 'string' || obj.id.length === 0) return false;
	if (typeof obj.session !== 'string' || obj.session.length === 0) return false;
	if (typeof obj.seq !== 'number' || !Number.isFinite(obj.seq)) return false;
	if (typeof obj.ts !== 'number' || !Number.isFinite(obj.ts)) return false;
	if (typeof obj.type !== 'string' || !AGENT_EVENT_TYPES.has(obj.type)) return false;
	if (obj.payload === null || typeof obj.payload !== 'object') return false;
	if (obj.trace !== undefined && (obj.trace === null || typeof obj.trace !== 'object')) return false;
	if (obj.intent_ref !== undefined && !isIntentRef(obj.intent_ref)) return false;
	return true;
}
