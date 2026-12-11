// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from 'vitest';

import { isAgentEvent } from '../../src/lib/platform/contracts/agent-events';

import {
	assertAbiOptionChoiceRequest,
	createSignedOwnerPreferenceSource,
	createApprovalRequestPair,
	createGenerationProgressEvent,
	parseAbiOptionChoiceResponse,
	redactReceiptPayload,
	resolveOwnerPreference,
	signMediaStudioReceipt
} from '../../src/lib/platform';

describe('portable receipt, preference, agent-event and ABI contracts', () => {
	it('removes secret, prompt, signed URL and media-byte material before signing', async () => {
		const signer = vi.fn(async () => ({
			schema_version: 1 as const,
			receipt_id: 'receipt-1',
			issued_at_ms: 1,
			signer_did: 'did:key:test',
			signer_pubkey_b64: 'pubkey',
			signer_key_ref: 'worker-secret-wrapped://media-studio',
			payload_hash_alg: 'sha256' as const,
			payload_hash: 'digest',
			signature_alg: 'ed25519' as const,
			signature_b64: 'signature'
		}));
		const result = await signMediaStudioReceipt({
			common: {
				schema: 'media-studio-receipt/v1',
				product: 'musicvideoshow-media-studio',
				environment: 'development',
				request_id: 'request-1',
				job_id: 'job-1',
				operation: 'generation_submitted',
				occurred_at: '2026-08-31T12:00:00.000Z',
				actor_ref: 'user-1',
				idempotency_key: 'idempotency-1'
			},
			payload: {
				prompt: 'plaintext creative prompt',
				promptDigest: 'prompt-digest',
				provider_key: 'krk_secret',
				media_bytes: 'AAAA',
				evidenceLocator: 'https://assets.example/object?token=secret'
			},
			signer
		});

		expect(result.document.payload).toEqual({
			promptDigest: 'prompt-digest',
			evidenceLocator: '[REDACTED]'
		});
		expect(result.canonical).not.toContain('plaintext creative prompt');
		expect(result.canonical).not.toContain('krk_secret');
		expect(signer).toHaveBeenCalledOnce();
	});

	it('uses a visible conservative policy when no signed owner policy exists', async () => {
		await expect(resolveOwnerPreference({ actionClasses: ['mutate', 'network'] })).resolves.toEqual(
			{
				source: 'built-in-conservative',
				profileId: 'media-studio-conservative-v1',
				mode: 'approval-with-grant',
				requiresExplicitBudgetApproval: true
			}
		);
	});

	it('parses and verifies a signed owner preference before applying it', async () => {
		const parsed = {
			kind: 'nexartis.owner-preferences.v1' as const,
			issuer: 'did:nexartis:owner',
			issuedAt: '2026-08-31T12:00:00.000Z',
			expiresAt: '2026-08-31T12:01:00.000Z',
			ttlSeconds: 60,
			policy: {
				profiles: {
					studio: {
						read: 'allow' as const,
						mutate: 'require-approval' as const,
						device: 'require-approval' as const,
						'code-exec': 'deny' as const,
						network: 'approval-with-grant' as const,
						destructive: 'deny' as const
					}
				},
				default: 'studio',
				grants: {},
				biometric: { requireForClasses: [] }
			},
			signature: {
				alg: 'Ed25519' as const,
				keyVersion: 1,
				verificationMethod: 'https://keys.example/owner-1',
				value: 'signature',
				signedFields: ['kind', 'issuer', 'issuedAt', 'expiresAt', 'ttlSeconds', 'policy']
			}
		};
		const source = createSignedOwnerPreferenceSource({
			loadResponse: async () => parsed,
			loadPublicKey: async () => new Uint8Array(32),
			parse: () => parsed,
			verify: async () => true
		});
		await expect(
			resolveOwnerPreference({
				source,
				actionClasses: ['network'],
				now: new Date('2026-08-31T12:00:30.000Z')
			})
		).resolves.toMatchObject({
			source: 'signed-owner-preferences',
			profileId: 'studio',
			mode: 'approval-with-grant'
		});
	});

	it('emits valid progress and ordered approval-awaiting-status events', () => {
		const progress = createGenerationProgressEvent(
			{ id: 'event-1', session: 'job-1', seq: 1, ts: 1 },
			{ jobId: 'job-1', label: 'Seedance generation', status: 'running', costUsd: 2.5 }
		);
		const pair = createApprovalRequestPair(
			{ id: 'event-2', session: 'job-1', seq: 2, ts: 2 },
			{
				approvalId: 'approval-1',
				capability: 'media-generation',
				action: 'generate bumper',
				riskClass: 'openWorld',
				detail: 'Maximum spend USD 12',
				expiresAtMs: 10
			}
		);
		expect(isAgentEvent(progress)).toBe(true);
		expect(pair.map((event) => event.type)).toEqual(['approval_request', 'status']);
		expect(pair[1].payload.phase).toBe('awaiting_approval');
	});

	it('validates the local option-choice adapter without deep-importing ABI internals', () => {
		const request = {
			id: 'approval-1',
			kind: 'option' as const,
			question: 'Approve?',
			options: [
				{ id: 'approve', label: 'Approve' },
				{ id: 'reject', label: 'Reject' }
			]
		};
		expect(() => assertAbiOptionChoiceRequest(request)).not.toThrow();
		expect(
			parseAbiOptionChoiceResponse(request, {
				requestId: 'approval-1',
				kind: 'option',
				selection: ['approve']
			}).selection
		).toEqual(['approve']);
		expect(() =>
			parseAbiOptionChoiceResponse(request, {
				requestId: 'approval-1',
				kind: 'option',
				selection: ['unknown']
			})
		).toThrowError(/does not match/);
	});

	it('redacts nested credential material deterministically', () => {
		expect(
			redactReceiptPayload({ nested: { access_token: 'secret', outputSha256: 'digest' } })
		).toEqual({ nested: { outputSha256: 'digest' } });
	});
});
