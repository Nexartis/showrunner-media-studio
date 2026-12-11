// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import {
	authorizeGenerationSubmission,
	authorizePlatformAction,
	authorizeResolvedPlatformAction,
	requireAuthorityDecision,
	requireSentinelActor
} from '../../src/lib/auth/platform-guards';

const NOW = new Date('2026-08-31T12:00:00.000Z');

function authorityDecision(overrides: Record<string, unknown> = {}) {
	return {
		schemaVersion: 'authority-decision/1',
		decisionId: 'decision-1',
		grantId: 'grant-1',
		active: true,
		outcome: 'allow',
		evaluatedAt: NOW.toISOString(),
		policy: { id: 'media-studio', version: '1', digest: 'policy-digest' },
		reasonCodes: ['operator_approved'],
		obligations: [
			{
				type: 'nexartis.action',
				actions: ['media-studio.generate'],
				riskClass: 'openWorld'
			},
			{
				type: 'nexartis.action',
				actions: ['media-studio.generate'],
				riskClass: 'egress'
			}
		],
		effectiveChain: ['grant-1'],
		...overrides
	};
}

describe('platform Sentinel and authority guards', () => {
	it('requires an authenticated Sentinel actor with an allowed role', () => {
		expect(() => requireSentinelActor(null)).toThrowError(/Sentinel session/);
		expect(() =>
			requireSentinelActor({ isAuthenticated: true, id: 'user-1', roles: ['reviewer'] })
		).toThrowError(/role/);
		expect(
			requireSentinelActor({ isAuthenticated: true, id: 'user-1', roles: ['showrunner'] }).id
		).toBe('user-1');
		expect(
			requireSentinelActor({ isAuthenticated: true, id: 'user-2', roles: [' SHOWRUNNER '] }).id
		).toBe('user-2');
		expect(
			requireSentinelActor({
				isAuthenticated: true,
				id: 'admin-1',
				roles: [],
				platformAdmin: true
			}).id
		).toBe('admin-1');
		expect(() =>
			requireSentinelActor({
				isAuthenticated: true,
				id: 'spoof-1',
				roles: [],
				platformAdmin: 'true' as unknown as boolean
			})
		).toThrowError(/role/);
	});

	it('binds a fresh active decision to the exact action and risk classes', () => {
		const result = authorizePlatformAction({
			actor: { isAuthenticated: true, id: 'user-1', roles: ['owner'] },
			authority: {
				action: 'media-studio.generate',
				riskClasses: ['openWorld', 'egress'],
				decision: authorityDecision(),
				now: NOW
			}
		});

		expect(result.actor.id).toBe('user-1');
		expect(result.decision.decisionId).toBe('decision-1');
	});

	it('resolves authority server-side against actor, action, risks and exact output digest', async () => {
		const calls: unknown[] = [];
		const result = await authorizeResolvedPlatformAction({
			actor: { isAuthenticated: true, id: 'user-1', roles: ['showrunner'] },
			resolver: {
				async resolveDecision(input) {
					calls.push(input);
					return authorityDecision();
				}
			},
			action: 'media-studio.generate',
			riskClasses: ['openWorld', 'egress'],
			resource: { kind: 'media-output-sha256', digest: 'a'.repeat(64) },
			now: NOW
		});

		expect(result.decision.decisionId).toBe('decision-1');
		expect(calls).toEqual([
			{
				actor: { isAuthenticated: true, id: 'user-1', roles: ['showrunner'] },
				action: 'media-studio.generate',
				riskClasses: ['openWorld', 'egress'],
				resource: { kind: 'media-output-sha256', digest: 'a'.repeat(64) }
			}
		]);
	});

	it('binds generation admission to the exact spec digest with openWorld and egress', async () => {
		const calls: unknown[] = [];
		await authorizeGenerationSubmission({
			actor: { isAuthenticated: true, id: 'user-1', roles: ['owner'] },
			resolver: {
				async resolveDecision(input) {
					calls.push(input);
					return authorityDecision();
				}
			},
			generationSpecSha256: 'b'.repeat(64),
			now: NOW
		});
		expect(calls).toEqual([
			{
				actor: { isAuthenticated: true, id: 'user-1', roles: ['owner'] },
				action: 'media-studio.generate',
				riskClasses: ['openWorld', 'egress'],
				resource: { kind: 'generation-spec-sha256', digest: 'b'.repeat(64) }
			}
		]);
	});

	it('fails closed before authority evaluation when the server resolver is unavailable', async () => {
		await expect(
			authorizeResolvedPlatformAction({
				actor: { isAuthenticated: true, id: 'user-1', roles: ['owner'] },
				resolver: undefined,
				action: 'media-studio.generate',
				riskClasses: ['openWorld'],
				resource: { kind: 'media-output-sha256', digest: 'a'.repeat(64) },
				now: NOW
			})
		).rejects.toThrowError(/resolver is unavailable/);
	});

	it('refuses stale, denied, wrong-action and under-scoped decisions', () => {
		expect(() =>
			requireAuthorityDecision({
				action: 'media-studio.generate',
				riskClasses: ['openWorld', 'egress'],
				decision: authorityDecision({ evaluatedAt: '2026-08-31T11:00:00.000Z' }),
				now: NOW
			})
		).toThrowError(/freshness/);

		expect(() =>
			requireAuthorityDecision({
				action: 'media-studio.generate',
				riskClasses: ['openWorld', 'egress'],
				decision: authorityDecision({ outcome: 'deny', active: false }),
				now: NOW
			})
		).toThrowError(/not active/);

		expect(() =>
			requireAuthorityDecision({
				action: 'media-studio.publish',
				riskClasses: ['openWorld'],
				decision: authorityDecision(),
				now: NOW
			})
		).toThrowError(/does not allow/);

		expect(() =>
			requireAuthorityDecision({
				action: 'media-studio.generate',
				riskClasses: ['sensitive'],
				decision: authorityDecision(),
				now: NOW
			})
		).toThrowError(/risk classes/);
	});
});
