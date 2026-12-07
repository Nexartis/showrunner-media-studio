// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getIssueWorkspace } from '@nexartis/signal-core';
import { getEmbeddedSignalRuntime } from '$lib/server/signal-runtime';
import { isResponse, localApiError, requireLocalControlPlane } from '../../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const issueNumber = Number(event.params.number);
	if (!Number.isInteger(issueNumber) || issueNumber < 1) {
		return localApiError('invalid_issue_number', 400, 'Issue number must be a positive integer.');
	}

	try {
		const runtime = await getEmbeddedSignalRuntime();
		const workspace = await getIssueWorkspace(runtime.db, issueNumber);
		if (!workspace) {
			return localApiError('issue_not_found', 404, `SIGNAL issue ${issueNumber} not found.`);
		}
		return json({ ok: true, workspace }, { headers: NO_STORE });
	} catch (error) {
		return localApiError(
			'signal_issue_failed',
			500,
			error instanceof Error ? error.message : 'Unable to load SIGNAL issue workspace.'
		);
	}
};
