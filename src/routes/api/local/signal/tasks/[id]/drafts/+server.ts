// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { generateDraftsForTask, SignalCoreError } from '@nexartis/signal-core';
import { getEmbeddedSignalRuntime } from '$lib/server/signal-runtime';
import { isResponse, localApiError, requireLocalControlPlane } from '../../../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	try {
		const runtime = await getEmbeddedSignalRuntime();
		const drafts = await generateDraftsForTask(runtime.db, event.params.id, 'studio-operator');
		return json({ ok: true, drafts }, { headers: NO_STORE });
	} catch (error) {
		if (error instanceof SignalCoreError) {
			return localApiError(error.code, error.status, error.message);
		}
		return localApiError(
			'signal_drafts_failed',
			500,
			error instanceof Error ? error.message : 'Draft generation failed.'
		);
	}
};
