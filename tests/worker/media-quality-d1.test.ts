// SPDX-License-Identifier: MIT
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';

import type { CustodyMarker } from '../../workers/generation/contracts';
import { D1GenerationLedger } from '../../workers/generation/ledger';
import type { MediaQualityDecision } from '../../workers/generation/media-quality';

const migrations = Reflect.get(env, 'TEST_MIGRATIONS') as Array<{
	name: string;
	queries: string[];
}>;

beforeAll(async () => {
	for (const migration of migrations) {
		await env.STUDIO_DB.batch(migration.queries.map((query) => env.STUDIO_DB.prepare(query)));
	}
});

function marker(jobId: string): CustodyMarker {
	return {
		schema: 'media-studio-output-custody/v1',
		jobId,
		providerJobId: `provider-${jobId}`,
		objectKey: `generation/${jobId}/raw.mp4`,
		markerKey: `generation/${jobId}/raw.custody.json`,
		sha256: 'a'.repeat(64),
		byteLength: 4096,
		contentType: 'video/mp4',
		r2Version: 'raw-version-1',
		r2Etag: 'raw-etag-1',
		storedAt: '2026-08-31T23:10:00.000Z'
	};
}

function decision(
	source: CustodyMarker,
	status: 'passed' | 'unavailable' = 'passed'
): MediaQualityDecision {
	const passed = status === 'passed';
	return {
		status,
		source,
		...(passed ? { delivery: source } : {}),
		qualityReportSha256: 'b'.repeat(64),
		provenanceSha256: 'c'.repeat(64),
		inspectorId: 'd1-test-inspector',
		inspectorVersion: '1.0.0',
		recordedAt: '2026-08-31T23:11:00.000Z',
		reasonCode: passed ? 'media_quality_passed' : 'explicit_media_quality_service_required',
		evidenceJson: JSON.stringify({ status }),
		...(passed ? {} : { failureClass: 'media_quality_service_unavailable' as const })
	};
}

async function seedIngesting(jobId: string, tenantRef: string, source: CustodyMarker) {
	await env.STUDIO_DB.prepare(
		`INSERT INTO generation_jobs (
		 job_id, idempotency_key, workflow_instance_id, revision_snapshot_sha256,
		 state, revision, approved_max_usd, paid_submit_count, provider_call_attempts,
		 provider_job_id, provider_status, tenant_ref, project_id, brief_revision,
		 generation_spec_sha256, submitted_by, authority_decision_id, queue_dispatch_state,
		 raw_r2_key, raw_marker_key, raw_sha256, raw_byte_length, raw_content_type,
		 raw_r2_version, raw_r2_etag, raw_stored_at, created_at, updated_at
		) VALUES (?, ?, ?, ?, 'ingesting', 4, 1, 1, 1, ?, 'succeeded', ?, ?, 1,
		 ?, 'actor-1', 'authority-1', 'enqueued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
	)
		.bind(
			jobId,
			`idempotency:${jobId}`,
			`workflow:${jobId}`,
			'd'.repeat(64),
			source.providerJobId,
			tenantRef,
			`project:${jobId}`,
			'e'.repeat(64),
			source.objectKey,
			source.markerKey,
			source.sha256,
			source.byteLength,
			source.contentType,
			source.r2Version,
			source.r2Etag,
			source.storedAt,
			'2026-08-31T23:00:00.000Z',
			source.storedAt
		)
		.run();
}

describe('D1 media quality projection', () => {
	it('projects passed exact delivery once while preserving immutable raw custody', async () => {
		const jobId = `quality-pass-${crypto.randomUUID()}`;
		const tenantRef = `tenant-${crypto.randomUUID()}`;
		const source = marker(jobId);
		await seedIngesting(jobId, tenantRef, source);
		const ledger = new D1GenerationLedger(env.STUDIO_DB);
		const evidence = decision(source);

		const first = await ledger.recordQualityDecision(jobId, evidence);
		const duplicate = await ledger.recordQualityDecision(jobId, evidence);

		expect(first).toMatchObject({ state: 'ready_for_review', revision: 5, rawCustody: source });
		expect(duplicate).toMatchObject({ state: 'ready_for_review', revision: 5 });
		const persisted = await env.STUDIO_DB.prepare(
			`SELECT state, raw_sha256, output_sha256, media_quality_status
			 FROM generation_jobs WHERE job_id = ?`
		)
			.bind(jobId)
			.first<Record<string, string>>();
		expect(persisted).toEqual({
			state: 'ready_for_review',
			raw_sha256: source.sha256,
			output_sha256: source.sha256,
			media_quality_status: 'passed'
		});
		const immutableEvidence = await env.STUDIO_DB.prepare(
			`SELECT status, source_artifact_sha256, delivery_artifact_sha256
			 FROM generation_media_quality_evidence WHERE job_id = ?`
		)
			.bind(jobId)
			.first<Record<string, string>>();
		expect(immutableEvidence).toEqual({
			status: 'passed',
			source_artifact_sha256: source.sha256,
			delivery_artifact_sha256: source.sha256
		});
	});

	it('quarantines unavailable QC with raw custody retained and no reviewable output', async () => {
		const jobId = `quality-unavailable-${crypto.randomUUID()}`;
		const source = marker(jobId);
		await seedIngesting(jobId, `tenant-${crypto.randomUUID()}`, source);

		await new D1GenerationLedger(env.STUDIO_DB).recordQualityDecision(
			jobId,
			decision(source, 'unavailable')
		);
		const persisted = await env.STUDIO_DB.prepare(
			`SELECT state, failure_class, raw_sha256, output_sha256, media_quality_status
			 FROM generation_jobs WHERE job_id = ?`
		)
			.bind(jobId)
			.first<{
				state: string;
				failure_class: string;
				raw_sha256: string;
				output_sha256: string | null;
				media_quality_status: string;
			}>();
		expect(persisted).toEqual({
			state: 'quarantined',
			failure_class: 'media_quality_service_unavailable',
			raw_sha256: source.sha256,
			output_sha256: null,
			media_quality_status: 'unavailable'
		});
	});

	it('database trigger refuses a direct ready-for-review bypass without passed evidence', async () => {
		const jobId = `quality-bypass-${crypto.randomUUID()}`;
		const source = marker(jobId);
		await seedIngesting(jobId, `tenant-${crypto.randomUUID()}`, source);

		await expect(
			env.STUDIO_DB.prepare(
				`UPDATE generation_jobs SET state = 'ready_for_review', output_sha256 = ?
				 WHERE job_id = ?`
			)
				.bind(source.sha256, jobId)
				.run()
		).rejects.toThrow(/ready_for_review_requires_authoritative_chain/u);
	});
});
