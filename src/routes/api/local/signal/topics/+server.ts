// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	createOrFindTopic,
	hybridSearchChunks,
	listTopics,
	runTopicResearch,
	searchSignalCorpus,
	SignalCoreError,
	type TopicKind
} from '@nexartis/signal-core';
import { clearResearchValidationCache } from '$lib/server/research-validation';
import { getEmbeddedSignalRuntime, resolveSignalProviderEnv } from '$lib/server/signal-runtime';
import { isResponse, localApiError, requireLocalControlPlane } from '../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const runtime = await getEmbeddedSignalRuntime();
	const q = event.url.searchParams.get('q')?.trim() ?? '';
	const status = event.url.searchParams.get('status')?.trim() || undefined;
	const kind = event.url.searchParams.get('kind')?.trim() || undefined;

	const [topics, hits, hybridHits] = await Promise.all([
		listTopics(runtime.db, { status, kind }),
		q ? searchSignalCorpus(runtime.db, { query: q, limit: 20 }) : Promise.resolve([]),
		q ? hybridSearchChunks(runtime.db, q, { limit: 12 }) : Promise.resolve([])
	]);

	return json({ ok: true, topics, hits, hybridHits }, { headers: NO_STORE });
};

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
		const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
		const featuredWork = typeof body.featuredWork === 'string' ? body.featuredWork.trim() : '';
		const topicKind = (typeof body.topicKind === 'string' ? body.topicKind : 'creator') as TopicKind;
		const depth =
			body.depth === 'standard' || body.depth === 'exhaustive' ? body.depth : 'deep';
		const seedHandles = Array.isArray(body.seedHandles)
			? body.seedHandles.filter((v): v is string => typeof v === 'string')
			: [];
		const seedUrls = Array.isArray(body.seedUrls)
			? body.seedUrls.filter((v): v is string => typeof v === 'string')
			: [];
		const notes = typeof body.notes === 'string' ? body.notes : '';
		const runNow = body.runNow !== false;

		const { topic, created } = await createOrFindTopic(runtime.db, {
			subject,
			featuredWork,
			topicKind,
			seedHandles,
			seedUrls,
			notes
		});

		const detail = runNow
			? await runTopicResearch(runtime.db, topic.id, {
					workspaceRoot: runtime.workspaceRoot,
					providerEnv,
					exaApiKey: providerEnv.exaApiKey,
					depth,
					compId: typeof body.compId === 'string' ? body.compId : null,
					showTitle: typeof body.showTitle === 'string' ? body.showTitle : null,
					genre: typeof body.genre === 'string' ? body.genre : undefined,
					contentDid: typeof body.contentDid === 'string' ? body.contentDid : null,
					creatorDid: typeof body.creatorDid === 'string' ? body.creatorDid : null,
					actor: 'studio-operator'
				})
			: null;

		clearResearchValidationCache();
		return json({ ok: true, created, topic: detail ?? topic, detail }, { headers: NO_STORE });
	} catch (error) {
		if (error instanceof SignalCoreError) {
			return localApiError(error.code, error.status, error.message);
		}
		return localApiError(
			'signal_topic_failed',
			500,
			error instanceof Error ? error.message : 'Research topic creation failed.'
		);
	}
};
