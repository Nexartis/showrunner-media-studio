// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { updateIssueEdition } from '@nexartis/signal-core';
import { getEmbeddedSignalRuntime } from '$lib/server/signal-runtime';
import { isResponse, localApiError, requireLocalControlPlane } from '../../../../_control-plane';

export const PATCH: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const issueNumber = Number(event.params.number);
	if (!Number.isFinite(issueNumber) || issueNumber <= 0) {
		return localApiError('invalid_issue_number', 400, 'Issue number must be a positive integer.');
	}

	let body: Record<string, unknown>;
	try {
		body = (await event.request.json()) as Record<string, unknown>;
	} catch {
		return localApiError('invalid_json', 400, 'Request body must be valid JSON.');
	}

	const rawSpreads = Array.isArray(body.spreads) ? body.spreads : [];
	const spreads = rawSpreads
		.filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object' && typeof s.taskId === 'string'))
		.map((s, idx) => ({
			taskId: String(s.taskId),
			editorialSection: typeof s.editorialSection === 'string' ? s.editorialSection : undefined,
			spreadTemplate: typeof s.spreadTemplate === 'string' ? s.spreadTemplate : undefined,
			sortOrder: typeof s.sortOrder === 'number' ? s.sortOrder : idx
		}));

	const runtime = await getEmbeddedSignalRuntime();
	const workspace = await updateIssueEdition(runtime.db, issueNumber, {
		spreads,
		title: typeof body.title === 'string' ? body.title : undefined,
		mission: typeof body.mission === 'string' ? body.mission : undefined
	});
	if (!workspace) {
		return localApiError('issue_not_found', 404, `Issue ${issueNumber} not found.`);
	}
	return json({ ok: true, workspace }, { headers: { 'cache-control': 'no-store' } });
};
