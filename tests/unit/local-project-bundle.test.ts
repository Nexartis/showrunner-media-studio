import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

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

		const bundle = source.exportProjectBundle('bumper-one');
		expect(bundle.payload.mediaArtifacts[0]).not.toHaveProperty('private_locator');
		expect(() => assertSafeProjectBundle(bundle)).not.toThrow();
		source.close();

		const destinationRoot = root();
		const destination = createLocalSqliteControlPlaneStore({
			path: join(destinationRoot, 'control-plane.db'),
			artifactRoot: join(destinationRoot, 'artifacts')
		});
		expect(destination.importProjectBundle(bundle, 'trusted-local-tenant')).toEqual({
			projectId: 'bumper-one',
			artifactCount: 1
		});
		expect(destination.getLatestSpec('bumper-one')?.spec).toEqual({ prompt: 'Prismatic ident' });
		expect(destination.listOutbox({ aggregateId: 'bumper-one' })).toHaveLength(1);
		expect(
			Buffer.from(await destination.serveFixtureMedia('fixture-one', 'raw').arrayBuffer())
		).toEqual(media);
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
});
