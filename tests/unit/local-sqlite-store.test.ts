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
		).toBe(7);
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
		).toBe(7);
		reopened.close();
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
			aggregateType: 'job',
			aggregateId: 'job-1',
			idempotencyKey: 'asset:job-1',
			payload: { digest }
		});
		expect(
			recovered.enqueueOutbox({
				kind: 'asset.index',
				aggregateType: 'job',
				aggregateId: 'job-1',
				idempotencyKey: 'asset:job-1',
				payload: { digest }
			}).id
		).toBe(queued.id);
		expect(() =>
			recovered.enqueueOutbox({
				kind: 'asset.index',
				aggregateType: 'job',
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
			aggregateType: 'studio-project',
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
