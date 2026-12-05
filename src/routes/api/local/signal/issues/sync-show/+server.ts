// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	getIssueWorkspace,
	listTopics,
	runTopicResearch,
	SignalCoreError,
	syncShowToIssue,
	type ShowLineupTrack
} from '@nexartis/signal-core';
import { clearResearchValidationCache } from '$lib/server/research-validation';
import { getEmbeddedSignalRuntime, resolveSignalProviderEnv } from '$lib/server/signal-runtime';
import { readStoredDesktopSession } from '$lib/server/local-showrunner-session';
import { isResponse, localApiError, requireLocalControlPlane } from '../../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	let body: Record<string, unknown>;
	try {
		body = (await event.request.json()) as Record<string, unknown>;
	} catch {
		return localApiError('invalid_json', 400, 'Request body must be valid JSON.');
	}

	try {
		const [runtime, providerEnv] = await Promise.all([
			getEmbeddedSignalRuntime(),
			resolveSignalProviderEnv()
		]);
		const session = readStoredDesktopSession();
		const rawTracks = Array.isArray(body.tracks) ? body.tracks : [];
		const tracks: ShowLineupTrack[] = rawTracks
			.filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
			.map((t, index) => ({
				title: String(t.title ?? t.label ?? `Track ${index + 1}`),
				artist: String(t.artist ?? t.creatorName ?? '').trim(),
				handle: typeof t.handle === 'string' ? t.handle : undefined,
				platform: typeof t.platform === 'string' ? t.platform : undefined,
				contentDid: typeof t.contentDid === 'string' ? t.contentDid : undefined,
				sourceSha256: typeof t.sourceSha256 === 'string' ? t.sourceSha256 : undefined,
				durationSeconds: typeof t.durationSeconds === 'number' ? t.durationSeconds : undefined,
				genre: typeof t.genre === 'string' ? t.genre : undefined,
				isPremiere: Boolean(t.isPremiere),
				position: typeof t.position === 'number' ? t.position : index
			}));

		const compId = typeof body.compId === 'string' ? body.compId : '';
		const showTitle = typeof body.showTitle === 'string' ? body.showTitle : '';
		const synced = await syncShowToIssue(runtime.db, {
			compId,
			showTitle,
			broadcastDate: typeof body.broadcastDate === 'string' ? body.broadcastDate : undefined,
			showrunnerName:
				typeof body.showrunnerName === 'string'
					? body.showrunnerName
					: session?.showrunnerName || 'AI Music Video Show',
			showrunnerBaseUrl: session?.showrunnerBaseUrl || undefined,
			tracks,
			actor: 'showrunner-operator'
		});

		const autoRun = body.autoResearch !== false;
		const depth =
			body.depth === 'standard' || body.depth === 'exhaustive' ? body.depth : 'deep';
		const maxResearch =
			typeof body.maxResearch === 'number' && Number.isFinite(body.maxResearch)
				? Math.min(30, Math.max(0, Math.round(body.maxResearch)))
				: body.runAll === true
					? 30
					: 6;

		let researchedCount = 0;
		let remainingUnresearched = 0;
		if (autoRun && maxResearch > 0) {
			const openTopics = (await listTopics(runtime.db, { status: 'open', limit: 40 })).filter(
				(t) => !t.sourceDocSlug
			);
			const batch = openTopics.slice(0, maxResearch);
			remainingUnresearched = Math.max(0, openTopics.length - batch.length);
			for (const topic of batch) {
				try {
					await runTopicResearch(runtime.db, topic.id, {
						workspaceRoot: runtime.workspaceRoot,
						providerEnv,
						exaApiKey: providerEnv.exaApiKey,
						depth,
						compId,
						showTitle,
						actor: 'signal-show-sync'
					});
					researchedCount += 1;
				} catch {
					// Individual topic failure never blocks the show sync
				}
			}
			if (researchedCount > 0) clearResearchValidationCache();
		}

		const freshWorkspace =
			(await getIssueWorkspace(runtime.db, synced.workspace.issue.issueNumber)) ?? synced.workspace;

		return json(
			{
				ok: true,
				workspace: freshWorkspace,
				topicsCreated: synced.topicsCreated,
				tasksCreated: synced.tasksCreated,
				researchedCount,
				remainingUnresearched
			},
			{ headers: NO_STORE }
		);
	} catch (error) {
		if (error instanceof SignalCoreError) {
			return localApiError(error.code, error.status, error.message);
		}
		return localApiError(
			'signal_show_sync_failed',
			500,
			error instanceof Error ? error.message : 'Failed to sync show to SIGNAL magazine issue.'
		);
	}
};
