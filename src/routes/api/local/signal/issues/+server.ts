// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createIssue, listIssues, SignalCoreError } from '@nexartis/signal-core';
import { getEmbeddedSignalRuntime } from '$lib/server/signal-runtime';
import { isResponse, localApiError, requireLocalControlPlane } from '../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const runtime = await getEmbeddedSignalRuntime();
	const issues = await listIssues(runtime.db);
	return json({ ok: true, issues }, { headers: NO_STORE });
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
		const runtime = await getEmbeddedSignalRuntime();
		const issue = await createIssue(runtime.db, {
			title: typeof body.title === 'string' ? body.title : '',
			mission: typeof body.mission === 'string' ? body.mission : '',
			...(typeof body.issueNumber === 'number' ? { issueNumber: body.issueNumber } : {})
		});
		return json({ ok: true, issue }, { headers: NO_STORE });
	} catch (error) {
		if (error instanceof SignalCoreError) {
			return localApiError(error.code, error.status, error.message);
		}
		return localApiError(
			'signal_issue_create_failed',
			500,
			error instanceof Error ? error.message : 'Could not create SIGNAL magazine issue.'
		);
	}
};
