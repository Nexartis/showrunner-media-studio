// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	getShowrunnerDownloadManager,
	type EnqueueDownloadInput
} from '$lib/server/showrunner-downloads';
import { isResponse, localApiError, requireLocalControlPlane } from '../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const GET: RequestHandler = (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const manager = getShowrunnerDownloadManager();
	return json({ ok: true, ...manager.getSnapshot() }, { headers: NO_STORE });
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

	const manager = getShowrunnerDownloadManager();
	const action = typeof body.action === 'string' ? body.action.trim() : 'enqueue';

	if (action === 'enqueue') {
		const rawItems = Array.isArray(body.items) ? body.items : [];
		const items: EnqueueDownloadInput[] = rawItems
			.filter((entry): entry is Record<string, unknown> =>
				Boolean(entry && typeof entry === 'object')
			)
			.map((entry) => ({
				contentDid: typeof entry.contentDid === 'string' ? entry.contentDid : '',
				mediaDid: typeof entry.mediaDid === 'string' ? entry.mediaDid : undefined,
				title: typeof entry.title === 'string' ? entry.title : '',
				creatorName: typeof entry.creatorName === 'string' ? entry.creatorName : undefined,
				creatorEmail: typeof entry.creatorEmail === 'string' ? entry.creatorEmail : undefined,
				creatorDid: typeof entry.creatorDid === 'string' ? entry.creatorDid : undefined,
				description: typeof entry.description === 'string' ? entry.description : undefined,
				keywords: Array.isArray(entry.keywords)
					? entry.keywords.filter((tag): tag is string => typeof tag === 'string')
					: undefined,
				genre: typeof entry.genre === 'string' ? entry.genre : undefined,
				sourceType: (entry.sourceType === 'ocmeco' ? 'ocmeco' : 'showrunner') as
					'showrunner' | 'ocmeco',
				sourceBaseUrl: typeof entry.sourceBaseUrl === 'string' ? entry.sourceBaseUrl : undefined,
				sourceName: typeof entry.sourceName === 'string' ? entry.sourceName : undefined,
				kind: (entry.kind === 'branded' ? 'branded' : 'original') as 'original' | 'branded'
			}))
			.filter((entry) => entry.contentDid.length > 0);

		if (items.length === 0) {
			return localApiError(
				'download_items_required',
				400,
				'Provide at least one submission with a contentDid to download.'
			);
		}
		const result = manager.enqueue(items);
		if (!result.ok) {
			return localApiError(
				result.code ?? 'download_enqueue_failed',
				401,
				result.message ?? 'Connect your Showrunner before starting downloads.'
			);
		}
		return json(
			{
				ok: true,
				added: result.added,
				skipped: result.skipped,
				...result.snapshot
			},
			{ headers: NO_STORE }
		);
	}

	if (action === 'retry') {
		const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : undefined;
		return json({ ok: true, ...manager.retry(id) }, { headers: NO_STORE });
	}

	if (action === 'cancel') {
		const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : undefined;
		return json({ ok: true, ...manager.cancel(id) }, { headers: NO_STORE });
	}

	if (action === 'clear_finished') {
		const onlyErrorCodes = Array.isArray(body.onlyErrorCodes)
			? body.onlyErrorCodes.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
			: undefined;
		return json({ ok: true, ...manager.clearFinished(onlyErrorCodes ? { onlyErrorCodes } : undefined) }, { headers: NO_STORE });
	}

	if (action === 'open_folder') {
		const path = typeof body.path === 'string' ? body.path : null;
		const opened = manager.openFolder(path);
		if (!opened.ok) {
			return localApiError('open_folder_failed', 500, opened.message ?? 'Unable to open folder.');
		}
		return json({ ok: true, path: opened.path }, { headers: NO_STORE });
	}

	return localApiError(
		'unsupported_action',
		400,
		'Action must be one of: enqueue, retry, cancel, clear_finished, open_folder.'
	);
};
