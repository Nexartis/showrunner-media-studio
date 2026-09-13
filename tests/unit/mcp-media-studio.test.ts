import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createMediaStudioMcpApplication, MediaStudioMcpError } from '../../mcp/media-studio.ts';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';

const roots: string[] = [];
const sourceSha = 'a'.repeat(40);

function harness() {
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
			now: () => '2026-09-13T00:00:00.000Z'
		})
	};
}

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('Media Studio MCP application', () => {
	it('reports the exact source and locks unbound production effects', () => {
		const { application, store } = harness();
		expect(application.mediaCapabilitiesGet()).toMatchObject({
			contract: 'media-studio-mcp/v1',
			sourceSha,
			storage: { controlPlane: 'canonical-sqlite', duplicateStore: false },
			productionMutations: 'locked',
			tools: {
				media_project_create: 'available',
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
			tenantRef: 'dev-avatar-one',
			expectedProjectRevision: 0,
			name: 'Avatar One Weekly Show'
		};
		const created = application.mediaProjectCreate(input);
		const replayed = application.mediaProjectCreate(input);
		expect(created).toMatchObject({ state: 'created', replayed: false, sourceSha });
		expect(replayed).toMatchObject({
			projectId: created.projectId,
			receiptId: created.receiptId,
			state: 'existing',
			replayed: true
		});
		expect(store.getProject(created.projectId)).toMatchObject({
			tenantRef: input.tenantRef,
			name: input.name
		});
		store.close();
	});

	it('refuses an idempotency key rebound to different creative input', () => {
		const { application, store } = harness();
		const common = {
			idempotencyKey: 'same-key',
			correlationId: 'avatar-run-week-1',
			tenantRef: 'dev-avatar-two'
		};
		application.mediaProjectCreate({ ...common, name: 'First name' });
		expect(() => application.mediaProjectCreate({ ...common, name: 'Changed name' })).toThrowError(
			expect.objectContaining<Partial<MediaStudioMcpError>>({ code: 'idempotency_conflict' })
		);
		store.close();
	});

	it('reads durable job status through the canonical store and enforces tenant scope', () => {
		const { application, store } = harness();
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
		expect(
			application.mediaJobStatus({ jobId: job.id, tenantRef: project.tenantRef })
		).toMatchObject({
			jobId: job.id,
			projectId: project.id,
			state: 'draft',
			sourceSha
		});
		expect(() =>
			application.mediaJobStatus({ jobId: job.id, tenantRef: 'different-tenant' })
		).toThrowError(
			expect.objectContaining<Partial<MediaStudioMcpError>>({ code: 'project_tenant_mismatch' })
		);
		store.close();
	});

	it('returns a named refusal instead of faking an unbound production effect', () => {
		const { application, store } = harness();
		expect(() =>
			application.mediaAssetCreate({
				idempotencyKey: 'asset-one',
				correlationId: 'avatar-run-week-1',
				tenantRef: 'dev-avatar-one'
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
