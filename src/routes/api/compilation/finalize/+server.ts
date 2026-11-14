// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { env } from '$env/dynamic/private';
import { json, type RequestHandler } from '@sveltejs/kit';
import { isLocalRuntime } from '$lib/config/runtime';
import {
	buildFinalPlan,
	buildPlaylistHandoff,
	evaluateFinalReview,
	resolvePersistedFinalReview
} from '$lib/compilation/final-review';
import {
	compilationId as deriveCompilationId,
	sha256File,
	writeFinalWheelArtifacts
} from '$lib/compilation/final-wheel-artifacts';
import { parseMediaCompilationRenderPlan } from '$lib/media/compilation';
import { resolveFinalizeRendererEnvironment, resolveFinalizeRendererOptions } from '$lib/compilation/render-options';
import {
	createCompilationDraftService,
	CompilationDraftError
} from '$lib/server/compilation-drafts';
import { refusalBody } from '$lib/server/api-response';
import { logger } from '$lib/server/logger';
import {
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError,
	readBoundedJson
} from '$lib/server/local-request-guard';
import { resolveMediaRoots } from '$lib/server/media-boundary';
import { requireLocalControlPlane } from '../../local/_control-plane';
import { createNativeCompilationRenderPort } from '../../../../../mcp/native-compilation-render.ts';

type SourceVerdict = 'ok' | 'missing' | 'digest_mismatch';

/** One refusal envelope for every finalize outcome (NEE-P-CONSISTENT). */
function refuse(
	code: string,
	status: number,
	message: string,
	extra: Record<string, unknown> = {}
): Response {
	return json({ ...refusalBody(code, message), ...extra }, { status });
}

/**
 * Re-hash a source before it reaches the renderer. The draft's digest is the
 * custody evidence; a file replaced since the draft was saved is not the media
 * the review approved.
 */
async function verifySource(
	path: string,
	expected?: string
): Promise<{ verdict: SourceVerdict; sha256?: string }> {
	if (!existsSync(path)) return { verdict: 'missing' };
	let actual: string;
	try {
		actual = await sha256File(path);
	} catch {
		return { verdict: 'missing' };
	}
	if (expected !== undefined && actual !== expected)
		return { verdict: 'digest_mismatch', sha256: actual };
	return { verdict: 'ok', sha256: actual };
}

function sourceFailure(
	verdict: Exclude<SourceVerdict, 'ok'>,
	target: { clipId?: string; audioId?: string; original?: boolean }
): Response {
	const subject = target.clipId ?? target.audioId ?? 'source';
	const subjectExtra = {
		...(target.clipId ? { clipId: target.clipId } : {}),
		...(target.audioId ? { audioId: target.audioId } : {})
	};
	if (verdict === 'missing') {
		return refuse(
			'finalization_source_missing',
			422,
			`Source media is missing for ${subject}${target.original ? ' (original)' : ''}.`,
			subjectExtra
		);
	}
	return refuse(
		'finalization_source_digest_mismatch',
		422,
		`Source media changed after the draft was saved: ${subject}${target.original ? ' (original)' : ''}.`,
		subjectExtra
	);
}

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;

	try {
		let body: unknown;
		try {
			body = await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES);
		} catch (error) {
			if (error instanceof RequestBodyError)
				return refuse(error.errorClass, error.status, error.message);
			return refuse(
				'finalization_request_invalid',
				400,
				'The finalization request is not valid JSON.'
			);
		}
		const request = body as {
			projectId?: unknown;
			expectedRevision?: unknown;
			finalReview?: unknown;
		};
		if (
			typeof request?.projectId !== 'string' ||
			!request.projectId.trim() ||
			!Number.isSafeInteger(request?.expectedRevision) ||
			(request.expectedRevision as number) < 0
		) {
			return refuse(
				'finalization_request_invalid',
				400,
				'projectId and expectedRevision are required.'
			);
		}
		const projectId = request.projectId;

		const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
		if (!isLocalRuntime(runtime)) {
			return refuse(
				'native_compilation_unsupported_on_edge',
				501,
				'Final compilation export requires the local desktop or sidecar runtime.'
			);
		}

		const { artifactRoot, roots: sourceRoots } = resolveMediaRoots(runtime);
		const service = createCompilationDraftService(context.store, context.tenantRef, sourceRoots);
		const current = service.get(projectId);
		if (current.record.revision !== request.expectedRevision) {
			return refuse(
				'draft_changed_elsewhere',
				409,
				'This draft changed after the review opened. Reload the draft and review it again.',
				{ currentRevision: current.record.revision }
			);
		}

		const resolution = resolvePersistedFinalReview(
			current.draft.finalReview,
			request.finalReview
		);
		if (!resolution.ok) {
			return refuse(
				resolution.code,
				resolution.code === 'final_review_invalid' ? 422 : 409,
				resolution.message
			);
		}
		const review = resolution.review;
		const readiness = evaluateFinalReview(current.draft, review);
		if (!readiness.ready) {
			return refuse('final_review_blocked', 422, 'Resolve every blocker before final export.', {
				readiness
			});
		}

		// Prove the bytes before rendering: existence alone cannot tell the
		// approved media from a replacement that landed after the draft. The
		// digests are kept so the same bytes are re-proven after the renderer
		// (ffmpeg) has finished reading them.
		const guardedSources: Array<{
			path: string;
			sha256: string;
			target: { clipId?: string; audioId?: string; original?: boolean };
		}> = [];
		for (const clip of current.draft.clips) {
			const verdict = await verifySource(clip.filePath, clip.sourceSha256);
			if (verdict.verdict !== 'ok') return sourceFailure(verdict.verdict, { clipId: clip.id });
			if (verdict.sha256) {
				guardedSources.push({
					path: clip.filePath,
					sha256: verdict.sha256,
					target: { clipId: clip.id }
				});
			}
			if (clip.originalFilePath) {
				const originalVerdict = await verifySource(clip.originalFilePath, clip.originalSha256);
				if (originalVerdict.verdict !== 'ok')
					return sourceFailure(originalVerdict.verdict, {
						clipId: clip.id,
						original: true
					});
				if (originalVerdict.sha256) {
					guardedSources.push({
						path: clip.originalFilePath,
						sha256: originalVerdict.sha256,
						target: { clipId: clip.id, original: true }
					});
				}
			}
		}
		for (const audio of current.draft.audioTracks) {
			const rawSha = (audio as Record<string, unknown>).sourceSha256;
			const expected = typeof rawSha === 'string' ? rawSha : undefined;
			const verdict = await verifySource(audio.filePath, expected);
			if (verdict.verdict !== 'ok') return sourceFailure(verdict.verdict, { audioId: audio.id });
			if (verdict.sha256) {
				guardedSources.push({
					path: audio.filePath,
					sha256: verdict.sha256,
					target: { audioId: audio.id }
				});
			}
		}

		const derivedId = deriveCompilationId(projectId, current.record.sha256, review);
		const plan = buildFinalPlan(current.draft, review, derivedId, projectId);
		// The renderer interpolates plan fields into an ffmpeg filtergraph, so the
		// built plan is parsed through the same schema `/render` uses before any
		// renderer work. A plan the reviewer approved but the renderer cannot
		// express is refused, never handed to ffmpeg.
		const parsedPlan = parseMediaCompilationRenderPlan(plan);
		if (!parsedPlan.success) {
			return refuse(
				'final_plan_invalid',
				422,
				`The final render plan is invalid: ${parsedPlan.message}`
			);
		}
		const finalPlan = parsedPlan.plan;

		// One renderer-config source for both transports, so the same
		// compilationId produces the same bytes over HTTP and MCP. This route
		// must read the SAME env contract MCP reads — MEDIA_STUDIO_FFMPEG_PATH
		// and MEDIA_STUDIO_COMPILATION_FONT_FILE with the same defaults — and
		// pass the plan duration so the timeout is proportional, not the floor.
		const rendererOptions = resolveFinalizeRendererOptions({
			artifactRoot,
			sourceRoots,
			...resolveFinalizeRendererEnvironment(process.env, process.cwd()),
			totalDurationSeconds: finalPlan.totalDurationSeconds
		});
		const artifact = await createNativeCompilationRenderPort(rendererOptions).render(finalPlan);
		const outputPath = resolve(artifactRoot, 'compilations', derivedId, 'output.mp4');

		// The renderer result is a claim, not evidence. Re-hash the bytes it says
		// it wrote before any evidence file exists, or a renderer returning a
		// wrong digest would self-attest the wheel.
		try {
			const renderedStat = statSync(outputPath);
			if (!renderedStat.isFile()) throw new Error('finalization_artifact_not_a_file');
			const renderedSha256 = await sha256File(outputPath);
			if (renderedStat.size !== artifact.byteLength || renderedSha256 !== artifact.sha256) {
				return refuse(
					'finalization_artifact_digest_mismatch',
					409,
					'The rendered wheel does not match the renderer result.'
				);
			}
		} catch {
			return refuse(
				'finalization_artifact_digest_mismatch',
				409,
				'The rendered wheel could not be proven against the renderer result.'
			);
		}

		// ffmpeg read the sources after the pre-render proof. Re-prove every
		// source so an in-root swap between proof and render cannot be exported
		// as approved media.
		for (const source of guardedSources) {
			const verdict = await verifySource(source.path, source.sha256);
			if (verdict.verdict !== 'ok') {
				const subject = source.target.clipId ?? source.target.audioId ?? 'source';
				return refuse(
					'finalization_source_changed_during_render',
					409,
					`Source media changed while it was being rendered: ${subject}${source.target.original ? ' (original)' : ''}.`,
					{
						...(source.target.clipId ? { clipId: source.target.clipId } : {}),
						...(source.target.audioId ? { audioId: source.target.audioId } : {})
					}
				);
			}
		}

		const finalArtifact = {
			artifactUri: artifact.artifactUri,
			outputPath,
			sha256: artifact.sha256,
			byteLength: artifact.byteLength,
			totalDurationSeconds: finalPlan.totalDurationSeconds
		};
		const playlistHandoff = buildPlaylistHandoff(
			current.draft,
			finalArtifact,
			review,
			projectId
		);
		const { handoffPath } = writeFinalWheelArtifacts({
			artifactRoot,
			compilationId: derivedId,
			projectId,
			revision: current.record.revision,
			draftSha256: current.record.sha256,
			artifact: finalArtifact,
			readiness,
			review,
			playlistHandoff
		});

		return json({
			ok: true,
			projectId,
			compilationId: derivedId,
			revision: current.record.revision,
			artifact: finalArtifact,
			readiness,
			playlistHandoff,
			handoffPath,
			playlist: {
				status: 'handoff_ready',
				requires: ['showrunner_session'],
				message:
					'The wheel is rendered. Take the playlistHandoff into a live Showrunner session to save the compilation and upload/link the wheel. Media Studio registers no Showrunner save or upload tool, so this is a human/external gate.'
			}
		});
	} catch (error) {
		// A draft/tenant/CAS refusal is the caller's to resolve; return its class
		// and status instead of flattening every outcome into a 500.
		if (error instanceof CompilationDraftError) {
			return refuse(error.code, error.status, error.message);
		}
		// Renderer and filesystem messages embed intake paths; never place them
		// on the wire. The class plus the server log is the operator contract.
		logger.error('compilation_finalize_failed', {
			reason: error instanceof Error ? error.message : String(error)
		});
		return refuse('finalization_failed', 500, 'The final wheel could not be rendered.');
	}
};
