// SPDX-License-Identifier: MIT
export type GenerationState =
	| 'draft'
	| 'validating'
	| 'admitted'
	| 'refused'
	| 'submission_started'
	| 'submitted'
	| 'submission_unknown'
	| 'queued'
	| 'running'
	| 'succeeded_pending_ingest'
	| 'ingesting'
	| 'ready_for_review'
	| 'approved'
	| 'rejected'
	| 'cancel_requested'
	| 'cancelled'
	| 'cancellation_unknown'
	| 'failed'
	| 'expired'
	| 'ingest_failed'
	| 'quarantined';

export interface GenerationStateRecord {
	state: GenerationState;
	revision: number;
	changedAt: string;
	reason?: string;
}

const LEGAL_TRANSITIONS: Readonly<Record<GenerationState, readonly GenerationState[]>> = {
	draft: ['validating'],
	validating: ['admitted', 'refused'],
	admitted: ['submission_started', 'cancelled'],
	refused: [],
	submission_started: ['submitted', 'submission_unknown', 'failed'],
	submitted: [
		'queued',
		'running',
		'succeeded_pending_ingest',
		'failed',
		'expired',
		'cancel_requested'
	],
	submission_unknown: [
		'submitted',
		'queued',
		'running',
		'succeeded_pending_ingest',
		'failed',
		'expired'
	],
	queued: ['running', 'succeeded_pending_ingest', 'failed', 'expired', 'cancel_requested'],
	running: ['succeeded_pending_ingest', 'failed', 'expired'],
	succeeded_pending_ingest: ['ingesting', 'quarantined'],
	ingesting: ['ready_for_review', 'ingest_failed', 'quarantined'],
	ready_for_review: ['approved', 'rejected', 'quarantined'],
	approved: [],
	rejected: [],
	cancel_requested: [
		'cancelled',
		'cancellation_unknown',
		'running',
		'succeeded_pending_ingest',
		'failed',
		'expired'
	],
	cancelled: [],
	cancellation_unknown: [
		'cancelled',
		'queued',
		'running',
		'succeeded_pending_ingest',
		'failed',
		'expired'
	],
	failed: [],
	expired: [],
	ingest_failed: ['ingesting', 'quarantined'],
	quarantined: []
};

export class IllegalGenerationTransitionError extends Error {
	readonly from: GenerationState;
	readonly to: GenerationState;

	constructor(from: GenerationState, to: GenerationState) {
		super(`Illegal generation transition: ${from} -> ${to}`);
		this.name = 'IllegalGenerationTransitionError';
		this.from = from;
		this.to = to;
	}
}

export function canTransitionGenerationState(from: GenerationState, to: GenerationState): boolean {
	return LEGAL_TRANSITIONS[from].includes(to);
}

export function transitionGenerationState(
	current: GenerationStateRecord,
	to: GenerationState,
	options: { at?: Date; reason?: string } = {}
): GenerationStateRecord {
	if (!canTransitionGenerationState(current.state, to)) {
		throw new IllegalGenerationTransitionError(current.state, to);
	}

	return {
		state: to,
		revision: current.revision + 1,
		changedAt: (options.at ?? new Date()).toISOString(),
		...(options.reason ? { reason: options.reason } : {})
	};
}

export function initialGenerationState(at: Date = new Date()): GenerationStateRecord {
	return {
		state: 'draft',
		revision: 0,
		changedAt: at.toISOString()
	};
}
