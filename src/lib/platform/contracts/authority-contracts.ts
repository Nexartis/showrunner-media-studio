// SPDX-FileCopyrightText: 2026 Nexartis, LLC
// SPDX-License-Identifier: MIT

export const AUTHORITY_SCHEMA = {
	party: 'party-reference/1',
	proof: 'human-proof-reference/1',
	proofResult: 'human-proof-verification-result/1',
	grant: 'authority-grant/1',
	decision: 'authority-decision/1'
} as const;

export type PartyKind = 'person' | 'organization' | 'agent' | 'service' | 'resource';

export type PartyReference = {
	schemaVersion: typeof AUTHORITY_SCHEMA.party;
	id: string;
	kind: PartyKind;
	tenantId?: string;
};

export type RiskClass = 'readOnly' | 'additive' | 'destructive' | 'openWorld' | 'sensitive' | 'egress';

export const RISK_CLASSES: readonly RiskClass[] = [
	'readOnly',
	'additive',
	'destructive',
	'openWorld',
	'sensitive',
	'egress'
];

export const REGISTERED_AUTHORIZATION_DETAIL_TYPES = ['nexartis.action', 'nexartis.resource'] as const;

export type AuthorizationDetail = {
	type: string;
	actions?: string[];
	locations?: string[];
	datatypes?: string[];
	identifier?: string;
	amount?: string;
	currency?: string;
	purpose?: string;
	riskClass?: RiskClass;
};

export type AuthorityDecisionV1 = {
	schemaVersion: typeof AUTHORITY_SCHEMA.decision;
	decisionId: string;
	grantId: string;
	active: boolean;
	outcome: 'allow' | 'deny' | 'indeterminate';
	evaluatedAt: string;
	policy: {
		id: string;
		version: string;
		digest: string;
	};
	reasonCodes: string[];
	obligations?: AuthorizationDetail[];
	effectiveChain: string[];
};

export type AuthoritySnapshot = {
	grantId: string;
	delegatorId: string;
	delegateId: string;
	expiresAt: string;
	riskClasses: RiskClass[];
};

const PARTY_KINDS = new Set<string>(['person', 'organization', 'agent', 'service', 'resource']);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0;
}

export function isRiskClass(value: unknown): value is RiskClass {
	return typeof value === 'string' && RISK_CLASSES.includes(value as RiskClass);
}

export function isPartyReference(value: unknown): value is PartyReference {
	if (!isRecord(value)) return false;
	return (
		value.schemaVersion === AUTHORITY_SCHEMA.party &&
		isNonEmptyString(value.id) &&
		typeof value.kind === 'string' &&
		PARTY_KINDS.has(value.kind) &&
		(value.tenantId === undefined || isNonEmptyString(value.tenantId))
	);
}

export function isAuthorizationDetail(
	value: unknown,
	registered: readonly string[] = REGISTERED_AUTHORIZATION_DETAIL_TYPES
): value is AuthorizationDetail {
	if (!isRecord(value) || !isNonEmptyString(value.type)) return false;
	if (!registered.includes(value.type)) return false;
	if (value.riskClass !== undefined && !isRiskClass(value.riskClass)) return false;
	return true;
}
