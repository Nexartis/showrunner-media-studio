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
