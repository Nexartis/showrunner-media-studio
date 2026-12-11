// SPDX-License-Identifier: MIT
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';

import { D1CloudReviewControlPlane } from '../../src/lib/server/generation/cloud-review';
import type { CustodyMarker } from '../../workers/generation/contracts';
import { D1GenerationLedger } from '../../workers/generation/ledger';
import type { MediaQualityDecision } from '../../workers/generation/media-quality';

const migrations = Reflect.get(env, 'TEST_MIGRATIONS') as Array<{
	name: string;
	queries: string[];
}>;

async function sha256Hex(value: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

beforeAll(async () => {
	for (const migration of migrations) {
		await env.STUDIO_DB.batch(migration.queries.map((query) => env.STUDIO_DB.prepare(query)));
	}
});

async function seedReviewable(
	jobId: string,
	tenantRef: string,
	digest: string,
	status: 'passed' | 'unavailable' = 'passed',
	tamperReport = false
) {
	const marker: CustodyMarker = {
		schema: 'media-studio-output-custody/v1',
		jobId,
		providerJobId: `provider-${jobId}`,
		objectKey: `generation/${jobId}/output.mp4`,
		markerKey: `generation/${jobId}/output.custody.json`,
		sha256: digest,
		byteLength: 1024,
		contentType: 'video/mp4',
		r2Version: 'output-version-1',
		r2Etag: 'output-etag-1',
		storedAt: '2026-08-31T21:00:00.000Z'
	};
	await env.STUDIO_DB.prepare(
		`INSERT INTO generation_jobs (
		 job_id, idempotency_key, workflow_instance_id, revision_snapshot_sha256,
		 state, revision, approved_max_usd, paid_submit_count, provider_call_attempts,
		 provider_job_id, provider_status, tenant_ref, project_id, brief_revision,
		 generation_spec_sha256, submitted_by, authority_decision_id,
		 queue_dispatch_state, raw_r2_key, raw_marker_key, raw_sha256,
		 raw_byte_length, raw_content_type, raw_r2_version, raw_r2_etag, raw_stored_at,
		 created_at, updated_at
		) VALUES (?, ?, ?, ?, 'ingesting', 4, 1, 1, 1, ?, 'succeeded', ?, ?, 1, ?, ?, ?,
		 'enqueued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
	)
		.bind(
			jobId,
			`idempotency:${jobId}`,
			`workflow:${jobId}`,
			'a'.repeat(64),
			marker.providerJobId,
			tenantRef,
			`project:${jobId}`,
			'b'.repeat(64),
			'actor-1',
			'admission-decision-1',
			marker.objectKey,
			marker.markerKey,
			marker.sha256,
			marker.byteLength,
			marker.contentType,
			marker.r2Version,
			marker.r2Etag,
			marker.storedAt,
			'2026-08-31T21:00:00.000Z',
			'2026-08-31T21:00:00.000Z'
		)
		.run();
	const qualityReportJson = JSON.stringify({
		schema: 'quality-report/v1',
		status,
		artifactSha256: digest
	});
	const provenanceJson = JSON.stringify({
		schema: 'quality-provenance/v1',
		artifactSha256: digest
	});
	const decision: MediaQualityDecision = {
		status,
		source: marker,
		...(status === 'passed' ? { delivery: marker } : {}),
		qualityReportSha256: await sha256Hex(qualityReportJson),
		provenanceSha256: await sha256Hex(provenanceJson),
		inspectorId: 'cloud-review-test-inspector',
		inspectorVersion: '1.0.0',
		recordedAt: '2026-08-31T21:01:00.000Z',
		reasonCode:
			status === 'passed' ? 'media_quality_passed' : 'explicit_media_quality_service_required',
		evidenceJson: JSON.stringify({
			qualityReportJson: tamperReport ? `${qualityReportJson} ` : qualityReportJson,
			provenanceJson
		}),
		...(status === 'passed' ? {} : { failureClass: 'media_quality_service_unavailable' as const })
	};
	await new D1GenerationLedger(env.STUDIO_DB).recordQualityDecision(jobId, decision);
	return marker;
}

describe('D1 cloud review authority', () => {
	it('derives exact custody and QC, then confirms approval and registration idempotently', async () => {
		const tenantRef = `review-${crypto.randomUUID()}`;
		const jobId = `job-${crypto.randomUUID()}`;
		const outputSha256 = 'c'.repeat(64);
		await seedReviewable(jobId, tenantRef, outputSha256);
		const store = new D1CloudReviewControlPlane(env.STUDIO_DB);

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
				authorityDecisionId: 'decision-approve-fresh-retry'
			})
		).toMatchObject({
			commandId: claimed.commandId,
			status: 'pending',
			authorityDecisionId: 'decision-approve'
		});
		await expect(
			store.claimApproval({
				jobId,
				tenantRef,
				decision: 'approve',
				actorId: 'reviewer-2',
				authorityDecisionId: 'decision-approve-2'
			})
		).rejects.toMatchObject({ code: 'cloud_review_conflict' });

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
		await expect(
			store.claimRegistration({
				jobId,
				tenantRef,
				actorId: 'reviewer-2',
				authorityDecisionId: 'decision-register-2'
			})
		).rejects.toMatchObject({ code: 'cloud_review_conflict' });
		const pending = await store.confirmRegistration({
			commandId: registration.commandId,
			tenantRef,
			contentDid: 'did:ric:content:server-managed',
			mediaDid: 'did:ric:media:server-managed',
			projectionStatus: 'pending',
			platformReceiptId: 'platform-registration-pending-1'
		});
		expect(pending).toMatchObject({
			status: 'pending',
			projectionStatus: 'pending',
			contentDid: 'did:ric:content:server-managed'
		});
		const pendingReceipts = await env.STUDIO_DB.prepare(
			"SELECT COUNT(*) AS count FROM generation_receipts WHERE job_id = ? AND operation = 'registration'"
		)
			.bind(jobId)
			.first<{ count: number }>();
		expect(pendingReceipts?.count).toBe(0);
		await expect(
			store.confirmRegistration({
				commandId: registration.commandId,
				tenantRef,
				contentDid: 'did:ric:content:different',
				mediaDid: 'did:ric:media:server-managed',
				projectionStatus: 'visible'
			})
		).rejects.toMatchObject({ code: 'cloud_review_conflict' });
		expect(
			await store.claimRegistration({
				jobId,
				tenantRef,
				actorId: 'reviewer-1',
				authorityDecisionId: 'decision-register-fresh-retry'
			})
		).toMatchObject({
			status: 'pending',
			projectionStatus: 'pending',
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
		await expect(
			store.confirmRegistration({
				commandId: registration.commandId,
				tenantRef,
				contentDid: 'did:ric:content:server-managed',
				mediaDid: 'did:ric:media:server-managed',
				projectionStatus: 'pending'
			})
		).rejects.toMatchObject({ code: 'cloud_review_conflict' });

		const receipts = await env.STUDIO_DB.prepare(
			`SELECT operation FROM generation_receipts
			 WHERE job_id = ? AND operation IN ('approval', 'registration') ORDER BY operation`
		)
			.bind(jobId)
			.all<{ operation: string }>();
		expect(receipts.results.map((row) => row.operation)).toEqual(['approval', 'registration']);
	});

	it('recomputes durable QC documents before exposing review evidence', async () => {
		const tenantRef = `review-documents-${crypto.randomUUID()}`;
		const jobId = `job-documents-${crypto.randomUUID()}`;
		await seedReviewable(jobId, tenantRef, '8'.repeat(64));
		const row = await env.STUDIO_DB.prepare(
			'SELECT evidence_json FROM generation_media_quality_evidence WHERE job_id = ?'
		)
			.bind(jobId)
			.first<{ evidence_json: string }>();
		expect(row?.evidence_json).toContain('qualityReportJson');
		await expect(
			new D1CloudReviewControlPlane(env.STUDIO_DB).resolveReviewEvidence(jobId, tenantRef)
		).resolves.toMatchObject({ jobId, outputSha256: '8'.repeat(64) });

		const tamperedTenant = `review-documents-tampered-${crypto.randomUUID()}`;
		const tamperedJob = `job-documents-tampered-${crypto.randomUUID()}`;
		await seedReviewable(tamperedJob, tamperedTenant, '7'.repeat(64), 'passed', true);
		await expect(
			new D1CloudReviewControlPlane(env.STUDIO_DB).resolveReviewEvidence(
				tamperedJob,
				tamperedTenant
			)
		).rejects.toMatchObject({ code: 'cloud_review_evidence_unavailable' });
	});

	it('persists failed QC evidence while refusing approval', async () => {
		const tenantRef = `review-failed-${crypto.randomUUID()}`;
		const jobId = `job-failed-${crypto.randomUUID()}`;
		const marker = await seedReviewable(jobId, tenantRef, 'f'.repeat(64), 'unavailable');
		const store = new D1CloudReviewControlPlane(env.STUDIO_DB);
		await expect(store.resolveReviewEvidence(jobId, tenantRef)).rejects.toMatchObject({
			code: 'cloud_review_evidence_unavailable'
		});
		await expect(
			env.STUDIO_DB.prepare(
				'UPDATE generation_media_quality_evidence SET status = ? WHERE job_id = ?'
			)
				.bind('failed', marker.jobId)
				.run()
		).rejects.toThrow(/generation_media_quality_evidence_immutable/u);
	});

	it('refuses synthetic review-state insertion without provider custody and QC evidence', async () => {
		const tenantRef = `review-forged-${crypto.randomUUID()}`;
		const jobId = `job-forged-${crypto.randomUUID()}`;
		await expect(
			env.STUDIO_DB.prepare(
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
					'1'.repeat(64),
					'2026-08-31T21:00:00.000Z',
					'2026-08-31T21:00:00.000Z'
				)
				.run()
		).rejects.toThrow(/review_state_requires_workflow_transition/u);
		await expect(
			new D1CloudReviewControlPlane(env.STUDIO_DB).resolveReviewEvidence(jobId, tenantRef)
		).rejects.toMatchObject({ code: 'cloud_review_evidence_unavailable' });
	});

	it('refuses a direct approval state transition without a claimed authoritative approval', async () => {
		const tenantRef = `review-direct-${crypto.randomUUID()}`;
		const jobId = `job-direct-${crypto.randomUUID()}`;
		await seedReviewable(jobId, tenantRef, '9'.repeat(64));

		await expect(
			env.STUDIO_DB.prepare(
				"UPDATE generation_jobs SET state = 'approved' WHERE job_id = ? AND tenant_ref = ?"
			)
				.bind(jobId, tenantRef)
				.run()
		).rejects.toThrow(/generation_decision_requires_claimed_approval/u);
	});
});
