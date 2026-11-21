// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import * as env from '$app/env/private';
import { json, type RequestHandler } from '@sveltejs/kit';
import { isResponse, localApiError, requireLocalControlPlane } from '../../_control-plane';
import { createDjMixDraftService, DjMixDraftError } from '$lib/server/dj-mix-drafts';
import { resolveMediaRoots } from '$lib/server/media-boundary';
import { analyzeLocalAudioDetail } from '$lib/server/audio-analysis/detail';

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	try {
		const body = await event.request.json();
		if (
			!body ||
			typeof body.projectId !== 'string' ||
			typeof body.startSeconds !== 'number' ||
			typeof body.endSeconds !== 'number' ||
			!Number.isFinite(body.startSeconds) ||
			!Number.isFinite(body.endSeconds)
		)
			return localApiError(
				'audio_detail_request_invalid',
				400,
				'A saved project and finite start/end seconds are required'
			);
		const { artifactRoot, roots } = resolveMediaRoots({ ...env, ...event.platform?.env });
		const { draft } = createDjMixDraftService(context.store, context.tenantRef, roots).get(
			body.projectId
		);
		if (draft.audio.sources.length !== 1 || draft.audio.sources[0].startOffsetSeconds !== 0)
			return localApiError(
				'audio_detail_single_master_required',
				400,
				'Detail requires one continuous recorded audio master starting at zero'
			);
		const source = draft.audio.sources[0];
		if (
			body.startSeconds < 0 ||
			body.endSeconds <= body.startSeconds ||
			body.endSeconds > source.durationSeconds ||
			body.endSeconds - body.startSeconds > 120
		)
			return localApiError(
				'audio_detail_range_invalid',
				400,
				'Choose a range within the recording of up to 120 seconds'
			);
		const detail = await analyzeLocalAudioDetail({
			sourcePath: source.filePath,
			sourceSha256: source.sha256,
			sourceRoots: roots,
			artifactRoot,
			startSeconds: body.startSeconds,
			endSeconds: body.endSeconds
		});
		return json({ ok: true, detail });
	} catch (error) {
		if (error instanceof DjMixDraftError)
			return localApiError(error.code, error.status, error.message);
		return localApiError(
			'audio_detail_failed',
			400,
			error instanceof Error ? error.message : 'Detailed audio analysis failed'
		);
	}
};
