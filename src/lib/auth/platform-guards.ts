// SPDX-License-Identifier: MIT
import {
	AUTHORITY_SCHEMA,
	isAuthorizationDetail,
	type AuthorityDecisionV1,
	type RiskClass
} from '$lib/platform/contracts/authority-contracts';

export interface SentinelPlatformActor {
	isAuthenticated: boolean;
	id: string;
	email?: string;
	roles: readonly string[];
	platformAdmin?: boolean;
	tenantId?: string;
}

export type MediaStudioRole = 'owner' | 'admin' | 'showrunner';

export type PlatformGuardErrorCode =
	| 'authentication_required'
	| 'role_required'
	| 'authority_resolver_unavailable'
	| 'authority_invalid'
	| 'authority_denied'
	| 'authority_stale'
	| 'authority_action_missing'
	| 'authority_risk_missing';

export class PlatformGuardError extends Error {
	constructor(
		readonly code: PlatformGuardErrorCode,
		readonly status: 401 | 403 | 503,
		message: string
	) {
		super(message);
		this.name = 'PlatformGuardError';
	}
}

export interface AuthorityRequirement {
	action: string;
	riskClasses: readonly RiskClass[];
	decision: unknown;
	now?: Date;
	maxAgeMs?: number;
}

export type AuthorityProtectedResource =
	| { kind: 'media-output-sha256'; digest: string }
	| { kind: 'generation-spec-sha256'; digest: string }
	| { kind: 'media-source-sha256'; digest: string };

export interface ServerAuthorityDecisionResolver {
	resolveDecision(input: {
		actor: SentinelPlatformActor;
		action: string;
		riskClasses: readonly RiskClass[];
		resource: AuthorityProtectedResource;
	}): Promise<unknown>;
}

const DEFAULT_MAX_AUTHORITY_AGE_MS = 5 * 60 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isPublishedAuthorityDecision(value: unknown): value is AuthorityDecisionV1 {
	if (!isRecord(value) || value.schemaVersion !== AUTHORITY_SCHEMA.decision) return false;
	if (typeof value.decisionId !== 'string' || typeof value.grantId !== 'string') return false;
	if (typeof value.active !== 'boolean') return false;
	if (!['allow', 'deny', 'indeterminate'].includes(String(value.outcome))) return false;
	if (typeof value.evaluatedAt !== 'string' || !Number.isFinite(Date.parse(value.evaluatedAt))) {
		return false;
	}
	if (!isRecord(value.policy)) return false;
	if (
		typeof value.policy.id !== 'string' ||
		typeof value.policy.version !== 'string' ||
		typeof value.policy.digest !== 'string'
	) {
		return false;
	}
	if (
		!Array.isArray(value.reasonCodes) ||
		!value.reasonCodes.every((code) => typeof code === 'string')
	) {
		return false;
	}
	if (
		value.obligations !== undefined &&
		(!Array.isArray(value.obligations) ||
			!value.obligations.every((detail) => isAuthorizationDetail(detail)))
	) {
		return false;
	}
	return (
		Array.isArray(value.effectiveChain) &&
		value.effectiveChain.every((id) => typeof id === 'string')
	);
}

export function requireSentinelActor(
	actor: SentinelPlatformActor | null | undefined,
	allowedRoles: readonly MediaStudioRole[] = ['owner', 'admin', 'showrunner']
): SentinelPlatformActor {
	if (!actor?.isAuthenticated || !actor.id) {
		throw new PlatformGuardError(
			'authentication_required',
			401,
			'A fresh Sentinel session is required'
		);
	}
	const normalizedRoles = actor.roles
		.filter((role): role is string => typeof role === 'string')
		.map((role) => role.trim().toLowerCase())
		.filter(Boolean);
	const effectiveRoles =
		actor.platformAdmin === true && !normalizedRoles.includes('admin')
			? [...normalizedRoles, 'admin']
			: normalizedRoles;
	if (!effectiveRoles.some((role) => allowedRoles.includes(role as MediaStudioRole))) {
		throw new PlatformGuardError(
			'role_required',
			403,
			`One of these Sentinel roles is required: ${allowedRoles.join(', ')}`
		);
	}
	return actor;
}

export function requireAuthorityDecision(requirement: AuthorityRequirement): AuthorityDecisionV1 {
	if (!isPublishedAuthorityDecision(requirement.decision)) {
		throw new PlatformGuardError('authority_invalid', 403, 'Authority decision is malformed');
	}
	const decision = requirement.decision;
	if (!decision.active || decision.outcome !== 'allow') {
		throw new PlatformGuardError(
			'authority_denied',
			403,
			`Authority decision is not active and allowed: ${decision.reasonCodes.join(', ')}`
		);
	}

	const now = (requirement.now ?? new Date()).getTime();
	const evaluatedAt = Date.parse(decision.evaluatedAt);
	const maxAgeMs = requirement.maxAgeMs ?? DEFAULT_MAX_AUTHORITY_AGE_MS;
	if (!Number.isFinite(evaluatedAt) || evaluatedAt > now + 30_000 || now - evaluatedAt > maxAgeMs) {
		throw new PlatformGuardError(
			'authority_stale',
			403,
			'Authority decision is outside the accepted freshness window'
		);
	}

	const obligations = decision.obligations ?? [];
	const actions = new Set(obligations.flatMap((detail) => detail.actions ?? []));
	if (!actions.has(requirement.action)) {
		throw new PlatformGuardError(
			'authority_action_missing',
			403,
			`Authority decision does not allow ${requirement.action}`
		);
	}

	const risks = new Set(
		obligations
			.map((detail) => detail.riskClass)
			.filter((risk): risk is RiskClass => risk !== undefined)
	);
	const missing = requirement.riskClasses.filter((risk) => !risks.has(risk));
	if (missing.length > 0) {
		throw new PlatformGuardError(
			'authority_risk_missing',
			403,
			`Authority decision is missing risk classes: ${missing.join(', ')}`
		);
	}

	return decision;
}

export function authorizePlatformAction(input: {
	actor: SentinelPlatformActor | null | undefined;
	allowedRoles?: readonly MediaStudioRole[];
	authority: AuthorityRequirement;
}): { actor: SentinelPlatformActor; decision: AuthorityDecisionV1 } {
	return {
		actor: requireSentinelActor(input.actor, input.allowedRoles),
		decision: requireAuthorityDecision(input.authority)
	};
}

export async function authorizeResolvedPlatformAction(input: {
	actor: SentinelPlatformActor | null | undefined;
	allowedRoles?: readonly MediaStudioRole[];
	resolver: ServerAuthorityDecisionResolver | null | undefined;
	action: string;
	riskClasses: readonly RiskClass[];
	resource: AuthorityProtectedResource;
	now?: Date;
	maxAgeMs?: number;
}): Promise<{ actor: SentinelPlatformActor; decision: AuthorityDecisionV1 }> {
	const actor = requireSentinelActor(input.actor, input.allowedRoles);
	if (!input.resolver) {
		throw new PlatformGuardError(
			'authority_resolver_unavailable',
			503,
			'Server authority resolver is unavailable'
		);
	}
	const decision = await input.resolver.resolveDecision({
		actor,
		action: input.action,
		riskClasses: input.riskClasses,
		resource: input.resource
	});
	return {
		actor,
		decision: requireAuthorityDecision({
			action: input.action,
			riskClasses: input.riskClasses,
			decision,
			...(input.now ? { now: input.now } : {}),
			...(input.maxAgeMs !== undefined ? { maxAgeMs: input.maxAgeMs } : {})
		})
	};
}

export function authorizeGenerationSubmission(input: {
	actor: SentinelPlatformActor | null | undefined;
	resolver: ServerAuthorityDecisionResolver | null | undefined;
	generationSpecSha256: string;
	now?: Date;
}): Promise<{ actor: SentinelPlatformActor; decision: AuthorityDecisionV1 }> {
	return authorizeResolvedPlatformAction({
		actor: input.actor,
		resolver: input.resolver,
		action: 'media-studio.generate',
		riskClasses: ['openWorld', 'egress'],
		resource: { kind: 'generation-spec-sha256', digest: input.generationSpecSha256 },
		...(input.now ? { now: input.now } : {})
	});
}

export function platformGuardResponse(error: unknown): Response {
	if (error instanceof PlatformGuardError) {
		return Response.json(
			{ ok: false, error: error.code, error_class: error.code, message: error.message },
			{ status: error.status }
		);
	}
	throw error;
}
