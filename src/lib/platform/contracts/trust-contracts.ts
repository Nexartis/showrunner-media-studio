// SPDX-FileCopyrightText: 2026 Nexartis, LLC
// SPDX-License-Identifier: MIT

import {
	isPartyReference,
	type AuthoritySnapshot,
	type PartyReference
} from './authority-contracts';

export type { AuthoritySnapshot, PartyReference };

export const TRUST_SPECVERSION = '1.0' as const;
export const TRUST_DATACONTENTTYPE = 'application/json' as const;
export const TRUST_TYPE_PREFIX = 'com.nexartis.trust.' as const;

export const TRUST_EVENT_TYPES = [
	'identity.binding',
	'authority.issued',
	'authority.revoked',
	'consent.recorded',
	'consent.revoked',
	'action.executed',
	'decision.recorded',
	'status.changed',
	'evidence.verified',
	'review.completed',
	'promotion.completed',
	'exception.recorded'
] as const;

export type TrustEventType = (typeof TRUST_EVENT_TYPES)[number];

export const PRIVACY_CLASSIFICATIONS = [
	'public',
	'internal',
	'confidential',
	'regulated-reference',
	'restricted'
] as const;

export type PrivacyClassification = (typeof PRIVACY_CLASSIFICATIONS)[number];

export const DISCLOSURE_PROFILES = ['minimum', 'subject', 'auditor', 'regulator'] as const;
export type DisclosureProfile = (typeof DISCLOSURE_PROFILES)[number];

export const TRUST_OUTCOMES = ['succeeded', 'failed', 'denied', 'indeterminate'] as const;
export type TrustOutcomeStatus = (typeof TRUST_OUTCOMES)[number];

export type TrustErrorCode =
	| 'trust_invalid_shape'
	| 'trust_unknown_event_type'
	| 'trust_evidence_blob_forbidden'
	| 'trust_secret_locator'
	| 'trust_lineage_inferred'
	| 'trust_assurance_incomplete';

export class TrustError extends Error {
	readonly code: TrustErrorCode;
	constructor(code: TrustErrorCode, message: string) {
		super(message);
		this.name = 'TrustError';
		this.code = code;
	}
}

export type TrustEvidence = {
	kind: string;
	locator: string;
	digest: string;
	mediaType?: string;
};

export type TrustPrivacy = {
	classification: PrivacyClassification;
	disclosureProfile: DisclosureProfile;
	jurisdictions: string[];
	legalBasis?: string;
	retentionPolicyId: string;
	retainUntil: string;
	legalHold?: {
		active: boolean;
		reasonCode: string;
		setAt: string;
	};
	soc2Cc81?: { changeControlId: string };
	iso42001Clause8?: { operationId: string };
};

export type TrustEventDataV1 = {
	eventType: TrustEventType;
	issuer: PartyReference;
	relyingParty: PartyReference;
	actor?: PartyReference;
	subject?: PartyReference;
	authority?: AuthoritySnapshot;
	policy: { id: string; version: string; digest: string };
	outcome: { status: TrustOutcomeStatus; code: string };
	evidence: TrustEvidence[];
	lineage: {
		parentReceiptIds: string[];
		supersedesReceiptId?: string;
		correctsReceiptId?: string;
	};
	privacy: TrustPrivacy;
	idempotencyKey: string;
};

export type TrustEventV1 = {
	specversion: typeof TRUST_SPECVERSION;
	id: string;
	source: string;
	type: `com.nexartis.trust.${string}.v1`;
	subject?: string;
	time: string;
	datacontenttype: typeof TRUST_DATACONTENTTYPE;
	dataschema: string;
	traceparent?: string;
	tracestate?: string;
	data: TrustEventDataV1;
};

const SECRET_LOCATOR = /(?:token|secret|password|key)=/i;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0;
}

export function isTrustEventType(value: unknown): value is TrustEventType {
	return typeof value === 'string' && TRUST_EVENT_TYPES.includes(value as TrustEventType);
}

export function cloudEventType(eventType: TrustEventType): TrustEventV1['type'] {
	return `${TRUST_TYPE_PREFIX}${eventType}.v1`;
}

export function isSafeEvidenceLocator(locator: string): boolean {
	if (locator.startsWith('data:') || locator.includes(',')) return false;
	return !SECRET_LOCATOR.test(locator);
}

export function assertEvidenceLocator(locator: string): void {
	if (locator.startsWith('data:') || locator.includes(',')) {
		throw new TrustError('trust_evidence_blob_forbidden', 'evidence locator must not carry a blob');
	}
	if (SECRET_LOCATOR.test(locator)) {
		throw new TrustError(
			'trust_secret_locator',
			'evidence locator must not include secret-bearing query'
		);
	}
}

function isTrustEvidence(value: unknown): value is TrustEvidence {
	if (!isRecord(value)) return false;
	if (!isNonEmptyString(value.kind) || !isNonEmptyString(value.locator) || !isNonEmptyString(value.digest)) {
		return false;
	}
	return isSafeEvidenceLocator(value.locator);
}

export function isTrustEventV1(value: unknown): value is TrustEventV1 {
	if (!isRecord(value)) return false;
	if (value.specversion !== TRUST_SPECVERSION) return false;
	if (!isNonEmptyString(value.id) || !isNonEmptyString(value.source)) return false;
	if (
		typeof value.type !== 'string' ||
		!value.type.startsWith(TRUST_TYPE_PREFIX) ||
		!value.type.endsWith('.v1')
	) {
		return false;
	}
	if (value.datacontenttype !== TRUST_DATACONTENTTYPE) return false;
	if (!isNonEmptyString(value.time) || !isNonEmptyString(value.dataschema)) return false;
	if (!isRecord(value.data)) return false;
	const data = value.data;
	if (!isTrustEventType(data.eventType)) return false;
	if (!isPartyReference(data.issuer) || !isPartyReference(data.relyingParty)) return false;
	if (!isRecord(data.policy) || !isNonEmptyString(data.policy.id)) return false;
	if (!isRecord(data.outcome) || !isNonEmptyString(data.outcome.code)) return false;
	if (typeof data.outcome.status !== 'string' || !TRUST_OUTCOMES.includes(data.outcome.status as TrustOutcomeStatus)) {
		return false;
	}
	if (!Array.isArray(data.evidence) || !data.evidence.every(isTrustEvidence)) return false;
	if (!isNonEmptyString(data.idempotencyKey)) return false;
	if (!isRecord(data.lineage) || !Array.isArray(data.lineage.parentReceiptIds)) return false;
	if (!isRecord(data.privacy) || !isNonEmptyString(data.privacy.retentionPolicyId)) return false;
	if (
		typeof data.privacy.classification !== 'string' ||
		!PRIVACY_CLASSIFICATIONS.includes(data.privacy.classification as PrivacyClassification)
	) {
		return false;
	}
	if (
		typeof data.privacy.disclosureProfile !== 'string' ||
		!DISCLOSURE_PROFILES.includes(data.privacy.disclosureProfile as DisclosureProfile)
	) {
		return false;
	}
	return true;
}

export function parseTrustEventV1(value: unknown): TrustEventV1 {
	if (!isTrustEventV1(value)) {
		throw new TrustError('trust_invalid_shape', 'value is not a TrustEventV1');
	}
	if (!isTrustEventType(value.data.eventType)) {
		throw new TrustError('trust_unknown_event_type', String(value.data.eventType));
	}
	for (const item of value.data.evidence) {
		assertEvidenceLocator(item.locator);
	}
	return value;
}
