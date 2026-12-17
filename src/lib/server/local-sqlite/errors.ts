// SPDX-License-Identifier: MIT
export class ControlPlaneConflictError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ControlPlaneConflictError';
	}
}

export class ControlPlaneNotFoundError extends Error {
	constructor(entity: string, id: string) {
		super(`${entity} not found: ${id}`);
		this.name = 'ControlPlaneNotFoundError';
	}
}

export class IdempotencyConflictError extends Error {
	constructor(key: string) {
		super(`Idempotency key is already bound to different submission evidence: ${key}`);
		this.name = 'IdempotencyConflictError';
	}
}

export class PaidSubmissionOutboxForbiddenError extends Error {
	constructor(kind: string) {
		super(`Paid provider submission cannot be dispatched through a retryable outbox: ${kind}`);
		this.name = 'PaidSubmissionOutboxForbiddenError';
	}
}
