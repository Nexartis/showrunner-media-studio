// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Generated-fill port for DJ Sets assembly.

 * A gap in an exact-duration compilation is closed by a GENERATED clip, not by
 * silently looping the previous music video. The loop path still exists, but
 * only when the operator explicitly asks for it.
 *
 * The Comfy driver speaks the documented Comfy HTTP API: submit a workflow
 * graph to `/prompt`, poll `/history/<id>`, download the produced file from
 * `/view`. The workflow is operator-supplied JSON with `${frames}`, `${fps}`,
 * `${width}`, `${height}`, `${seed}` and `${prompt}` placeholders, so this
 * module never hardcodes one house graph.
 */

export const COMFY_FILL_BASE_URL_ENV = 'MEDIA_STUDIO_COMFY_BASE_URL';
export const COMFY_FILL_WORKFLOW_ENV = 'MEDIA_STUDIO_COMFY_FILL_WORKFLOW';
export const COMFY_FILL_TIMEOUT_ENV = 'MEDIA_STUDIO_COMFY_FILL_TIMEOUT_MS';
export const COMFY_FILL_POLL_ENV = 'MEDIA_STUDIO_COMFY_FILL_POLL_MS';

export type DjSetsFillErrorCode =
	| 'dj_sets_fill_generator_unconfigured'
	| 'dj_sets_fill_workflow_invalid'
	| 'dj_sets_fill_generation_failed'
	| 'dj_sets_fill_generation_timeout';

export class DjSetsFillError extends Error {
	readonly code: DjSetsFillErrorCode;

	constructor(code: DjSetsFillErrorCode, message: string) {
		super(`${message} (${code})`);
		this.name = 'DjSetsFillError';
		this.code = code;
	}
}

export interface FillJobRequest {
	jobIndex: number;
	frameCount: number;
	fps: number;
	width: number;
	height: number;
	prompt?: string;
}

export interface GeneratedFill {
	path: string;
	jobId: string;
	provider: 'comfy' | 'loop';
}

export interface FillPort {
	readonly provider: 'comfy' | 'loop';
	generate(request: FillJobRequest): Promise<GeneratedFill>;
}

export interface ComfyFillOptions {
	baseUrl: string;
	workflow: unknown;
	outputDir: string;
	fetchImpl?: typeof fetch;
	timeoutMs?: number;
	pollMs?: number;
	sleep?: (ms: number) => Promise<void>;
}

function substitute(value: unknown, vars: Record<string, string | number>): unknown {
	if (typeof value === 'string') {
		const exact = /^\$\{([a-zA-Z0-9_]+)\}$/u.exec(value);
		if (exact && vars[exact[1]] !== undefined) return vars[exact[1]];
		return value.replace(/\$\{([a-zA-Z0-9_]+)\}/gu, (_, key: string) =>
			vars[key] === undefined ? '' : String(vars[key])
		);
	}
	if (Array.isArray(value)) return value.map((entry) => substitute(entry, vars));
	if (value && typeof value === 'object')
		return Object.fromEntries(
			Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
				key,
				substitute(entry, vars)
			])
		);
	return value;
}

function normalizeBase(baseUrl: string): string {
	let url: URL;
	try {
		url = new URL(baseUrl);
	} catch {
		throw new DjSetsFillError(
			'dj_sets_fill_generator_unconfigured',
			`${COMFY_FILL_BASE_URL_ENV} must be an absolute URL`
		);
	}
	return url.toString().replace(/\/+$/u, '');
}

function extensionOf(filename: string): string {
	const match = /\.([a-zA-Z0-9]{2,5})$/u.exec(filename);
	return match ? `.${match[1].toLowerCase()}` : '.mp4';
}

interface ComfyOutputFile {
	filename: string;
	subfolder?: string;
	type?: string;
}

function findOutputFile(historyEntry: unknown): ComfyOutputFile | null {
	if (!historyEntry || typeof historyEntry !== 'object') return null;
	const outputs = (historyEntry as { outputs?: unknown }).outputs;
	if (!outputs || typeof outputs !== 'object') return null;
	const candidates: ComfyOutputFile[] = [];
	for (const node of Object.values(outputs as Record<string, unknown>)) {
		if (!node || typeof node !== 'object') continue;
		for (const value of Object.values(node as Record<string, unknown>)) {
			if (!Array.isArray(value)) continue;
			for (const item of value) {
				if (
					item &&
					typeof item === 'object' &&
					typeof (item as ComfyOutputFile).filename === 'string'
				)
					candidates.push(item as ComfyOutputFile);
			}
		}
	}
	const preferred = candidates.find((candidate) =>
		/\.(mp4|webm|webp|gif|mov)$/iu.test(candidate.filename)
	);
	return preferred ?? candidates[0] ?? null;
}

function historyFailed(entry: unknown): boolean {
	if (!entry || typeof entry !== 'object') return false;
	const status = (entry as { status?: { status_str?: string; completed?: boolean } }).status;
	return status?.status_str === 'error';
}

/**
 * Create the Comfy fill driver. Construction validates the workflow shape so a
 * broken template refuses before a single job is submitted.
 */
export function createComfyFillPort(options: ComfyFillOptions): FillPort {
	const base = normalizeBase(options.baseUrl);
	if (!options.workflow || typeof options.workflow !== 'object' || Array.isArray(options.workflow))
		throw new DjSetsFillError(
			'dj_sets_fill_workflow_invalid',
			'The Comfy fill workflow must be a JSON object (the API-format prompt graph)'
		);
	const timeoutMs = options.timeoutMs ?? 900_000;
	const pollMs = options.pollMs ?? 1_500;
	const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
	const fetchImpl: typeof fetch | null =
		options.fetchImpl ??
		(typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
	if (!fetchImpl)
		throw new DjSetsFillError(
			'dj_sets_fill_generator_unconfigured',
			'No fetch implementation is available for the Comfy fill port'
		);

	return {
		provider: 'comfy',
		async generate(request: FillJobRequest): Promise<GeneratedFill> {
			const seed = Number.parseInt(
				createHash('sha256').update(`${request.jobIndex}:${request.frameCount}`).digest('hex').slice(0, 8),
				16
			);
			const graph = substitute(options.workflow, {
				frames: request.frameCount,
				fps: request.fps,
				width: request.width,
				height: request.height,
				seed,
				prompt: request.prompt ?? ''
			}) as Record<string, unknown>;
			let promptId: string;
			try {
				const response = await fetchImpl(`${base}/prompt`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ prompt: graph, client_id: 'media-studio-dj-sets-fill' })
				});
				if (!response.ok)
					throw new DjSetsFillError(
						'dj_sets_fill_generation_failed',
						`Comfy /prompt failed with HTTP ${response.status}`
					);
				const body = (await response.json()) as { prompt_id?: unknown };
				if (typeof body.prompt_id !== 'string' || !body.prompt_id)
					throw new DjSetsFillError(
						'dj_sets_fill_generation_failed',
						'Comfy /prompt did not return a prompt_id'
					);
				promptId = body.prompt_id;
			} catch (error) {
				if (error instanceof DjSetsFillError) throw error;
				throw new DjSetsFillError(
					'dj_sets_fill_generation_failed',
					`Comfy submit failed: ${error instanceof Error ? error.message : String(error)}`
				);
			}

			const started = Date.now();
			let file: ComfyOutputFile | null = null;
			while (Date.now() - started <= timeoutMs) {
				const response = await fetchImpl(`${base}/history/${encodeURIComponent(promptId)}`);
				if (!response.ok)
					throw new DjSetsFillError(
						'dj_sets_fill_generation_failed',
						`Comfy /history failed with HTTP ${response.status}`
					);
				const history = (await response.json()) as Record<string, unknown>;
				const entry = history[promptId];
				if (entry && historyFailed(entry))
					throw new DjSetsFillError(
						'dj_sets_fill_generation_failed',
						`Comfy job ${promptId} reported an error`
					);
				file = findOutputFile(entry);
				if (file) break;
				await sleep(pollMs);
			}
			if (!file)
				throw new DjSetsFillError(
					'dj_sets_fill_generation_timeout',
					`Comfy job ${promptId} produced no output within ${timeoutMs} ms`
				);

			const query = new URLSearchParams({
				filename: file.filename,
				...(file.subfolder ? { subfolder: file.subfolder } : {}),
				...(file.type ? { type: file.type } : {})
			});
			const download = await fetchImpl(`${base}/view?${query.toString()}`);
			if (!download.ok)
				throw new DjSetsFillError(
					'dj_sets_fill_generation_failed',
					`Comfy /view failed with HTTP ${download.status}`
				);
			await mkdir(options.outputDir, { recursive: true, mode: 0o700 });
			const path = join(
				options.outputDir,
				`fill-${String(request.jobIndex).padStart(3, '0')}-${promptId}${extensionOf(file.filename)}`
			);
			const temp = `${path}.tmp`;
			await writeFile(temp, Buffer.from(await download.arrayBuffer()), { mode: 0o600 });
			await rename(temp, path);
			return { path, jobId: promptId, provider: 'comfy' };
		}
	};
}

/** Explicit operator choice: repeat the last placed clip to close a gap. */
export function createLoopFillPort(sourcePath: string): FillPort {
	return {
		provider: 'loop',
		async generate(): Promise<GeneratedFill> {
			return { path: sourcePath, jobId: 'loop', provider: 'loop' };
		}
	};
}

/** Load the workflow JSON from disk and build the driver, or explain why not. */
export async function resolveComfyFillPort(input: {
	env: Readonly<Record<string, string | undefined>>;
	outputDir: string;
	fetchImpl?: typeof fetch;
}): Promise<FillPort | null> {
	const baseUrl = input.env[COMFY_FILL_BASE_URL_ENV];
	const workflowPath = input.env[COMFY_FILL_WORKFLOW_ENV];
	if (!baseUrl || !baseUrl.trim() || !workflowPath || !workflowPath.trim()) return null;
	let workflow: unknown;
	try {
		workflow = JSON.parse(await readFile(workflowPath, 'utf8'));
	} catch (error) {
		throw new DjSetsFillError(
			'dj_sets_fill_workflow_invalid',
			`Could not read the Comfy fill workflow: ${error instanceof Error ? error.message : String(error)}`
		);
	}
	const timeoutRaw = Number(input.env[COMFY_FILL_TIMEOUT_ENV]);
	const pollRaw = Number(input.env[COMFY_FILL_POLL_ENV]);
	return createComfyFillPort({
		baseUrl,
		workflow,
		outputDir: input.outputDir,
		...(Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? { timeoutMs: timeoutRaw } : {}),
		...(Number.isFinite(pollRaw) && pollRaw > 0 ? { pollMs: pollRaw } : {}),
		...(input.fetchImpl === undefined ? {} : { fetchImpl: input.fetchImpl })
	});
}
