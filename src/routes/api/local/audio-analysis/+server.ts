// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import * as env from '$app/env/private';
import { json, type RequestHandler } from '@sveltejs/kit';
import { isResponse, localApiError, requireLocalControlPlane } from '../_control-plane';
import { createDjMixDraftService, DjMixDraftError } from '$lib/server/dj-mix-drafts';
import { resolveMediaRoots } from '$lib/server/media-boundary';
import {
	analyzeLocalAudio,
	readAudioAnalysis,
	readCachedAudioAnalysisForSource
} from '$lib/server/audio-analysis/service';

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	try {
		const { artifactRoot, roots } = resolveMediaRoots({
			...env,
			...event.platform?.env
		});
		const projectId = event.url.searchParams.get('projectId') ?? '';
		const { draft, record } = createDjMixDraftService(context.store, context.tenantRef, roots).get(
			projectId
		);
		if (!event.url.searchParams.get('id')) {
			if (draft.audio.sources.length !== 1)
				return localApiError(
					'audio_analysis_single_master_required',
					400,
					'Choose one continuous recording to read cached waveform features.'
				);
			const source = draft.audio.sources[0],
				analysis = await readCachedAudioAnalysisForSource({
					sourcePath: source.filePath,
					sourceSha256: source.sha256,
					sourceRoots: roots,
					artifactRoot,
					durationSeconds: source.durationSeconds
				});
			return json({
				ok: true,
				available: analysis !== null,
				analysis,
				sourceSha256: source.sha256,
				sourceRevision: record,
				resolution: 'coarse_full_recording_0.1_second_features'
			});
		}
		const analysis = readAudioAnalysis(artifactRoot, event.url.searchParams.get('id') ?? '');
		if (!draft.audio.sources.some((source) => source.sha256 === analysis.sourceSha256))
			return localApiError(
				'audio_analysis_project_mismatch',
				403,
				'Analysis does not belong to this project audio'
			);
		return json({ ok: true, analysis });
	} catch (error) {
		return failure(error);
	}
};
export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	try {
		const body = await event.request.json();
		if (!body || typeof body.projectId !== 'string' || !Number.isSafeInteger(body.expectedRevision))
			return localApiError(
				'audio_analysis_request_invalid',
				400,
				'projectId and expectedRevision are required'
			);
		const { artifactRoot, roots } = resolveMediaRoots({
			...env,
			...event.platform?.env
		});
		const { draft, record } = createDjMixDraftService(context.store, context.tenantRef, roots).get(
			body.projectId
		);
		if (record.revision !== body.expectedRevision)
			return localApiError(
				'expected_project_revision_mismatch',
				409,
				'Reload the saved draft before analyzing its audio'
			);
		if (draft.audio.sources.length !== 1)
			return localApiError(
				'audio_analysis_single_master_required',
				400,
				'Analysis currently requires one continuous recorded audio master'
			);
		const source = draft.audio.sources[0];
		if (source.durationSeconds > 86400)
			return localApiError(
				'audio_analysis_duration_limit',
				400,
				'Audio analysis supports up to 24 hours'
			);
		const analysis = await analyzeLocalAudio({
			sourcePath: source.filePath,
			sourceSha256: source.sha256,
			sourceRoots: roots,
			artifactRoot
		});
		return json({ ok: true, analysis });
	} catch (error) {
		return failure(error);
	}
};
function failure(error: unknown) {
	if (error instanceof DjMixDraftError)
		return localApiError(error.code, error.status, error.message);
	return localApiError(
		'audio_analysis_failed',
		400,
		error instanceof Error ? error.message : 'Audio analysis failed'
	);
}
