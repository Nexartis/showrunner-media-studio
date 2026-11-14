// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import {
	createMediaStudioMcpApplication,
	type MediaCompilationRenderPlan,
	type MediaCompilationRenderPort
} from '../../mcp/media-studio.ts';
import { createMediaStudioMcpServer } from '../../mcp/protocol.ts';
import {
	compilationDraftSchema,
	FINAL_REVIEW_SCHEMA,
	type CompilationDraft
} from '../../src/lib/compilation/draft';
import { createBlankFinalReview, resolveAllHolds } from '../../src/lib/compilation/final-review';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const sha = 'a'.repeat(64);

function fixture() {
	const root = mkdtempSync(join(tmpdir(), 'media-final-review-'));
	roots.push(root);
	const source = join(root, 'source.mp4');
	const original = join(root, 'original.mp4');
	writeFileSync(source, 'source');
	writeFileSync(original, 'original');
	const draft: CompilationDraft = compilationDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Weekly final review',
		clips: [
			{
				id: 'clip-one',
				contentDid: 'did:content:one',
				title: 'Gold Hour',
				artist: 'Blake Brody',
				creatorDid: 'did:creator:one',
				handle: 'X: @blakebrody',
				handleColor: '#ffffff',
				color: '#1e293b',
				durationSeconds: 30,
				sourceDurationSeconds: 60,
				filePath: source,
				sourceSha256: sha,
				originalFilePath: original,
				originalSha256: sha,
				sourceKind: 'existing-approved',
				overlayPolicy: 'preserve-source',
				reviewStatus: 'hold',
				holdReasons: ['Creator identity requires review'],
				metadataEvidence: { clearance: 'unverified' },
				isPremiere: true
			}
		],
		audioTracks: [],
		encoder: 'mac-hardware-h264',
		loudnessNormalize: true,
		brandingPolicy: 'preserve-source',
		note: 'held'
	});
	const store = createLocalSqliteControlPlaneStore({
		path: join(root, 'control-plane.db'),
		artifactRoot: join(root, 'artifacts'),
		sourceRoots: [root]
	});
	store.createProjectIdempotently({ id: 'weekly-final', tenantRef: 'tenant', name: 'Weekly final' });
	const record = store.appendImmutableSpec({
		projectId: 'weekly-final',
		schema: 'aimvs-compilation-draft/v1',
		spec: draft
	});
	const renderPlanCalls: MediaCompilationRenderPlan[] = [];
	const renderPort: MediaCompilationRenderPort = {
		async render(plan) {
			renderPlanCalls.push(plan);
			return {
				artifactUri: 'media-studio://compilations/final/output.mp4',
				byteLength: 123456,
				sha256: 'c'.repeat(64)
			};
		}
	};
	const application = createMediaStudioMcpApplication({
		store,
		sourceSha: 'b'.repeat(40),
		tenantRef: 'tenant',
		sourceRoots: [root],
		artifactRoot: join(root, 'artifacts'),
		renderPort
	});
	return { root, draft, record, store, application, renderPlanCalls };
}

function approved(draft: CompilationDraft) {
	const blank = createBlankFinalReview(draft);
	const resolved = resolveAllHolds(draft, blank, 'operator');
	return {
		...resolved,
		operator: {
			role: 'operator' as const,
			reviewerName: 'Tony',
			decision: 'approved' as const,
			note: 'approved',
			decidedAt: '2026-11-12T20:00:00.000Z'
		},
		curator: {
			role: 'curator' as const,
			reviewerName: 'Curator',
			decision: 'approved' as const,
			note: 'approved',
			decidedAt: '2026-11-12T20:01:00.000Z'
		}
	};
}

describe('Media Studio MCP final review and export', () => {
	it('reads the blocked review and saves an approved review', () => {
		const { application, draft, record, store } = fixture();
		const read = application.mediaCompilationFinalReviewGet({ projectId: 'weekly-final' });
		expect(read.review).toBeNull();
		expect(read.readiness.ready).toBe(false);
		const saved = application.mediaCompilationFinalReviewSave({
			projectId: 'weekly-final',
			expectedRevision: record.revision,
			finalReview: approved(draft)
		});
		expect(saved.review.schemaVersion).toBe(1);
		expect(saved.readiness).toMatchObject({ ready: true, unresolvedHoldCount: 0 });
		expect(FINAL_REVIEW_SCHEMA).toBe('aimvs-final-review/v1');
		store.close();
	});

	it('declares the real final review shape and refuses invalid input as invalid_request', async () => {
		const { application, store } = fixture();
		const server = createMediaStudioMcpServer({ application, sourceSha: 'b'.repeat(40) });
		const client = new Client({ name: 'media-final-review-schema', version: '1.0.0' });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

		const saveTool = (await client.listTools()).tools.find(
			(tool) => tool.name === 'media_compilation_final_review_save'
		);
		const schema = saveTool?.inputSchema as { properties?: Record<string, unknown> };
		const finalReview = schema.properties?.finalReview as
			| { type?: string; properties?: Record<string, unknown> }
			| undefined;
		expect(finalReview?.type).toBe('object');
		expect(finalReview?.properties).toHaveProperty('schemaVersion');
		expect(finalReview?.properties).toHaveProperty('operator');
		expect(finalReview?.properties).toHaveProperty('curator');

		const invalid = CallToolResultSchema.parse(
			await client.callTool({
				name: 'media_compilation_final_review_save',
				arguments: {
					projectId: 'weekly-final',
					expectedRevision: 1,
					finalReview: { schemaVersion: 2 }
				}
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

	it('refuses finalization without confirm:true', async () => {
		const { application, draft, record, store } = fixture();
		await expect(
			application.mediaCompilationFinalize({
				projectId: 'weekly-final',
				expectedRevision: record.revision,
				finalReview: approved(draft),
				confirm: false
			})
		).rejects.toMatchObject({ code: 'confirmation_required' });
		store.close();
	});

	it('renders the approved wheel and emits the ordered playlist handoff', async () => {
		const { application, draft, record, store, renderPlanCalls } = fixture();
		const result = await application.mediaCompilationFinalize({
			projectId: 'weekly-final',
			expectedRevision: record.revision,
			finalReview: approved(draft),
			confirm: true
		});
		expect(result.ok).toBe(true);
		expect(renderPlanCalls).toHaveLength(1);
		expect(renderPlanCalls[0].segments).toHaveLength(1);
		expect(result.playlistHandoff.saveCompilation).toMatchObject({
			status: 'approved',
			publishToBroadcaster: false
		});
		expect(result.playlistHandoff.saveCompilation.items[0]).toMatchObject({
			title: 'Gold Hour',
			creatorName: 'Blake Brody',
			order: 1,
			xHandle: '@blakebrody'
		});
		expect(result.playlistHandoff.wheelUpload.kind).toBe('show_reel');
		expect(result.playlist.status).toBe('handoff_ready');
		store.close();
	});

	it('refuses a stale expected revision', () => {
		const { application, draft, store } = fixture();
		expect(() =>
			application.mediaCompilationFinalReviewSave({
				projectId: 'weekly-final',
				expectedRevision: 99,
				finalReview: approved(draft)
			})
		).toThrow('changed elsewhere');
		store.close();
	});

	it('exposes final review and finalize over the MCP wire', async () => {
		const { application, draft, store } = fixture();
		const server = createMediaStudioMcpServer({ application, sourceSha: 'b'.repeat(40) });
		const client = new Client({ name: 'media-final-review-wire', version: '1.0.0' });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

		const read = CallToolResultSchema.parse(
			await client.callTool({
				name: 'media_compilation_final_review_get',
				arguments: { projectId: 'weekly-final' }
			})
		);
		const readPayload = JSON.parse(read.content[0]?.type === 'text' ? read.content[0].text : '{}');
		expect(read.isError).toBeFalsy();
		expect(readPayload.readiness.ready).toBe(false);

		const save = CallToolResultSchema.parse(
			await client.callTool({
				name: 'media_compilation_final_review_save',
				arguments: {
					projectId: 'weekly-final',
					expectedRevision: 1,
					finalReview: approved(draft)
				}
			})
		);
		const savePayload = JSON.parse(save.content[0]?.type === 'text' ? save.content[0].text : '{}');
		expect(save.isError).toBeFalsy();
		expect(savePayload.readiness.ready).toBe(true);

		const finalize = CallToolResultSchema.parse(
			await client.callTool({
				name: 'media_compilation_finalize',
				arguments: {
					projectId: 'weekly-final',
					expectedRevision: savePayload.record.revision,
					finalReview: approved(draft),
					confirm: true
				}
			})
		);
		const finalizePayload = JSON.parse(
			finalize.content[0]?.type === 'text' ? finalize.content[0].text : '{}'
		);
		expect(finalize.isError).toBeFalsy();
		expect(finalizePayload).toMatchObject({
			ok: true,
			playlist: { status: 'handoff_ready' }
		});
		expect(finalizePayload.playlistHandoff.saveCompilation.items[0].order).toBe(1);

		await client.close();
		await server.close();
		store.close();
	});
});
