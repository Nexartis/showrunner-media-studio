import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';

import {
	assertSafeProjectBundle,
	localProjectPayloadSha256,
	type LocalProjectBundleV1
} from '$lib/server/local-sqlite';
import { createLocalSqliteControlPlaneStore } from '$lib/server/local-sqlite/node';

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function root() {
	const value = mkdtempSync(join(tmpdir(), 'media-studio-project-bundle-'));
	roots.push(value);
	return value;
}

describe('local project bundles', () => {
	it('round-trips project WIP and custody bytes without exposing private locators', async () => {
		const sourceRoot = root();
		const sourceArtifacts = join(sourceRoot, 'artifacts');
		const source = createLocalSqliteControlPlaneStore({
			path: join(sourceRoot, 'control-plane.db'),
			artifactRoot: sourceArtifacts
		});
		source.createProject({ id: 'bumper-one', tenantRef: 'trusted-local-tenant', name: 'Bumper' });
		source.appendImmutableSpec({
			id: 'brief-one',
			projectId: 'bumper-one',
			schema: 'media-studio-generation-spec/v1',
			spec: { prompt: 'Prismatic ident' }
		});
		source.enqueueOutbox({
			id: 'outbox-one',
			kind: 'draft.saved',
			aggregateType: 'project',
			aggregateId: 'bumper-one',
			idempotencyKey: 'draft:bumper-one:1',
			payload: { revision: 1 }
		});
		source.createFixtureGenerationJob({
			id: 'fixture-one',
			projectId: 'bumper-one',
			briefRevision: 1,
			prompt: 'Prismatic ident',
			resolution: '1080p',
			aspectRatio: '16:9',
			durationSeconds: 10,
			specDigest: 'a'.repeat(64),
			submittedBy: 'local-sidecar-operator',
			authorityDecisionId: 'local:allow'
		});
		const media = Buffer.from('fixture-media-bytes');
		const mediaSha = createHash('sha256').update(media).digest('hex');
		const mediaPath = join(sourceArtifacts, 'fixture-one', 'raw.mp4');
		mkdirSync(join(sourceArtifacts, 'fixture-one'), { recursive: true });
		writeFileSync(mediaPath, media);
		source.database
			.prepare(
				'INSERT INTO fixture_media_artifacts(id, job_id, role, private_locator, sha256, byte_length, media_type, probe_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
			)
			.run(
				'artifact-one',
				'fixture-one',
				'raw',
				mediaPath,
				mediaSha,
				media.byteLength,
				'video/mp4',
				'{}',
				'2026-08-31T12:00:00.000Z'
			);
		const referenceBytes = await sharp({
			create: {
				width: 640,
				height: 480,
				channels: 4,
				background: { r: 40, g: 80, b: 160, alpha: 1 }
			}
		})
			.png()
			.toBuffer();
		const reference = await source.saveReferenceImage({
			projectId: 'bumper-one',
			bytes: referenceBytes,
			declaredMediaType: 'image/png',
			createdBy: 'local-sidecar-operator'
		});

		const bundle = source.exportProjectBundle('bumper-one');
		expect(bundle.payload.mediaArtifacts[0]).not.toHaveProperty('private_locator');
		expect(bundle.payload.referenceAssets[0]).not.toHaveProperty('private_locator');
		expect(() => assertSafeProjectBundle(bundle)).not.toThrow();
		source.close();

		const destinationRoot = root();
		const destination = createLocalSqliteControlPlaneStore({
			path: join(destinationRoot, 'control-plane.db'),
			artifactRoot: join(destinationRoot, 'artifacts')
		});
		expect(destination.importProjectBundle(bundle, 'trusted-local-tenant')).toEqual({
			projectId: 'bumper-one',
			artifactCount: 2
		});
		expect(destination.getLatestSpec('bumper-one')?.spec).toEqual({ prompt: 'Prismatic ident' });
		expect(destination.listOutbox({ aggregateId: 'bumper-one' })).toHaveLength(1);
		expect(
			Buffer.from(await destination.serveFixtureMedia('fixture-one', 'raw').arrayBuffer())
		).toEqual(media);
		expect(
			Buffer.from(await destination.serveReferenceAsset('bumper-one', reference.id).arrayBuffer())
		).toEqual(Buffer.from(bundle.payload.referenceArtifacts[0].base64, 'base64'));
		expect(() => destination.importProjectBundle(bundle, 'trusted-local-tenant')).toThrow(
			'project_import_would_overwrite'
		);
		destination.close();
	});

	it('refuses to export custody bytes that no longer match persisted metadata', () => {
		const sourceRoot = root();
		const artifactRoot = join(sourceRoot, 'artifacts');
		const source = createLocalSqliteControlPlaneStore({
			path: join(sourceRoot, 'control-plane.db'),
			artifactRoot
		});
		source.createProject({
			id: 'changed-bytes',
			tenantRef: 'trusted-local-tenant',
			name: 'Changed'
		});
		source.createFixtureGenerationJob({
			id: 'fixture-changed',
			projectId: 'changed-bytes',
			briefRevision: 1,
			prompt: 'Persisted custody',
			resolution: '1080p',
			aspectRatio: '16:9',
			durationSeconds: 10,
			specDigest: 'c'.repeat(64),
			submittedBy: 'local-sidecar-operator',
			authorityDecisionId: 'local:allow'
		});
		const original = Buffer.from('original-custody-bytes');
		const mediaPath = join(artifactRoot, 'fixture-changed', 'raw.mp4');
		mkdirSync(dirname(mediaPath), { recursive: true });
		writeFileSync(mediaPath, original);
		source.database
			.prepare(
				'INSERT INTO fixture_media_artifacts(id, job_id, role, private_locator, sha256, byte_length, media_type, probe_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
			)
			.run(
				'artifact-changed',
				'fixture-changed',
				'raw',
				mediaPath,
				sha256(original),
				original.byteLength,
				'video/mp4',
				'{}',
				'2026-09-01T00:00:00.000Z'
			);
		writeFileSync(mediaPath, Buffer.from('tampered-custody-bytes'));

		expect(() => source.exportProjectBundle('changed-bytes')).toThrow(
			'project_bundle_artifact_invalid'
		);
		source.close();
	});

	it('rejects recomputed outer manifests when inner evidence or output bindings lie', () => {
		const source = createTruthfulEvidenceBundle();
		const corruptions: Array<[string, (bundle: LocalProjectBundleV1) => void]> = [
			[
				'provenance digest',
				(bundle) => {
					bundle.payload.mediaEvidence[0].provenance_json = stableJson({ source: 'forged' });
				}
			],
			[
				'provenance artifact binding',
				(bundle) => {
					const provenance = JSON.parse(
						String(bundle.payload.mediaEvidence[0].provenance_json)
					) as Record<string, unknown>;
					provenance.deliverySha256 = 'f'.repeat(64);
					bundle.payload.mediaEvidence[0].provenance_json = stableJson(provenance);
					bundle.payload.mediaEvidence[0].provenance_sha256 = sha256(
						String(bundle.payload.mediaEvidence[0].provenance_json)
					);
				}
			],
			[
				'quality artifact binding',
				(bundle) => {
					const quality = JSON.parse(
						String(bundle.payload.mediaEvidence[0].quality_report_json)
					) as Record<string, unknown>;
					quality.artifactSha256 = 'e'.repeat(64);
					bundle.payload.mediaEvidence[0].quality_report_json = stableJson(quality);
					bundle.payload.mediaEvidence[0].quality_report_sha256 = sha256(
						String(bundle.payload.mediaEvidence[0].quality_report_json)
					);
				}
			],
			[
				'approval output binding',
				(bundle) => (bundle.payload.approvals[0].output_sha256 = 'd'.repeat(64))
			],
			[
				'handoff output binding',
				(bundle) => (bundle.payload.handoffs[0].output_sha256 = 'c'.repeat(64))
			],
			[
				'receipt payload binding',
				(bundle) => {
					const receipt = JSON.parse(String(bundle.payload.receipts[0].payload_json)) as Record<
						string,
						unknown
					>;
					receipt.outputSha256 = 'b'.repeat(64);
					bundle.payload.receipts[0].payload_json = stableJson(receipt);
					bundle.payload.receipts[0].payload_sha256 = sha256(
						String(bundle.payload.receipts[0].payload_json)
					);
				}
			]
		];

		for (const [label, corrupt] of corruptions) {
			const bundle = structuredClone(source.bundle) as LocalProjectBundleV1;
			corrupt(bundle);
			bundle.payloadSha256 = localProjectPayloadSha256(bundle.payload);
			expect(() => assertSafeProjectBundle(bundle), label).toThrow(
				/project_bundle_(?:evidence|relationship)_invalid/
			);
		}
		const destinationRoot = root();
		const destination = createLocalSqliteControlPlaneStore({
			path: join(destinationRoot, 'control-plane.db'),
			artifactRoot: join(destinationRoot, 'artifacts')
		});
		expect(destination.importProjectBundle(source.bundle, 'trusted-local-tenant')).toEqual({
			projectId: 'truthful-project',
			artifactCount: 2
		});
		expect(
			destination.database
				.prepare(
					'SELECT provenance_json, provenance_sha256 FROM fixture_media_evidence WHERE job_id = ?'
				)
				.get('fixture-truth')
		).toMatchObject({
			provenance_json: source.bundle.payload.mediaEvidence[0].provenance_json,
			provenance_sha256: source.bundle.payload.mediaEvidence[0].provenance_sha256
		});
		destination.close();
		source.store.close();
	});

	it('rejects approvals without passed QC and handoffs without approval', () => {
		const source = createTruthfulEvidenceBundle();
		const failedQc = structuredClone(source.bundle) as LocalProjectBundleV1;
		failedQc.payload.mediaEvidence[0].qc_status = 'failed';
		const quality = JSON.parse(
			String(failedQc.payload.mediaEvidence[0].quality_report_json)
		) as Record<string, unknown>;
		quality.passed = false;
		failedQc.payload.mediaEvidence[0].quality_report_json = stableJson(quality);
		failedQc.payload.mediaEvidence[0].quality_report_sha256 = sha256(
			String(failedQc.payload.mediaEvidence[0].quality_report_json)
		);
		const provenance = JSON.parse(
			String(failedQc.payload.mediaEvidence[0].provenance_json)
		) as Record<string, unknown>;
		provenance.qualityReportSha256 = failedQc.payload.mediaEvidence[0].quality_report_sha256;
		failedQc.payload.mediaEvidence[0].provenance_json = stableJson(provenance);
		failedQc.payload.mediaEvidence[0].provenance_sha256 = sha256(
			String(failedQc.payload.mediaEvidence[0].provenance_json)
		);
		failedQc.payloadSha256 = localProjectPayloadSha256(failedQc.payload);
		expect(() => assertSafeProjectBundle(failedQc)).toThrow('project_bundle_relationship_invalid');

		const rejected = structuredClone(source.bundle) as LocalProjectBundleV1;
		rejected.payload.approvals[0].decision = 'reject';
		const approvalReceipt = JSON.parse(String(rejected.payload.receipts[0].payload_json)) as Record<
			string,
			unknown
		>;
		approvalReceipt.decision = 'reject';
		rejected.payload.receipts[0].payload_json = stableJson(approvalReceipt);
		rejected.payload.receipts[0].payload_sha256 = sha256(
			String(rejected.payload.receipts[0].payload_json)
		);
		rejected.payloadSha256 = localProjectPayloadSha256(rejected.payload);
		expect(() => assertSafeProjectBundle(rejected)).toThrow('project_bundle_relationship_invalid');
		source.store.close();
	});

	it('rejects traversal and untrusted table columns before writing', () => {
		const sourceRoot = root();
		const source = createLocalSqliteControlPlaneStore({
			path: join(sourceRoot, 'control-plane.db')
		});
		source.createProject({ id: 'bumper-two', tenantRef: 'trusted-local-tenant', name: 'Bumper' });
		const original = source.exportProjectBundle('bumper-two');
		source.close();

		const traversal = structuredClone(original) as LocalProjectBundleV1;
		traversal.payload.artifacts.push({
			path: '../escape.mp4',
			jobId: 'fixture-safe',
			role: 'raw',
			sha256: createHash('sha256').update('').digest('hex'),
			byteLength: 0,
			mediaType: 'video/mp4',
			base64: ''
		});
		traversal.payload.mediaArtifacts.push({
			id: 'artifact-safe',
			job_id: 'fixture-safe',
			role: 'raw',
			sha256: traversal.payload.artifacts[0].sha256,
			byte_length: 0,
			media_type: 'video/mp4',
			probe_json: '{}',
			created_at: traversal.exportedAt
		});
		traversal.payloadSha256 = localProjectPayloadSha256(traversal.payload);
		expect(() => assertSafeProjectBundle(traversal)).toThrow('project_bundle_path_invalid');

		const injected = structuredClone(original) as LocalProjectBundleV1;
		injected.payload.project.sql_injection = 'ignored';
		injected.payloadSha256 = localProjectPayloadSha256(injected.payload);
		const destinationRoot = root();
		const destination = createLocalSqliteControlPlaneStore({
			path: join(destinationRoot, 'control-plane.db')
		});
		expect(() => destination.importProjectBundle(injected, 'trusted-local-tenant')).toThrow(
			'project_bundle_columns_invalid'
		);
		expect(destination.getProject('bumper-two')).toBeUndefined();
		destination.close();
	});

	it('rejects every cross-project and cross-custody relationship before import writes', async () => {
		const sourceRoot = root();
		const artifactRoot = join(sourceRoot, 'artifacts');
		const source = createLocalSqliteControlPlaneStore({
			path: join(sourceRoot, 'control-plane.db'),
			artifactRoot
		});
		source.createProject({
			id: 'scoped-bundle',
			tenantRef: 'trusted-local-tenant',
			name: 'Scoped'
		});
		source.appendImmutableSpec({
			id: 'brief-scoped',
			projectId: 'scoped-bundle',
			schema: 'media-studio-generation-spec/v1',
			spec: { prompt: 'Scoped prompt' }
		});
		source.enqueueOutbox({
			id: 'outbox-scoped',
			kind: 'draft.saved',
			aggregateType: 'project',
			aggregateId: 'scoped-bundle',
			idempotencyKey: 'draft:scoped-bundle:1',
			payload: { revision: 1 }
		});
		source.createFixtureGenerationJob({
			id: 'fixture-scoped',
			projectId: 'scoped-bundle',
			briefRevision: 1,
			prompt: 'Scoped prompt',
			resolution: '1080p',
			aspectRatio: '16:9',
			durationSeconds: 10,
			specDigest: 'b'.repeat(64),
			submittedBy: 'local-sidecar-operator',
			authorityDecisionId: 'local:allow'
		});
		const media = Buffer.from('scoped-media-bytes');
		const mediaSha = createHash('sha256').update(media).digest('hex');
		const mediaPath = join(artifactRoot, 'fixture-scoped', 'raw.mp4');
		mkdirSync(dirname(mediaPath), { recursive: true });
		writeFileSync(mediaPath, media);
		source.database
			.prepare(
				'INSERT INTO fixture_media_artifacts(id, job_id, role, private_locator, sha256, byte_length, media_type, probe_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
			)
			.run(
				'artifact-scoped',
				'fixture-scoped',
				'raw',
				mediaPath,
				mediaSha,
				media.byteLength,
				'video/mp4',
				'{}',
				'2026-09-01T00:00:00.000Z'
			);
		const referenceBytes = await sharp({
			create: {
				width: 640,
				height: 480,
				channels: 4,
				background: { r: 20, g: 40, b: 80, alpha: 1 }
			}
		})
			.png()
			.toBuffer();
		await source.saveReferenceImage({
			projectId: 'scoped-bundle',
			bytes: referenceBytes,
			declaredMediaType: 'image/png',
			createdBy: 'local-sidecar-operator'
		});
		const original = source.exportProjectBundle('scoped-bundle');
		source.close();

		const corruptions: Array<[string, (bundle: LocalProjectBundleV1) => void]> = [
			['project spec', (bundle) => (bundle.payload.projectSpecs[0].project_id = 'victim-project')],
			['outbox', (bundle) => (bundle.payload.outbox[0].aggregate_id = 'victim-project')],
			['fixture job', (bundle) => (bundle.payload.fixtureJobs[0].project_id = 'victim-project')],
			['fixture spec', (bundle) => (bundle.payload.fixtureSpecs[0].project_id = 'victim-project')],
			[
				'fixture revision',
				(bundle) => bundle.payload.fixtureRevisions.push({ job_id: 'foreign-job' })
			],
			[
				'media artifact',
				(bundle) => {
					bundle.payload.mediaArtifacts[0].job_id = 'foreign-job';
					bundle.payload.artifacts[0].jobId = 'foreign-job';
					bundle.payload.artifacts[0].path = 'artifacts/foreign-job/raw.mp4';
				}
			],
			[
				'media evidence artifact',
				(bundle) =>
					bundle.payload.mediaEvidence.push({
						job_id: 'fixture-scoped',
						raw_artifact_id: 'foreign-artifact',
						delivery_artifact_id: null
					})
			],
			[
				'approval artifact',
				(bundle) =>
					bundle.payload.approvals.push({
						id: 'approval-foreign',
						job_id: 'fixture-scoped',
						artifact_id: 'foreign-artifact'
					})
			],
			[
				'handoff approval',
				(bundle) =>
					bundle.payload.handoffs.push({
						id: 'handoff-foreign',
						job_id: 'fixture-scoped',
						artifact_id: 'artifact-scoped',
						approval_id: 'foreign-approval'
					})
			],
			[
				'receipt approval',
				(bundle) =>
					bundle.payload.receipts.push({
						id: 'receipt-foreign',
						job_id: 'fixture-scoped',
						approval_id: 'foreign-approval',
						handoff_id: null
					})
			],
			[
				'reference asset',
				(bundle) => (bundle.payload.referenceAssets[0].project_id = 'victim-project')
			]
		];
		for (const [label, corrupt] of corruptions) {
			const bundle = structuredClone(original) as LocalProjectBundleV1;
			corrupt(bundle);
			bundle.payloadSha256 = localProjectPayloadSha256(bundle.payload);
			expect(() => assertSafeProjectBundle(bundle), label).toThrow(
				'project_bundle_relationship_invalid'
			);
		}

		const crossProject = structuredClone(original) as LocalProjectBundleV1;
		crossProject.payload.projectSpecs[0].project_id = 'victim-project';
		crossProject.payloadSha256 = localProjectPayloadSha256(crossProject.payload);
		const destinationRoot = root();
		const destination = createLocalSqliteControlPlaneStore({
			path: join(destinationRoot, 'control-plane.db'),
			artifactRoot: join(destinationRoot, 'artifacts')
		});
		destination.createProject({
			id: 'victim-project',
			tenantRef: 'trusted-local-tenant',
			name: 'Victim'
		});
		expect(() => destination.importProjectBundle(crossProject, 'trusted-local-tenant')).toThrow(
			'project_bundle_relationship_invalid'
		);
		expect(destination.getProject('scoped-bundle')).toBeUndefined();
		expect(destination.getLatestSpec('victim-project')).toBeUndefined();
		destination.close();
	});
});

function createTruthfulEvidenceBundle() {
	const sourceRoot = root();
	const artifactRoot = join(sourceRoot, 'artifacts');
	const store = createLocalSqliteControlPlaneStore({
		path: join(sourceRoot, 'control-plane.db'),
		artifactRoot
	});
	const jobId = 'fixture-truth';
	store.createProject({ id: 'truthful-project', tenantRef: 'trusted-local-tenant', name: 'Truth' });
	store.createFixtureGenerationJob({
		id: jobId,
		projectId: 'truthful-project',
		briefRevision: 1,
		prompt: 'Truthful evidence',
		resolution: '1080p',
		aspectRatio: '16:9',
		durationSeconds: 10,
		specDigest: 'a'.repeat(64),
		submittedBy: 'local-sidecar-operator',
		authorityDecisionId: 'local:allow'
	});
	const raw = Buffer.from('truthful-raw-bytes');
	const delivery = Buffer.from('truthful-delivery-bytes');
	const rawSha256 = sha256(raw);
	const deliverySha256 = sha256(delivery);
	const rawPath = join(artifactRoot, jobId, 'raw.mp4');
	const deliveryPath = join(artifactRoot, jobId, 'delivery.mp4');
	mkdirSync(dirname(rawPath), { recursive: true });
	writeFileSync(rawPath, raw);
	writeFileSync(deliveryPath, delivery);
	const createdAt = '2026-09-01T00:00:00.000Z';
	const artifactInsert = store.database.prepare(
		'INSERT INTO fixture_media_artifacts(id, job_id, role, private_locator, sha256, byte_length, media_type, probe_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
	);
	artifactInsert.run(
		'artifact-raw',
		jobId,
		'raw',
		rawPath,
		rawSha256,
		raw.byteLength,
		'video/mp4',
		'{}',
		createdAt
	);
	artifactInsert.run(
		'artifact-delivery',
		jobId,
		'delivery',
		deliveryPath,
		deliverySha256,
		delivery.byteLength,
		'video/mp4',
		'{}',
		createdAt
	);
	const qualityJson = stableJson({
		schema: 'media-studio-quality-report/v1',
		profileId: 'ai-music-video-channel-bumper',
		profileRevision: '1',
		artifactSha256: deliverySha256,
		passed: true,
		findings: []
	});
	const finishingJson = stableJson({
		schema: 'media-studio-finishing-manifest/v1',
		sourceSha256: rawSha256
	});
	const finishingSha256 = sha256(finishingJson);
	const derivativeManifest = {
		schema: 'media-studio-derivative-manifest/v1',
		claimFormat: 'unsigned-local-derivative-evidence',
		signedC2paClaim: false,
		relationship: 'derived-from',
		ingredient: { sha256: rawSha256 },
		successor: { sha256: deliverySha256 },
		finishingManifestSha256: finishingSha256
	};
	const provenanceJson = stableJson({
		schema: 'media-studio-provenance/v1',
		jobId,
		source: 'deterministic-local-fixture',
		rawSha256,
		deliverySha256,
		qualityReportSha256: sha256(qualityJson),
		finishingManifestSha256: finishingSha256,
		derivativeManifest,
		derivativeManifestSha256: sha256(stableJson(derivativeManifest))
	});
	store.database
		.prepare(
			'INSERT INTO fixture_media_evidence(job_id, raw_artifact_id, delivery_artifact_id, qc_status, findings_json, quality_report_json, quality_report_sha256, finishing_manifest_json, finishing_manifest_sha256, provenance_json, provenance_sha256, measured_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
		)
		.run(
			jobId,
			'artifact-raw',
			'artifact-delivery',
			'passed',
			'[]',
			qualityJson,
			sha256(qualityJson),
			finishingJson,
			finishingSha256,
			provenanceJson,
			sha256(provenanceJson),
			createdAt
		);
	store.database
		.prepare(
			'INSERT INTO fixture_approvals(id, job_id, artifact_id, decision, actor_id, authority_decision_id, output_sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
		)
		.run(
			'approval-truth',
			jobId,
			'artifact-delivery',
			'approve',
			'operator-truth',
			'authority-truth',
			deliverySha256,
			createdAt
		);
	store.database
		.prepare(
			'INSERT INTO fixture_handoffs(id, job_id, artifact_id, approval_id, content_did, media_did, output_sha256, actor_id, authority_decision_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
		)
		.run(
			'handoff-truth',
			jobId,
			'artifact-delivery',
			'approval-truth',
			'did:ric:content:truth',
			'did:ric:media:truth',
			deliverySha256,
			'operator-truth',
			'authority-truth',
			'visible',
			createdAt
		);
	const approvalReceipt = stableJson({
		schema: 'media-studio-fixture-approval-receipt/v1',
		approvalId: 'approval-truth',
		jobId,
		artifactId: 'artifact-delivery',
		outputSha256: deliverySha256,
		qualityReportSha256: sha256(qualityJson),
		provenanceSha256: sha256(provenanceJson),
		decision: 'approve',
		actorId: 'operator-truth',
		authorityDecisionId: 'authority-truth',
		createdAt
	});
	const handoffReceipt = stableJson({
		schema: 'media-studio-fixture-handoff-receipt/v1',
		handoffId: 'handoff-truth',
		jobId,
		approvalId: 'approval-truth',
		artifactId: 'artifact-delivery',
		contentDid: 'did:ric:content:truth',
		mediaDid: 'did:ric:media:truth',
		outputSha256: deliverySha256,
		actorId: 'operator-truth',
		authorityDecisionId: 'authority-truth',
		createdAt
	});
	const receiptInsert = store.database.prepare(
		'INSERT INTO fixture_receipts(id, job_id, approval_id, handoff_id, receipt_type, payload_json, payload_sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
	);
	receiptInsert.run(
		'receipt-approval-truth',
		jobId,
		'approval-truth',
		null,
		'fixture.approval',
		approvalReceipt,
		sha256(approvalReceipt),
		createdAt
	);
	receiptInsert.run(
		'receipt-handoff-truth',
		jobId,
		'approval-truth',
		'handoff-truth',
		'fixture.ric-handoff',
		handoffReceipt,
		sha256(handoffReceipt),
		createdAt
	);
	return { store, bundle: store.exportProjectBundle('truthful-project') };
}

function sha256(value: string | Uint8Array): string {
	return createHash('sha256').update(value).digest('hex');
}

function stableJson(value: unknown): string {
	if (value === null || typeof value !== 'object') return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
	return `{${Object.entries(value as Record<string, unknown>)
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
		.join(',')}}`;
}
