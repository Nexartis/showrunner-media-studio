// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { probeSignalAdapters } from '@nexartis/signal-core';
import { getEmbeddedSignalRuntime, resolveSignalProviderEnv } from '$lib/server/signal-runtime';
import { isResponse, requireLocalControlPlane } from '../../_control-plane';

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const [runtime, providerEnv] = await Promise.all([
		getEmbeddedSignalRuntime(),
		resolveSignalProviderEnv()
	]);
	const adapters = await probeSignalAdapters(providerEnv);
	const counts = await runtime.db
		.prepare(
			`SELECT
				(SELECT COUNT(*) FROM research_entities) AS entities,
				(SELECT COUNT(*) FROM research_relationships) AS relationships,
				(SELECT COUNT(*) FROM research_entity_merge_proposals WHERE status = 'pending') AS pending_merges,
				(SELECT COUNT(*) FROM research_url_frontier WHERE status = 'queued') AS queued_frontier,
				(SELECT COUNT(*) FROM research_index_chunks) AS vector_chunks,
				(SELECT COUNT(*) FROM research_media) AS media_assets`
		)
		.first<Record<string, number>>();

	return json(
		{
			ok: true,
			dbPath: runtime.dbPath,
			adapters,
			graph: {
				entities: Number(counts?.entities ?? 0),
				relationships: Number(counts?.relationships ?? 0),
				pendingMerges: Number(counts?.pending_merges ?? 0),
				queuedFrontier: Number(counts?.queued_frontier ?? 0),
				vectorChunks: Number(counts?.vector_chunks ?? 0),
				mediaAssets: Number(counts?.media_assets ?? 0)
			}
		},
		{ headers: { 'cache-control': 'no-store' } }
	);
};
