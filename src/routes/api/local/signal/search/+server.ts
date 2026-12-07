// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { hybridSearchChunks, searchSignalCorpus } from '@nexartis/signal-core';
import { getEmbeddedSignalRuntime } from '$lib/server/signal-runtime';
import { isResponse, requireLocalControlPlane } from '../../_control-plane';

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const q = event.url.searchParams.get('q')?.trim() ?? '';
	const topicId = event.url.searchParams.get('topicId')?.trim() || null;
	if (!q) return json({ ok: true, hits: [], hybridHits: [] }, { headers: { 'cache-control': 'no-store' } });

	const runtime = await getEmbeddedSignalRuntime();
	const [hits, hybridHits] = await Promise.all([
		searchSignalCorpus(runtime.db, { query: q, limit: 20 }),
		hybridSearchChunks(runtime.db, q, { topicId, limit: 15 })
	]);
	return json({ ok: true, hits, hybridHits }, { headers: { 'cache-control': 'no-store' } });
};
