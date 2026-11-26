// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	createMediaStudioMcpApplication,
	type MediaStudioMcpApplicationOptions
} from '../../mcp/media-studio.ts';
import { createMediaStudioMcpServer } from '../../mcp/protocol.ts';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';
type ComfyPort = NonNullable<MediaStudioMcpApplicationOptions['djMixComfyProjectService']>;
type LibraryPort = NonNullable<MediaStudioMcpApplicationOptions['libraryConnector']>;
const cleanup: Array<() => void> = [];
afterEach(() => {
	cleanup
		.splice(0)
		.reverse()
		.forEach((fn) => fn());
});
function setup() {
	const root = mkdtempSync(join(tmpdir(), 'mcp-comfy-fixture-'));
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const store = createLocalSqliteControlPlaneStore({ path: join(root, 'control.db') });
	cleanup.push(() => store.close());
	const comfy: ComfyPort = {
		capabilities: vi.fn<ComfyPort['capabilities']>().mockResolvedValue({
			ok: true,
			runtime: {
				configured: false,
				kind: null,
				reachable: false,
				reason: 'Fixture, not a live provider'
			},
			workflows: []
		}),
		compile: vi
			.fn<ComfyPort['compile']>()
			.mockResolvedValue({ id: 'compiled-fixture', digest: 'a'.repeat(64) } as Awaited<
				ReturnType<ComfyPort['compile']>
			>),
		submit: vi
			.fn<ComfyPort['submit']>()
			.mockResolvedValue({ id: 'fixture-job', status: 'queued' } as Awaited<
				ReturnType<ComfyPort['submit']>
			>),
		list: vi.fn<ComfyPort['list']>().mockResolvedValue([]),
		poll: vi
			.fn<ComfyPort['poll']>()
			.mockResolvedValue({ id: 'fixture-job', status: 'unknown' } as Awaited<
				ReturnType<ComfyPort['poll']>
			>),
		cancel: vi
			.fn<ComfyPort['cancel']>()
			.mockResolvedValue({ id: 'fixture-job', status: 'canceling' } as Awaited<
				ReturnType<ComfyPort['cancel']>
			>)
	};
	const view = {
		ok: true as const,
		libraryId: 'solunaria-local' as const,
		catalogVersion: 'fixture',
		catalogSha256: 'b'.repeat(64),
		tracks: [],
		total: 0
	};
	const library: LibraryPort = {
		list: vi.fn<LibraryPort['list']>().mockResolvedValue(view),
		saveRecipe: vi.fn<LibraryPort['saveRecipe']>().mockResolvedValue(view)
	};
	const application = createMediaStudioMcpApplication({
		store,
		sourceSha: 'c'.repeat(40),
		tenantRef: 'fixture-tenant',
		artifactRoot: join(root, 'artifacts'),
		sourceRoots: [root],
		djMixComfyProjectService: comfy,
		libraryConnector: library
	});
	return { application, comfy, library };
}
const request = {
	projectId: 'fixture-project',
	expectedRevision: 2,
	trackId: 'track-1',
	seedAssetId: 'seed-1',
	workflowId: 'fixture-workflow',
	workflowVersion: 'v1',
	frames: 16,
	fps: 8,
	width: 512,
	height: 512
};
function body(result: unknown) {
	const content = (result as { content: Array<{ type: string; text?: string }> }).content;
	return JSON.parse(content.find((item) => item.type === 'text')!.text!);
}
describe('MCP local library and Comfy project adapters', () => {
	it('delegates library reads and revision-fenced recipe saves without mixing original music prompts', async () => {
		const { application, library } = setup();
		await application.mediaLibraryList({ trackId: 'SOL-X018' });
		expect(library.list).toHaveBeenCalledWith({ trackId: 'SOL-X018' });
		const recipe = {
			prompt: 'Visual {{track.title}}',
			negativePrompt: '',
			providerId: 'comfy',
			modelId: 'fixture'
		};
		await application.mediaLibraryVisualRecipeSave({
			trackId: 'SOL-X018',
			expectedRevision: 3,
			recipe
		});
		expect(library.saveRecipe).toHaveBeenCalledWith({
			trackId: 'SOL-X018',
			expectedRevision: 3,
			recipe
		});
	});
	it('delegates compile, explicit compute acknowledgement, listing/poll/cancel through the shared facade', async () => {
		const { application, comfy } = setup();
		await application.mediaDjMixComfyCompile(request);
		expect(comfy.compile).toHaveBeenCalledWith(request);
		const submit = {
			...request,
			operationId: 'stable-operation',
			compiledDigest: 'a'.repeat(64),
			acceptUnquotedCost: true as const
		};
		await application.mediaDjMixComfySubmit(submit);
		expect(comfy.submit).toHaveBeenCalledWith(submit);
		await application.mediaDjMixComfyJobs({ projectId: request.projectId });
		await application.mediaDjMixComfyPoll({ projectId: request.projectId, jobId: 'job' });
		await application.mediaDjMixComfyCancel({ projectId: request.projectId, jobId: 'job' });
		expect(comfy.cancel).toHaveBeenCalledWith({ projectId: request.projectId, jobId: 'job' });
	});
	it('advertises eight tools and binds responses to source while rejecting unsafe submission shape', async () => {
		const { application, comfy } = setup();
		const server = createMediaStudioMcpServer({ application, sourceSha: 'c'.repeat(40) });
		const client = new Client({ name: 'fixture-client', version: '1' });
		const [a, b] = InMemoryTransport.createLinkedPair();
		await server.connect(b);
		await client.connect(a);
		try {
			const tools = await client.listTools();
			for (const name of [
				'media_library_list',
				'media_library_visual_recipe_save',
				'media_dj_mix_comfy_capabilities',
				'media_dj_mix_comfy_compile',
				'media_dj_mix_comfy_submit',
				'media_dj_mix_comfy_jobs',
				'media_dj_mix_comfy_poll',
				'media_dj_mix_comfy_cancel'
			])
				expect(tools.tools.some((tool) => tool.name === name)).toBe(true);
			const capability = body(
				await client.callTool({ name: 'media_dj_mix_comfy_capabilities', arguments: {} })
			);
			expect(capability.sourceSha).toBe('c'.repeat(40));
			expect(capability.runtime.configured).toBe(false);
			const refused = await client.callTool({
				name: 'media_dj_mix_comfy_submit',
				arguments: { ...request, operationId: 'op', compiledDigest: 'a'.repeat(64) }
			});
			expect(refused.isError).toBe(true);
			expect(body(refused).sourceSha).toBe('c'.repeat(40));
			expect(comfy.submit).not.toHaveBeenCalled();
			const save = await client.callTool({
				name: 'media_library_visual_recipe_save',
				arguments: {
					trackId: 'x',
					expectedRevision: 1,
					recipe: {
						prompt: 'test',
						negativePrompt: '',
						providerId: 'comfy',
						modelId: 'x',
						parameters: { apiKey: 'fixture-audit-credential-1' }
					}
				}
			});
			expect(save.isError).toBe(true);
		} finally {
			await client.close();
			await server.close();
		}
	});
});

describe('Comfy wire input contract', () => {
	it.each([
		['audioConditioning', { sourceSha256: 'd'.repeat(64) }],
		['overlap', { frames: 8 }],
		['historyFrames', 16]
	])('refuses unsupported %s before delegation', async (key, value) => {
		const { application, comfy } = setup();
		const server = createMediaStudioMcpServer({ application, sourceSha: 'c'.repeat(40) });
		const client = new Client({ name: 'strict-fixture', version: '1' });
		const [a, b] = InMemoryTransport.createLinkedPair();
		await server.connect(b);
		await client.connect(a);
		try {
			for (const tool of ['media_dj_mix_comfy_compile', 'media_dj_mix_comfy_submit']) {
				const args = {
					...request,
					...(tool.endsWith('submit')
						? {
								operationId: 'stable-op',
								compiledDigest: 'a'.repeat(64),
								acceptUnquotedCost: true
							}
						: {}),
					[key]: value
				};
				const result = await client.callTool({ name: tool, arguments: args });
				expect(result.isError).toBe(true);
				expect(body(result).error.code).toBe('invalid_request');
			}
			expect(comfy.compile).not.toHaveBeenCalled();
			expect(comfy.submit).not.toHaveBeenCalled();
		} finally {
			await client.close();
			await server.close();
		}
	});

	it('preserves supported optional controls through compile and submit', async () => {
		const { application, comfy } = setup();
		const server = createMediaStudioMcpServer({ application, sourceSha: 'c'.repeat(40) });
		const client = new Client({ name: 'supported-fixture', version: '1' });
		const [a, b] = InMemoryTransport.createLinkedPair();
		await server.connect(b);
		await client.connect(a);
		const compile = {
			...request,
			endSeedAssetId: 'end-seed',
			storyBeatId: 'arrival',
			storyCompiledSha256: 'e'.repeat(64),
			storyOffsetSeconds: 2.5
		};
		const submit = {
			...compile,
			operationId: 'stable-supported-operation',
			compiledDigest: 'a'.repeat(64),
			acceptUnquotedCost: true
		};
		try {
			const compiled = await client.callTool({
				name: 'media_dj_mix_comfy_compile',
				arguments: compile
			});
			expect(compiled.isError).not.toBe(true);
			expect(comfy.compile).toHaveBeenCalledWith(compile);
			const submitted = await client.callTool({
				name: 'media_dj_mix_comfy_submit',
				arguments: submit
			});
			expect(submitted.isError).not.toBe(true);
			expect(comfy.submit).toHaveBeenCalledWith(submit);
		} finally {
			await client.close();
			await server.close();
		}
	});
});
