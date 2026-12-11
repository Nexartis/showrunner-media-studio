// SPDX-License-Identifier: MIT
import {
	AGENT_EVENTS_VERSION,
	type AgentEvent,
	type JobProgressStatus,
	type RiskClass
} from './contracts/agent-events';

interface EventIdentity {
	id: string;
	session: string;
	seq: number;
	ts: number;
}

export function createGenerationProgressEvent(
	identity: EventIdentity,
	input: {
		jobId: string;
		label: string;
		status: JobProgressStatus;
		costUsd?: number;
		detail?: string;
	}
): AgentEvent<'job_progress'> {
	return {
		v: AGENT_EVENTS_VERSION,
		...identity,
		type: 'job_progress',
		payload: { ...input }
	};
}

export function createApprovalRequestPair(
	identity: EventIdentity,
	input: {
		approvalId: string;
		capability: string;
		action: string;
		riskClass: RiskClass;
		detail: string;
		expiresAtMs: number;
	}
): readonly [AgentEvent<'approval_request'>, AgentEvent<'status'>] {
	return [
		{
			v: AGENT_EVENTS_VERSION,
			...identity,
			type: 'approval_request',
			payload: { ...input }
		},
		{
			v: AGENT_EVENTS_VERSION,
			id: `${identity.id}:awaiting-approval`,
			session: identity.session,
			seq: identity.seq + 1,
			ts: identity.ts,
			type: 'status',
			payload: { phase: 'awaiting_approval' }
		}
	] as const;
}
