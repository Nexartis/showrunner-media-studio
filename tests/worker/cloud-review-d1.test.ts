import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';

import { D1CloudReviewControlPlane } from '../../src/lib/server/generation/cloud-review';

const migrations = Reflect.get(env, 'TEST_MIGRATIONS') as Array<{
	name: string;
	queries: string[];
}>;

beforeAll(async () => {
	for (const migration of migrations) {
		await env.STUDIO_DB.batch(migration.queries.map((query) => env.STUDIO_DB.prepare(query)));
	}
});

async function seedReviewable(jobId: string, tenantRef: string, digest: string) {
	await env.STUDIO_DB.prepare(
		`INSERT INTO generation_jobs (
		 job_id, idempotency_key, workflow_instance_id, revision_snapshot_sha256,
		 state, revision, approved_max_usd, tenant_ref, project_id, brief_revision,
		 generation_spec_sha256, submitted_by, authority_decision_id,
		 queue_dispatch_state, output_r2_key, output_marker_key, output_sha256,
		 output_byte_length, output_content_type, created_at, updated_at
		) VALUES (?, ?, ?, ?, 'ready_for_review', 4, 1, ?, ?, 1, ?, ?, ?,
		 'enqueued', ?, ?, ?, 1024, 'video/mp4', ?, ?)`
	)
		.bind(
			jobId,
			`idempotency:${jobId}`,
			`workflow:${jobId}`,
			'a'.repeat(64),
			tenantRef,
			`project:${jobId}`,
			'b'.repeat(64),
			'actor-1',
			'admission-decision-1',
			`generation/${jobId}/output.mp4`,
			`generation/${jobId}/output.custody.json`,
			digest,
			'2026-08-31T21:00:00.000Z',
			'2026-08-31T21:00:00.000Z'
		)
		.run();
}

describe('D1 cloud review authority', () => {
	it('derives exact custody and QC, then confirms approval and registration idempotently', async () => {
		const tenantRef = `review-${crypto.randomUUID()}`;
		const jobId = `job-${crypto.randomUUID()}`;
		const outputSha256 = 'c'.repeat(64);
		await seedReviewable(jobId, tenantRef, outputSha256);
		const store = new D1CloudReviewControlPlane(env.STUDIO_DB);
		await store.recordQualityEvidence({
			jobId,
			tenantRef,
			artifactSha256: outputSha256,
			qualityStatus: 'passed',
			qualityReportSha256: 'd'.repeat(64),
			provenanceSha256: 'e'.repeat(64),
			recordedAt: '2026-08-31T21:01:00.000Z'
		});

		await expect(store.resolveReviewEvidence(jobId, 'wrong-tenant')).rejects.toMatchObject({
			code: 'cloud_review_evidence_unavailable'
		});
		const claimed = await store.claimApproval({
			jobId,
			tenantRef,
			decision: 'approve',
			actorId: 'reviewer-1',
			authorityDecisionId: 'decision-approve',
			now: new Date('2026-08-31T21:02:00.000Z')
		});
		expect(claimed).toMatchObject({ status: 'pending', outputSha256 });
		expect(
			await store.claimApproval({
				jobId,
				tenantRef,
				decision: 'approve',
				actorId: 'reviewer-1',
				authorityDecisionId: 'decision-approve'
			})
		).toMatchObject({ commandId: claimed.commandId, status: 'pending' });

		const approved = await store.confirmApproval({
			commandId: claimed.commandId,
			tenantRef,
			platformApprovalId: 'platform-approval-1',
			platformReceiptId: 'platform-approval-receipt-1',
			now: new Date('2026-08-31T21:03:00.000Z')
		});
		expect(approved).toMatchObject({ status: 'confirmed', state: 'approved' });
		expect(
			await store.confirmApproval({
				commandId: claimed.commandId,
				tenantRef,
				platformApprovalId: 'platform-approval-1',
				platformReceiptId: 'platform-approval-receipt-1'
			})
		).toMatchObject({ receiptId: approved.receiptId, state: 'approved' });

		const registration = await store.claimRegistration({
			jobId,
			tenantRef,
			actorId: 'reviewer-1',
			authorityDecisionId: 'decision-register'
		});
		const registered = await store.confirmRegistration({
			commandId: registration.commandId,
			tenantRef,
			contentDid: 'did:ric:content:server-managed',
			mediaDid: 'did:ric:media:server-managed',
			projectionStatus: 'visible',
			platformReceiptId: 'platform-registration-receipt-1'
		});
		expect(registered).toMatchObject({
			status: 'confirmed',
			contentDid: 'did:ric:content:server-managed',
			outputSha256
		});
		expect(
			await store.confirmRegistration({
				commandId: registration.commandId,
				tenantRef,
				contentDid: 'did:ric:content:server-managed',
				mediaDid: 'did:ric:media:server-managed',
				projectionStatus: 'visible'
			})
		).toMatchObject({ receiptId: registered.receiptId, status: 'confirmed' });

		const receipts = await env.STUDIO_DB.prepare(
			`SELECT operation FROM generation_receipts
			 WHERE job_id = ? AND operation IN ('approval', 'registration') ORDER BY operation`
		)
			.bind(jobId)
			.all<{ operation: string }>();
		expect(receipts.results.map((row) => row.operation)).toEqual(['approval', 'registration']);
	});

	it('persists failed QC evidence while refusing approval', async () => {
		const tenantRef = `review-failed-${crypto.randomUUID()}`;
		const jobId = `job-failed-${crypto.randomUUID()}`;
		const store = new D1CloudReviewControlPlane(env.STUDIO_DB);
		await seedReviewable(jobId, tenantRef, 'f'.repeat(64));
		await expect(
			store.recordQualityEvidence({
				jobId,
				tenantRef,
				artifactSha256: 'f'.repeat(64),
				qualityStatus: 'failed',
				qualityReportSha256: '1'.repeat(64),
				provenanceSha256: '2'.repeat(64)
			})
		).resolves.toMatchObject({ qualityStatus: 'failed' });
		await expect(store.resolveReviewEvidence(jobId, tenantRef)).rejects.toMatchObject({
			code: 'cloud_review_evidence_unavailable'
		});
	});
});
