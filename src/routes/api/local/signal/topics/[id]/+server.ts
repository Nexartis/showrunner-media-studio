// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getTopicDetail, runTopicResearch, SignalCoreError } from '@nexartis/signal-core';
import { clearResearchValidationCache, resolveExaApiKey } from '$lib/server/research-validation';
import { getEmbeddedSignalRuntime } from '$lib/server/signal-runtime';
import { isResponse, localApiError, requireLocalControlPlane } from '../../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const runtime = await getEmbeddedSignalRuntime();
	const detail = await getTopicDetail(runtime.db, event.params.id);
	if (!detail) {
		return localApiError('topic_not_found', 404, `Research topic ${event.params.id} not found.`);
	}
	return json({ ok: true, detail }, { headers: NO_STORE });
};

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	try {
		const runtime = await getEmbeddedSignalRuntime();
		const detail = await runTopicResearch(runtime.db, event.params.id, {
			workspaceRoot: runtime.workspaceRoot,
			exaApiKey: resolveExaApiKey(),
			actor: 'studio-operator'
		});
		clearResearchValidationCache();
		return json({ ok: true, detail }, { headers: NO_STORE });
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
