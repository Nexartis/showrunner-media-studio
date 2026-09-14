import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';

import { createMediaStudioMcpApplication, MediaStudioMcpError } from '../../mcp/media-studio.ts';
import { createMediaStudioMcpServer } from '../../mcp/protocol.ts';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';

const roots: string[] = [];
const sourceSha = 'a'.repeat(40);

async function waitForFile(path: string): Promise<void> {
	const deadline = Date.now() + 10_000;
	while (!existsSync(path)) {
		if (Date.now() >= deadline) throw new Error(`process_fixture_timeout:${path}`);
		await delay(10);
	}
}

function createProjectProcess(databasePath: string, readyPath: string, gatePath: string) {
	const child = spawn(
		process.execPath,
		[
			'--import',
			'tsx',
			join(process.cwd(), 'tests/fixtures/mcp-project-create-process.ts'),
			databasePath,
			readyPath,
			gatePath
		],
		{ cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] }
	);
	return new Promise<{
		created: boolean;
		project: { id: string; tenantRef: string; name: string };
	}>((resolve, reject) => {
		let stdout = '';
		let stderr = '';
		child.stdout.on('data', (chunk) => (stdout += chunk));
		child.stderr.on('data', (chunk) => (stderr += chunk));
		child.on('error', reject);
		child.on('exit', (code) => {
			if (code !== 0) reject(new Error(`project_process_failed:${code}:${stderr}`));
			else resolve(JSON.parse(stdout));
		});
	});
}

function harness(tenantRef = 'dev-avatar-one') {
	const root = mkdtempSync(join(tmpdir(), 'media-studio-mcp-'));
	roots.push(root);
	const store = createLocalSqliteControlPlaneStore({
		path: join(root, 'control-plane.db'),
		artifactRoot: join(root, 'artifacts')
	});
	return {
		store,
		application: createMediaStudioMcpApplication({
			store,
			sourceSha,
			tenantRef,
			now: () => '2026-09-13T00:00:00.000Z'
		})
	};
}

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('Media Studio MCP application', () => {
	it('source-binds SDK validation refusals from malformed tool calls', async () => {
		const { application, store } = harness();
		const server = createMediaStudioMcpServer({ application, sourceSha });
		const client = new Client({ name: 'media-studio-contract-test', version: '1.0.0' });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

		const result = CallToolResultSchema.parse(
			await client.callTool({
				name: 'media_project_create',
				arguments: { name: 'Missing mutation context' }
			})
		);
		const payload = JSON.parse(result.content[0]?.type === 'text' ? result.content[0].text : '{}');
		expect(result.isError).toBe(true);
		expect(payload).toMatchObject({
			ok: false,
			sourceSha,
			error: { code: 'invalid_request', retryable: false }
		});

		await client.close();
		await server.close();
		store.close();
	});

	it('reports the exact source and locks unbound production effects', () => {
		const { application, store } = harness();
		expect(application.mediaCapabilitiesGet()).toMatchObject({
			contract: 'media-studio-mcp/v1',
			sourceSha,
			tenantScope: 'process-bound',
			storage: { controlPlane: 'canonical-sqlite', duplicateStore: false },
			productionMutations: 'locked',
			tools: {
				media_project_create: 'available',
				media_review_status: 'locked',
				media_receipt_get: 'locked',
				media_asset_create: 'locked',
				media_master_publish: 'locked'
			}
		});
		store.close();
	});

	it('creates exactly one project for an idempotency key and replays the same receipt', () => {
		const { application, store } = harness();
		const input = {
			idempotencyKey: 'avatar-one-show-v1',
			correlationId: 'avatar-run-week-1',
			expectedProjectRevision: 0,
			name: 'Avatar One Weekly Show'
		};
		const created = application.mediaProjectCreate(input);
		const replayed = application.mediaProjectCreate(input);
		expect(created).toMatchObject({ state: 'created', replayed: false, sourceSha });
		expect(created).not.toHaveProperty('jobId');
		expect(replayed).toMatchObject({
			projectId: created.projectId,
			receiptId: created.receiptId,
			state: 'existing',
			replayed: true
		});
		expect(store.getProject(created.projectId)).toMatchObject({
			tenantRef: 'dev-avatar-one',
			name: input.name
		});
		store.close();
	});

	it('refuses an idempotency key rebound to different creative input', () => {
		const { application, store } = harness();
		const common = {
			idempotencyKey: 'same-key',
			correlationId: 'avatar-run-week-1'
		};
		application.mediaProjectCreate({ ...common, name: 'First name' });
		expect(() => application.mediaProjectCreate({ ...common, name: 'Changed name' })).toThrowError(
			expect.objectContaining<Partial<MediaStudioMcpError>>({ code: 'idempotency_conflict' })
		);
		store.close();
	});

	it('reads durable job status without exposing cross-tenant job existence', () => {
		const { application, store } = harness('dev-avatar-three');
		const project = store.createProject({
			id: 'project-status',
			tenantRef: 'dev-avatar-three',
			name: 'Status project'
		});
		const spec = store.appendImmutableSpec({
			projectId: project.id,
			schema: 'media-studio-test/v1',
			spec: { title: 'Episode one' }
		});
		const job = store.createJob({ projectId: project.id, specId: spec.id });
		expect(application.mediaJobStatus({ jobId: job.id })).toMatchObject({
			jobId: job.id,
			projectId: project.id,
			state: 'draft',
			sourceSha
		});
		const otherTenant = createMediaStudioMcpApplication({
			store,
			sourceSha,
			tenantRef: 'different-tenant'
		});
		const withoutJob = harness('different-tenant');
		const refusal = (read: () => unknown) => {
			try {
				read();
				throw new Error('expected refusal');
			} catch (error) {
				expect(error).toBeInstanceOf(MediaStudioMcpError);
				const failure = error as MediaStudioMcpError;
				return { code: failure.code, message: failure.message, retryable: failure.retryable };
			}
		};
		expect(refusal(() => otherTenant.mediaJobStatus({ jobId: job.id }))).toEqual(
			refusal(() => withoutJob.application.mediaJobStatus({ jobId: job.id }))
		);
		withoutJob.store.close();
		store.close();
	});

	it('resolves competing project creates atomically across store processes', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-mcp-race-'));
		roots.push(root);
		const path = join(root, 'control-plane.db');
		const initialStore = createLocalSqliteControlPlaneStore({ path });
		initialStore.close();
		const firstReady = join(root, 'first.ready');
		const secondReady = join(root, 'second.ready');
		const gate = join(root, 'start.gate');
		const first = createProjectProcess(path, firstReady, gate);
		const second = createProjectProcess(path, secondReady, gate);
		await Promise.all([waitForFile(firstReady), waitForFile(secondReady)]);
		writeFileSync(gate, 'start');
		const results = await Promise.all([first, second]);
		const input = { id: 'project-race', tenantRef: 'tenant-race', name: 'Race-safe project' };
		expect(results.map((result) => result.created).sort()).toEqual([false, true]);
		expect(results).toEqual([
			expect.objectContaining({ project: expect.objectContaining(input) }),
			expect.objectContaining({ project: expect.objectContaining(input) })
		]);
	});

	it('never exposes fixture jobs or fixture review evidence as production MCP evidence', () => {
		const { application, store } = harness('fixture-tenant');
		const project = store.createProject({
			id: 'fixture-project',
			tenantRef: 'fixture-tenant',
			name: 'Fixture project'
		});
		const fixture = store.createFixtureGenerationJob({
			id: 'fixture-job',
			projectId: project.id,
			briefRevision: 1,
			prompt: 'Deterministic fixture only',
			resolution: '1080p',
			aspectRatio: '16:9',
			durationSeconds: 8,
			specDigest: 'b'.repeat(64),
			submittedBy: 'test',
			authorityDecisionId: 'fixture-authority'
		});
		expect(() => application.mediaJobStatus({ jobId: fixture.id })).toThrowError(
			expect.objectContaining<Partial<MediaStudioMcpError>>({ code: 'job_not_found' })
		);
		for (const read of [
			() => application.mediaReviewStatus({ jobId: fixture.id }),
			() => application.mediaReceiptGet({ jobId: fixture.id })
		]) {
			expect(read).toThrowError(
				expect.objectContaining<Partial<MediaStudioMcpError>>({
					code: 'production_adapter_unavailable'
				})
			);
		}
		store.close();
	});

	it('refuses to start without a process-bound tenant', () => {
		const { store } = harness();
		expect(() =>
			createMediaStudioMcpApplication({ store, sourceSha, tenantRef: '   ' })
		).toThrowError(
			expect.objectContaining<Partial<MediaStudioMcpError>>({ code: 'tenant_context_required' })
		);
		store.close();
	});

	it('returns a named refusal instead of faking an unbound production effect', () => {
		const { application, store } = harness();
		expect(() =>
			application.mediaAssetCreate({
				idempotencyKey: 'asset-one',
				correlationId: 'avatar-run-week-1'
			})
		).toThrowError(
			expect.objectContaining<Partial<MediaStudioMcpError>>({
				code: 'production_adapter_unavailable',
				retryable: false
			})
		);
		store.close();
	});
});
