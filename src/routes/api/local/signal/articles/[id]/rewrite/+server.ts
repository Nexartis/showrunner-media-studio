// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { rewriteArticleSelection } from '@nexartis/signal-core';
import { resolveSignalProviderEnv } from '$lib/server/signal-runtime';
import { isResponse, localApiError, requireLocalControlPlane } from '../../../../_control-plane';

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	let body: Record<string, unknown>;
	try {
		body = (await event.request.json()) as Record<string, unknown>;
	} catch {
		return localApiError('invalid_json', 400, 'Request body must be valid JSON.');
	}

	const text = typeof body.text === 'string' ? body.text.trim() : '';
	if (!text) return localApiError('text_required', 400, 'Select text to rewrite.');

	const preset =
		body.preset === 'remove_hype' ||
		body.preset === 'ground_citation' ||
		body.preset === 'punch_dek'
			? body.preset
			: 'tighten';

	const citations = Array.isArray(body.citations)
		? body.citations
				.filter(
					(c): c is { label: string; url: string } =>
						Boolean(c && typeof c === 'object' && typeof c.label === 'string' && typeof c.url === 'string')
				)
				.slice(0, 8)
		: undefined;

	const providerEnv = await resolveSignalProviderEnv();
	const result = await rewriteArticleSelection(providerEnv, { text, preset, citations });
	return json({ ok: true, ...result }, { headers: { 'cache-control': 'no-store' } });
};
