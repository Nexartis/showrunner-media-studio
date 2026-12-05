// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { deepenTopicFrontier, listTopicFrontier, SignalCoreError } from '@nexartis/signal-core';
import { clearResearchValidationCache } from '$lib/server/research-validation';
import { getEmbeddedSignalRuntime, resolveSignalProviderEnv } from '$lib/server/signal-runtime';
import { isResponse, localApiError, requireLocalControlPlane } from '../../../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const runtime = await getEmbeddedSignalRuntime();
	const frontier = await listTopicFrontier(runtime.db, event.params.id);
	return json({ ok: true, frontier }, { headers: NO_STORE });
};

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	let body: Record<string, unknown> = {};
	try {
		body = (await event.request.json()) as Record<string, unknown>;
	} catch {
		// Optional body
	}

	try {
		const [runtime, providerEnv] = await Promise.all([
			getEmbeddedSignalRuntime(),
			resolveSignalProviderEnv()
		]);
		const maxUrls = typeof body.maxUrls === 'number' ? body.maxUrls : 4;
		const result = await deepenTopicFrontier(runtime.db, event.params.id, {
			workspaceRoot: runtime.workspaceRoot,
			providerEnv,
			exaApiKey: providerEnv.exaApiKey,
			maxUrls,
			compId: typeof body.compId === 'string' ? body.compId : null,
			showTitle: typeof body.showTitle === 'string' ? body.showTitle : null
		});
		const frontier = await listTopicFrontier(runtime.db, event.params.id);
		clearResearchValidationCache();
		return json({ ok: true, ...result, frontier }, { headers: NO_STORE });
	} catch (error) {
		if (error instanceof SignalCoreError) {
			return localApiError(error.code, error.status, error.message);
		}
		return localApiError(
			'signal_deepen_failed',
			500,
			error instanceof Error ? error.message : 'Recursive frontier deepen failed.'
		);
	}
};
