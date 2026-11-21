// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { createDjMixComfyService } from '../../src/lib/server/dj-mix-comfy.ts';
import { DEFAULT_COMFY_WORKFLOWS } from '../../src/lib/server/dj-mix-comfy-registry.ts';
import type { ComfyCompileInput } from '../../src/lib/dj-mix/comfy.ts';
const workflow = DEFAULT_COMFY_WORKFLOWS[0];
function objectInfo(definition = workflow) {
	const info: Record<string, unknown> = {};
	for (const n of Object.values(definition.graph))
		info[n.class_type] = {
			input: {
				required: Object.fromEntries(Object.keys(n.inputs).map((k) => [k, ['ANY']]))
			}
		};
	for (const m of definition.modelBindings) {
		const n = definition.graph[m.nodeId];
		const fields = (info[n.class_type] as { input: { required: Record<string, unknown> } }).input
			.required;
		const current = fields[m.input] as unknown[][];
		fields[m.input] = [[...(Array.isArray(current?.[0]) ? current[0] : []), m.model]];
	}
	return info;
}
async function fixture() {
	const root = await mkdtemp(join(tmpdir(), 'aimvs-comfy-'));
	const bytes = Buffer.from('test-seed'),
		path = join(root, 'seed.png');
	await writeFile(path, bytes);
	const input: ComfyCompileInput = {
		projectId: 'test-mix',
		revision: 2,
		trackId: 'track-1',
		workflowId: workflow.view.id,
		workflowVersion: workflow.view.version,
		workflowSha256: workflow.view.workflowSha256,
		seed: {
			id: 'seed',
			kind: 'image',
			label: 'seed',
			filePath: path,
			byteLength: bytes.length,
			sha256: createHash('sha256').update(bytes).digest('hex'),
			width: 512,
			height: 288
		},
		resolvedRecipe: { prompt: 'coastal terrace', negativePrompt: 'text' },
		frames: 16,
		fps: 8,
		width: 512,
		height: 288,
		promptSchedule: [
			{ seconds: 0, prompt: 'warm sunset' },
			{ seconds: 1, prompt: 'moonlit sea' }
		]
	};
	return { root, input };
}
function response(value: unknown, status = 200) {
	return new Response(JSON.stringify(value), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});
}
describe('Comfy workflow service', () => {
	it('compiles LTX-2.5 native constraints and refuses unsupported chronological prompt schedules', async () => {
		const { root, input } = await fixture();
		const ltx = DEFAULT_COMFY_WORKFLOWS.find((d) => d.view.id === 'ltx25-seed-i2v-distilled-v1')!;
		const s = createDjMixComfyService({
			journalRoot: root,
			runtime: async () => undefined,
			importAsset: async () => input.seed
		});
		const candidate = {
			...input,
			...ltx.view.settings,
			workflowId: ltx.view.id,
			workflowVersion: ltx.view.version,
			workflowSha256: ltx.view.workflowSha256,
			promptSchedule: undefined
		};
		expect(s.compile(candidate)).toMatchObject({
			frames: 121,
			fps: 24,
			width: 960,
			height: 544,
			prompt: 'coastal terrace'
		});
		expect(s.compile({ ...candidate, frames: 233 }).frames).toBe(233);
		for (const change of [
			{ frames: 120 },
			{ frames: 122 },
			{ frames: 241 },
			{ width: 952 },
			{ height: 536 },
			{ fps: 8 }
		])
			expect(() => s.compile({ ...candidate, ...change })).toThrow();
		expect(() => s.compile({ ...candidate, promptSchedule: input.promptSchedule })).toThrow(
			'timed prompt cues are unsupported'
		);
		expect(() =>
			s.compile({
				...candidate,
				promptSchedule: [{ seconds: 0, prompt: 'different' }]
			})
		).toThrow('timed prompt cues are unsupported');
	});
	it('preflights and binds the official LTX-2.5 joint AV sampling adaptation to silent video only', async () => {
		const { root, input } = await fixture();
		const ltx = DEFAULT_COMFY_WORKFLOWS.find((d) => d.view.id === 'ltx25-seed-i2v-distilled-v1')!;
		const candidate = {
			...input,
			...ltx.view.settings,
			workflowId: ltx.view.id,
			workflowVersion: ltx.view.version,
			workflowSha256: ltx.view.workflowSha256,
			promptSchedule: undefined,
			seedNumber: 42
		};
		let submissions = 0;
		const s = createDjMixComfyService({
			journalRoot: root,
			registry: [ltx],
			runtime: async () => ({
				kind: 'cloud',
				baseUrl: 'https://cloud.comfy.org',
				apiKey: 'private'
			}),
			importAsset: async () => ({ ...input.seed, kind: 'video' }),
			fetch: async (url, init) => {
				if (String(url).endsWith('/object_info')) return response(objectInfo(ltx));
				if (String(url).endsWith('/assets')) return response({ id: 'ltx-seed' });
				if (String(url).endsWith('/jobs')) {
					submissions++;
					const graph = JSON.parse(String(init?.body)).workflow;
					expect(graph['2'].inputs.image).toEqual({
						__type: 'core/ASSET',
						info: { id: 'ltx-seed' }
					});
					expect(graph['8'].inputs.text).toBe(candidate.resolvedRecipe.prompt);
					expect(graph['9'].inputs.text).toBe(candidate.resolvedRecipe.negativePrompt);
					expect(graph['10'].inputs.value).toBe(121);
					expect(graph['11'].inputs.value).toBe(24);
					expect(graph['17'].inputs.noise_seed).toBe(42);
					expect(graph['13'].inputs).toMatchObject({
						image: ['7', 0],
						strength: 0.7,
						bypass: false
					});
					expect(graph['14'].inputs).toMatchObject({
						frames_number: ['10', 0],
						frame_rate: ['11', 0]
					});
					expect(graph['22'].inputs.av_latent).toEqual(['21', 0]);
					expect(graph['23'].inputs.samples).toEqual(['22', 0]);
					expect(graph['24']).toMatchObject({
						class_type: 'SaveWEBM',
						inputs: { images: ['23', 0], fps: ['11', 0] }
					});
					expect(JSON.stringify(graph)).not.toMatch(
						/AudioVAEDecode|LoopingSampler|PromptScheduling/
					);
					return response({
						id: 'ltx-job',
						urls: {
							self: '/api/v2/jobs/ltx-job',
							cancel: '/api/v2/jobs/ltx-job/cancel'
						}
					});
				}
				throw new Error(String(url));
			}
		});
		expect((await s.capabilities()).workflows[0].status).toBe('ready');
		const compiled = s.compile(candidate);
		expect(
			(
				await s.submit({
					operationId: 'ltx-test',
					input: candidate,
					compiledDigest: compiled.digest,
					acceptUnquotedCost: true
				})
			).status
		).toBe('queued');
		expect(submissions).toBe(1);
	});
	it('compiles prompt seconds into exact video frame indices and pins all input changes', async () => {
		const { root, input } = await fixture();
		const s = createDjMixComfyService({
			journalRoot: root,
			runtime: async () => undefined,
			importAsset: async () => input.seed
		});
		const a = s.compile(input);
		expect(a.promptSchedule).toBe('0 = "warm sunset",\n8 = "moonlit sea"');
		expect(s.compile({ ...input, revision: 3 }).digest).not.toBe(a.digest);
		expect(s.compile({ ...input, fps: 4 }).digest).not.toBe(a.digest);
		expect(() => s.compile({ ...input, workflowSha256: 'bad' })).toThrow();
		expect(() =>
			s.compile({ ...input, promptSchedule: [{ seconds: 2, prompt: 'out' }] })
		).toThrow();
	});
	it('keeps a configured cloud unready when required models are absent', async () => {
		const { root, input } = await fixture();
		const s = createDjMixComfyService({
			journalRoot: root,
			runtime: async () => ({
				kind: 'cloud',
				baseUrl: 'https://cloud.comfy.org',
				apiKey: 'private'
			}),
			importAsset: async () => input.seed,
			fetch: async () => response({})
		});
		const c = await s.capabilities();
		expect(c.workflows[0].status).toBe('requirements_missing');
		expect(JSON.stringify(c)).not.toContain('private');
	});
	it('uploads a seed with real core/ASSET reference, stores one paid submission and imports only the registered video output', async () => {
		const { root, input } = await fixture();
		input.resolvedRecipe.bindings = { 'track.title': 'coastal terrace' };
		input.resolvedRecipe.recipe = {
			prompt: '{{track.title}}',
			negativePrompt: 'text',
			providerId: 'comfy',
			modelId: 'fixture'
		};
		input.resolvedRecipe.libraryTrackRef = {
			trackId: 'SOL-FIXTURE',
			sourceRevision: 3,
			sourceSha256: input.seed.sha256
		};
		const frozenInput = structuredClone(input);
		const journalFile = join(
			root,
			'dj-mix-comfy',
			'comfy-' +
				createHash('sha256').update('stable-operation').digest('hex').slice(0, 32) +
				'.json'
		);
		let submits = 0,
			outputCalls = 0;
		const calls: RequestInit[] = [];
		const s = createDjMixComfyService({
			journalRoot: root,
			runtime: async () => ({
				kind: 'cloud',
				baseUrl: 'https://cloud.comfy.org',
				apiKey: 'private'
			}),
			importAsset: async (source) => {
				if ('chunks' in source) {
					for await (const b of source.chunks) expect(b.length).toBeGreaterThan(0);
				}
				return { ...input.seed, kind: 'video' };
			},
			fetch: async (url, init) => {
				const path = String(url);
				calls.push(init ?? {});
				if (path.endsWith('/object_info')) return response(objectInfo());
				if (path.endsWith('/assets')) {
					const form = init!.body as FormData;
					expect([...form.keys()]).toEqual(['content_type', 'file_path', 'file']);
					return response({ id: 'asset-1' });
				}
				if (path.endsWith('/jobs')) {
					submits++;
					const graph = JSON.parse(String(init!.body)).workflow;
					const beforePost = JSON.parse(await readFile(journalFile, 'utf8'));
					expect(beforePost.provenance.input).toEqual(frozenInput);
					expect(beforePost.provenance.workflowGraph).toEqual(graph);
					expect(beforePost.provenance.compiled.digest).toBe(s.compile(frozenInput).digest);
					expect(JSON.stringify(beforePost)).not.toContain('private');

					expect(graph['2'].inputs.image).toEqual({
						__type: 'core/ASSET',
						info: { id: 'asset-1' }
					});
					expect(new Headers(init!.headers).get('Idempotency-Key')).toBeTruthy();
					return response({
						id: 'provider-1',
						urls: {
							self: '/api/v2/jobs/provider-1',
							cancel: '/api/v2/jobs/provider-1/cancel'
						}
					});
				}
				if (path.endsWith('/provider-1'))
					return response({
						status: 'succeeded',
						outputs: [
							{
								node_id: '13',
								type: 'video',
								content_type: 'video/webm',
								url: '/api/v2/assets/out/content'
							}
						]
					});
				if (path.endsWith('/content')) {
					outputCalls++;
					return new Response(new Uint8Array([1, 2, 3]), {
						headers: { 'Content-Type': 'video/webm' }
					});
				}
				throw new Error(path);
			}
		});
		const compiled = s.compile(input);
		const args = {
			operationId: 'stable-operation',
			input,
			compiledDigest: compiled.digest,
			acceptUnquotedCost: true
		};
		const job = await s.submit(args);
		expect(job.status).toBe('queued');
		expect((await s.submit(args)).id).toBe(job.id);
		expect(submits).toBe(1);
		expect(await s.list({ projectId: input.projectId })).toHaveLength(1);
		input.resolvedRecipe.prompt = 'mutated after submit';
		input.seed.sha256 = 'f'.repeat(64);

		expect((await s.poll({ jobId: job.id })).status).toBe('ready_for_review');
		await s.poll({ jobId: job.id });
		expect(outputCalls).toBe(1);
		const afterPoll = JSON.parse(await readFile(journalFile, 'utf8'));
		expect(afterPoll.provenance.input).toEqual(frozenInput);
		expect(afterPoll.provenance.compiled.prompt).toBe(frozenInput.resolvedRecipe.prompt);
		expect(afterPoll.provenance.workflowGraph['2'].inputs.image).toEqual({
			__type: 'core/ASSET',
			info: { id: 'asset-1' }
		});
		expect(afterPoll.provenance.input.seed.sha256).toBe(frozenInput.seed.sha256);
		expect(JSON.stringify(afterPoll)).not.toContain('private');
		expect('provenance' in (await s.list({ projectId: input.projectId }))[0]).toBe(false);

		expect(JSON.stringify(job)).not.toContain('private');
		expect(calls.length).toBeGreaterThan(3);
	});
	it('journals an ambiguous submit and never resubmits on retry or service recreation', async () => {
		const { root, input } = await fixture();
		let submits = 0;
		const opts = {
			journalRoot: root,
			runtime: async () => ({
				kind: 'cloud' as const,
				baseUrl: 'https://cloud.comfy.org',
				apiKey: 'private'
			}),
			importAsset: async () => input.seed,
			fetch: async (url: Parameters<typeof fetch>[0]) => {
				if (String(url).endsWith('/object_info')) return response(objectInfo());
				if (String(url).endsWith('/assets')) return response({ id: 'a' });
				submits++;
				throw new Error('network disconnected');
			}
		};
		let s = createDjMixComfyService(opts);
		const args = {
			operationId: 'unknown',
			input,
			compiledDigest: s.compile(input).digest,
			acceptUnquotedCost: true
		};
		const first = await s.submit(args);
		expect(first.status).toBe('unknown');
		s = createDjMixComfyService(opts);
		expect((await s.submit(args)).status).toBe('unknown');
		expect(submits).toBe(1);
		await expect(s.cancel({ jobId: first.id })).rejects.toThrow();
		const serialized = await readFile(join(root, 'dj-mix-comfy', first.id + '.json'), 'utf8');
		expect(serialized).not.toContain('private');
	});
	it('requires cost acknowledgement and refuses stale compile digests', async () => {
		const { root, input } = await fixture();
		const s = createDjMixComfyService({
			journalRoot: root,
			runtime: async () => undefined,
			importAsset: async () => input.seed
		});
		await expect(
			s.submit({
				operationId: 'op',
				input,
				compiledDigest: s.compile(input).digest,
				acceptUnquotedCost: false
			})
		).rejects.toThrow();
		await expect(
			s.submit({
				operationId: 'op',
				input,
				compiledDigest: 'bad',
				acceptUnquotedCost: true
			})
		).rejects.toThrow();
	});
	it('cancels only its recorded job URL and persists the state across reload', async () => {
		const { root, input } = await fixture();
		let cancels = 0;
		const s = createDjMixComfyService({
			journalRoot: root,
			runtime: async () => ({
				kind: 'cloud',
				baseUrl: 'https://cloud.comfy.org',
				apiKey: 'private'
			}),
			importAsset: async () => input.seed,
			fetch: async (url, init) => {
				const path = String(url);
				if (path.endsWith('/object_info')) return response(objectInfo());
				if (path.endsWith('/assets')) return response({ id: 'a' });
				if (path.endsWith('/jobs'))
					return response({
						id: 'provider',
						urls: {
							self: '/api/v2/jobs/provider',
							cancel: '/api/v2/jobs/provider/cancel'
						}
					});
				if (path.endsWith('/cancel')) {
					expect(init?.method).toBe('POST');
					cancels++;
					return response({ status: 'canceled' });
				}
				throw new Error('unexpected route');
			}
		});
		const job = await s.submit({
			operationId: 'cancel',
			input,
			compiledDigest: s.compile(input).digest,
			acceptUnquotedCost: true
		});
		expect((await s.cancel({ jobId: job.id })).status).toBe('canceled');
		await s.cancel({ jobId: job.id });
		expect(cancels).toBe(1);
		expect((await s.list({ projectId: input.projectId }))[0].status).toBe('canceled');
	});
	it('refuses hostile follow-up URLs and retains unknown submission custody without leaking authorization', async () => {
		const { root, input } = await fixture();
		let requests = 0;
		const s = createDjMixComfyService({
			journalRoot: root,
			runtime: async () => ({
				kind: 'cloud',
				baseUrl: 'https://cloud.comfy.org',
				apiKey: 'private'
			}),
			importAsset: async () => input.seed,
			fetch: async (url) => {
				requests++;
				expect(String(url)).toMatch(/^https:\/\/cloud\.comfy\.org\//);
				if (String(url).endsWith('/object_info')) return response(objectInfo());
				if (String(url).endsWith('/assets')) return response({ id: 'a' });
				return response({
					id: 'provider',
					urls: {
						self: 'https://evil.example/api/v2/jobs/provider',
						cancel: '/api/v2/jobs/provider/cancel'
					}
				});
			}
		});
		const job = await s.submit({
			operationId: 'hostile',
			input,
			compiledDigest: s.compile(input).digest,
			acceptUnquotedCost: true
		});
		expect(job.status).toBe('unknown');
		expect(job.error).toBe('comfy_link_refused');
		expect(requests).toBe(3);
	});
	it('accepts newly uploaded seed assets outside LoadImage picker enums while keeping fixed model enums strict', async () => {
		const { root, input } = await fixture();
		const info = objectInfo();
		(info.LoadImage as { input: { required: Record<string, unknown> } }).input.required.image = [
			['existing.png']
		];
		const s = createDjMixComfyService({
			journalRoot: root,
			runtime: async () => ({
				kind: 'cloud',
				baseUrl: 'https://cloud.comfy.org',
				apiKey: 'private'
			}),
			importAsset: async () => input.seed,
			fetch: async () => response(info)
		});
		expect((await s.capabilities()).workflows[0].status).toBe('ready');
		(
			info.CheckpointLoaderSimple as {
				input: { required: Record<string, unknown> };
			}
		).input.required.ckpt_name = [['unrelated.safetensors']];
		expect((await s.capabilities()).workflows[0].status).toBe('requirements_missing');
	});
	it('recovers the existing durable provider job over canonical HTTPS without resubmission and imports MIME-identified video', async () => {
		const { root, input } = await fixture();
		await mkdir(join(root, 'dj-mix-comfy'), { recursive: true });
		const path = join(root, 'dj-mix-comfy', 'existing-job.json');
		const journal = {
			job: {
				id: 'existing-job',
				operationId: 'keep-operation',
				projectId: input.projectId,
				revision: 2,
				trackId: input.trackId,
				compiledDigest: 'a'.repeat(64),
				status: 'unknown',
				providerJobId: 'provider-existing',
				error: 'comfy_link_refused'
			},
			baseUrl: 'https://cloud.comfy.org',
			kind: 'cloud',
			idempotencyKey: 'keep-idempotency',
			outputNodeId: '13',
			provenance: { input }
		};
		await writeFile(path, JSON.stringify(journal));
		const urls: string[] = [];
		const s = createDjMixComfyService({
			journalRoot: root,
			runtime: async () => ({
				kind: 'cloud',
				baseUrl: 'https://cloud.comfy.org',
				apiKey: 'private'
			}),
			importAsset: async () => ({ ...input.seed, kind: 'video' }),
			fetch: async (url, init) => {
				const value = String(url);
				urls.push(value);
				expect(init?.method ?? 'GET').toBe('GET');
				expect(value.startsWith('http:')).toBe(false);
				if (value.endsWith('/jobs/provider-existing'))
					return response({
						status: 'succeeded',
						outputs: [
							{
								node_id: '13',
								type: 'image',
								content_type: 'video/webm',
								url: 'http://cloud.comfy.org/api/v2/assets/asset-existing/content'
							}
						]
					});
				if (value.endsWith('/content'))
					return new Response(null, {
						status: 302,
						headers: {
							location:
								'https://storage.googleapis.com/comfy-cloud-assets/output.webm?fixture=signature'
						}
					});
				expect(value).toContain('https://storage.googleapis.com/');
				expect(new Headers(init?.headers).has('authorization')).toBe(false);
				return new Response('video-fixture', {
					headers: { 'Content-Type': 'video/webm' }
				});
			}
		});
		const job = await s.poll({ jobId: 'existing-job' });
		expect(job.status).toBe('ready_for_review');
		expect(job.providerJobId).toBe('provider-existing');
		expect(job.error).toBeUndefined();
		const saved = JSON.parse(await readFile(path, 'utf8'));
		expect(saved.provenance).toEqual(journal.provenance);
		expect(saved.idempotencyKey).toBe('keep-idempotency');
		expect(saved.selfUrl).toBe('https://cloud.comfy.org/api/v2/jobs/provider-existing');
		expect(urls).toHaveLength(3);
	});
	it('refuses malicious lookalikes, userinfo, ports and unapproved paths without making any request', async () => {
		const { root, input } = await fixture();
		await mkdir(join(root, 'dj-mix-comfy'), { recursive: true });
		let requests = 0;
		const s = createDjMixComfyService({
			journalRoot: root,
			runtime: async () => ({
				kind: 'cloud',
				baseUrl: 'https://cloud.comfy.org',
				apiKey: 'private'
			}),
			importAsset: async () => input.seed,
			fetch: async () => {
				requests++;
				throw Error('must not fetch');
			}
		});
		const links = [
			'http://cloud.comfy.org.evil.test/api/v2/jobs/id',
			'http://cloud.comfy.org:8080/api/v2/jobs/id',
			'http://cloud.comfy.org:80/api/v2/jobs/id',
			'http://user@cloud.comfy.org/api/v2/jobs/id',
			'https://cloud.comfy.org/api/v2/admin',
			'https://cloud.comfy.org/api/v2/jobs/id?redirect=evil',
			'https://cloud.comfy.org/api/v2/jobs/id#fragment'
		];
		for (let i = 0; i < links.length; i++) {
			const id = 'bad-link-' + i;
			await writeFile(
				join(root, 'dj-mix-comfy', id + '.json'),
				JSON.stringify({
					job: { id, status: 'unknown', providerJobId: 'id' },
					selfUrl: links[i],
					baseUrl: 'https://cloud.comfy.org',
					kind: 'cloud'
				})
			);
			await expect(s.poll({ jobId: id })).rejects.toMatchObject({
				code: 'comfy_link_refused'
			});
		}
		expect(requests).toBe(0);
	});
});

describe('LTX-2.5 first/last frame bridge', () => {
	it('requires two admitted images, binds endpoint identities into digest and rejects unused endpoints', async () => {
		const { root, input } = await fixture();
		const d = DEFAULT_COMFY_WORKFLOWS.find((d) => d.view.endSeedRequired)!;
		const service = createDjMixComfyService({
			journalRoot: root,
			runtime: async () => undefined,
			importAsset: async () => input.seed
		});
		const candidate = {
			...input,
			...d.view.settings,
			workflowId: d.view.id,
			workflowVersion: d.view.version,
			workflowSha256: d.view.workflowSha256,
			promptSchedule: undefined
		};
		expect(() => service.compile(candidate)).toThrow('ending image');
		const compiled = service.compile({ ...candidate, endSeed: input.seed });
		expect(compiled.endSeedSha256).toBe(input.seed.sha256);
		expect(
			service.compile({
				...candidate,
				endSeed: { ...input.seed, sha256: 'b'.repeat(64) }
			}).digest
		).not.toBe(compiled.digest);
		expect(() => service.compile({ ...input, endSeed: input.seed })).toThrow('ending image');
	});
	it('uploads both checked images, preflights guide nodes and freezes both bindings before one provider submit', async () => {
		const { root, input } = await fixture();
		const d = DEFAULT_COMFY_WORKFLOWS.find((d) => d.view.endSeedRequired)!;
		let uploads = 0,
			submits = 0;
		let graph: Record<string, any> = {};
		const service = createDjMixComfyService({
			journalRoot: root,
			registry: [d],
			runtime: async () => ({
				kind: 'cloud',
				baseUrl: 'https://cloud.comfy.org',
				apiKey: 'private'
			}),
			importAsset: async () => input.seed,
			fetch: async (url, init) => {
				if (String(url).endsWith('/api/object_info')) return response(objectInfo(d));
				if (String(url).endsWith('/api/v2/assets')) return response({ id: 'upload-' + ++uploads });
				if (String(url).endsWith('/api/v2/jobs')) {
					submits++;
					graph = JSON.parse(String(init?.body)).workflow;
					return response({
						id: 'provider-bridge',
						urls: {
							self: 'https://cloud.comfy.org/api/v2/jobs/provider-bridge'
						}
					});
				}
				throw Error('unexpected endpoint');
			}
		});
		const candidate = {
			...input,
			...d.view.settings,
			workflowId: d.view.id,
			workflowVersion: d.view.version,
			workflowSha256: d.view.workflowSha256,
			promptSchedule: undefined,
			endSeed: input.seed
		};
		const compiled = service.compile(candidate);
		await service.submit({
			input: candidate,
			compiledDigest: compiled.digest,
			operationId: 'bridge',
			acceptUnquotedCost: true
		});
		expect(uploads).toBe(2);
		expect(submits).toBe(1);
		expect(graph['2'].inputs.image.info.id).toBe('upload-1');
		expect(graph['25'].inputs.image.info.id).toBe('upload-2');
		expect(graph['13'].inputs.frame_idx).toBe(0);
		expect(graph['28'].inputs.frame_idx).toBe(-1);
		expect(graph['23'].inputs.samples).toEqual(['29', 2]);
		await service.submit({
			input: candidate,
			compiledDigest: compiled.digest,
			operationId: 'bridge',
			acceptUnquotedCost: true
		});
		expect(submits).toBe(1);
	});
});
