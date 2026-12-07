// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMediaStudioMcpApplication } from '../../mcp/media-studio.ts';
import { createMediaStudioMcpServer } from '../../mcp/protocol.ts';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';
import { createDjMixDraftService } from '../../src/lib/server/dj-mix-drafts.ts';
import { createDjMixGenerationService } from '../../src/lib/server/dj-mix-generation.ts';
import { createDjMixComfyProjectService } from '../../src/lib/server/dj-mix-comfy-project.ts';
import { djMixDraftSchema } from '../../src/lib/dj-mix/contracts.ts';
import {
	createDjMixProduction,
	createProductionDesignContext
} from '../../src/lib/dj-mix/production.ts';
it('exposes fenced read-only context, honest provider/reference status, stable digest and only registered execution APIs', async () => {
	const root = mkdtempSync(join(tmpdir(), 'production-context-'));
	const path = join(root, 'source.wav');
	writeFileSync(path, 'fixture only');
	const store = createLocalSqliteControlPlaneStore({ path: join(root, 'state.db') });
	const service = createDjMixDraftService(store, 'qa', [root]);
	const p = createDjMixProduction('a'.repeat(64));
	p.designContext = createProductionDesignContext();
	p.designContext.references = [
		{
			assetId: 'asset-' + 'b'.repeat(64),
			sha256: 'b'.repeat(64),
			role: 'style',
			note: 'Declared but not admitted',
			selected: true
		}
	];
	p.annotations = Array.from({ length: 270 }, (_, index) => ({
		id: 'source-note-' + index,
		kind: 'note',
		clock: 'recording',
		startSeconds: 20,
		text: 'Source detail ' + index,
		review: 'candidate'
	}));
	const d = djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Context',
		artist: 'QA',
		audio: {
			normalize: false,
			sources: [
				{
					id: 'source',
					filePath: path,
					sha256: 'a'.repeat(64),
					byteLength: 12,
					durationSeconds: 60,
					sampleRate: 44100,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [{ id: 'one', index: 1, startSeconds: 0, endSeconds: 60, title: 'One', artist: 'QA' }],
		branding: {},
		output: {},
		production: p
	});
	const saved = service.save({ projectId: 'context-test', expectedRevision: 0, draft: d });
	const sourceSha = 'c'.repeat(40);
	const app = createMediaStudioMcpApplication({
		store,
		sourceSha,
		tenantRef: 'qa',
		sourceRoots: [root],
		artifactRoot: join(root, 'artifacts'),
		settingsRoot: join(root, 'settings'),
		environment: {}
	});
	const server = createMediaStudioMcpServer({ application: app, sourceSha });
	const client = new Client({ name: 'context-qa', version: '1' });
	const [a, b] = InMemoryTransport.createLinkedPair();
	try {
		await server.connect(b);
		await client.connect(a);
		const request = {
			projectId: 'context-test',
			expectedRevision: 1,
			expectedSha256: saved.record.sha256
		};
		const first = await app.mediaDjMixProductionContext(request),
			second = await app.mediaDjMixProductionContext(request);
		expect(first.contextSha256).toBe(second.contextSha256);
		expect(first.approvedForGeneration).toBe(false);
		expect(first.submitted).toBe(false);
		expect(first.capabilities.aethr.available).toBeNull();
		expect(first.capabilities.fal.executionVerified).toBe(false);
		expect(first.referenceAssets[0].status).toBe('unavailable');
		expect(first.issues.map((i) => i.code)).toContain('selected_reference_unavailable');
		expect(JSON.stringify(first.context)).not.toContain(root);
		expect(service.get('context-test').record).toEqual(saved.record);
		const names = new Set((await client.listTools()).tools.map((t) => t.name));
		expect(names.size).toBe(96);
		expect(names.has('media_dj_mix_still_motion_create')).toBe(true);
		for (const value of Object.values(first.executionApis))
			for (const name of Array.isArray(value) ? value : [value])
				expect(names.has(name), name).toBe(true);
		await expect(
			app.mediaDjMixProductionContext({ ...request, expectedRevision: 2 })
		).rejects.toMatchObject({ code: 'expected_project_revision_mismatch' });
		const wire = await client.callTool({
			name: 'media_dj_mix_production_context',
			arguments: request
		});
		expect(wire.isError).not.toBe(true);
		const paged = await client.callTool({
			name: 'media_dj_mix_production_context',
			arguments: {
				...request,
				annotationScope: 'chapters',
				annotationOffset: 256,
				annotationLimit: 20
			}
		});
		expect(paged.isError).not.toBe(true);
		const payload = JSON.parse((paged.content as Array<{ text: string }>)[0].text);
		expect(payload.context.annotations).toMatchObject({
			scope: 'chapters',
			offset: 256,
			matchingScope: 270,
			hasMore: false,
			nextOffset: null
		});
		expect(payload.context.annotations.items.map((note: { id: string }) => note.id)).toEqual(
			Array.from({ length: 14 }, (_, index) => 'source-note-' + (index + 256))
		);
		for (const invalid of [
			{ annotationLimit: 257 },
			{ annotationOffset: -1 },
			{ annotationScope: 'all' },
			{ unregisteredOption: true }
		]) {
			const refused = await client.callTool({
				name: 'media_dj_mix_production_context',
				arguments: { ...request, ...invalid }
			});
			expect(refused.isError).toBe(true);
		}
	} finally {
		await client.close();
		await server.close();
		store.close();
		rmSync(root, { recursive: true, force: true });
	}
});
it('blocks cross-provider quote/submit/compile and stale quotes while preserving legacy unselected behavior', async () => {
	const root = mkdtempSync(join(tmpdir(), 'production-routes-'));
	const path = join(root, 'source.wav');
	writeFileSync(path, 'fixture only');
	const store = createLocalSqliteControlPlaneStore({ path: join(root, 'state.db') });
	const drafts = createDjMixDraftService(store, 'qa', [root]);
	const p = createDjMixProduction('a'.repeat(64));
	p.designContext = createProductionDesignContext();
	const d = djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Routes',
		artist: 'QA',
		audio: {
			normalize: false,
			sources: [
				{
					id: 's',
					filePath: path,
					sha256: 'a'.repeat(64),
					byteLength: 12,
					durationSeconds: 10,
					sampleRate: 44100,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [{ id: 'one', index: 1, startSeconds: 0, endSeconds: 10, title: 'One', artist: 'QA' }],
		branding: {},
		output: {},
		production: p
	});
	const bridge = {
		capabilities: vi.fn(async () => ({
			available: true,
			models: [{ id: 'test-model', label: 'Fixture', durations: [4], resolutions: ['1080p'] }]
		})),
		quote: vi.fn(async () => ({
			id: 'old-quote',
			amountUsd: 0,
			currency: 'USD' as const,
			expiresAt: '2099-01-01T00:00:00Z'
		})),
		submit: vi.fn(async () => ({ id: 'never', status: 'submitted' })),
		get: vi.fn(async () => ({ id: 'never', status: 'pending' }))
	};
	const gen = createDjMixGenerationService({
		store,
		tenantRef: 'qa',
		sourceRoots: [root],
		verifyAsset: async () => ({
			id: 'asset-' + 'b'.repeat(64),
			label: 'Fixture',
			kind: 'image',
			filePath: path,
			sha256: 'b'.repeat(64),
			byteLength: 12,
			width: 64,
			height: 64
		}),
		bridge
	});
	const shot = {
		projectId: 'route-test',
		expectedRevision: 1,
		seedAssetId: 'asset-' + 'b'.repeat(64),
		modelId: 'test-model',
		prompt: 'Fixture',
		durationSeconds: 4,
		resolution: '1080p',
		operationId: 'fixture-operation'
	};
	try {
		drafts.save({ projectId: 'route-test', expectedRevision: 0, draft: d });
		await expect(gen.quote(shot)).resolves.toMatchObject({ id: 'old-quote' });
		d.production!.designContext!.generationRoute.provider = 'aethr';
		drafts.save({ projectId: 'route-test', expectedRevision: 1, draft: d });
		await expect(gen.quote({ ...shot, expectedRevision: 2 })).rejects.toMatchObject({
			code: 'generation_route_mismatch'
		});
		await expect(gen.submit({ ...shot, quoteId: 'old-quote' })).rejects.toMatchObject({
			code: 'expected_project_revision_mismatch'
		});
		await expect(
			gen.submit({ ...shot, expectedRevision: 2, quoteId: 'old-quote' })
		).rejects.toMatchObject({ code: 'generation_route_mismatch' });
		expect(bridge.submit).not.toHaveBeenCalled();
		const comfy = createDjMixComfyProjectService({
			store,
			tenantRef: 'qa',
			sourceRoots: [root],
			artifactRoot: join(root, 'artifacts'),
			settingsRoot: join(root, 'settings'),
			environment: {},
			verifyAsset: async () => {
				throw Error('must not verify seed');
			},
			importAsset: async () => {
				throw Error('must not import');
			}
		});
		const compile = {
			projectId: 'route-test',
			expectedRevision: 2,
			trackId: 'one',
			seedAssetId: 'fixture',
			workflowId: 'fixture',
			workflowVersion: '1',
			frames: 24,
			fps: 24,
			width: 64,
			height: 64
		};
		await expect(comfy.compile(compile)).rejects.toMatchObject({
			code: 'generation_route_mismatch'
		});
		await expect(
			comfy.submit({
				...compile,
				operationId: 'fixture',
				compiledDigest: 'd'.repeat(64),
				acceptUnquotedCost: true
			})
		).rejects.toMatchObject({ code: 'generation_route_mismatch' });
		d.production!.designContext!.generationRoute = {
			provider: 'fal',
			modelId: 'selected-model',
			accountRef: '',
			workflowId: ''
		};
		drafts.save({ projectId: 'route-test', expectedRevision: 2, draft: d });
		await expect(gen.quote({ ...shot, expectedRevision: 3 })).rejects.toMatchObject({
			code: 'generation_model_mismatch'
		});
		await expect(
			gen.submit({ ...shot, expectedRevision: 3, quoteId: 'old-quote' })
		).rejects.toMatchObject({ code: 'generation_model_mismatch' });
		expect(bridge.submit).not.toHaveBeenCalled();
		d.production!.designContext!.generationRoute = {
			provider: 'comfy',
			modelId: '',
			accountRef: '',
			workflowId: 'selected-workflow'
		};
		drafts.save({ projectId: 'route-test', expectedRevision: 3, draft: d });
		await expect(comfy.compile({ ...compile, expectedRevision: 4 })).rejects.toMatchObject({
			code: 'generation_workflow_mismatch'
		});
		await expect(
			comfy.submit({
				...compile,
				expectedRevision: 4,
				operationId: 'fixture',
				compiledDigest: 'd'.repeat(64),
				acceptUnquotedCost: true
			})
		).rejects.toMatchObject({ code: 'generation_workflow_mismatch' });
	} finally {
		store.close();
		rmSync(root, { recursive: true, force: true });
	}
});
