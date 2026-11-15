// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RequestHandler } from './$types';
import { env } from '$env/dynamic/private';
import { isLocalRuntime } from '$lib/config/runtime';
import { refusalBody } from '$lib/server/api-response';
import {
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError,
	readBoundedJson
} from '$lib/server/local-request-guard';
import { resolveMediaRoots } from '$lib/server/media-boundary';
import { MediaStudioMcpError } from '../../../../../mcp/media-studio.ts';
import { createNativeCompilationRenderPort } from '../../../../../mcp/native-compilation-render.ts';
import type { MediaCompilationRenderPlan } from '$lib/media/compilation';
import { parseMediaCompilationRenderPlan } from '$lib/media/compilation';
import {
	resolveFinalizeRendererEnvironment,
	resolveFinalizeRendererOptions
} from '$lib/compilation/render-options';
import { requireLocalControlPlane } from '../../local/_control-plane';

const JSON_HEADERS = { 'content-type': 'application/json' } as const;

/**
 * Renderer failures carry no host detail to the client. The upstream messages
 * embed intake paths and ffmpeg stderr; the class is enough for the operator,
 * and the full diagnostic stays in the server log.
 */
const SAFE_RENDER_MESSAGES: Record<string, string> = {
	compilation_source_missing: 'A source media file is missing.',
	compilation_source_outside_root: 'A source media file is outside the configured intake roots.',
	compilation_renderer_unavailable: 'The native renderer is unavailable.',
	compilation_label_filter_unavailable: 'This renderer cannot burn in label text.',
	compilation_label_font_required: 'A configured label font is required.',
	compilation_artifact_incomplete: 'The compilation artifact set is incomplete.',
	compilation_artifact_digest_mismatch: 'The compilation artifact does not match its evidence.',
	compilation_artifact_empty: 'The native renderer produced no artifact.',
	idempotency_conflict: 'The compilation identity is bound to a different render plan.',
	invalid_request: 'The render plan is invalid.'
};

function renderFailure(error: unknown): Response {
	const code = error instanceof MediaStudioMcpError ? error.code : null;
	const message = (code && SAFE_RENDER_MESSAGES[code]) ?? 'The native render failed.';
	return new Response(
		JSON.stringify({
			...refusalBody('render_failed', message),
			// Keep the narrower renderer class when there is one; `render_failed`
			// itself is the class when the failure is not an MCP-classified error.
			error_class: code ?? 'render_failed'
		}),
		{ status: 500, headers: JSON_HEADERS }
	);
}

function invalidPlan(message: string): Response {
	return new Response(JSON.stringify(refusalBody('invalid_render_plan', message)), {
		status: 400,
		headers: JSON_HEADERS
	});
}

function bodyTooLarge(error: RequestBodyError): Response {
	return new Response(JSON.stringify(refusalBody(error.errorClass, error.message)), {
		status: error.status,
		headers: JSON_HEADERS
	});
}

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	try {
		let body: unknown;
		try {
			body = await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES);
		} catch (error) {
			if (error instanceof RequestBodyError) return bodyTooLarge(error);
			return invalidPlan('The render plan is not valid JSON.');
		}

		const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;

		if (!isLocalRuntime(runtime)) {
			return new Response(
				JSON.stringify({
					...refusalBody(
						'native_compilation_unsupported_on_edge',
						'Native hardware compilation requires local desktop or sidecar runtime.'
					)
				}),
				{
					status: 501,
					headers: JSON_HEADERS
				}
			);
		}

		// The renderer interpolates these fields into an ffmpeg filtergraph, so
		// untrusted JSON is parsed strictly before any renderer call.
		const parsed = parseMediaCompilationRenderPlan(body);
		if (!parsed.success) return invalidPlan(`The render plan is invalid: ${parsed.message}`);
		const plan: MediaCompilationRenderPlan = parsed.plan;

		const { artifactRoot, roots: sourceRoots } = resolveMediaRoots(runtime);
		mkdirSync(artifactRoot, { recursive: true });

		// The render font ships with this repo. Never a retired donor checkout:
		// a cross-repo path silently changes the burned master's typography.
		// The raster, frame rate, timeout, font ladder, and packaged-font digest
		// check come from the ONE resolver all three transports use, so they
		// cannot drift. The plan duration gives the render a proportional budget.
		const rendererOptions = resolveFinalizeRendererOptions({
			artifactRoot,
			sourceRoots,
			...resolveFinalizeRendererEnvironment(process.env, process.cwd()),
			totalDurationSeconds: plan.totalDurationSeconds
		});

		const renderer = createNativeCompilationRenderPort(rendererOptions);
		const artifact = await renderer.render(plan);

		return new Response(
			JSON.stringify({
				ok: true,
				compilationId: plan.compilationId,
				artifactUri: artifact.artifactUri,
				byteLength: artifact.byteLength,
				sha256: artifact.sha256,
				totalDurationSeconds: plan.totalDurationSeconds,
				encoder: plan.encoder ?? 'mac-hardware-h264'
			}),
			{
				status: 200,
				headers: JSON_HEADERS
			}
		);
	} catch (error) {
		return renderFailure(error);
	}
};

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	try {
		const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
		const { artifactRoot } = resolveMediaRoots(runtime);
		const manifestPath = resolve(artifactRoot, 'weekly-compilations-manifest.json');
		if (!existsSync(manifestPath)) {
			return new Response(JSON.stringify({ ok: true, compilations: [] }), {
				status: 200,
				headers: JSON_HEADERS
			});
		}
		const data = JSON.parse(readFileSync(manifestPath, 'utf8'));
		return new Response(JSON.stringify({ ok: true, compilations: data }), {
			status: 200,
			headers: JSON_HEADERS
		});
	} catch {
		return new Response(
			JSON.stringify(
				refusalBody('render_manifest_unreadable', 'The weekly compilation manifest is unreadable.')
			),
			{ status: 500, headers: JSON_HEADERS }
		);
	}
};
