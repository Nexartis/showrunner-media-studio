// SPDX-License-Identifier: MIT
import * as env from '$app/env/private';
import { json, type RequestHandler } from '@sveltejs/kit';
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';

import { isResponse, localApiError, requireLocalControlPlane } from '../../_control-plane';
import { djMixDraftSchema, type DjMixDraft } from '$lib/dj-mix/contracts';
import {
	compileDjMixDeliverables,
	writeDjMixDeliverableSidecars,
	DjMixDeliverableError
} from '$lib/dj-mix/deliverables';
import { compileDjMixRenderPlan } from '$lib/dj-mix/render-plan';
import { DjMixSplitSheetError } from '$lib/dj-mix/split-sheet';
import { createDjMixDraftService, DjMixDraftError } from '$lib/server/dj-mix-drafts';
import { resolveMediaRoots } from '$lib/server/media-boundary';
import { createDjMixImportService } from '$lib/server/dj-mix-import';
import { DjMixProvenanceError } from '$lib/server/dj-mix-provenance';
import { ensureVideoBinding } from '$lib/server/showrunner-delivery/did-gate';
import { VideoDidBindingError } from '$lib/did/video-did-binding';
import { DjMixRenderError, renderNativeDjMix } from '../../../../../../mcp/native-dj-mix-render.ts';

type Encoder = 'mac-hardware-h264' | 'software-h264';

const MAX_DURATION_LIMIT_SECONDS = 86_400;
const MAX_VIDEO_BITRATE_LENGTH = 32;

function isWithin(root: string, candidate: string): boolean {
	const rel = relative(root, candidate);
	return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	let body: unknown;
	try {
		body = await event.request.json();
	} catch {
		return localApiError('dj_mix_render_request_invalid', 400, 'Render request must be JSON');
	}
	if (body === null || typeof body !== 'object' || Array.isArray(body)) {
		return localApiError(
			'dj_mix_render_request_invalid',
			400,
			'Render request must be a JSON object'
		);
	}

	const input = body as Record<string, unknown>;
	if (typeof input.projectId !== 'string' || input.projectId.trim().length === 0) {
		return localApiError('dj_mix_render_request_invalid', 400, 'projectId is required');
	}
	if (
		input.mixId !== undefined &&
		(typeof input.mixId !== 'string' || input.mixId.trim().length === 0)
	) {
		return localApiError(
			'dj_mix_render_request_invalid',
			400,
			'mixId must be a non-empty string when supplied'
		);
	}
	if (
		input.encoder !== undefined &&
		input.encoder !== 'mac-hardware-h264' &&
		input.encoder !== 'software-h264'
	) {
		return localApiError(
			'dj_mix_render_request_invalid',
			400,
			'encoder must be mac-hardware-h264 or software-h264'
		);
	}
	if (
		input.videoBitrate !== undefined &&
		(typeof input.videoBitrate !== 'string' ||
			input.videoBitrate.trim().length === 0 ||
			input.videoBitrate.length > MAX_VIDEO_BITRATE_LENGTH)
	) {
		return localApiError(
			'dj_mix_render_request_invalid',
			400,
			`videoBitrate must be a string of at most ${MAX_VIDEO_BITRATE_LENGTH} characters`
		);
	}
	if (
		input.durationLimitSeconds !== undefined &&
		(typeof input.durationLimitSeconds !== 'number' ||
			!Number.isFinite(input.durationLimitSeconds) ||
			input.durationLimitSeconds <= 0 ||
			input.durationLimitSeconds > MAX_DURATION_LIMIT_SECONDS)
	) {
		return localApiError(
			'dj_mix_render_duration_limit_invalid',
			400,
			`durationLimitSeconds must be greater than 0 and at most ${MAX_DURATION_LIMIT_SECONDS}`
		);
	}

	if (
		!Number.isSafeInteger(input.expectedRevision) ||
		(input.expectedRevision as number) < 1 ||
		typeof input.expectedSha256 !== 'string' ||
		!/^[a-f0-9]{64}$/.test(input.expectedSha256)
	)
		return localApiError(
			'dj_mix_render_revision_required',
			400,
			'Save the draft and provide its exact revision and sha256 before rendering'
		);
	const projectId = input.projectId;
	const mixId = input.mixId as string | undefined;
	const encoder = input.encoder as Encoder | undefined;
	const videoBitrate = input.videoBitrate as string | undefined;
	const durationLimitSeconds = input.durationLimitSeconds as number | undefined;

	try {
		const runtime = { ...process.env, ...env, ...event.platform?.env };
		const { artifactRoot, roots } = resolveMediaRoots(runtime);
		const service = createDjMixDraftService(context.store, context.tenantRef, roots);
		const { draft, record } = service.get(projectId);
		if (record.revision !== input.expectedRevision || record.sha256 !== input.expectedSha256)
			return localApiError(
				'expected_project_revision_mismatch',
				409,
				'The draft changed. Reload and review the saved revision before rendering'
			);
		const renderDraft: DjMixDraft =
			encoder === undefined && videoBitrate === undefined
				? draft
				: djMixDraftSchema.parse({
						...draft,
						output: {
							...draft.output,
							...(encoder === undefined ? {} : { encoder }),
							...(videoBitrate === undefined ? {} : { videoBitrate })
						}
					});
		const bundle = compileDjMixDeliverables(renderDraft);
		const plan = compileDjMixRenderPlan(renderDraft, {
			...(mixId === undefined ? {} : { mixId }),
			sourceRevision: record
		});
		const imports = createDjMixImportService({ ...context, artifactRoot, sourceRoots: roots });
		// Full exports render as resumable segments; a bounded proof renders in
		// one pass because it is shorter than the chunk window.
		const chunkSecondsRaw = Number(
			(runtime as unknown as Record<string, string | undefined>).MEDIA_STUDIO_RENDER_CHUNK_SECONDS
		);
		const chunkSeconds =
			Number.isFinite(chunkSecondsRaw) && chunkSecondsRaw > 0 ? chunkSecondsRaw : 300;
		const artifact = await renderNativeDjMix(plan, {
			readProvenance: imports.getProvenance,
			artifactRoot,
			sourceRoots: roots,
			ffmpegPath:
				typeof runtime.MEDIA_STUDIO_FFMPEG_PATH === 'string'
					? runtime.MEDIA_STUDIO_FFMPEG_PATH
					: undefined,
			ffprobePath:
				typeof runtime.MEDIA_STUDIO_FFPROBE_PATH === 'string'
					? runtime.MEDIA_STUDIO_FFPROBE_PATH
					: undefined,
			fontFile: resolve(
				(() => {
					if (typeof runtime.MEDIA_STUDIO_FONT_DIR === 'string' && runtime.MEDIA_STUDIO_FONT_DIR.trim()) {
						return runtime.MEDIA_STUDIO_FONT_DIR.trim();
					}
					const rawRuntimeRoot = (runtime as Record<string, unknown>).MEDIA_STUDIO_RUNTIME_ROOT;
					const runtimeRoot = typeof rawRuntimeRoot === 'string' ? rawRuntimeRoot.trim() : '';
					if (runtimeRoot) {
						const clientFonts = resolve(runtimeRoot, 'build/client/fonts');
						return existsSync(clientFonts) ? clientFonts : resolve(runtimeRoot, 'static/fonts');
					}
					return resolve(process.cwd(), 'static/fonts');
				})(),
				'inter-700-normal.ttf'
			),
			timeoutMs: 21_600_000,
			durationLimitSeconds,
			...(durationLimitSeconds === undefined ? { chunkSeconds } : {})
		});
		if (
			!isWithin(artifactRoot, artifact.outputPath) ||
			!isWithin(artifactRoot, artifact.planPath) ||
			(artifact.provenancePath !== undefined && !isWithin(artifactRoot, artifact.provenancePath))
		) {
			return localApiError(
				'dj_mix_render_path_refused',
				400,
				'Render returned a path outside the configured artifact root'
			);
		}
		const sourceSha256s = [
			...renderDraft.audio.sources.map((source) => source.sha256),
			...(renderDraft.visual?.regions ?? [])
				.map((region) => region.sha256)
				.filter((value): value is string => typeof value === 'string')
		];
		// The binding is generated as soon as the artifact digest is known. An
		// unresolved split sheet cannot produce a binding (no allocations); the
		// response says so explicitly and delivery will refuse it.
		const didBinding =
			bundle.splitSheet.status === 'declared' && bundle.splitSheet.balanced
				? await ensureVideoBinding({
						artifactPath: artifact.outputPath,
						artifactSha256: artifact.sha256,
						projectId: record.projectId,
						revision: record.revision,
						splitSheet: bundle.splitSheet,
						...(renderDraft.branding.labelName ? { label: renderDraft.branding.labelName } : {}),
						sourceSha256s,
						artifactRoot
					})
				: { state: 'pending_split' as const, digest: null, path: null, effect: 'none' as const };
		const sidecars = writeDjMixDeliverableSidecars(bundle, dirname(artifact.outputPath));
		if (Object.values(sidecars).some((path) => !isWithin(artifactRoot, path))) {
			return localApiError(
				'dj_mix_render_path_refused',
				400,
				'Deliverable sidecar escaped the configured artifact root'
			);
		}
		return json({
			ok: true,
			artifact,
			sidecars,
			splitSheet: bundle.splitSheet,
			didBinding,
			branding: bundle.branding,
			tracklist: bundle.tracklist,
			youtubeDescription: bundle.youtubeDescription
		});
	} catch (error) {
		return failure(error);
	}
};

function failure(error: unknown) {
	if (error instanceof VideoDidBindingError) {
		const code = error.refusals[0]?.code ?? 'did_doc_invalid';
		return localApiError(code, code === 'did_doc_missing' ? 404 : 409, error.message);
	}
	if (error instanceof DjMixDeliverableError)
		return localApiError(error.code, error.status, error.message);
	if (error instanceof DjMixProvenanceError)
		return localApiError(error.code, error.status, error.message);
	if (error instanceof DjMixRenderError) return localApiError(error.code, 409, error.message);
	if (error instanceof DjMixDraftError)
		return localApiError(error.code, error.status, error.message);
	if (error instanceof DjMixSplitSheetError) return localApiError(error.code, 400, error.message);
	return localApiError(
		'dj_mix_render_failed',
		400,
		error instanceof Error ? error.message : 'DJ mix render failed'
	);
}
