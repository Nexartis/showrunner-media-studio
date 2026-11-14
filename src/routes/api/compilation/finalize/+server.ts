// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { env } from '$env/dynamic/private';
import { json, type RequestHandler } from '@sveltejs/kit';
import { isLocalRuntime } from '$lib/config/runtime';
import { finalReviewSchema } from '$lib/compilation/draft';
import {
	buildFinalPlan,
	buildPlaylistHandoff,
	evaluateFinalReview
} from '$lib/compilation/final-review';
import { createCompilationDraftService } from '$lib/server/compilation-drafts';
import { logger } from '$lib/server/logger';
import { resolveMediaRoots } from '$lib/server/media-boundary';
import { requireLocalControlPlane } from '../../local/_control-plane';
import {
	createNativeCompilationRenderPort,
	type NativeCompilationRenderOptions
} from '../../../../../mcp/native-compilation-render.ts';

function writeJsonAtomic(path: string, value: unknown): void {
	const temporary = `${path}.${process.pid}.tmp`;
	writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
	renameSync(temporary, path);
}

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;

	try {
		const body = await event.request.json();
		if (
			typeof body?.projectId !== 'string' ||
			!body.projectId.trim() ||
			!Number.isSafeInteger(body?.expectedRevision) ||
			body.expectedRevision < 0
		) {
			return json(
				{
					ok: false,
					error: 'finalization_request_invalid',
					message: 'projectId and expectedRevision are required.'
				},
				{ status: 400 }
			);
		}

		const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
		if (!isLocalRuntime(runtime)) {
			return json(
				{
					ok: false,
					error: 'native_compilation_unsupported_on_edge',
					message: 'Final compilation export requires the local desktop or sidecar runtime.'
				},
				{ status: 501 }
			);
		}

		const { artifactRoot, roots: sourceRoots } = resolveMediaRoots(runtime);
		const service = createCompilationDraftService(context.store, context.tenantRef, sourceRoots);
		const current = service.get(body.projectId);
		if (current.record.revision !== body.expectedRevision) {
			return json(
				{
					ok: false,
					error: 'draft_changed_elsewhere',
					message:
						'This draft changed after the review opened. Reload the draft and review it again.',
					currentRevision: current.record.revision
				},
				{ status: 409 }
			);
		}

		const persistedReview = finalReviewSchema.safeParse(current.draft.finalReview);
		if (!persistedReview.success) {
			return json(
				{
					ok: false,
					error: 'final_review_not_persisted',
					message: 'Save the final review on the draft revision before exporting.'
				},
				{ status: 409 }
			);
		}
		if (body.finalReview !== undefined) {
			const submitted = finalReviewSchema.safeParse(body.finalReview);
			if (!submitted.success) {
				return json(
					{
						ok: false,
						error: 'final_review_invalid',
						message: submitted.error.message
					},
					{ status: 422 }
				);
			}
			if (JSON.stringify(submitted.data) !== JSON.stringify(persistedReview.data)) {
				return json(
					{
						ok: false,
						error: 'final_review_stale',
						message: 'The submitted review differs from the saved draft review. Save and reload.'
					},
					{ status: 409 }
				);
			}
		}
		const review = persistedReview.data;
		const readiness = evaluateFinalReview(current.draft, review);
		if (!readiness.ready) {
			return json(
				{
					ok: false,
					error: 'final_review_blocked',
					message: 'Resolve every blocker before final export.',
					readiness
				},
				{ status: 422 }
			);
		}

		for (const clip of current.draft.clips) {
			if (!existsSync(clip.filePath)) {
				return json(
					{
						ok: false,
						error: 'finalization_source_missing',
						message: `Source media is missing for ${clip.id}.`,
						clipId: clip.id
					},
					{ status: 422 }
				);
			}
		}
		for (const audio of current.draft.audioTracks) {
			if (!existsSync(audio.filePath)) {
				return json(
					{
						ok: false,
						error: 'finalization_source_missing',
						message: `Audio source is missing for ${audio.id}.`,
						audioId: audio.id
					},
					{ status: 422 }
				);
			}
		}

		const compilationId = `media-compilation-${createHash('sha256')
			.update(
				JSON.stringify({
					projectId: body.projectId,
					title: review.playlist.title,
					clips: current.draft.clips.map((clip) => clip.sourceSha256),
					review
				})
			)
			.digest('hex')
			.slice(0, 32)}`;
		const plan = buildFinalPlan(current.draft, review, compilationId, body.projectId);

		mkdirSync(artifactRoot, { recursive: true });
		const fontFileCandidates = [
			resolve(process.cwd(), 'static/fonts/inter-700-normal.ttf'),
			resolve(process.cwd(), 'static/fonts/inter-400-normal.ttf')
		];
		const fontFile = fontFileCandidates.find((candidate) => existsSync(candidate));
		const rendererOptions: NativeCompilationRenderOptions = {
			artifactRoot,
			sourceRoots,
			...(fontFile ? { fontFile } : {}),
			width: 1920,
			height: 1080,
			frameRate: 24,
			timeoutMs: 600_000
		};
		const artifact = await createNativeCompilationRenderPort(rendererOptions).render(plan);
		const outputPath = resolve(artifactRoot, 'compilations', compilationId, 'output.mp4');
		const finalArtifact = {
			artifactUri: artifact.artifactUri,
			outputPath,
			sha256: artifact.sha256,
			byteLength: artifact.byteLength,
			totalDurationSeconds: plan.totalDurationSeconds
		};
		const playlistHandoff = buildPlaylistHandoff(
			current.draft,
			finalArtifact,
			review,
			body.projectId
		);
		const artifactDir = resolve(artifactRoot, 'compilations', compilationId);
		mkdirSync(artifactDir, { recursive: true });
		const handoffPath = resolve(artifactDir, 'showrunner-playlist-handoff.json');
		writeJsonAtomic(resolve(artifactDir, 'final-wheel.json'), {
			schema: 'aimvs-final-wheel/v1',
			projectId: body.projectId,
			revision: current.record.revision,
			finalizedAt: new Date().toISOString(),
			draftSha256: current.record.sha256,
			artifact: finalArtifact,
			readiness,
			review
		});
		writeJsonAtomic(handoffPath, playlistHandoff);

		return json({
			ok: true,
			projectId: body.projectId,
			revision: current.record.revision,
			artifact: finalArtifact,
			readiness,
			playlistHandoff,
			handoffPath,
			playlist: {
				status: 'handoff_ready',
				requires: ['showrunner_session'],
				message:
					'The wheel is rendered. Run showrunner_save_compilation with the handoff, then link the wheel with showrunner_upload_media.'
			}
		});
	} catch (error) {
		// Renderer and filesystem messages embed intake paths; never place them
		// on the wire. The class plus the server log is the operator contract.
		logger.error('compilation_finalize_failed', {
			reason: error instanceof Error ? error.message : String(error)
		});
		return json(
			{
				ok: false,
				error: 'finalization_failed',
				message: 'The final wheel could not be rendered.'
			},
			{ status: 500 }
		);
	}
};
