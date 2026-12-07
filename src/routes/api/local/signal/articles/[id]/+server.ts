// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	approveArticle,
	reopenArticle,
	reviewArticleQuality,
	saveArticleRevision,
	SignalCoreError,
	submitArticleForReview
} from '@nexartis/signal-core';
import { getEmbeddedSignalRuntime } from '$lib/server/signal-runtime';
import { isResponse, localApiError, requireLocalControlPlane } from '../../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const PUT: RequestHandler = async (event) => {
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
		const article = await saveArticleRevision(runtime.db, event.params.id, {
			...(typeof body.title === 'string' ? { title: body.title } : {}),
			...(typeof body.dek === 'string' ? { dek: body.dek } : {}),
			...(typeof body.body === 'string' ? { body: body.body } : {}),
			...(typeof body.note === 'string' ? { note: body.note } : {}),
			actor: 'studio-operator'
		});
		return json({ ok: true, article }, { headers: NO_STORE });
	} catch (error) {
		if (error instanceof SignalCoreError) {
			return localApiError(error.code, error.status, error.message);
		}
		return localApiError(
			'signal_article_save_failed',
			500,
			error instanceof Error ? error.message : 'Could not save article revision.'
		);
	}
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

	const action = typeof body.action === 'string' ? body.action.trim() : '';
	try {
		const runtime = await getEmbeddedSignalRuntime();
		if (action === 'quality') {
			const quality = await reviewArticleQuality(runtime.db, event.params.id, 'studio-operator');
			return json({ ok: true, quality }, { headers: NO_STORE });
		}
		if (action === 'submit') {
			const article = await submitArticleForReview(runtime.db, event.params.id, 'studio-operator');
			return json({ ok: true, article }, { headers: NO_STORE });
		}
		if (action === 'approve') {
			const article = await approveArticle(runtime.db, event.params.id, 'studio-operator');
			return json({ ok: true, article }, { headers: NO_STORE });
		}
		if (action === 'reopen') {
			const article = await reopenArticle(runtime.db, event.params.id, 'studio-operator');
			return json({ ok: true, article }, { headers: NO_STORE });
		}
		return localApiError('invalid_article_action', 400, `Unsupported article action: ${action}`);
	} catch (error) {
		if (error instanceof SignalCoreError) {
			return localApiError(error.code, error.status, error.message);
		}
		return localApiError(
			'signal_article_action_failed',
			500,
			error instanceof Error ? error.message : 'Article action failed.'
		);
	}
};
