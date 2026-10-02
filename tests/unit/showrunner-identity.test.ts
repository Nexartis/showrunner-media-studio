// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

import { describe, expect, it } from 'vitest';

import { resolveMcpShowrunnerIdentityFromEnvironment } from '../../mcp/media-studio.ts';
import {
	resolveVerifiedShowrunnerIdentity,
	ShowrunnerIdentityResolutionError,
	type OcmeShowrunnerIdentityBinding
} from '../../src/lib/server/showrunner-identity.ts';

const actor = {
	isAuthenticated: true,
	id: 'sentinel:operator-one',
	email: 'Operator@MusicVideoShow.ai',
	roles: ['showrunner']
};

const binding: OcmeShowrunnerIdentityBinding = {
	actorId: 'sentinel:operator-one',
	email: 'operator@musicvideoshow.ai',
	did: 'did:webvh:dev.ocmeregistry.com:showrunner:aimvs',
	tenantRef: 'musicvideoshow',
	displayName: 'AIMVS Showrunner',
	bindingId: 'ocme-membership:aimvs:operator-one',
	verifiedAt: '2026-10-02T00:00:00.000Z',
	verificationSource: 'ocme-showrunner-membership'
};

describe('verified Showrunner identity', () => {
	it('binds the authenticated actor and tenant to authoritative OCME membership evidence', () => {
		expect(
			resolveVerifiedShowrunnerIdentity({ actor, tenantRef: 'musicvideoshow', binding })
		).toEqual({
			actorId: 'sentinel:operator-one',
			email: 'operator@musicvideoshow.ai',
			did: 'did:webvh:dev.ocmeregistry.com:showrunner:aimvs',
			tenantRef: 'musicvideoshow',
			displayName: 'AIMVS Showrunner',
			verification: {
				source: 'ocme-showrunner-membership',
				bindingId: 'ocme-membership:aimvs:operator-one',
				verifiedAt: '2026-10-02T00:00:00.000Z'
			}
		});
	});

	it('does not allow two authenticated actors to resolve the same membership binding', () => {
		const otherActor = {
			...actor,
			id: 'sentinel:operator-two',
			email: 'operator-two@musicvideoshow.ai'
		};
		expect(() =>
			resolveVerifiedShowrunnerIdentity({
				actor: otherActor,
				tenantRef: 'musicvideoshow',
				binding
			})
		).toThrowError(
			expect.objectContaining<Partial<ShowrunnerIdentityResolutionError>>({
				code: 'showrunner_identity_mismatch'
			})
		);
	});

	it('does not treat MCP environment labels as Sentinel or OCME identity evidence', () => {
		expect(
			resolveMcpShowrunnerIdentityFromEnvironment({
				MEDIA_STUDIO_SHOWRUNNER_ACTOR_ID: actor.id,
				MEDIA_STUDIO_SHOWRUNNER_EMAIL: actor.email,
				MEDIA_STUDIO_SHOWRUNNER_DID: binding.did,
				MEDIA_STUDIO_SHOWRUNNER_AUTH_SOURCE: 'sentinel'
			})
		).toBeUndefined();
	});

	it.each([
		{
			name: 'unauthenticated actor',
			input: { actor: null, tenantRef: 'musicvideoshow', binding },
			code: 'showrunner_authentication_required'
		},
		{
			name: 'missing OCME binding',
			input: { actor, tenantRef: 'musicvideoshow', binding: null },
			code: 'showrunner_identity_binding_unavailable'
		},
		{
			name: 'tenant mismatch',
			input: { actor, tenantRef: 'other-tenant', binding },
			code: 'showrunner_identity_mismatch'
		},
		{
			name: 'malformed evidence',
			input: { actor, tenantRef: 'musicvideoshow', binding: { ...binding, bindingId: '' } },
			code: 'showrunner_identity_binding_invalid'
		}
	])('fails closed for $name', ({ input, code }) => {
		try {
			resolveVerifiedShowrunnerIdentity(input);
			throw new Error('expected identity refusal');
		} catch (error) {
			expect(error).toBeInstanceOf(ShowrunnerIdentityResolutionError);
			expect((error as ShowrunnerIdentityResolutionError).code).toBe(code);
		}
	});
});
