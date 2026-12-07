// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { decideEntityMergeProposal, listOntologyGraph } from '@nexartis/signal-core';
import { getEmbeddedSignalRuntime } from '$lib/server/signal-runtime';
import { isResponse, localApiError, requireLocalControlPlane } from '../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const runtime = await getEmbeddedSignalRuntime();
	const entityType = event.url.searchParams.get('type')?.trim() || null;
	const graph = await listOntologyGraph(runtime.db, { entityType, limit: 150 });
	return json({ ok: true, ...graph }, { headers: NO_STORE });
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

	const proposalId = typeof body.proposalId === 'string' ? body.proposalId.trim() : '';
	const decision = body.decision;
	if (
		!proposalId ||
		(decision !== 'approve' && decision !== 'reject' && decision !== 'reverse')
	) {
		return localApiError(
			'invalid_merge_decision',
			400,
			'proposalId and decision (approve | reject | reverse) are required.'
		);
	}

	const runtime = await getEmbeddedSignalRuntime();
	const result = await decideEntityMergeProposal(runtime.db, proposalId, decision, 'studio-operator');
	if (!result.ok) {
		return localApiError(result.status, 404, `Merge proposal ${proposalId} could not be updated.`);
	}
	const graph = await listOntologyGraph(runtime.db, { limit: 150 });
	return json({ ok: true, decision: result.status, ...graph }, { headers: NO_STORE });
};
