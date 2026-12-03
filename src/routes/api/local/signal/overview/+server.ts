// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { listIssues, listSignalDocs, listTopics } from '@nexartis/signal-core';
import { isEmbeddedSignalMode, resolveSignalDeskUrl } from '$lib/server/research-validation';
import { getEmbeddedSignalRuntime } from '$lib/server/signal-runtime';
import { isResponse, localApiError, requireLocalControlPlane } from '../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	try {
		const runtime = await getEmbeddedSignalRuntime();
		const [topics, docs, issues] = await Promise.all([
			listTopics(runtime.db, { limit: 200 }),
			listSignalDocs(runtime.db, { limit: 200 }),
			listIssues(runtime.db)
		]);

		return json(
			{
				ok: true,
				mode: isEmbeddedSignalMode() ? 'embedded' : 'remote',
				url: resolveSignalDeskUrl(),
				dbPath: runtime.dbPath,
				workspaceRoot: runtime.workspaceRoot,
				exaConfigured: Boolean(
					process.env.EXA_API_KEY?.trim() || process.env.SIGNAL_EXA_API_KEY?.trim()
				),
				counts: {
					topics: topics.length,
					verifiedDocs: docs.filter((d) => d.researchStatus === 'verified').length,
					totalDocs: docs.length,
					issues: issues.length,
					publishedIssues: issues.filter((i) => i.status === 'published').length
				},
				topics,
				docs,
				issues
			},
			{ headers: NO_STORE }
		);
	} catch (error) {
		return localApiError(
			'signal_overview_failed',
			500,
			error instanceof Error ? error.message : 'Unable to load SIGNAL overview.'
		);
	}
};
