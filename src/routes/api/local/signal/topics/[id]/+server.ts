// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	getTopicDetail,
	listTopicFrontier,
	runTopicResearch,
	SignalCoreError
} from '@nexartis/signal-core';
import { clearResearchValidationCache } from '$lib/server/research-validation';
import { getEmbeddedSignalRuntime, resolveSignalProviderEnv } from '$lib/server/signal-runtime';
import { isResponse, localApiError, requireLocalControlPlane } from '../../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const runtime = await getEmbeddedSignalRuntime();
	const [detail, frontier, mediaRows] = await Promise.all([
		getTopicDetail(runtime.db, event.params.id),
		listTopicFrontier(runtime.db, event.params.id),
		runtime.db
			.prepare(
				`SELECT id, kind, source_url, storage_path, mime, alt_text, relevance_score
				 FROM research_media WHERE topic_id = ? ORDER BY relevance_score DESC LIMIT 12`
			)
			.bind(event.params.id)
			.all<Record<string, unknown>>()
	]);
	if (!detail) {
		return localApiError('topic_not_found', 404, `Research topic ${event.params.id} not found.`);
	}
	return json(
		{
			ok: true,
			detail,
			frontier,
			media: mediaRows.results.map((m) => ({
				id: String(m.id),
				kind: String(m.kind),
				sourceUrl: String(m.source_url),
				storagePath: String(m.storage_path),
				mime: String(m.mime ?? 'image/jpeg'),
				altText: String(m.alt_text ?? '')
			}))
		},
		{ headers: NO_STORE }
	);
};

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	let body: Record<string, unknown> = {};
	try {
		body = (await event.request.json()) as Record<string, unknown>;
	} catch {
		// Optional JSON body
	}

	try {
		const [runtime, providerEnv] = await Promise.all([
			getEmbeddedSignalRuntime(),
			resolveSignalProviderEnv()
		]);
		const depth =
			body.depth === 'standard' || body.depth === 'exhaustive' ? body.depth : 'deep';
		const detail = await runTopicResearch(runtime.db, event.params.id, {
			workspaceRoot: runtime.workspaceRoot,
			providerEnv,
			exaApiKey: providerEnv.exaApiKey,
			depth,
			compId: typeof body.compId === 'string' ? body.compId : null,
			showTitle: typeof body.showTitle === 'string' ? body.showTitle : null,
			actor: 'studio-operator'
		});
		const frontier = await listTopicFrontier(runtime.db, event.params.id);
		clearResearchValidationCache();
		return json({ ok: true, detail, frontier }, { headers: NO_STORE });
	} catch (error) {
		if (error instanceof SignalCoreError) {
			return localApiError(error.code, error.status, error.message);
		}
		return localApiError(
			'signal_run_failed',
			500,
			error instanceof Error ? error.message : 'Research Monster run failed.'
		);
	}
};
