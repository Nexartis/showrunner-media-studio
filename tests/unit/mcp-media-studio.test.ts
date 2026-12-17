// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	createMediaStudioMcpApplication,
	MediaStudioMcpError,
	type MediaCompilationRenderPlan,
	type MediaCompilationRenderPort
} from '../../mcp/media-studio.ts';
import { createMediaStudioMcpServer } from '../../mcp/protocol.ts';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';

const roots: string[] = [];
const sourceSha = 'a'.repeat(40);
const ffmpegAvailable = spawnSync('ffmpeg', ['-version']).status === 0;
const showrunnerIdentity = {
	actorId: 'local-sidecar-operator',
	email: 'operator@musicvideoshow.ai',
	did: 'did:webvh:dev.ocmeregistry.com:showrunner:aimvs',
	tenantRef: 'dev-avatar-one',
	verification: {
		source: 'ocme-showrunner-membership' as const,
		bindingId: 'ocme-membership:aimvs:operator',
		verifiedAt: '2026-10-02T00:00:00.000Z'
	}
};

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

function renderSource(path: string, color = 'red'): void {
	const result = spawnSync(
		'ffmpeg',
		[
			'-nostdin',
			'-hide_banner',
			'-loglevel',
			'error',
			'-f',
			'lavfi',
			'-i',
			`color=c=${color}:size=320x180:rate=12:duration=8`,
			'-f',
			'lavfi',
			'-i',
			'sine=frequency=440:sample_rate=48000:duration=8',
			'-c:v',
			'libx264',
			'-pix_fmt',
			'yuv420p',
			'-c:a',
			'aac',
			'-shortest',
			'-movflags',
			'+faststart',
			'-threads',
			'1',
			'-y',
			path
		],
		{ encoding: 'utf8', timeout: 30_000 }
	);
	if (result.status !== 0) throw new Error(`test_source_render_failed:${result.stderr}`);
}

function sha256(path: string): string {
	return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function harness(
	tenantRef = 'dev-avatar-one',
	sourceRoots?: readonly string[],
	renderPort?: MediaCompilationRenderPort
) {
	const root = mkdtempSync(join(tmpdir(), 'media-studio-mcp-'));
	roots.push(root);
	const store = createLocalSqliteControlPlaneStore({
		path: join(root, 'control-plane.db'),
		artifactRoot: join(root, 'artifacts'),
		...(sourceRoots ? { sourceRoots: [...sourceRoots] } : {})
	});
	return {
		root,
		store,
		application: createMediaStudioMcpApplication({
			store,
			sourceSha,
			tenantRef,
			showrunnerIdentity,
			artifactRoot: join(root, 'artifacts'),
			now: () => '2026-09-13T00:00:00.000Z',
			...(renderPort ? { renderPort } : {})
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
				media_asset_create: 'available',
				media_master_publish: 'refused'
			}
		});
		store.close();
	});

	it('registers exactly the tools declared in the capabilities map', async () => {
		const { application, store } = harness();
		const server = createMediaStudioMcpServer({ application, sourceSha });
		const client = new Client({ name: 'media-studio-registry-test', version: '1.0.0' });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

		const registered = (await client.listTools()).tools.map((tool) => tool.name).sort();
		const declared = Object.keys(application.mediaCapabilitiesGet().tools).sort();
		expect(registered).toEqual(declared);
		expect(registered).toHaveLength(96);
		const publishingList = await client.callTool({ name: 'media_publishing_list', arguments: {} });
		expect(publishingList).toMatchObject({
			content: [{ type: 'text', text: expect.stringContaining('"releases":[]') }]
		});
		expect(registered).toContain('media_publishing_prepare_handoff');
		expect(registered).toContain('media_publishing_record_launch_check');
		expect(registered).toContain('media_capabilities_get');
		expect(registered).toContain('media_health_get');
		expect(registered).toContain('media_evidence_get');
		expect(registered).toContain('media_branding_job_list');
		expect(registered).toContain('media_review_queue_list');
		expect(registered).toContain('media_outbox_list');
		expect(registered).toContain('media_outbox_claim');
		expect(registered).toContain('media_outbox_transition');

		// The broadcast receipt is caller-declared: the tool description must not
		// present the values as measured by a probe.
		const inspectTool = (await client.listTools()).tools.find(
			(tool) => tool.name === 'media_broadcast_inspect'
		);
		expect(inspectTool?.description).not.toContain('measured');
		expect(inspectTool?.description).toContain('caller-declared');
		expect(inspectTool?.description).toContain('No artifact probe');

		await client.close();
		await server.close();
		store.close();
	});

	it('resolves evidence through the artifact root and local store, and refuses escapees', async () => {
		const { application, root, store } = harness();
		const { projectId } = application.mediaProjectCreate({
			idempotencyKey: 'proj-evidence',
			correlationId: 'cid-evidence',
			name: 'Evidence project'
		});
		const projectEvidence = await application.mediaEvidenceGet({
			uri: `media-studio://projects/${projectId}`
		});
		expect(projectEvidence).toMatchObject({
			kind: 'project',
			uri: `media-studio://projects/${projectId}`,
			record: { projectId, name: 'Evidence project' }
		});

		const compilationId = `media-compilation-${'a'.repeat(32)}`;
		const wheelDir = join(root, 'artifacts', 'compilations', compilationId);
		mkdirSync(wheelDir, { recursive: true });
		const wheelPath = join(wheelDir, 'final-wheel.json');
		writeFileSync(wheelPath, '{"schema":"aimvs-final-wheel/v1"}');
		const wheel = await application.mediaEvidenceGet({
			uri: `media-studio://compilations/${compilationId}/final-wheel.json`
		});
		expect(wheel).toMatchObject({
			kind: 'compilation-wheel-evidence',
			byteLength: readFileSync(wheelPath).byteLength,
			sha256: sha256(wheelPath)
		});
		expect(wheel.containedPath).toEqual(expect.any(String));
		expect(String(wheel.containedPath)).toMatch(
			new RegExp(`compilations/${compilationId}/final-wheel\\.json$`, 'u')
		);
		expect(existsSync(String(wheel.containedPath))).toBe(true);

		// An unsafe id never composes a path.
		await expect(
			application.mediaEvidenceGet({ uri: 'media-studio://projects/..%2Fescape' })
		).rejects.toMatchObject({ code: 'evidence_uri_invalid' });
		// A valid-shaped but unknown record is classified, never fabricated.
		await expect(
			application.mediaEvidenceGet({ uri: 'media-studio://jobs/missing-job' })
		).rejects.toMatchObject({ code: 'evidence_not_found' });
		store.close();
	});

	it('exposes outbox claim/transition and an honest runtime health probe', async () => {
		const { application, store } = harness();
		const server = createMediaStudioMcpServer({ application, sourceSha });
		const client = new Client({ name: 'media-studio-outbox-test', version: '1.0.0' });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

		async function call(name: string, args: Record<string, unknown>) {
			const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
			return JSON.parse(result.content[0]?.type === 'text' ? result.content[0].text : '{}');
		}

		const health = await call('media_health_get', {});
		expect(health).toMatchObject({ ok: true, sourceSha, contract: 'media-studio-mcp/v1' });
		expect(typeof health.capabilities.platform).toBe('string');
		expect(['videotoolbox', 'nvenc', 'vaapi', 'software', 'unknown']).toContain(
			health.capabilities.hardwareAcceleration
		);

		const queue = await call('media_review_queue_list', {});
		expect(Array.isArray(queue.items)).toBe(true);

		const entry = store.enqueueOutbox({
			kind: 'generation.dispatch',
			aggregateType: 'project',
			aggregateId: 'proj-outbox',
			idempotencyKey: 'outbox-test-1',
			payload: { step: 'admit' }
		});
		const list = await call('media_outbox_list', { aggregateId: 'proj-outbox' });
		expect(list.entries.map((row: { id: string }) => row.id)).toContain(entry.id);

		const claim = await call('media_outbox_claim', { aggregateId: 'proj-outbox' });
		expect(claim.entry).toMatchObject({ id: entry.id, status: 'in_flight' });

		const ack = await call('media_outbox_transition', {
			entryId: entry.id,
			action: 'acknowledge',
			providerJobId: 'job-1'
		});
		expect(ack.entry).toMatchObject({
			id: entry.id,
			status: 'acknowledged',
			providerJobId: 'job-1'
		});

		const failedWithoutReason = CallToolResultSchema.parse(
			await client.callTool({
				name: 'media_outbox_transition',
				arguments: { entryId: entry.id, action: 'fail' }
			})
		);
		expect(failedWithoutReason.isError).toBe(true);

		await client.close();
		await server.close();
		store.close();
	});

	it('refuses media probes and C2PA file reads outside the media boundary', async () => {
		const { application, store } = harness();
		expect(() => application.mediaAssetAnalyze({ filePath: '/etc/passwd' })).toThrowError(
			expect.objectContaining<Partial<MediaStudioMcpError>>({
				code: 'media_source_outside_roots'
			})
		);

		const forbiddenRoot = mkdtempSync(join(tmpdir(), 'media-studio-mcp-forbidden-'));
		roots.push(forbiddenRoot);
		const envFile = join(forbiddenRoot, '.env');
		writeFileSync(envFile, 'SECRET=1');
		expect(() => application.mediaAssetAnalyze({ filePath: envFile })).toThrowError(
			expect.objectContaining<Partial<MediaStudioMcpError>>({ code: 'media_source_forbidden' })
		);

		const server = createMediaStudioMcpServer({ application, sourceSha });
		const client = new Client({ name: 'media-studio-containment-test', version: '1.0.0' });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
		const c2pa = CallToolResultSchema.parse(
			await client.callTool({
				name: 'c2pa_manifest_build',
				arguments: {
					assetLocator: 'media://sha256/outside',
					filePath: '/etc/passwd',
					softBinding: {
						resolutionUri: 'https://example.test/resolve',
						algorithm: 'mert-256',
						value: 'mert:test'
					},
					claimGenerator: 'TestStudio/1.0'
				}
			})
		);
		const payload = JSON.parse(c2pa.content[0]?.type === 'text' ? c2pa.content[0].text : '{}');
		expect(c2pa.isError).toBe(true);
		expect(payload.error).toMatchObject({ code: 'media_source_outside_roots', retryable: false });

		await client.close();
		await server.close();
		store.close();
	});

	it('classifies heuristically and never invents a genre', () => {
		const { application, root, store } = harness();
		const mediaPath = join(root, 'clean-1080p.mp4');
		writeFileSync(mediaPath, 'probe-fixture');
		const probeScript = join(root, 'fake-ffprobe.mjs');
		const probeJson = JSON.stringify({
			format: { duration: '120.000000' },
			streams: [
				{
					codec_type: 'video',
					codec_name: 'h264',
					width: 1920,
					height: 1080,
					r_frame_rate: '24/1',
					bit_rate: '8000000'
				},
				{
					codec_type: 'audio',
					codec_name: 'aac',
					sample_rate: '48000',
					channels: 2,
					bit_rate: '192000'
				}
			]
		});
		writeFileSync(
			probeScript,
			`#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(probeJson)});\n`
		);
		chmodSync(probeScript, 0o755);
		const previousProbe = process.env.MEDIA_STUDIO_FFPROBE_PATH;
		process.env.MEDIA_STUDIO_FFPROBE_PATH = probeScript;
		try {
			const analysis = application.mediaAssetAnalyze({ filePath: mediaPath });
			expect(analysis.status).toBe('structurally_ok');
			expect(analysis.compliance).toMatchObject({ structural1080p: true });
			expect(analysis.classification).toMatchObject({
				classificationBasis: 'heuristic',
				suggestedGenre: null
			});
			// An expected genre is echoed as the caller's input, never invented.
			const declared = application.mediaAssetAnalyze({
				filePath: mediaPath,
				expectedGenre: 'Soul'
			});
			expect(declared.classification.suggestedGenre).toBe('Soul');
		} finally {
			if (previousProbe === undefined) delete process.env.MEDIA_STUDIO_FFPROBE_PATH;
			else process.env.MEDIA_STUDIO_FFPROBE_PATH = previousProbe;
		}
		store.close();
	});

	it('declares the real draft shape and refuses an invalid draft as invalid_request', async () => {
		const { application, store } = harness();
		const server = createMediaStudioMcpServer({ application, sourceSha });
		const client = new Client({ name: 'media-studio-draft-schema-test', version: '1.0.0' });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

		const draftTool = (await client.listTools()).tools.find(
			(tool) => tool.name === 'media_compilation_draft_save'
		);
		const schema = draftTool?.inputSchema as { properties?: Record<string, unknown> };
		const draftProperty = schema.properties?.draft as
			{ type?: string; properties?: Record<string, unknown> } | undefined;
		expect(draftProperty?.type).toBe('object');
		expect(draftProperty?.properties).toHaveProperty('clips');
		expect(draftProperty?.properties).toHaveProperty('title');

		const invalid = CallToolResultSchema.parse(
			await client.callTool({
				name: 'media_compilation_draft_save',
				arguments: { projectId: 'weekly', expectedRevision: 0, draft: {} }
			})
		);
		const payload = JSON.parse(
			invalid.content[0]?.type === 'text' ? invalid.content[0].text : '{}'
		);
		expect(invalid.isError).toBe(true);
		expect(payload.error).toMatchObject({ code: 'invalid_request', retryable: false });

		await client.close();
		await server.close();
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
	}, 30_000);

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

	it('refuses path-based asset intake until intake roots are configured', async () => {
		const { application, store } = harness();
		await expect(
			application.mediaAssetCreate({
				idempotencyKey: 'asset-unconfigured',
				correlationId: 'avatar-run-week-1',
				sourcePath: join(tmpdir(), 'absent-source.mp4')
			})
		).rejects.toThrowError(
			expect.objectContaining<Partial<MediaStudioMcpError>>({
				code: 'source_media_roots_not_configured',
				retryable: false
			})
		);
		store.close();
	});

	it('refuses a source path outside the configured intake roots', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-mcp-outside-'));
		roots.push(root);
		const inbox = join(root, 'inbox');
		mkdirSync(inbox, { recursive: true });
		const outside = join(root, 'outside.mp4');
		writeFileSync(outside, 'not-verified-media');
		const { application, store } = harness('dev-avatar-one', [inbox]);
		await expect(
			application.mediaAssetCreate({
				idempotencyKey: 'asset-outside',
				correlationId: 'avatar-run-week-1',
				sourcePath: outside
			})
		).rejects.toThrowError(
			expect.objectContaining<Partial<MediaStudioMcpError>>({
				code: 'source_media_outside_configured_roots',
				retryable: false
			})
		);
		store.close();
	});

	it.skipIf(!ffmpegAvailable)(
		'admits an in-root source path into verified content-addressed custody',
		async () => {
			const root = mkdtempSync(join(tmpdir(), 'media-studio-mcp-asset-ok-'));
			roots.push(root);
			const inbox = join(root, 'inbox');
			mkdirSync(inbox, { recursive: true });
			const sourcePath = join(inbox, 'clip.mp4');
			renderSource(sourcePath);
			const digest = sha256(sourcePath);
			const { application, store } = harness('dev-avatar-one', [inbox]);
			const asset = await application.mediaAssetCreate({
				idempotencyKey: 'asset-in-root',
				correlationId: 'avatar-run-week-1',
				sourcePath
			});
			expect(asset).toMatchObject({
				sourceSha256: digest,
				sourceByteLength: readFileSync(sourcePath).byteLength,
				sourceMediaType: 'video/mp4',
				sourceFileName: 'clip.mp4',
				sourceSha
			});
			expect(asset.assetId).toMatch(/^media-asset-[a-f0-9]{32}$/u);
			expect(asset.evidencePath).toBe(`media-studio://assets/${asset.assetId}`);
			store.close();
		},
		60_000
	);

	it.skipIf(!ffmpegAvailable)(
		'binds one asset to an idempotency key: identical content replays, changed content conflicts',
		async () => {
			const root = mkdtempSync(join(tmpdir(), 'media-studio-mcp-asset-idem-'));
			roots.push(root);
			const inbox = join(root, 'inbox');
			mkdirSync(inbox, { recursive: true });
			const firstSource = join(inbox, 'first.mp4');
			renderSource(firstSource, 'red');
			const { application, store } = harness('dev-avatar-one', [inbox]);
			const created = await application.mediaAssetCreate({
				idempotencyKey: 'asset-key-one',
				correlationId: 'avatar-run-week-1',
				sourcePath: firstSource
			});
			expect(created).toMatchObject({ state: 'created', replayed: false, sourceSha });
			const replayed = await application.mediaAssetCreate({
				idempotencyKey: 'asset-key-one',
				correlationId: 'avatar-run-week-2',
				sourcePath: firstSource
			});
			expect(replayed).toMatchObject({
				assetId: created.assetId,
				receiptId: created.receiptId,
				createdAt: created.createdAt,
				sourceSha256: created.sourceSha256,
				state: 'existing',
				replayed: true,
				correlationId: 'avatar-run-week-2'
			});
			const secondSource = join(inbox, 'second.mp4');
			renderSource(secondSource, 'blue');
			await expect(
				application.mediaAssetCreate({
					idempotencyKey: 'asset-key-one',
					correlationId: 'avatar-run-week-3',
					sourcePath: secondSource
				})
			).rejects.toThrowError(
				expect.objectContaining<Partial<MediaStudioMcpError>>({
					code: 'idempotency_conflict',
					retryable: false
				})
			);
			// A different key admits the changed content as its own asset.
			const second = await application.mediaAssetCreate({
				idempotencyKey: 'asset-key-two',
				correlationId: 'avatar-run-week-4',
				sourcePath: secondSource
			});
			expect(second).toMatchObject({ state: 'created', replayed: false });
			expect(second.assetId).not.toBe(created.assetId);
			store.close();
		},
		120_000
	);

	it.skipIf(!ffmpegAvailable)(
		'threads operator-configured ffmpeg/ffprobe binary paths into the MCP control-plane store',
		async () => {
			const realFfprobe = spawnSync('which', ['ffprobe'], { encoding: 'utf8' }).stdout.trim();
			expect(realFfprobe).not.toBe('');
			const serverRoot = mkdtempSync(join(tmpdir(), 'media-studio-mcp-server-'));
			roots.push(serverRoot);
			writeFileSync(
				join(serverRoot, '.gitignore'),
				// `node_modules` without a trailing slash: the dependency link is a
				// symlink, which git treats as a file, not a directory.
				'node_modules\ninbox/\nartifacts/\nmarkers/\ncontrol-plane.db\n*-wrapper.sh\n'
			);
			spawnSync('git', ['init', '-q'], { cwd: serverRoot });
			spawnSync('git', ['add', '.gitignore'], { cwd: serverRoot });
			const committed = spawnSync(
				'git',
				[
					'-c',
					'user.email=mcp-test@nexartis.local',
					'-c',
					'user.name=MCP Test',
					'commit',
					'-q',
					'-m',
					'init'
				],
				{ cwd: serverRoot }
			);
			expect(committed.status).toBe(0);
			// The spawned server resolves `tsx` from its cwd; link the repo's dependencies.
			symlinkSync(join(process.cwd(), 'node_modules'), join(serverRoot, 'node_modules'), 'dir');
			const inbox = join(serverRoot, 'inbox');
			mkdirSync(inbox);
			const sourcePath = join(inbox, 'clip.mp4');
			renderSource(sourcePath);
			const markerLog = join(serverRoot, 'markers', 'calls.log');
			mkdirSync(join(serverRoot, 'markers'));
			const ffprobeWrapper = join(serverRoot, 'ffprobe-wrapper.sh');
			writeFileSync(
				ffprobeWrapper,
				`#!/bin/sh\nprintf 'ffprobe\\n' >> '${markerLog}'\nexec '${realFfprobe}' "$@"\n`,
				{ mode: 0o755 }
			);
			const ffmpegWrapper = join(serverRoot, 'ffmpeg-wrapper.sh');
			writeFileSync(
				ffmpegWrapper,
				`#!/bin/sh\nprintf 'ffmpeg\\n' >> '${markerLog}'\nexec ffmpeg "$@"\n`,
				{ mode: 0o755 }
			);
			const client = new Client({ name: 'env-threading-test', version: '1.0.0' });
			await client.connect(
				new StdioClientTransport({
					command: process.execPath,
					args: ['--import', 'tsx', join(process.cwd(), 'mcp/server.ts')],
					cwd: serverRoot,
					env: {
						...process.env,
						MEDIA_STUDIO_TENANT_REF: 'dev-avatar-server',
						MEDIA_STUDIO_DB_PATH: join(serverRoot, 'control-plane.db'),
						MEDIA_STUDIO_ARTIFACT_ROOT: join(serverRoot, 'artifacts'),
						MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify([inbox]),
						MEDIA_STUDIO_FFMPEG_PATH: ffmpegWrapper,
						MEDIA_STUDIO_FFPROBE_PATH: ffprobeWrapper,
						// Binding a render port now requires the digest-pinned label
						// font, so the spawned server (cwd: the temp root) is pointed
						// at the repo's verified Inter bold face.
						MEDIA_STUDIO_COMPILATION_FONT_FILE: join(
							process.cwd(),
							'static/fonts/inter-700-normal.ttf'
						)
					} as Record<string, string>
				})
			);
			const result = CallToolResultSchema.parse(
				await client.callTool({
					name: 'media_asset_create',
					arguments: {
						idempotencyKey: 'asset-env-threading',
						correlationId: 'avatar-run-week-1',
						sourcePath
					}
				})
			);
			await client.close();
			const payload = JSON.parse(
				result.content[0]?.type === 'text' ? result.content[0].text : '{}'
			);
			expect(result.isError).toBeFalsy();
			expect(payload).toMatchObject({ ok: true, sourceFileName: 'clip.mp4' });
			// The custody probe must have run through the operator-configured
			// ffprobe binary, never the bare PATH default.
			expect(existsSync(markerLog)).toBe(true);
			expect(readFileSync(markerLog, 'utf8')).toContain('ffprobe');
		},
		120_000
	);

	const renderPort: MediaCompilationRenderPort = {
		render: async (plan: MediaCompilationRenderPlan) => ({
			artifactUri: `media-studio://compilations/${plan.compilationId}/output.mp4`,
			byteLength: 4096,
			sha256: 'c'.repeat(64)
		})
	};

	it('renders multi-segment compilation with transitions and timecodes through the bound port', async () => {
		const { application, store } = harness('dev-avatar-one', undefined, renderPort);
		const { projectId } = application.mediaProjectCreate({
			idempotencyKey: 'proj-compilation',
			correlationId: 'cid-compilation',
			name: 'Kids TV Compilation Project'
		});

		const result = await application.mediaCompilationRender({
			idempotencyKey: 'render-compilation',
			correlationId: 'cid-render',
			projectId,
			title: 'Kids TV Morning Special',
			transitionType: 'circleopen',
			transitionDuration: 1.0,
			segments: [
				{
					id: 'seg-1',
					title: 'Rex Radio Jam',
					creatorDid: 'did:webvh:dev.ocmeregistry.com:creator:rex-radio',
					durationSeconds: 10,
					filePath: '/inbox/rex-radio.mp4'
				},
				{
					id: 'seg-2',
					title: 'Pip Paints Canvas',
					creatorDid: 'did:webvh:dev.ocmeregistry.com:creator:pip-paints',
					durationSeconds: 10,
					filePath: '/inbox/pip-paints.mp4'
				}
			]
		});

		expect(result).toMatchObject({
			status: 'completed',
			projectId,
			title: 'Kids TV Morning Special',
			transition: { type: 'circleopen', durationSeconds: 1.0 },
			totalDurationSeconds: 19.0,
			artifact: { byteLength: 4096, sha256: 'c'.repeat(64) },
			replayed: false
		});
		const segments = result.segments as Array<Record<string, number>>;
		expect(segments).toHaveLength(2);
		expect(segments[0]).toMatchObject({ startTime: 0, endTime: 10, durationSeconds: 10 });
		expect(segments[1]).toMatchObject({ startTime: 9, endTime: 19, durationSeconds: 10 });
		expect(result.compilationId).toMatch(/^media-compilation-[a-f0-9]{32}$/u);
		// The evidence path is the artifact the port actually produced, never a
		// synthesised URI with no backing bytes.
		expect(result.evidencePath).toBe(
			`media-studio://compilations/${result.compilationId}/output.mp4`
		);
		store.close();
	});

	it('refuses to fake a compilation render while the durable render port is unbound', () => {
		const { application, store } = harness();
		const { projectId } = application.mediaProjectCreate({
			idempotencyKey: 'proj-unbound-render',
			correlationId: 'cid-unbound',
			name: 'Unbound render project'
		});
		expect(application.mediaCapabilitiesGet()).toMatchObject({
			productionMutations: 'locked',
			tools: { media_compilation_render: 'locked' }
		});
		return expect(
			application.mediaCompilationRender({
				idempotencyKey: 'render-unbound',
				correlationId: 'cid-unbound',
				projectId,
				segments: [
					{
						id: 'seg-1',
						title: 'Solo',
						creatorDid: 'did:webvh:dev.ocmeregistry.com:creator:solo',
						durationSeconds: 5,
						filePath: '/inbox/solo.mp4'
					}
				]
			})
		)
			.rejects.toThrowError(
				expect.objectContaining<Partial<MediaStudioMcpError>>({
					code: 'production_adapter_unavailable',
					retryable: false
				})
			)
			.finally(() => store.close());
	});

	it('advertises the render capability only once the durable render port is bound', () => {
		const { application, store } = harness('dev-avatar-one', undefined, renderPort);
		expect(application.mediaCapabilitiesGet()).toMatchObject({
			productionMutations: 'render-port-bound',
			tools: { media_compilation_render: 'available' }
		});
		store.close();
	});

	it('preserves operator-authored labels and per-boundary transitions in the render plan', async () => {
		let captured: MediaCompilationRenderPlan | undefined;
		const operatorPort: MediaCompilationRenderPort = {
			async render(plan) {
				captured = plan;
				return {
					artifactUri: `media-studio://compilations/${plan.compilationId}/output.mp4`,
					byteLength: 10,
					sha256: 'd'.repeat(64)
				};
			}
		};
		const { application, store } = harness('dev-avatar-one', undefined, operatorPort);
		const { projectId } = application.mediaProjectCreate({
			idempotencyKey: 'proj-operator-cut',
			correlationId: 'cid-operator-cut',
			name: 'Operator cut'
		});
		const result = await application.mediaCompilationRender({
			idempotencyKey: 'render-operator-cut',
			correlationId: 'cid-operator-cut',
			projectId,
			transitionType: 'fade',
			transitionDuration: 1,
			segments: [
				{
					id: 'one',
					title: 'One',
					creatorDid: 'did:example:one',
					durationSeconds: 6,
					filePath: '/inbox/one.mp4',
					label: { headline: 'One', byline: 'Artist One' },
					transitionToNext: { type: 'pixelize', durationSeconds: 0.5 }
				},
				{
					id: 'two',
					title: 'Two',
					creatorDid: 'did:example:two',
					durationSeconds: 6,
					filePath: '/inbox/two.mp4'
				}
			]
		});
		expect(result).toMatchObject({
			totalDurationSeconds: 11.5,
			transitions: [{ type: 'pixelize', durationSeconds: 0.5 }]
		});
		expect(captured?.segments[0]).toMatchObject({
			label: { headline: 'One', byline: 'Artist One' },
			transitionToNext: { type: 'pixelize', durationSeconds: 0.5 }
		});
		store.close();
	});

	it('refuses to silently substitute a transition on a multi-segment compilation', async () => {
		const { application, store } = harness('dev-avatar-one', undefined, renderPort);
		const { projectId } = application.mediaProjectCreate({
			idempotencyKey: 'proj-silent-transition',
			correlationId: 'cid-silent-transition',
			name: 'Silent transition project'
		});
		const segments = [
			{
				id: 'seg-1',
				title: 'One',
				creatorDid: 'did:webvh:dev.ocmeregistry.com:creator:one',
				durationSeconds: 2,
				filePath: '/inbox/one.mp4'
			},
			{
				id: 'seg-2',
				title: 'Two',
				creatorDid: 'did:webvh:dev.ocmeregistry.com:creator:two',
				durationSeconds: 2,
				filePath: '/inbox/two.mp4'
			}
		];
		// Neither a top-level transitionType nor a per-boundary transitionToNext
		// is a silent crossfade: the request must fail closed instead.
		await expect(
			application.mediaCompilationRender({
				idempotencyKey: 'render-silent-transition',
				correlationId: 'cid-silent-transition',
				projectId,
				segments
			})
		).rejects.toThrowError(
			expect.objectContaining<Partial<MediaStudioMcpError>>({
				code: 'invalid_request',
				retryable: false
			})
		);
		// A single-segment compilation has no boundary to describe.
		const single = await application.mediaCompilationRender({
			idempotencyKey: 'render-single-segment',
			correlationId: 'cid-silent-transition',
			projectId,
			segments: [segments[0]]
		});
		expect(single).toMatchObject({ status: 'completed', transitions: [] });
		// Explicit transitions on every boundary are honoured without a top-level type.
		const explicit = await application.mediaCompilationRender({
			idempotencyKey: 'render-explicit-transitions',
			correlationId: 'cid-silent-transition',
			projectId,
			segments: [
				{ ...segments[0], transitionToNext: { type: 'fade', durationSeconds: 0.5 } },
				segments[1]
			]
		});
		expect(explicit).toMatchObject({ transitions: [{ type: 'fade', durationSeconds: 0.5 }] });
		store.close();
	});

	it('refuses an unadvertised transition type and a transition longer than its segments', async () => {
		const { application, store } = harness('dev-avatar-one', undefined, renderPort);
		const { projectId } = application.mediaProjectCreate({
			idempotencyKey: 'proj-transition-refusals',
			correlationId: 'cid-transition',
			name: 'Transition refusal project'
		});
		const segments = [
			{
				id: 'seg-1',
				title: 'One',
				creatorDid: 'did:webvh:dev.ocmeregistry.com:creator:one',
				durationSeconds: 1,
				filePath: '/inbox/one.mp4'
			},
			{
				id: 'seg-2',
				title: 'Two',
				creatorDid: 'did:webvh:dev.ocmeregistry.com:creator:two',
				durationSeconds: 1,
				filePath: '/inbox/two.mp4'
			}
		];
		await expect(
			application.mediaCompilationRender({
				idempotencyKey: 'render-bad-transition',
				correlationId: 'cid-transition',
				projectId,
				transitionType: 'circleopen-sharp',
				segments
			})
		).rejects.toThrowError(
			expect.objectContaining<Partial<MediaStudioMcpError>>({
				code: 'invalid_request',
				retryable: false
			})
		);
		// A 2s cross-transition between two 1s segments cannot be expressed, so the
		// request refuses instead of being silently clamped.
		await expect(
			application.mediaCompilationRender({
				idempotencyKey: 'render-long-transition',
				correlationId: 'cid-transition',
				projectId,
				transitionType: 'fade',
				transitionDuration: 2,
				segments
			})
		).rejects.toThrowError(
			expect.objectContaining<Partial<MediaStudioMcpError>>({
				code: 'invalid_request',
				retryable: false
			})
		);
		store.close();
	});

	it('carries mastering, aspect, and audio fields from the MCP wire into the render plan', async () => {
		let captured: MediaCompilationRenderPlan | undefined;
		const capturePort: MediaCompilationRenderPort = {
			async render(plan) {
				captured = plan;
				return {
					artifactUri: `media-studio://compilations/${plan.compilationId}/output.mp4`,
					byteLength: 2048,
					sha256: 'e'.repeat(64)
				};
			}
		};
		const { application, store } = harness('dev-avatar-one', undefined, capturePort);
		const server = createMediaStudioMcpServer({ application, sourceSha });
		const client = new Client({ name: 'media-studio-render-wire', version: '1.0.0' });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
		const { projectId } = application.mediaProjectCreate({
			idempotencyKey: 'proj-render-wire',
			correlationId: 'cid-render-wire',
			name: 'Render wire project'
		});

		const result = CallToolResultSchema.parse(
			await client.callTool({
				name: 'media_compilation_render',
				arguments: {
					idempotencyKey: 'render-wire',
					correlationId: 'cid-render-wire',
					projectId,
					transitionType: 'fade',
					transitionDuration: 0.5,
					targetLufs: -23,
					truePeakDbtp: -2,
					targetStandard: 'broadcast-tv',
					aspectRatio: '9:16',
					reframeMode: 'center-crop',
					stationBug: { filePath: '/inbox/bug.png', position: 'top-right', height: 64 },
					audioTracks: [
						{ id: 'vo', filePath: '/inbox/vo.mp4', role: 'voiceover', volume: 1, duckMusic: true }
					],
					segments: [
						{
							id: 'one',
							title: 'One',
							creatorDid: 'did:example:one',
							durationSeconds: 6,
							filePath: '/inbox/one.mp4',
							transitionToNext: { type: 'fade', durationSeconds: 0.5 }
						},
						{
							id: 'two',
							title: 'Two',
							creatorDid: 'did:example:two',
							durationSeconds: 6,
							filePath: '/inbox/two.mp4'
						}
					]
				}
			})
		);
		const payload = JSON.parse(result.content[0]?.type === 'text' ? result.content[0].text : '{}');
		expect(result.isError).toBeFalsy();
		expect(payload).toMatchObject({ ok: true });
		expect(captured).toMatchObject({
			targetLufs: -23,
			truePeakDbtp: -2,
			targetStandard: 'broadcast-tv',
			aspectRatio: '9:16',
			reframeMode: 'center-crop',
			stationBug: { filePath: '/inbox/bug.png', height: 64 },
			audioTracks: [
				{ id: 'vo', filePath: '/inbox/vo.mp4', role: 'voiceover', volume: 1, duckMusic: true }
			]
		});

		await client.close();
		await server.close();
		store.close();
	});

	it('refuses wire plans HTTP rejects: no implicit boundary and no full-length boundary transition', async () => {
		const { application, store } = harness('dev-avatar-one', undefined, renderPort);
		const server = createMediaStudioMcpServer({ application, sourceSha });
		const client = new Client({ name: 'media-studio-render-wire-parity', version: '1.0.0' });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
		const { projectId } = application.mediaProjectCreate({
			idempotencyKey: 'proj-render-parity',
			correlationId: 'cid-render-parity',
			name: 'Render parity project'
		});
		const segments = [
			{
				id: 'one',
				title: 'One',
				creatorDid: 'did:example:one',
				durationSeconds: 2,
				filePath: '/inbox/one.mp4'
			},
			{
				id: 'two',
				title: 'Two',
				creatorDid: 'did:example:two',
				durationSeconds: 2,
				filePath: '/inbox/two.mp4'
			}
		];
		async function call(args: Record<string, unknown>) {
			const result = CallToolResultSchema.parse(
				await client.callTool({ name: 'media_compilation_render', arguments: args })
			);
			const payload = JSON.parse(
				result.content[0]?.type === 'text' ? result.content[0].text : '{}'
			);
			return { result, payload };
		}

		// A top-level transitionType alone is not an explicit boundary: the HTTP
		// plan schema refuses this shape, so the MCP wire must too.
		const topLevelOnly = await call({
			idempotencyKey: 'render-parity-top',
			correlationId: 'cid-render-parity',
			projectId,
			transitionType: 'fade',
			transitionDuration: 0.5,
			segments
		});
		expect(topLevelOnly.result.isError).toBe(true);
		expect(topLevelOnly.payload.error).toMatchObject({ code: 'invalid_request' });
		expect(topLevelOnly.payload.error.message).toContain('explicit transition');

		// A boundary transition as long as the available segment duration is
		// equally inexpressible.
		const equalBoundary = await call({
			idempotencyKey: 'render-parity-equal',
			correlationId: 'cid-render-parity',
			projectId,
			segments: [
				{ ...segments[0], transitionToNext: { type: 'fade', durationSeconds: 2 } },
				segments[1]
			]
		});
		expect(equalBoundary.result.isError).toBe(true);
		expect(equalBoundary.payload.error).toMatchObject({ code: 'invalid_request' });

		const valid = await call({
			idempotencyKey: 'render-parity-valid',
			correlationId: 'cid-render-parity',
			projectId,
			segments: [
				{ ...segments[0], transitionToNext: { type: 'fade', durationSeconds: 0.5 } },
				segments[1]
			]
		});
		expect(valid.result.isError).toBeFalsy();
		expect(valid.payload).toMatchObject({ ok: true, status: 'completed' });

		await client.close();
		await server.close();
		store.close();
	});

	it('refuses a 201-segment plan and a malicious transition at the MCP wire', async () => {
		const { application, store } = harness('dev-avatar-one', undefined, renderPort);
		const server = createMediaStudioMcpServer({ application, sourceSha });
		const client = new Client({ name: 'media-studio-render-bounds', version: '1.0.0' });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
		const { projectId } = application.mediaProjectCreate({
			idempotencyKey: 'proj-render-bounds',
			correlationId: 'cid-render-bounds',
			name: 'Render bounds project'
		});
		const segments = Array.from({ length: 201 }, (_, index) => ({
			id: `seg-${index}`,
			title: `Segment ${index}`,
			creatorDid: 'did:example:one',
			durationSeconds: 2,
			filePath: `/inbox/${index}.mp4`
		}));

		const oversized = CallToolResultSchema.parse(
			await client.callTool({
				name: 'media_compilation_render',
				arguments: {
					idempotencyKey: 'render-201',
					correlationId: 'cid-render-bounds',
					projectId,
					segments
				}
			})
		);
		const oversizedPayload = JSON.parse(
			oversized.content[0]?.type === 'text' ? oversized.content[0].text : '{}'
		);
		expect(oversized.isError).toBe(true);
		expect(oversizedPayload).toMatchObject({
			ok: false,
			error: { code: 'invalid_request' }
		});

		const malicious = CallToolResultSchema.parse(
			await client.callTool({
				name: 'media_compilation_render',
				arguments: {
					idempotencyKey: 'render-malicious',
					correlationId: 'cid-render-bounds',
					projectId,
					transitionType: 'dissolve; rm -rf /',
					segments: segments.slice(0, 2)
				}
			})
		);
		const maliciousPayload = JSON.parse(
			malicious.content[0]?.type === 'text' ? malicious.content[0].text : '{}'
		);
		expect(malicious.isError).toBe(true);
		expect(maliciousPayload).toMatchObject({
			ok: false,
			error: { code: 'invalid_request' }
		});
		expect(maliciousPayload.error.message).toContain('transitionType');

		const oddBug = CallToolResultSchema.parse(
			await client.callTool({
				name: 'media_compilation_render',
				arguments: {
					idempotencyKey: 'render-odd-bug',
					correlationId: 'cid-render-bounds',
					projectId,
					stationBug: { filePath: '/inbox/bug.png', height: 65 },
					segments: segments.slice(0, 1)
				}
			})
		);
		expect(oddBug.isError).toBe(true);

		await client.close();
		await server.close();
		store.close();
	});

	it('binds one compilation to an idempotency key: identical input replays, changed input conflicts', async () => {
		const { application, store } = harness('dev-avatar-one', undefined, renderPort);
		const { projectId } = application.mediaProjectCreate({
			idempotencyKey: 'proj-render-idem',
			correlationId: 'cid-idem',
			name: 'Render idempotency project'
		});
		const input = {
			idempotencyKey: 'render-key-one',
			correlationId: 'cid-idem',
			projectId,
			title: 'Bound compilation',
			transitionType: 'fade' as const,
			transitionDuration: 1,
			segments: [
				{
					id: 'seg-1',
					title: 'Alpha',
					creatorDid: 'did:webvh:dev.ocmeregistry.com:creator:alpha',
					durationSeconds: 6,
					filePath: '/inbox/alpha.mp4'
				},
				{
					id: 'seg-2',
					title: 'Beta',
					creatorDid: 'did:webvh:dev.ocmeregistry.com:creator:beta',
					durationSeconds: 6,
					filePath: '/inbox/beta.mp4'
				}
			]
		};
		const created = await application.mediaCompilationRender(input);
		expect(created).toMatchObject({ status: 'completed', replayed: false });
		const replayed = await application.mediaCompilationRender(input);
		expect(replayed).toMatchObject({
			compilationId: created.compilationId,
			receiptId: created.receiptId,
			replayed: true
		});
		await expect(
			application.mediaCompilationRender({ ...input, title: 'Changed compilation' })
		).rejects.toThrowError(
			expect.objectContaining<Partial<MediaStudioMcpError>>({
				code: 'idempotency_conflict',
				retryable: false
			})
		);
		store.close();
	});

	it('inspect returns the QC receipt and publish stays registry_roundtrip_missing', async () => {
		const { application, store } = harness();
		const declaredInput = {
			artifactSha256: 'a'.repeat(64),
			integratedLufs: -23,
			truePeakDbtp: -1.2,
			target: 'ebu-r128-tv' as const,
			signer: 'showrunner-desk',
			policy: 'ebu-r128-tv',
			scope: 'bumper-master',
			signedAt: '2026-09-26T00:00:00Z'
		};
		const receipt = application.mediaBroadcastInspect(declaredInput);
		expect(receipt).toMatchObject({
			status: 'pass',
			artifactSha256: declaredInput.artifactSha256,
			declared: { integratedLufs: -23, truePeakDbtp: -1.2 },
			measurementSource: 'caller-declared',
			allowedClaims: ['declared-signer-name'],
			refusedClaims: ['published', 'registered', 'paid', 'trusted']
		});
		// A tool caller declared these values; the receipt must never claim a
		// probe it did not run.
		expect(receipt).not.toHaveProperty('probedValues');
		expect(application.mediaCapabilitiesGet().tools).toMatchObject({
			media_broadcast_inspect: 'available',
			media_master_publish: 'refused'
		});
		const refused = await application.mediaMasterPublish({
			idempotencyKey: 'publish-one',
			correlationId: 'avatar-run-week-1',
			projectId: 'project-one'
		});
		expect(refused).toMatchObject({
			status: 'refused',
			code: 'registry_roundtrip_missing',
			projectId: 'project-one'
		});
		expect(refused).not.toHaveProperty('contentDid');
		store.close();
	});

	it('refuses publish even when a port would claim a DID was minted', async () => {
		const { store } = harness();
		const publishPort = {
			async publish(input: { projectId: string }) {
				return {
					status: 'published',
					projectId: input.projectId,
					contentDid: 'did:webvh:scid123:dev.ocmeregistry.com:content:upload-test'
				};
			}
		};
		const application = createMediaStudioMcpApplication({
			store,
			sourceSha,
			tenantRef: 'aimvs-tenant-1',
			publishPort
		});
		const result = await application.mediaMasterPublish({
			idempotencyKey: 'publish-two',
			correlationId: 'corr-two',
			projectId: 'project-one'
		});
		expect(result).toMatchObject({
			status: 'refused',
			code: 'registry_roundtrip_missing',
			projectId: 'project-one'
		});
		expect(JSON.stringify(result)).not.toContain('did:webvh');
		store.close();
	});

	it('MCP inspect returns the receipt and publish still refuses', async () => {
		const { application, store } = harness();
		const server = createMediaStudioMcpServer({ application, sourceSha });
		const client = new Client({ name: 'media-studio-inspect-test', version: '1.0.0' });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
		const names = (await client.listTools()).tools.map((tool) => tool.name);
		expect(names).toContain('media_broadcast_inspect');
		expect(names.filter((name) => name.endsWith('_publish'))).toEqual(['media_master_publish']);

		const inspected = CallToolResultSchema.parse(
			await client.callTool({
				name: 'media_broadcast_inspect',
				arguments: {
					artifactSha256: 'b'.repeat(64),
					integratedLufs: -23,
					truePeakDbtp: -1.2,
					target: 'ebu-r128-tv',
					signer: 'showrunner-desk',
					policy: 'ebu-r128-tv',
					scope: 'bumper-master',
					signedAt: '2026-09-26T00:00:00Z'
				}
			})
		);
		const receipt = JSON.parse(
			inspected.content[0]?.type === 'text' ? inspected.content[0].text : '{}'
		);
		expect(inspected.isError).toBeFalsy();
		expect(receipt).toMatchObject({
			ok: true,
			status: 'pass',
			artifactSha256: 'b'.repeat(64),
			refusedClaims: ['published', 'registered', 'paid', 'trusted']
		});

		const published = CallToolResultSchema.parse(
			await client.callTool({
				name: 'media_master_publish',
				arguments: {
					idempotencyKey: 'publish-inspect',
					correlationId: 'inspect-still-refuses',
					projectId: 'project-one'
				}
			})
		);
		const refusal = JSON.parse(
			published.content[0]?.type === 'text' ? published.content[0].text : '{}'
		);
		expect(published.isError).toBeFalsy();
		expect(refusal).toMatchObject({
			ok: true,
			status: 'refused',
			code: 'registry_roundtrip_missing',
			projectId: 'project-one'
		});
		expect(JSON.stringify(refusal)).not.toContain('did:webvh');

		await client.close();
		await server.close();
		store.close();
	});

	it('registers and invokes c2pa_manifest_build and mert_audio_fingerprint_extract MCP tools', async () => {
		const { application, store } = harness();
		const server = createMediaStudioMcpServer({ application, sourceSha });
		const client = new Client({ name: 'media-studio-c2pa-mert-test', version: '1.0.0' });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

		const toolsList = await client.listTools();
		const toolNames = toolsList.tools.map((t) => t.name);
		expect(toolNames).toContain('c2pa_manifest_build');
		expect(toolNames).toContain('mert_audio_fingerprint_extract');

		// Invoke mert_audio_fingerprint_extract
		const mertResult = CallToolResultSchema.parse(
			await client.callTool({
				name: 'mert_audio_fingerprint_extract',
				arguments: { assetLocator: 'media://sha256/test-locator' }
			})
		);
		expect(mertResult.isError).toBeFalsy();
		const mertPayload = JSON.parse(
			mertResult.content[0]?.type === 'text' ? mertResult.content[0].text : '{}'
		);
		expect(mertPayload).toMatchObject({
			ok: true,
			sourceSha,
			schemaVersion: 'mert-extraction/v1',
			assetLocator: 'media://sha256/test-locator',
			sampleRateHz: 24000,
			model: 'm-a-p/MERT-v1-95M'
		});

		// Invoke c2pa_manifest_build with a synthetic asset
		const ftypBox = new Uint8Array([
			0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0
		]);
		const mdatBox = new Uint8Array([0, 0, 0, 16, 0x6d, 0x64, 0x61, 0x74, 1, 2, 3, 4, 5, 6, 7, 8]);
		const dummyAsset = new Uint8Array(ftypBox.length + mdatBox.length);
		dummyAsset.set(ftypBox, 0);
		dummyAsset.set(mdatBox, ftypBox.length);

		const c2paResult = CallToolResultSchema.parse(
			await client.callTool({
				name: 'c2pa_manifest_build',
				arguments: {
					assetLocator: 'media://sha256/test-asset',
					assetBytesBase64: Buffer.from(dummyAsset).toString('base64'),
					softBinding: {
						resolutionUri: 'https://dev.ocmeregistry.com/api/v1/provenance/resolve',
						algorithm: 'mert-256',
						value: 'mert:dummy'
					},
					claimGenerator: 'TestStudio/1.0',
					title: 'Test C2PA Asset'
				}
			})
		);
		expect(c2paResult.isError).toBeFalsy();
		const c2paPayload = JSON.parse(
			c2paResult.content[0]?.type === 'text' ? c2paResult.content[0].text : '{}'
		);
		expect(c2paPayload).toMatchObject({
			ok: true,
			sourceSha,
			claim: expect.objectContaining({
				claim_generator: 'TestStudio/1.0'
			}),
			claimDigest: expect.stringMatching(/^[0-9a-f]{64}$/)
		});

		await client.close();
		await server.close();
		store.close();
	});

	it('validates segment.originOverlay at the MCP wire and before renderPort.render()', async () => {
		const renderSpy = vi.fn(async () => ({
			artifactUri: 'media-studio://compilations/test/output.mp4',
			byteLength: 1024,
			sha256: 'c'.repeat(64)
		}));
		const { application, store } = harness('local', undefined, { render: renderSpy });
		store.createProject({ id: 'proj-origin', name: 'Origin Project', tenantRef: 'local' });

		await expect(
			application.mediaCompilationRender({
				projectId: 'proj-origin',
				idempotencyKey: 'origin-bad-1',
				correlationId: 'corr-bad-1',
				segments: [
					{
						id: 'seg-1',
						title: 'Apollo',
						creatorDid: 'did:example:1',
						durationSeconds: 10,
						filePath: '/tmp/clip.mp4',
						originOverlay: {
							headline: 'Apollo 11',
							byline: 'NASA · nasa_av',
							licenseLine: 'US-GOV-PD · NARA-255 · CUSTODIAN OCME Custodian',
							safeArea: 'broadcast',
							position: 'bottom-left',
							box: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
							intervals: [{ kind: 'opening', startSeconds: 1.2, endSeconds: 12 }]
						}
					}
				]
			})
		).rejects.toThrowError(expect.objectContaining({ code: 'invalid_request' }));
		expect(renderSpy).not.toHaveBeenCalled();

		const server = createMediaStudioMcpServer({ application, sourceSha });
		const client = new Client({ name: 'media-studio-origin-test', version: '1.0.0' });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

		const wireBad = CallToolResultSchema.parse(
			await client.callTool({
				name: 'media_compilation_render',
				arguments: {
					projectId: 'proj-origin',
					idempotencyKey: 'origin-bad-wire',
					correlationId: 'corr-bad-wire',
					segments: [
						{
							id: 'seg-1',
							title: 'Apollo',
							creatorDid: 'did:example:1',
							durationSeconds: 10,
							filePath: '/tmp/clip.mp4',
							originOverlay: {
								headline: 'Apollo\x0011',
								byline: 'NASA · nasa_av',
								licenseLine: 'US-GOV-PD · NARA-255 · CUSTODIAN OCME Custodian',
								safeArea: 'broadcast',
								position: 'bottom-left',
								box: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
								intervals: [{ kind: 'opening', startSeconds: 1.2, endSeconds: 8.2 }]
							}
						}
					]
				}
			})
		);
		expect(wireBad.isError).toBe(true);
		expect(renderSpy).not.toHaveBeenCalled();

		const wireOk = CallToolResultSchema.parse(
			await client.callTool({
				name: 'media_compilation_render',
				arguments: {
					projectId: 'proj-origin',
					idempotencyKey: 'origin-ok-wire',
					correlationId: 'corr-ok-wire',
					segments: [
						{
							id: 'seg-1',
							title: 'Apollo',
							creatorDid: 'did:example:1',
							durationSeconds: 20,
							filePath: '/tmp/clip.mp4',
							originOverlay: {
								headline: 'Apollo 11',
								byline: 'NASA · nasa_av (1969)',
								licenseLine: 'US-GOV-PD · NARA-255 · CUSTODIAN OCME Custodian',
								safeArea: 'broadcast',
								position: 'bottom-left',
								box: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
								intervals: [
									{ kind: 'opening', startSeconds: 1.2, endSeconds: 8.2 },
									{ kind: 'closing', startSeconds: 15, endSeconds: 20 }
								]
							}
						}
					]
				}
			})
		);
		expect(wireOk.isError).toBeFalsy();
		expect(renderSpy).toHaveBeenCalledTimes(1);

		await client.close();
		await server.close();
		store.close();
	});
});
