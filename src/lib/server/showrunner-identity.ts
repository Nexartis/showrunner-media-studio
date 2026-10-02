// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

import type { VerifiedShowrunnerIdentity } from '$lib/showrunner/contracts';
import { requireSentinelActor, type SentinelPlatformActor } from '$lib/auth/platform-guards';

export type ShowrunnerIdentityResolutionCode =
	| 'showrunner_authentication_required'
	| 'showrunner_identity_binding_unavailable'
	| 'showrunner_identity_binding_invalid'
	| 'showrunner_identity_mismatch';

export interface OcmeShowrunnerIdentityBinding {
	actorId: string;
	email: string;
	did: string;
	tenantRef: string;
	displayName?: string;
	bindingId: string;
	verifiedAt: string;
	verificationSource: 'ocme-showrunner-membership';
}

export interface ShowrunnerIdentityBindingResolver {
	resolveBinding(input: {
		actor: SentinelPlatformActor;
		tenantRef: string;
	}): Promise<OcmeShowrunnerIdentityBinding | null>;
}

export class ShowrunnerIdentityResolutionError extends Error {
	constructor(
		readonly code: ShowrunnerIdentityResolutionCode,
		message: string
	) {
		super(message);
		this.name = 'ShowrunnerIdentityResolutionError';
	}
}

export function resolveVerifiedShowrunnerIdentity(input: {
	actor: SentinelPlatformActor | null | undefined;
	tenantRef?: string;
	binding: OcmeShowrunnerIdentityBinding | null | undefined;
}): VerifiedShowrunnerIdentity {
	let actor: SentinelPlatformActor;
	try {
		actor = requireSentinelActor(input.actor);
	} catch {
		throw new ShowrunnerIdentityResolutionError(
			'showrunner_authentication_required',
			'An authenticated owner, admin, or Showrunner session is required'
		);
	}

	const tenantRef = input.tenantRef?.trim() ?? '';
	if (!input.binding) {
		throw new ShowrunnerIdentityResolutionError(
			'showrunner_identity_binding_unavailable',
			'No authoritative OCME Showrunner membership binding is available'
		);
	}

	const binding = input.binding;
	const actorEmail = actor.email?.trim().toLowerCase() ?? '';
	const bindingEmail = binding.email?.trim().toLowerCase() ?? '';
	const did = binding.did?.trim() ?? '';
	const verifiedAt = binding.verifiedAt?.trim() ?? '';
	if (
		!tenantRef ||
		!actorEmail.includes('@') ||
		!binding.actorId?.trim() ||
		!bindingEmail.includes('@') ||
		!did.startsWith('did:') ||
		!binding.tenantRef?.trim() ||
		!binding.bindingId?.trim() ||
		!Number.isFinite(Date.parse(verifiedAt)) ||
		binding.verificationSource !== 'ocme-showrunner-membership'
	) {
		throw new ShowrunnerIdentityResolutionError(
			'showrunner_identity_binding_invalid',
			'OCME Showrunner membership binding is malformed'
		);
	}

	if (
		binding.actorId.trim() !== actor.id ||
		bindingEmail !== actorEmail ||
		binding.tenantRef.trim() !== tenantRef
	) {
		throw new ShowrunnerIdentityResolutionError(
			'showrunner_identity_mismatch',
			'OCME Showrunner membership binding does not match the authenticated actor and tenant'
		);
	}

	return {
		actorId: actor.id,
		email: actorEmail,
		did,
		tenantRef,
		...(binding.displayName?.trim() ? { displayName: binding.displayName.trim() } : {}),
		verification: {
			source: 'ocme-showrunner-membership',
			bindingId: binding.bindingId.trim(),
			verifiedAt
		}
	};
}
