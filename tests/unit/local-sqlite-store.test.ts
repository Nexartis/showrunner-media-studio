// SPDX-License-Identifier: MIT
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
	createControlPlaneStore,
	ControlPlaneAdapterUnavailableError
} from '$lib/server/local-sqlite';
import {
	ControlPlaneConflictError,
	IdempotencyConflictError,
	PaidSubmissionOutboxForbiddenError
} from '$lib/server/local-sqlite/errors';
import {
	createLocalSqliteControlPlaneStore,
	deriveFixtureHandoffIdentifiers,
	type LocalSqliteControlPlaneStore
} from '$lib/server/local-sqlite/node';
import { SQLITE_MIGRATIONS } from '$lib/server/local-sqlite/schema';

const roots: string[] = [];
const digest = 'a'.repeat(64);

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fileStore(): { store: LocalSqliteControlPlaneStore; path: string } {
	const root = mkdtempSync(join(tmpdir(), 'media-studio-sqlite-'));
	roots.push(root);
	const path = join(root, 'control-plane.db');
	return { store: createLocalSqliteControlPlaneStore({ path }), path };
}

function seeded(store: LocalSqliteControlPlaneStore) {
	const project = store.createProject({
		id: 'project-1',
		tenantRef: 'musicvideoshow',
		name: 'Bumpers'
	});
	const spec = store.appendImmutableSpec({
		id: 'spec-1',
		projectId: project.id,
		schema: 'media-studio-generation-spec/v1',
		spec: { prompt: 'Prismatic channel ident', output: { duration: 10 } }
	});
	const job = store.createJob({ id: 'job-1', projectId: project.id, specId: spec.id });
	return { project, spec, job };
}

function admit(store: LocalSqliteControlPlaneStore) {
	store.transitionJob({ jobId: 'job-1', expectedRevision: 0, to: 'validating' });
	return store.transitionJob({ jobId: 'job-1', expectedRevision: 1, to: 'admitted' });
}

describe('local SQLite control plane', () => {
	it('derives retry-stable handoff DIDs that remain unique across jobs with identical media', () => {
		const first = deriveFixtureHandoffIdentifiers({
			jobId: 'fixture-job-a',
			artifactId: 'delivery-artifact-a',
			outputSha256: digest
		});
		const retry = deriveFixtureHandoffIdentifiers({
			jobId: 'fixture-job-a',
			artifactId: 'delivery-artifact-a',
			outputSha256: digest
		});
		const second = deriveFixtureHandoffIdentifiers({
			jobId: 'fixture-job-b',
			artifactId: 'delivery-artifact-b',
			outputSha256: digest
		});

		expect(retry).toEqual(first);
		expect(second.contentDid).not.toBe(first.contentDid);
		expect(second.mediaDid).not.toBe(first.mediaDid);
	});

	it('enables durable safety pragmas and applies the schema once', () => {
		const { store, path } = fileStore();
		expect(store.database.pragma('journal_mode', { simple: true })).toBe('wal');
		expect(store.database.pragma('foreign_keys', { simple: true })).toBe(1);
		expect(store.database.pragma('busy_timeout', { simple: true })).toBe(5_000);
		expect(
			store.database
				.prepare<[], { count: number }>('SELECT COUNT(*) AS count FROM schema_migrations')
				.get()?.count
		).toBe(SQLITE_MIGRATIONS.length);
		expect(
			store.database
				.prepare<[], { count: number }>(
					"SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'fixture_review_events'"
				)
				.get()?.count
		).toBe(1);
		store.close();
		const reopened = createLocalSqliteControlPlaneStore({ path });
		expect(
			reopened.database
				.prepare<[], { count: number }>('SELECT COUNT(*) AS count FROM schema_migrations')
				.get()?.count
		).toBe(SQLITE_MIGRATIONS.length);
		reopened.close();
	});

	it('upgrades a populated v7 media table without losing immutable artifacts', () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-sqlite-v7-'));
		roots.push(root);
		const path = join(root, 'control-plane.db');
		const database = new Database(path);
		database.exec(`
CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
) STRICT;
`);
		for (const migration of SQLITE_MIGRATIONS.filter((candidate) => candidate.version <= 7)) {
			if (migration.requiresForeignKeysOff) database.pragma('foreign_keys = OFF');
			database
				.transaction(() => {
					database.exec(migration.sql);
					database
						.prepare('INSERT INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
						.run(migration.version, migration.name, '2026-09-08T00:00:00.000Z');
				})
				.immediate();
			if (migration.requiresForeignKeysOff) database.pragma('foreign_keys = ON');
		}
		database
			.prepare(
				'INSERT INTO fixture_generation_specs(job_id, project_id, brief_revision, prompt, resolution, aspect_ratio, duration_seconds, spec_digest, submission_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
			)
			.run(
				'fixture-v7',
				'project-v7',
				1,
				'Preserved source',
				'1080p',
				'16:9',
				8,
				digest,
				'{}',
				'2026-09-08T00:00:00.000Z'
			);
		database
			.prepare(
				"INSERT INTO fixture_generation_jobs(id, project_id, state, state_revision, submitted_by, authority_decision_id, credential_state, created_at, updated_at) VALUES (?, ?, 'queued', 0, ?, ?, 'not_configured', ?, ?)"
			)
			.run(
				'fixture-v7',
				'project-v7',
				'operator-v7',
				'decision-v7',
				'2026-09-08T00:00:00.000Z',
				'2026-09-08T00:00:00.000Z'
			);
		database
			.prepare(
				"INSERT INTO fixture_media_artifacts(id, job_id, role, private_locator, sha256, byte_length, media_type, probe_json, created_at) VALUES (?, ?, 'raw', ?, ?, ?, 'video/mp4', ?, ?)"
			)
			.run(
				'artifact-v7',
				'fixture-v7',
				'/private/preserved-v7.mp4',
				digest,
				42,
				'{}',
				'2026-09-08T00:00:00.000Z'
			);
		database.close();

		const upgraded = createLocalSqliteControlPlaneStore({ path });
		expect(
			upgraded.database
				.prepare<[], { count: number }>('SELECT COUNT(*) AS count FROM schema_migrations')
				.get()?.count
		).toBe(SQLITE_MIGRATIONS.length);
		expect(
			upgraded.database
				.prepare<[string], { sha256: string; media_type: string }>(
					'SELECT sha256, media_type FROM fixture_media_artifacts WHERE id = ?'
				)
				.get('artifact-v7')
		).toEqual({ sha256: digest, media_type: 'video/mp4' });
		expect(
			upgraded.database
				.prepare<[], { sql: string }>(
					"SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'fixture_media_artifacts'"
				)
				.get()?.sql
		).toContain("'video/quicktime'");
		expect(() =>
			upgraded.database
				.prepare("UPDATE fixture_media_artifacts SET media_type = 'video/quicktime' WHERE id = ?")
				.run('artifact-v7')
		).toThrow(/fixture media artifacts are immutable/);
		upgraded.close();
	});

	it('upgrades populated v8 spec history while preserving job references and immutable rows', () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-sqlite-v8-'));
		roots.push(root);
		const path = join(root, 'control-plane.db');
		const database = new Database(path);
		database.exec(
			'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL) STRICT'
		);
		for (const migration of SQLITE_MIGRATIONS.filter((candidate) => candidate.version <= 8)) {
			database.exec(migration.sql);
			database
				.prepare('INSERT INTO schema_migrations VALUES (?, ?, ?)')
				.run(migration.version, migration.name, 'before');
		}
		database
			.prepare('INSERT INTO projects VALUES (?, ?, ?, ?, ?)')
			.run('project-v8', 'local', 'Before', 'before', 'before');
		database
			.prepare('INSERT INTO project_specs VALUES (?, ?, ?, ?, ?, ?, ?)')
			.run('spec-v8', 'project-v8', 1, 'draft/v1', '{"title":"Before"}', digest, 'before');
		database
			.prepare(
				'INSERT INTO generation_jobs(id, project_id, spec_id, state, state_revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
			)
			.run('job-v8', 'project-v8', 'spec-v8', 'queued', 0, 'before', 'before');
		const original = database.prepare('SELECT * FROM project_specs').get();
		database.close();
		const upgraded = createLocalSqliteControlPlaneStore({ path });
		expect(upgraded.database.prepare('SELECT * FROM project_specs').get()).toEqual(original);
		expect(
			upgraded.database.prepare('SELECT spec_id FROM generation_jobs WHERE id = ?').get('job-v8')
		).toEqual({ spec_id: 'spec-v8' });
		expect(upgraded.database.pragma('foreign_key_check')).toEqual([]);
		expect(() =>
			upgraded.database.prepare('DELETE FROM project_specs WHERE id = ?').run('spec-v8')
		).toThrow('project specs are immutable');
		expect(() =>
			upgraded.database
				.prepare('UPDATE project_specs SET revision = 99 WHERE id = ?')
				.run('spec-v8')
		).toThrow('project specs are immutable');
		upgraded.close();
	});

	it('rewrites legacy studio-project outbox aggregate types during the v10 migration', () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-sqlite-v9-'));
		roots.push(root);
		const path = join(root, 'control-plane.db');
		const database = new Database(path);
		database.exec(
			'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL) STRICT'
		);
		for (const migration of SQLITE_MIGRATIONS.filter((candidate) => candidate.version <= 9)) {
			if (migration.requiresForeignKeysOff) database.pragma('foreign_keys = OFF');
			database.exec(migration.sql);
			database
				.prepare('INSERT INTO schema_migrations VALUES (?, ?, ?)')
				.run(migration.version, migration.name, 'before');
			if (migration.requiresForeignKeysOff) database.pragma('foreign_keys = ON');
		}
		database
			.prepare(
				"INSERT INTO outbox(id, kind, aggregate_type, aggregate_id, idempotency_key, payload_json, status, available_at, created_at) VALUES (?, ?, 'studio-project', ?, ?, '{}', 'pending', ?, ?)"
			)
			.run(
				'legacy-outbox',
				'draft.saved',
				'legacy-project',
				'draft:legacy-project:1',
				'before',
				'before'
			);
		database.close();

		const upgraded = createLocalSqliteControlPlaneStore({ path });
		expect(
			upgraded.database
				.prepare<[string], { aggregate_type: string }>(
					'SELECT aggregate_type FROM outbox WHERE id = ?'
				)
				.get('legacy-outbox')
		).toEqual({ aggregate_type: 'project' });
		expect(
			upgraded.database
				.prepare<[number], { name: string }>('SELECT name FROM schema_migrations WHERE version = ?')
				.get(10)
		).toEqual({ name: 'canonicalize-outbox-aggregate-type-v10' });
		expect(
			upgraded.database
				.prepare<[], { sql: string }>(
					"SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'outbox'"
				)
				.get()?.sql
		).toContain('STRICT');
		expect(upgraded.database.pragma('foreign_key_check')).toEqual([]);
		upgraded.close();
	});

	it('canonicalizes studio-project outbox writes and refuses other aggregate types', () => {
		const { store } = fileStore();
		const entry = store.enqueueOutbox({
			id: 'outbox-canonical',
			kind: 'draft.saved',
			aggregateType: 'studio-project',
			aggregateId: 'project-1',
			idempotencyKey: 'draft:project-1:1',
			payload: { revision: 1 }
		});
		expect(entry.aggregateType).toBe('project');
		expect(
			store.database
				.prepare<[string], { aggregate_type: string }>(
					'SELECT aggregate_type FROM outbox WHERE id = ?'
				)
				.get('outbox-canonical')
		).toEqual({ aggregate_type: 'project' });
		expect(() =>
			store.enqueueOutbox({
				kind: 'draft.saved',
				aggregateType: 'job',
				aggregateId: 'project-1',
				idempotencyKey: 'draft:project-1:2',
				payload: { revision: 2 }
			})
		).toThrow('outbox_aggregate_type_unsupported: job');
		store.close();
	});

	it('stores immutable, canonical spec revisions', () => {
		const { store } = fileStore();
		const { project, spec } = seeded(store);
		const next = store.appendImmutableSpec({
			projectId: project.id,
			schema: spec.schema,
			spec: { output: { duration: 12 }, prompt: 'Prismatic channel ident' }
		});
		expect(next.revision).toBe(2);
		expect(store.getLatestSpec(project.id)?.id).toBe(next.id);
		expect(() =>
			store.database.prepare('UPDATE project_specs SET revision = 99 WHERE id = ?').run(spec.id)
		).toThrow(/project specs are immutable/);
		store.close();
	});

	it('uses optimistic revisions and rolls back illegal transitions', () => {
		const { store } = fileStore();
		seeded(store);
		store.transitionJob({ jobId: 'job-1', expectedRevision: 0, to: 'validating' });
		expect(() =>
			store.transitionJob({ jobId: 'job-1', expectedRevision: 0, to: 'admitted' })
		).toThrow(ControlPlaneConflictError);
		expect(store.getJob('job-1')).toMatchObject({ state: 'validating', stateRevision: 1 });
		expect(store.listStateRevisions('job-1')).toHaveLength(2);
		store.close();
	});

	it('recovers an unconfirmed paid submit as submission_unknown and never reissues it', () => {
		const { store, path } = fileStore();
		seeded(store);
		admit(store);
		const begun = store.beginPaidSubmission({
			jobId: 'job-1',
			expectedRevision: 2,
			idempotencyKey: 'submit:job-1',
			requestDigest: digest
		});
		expect(begun.job).toMatchObject({ state: 'submission_started', stateRevision: 3 });
		store.close();

		const recovered = createLocalSqliteControlPlaneStore({ path });
		expect(recovered.getJob('job-1')).toMatchObject({
			state: 'submission_unknown',
			stateRevision: 4
		});
		expect(recovered.listStateRevisions('job-1').at(-1)).toMatchObject({
			reason: 'restart_recovery_unconfirmed_paid_submission'
		});
		const repeated = recovered.beginPaidSubmission({
			jobId: 'job-1',
			expectedRevision: 4,
			idempotencyKey: 'submit:job-1',
			requestDigest: digest
		});
		expect(repeated.kind).toBe('existing');
		expect(recovered.listPendingOutbox()).toEqual([]);
		expect(() =>
			recovered.enqueueOutbox({
				kind: 'provider.submit',
				aggregateType: 'job',
				aggregateId: 'job-1',
				idempotencyKey: 'retry:job-1',
				payload: {}
			})
		).toThrow(PaidSubmissionOutboxForbiddenError);
		const queued = recovered.enqueueOutbox({
			kind: 'asset.index',
			aggregateType: 'project',
			aggregateId: 'job-1',
			idempotencyKey: 'asset:job-1',
			payload: { digest }
		});
		expect(
			recovered.enqueueOutbox({
				kind: 'asset.index',
				aggregateType: 'project',
				aggregateId: 'job-1',
				idempotencyKey: 'asset:job-1',
				payload: { digest }
			}).id
		).toBe(queued.id);
		expect(() =>
			recovered.enqueueOutbox({
				kind: 'asset.index',
				aggregateType: 'project',
				aggregateId: 'job-1',
				idempotencyKey: 'asset:job-1',
				payload: { digest: 'b'.repeat(64) }
			})
		).toThrow(IdempotencyConflictError);
		recovered.close();
	});

	it('allows evidence-based reconciliation without creating a second paid attempt', () => {
		const { store, path } = fileStore();
		seeded(store);
		admit(store);
		store.beginPaidSubmission({
			jobId: 'job-1',
			expectedRevision: 2,
			idempotencyKey: 'submit:job-1',
			requestDigest: digest
		});
		store.close();
		const recovered = createLocalSqliteControlPlaneStore({ path });
		const confirmed = recovered.confirmProviderSubmission({
			jobId: 'job-1',
			expectedRevision: 4,
			idempotencyKey: 'submit:job-1',
			requestDigest: digest,
			providerJobId: 'provider-job-7'
		});
		expect(confirmed).toMatchObject({ state: 'submitted', providerJobId: 'provider-job-7' });
		expect(() =>
			recovered.beginPaidSubmission({
				jobId: 'job-1',
				expectedRevision: 5,
				idempotencyKey: 'different-key',
				requestDigest: digest
			})
		).toThrow(IdempotencyConflictError);
		recovered.close();
	});

	it('atomically records custody, approval, and receipt evidence', () => {
		const { store } = fileStore();
		seeded(store);
		const artifact = store.recordCustody({
			id: 'artifact-1',
			jobId: 'job-1',
			role: 'delivery-master',
			privateLocator: 'file:///private/media/bumper.mp4',
			sha256: digest,
			byteLength: 42,
			mediaType: 'video/mp4'
		});
		const evidence = store.recordApprovalAndReceipt({
			jobId: 'job-1',
			artifactId: artifact.id,
			decision: 'approve',
			actorId: 'local-sidecar-operator',
			authorityDecisionId: 'authority-1',
			outputSha256: digest,
			receiptType: 'trust',
			receiptPayload: { artifact: digest, decision: 'approve' }
		});
		expect(evidence.approvalId).toBeTruthy();
		expect(evidence.receiptId).toBeTruthy();
		expect(() =>
			store.recordApprovalAndReceipt({
				jobId: 'job-1',
				artifactId: artifact.id,
				decision: 'approve',
				actorId: 'operator-2',
				authorityDecisionId: 'authority-2',
				outputSha256: digest,
				receiptType: 'trust',
				receiptPayload: undefined
			})
		).toThrow(TypeError);
		expect(
			store.database.prepare<[], { count: number }>('SELECT COUNT(*) AS count FROM approvals').get()
				?.count
		).toBe(1);
		store.close();
	});

	it('keeps native SQLite behind an injected runtime-neutral adapter seam', () => {
		expect(() => createControlPlaneStore({ runtime: 'cloudflare' })).toThrow(
			ControlPlaneAdapterUnavailableError
		);
		const { store } = fileStore();
		const adapted = createControlPlaneStore({ runtime: 'local-node', adapter: () => store });
		expect(adapted).toBe(store);
		adapted.close();
	});

	it('restores fixture generation specs and state from SQLite after restart', () => {
		const { store, path } = fileStore();
		const created = store.createFixtureGenerationJob({
			id: 'fixture-restart-1',
			projectId: 'channel-bumper-001',
			briefRevision: 3,
			prompt: 'A durable violet signal resolves into the approved channel ident.',
			resolution: '1080p',
			aspectRatio: '16:9',
			durationSeconds: 30,
			specDigest: digest,
			submittedBy: 'local-sidecar-operator',
			authorityDecisionId: 'decision-fixture-restart'
		});
		expect(created).toMatchObject({ status: 'queued', pollCount: 0 });
		expect(() =>
			store.database
				.prepare('UPDATE fixture_generation_specs SET prompt = ? WHERE job_id = ?')
				.run('tampered', created.id)
		).toThrow(/fixture generation specs are immutable/);
		store.database
			.prepare(
				"UPDATE fixture_generation_jobs SET state = 'running', state_revision = 1 WHERE id = ?"
			)
			.run(created.id);
		store.database
			.prepare(
				"INSERT INTO fixture_generation_state_revisions(job_id, revision, state, changed_at, reason) VALUES (?, 1, 'running', ?, 'simulated_process_interruption')"
			)
			.run(created.id, created.updatedAt);
		store.close();

		const reopened = createLocalSqliteControlPlaneStore({ path });
		expect(reopened.listFixtureGenerationJobs('channel-bumper-001')).toEqual([
			expect.objectContaining({
				id: created.id,
				status: 'queued',
				recoveryNote: 'restart_requeued_deterministic_fixture'
			})
		]);
		const observed = reopened.observeFixtureGenerationJob(created.id);
		expect(observed).toMatchObject({ status: 'queued', pollCount: 1 });
		reopened.close();

		const restartedAgain = createLocalSqliteControlPlaneStore({ path });
		expect(restartedAgain.getFixtureGenerationJob(created.id)).toMatchObject({
			status: 'queued',
			pollCount: 1,
			prompt: created.prompt,
			durationSeconds: 30,
			specDigest: digest
		});
		restartedAgain.close();
	});

	it('persists outbox claims and recovers unconfirmed generation effects exactly once', () => {
		const { store, path } = fileStore();
		const queued = store.enqueueOutbox({
			id: 'outbox-generation-1',
			kind: 'fixture.generation.request',
			aggregateType: 'project',
			aggregateId: 'channel-bumper-001',
			idempotencyKey: 'fixture-submit:channel-bumper-001:1',
			payload: { prompt: 'Durable fixture generation' }
		});
		expect(queued.status).toBe('pending');
		expect(store.claimNextOutbox('channel-bumper-001')).toMatchObject({
			id: queued.id,
			status: 'in_flight',
			attempts: 1
		});
		store.close();

		const recovered = createLocalSqliteControlPlaneStore({ path });
		expect(recovered.getFixtureGenerationJob('missing')).toBeUndefined();
		expect(recovered.listOutbox({ aggregateId: 'channel-bumper-001' })).toEqual([
			expect.objectContaining({
				id: queued.id,
				status: 'submission_unknown',
				attempts: 1,
				failureReason: 'restart_recovery_unconfirmed_generation_submission'
			})
		]);
		expect(recovered.claimNextOutbox('channel-bumper-001')).toBeUndefined();
		expect(recovered.recoverInterruptedOutbox('channel-bumper-001').summary).toEqual({
			pending: 0,
			submissionUnknown: 1,
			acknowledged: 0,
			failed: 0
		});
		recovered.acknowledgeOutbox(queued.id, 'fixture-provider-observed-1');
		recovered.close();

		const confirmed = createLocalSqliteControlPlaneStore({ path });
		expect(confirmed.listOutbox({ aggregateId: 'channel-bumper-001' })[0]).toMatchObject({
			status: 'acknowledged',
			providerJobId: 'fixture-provider-observed-1'
		});
		expect(confirmed.recoverInterruptedOutbox('channel-bumper-001').summary).toEqual({
			pending: 0,
			submissionUnknown: 0,
			acknowledged: 1,
			failed: 0
		});
		confirmed.close();
	});
});
