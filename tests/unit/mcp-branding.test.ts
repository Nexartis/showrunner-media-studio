// SPDX-License-Identifier: MIT
import { reviewVideo } from '../fixtures/review-video';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMediaStudioMcpApplication } from '../../mcp/media-studio.ts';
import { createMediaStudioMcpServer } from '../../mcp/protocol.ts';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';
import { closeBrandingStore } from '../../src/lib/server/branding-service.ts';
import { openBrandingReviewStore } from '../../src/lib/server/branding-reviews.ts';

const roots: string[] = [];
const priorSignalUrl = process.env.SIGNAL_RESEARCH_URL;
afterEach(() => {
	closeBrandingStore();
	vi.unstubAllGlobals();
	delete process.env.MEDIA_STUDIO_BRANDING_DB_PATH;
	delete process.env.MEDIA_STUDIO_BRANDING_HASH_CACHE;
	if (priorSignalUrl === undefined) delete process.env.SIGNAL_RESEARCH_URL;
	else process.env.SIGNAL_RESEARCH_URL = priorSignalUrl;
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
	const root = mkdtempSync(join(tmpdir(), 'mcp-branding-'));
	roots.push(root);
	process.env.MEDIA_STUDIO_BRANDING_DB_PATH = join(root, 'branding.db');
	process.env.MEDIA_STUDIO_BRANDING_HASH_CACHE = join(root, 'hashes.json');
	const source = join(root, 'Blake Brody - Gold Hour.mp4');
	reviewVideo(source);
	const sourceSha = createHash('sha256').update(readFileSync(source)).digest('hex');
	writeFileSync(
		join(root, '_label-manifest.json'),
		JSON.stringify([
			{
				source,
				title: 'Gold Hour',
				creator: 'Blake Brody',
				handles: '@blakebrody',
				platform: 'X',
				template: 'aimvs-music-video-v1'
			}
		])
	);
	const store = createLocalSqliteControlPlaneStore({
		path: join(root, 'control.db'),
		artifactRoot: join(root, 'artifacts'),
		sourceRoots: [root]
	});
	const application = createMediaStudioMcpApplication({
		store,
		sourceSha: 'a'.repeat(40),
		tenantRef: 'tenant',
		sourceRoots: [root],
		artifactRoot: join(root, 'artifacts')
	});
	const branding = openBrandingReviewStore(process.env.MEDIA_STUDIO_BRANDING_DB_PATH);
	branding.upsert({
		sourceSha256: sourceSha,
		sourcePath: source,
		title: 'Gold Hour',
		artist: 'Blake Brody',
		handle: 'X: @blakebrody',
		platform: 'X',
		template: 'aimvs-music-video-v1',
		decision: 'pending',
		note: '',
		reviewerName: 'Curator',
		researchStatus: 'needs_review',
		research: { status: 'needs_review' }
	});
	branding.close();
	return { root, store, application };
}

async function connect(application: ReturnType<typeof createMediaStudioMcpApplication>) {
	const server = createMediaStudioMcpServer({ application, sourceSha: 'a'.repeat(40) });
	const client = new Client({ name: 'branding-mcp-wire', version: '1.0.0' });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
	return { client, server };
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
	const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
	return {
		isError: result.isError,
		payload: JSON.parse(result.content[0]?.type === 'text' ? result.content[0].text : '{}')
	};
}

describe('branding tools over the Media Studio MCP wire', () => {
	it('lists incoming labels and saves a curator approval after research review', async () => {
		const { application, store } = fixture();
		const { client, server } = await connect(application);
		const listed = await call(client, 'media_branding_review_list', {});
		expect(listed.isError).toBeFalsy();
		expect(listed.payload.items).toHaveLength(1);
		const item = listed.payload.items[0];
		expect(item.label).toMatchObject({
			title: 'Gold Hour',
			artist: 'Blake Brody',
			handle: 'X: @blakebrody'
		});
		const request = {
			sourceSha256: item.sourceSha256,
			sourcePath: item.filePath,
			title: 'Gold Hour',
			artist: 'Blake Brody',
			handle: 'X: @blakebrody',
			decision: 'approved',
			confirm: true,
			reviewerName: 'Curator',
			expectedUpdatedAt: item.updatedAt
		};
		const noPreview = await call(client, 'media_branding_review_save', request);
		expect(noPreview.isError).toBe(true);
		expect(noPreview.payload.error.code).toBe('branding_preview_required');
		const saved = await call(client, 'media_branding_review_save', {
			...request, expectedPreviewSha256: item.previewSha256
		});
		expect(saved.isError).toBeFalsy();
		expect(saved.payload.approvedPreviewSha256).toBe(item.previewSha256);
		expect(saved.payload.decision).toBe('approved');
		await client.close();
		await server.close();
		store.close();
	});

	it('classifies an approval over unvalidated SIGNAL research', async () => {
		const { root, application, store } = fixture();
		const source = join(root, 'Cadence - Static.mp4');
		writeFileSync(source, 'not a real video');
		const sourceSha = createHash('sha256').update(readFileSync(source)).digest('hex');
		const branding = openBrandingReviewStore(process.env.MEDIA_STUDIO_BRANDING_DB_PATH as string);
		const record = branding.upsert({
			sourceSha256: sourceSha,
			sourcePath: source,
			title: 'Static',
			artist: 'Cadence',
			handle: 'X: @cadence',
			platform: 'X',
			template: 'aimvs-music-video-v1',
			decision: 'pending',
			note: '',
			reviewerName: 'Curator',
			researchStatus: 'unverified',
			research: { status: 'unverified' }
		});
		branding.close();

		const { client, server } = await connect(application);
		const refused = await call(client, 'media_branding_review_save', {
			sourceSha256: sourceSha,
			sourcePath: source,
			title: 'Static',
			artist: 'Cadence',
			handle: 'X: @cadence',
			decision: 'approved',
			confirm: true,
			reviewerName: 'Curator',
			expectedUpdatedAt: record.updatedAt
		});
		expect(refused.isError).toBe(true);
		expect(refused.payload.error).toMatchObject({
			code: 'branding_research_validation_required',
			retryable: false
		});

		await client.close();
		await server.close();
		store.close();
	});

	it('requires confirm before creating a SIGNAL research topic', async () => {
		const { application, store } = fixture();
		const { client, server } = await connect(application);
		const refused = await call(client, 'media_branding_research_topic_create', {
			subject: 'Blake Brody',
			featuredWork: 'Gold Hour',
			confirm: false
		});
		expect(refused.isError).toBe(true);
		expect(refused.payload.error).toMatchObject({ code: 'confirmation_required' });

		process.env.SIGNAL_RESEARCH_URL = 'http://signal.test';
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ ok: true, topic: { id: 'topic_wire123' } }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				})
			)
		);
		const created = await call(client, 'media_branding_research_topic_create', {
			subject: 'Blake Brody',
			featuredWork: 'Gold Hour',
			confirm: true
		});
		expect(created.isError).toBeFalsy();
		expect(created.payload.topicId).toBe('topic_wire123');
		await client.close();
		await server.close();
		store.close();
	});
});

it('filters QC, confirms rejection and rejects stale simultaneous decisions over MCP', async () => {
	const { application, store } = fixture();
	const { client, server } = await connect(application);
	try {
		const list = await call(client, 'media_branding_review_list', {
			filter: 'flagged', signal: 'duration_under_30s', sort: 'priority', limit: 1
		});
		expect(list.payload.matchedCount).toBe(1);
		const [row] = list.payload.items;
		const change = { ...row.label, sourceSha256: row.sourceSha256, sourcePath: row.filePath,
			decision: 'rejected', expectedUpdatedAt: row.updatedAt, reviewerName: 'Curator' };
		const refused = await call(client, 'media_branding_review_save', change);
		expect(refused.isError).toBe(true);
		const saved = await call(client, 'media_branding_review_save', { ...change, confirm: true });
		expect(saved.payload.decision).toBe('rejected');
		const stale = await call(client, 'media_branding_review_save', { ...change, confirm: true, decision: 'approved' });
		expect(stale.isError).toBe(true);
		expect((await call(client, 'media_branding_review_list', { filter: 'review' })).payload.items).toEqual([]);
		expect((await call(client, 'media_branding_review_list', { filter: 'rejected' })).payload.matchedCount).toBe(1);
	} finally {
		await client.close();
		await server.close();
		store.close();
	}
});
