// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { GenerationProvenanceInput } from '../dj-mix/provenance.ts';
import type { DjMixImportedAsset, DjMixImportSource } from './dj-mix-import.ts';
import type {
	ComfyCompileInput,
	CompiledComfyJob,
	ComfyJob,
	ComfyWorkflowCatalog
} from '../dj-mix/comfy.ts';
import {
	COMFY_COMPUTE_COST,
	DEFAULT_COMFY_WORKFLOWS,
	comfyHash,
	type ComfyGraph,
	type ComfyWorkflowDefinition
} from './dj-mix-comfy-registry.ts';
export interface ComfyRuntimeConfig {
	kind: 'cloud' | 'deployment' | 'local_proxy';
	baseUrl: string;
	apiKey?: string;
	objectInfoUrl?: string;
}
export class DjMixComfyError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly status = 400
	) {
		super(message);
		this.name = 'DjMixComfyError';
	}
}
interface Options {
	journalRoot: string;
	runtime(): Promise<ComfyRuntimeConfig | undefined>;
	importAsset(source: DjMixImportSource): Promise<DjMixImportedAsset>;
	recordGenerationProvenance?(input: GenerationProvenanceInput): Promise<DjMixImportedAsset>;
	registry?: readonly ComfyWorkflowDefinition[];
	fetch?: typeof fetch;
}
interface Journal {
	job: ComfyJob;
	baseUrl: string;
	kind: ComfyRuntimeConfig['kind'];
	selfUrl?: string;
	cancelUrl?: string;
	idempotencyKey: string;
	outputNodeId: string;
	provenance?: {
		compiled: CompiledComfyJob;
		input: ComfyCompileInput;
		workflowGraph: ComfyGraph;
	};
}
const TOKEN = /^[a-zA-Z0-9_-]{1,128}$/;
function fail(code: string, message: string, status = 400): never {
	throw new DjMixComfyError(code, message, status);
}
function validatedRuntime(c: ComfyRuntimeConfig): ComfyRuntimeConfig {
	const u = new URL(c.baseUrl);
	if (u.username || u.password || u.search || u.hash || u.pathname !== '/')
		fail('comfy_runtime_invalid', 'Runtime must be a plain approved origin.');
	if (c.kind === 'cloud' && u.origin !== 'https://cloud.comfy.org')
		fail('comfy_runtime_invalid', 'Comfy Cloud origin must be cloud.comfy.org.');
	if (
		c.kind === 'deployment' &&
		(u.protocol !== 'https:' || !u.hostname.endsWith('.run.comfy.app'))
	)
		fail('comfy_runtime_invalid', 'Deployment must use the official Comfy deployment domain.');
	if (
		c.kind === 'local_proxy' &&
		(u.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname))
	)
		fail('comfy_runtime_invalid', 'Local proxy must be loopback HTTP.');
	if (c.kind !== 'local_proxy' && !c.apiKey)
		fail('comfy_credential_missing', 'Configure the server Comfy API key.', 409);
	return { ...c, baseUrl: u.origin };
}
function follow(link: unknown, c: ComfyRuntimeConfig): string {
	if (typeof link !== 'string')
		fail('comfy_response_invalid', 'Runtime response omitted a required follow-up link.', 502);
	const u = new URL(link, new URL(c.baseUrl).origin);
	// Cloud's proxy currently advertises HTTP links. Upgrade only its exact official origin;
	// authenticated requests still use HTTPS and never follow an insecure hop.
	if (
		c.kind === 'cloud' &&
		c.baseUrl === 'https://cloud.comfy.org' &&
		/^http:\/\/cloud\.comfy\.org\//.test(link) &&
		u.origin === 'http://cloud.comfy.org'
	)
		u.protocol = 'https:';
	if (
		u.origin !== new URL(c.baseUrl).origin ||
		u.username ||
		u.password ||
		u.port ||
		u.search ||
		u.hash ||
		!/^\/api\/v2\/(?:jobs\/[a-zA-Z0-9_-]+(?:\/cancel)?|assets\/[a-zA-Z0-9_-]+\/content)$/.test(
			u.pathname
		)
	)
		fail('comfy_link_refused', 'Runtime returned an untrusted follow-up link.', 502);
	return u.href;
}
function schedule(input: ComfyCompileInput): string {
	const cues = input.promptSchedule?.length
		? input.promptSchedule
		: [{ seconds: 0, prompt: input.resolvedRecipe.prompt }];
	const frames = new Map<number, string>();
	for (const cue of cues) {
		if (!Number.isFinite(cue.seconds) || cue.seconds < 0 || !cue.prompt.trim())
			fail('comfy_schedule_invalid', 'Prompt cues need a nonnegative time and nonempty prompt.');
		const f = Math.round(cue.seconds * input.fps);
		if (f >= input.frames) fail('comfy_schedule_invalid', 'A prompt cue is outside this clip.');
		if (frames.has(f)) fail('comfy_schedule_invalid', 'Two prompt cues map to the same frame.');
		frames.set(f, cue.prompt);
	}
	if (!frames.has(0)) frames.set(0, input.resolvedRecipe.prompt);
	return [...frames]
		.sort(([a], [b]) => a - b)
		.map(([f, p]) => `${f} = ${JSON.stringify(p)}`)
		.join(',\n');
}
export function createDjMixComfyService(options: Options) {
	const request = options.fetch ?? fetch,
		registry = options.registry ?? DEFAULT_COMFY_WORKFLOWS;
	const root = join(options.journalRoot, 'dj-mix-comfy');
	const file = (id: string) => {
		if (!TOKEN.test(id)) fail('comfy_job_id_invalid', 'Invalid Comfy job ID.');
		return join(root, id + '.json');
	};
	async function save(j: Journal) {
		await mkdir(root, { recursive: true, mode: 0o700 });
		const dest = file(j.job.id),
			tmp = dest + '.' + randomUUID() + '.tmp';
		const h = await open(tmp, 'wx', 0o600);
		try {
			await h.writeFile(JSON.stringify(j));
			await h.sync();
		} finally {
			await h.close();
		}
		await rename(tmp, dest);
	}
	async function load(id: string): Promise<Journal> {
		try {
			return JSON.parse(await readFile(file(id), 'utf8'));
		} catch (e) {
			if (e instanceof DjMixComfyError) throw e;
			return fail('comfy_job_missing', 'Comfy job was not found.', 404);
		}
	}
	async function locked<T>(id: string, fn: () => Promise<T>): Promise<T> {
		await mkdir(root, { recursive: true, mode: 0o700 });
		const path = file(id) + '.lock';
		let h;
		try {
			h = await open(path, 'wx', 0o600);
		} catch {
			fail('comfy_job_busy', 'This operation is already active or needs crash recovery.', 409);
		}
		try {
			return await fn();
		} finally {
			await h.close();
			await unlink(path);
		}
	}
	async function config() {
		const c = await options.runtime();
		if (!c) fail('comfy_not_configured', 'Configure a Comfy runtime first.', 409);
		return validatedRuntime(c);
	}
	async function json(
		url: string,
		c: ComfyRuntimeConfig,
		init: RequestInit = {},
		v1 = false
	): Promise<Record<string, unknown>> {
		const headers = new Headers(init.headers);
		if (c.apiKey)
			headers.set(v1 ? 'X-API-Key' : 'Authorization', v1 ? c.apiKey : 'Bearer ' + c.apiKey);
		let r: Response;
		try {
			r = await request(url, {
				...init,
				headers,
				redirect: 'error',
				signal: AbortSignal.timeout(30_000)
			});
		} catch {
			fail(
				'comfy_transport_unknown',
				'Comfy request outcome could not be verified; no automatic retry.',
				502
			);
		}
		if (!r.ok)
			fail(
				'comfy_http_' + r.status,
				`Comfy returned HTTP ${r.status}.`,
				r.status === 401 ? 401 : 502
			);
		const text = await r.text();
		if (text.length > 12 * 1024 * 1024)
			fail('comfy_response_too_large', 'Comfy metadata exceeded its limit.', 502);
		let value;
		try {
			value = JSON.parse(text);
		} catch {
			fail('comfy_response_invalid', 'Comfy returned invalid JSON.', 502);
		}
		return value;
	}
	function definition(input: {
		workflowId: string;
		workflowVersion: string;
		workflowSha256: string;
	}) {
		const d = registry.find((x) => x.view.id === input.workflowId);
		if (
			!d ||
			d.view.version !== input.workflowVersion ||
			d.view.workflowSha256 !== input.workflowSha256 ||
			comfyHash(d.graph) !== input.workflowSha256
		)
			fail(
				'comfy_workflow_revision_conflict',
				'Registered workflow changed; refresh and compile again.',
				409
			);
		return d;
	}
	function compile(input: ComfyCompileInput): CompiledComfyJob {
		const d = definition(input),
			l = d.view.limits;
		if (
			!TOKEN.test(input.projectId) ||
			!input.trackId ||
			!Number.isInteger(input.revision) ||
			input.revision < 0
		)
			fail('comfy_snapshot_invalid', 'A saved project revision and track are required.');
		if (input.seed.kind !== 'image' || !/^[a-f0-9]{64}$/.test(input.seed.sha256))
			fail('comfy_seed_invalid', 'Choose an admitted seed image.');
		if (d.view.endSeedRequired && !input.endSeed)
			fail('comfy_end_seed_required', 'Choose an admitted ending image for this workflow.');
		if (
			input.endSeed &&
			(!d.view.endSeedRequired ||
				input.endSeed.kind !== 'image' ||
				!/^[a-f0-9]{64}$/.test(input.endSeed.sha256))
		)
			fail('comfy_end_seed_invalid', 'This workflow requires a supported admitted ending image.');
		for (const [name, n, max, min] of [
			['frames', input.frames, l.maxFrames, l.minFrames],
			['fps', input.fps, l.fps, 1],
			['width', input.width, l.width, 64],
			['height', input.height, l.height, 64]
		] as const)
			if (!Number.isInteger(n) || n < min || n > max)
				fail('comfy_settings_invalid', `${name} is outside this workflow's limits.`);
		const dimensionMultiple = l.dimensionMultiple ?? 8;
		if (input.width % dimensionMultiple || input.height % dimensionMultiple)
			fail('comfy_settings_invalid', `Dimensions must be multiples of ${dimensionMultiple}.`);
		if (
			(l.frameMultiple && (input.frames - (l.frameOffset ?? 0)) % l.frameMultiple) ||
			(l.fpsOptions && !l.fpsOptions.includes(input.fps))
		)
			fail('comfy_settings_invalid', 'Frame count or frame rate is unsupported by this workflow.');
		if (
			d.view.kind === 'image_to_video' &&
			input.promptSchedule?.some(
				(cue) => cue.seconds !== 0 || cue.prompt !== input.resolvedRecipe.prompt
			)
		)
			fail(
				'comfy_schedule_unsupported',
				'This image-to-video workflow uses one narrative prompt; timed prompt cues are unsupported.'
			);
		if (!input.resolvedRecipe.prompt?.trim() || input.resolvedRecipe.prompt.length > 16000)
			fail('comfy_prompt_invalid', 'Resolve a nonempty track visual recipe first.');
		if (
			input.seedNumber !== undefined &&
			(!Number.isSafeInteger(input.seedNumber) || input.seedNumber < 0)
		)
			fail('comfy_settings_invalid', 'Seed must be a nonnegative safe integer.');
		const promptSchedule = schedule(input),
			digest = comfyHash({
				...input,
				seed: {
					id: input.seed.id,
					sha256: input.seed.sha256,
					byteLength: input.seed.byteLength
				},
				...(input.endSeed
					? {
							endSeed: {
								id: input.endSeed.id,
								sha256: input.endSeed.sha256,
								byteLength: input.endSeed.byteLength
							}
						}
					: {}),
				promptSchedule
			});
		return {
			id: 'compile-' + digest.slice(0, 32),
			digest,
			prompt: input.resolvedRecipe.prompt,
			negativePrompt: input.resolvedRecipe.negativePrompt ?? '',
			workflowId: input.workflowId,
			workflowVersion: input.workflowVersion,
			workflowSha256: input.workflowSha256,
			projectId: input.projectId,
			revision: input.revision,
			trackId: input.trackId,
			seedAssetId: input.seed.id,
			seedSha256: input.seed.sha256,
			...(input.context ? { context: structuredClone(input.context) } : {}),
			...(input.endSeed
				? {
						endSeedAssetId: input.endSeed.id,
						endSeedSha256: input.endSeed.sha256
					}
				: {}),
			promptSchedule,
			frames: input.frames,
			fps: input.fps,
			width: input.width,
			height: input.height,
			cost: COMFY_COMPUTE_COST
		};
	}
	async function capabilities(): Promise<ComfyWorkflowCatalog> {
		let c: ComfyRuntimeConfig | undefined;
		let info: Record<string, unknown> | undefined,
			reason = 'comfy_not_configured';
		try {
			const raw = await options.runtime();
			if (raw) {
				c = validatedRuntime(raw);
				const url =
					c.objectInfoUrl ??
					(c.kind === 'cloud' ? c.baseUrl + '/api/object_info' : c.baseUrl + '/object_info');
				const u = new URL(url);
				if (
					u.origin !== c.baseUrl &&
					!(c.kind === 'local_proxy' && ['127.0.0.1', 'localhost'].includes(u.hostname))
				)
					fail('comfy_preflight_url_refused', 'Untrusted node schema origin.');
				info = await json(url, c, {}, c.kind === 'cloud');
				reason = 'comfy_runtime_schema_available';
			}
		} catch (e) {
			reason = e instanceof DjMixComfyError ? e.code : 'comfy_preflight_failed';
		}
		return {
			ok: true,
			runtime: {
				configured: !!c,
				kind: c?.kind ?? null,
				reachable: !!info,
				reason
			},
			workflows: registry.map((d) => {
				const missing: string[] = [];
				if (info) {
					for (const node of Object.values(d.graph)) {
						const schema = info[node.class_type] as
							| {
									input?: {
										required?: Record<string, unknown>;
										optional?: Record<string, unknown>;
									};
							  }
							| undefined;
						if (!schema) {
							missing.push(node.class_type);
							continue;
						}
						const fields = {
							...schema.input?.required,
							...schema.input?.optional
						};
						for (const k of Object.keys(schema.input?.required ?? {}))
							if (!(k in node.inputs)) missing.push(node.class_type + '.' + k + ' required');
						for (const [k, value] of Object.entries(node.inputs)) {
							if (!(k in fields)) missing.push(node.class_type + '.' + k);
							const spec = fields[k];
							const isUploadedSeed = [d.bindings.seedImage, d.bindings.endSeedImage].some(
								(binding) => binding && node === d.graph[binding.nodeId] && k === binding.input
							);
							if (
								!isUploadedSeed &&
								!Array.isArray(value) &&
								Array.isArray(spec) &&
								Array.isArray(spec[0]) &&
								!spec[0].includes(value)
							)
								missing.push(node.class_type + '.' + k + ' enum');
						}
					}
					for (const m of d.modelBindings) {
						const n = d.graph[m.nodeId];
						const schema = info[n.class_type] as
							{ input?: { required?: Record<string, unknown> } } | undefined;
						const spec = schema?.input?.required?.[m.input];
						if (!Array.isArray(spec) || !Array.isArray(spec[0]) || !spec[0].includes(m.model))
							missing.push(m.model);
					}
				}
				return {
					...d.view,
					status: !info ? 'unverified' : missing.length ? 'requirements_missing' : 'ready',
					reason: !info
						? reason
						: missing.length
							? 'Missing runtime nodes/models/inputs: ' + [...new Set(missing)].join(', ')
							: 'Registered node inputs and model names verified; first render quality remains unverified.'
				};
			})
		};
	}
	async function submit(args: {
		operationId: string;
		input: ComfyCompileInput;
		compiledDigest: string;
		acceptUnquotedCost: boolean;
	}): Promise<ComfyJob> {
		if (!TOKEN.test(args.operationId))
			fail('comfy_operation_invalid', 'Use a stable operation ID.');
		const input = structuredClone(args.input);
		const compiled = compile(input);
		if (compiled.digest !== args.compiledDigest)
			fail('comfy_compile_conflict', 'The project or compiled workflow changed.', 409);
		if (!args.acceptUnquotedCost)
			fail(
				'comfy_compute_ack_required',
				'Acknowledge that compute cost is unquoted before submission.',
				409
			);
		const id = 'comfy-' + createHash('sha256').update(args.operationId).digest('hex').slice(0, 32);
		return locked(id, async () => {
			try {
				const prior = await load(id);
				if (prior.job.compiledDigest !== compiled.digest)
					fail(
						'comfy_operation_conflict',
						'Operation ID already belongs to different inputs.',
						409
					);
				return prior.job;
			} catch (e) {
				if (!(e instanceof DjMixComfyError) || e.code !== 'comfy_job_missing') throw e;
			}
			const c = await config(),
				catalog = await capabilities();
			if (catalog.workflows.find((w) => w.id === compiled.workflowId)?.status !== 'ready')
				fail('comfy_workflow_not_ready', 'Runtime node/model preflight is not ready.', 409);
			const d = definition(input);
			const seeds = [input.seed, ...(input.endSeed ? [input.endSeed] : [])];
			// Validate both images before any upload, and rehash each immediately before upload.
			const mediaTypes: Record<string, string> = {
				png: 'image/png',
				jpg: 'image/jpeg',
				jpeg: 'image/jpeg',
				webp: 'image/webp'
			};
			for (const seed of seeds) {
				const bytes = await readFile(seed.filePath),
					extension = seed.filePath.toLowerCase().split('.').pop();
				if (
					bytes.length !== seed.byteLength ||
					createHash('sha256').update(bytes).digest('hex') !== seed.sha256
				)
					fail('comfy_seed_changed', 'Seed bytes changed after admission.', 409);
				if (bytes.length > 20 * 1024 * 1024)
					fail('comfy_seed_too_large', 'Seed must be at most 20 MiB.');
				if (!extension || !mediaTypes[extension])
					fail('comfy_seed_type_refused', 'Choose an admitted PNG, JPEG, or WebP seed.');
			}
			async function uploadSeed(seed: DjMixImportedAsset) {
				const bytes = await readFile(seed.filePath),
					extension = seed.filePath.toLowerCase().split('.').pop()!;
				if (
					bytes.length !== seed.byteLength ||
					createHash('sha256').update(bytes).digest('hex') !== seed.sha256
				)
					fail('comfy_seed_changed', 'Seed bytes changed after admission.', 409);
				const form = new FormData();
				form.set('content_type', mediaTypes[extension]);
				form.set('file_path', 'AIMVS/' + seed.sha256 + '.' + extension);
				form.set('file', new Blob([bytes]), seed.sha256 + '.' + extension);
				const asset = await json(c.baseUrl + '/api/v2/assets', c, {
					method: 'POST',
					body: form
				});
				if (typeof asset.id !== 'string')
					fail('comfy_asset_response_invalid', 'Runtime did not return an uploaded asset ID.', 502);
				return { __type: 'core/ASSET', info: { id: asset.id } };
			}
			const uploadedSeed = await uploadSeed(input.seed);
			const uploadedEndSeed = input.endSeed ? await uploadSeed(input.endSeed) : undefined;
			const graph: ComfyGraph = structuredClone(d.graph);
			const values: Record<string, unknown> = {
				seedImage: uploadedSeed,
				...(uploadedEndSeed ? { endSeedImage: uploadedEndSeed } : {}),
				width: compiled.width,
				height: compiled.height,
				frames: compiled.frames,
				fps: compiled.fps,
				promptSchedule: compiled.promptSchedule,
				prompt: compiled.prompt,
				negativePrompt: compiled.negativePrompt,
				seedNumber: input.seedNumber ?? 17421
			};
			for (const [k, b] of Object.entries(d.bindings)) graph[b.nodeId].inputs[b.input] = values[k];
			const j: Journal = {
				job: {
					id,
					operationId: args.operationId,
					projectId: compiled.projectId,
					revision: compiled.revision,
					trackId: compiled.trackId,
					compiledDigest: compiled.digest,
					status: 'submitting',
					...(compiled.context ? { context: structuredClone(compiled.context) } : {}),
					cost: COMFY_COMPUTE_COST
				},
				baseUrl: c.baseUrl,
				kind: c.kind,
				idempotencyKey: randomUUID(),
				outputNodeId: d.outputNodeId,
				provenance: structuredClone({ compiled, input, workflowGraph: graph })
			};
			await save(j);
			try {
				const result = await json(c.baseUrl + '/api/v2/jobs', c, {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						'Idempotency-Key': j.idempotencyKey
					},
					body: JSON.stringify({ workflow: graph })
				});
				if (typeof result.id !== 'string' || !result.urls || typeof result.urls !== 'object')
					fail(
						'comfy_job_response_invalid',
						'Submission response did not identify a durable job.',
						502
					);
				const urls = result.urls as Record<string, unknown>;
				j.job.providerJobId = result.id;
				j.selfUrl = follow(urls.self, c);
				j.cancelUrl = follow(urls.cancel, c);
				j.job.status = 'queued';
				await save(j);
				return j.job;
			} catch (e) {
				j.job.status = 'unknown';
				j.job.error = e instanceof DjMixComfyError ? e.code : 'comfy_submit_unknown';
				await save(j);
				return j.job;
			}
		});
	}
	async function poll({ jobId }: { jobId: string }): Promise<ComfyJob> {
		return locked(jobId, async () => {
			const j = await load(jobId);
			if (
				['ready_for_review', 'failed', 'canceled', 'expired'].includes(j.job.status) ||
				(!j.selfUrl && !j.job.providerJobId)
			)
				return j.job;
			const c = await config();
			if (c.baseUrl !== j.baseUrl || c.kind !== j.kind)
				fail('comfy_runtime_changed', 'Restore the runtime that owns this job.', 409);
			if (!j.selfUrl && j.job.providerJobId) {
				if (!TOKEN.test(j.job.providerJobId))
					fail('comfy_provider_job_id_invalid', 'Recorded provider job ID is invalid.', 409);
				const path = '/api/v2/jobs/' + encodeURIComponent(j.job.providerJobId);
				j.selfUrl = follow(path, c);
				j.cancelUrl = follow(path + '/cancel', c);
				await save(j);
			}
			const r = await json(follow(j.selfUrl, c), c),
				statuses = ['queued', 'running', 'canceling', 'canceled', 'failed', 'expired'];
			if (typeof r.status !== 'string') fail('comfy_response_invalid', 'Missing job state.', 502);
			if (r.status === 'succeeded') {
				const outputs = Array.isArray(r.outputs) ? r.outputs : [];
				const out = outputs.find(
					(x) =>
						x &&
						typeof x === 'object' &&
						x.node_id === j.outputNodeId &&
						(x.type === 'video' ||
							['video/webm', 'video/mp4'].includes(String(x.content_type).split(';')[0]))
				) as { url?: string; id?: string; name?: string; content_type?: string } | undefined;
				if (!out)
					fail(
						'comfy_output_missing',
						'Succeeded workflow returned no video from the registered output node.',
						502
					);
				const source = follow(out.url, c);
				const headers: Record<string, string> = {};
				if (c.apiKey) headers.Authorization = 'Bearer ' + c.apiKey;
				let response = await request(source, {
					headers,
					redirect: 'manual',
					signal: AbortSignal.timeout(30_000)
				});
				if (response.status === 302 || response.status === 307) {
					const location = response.headers.get('location');
					if (!location) fail('comfy_output_redirect_invalid', 'Output redirect is missing.', 502);
					const url = new URL(location);
					if (
						url.protocol !== 'https:' ||
						url.username ||
						url.password ||
						!['storage.googleapis.com', 'comfy-cloud-storage.s3.amazonaws.com'].includes(
							url.hostname
						)
					)
						fail(
							'comfy_output_redirect_refused',
							'Output storage host needs explicit approval.',
							502
						);
					response = await request(url, {
						redirect: 'error',
						signal: AbortSignal.timeout(60_000)
					});
				}
				if (!response.ok || !response.body)
					fail('comfy_output_download_failed', 'Generated output could not be downloaded.', 502);
				const max = 256 * 1024 * 1024;
				if (Number(response.headers.get('content-length') ?? 0) > max)
					fail('comfy_output_too_large', 'Generated output exceeds 256 MiB.', 502);
				const kind = (out.content_type ?? response.headers.get('content-type') ?? '').split(';')[0];
				if (!['video/webm', 'video/mp4'].includes(kind))
					fail('comfy_output_type_refused', 'Expected a WebM or MP4 video.', 502);
				async function* chunks() {
					let n = 0;
					for await (const b of response.body as unknown as AsyncIterable<Uint8Array>) {
						n += b.length;
						if (n > max) fail('comfy_output_too_large', 'Generated output exceeds 256 MiB.', 502);
						yield b;
					}
				}
				j.job.asset = await options.importAsset({
					fileName: 'comfy-' + j.job.id + (kind === 'video/webm' ? '.webm' : '.mp4'),
					chunks: chunks()
				});
				if (options.recordGenerationProvenance && j.provenance) {
					const { compiled } = j.provenance;
					j.job.asset = await options.recordGenerationProvenance({
						assetId: j.job.asset.id,
						jobId: j.job.id,
						providerJobId: j.job.providerJobId,
						projectId: j.job.projectId,
						revision: j.job.revision,
						trackId: j.job.trackId,
						compiledDigest: j.job.compiledDigest,
						workflowId: compiled.workflowId,
						workflowVersion: compiled.workflowVersion,
						workflowSha256: compiled.workflowSha256,
						context: j.provenance
					});
				}
				j.job.status = 'ready_for_review';
				delete j.job.error;
			} else if (statuses.includes(r.status)) {
				j.job.status = r.status as ComfyJob['status'];
				if (r.status === 'failed') j.job.error = 'comfy_execution_failed';
				else delete j.job.error;
			} else fail('comfy_status_unknown', 'Runtime returned an unknown state.', 502);
			if (
				r.progress &&
				typeof r.progress === 'object' &&
				typeof (r.progress as { value?: number }).value === 'number'
			)
				j.job.progress = (r.progress as { value: number }).value;
			await save(j);
			return j.job;
		});
	}
	async function cancel({ jobId }: { jobId: string }): Promise<ComfyJob> {
		return locked(jobId, async () => {
			const j = await load(jobId);
			if (['ready_for_review', 'failed', 'canceled', 'expired'].includes(j.job.status))
				return j.job;
			if (!j.cancelUrl)
				fail(
					'comfy_job_unknown',
					'No provider job ID was recorded; manual recovery is required.',
					409
				);
			const c = await config();
			if (c.baseUrl !== j.baseUrl)
				fail('comfy_runtime_changed', 'Restore the runtime that owns this job.', 409);
			const r = await json(follow(j.cancelUrl, c), c, { method: 'POST' });
			j.job.status = r.status === 'canceled' ? 'canceled' : 'canceling';
			await save(j);
			return j.job;
		});
	}
	async function list({ projectId }: { projectId: string }): Promise<ComfyJob[]> {
		if (!TOKEN.test(projectId)) fail('comfy_project_invalid', 'Invalid project ID.');
		let names: string[];
		try {
			names = await readdir(root);
		} catch {
			return [];
		}
		const jobs: ComfyJob[] = [];
		for (const name of names.filter((n) => /^comfy-[a-f0-9]{32}\.json$/.test(n))) {
			const j = await load(name.slice(0, -5));
			if (j.job.projectId === projectId) jobs.push(j.job);
		}
		return jobs;
	}
	return { capabilities, compile, submit, poll, cancel, list };
}
