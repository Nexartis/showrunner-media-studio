// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// 1-Click "Verify & Sync to Brand Review" bridge:
// Writes a verified SIGNAL handle into creator-attributions SQLite, cascades
// it to matching non-held videos in Brand & Label, marks the SIGNAL dossier
// verified, and stamps creator_entity_links.synced_to_branding_at.

import * as privateEnv from '$app/env/private';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { entityIdFor, getTopicDetail } from '@nexartis/signal-core';
import { listBrandingReviews, saveBrandingReview } from '$lib/server/branding-service';
import {
	normalizeAttributionHandle,
	normalizeCreatorKey,
	upsertCreatorAttribution
} from '$lib/server/creator-attributions';
import { clearResearchValidationCache } from '$lib/server/research-validation';
import { getEmbeddedSignalRuntime } from '$lib/server/signal-runtime';
import { isResponse, localApiError, requireLocalControlPlane } from '../../../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	let body: Record<string, unknown> = {};
	try {
		body = (await event.request.json()) as Record<string, unknown>;
	} catch {
		// Optional body
	}

	const runtime = await getEmbeddedSignalRuntime();
	const detail = await getTopicDetail(runtime.db, event.params.id);
	if (!detail) {
		return localApiError('topic_not_found', 404, `Research topic ${event.params.id} not found.`);
	}

	const chosenHandleRaw =
		typeof body.handle === 'string' && body.handle.trim()
			? body.handle.trim()
			: detail.extractedHandles[0]?.handle ?? '';
	const chosenPlatform =
		typeof body.platform === 'string' && body.platform.trim()
			? body.platform.trim()
			: detail.extractedHandles[0]?.platform ?? 'X';

	const normalized = normalizeAttributionHandle(chosenHandleRaw, chosenPlatform);
	if (!normalized) {
		return localApiError(
			'handle_missing',
			400,
			'No verified social handle available to sync for this creator.'
		);
	}

	const creatorKey = normalizeCreatorKey(detail.subject);
	const now = new Date().toISOString();

	const allHandles = detail.extractedHandles
		.map((h) => {
			const parsed = normalizeAttributionHandle(h.handle, h.platform);
			return parsed
				? {
						handle: parsed.handle,
						platform: parsed.platform,
						source: 'signal_research'
					}
				: null;
		})
		.filter((v): v is { handle: string; platform: string; source: string } => v !== null);

	upsertCreatorAttribution({
		displayName: detail.subject,
		handle: normalized.handle,
		platform: normalized.platform,
		allHandles,
		verificationSource: 'signal',
		overwriteCurator: body.forceOverwrite === true
	});

	// Cascade to matching videos in Brand & Label (skip already-approved overrides unless forced)
	const runtimeEnv = { ...privateEnv, ...(typeof process !== 'undefined' ? process.env : {}) };
	const forceOverwrite = body.forceOverwrite === true;
	let cascadedClips = 0;
	try {
		const reviews = listBrandingReviews(runtimeEnv);
		for (const item of reviews.items) {
			if (item.isTest || ['held', 'rejected'].includes(item.decision)) continue;
			if (normalizeCreatorKey(item.label.artist) !== creatorKey) continue;
			const existing = item.label.handle.trim();
			if (existing && item.decision === 'approved' && !forceOverwrite) continue;
			if (existing.toLowerCase() === normalized.handle.toLowerCase()) continue;
			saveBrandingReview(runtimeEnv, {
				sourceSha256: item.sourceSha256,
				sourcePath: item.filePath,
				title: item.label.title,
				artist: item.label.artist,
				handle: normalized.handle,
				platform: normalized.platform,
				template: item.label.template || 'collection-standard',
				decision: item.decision,
				note: item.note,
				reviewerName: item.reviewerName || 'SIGNAL',
				expectedUpdatedAt: item.updatedAt
			});
			cascadedClips += 1;
		}
	} catch {
		// Best-effort cascade if branding store isn't initialized yet
	}

	if (detail.doc?.slug) {
		await runtime.db
			.prepare(
				`UPDATE research_documents SET research_status = 'verified', updated_at = ? WHERE doc_slug = ?`
			)
			.bind(now, detail.doc.slug)
			.run();
	}
	await runtime.db
		.prepare(`UPDATE research_topics SET status = 'draft_ready', updated_at = ? WHERE id = ?`)
		.bind(now, detail.id)
		.run();
	await runtime.db
		.prepare(
			`UPDATE creator_entity_links
			 SET primary_handle = ?, primary_platform = ?, verified_by = 'operator', synced_to_branding_at = ?, updated_at = ?
			 WHERE entity_id = ? OR creator_key = ?`
		)
		.bind(
			normalized.handle,
			normalized.platform,
			now,
			now,
			entityIdFor('creator', detail.subject),
			creatorKey
		)
		.run();

	clearResearchValidationCache();

	return json(
		{
			ok: true,
			creator: detail.subject,
			handle: normalized.handle,
			platform: normalized.platform,
			cascadedClips,
			syncedAt: now
		},
		{ headers: NO_STORE }
	);
};
