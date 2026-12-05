// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getEntityKnowledgeCard } from '@nexartis/signal-core';
import { getEmbeddedSignalRuntime } from '$lib/server/signal-runtime';
import { isResponse, localApiError, requireLocalControlPlane } from '../../../_control-plane';

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const runtime = await getEmbeddedSignalRuntime();
	const card = await getEntityKnowledgeCard(runtime.db, decodeURIComponent(event.params.id));
	if (!card) {
		return localApiError('entity_not_found', 404, `Entity ${event.params.id} not found.`);
	}
	return json({ ok: true, card }, { headers: { 'cache-control': 'no-store' } });
};
