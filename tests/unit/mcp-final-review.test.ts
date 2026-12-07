// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

const renderState = vi.hoisted(() => ({ artifactRoot: '' }));

vi.mock('../../mcp/native-compilation-render.ts', () => ({
	createNativeCompilationRenderPort: () => ({
		async render(plan: { compilationId: string }) {
			// The finalize route re-hashes the rendered file before it writes the
			// approved evidence, so the stub must produce real bytes at the path
			// the route will read.
			const { createHash } = await import('node:crypto');
			const { mkdirSync, writeFileSync } = await import('node:fs');
			const { join } = await import('node:path');
			const directory = join(renderState.artifactRoot, 'compilations', plan.compilationId);
			mkdirSync(directory, { recursive: true });
			const body = Buffer.from('rendered-master-bytes');
			writeFileSync(join(directory, 'output.mp4'), body);
			return {
				artifactUri: `media-studio://compilations/${plan.compilationId}/output.mp4`,
				byteLength: body.length,
				sha256: createHash('sha256').update(body).digest('hex')
			};
		}
	})
}));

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
import { compilationId } from '../../src/lib/compilation/final-wheel-artifacts';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';
import { POST as postFinalize } from '../../src/routes/api/compilation/finalize/+server';

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function sha256(value: string): string {
	return createHash('sha256').update(value).digest('hex');
}

function fixture(mutateDraft?: (draft: CompilationDraft) => void) {
	const root = mkdtempSync(join(tmpdir(), 'media-final-review-'));
	roots.push(root);
	renderState.artifactRoot = join(root, 'artifacts');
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
				sourceSha256: sha256('source'),
				originalFilePath: original,
				originalSha256: sha256('original'),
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
	mutateDraft?.(draft);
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

function persistReview(
	application: ReturnType<typeof createMediaStudioMcpApplication>,
	expectedRevision: number,
	review: ReturnType<typeof approved>
) {
	return application.mediaCompilationFinalReviewSave({
		projectId: 'weekly-final',
		expectedRevision,
		finalReview: review
	});
}

function httpEvent(
	root: string,
	store: ReturnType<typeof createLocalSqliteControlPlaneStore>,
	expectedRevision: number,
	review: unknown
) {
	const request = new Request('http://127.0.0.1/api/compilation/finalize', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			projectId: 'weekly-final',
			expectedRevision,
			finalReview: review
		})
	});
	return {
		request,
		url: new URL(request.url),
		platform: {
			env: {
				MEDIA_STUDIO_RUNTIME: 'local',
				ENVIRONMENT: 'local',
				MEDIA_STUDIO_ARTIFACT_ROOT: join(root, 'artifacts'),
				MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify([root])
			}
		},
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
			tenantRef: 'tenant',
			platformServices: { localControlPlane: store }
		}
	} as never;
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

	it('refuses an inline review the draft never persisted', async () => {
		const { application, draft, record, store } = fixture();
		await expect(
			application.mediaCompilationFinalize({
				projectId: 'weekly-final',
				expectedRevision: record.revision,
				finalReview: approved(draft),
				confirm: true
			})
		).rejects.toMatchObject({ code: 'final_review_not_persisted' });
		store.close();
	});

	it('refuses a submitted review that differs from the persisted one', async () => {
		const { application, draft, record, store } = fixture();
		const review = approved(draft);
		const saved = persistReview(application, record.revision, review);
		await expect(
			application.mediaCompilationFinalize({
				projectId: 'weekly-final',
				expectedRevision: saved.record.revision,
				finalReview: { ...saved.review, notes: 'stale note' },
				confirm: true
			})
		).rejects.toMatchObject({ code: 'final_review_stale' });
		store.close();
	});

	it('renders the approved wheel, writes Home evidence, and emits the ordered handoff', async () => {
		const { application, draft, record, store, root, renderPlanCalls } = fixture();
		const saved = persistReview(application, record.revision, approved(draft));
		const result = await application.mediaCompilationFinalize({
			projectId: 'weekly-final',
			expectedRevision: saved.record.revision,
			finalReview: saved.review,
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
		expect(result.compilationId).toBe(
			compilationId('weekly-final', saved.record.sha256, saved.review)
		);
		const evidenceDir = join(root, 'artifacts', 'compilations', result.compilationId);
		expect(existsSync(join(evidenceDir, 'final-wheel.json'))).toBe(true);
		expect(existsSync(result.handoffPath)).toBe(true);
		expect(result.handoffPath).toBe(join(evidenceDir, 'showrunner-playlist-handoff.json'));
		store.close();
	});

	it('refuses a built plan that is out of schema and never calls the renderer', async () => {
		// A 160-char artist plus an X handle produces a label byline longer than
		// the render-plan schema allows. Readiness still passes, so the plan
		// guard is the only thing standing between this draft and ffmpeg.
		const { application, draft, record, store, renderPlanCalls } = fixture((mutable) => {
			mutable.clips[0].artist = 'A'.repeat(160);
			mutable.clips[0].handle = 'X: @a';
		});
		const review = approved(draft);
		review.overlays.mode = 'add-labels';
		const saved = persistReview(application, record.revision, review);

		await expect(
			application.mediaCompilationFinalize({
				projectId: 'weekly-final',
				expectedRevision: saved.record.revision,
				finalReview: saved.review,
				confirm: true
			})
		).rejects.toMatchObject({ code: 'final_plan_invalid' });
		expect(renderPlanCalls).toHaveLength(0);
		store.close();
	});

	it('derives one compilation id and artifact evidence from HTTP and MCP', async () => {
		const { application, draft, record, store, root } = fixture();
		const saved = persistReview(application, record.revision, approved(draft));
		const expectedId = compilationId('weekly-final', saved.record.sha256, saved.review);

		const httpResponse = await postFinalize(
			httpEvent(root, store, saved.record.revision, saved.review)
		);
		const httpBody = (await httpResponse.json()) as { compilationId: string };
		expect(httpResponse.status).toBe(200);
		expect(httpBody.compilationId).toBe(expectedId);

		const mcp = await application.mediaCompilationFinalize({
			projectId: 'weekly-final',
			expectedRevision: saved.record.revision,
			finalReview: saved.review,
			confirm: true
		});
		expect(mcp.compilationId).toBe(expectedId);
		expect(mcp.handoffPath).toBe(
			join(root, 'artifacts', 'compilations', expectedId, 'showrunner-playlist-handoff.json')
		);
		expect(existsSync(join(root, 'artifacts', 'compilations', expectedId, 'final-wheel.json'))).toBe(
			true
		);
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
					finalReview: savePayload.review,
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
		expect(existsSync(finalizePayload.handoffPath)).toBe(true);

		await client.close();
		await server.close();
		store.close();
	});
});
