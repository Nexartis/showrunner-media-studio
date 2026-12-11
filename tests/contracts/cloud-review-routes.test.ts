// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from 'vitest';

import {
	CloudReviewError,
	type CloudRegistrationCommand,
	type CloudReviewEvidence
} from '../../src/lib/server/generation/cloud-review';
import { POST as approve } from '../../src/routes/api/approvals/+server';
import { POST as register } from '../../src/routes/api/register/+server';

const OUTPUT_SHA256 = 'a'.repeat(64);
const QUALITY_SHA256 = 'b'.repeat(64);
const PROVENANCE_SHA256 = 'c'.repeat(64);

function evidence(state: 'ready_for_review' | 'approved'): CloudReviewEvidence {
	return {
		jobId: 'job-review-route',
		tenantRef: 'musicvideoshow',
		projectId: 'project-review-route',
		state,
		revision: state === 'approved' ? 6 : 5,
		outputSha256: OUTPUT_SHA256,
		outputObjectKey: 'generation/job-review-route/output.mp4',
		outputMarkerKey: 'generation/job-review-route/output.custody.json',
		qualityStatus: 'passed',
		qualityReportSha256: QUALITY_SHA256,
		provenanceSha256: PROVENANCE_SHA256
	};
}

function authority() {
	return {
		async resolveDecision(input: { action: string; riskClasses: readonly string[] }) {
			return {
				schemaVersion: 'authority-decision/1',
				decisionId: 'decision-retry-actor',
				grantId: 'grant-retry-actor',
				active: true,
				outcome: 'allow',
				evaluatedAt: new Date().toISOString(),
				policy: { id: 'review-route', version: '1', digest: 'review-route-policy' },
				reasonCodes: ['server_resolved'],
				obligations: input.riskClasses.map((riskClass) => ({
					type: 'nexartis.action',
					actions: [input.action],
					riskClass
				})),
				effectiveChain: ['grant-retry-actor']
			};
		}
	};
}

function event(input: {
	path: '/api/approvals' | '/api/register';
	body: unknown;
	actorId: string;
	services: Record<string, unknown>;
}) {
	return {
		request: new Request(`https://studio-dev.musicvideoshow.ai${input.path}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(input.body)
		}),
		locals: {
			requestId: 'request-cloud-review-route',
			tenantRef: 'musicvideoshow',
			user: {
				isAuthenticated: true,
				id: input.actorId,
				email: `${input.actorId}@example.invalid`,
				roles: ['showrunner']
			},
			platformServices: {
				authority: authority(),
				studioProjectAccess: {
					async authorize() {
						return { role: 'editor', canEdit: true, canShare: false };
					}
				},
				...input.services
			}
		},
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'cloudflare' } }
	} as never;
}

describe('cloud review routes', () => {
	it('uses the immutable claimed approval identity after a fresh same-actor allow', async () => {
		const claimed = {
			...evidence('ready_for_review'),
			commandId: 'generation-approval:job-review-route',
			decision: 'approve' as const,
			actorId: 'actor-a',
			authorityDecisionId: 'decision-original-claim',
			status: 'pending' as const
		};
		const recorder = {
			recordApproval: vi.fn(async () => ({
				approvalId: 'platform-approval',
				receiptId: 'platform-approval-receipt'
			}))
		};
		const store = {
			resolveReviewEvidence: vi.fn(async () => evidence('ready_for_review')),
			claimApproval: vi.fn(async () => claimed),
			confirmApproval: vi.fn(async () => ({
				...claimed,
				state: 'approved',
				status: 'confirmed' as const
			}))
		};
		const response = await approve(
			event({
				path: '/api/approvals',
				actorId: 'actor-a',
				body: {
					jobId: 'job-review-route',
					choice: {
						requestId: `approval:${OUTPUT_SHA256}`,
						kind: 'option',
						selection: ['approve']
					}
				},
				services: { cloudReviewControlPlane: store, approvals: recorder }
			})
		);

		expect(response.status).toBe(201);
		expect(recorder.recordApproval).toHaveBeenCalledWith(
			expect.objectContaining({
				actorId: 'actor-a',
				authorityDecisionId: 'decision-original-claim',
				tenantRef: 'musicvideoshow',
				outputSha256: OUTPUT_SHA256,
				qualityReportSha256: QUALITY_SHA256
			})
		);
	});

	it('rejects an approval retry by actor B before the external approval effect', async () => {
		const recorder = { recordApproval: vi.fn() };
		const store = {
			resolveReviewEvidence: vi.fn(async () => evidence('ready_for_review')),
			claimApproval: vi.fn(async () => {
				throw new CloudReviewError(
					'cloud_review_conflict',
					409,
					'Approval was already claimed by actor A'
				);
			})
		};
		const response = await approve(
			event({
				path: '/api/approvals',
				actorId: 'actor-b',
				body: {
					jobId: 'job-review-route',
					choice: {
						requestId: `approval:${OUTPUT_SHA256}`,
						kind: 'option',
						selection: ['approve']
					}
				},
				services: { cloudReviewControlPlane: store, approvals: recorder }
			})
		);

		expect(response.status).toBe(409);
		expect(recorder.recordApproval).not.toHaveBeenCalled();
	});

	it('rejects a registration retry by actor B before the external projection effect', async () => {
		const registrar = { register: vi.fn() };
		const store = {
			resolveReviewEvidence: vi.fn(async () => evidence('approved')),
			claimRegistration: vi.fn(async () => {
				throw new CloudReviewError(
					'cloud_review_conflict',
					409,
					'Registration was already claimed by actor A'
				);
			})
		};
		const response = await register(
			event({
				path: '/api/register',
				actorId: 'actor-b',
				body: { jobId: 'job-review-route' },
				services: { cloudReviewControlPlane: store, teamAssetProjection: registrar }
			})
		);

		expect(response.status).toBe(409);
		expect(registrar.register).not.toHaveBeenCalled();
	});

	it('keeps pending registration retryable, then converges visibly and idempotently', async () => {
		let command: CloudRegistrationCommand = {
			...evidence('approved'),
			commandId: 'generation-registration:job-review-route',
			approvalId: 'generation-approval:job-review-route',
			actorId: 'actor-a',
			authorityDecisionId: 'decision-original-claim',
			status: 'pending'
		};
		const store = {
			resolveReviewEvidence: vi.fn(async () => evidence('approved')),
			claimRegistration: vi.fn(async () => command),
			confirmRegistration: vi.fn(
				async (input: {
					contentDid: string;
					mediaDid?: string;
					projectionStatus: 'pending' | 'visible';
					platformReceiptId?: string;
				}) => {
					command = {
						...command,
						status: input.projectionStatus === 'visible' ? 'confirmed' : 'pending',
						contentDid: input.contentDid,
						...(input.mediaDid ? { mediaDid: input.mediaDid } : {}),
						projectionStatus: input.projectionStatus,
						...(input.platformReceiptId ? { platformReceiptId: input.platformReceiptId } : {})
					};
					return command;
				}
			)
		};
		const registrar = {
			register: vi
				.fn()
				.mockResolvedValueOnce({
					status: 'pending',
					contentDid: 'did:ric:content:job-review-route',
					receiptId: 'projection-pending-receipt'
				})
				.mockResolvedValueOnce({
					status: 'visible',
					contentDid: 'did:ric:content:job-review-route',
					mediaDid: 'did:ric:media:job-review-route',
					receiptId: 'projection-visible-receipt'
				})
		};
		const makeEvent = () =>
			event({
				path: '/api/register',
				actorId: 'actor-a',
				body: { jobId: 'job-review-route' },
				services: { cloudReviewControlPlane: store, teamAssetProjection: registrar }
			});

		const pending = await register(makeEvent());
		expect(pending.status).toBe(202);
		expect(await pending.json()).toMatchObject({ status: 'pending', projection: 'pending' });
		expect(registrar.register).toHaveBeenLastCalledWith(
			expect.objectContaining({
				actorId: 'actor-a',
				authorityDecisionId: 'decision-original-claim',
				approvalId: 'generation-approval:job-review-route'
			})
		);

		const visible = await register(makeEvent());
		expect(visible.status).toBe(200);
		expect(await visible.json()).toMatchObject({ status: 'confirmed', projection: 'visible' });

		const duplicate = await register(makeEvent());
		expect(duplicate.status).toBe(200);
		expect(await duplicate.json()).toMatchObject({ duplicate: true, projection: 'visible' });
		expect(registrar.register).toHaveBeenCalledTimes(2);
	});
});
