// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Creator Attribution Directory & 1-Click Social Handle Discovery API.
// GET  /api/branding/creators -> unified per-creator directory merged with live video counts
// POST /api/branding/creators ->
//   - action: 'save'     -> upsert creator handle, optionally cascade to all videos & re-brand
//   - action: 'research' -> focused multi-platform SIGNAL lookup returning ranked handle candidates
//   - action: 'sync_all' -> harvest handles from SIGNAL dossiers + Showrunner descriptions & cascade

import * as env from '$app/env/private';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createOrFindTopic, extractSocialHandles, runTopicResearch } from '@nexartis/signal-core';
import {
	listBrandingReviews,
	saveBrandingReview,
	startRebrandJob
} from '$lib/server/branding-service';
import {
	listCreatorAttributions,
	normalizeAttributionHandle,
	normalizeCreatorKey,
	rankSocialHandles,
	syncAttributionsFromSignalDb,
	upsertCreatorAttribution,
	type CreatorHandleCandidate
} from '$lib/server/creator-attributions';
import { fetchUnifiedMultiSourceCatalog } from '$lib/server/multi-source-catalog';
import { clearResearchValidationCache, resolveExaApiKey } from '$lib/server/research-validation';
import { getEmbeddedSignalRuntime } from '$lib/server/signal-runtime';
import { isResponse, localApiError, requireLocalControlPlane } from '../../local/_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export interface CreatorDirectoryEntry {
	creatorKey: string;
	displayName: string;
	primaryHandle: string;
	primaryPlatform: string;
	allHandles: CreatorHandleCandidate[];
	verificationSource: string;
	videoCount: number;
	missingHandleCount: number;
	brandedCount: number;
	sampleTitles: string[];
	updatedAt: string | null;
}

function buildCreatorDirectory(runtime: Record<string, unknown>): {
	creators: CreatorDirectoryEntry[];
	summary: { totalCreators: number; attributedCreators: number; missingCreators: number; missingVideos: number };
} {
	const registry = new Map(listCreatorAttributions().map((r) => [r.creatorKey, r]));
	const reviews = listBrandingReviews(runtime);
	const real = reviews.items.filter((i) => !i.isTest);
	const byKey = new Map<string, CreatorDirectoryEntry>();

	for (const item of real) {
		const artist = item.label.artist.trim() || 'AIMVS Creator';
		const key = normalizeCreatorKey(artist);
		if (!key) continue;
		const reg = registry.get(key);
		let entry = byKey.get(key);
		if (!entry) {
			entry = {
				creatorKey: key,
				displayName: reg?.displayName || artist,
				primaryHandle: reg?.primaryHandle || item.label.handle || '',
				primaryPlatform: reg?.primaryPlatform || item.label.platform || 'X',
				allHandles: reg?.allHandles ?? [],
				verificationSource: reg?.verificationSource ?? (item.label.handle ? 'curator' : 'unverified'),
				videoCount: 0,
				missingHandleCount: 0,
				brandedCount: 0,
				sampleTitles: [],
				updatedAt: reg?.updatedAt ?? item.updatedAt
			};
			byKey.set(key, entry);
		}
		entry.videoCount += 1;
		if (!item.label.handle.trim()) entry.missingHandleCount += 1;
		if (item.brandedPath) entry.brandedCount += 1;
		if (entry.sampleTitles.length < 4) entry.sampleTitles.push(item.label.title);
		if (!entry.primaryHandle && item.label.handle.trim()) {
			entry.primaryHandle = item.label.handle.trim();
			entry.primaryPlatform = item.label.platform || 'X';
		}
	}

	const creators = [...byKey.values()].sort(
		(a, b) =>
			(a.missingHandleCount > 0 ? 0 : 1) - (b.missingHandleCount > 0 ? 0 : 1) ||
			b.videoCount - a.videoCount ||
			a.displayName.localeCompare(b.displayName)
	);

	return {
		creators,
		summary: {
			totalCreators: creators.length,
			attributedCreators: creators.filter((c) => Boolean(c.primaryHandle)).length,
			missingCreators: creators.filter((c) => !c.primaryHandle).length,
			missingVideos: real.filter((i) => !i.label.handle.trim()).length
		}
	};
}

function cascadeHandleToCreatorVideos(
	runtime: Record<string, unknown>,
	artistName: string,
	handle: string,
	platform: string,
	overwriteExisting = false
): { updatedShas: string[]; skippedCount: number } {
	const targetKey = normalizeCreatorKey(artistName);
	if (!targetKey || !handle.trim()) return { updatedShas: [], skippedCount: 0 };

	const reviews = listBrandingReviews(runtime);
	const updatedShas: string[] = [];
	let skippedCount = 0;

	for (const item of reviews.items) {
		if (item.isTest || item.probeError) continue;
		if (normalizeCreatorKey(item.label.artist) !== targetKey) continue;
		if (!overwriteExisting && item.label.handle.trim() === handle.trim()) continue;
		if (!overwriteExisting && item.label.handle.trim() && item.label.handle.trim() !== handle.trim()) {
			continue;
		}
		try {
			const nextDecision =
				item.decision === 'needs_correction' &&
				['verified', 'needs_review'].includes(item.researchStatus)
					? 'approved'
					: item.decision;
			saveBrandingReview(runtime, {
				sourceSha256: item.sourceSha256,
				sourcePath: item.filePath,
				title: item.label.title,
				artist: item.label.artist,
				handle,
				platform,
				template: item.label.template || 'collection-standard',
				decision: nextDecision,
				note: item.note,
				reviewerName: item.reviewerName || 'Curator',
				expectedUpdatedAt: item.updatedAt
			});
			updatedShas.push(item.sourceSha256);
		} catch {
			skippedCount += 1;
		}
	}

	return { updatedShas, skippedCount };
}

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	try {
		const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
		const dir = buildCreatorDirectory(runtime);
		return json({ ok: true, ...dir }, { headers: NO_STORE });
	} catch (error) {
		return localApiError(
			'creators_directory_failed',
			500,
			error instanceof Error ? error.message : 'Unable to load creator directory.'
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

	const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
	const action = typeof body.action === 'string' ? body.action.trim() : '';

	if (action === 'save') {
		const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
		const rawHandle = typeof body.handle === 'string' ? body.handle.trim() : '';
		const rawPlatform = typeof body.platform === 'string' ? body.platform.trim() : 'X';
		const cascade = body.cascade !== false;
		const rebrand = body.rebrand === true;
		const overwriteExisting = body.overwriteExisting === true;

		if (!displayName) {
			return localApiError('creator_name_required', 400, 'Creator name is required.');
		}
		const normalized = normalizeAttributionHandle(rawHandle, rawPlatform);
		if (!normalized) {
			return localApiError(
				'branding_handle_invalid',
				422,
				'Enter a valid handle like X: @handle, YT: @handle, IG: @handle, TikTok: @handle, Suno: @handle, or paste a profile URL.'
			);
		}

		const saved = upsertCreatorAttribution({
			displayName,
			handle: normalized.handle,
			platform: normalized.platform,
			verificationSource: 'curator',
			overwriteCurator: true
		});

		let updatedShas: string[] = [];
		let skippedCount = 0;
		if (cascade) {
			const res = cascadeHandleToCreatorVideos(
				runtime,
				displayName,
				normalized.handle,
				normalized.platform,
				overwriteExisting
			);
			updatedShas = res.updatedShas;
			skippedCount = res.skippedCount;
		}

		let job = null;
		if (rebrand && updatedShas.length > 0) {
			try {
				job = startRebrandJob(runtime, updatedShas, { includeNeedsCorrection: true });
			} catch {
				// Re-brand may wait if another render is already active or validation is pending.
			}
		}

		const dir = buildCreatorDirectory(runtime);
		return json(
			{
				ok: true,
				attribution: saved,
				updatedCount: updatedShas.length,
				skippedCount,
				job,
				...dir
			},
			{ headers: NO_STORE }
		);
	}

	if (action === 'research') {
		const artist = typeof body.artist === 'string' ? body.artist.trim() : '';
		const featuredWork = typeof body.featuredWork === 'string' ? body.featuredWork.trim() : '';
		if (!artist) {
			return localApiError('artist_required', 400, 'Artist name is required for handle research.');
		}

		try {
			const sigRuntime = await getEmbeddedSignalRuntime();
			const { topic } = await createOrFindTopic(sigRuntime.db, {
				subject: artist,
				topicKind: 'new-creator',
				featuredWork,
				notes: `Targeted social attribution discovery for ${artist}${featuredWork ? ` ("${featuredWork}")` : ''}.`
			});
			const detail = await runTopicResearch(sigRuntime.db, topic.id, {
				workspaceRoot: sigRuntime.workspaceRoot,
				exaApiKey: resolveExaApiKey(),
				actor: 'branding-handle-research'
			});
			clearResearchValidationCache();

			const candidates: CreatorHandleCandidate[] = rankSocialHandles(
				detail.extractedHandles.map((h) => ({
					handle: h.handle,
					platform: h.platform,
					sourceUrl: detail.sources.find((s) =>
						s.url.toLowerCase().includes(h.handle.split('@')[1]?.toLowerCase() ?? '___')
					)?.url
				}))
			);

			if (candidates.length > 0) {
				upsertCreatorAttribution({
					displayName: artist,
					handle: candidates[0].handle,
					platform: candidates[0].platform,
					allHandles: candidates,
					sourceUrl: candidates[0].sourceUrl,
					verificationSource: 'signal',
					overwriteCurator: false
				});
			}

			return json(
				{
					ok: true,
					artist,
					topicId: detail.id,
					candidates,
					sources: detail.sources.slice(0, 8),
					exaConfigured: Boolean(resolveExaApiKey())
				},
				{ headers: NO_STORE }
			);
		} catch (error) {
			return localApiError(
				'handle_research_failed',
				502,
				error instanceof Error ? error.message : 'Handle discovery failed.'
			);
		}
	}

	if (action === 'sync_all') {
		const rebrand = body.rebrand === true;
		try {
			const fromSignal = await syncAttributionsFromSignalDb();
			const fromSubmissions: string[] = [];

			// Also harvest any social handles present in live Showrunner/OCMECO submission descriptions
			try {
				const live = await fetchUnifiedMultiSourceCatalog({ fetchFn: event.fetch });
				if (live.source === 'live') {
					for (const item of live.items) {
						if (!item.description?.trim()) continue;
						const found = rankSocialHandles(extractSocialHandles(item.description));
						if (found.length === 0) continue;
						const saved = upsertCreatorAttribution({
							displayName: item.creatorName,
							creatorDid: item.creatorDid,
							creatorEmail: item.creatorEmail,
							handle: found[0].handle,
							platform: found[0].platform,
							allHandles: found,
							verificationSource: 'submission',
							overwriteCurator: false
						});
						if (saved?.primaryHandle) {
							fromSubmissions.push(`${saved.displayName} (${saved.primaryHandle})`);
						}
					}
				}
			} catch {
				// Live Showrunner may be offline; SIGNAL dossier sync still succeeds.
			}

			// Cascade every known creator attribution to any blank-handle videos on disk
			const allAttr = listCreatorAttributions();
			const allUpdatedShas: string[] = [];
			for (const attr of allAttr) {
				if (!attr.primaryHandle) continue;
				const { updatedShas } = cascadeHandleToCreatorVideos(
					runtime,
					attr.displayName,
					attr.primaryHandle,
					attr.primaryPlatform,
					false
				);
				allUpdatedShas.push(...updatedShas);
			}

			let job = null;
			if (rebrand && allUpdatedShas.length > 0) {
				try {
					job = startRebrandJob(runtime, [...new Set(allUpdatedShas)], {
						includeNeedsCorrection: true
					});
				} catch {
					// Ignore if render already running
				}
			}

			const dir = buildCreatorDirectory(runtime);
			return json(
				{
					ok: true,
					scannedDocs: fromSignal.scannedDocs,
					syncedFromSignal: fromSignal.syncedCreators,
					syncedFromSubmissions: [...new Set(fromSubmissions)],
					updatedVideosCount: allUpdatedShas.length,
					job,
					...dir
				},
				{ headers: NO_STORE }
			);
		} catch (error) {
			return localApiError(
				'creators_sync_failed',
				500,
				error instanceof Error ? error.message : 'Unable to sync creator attributions.'
			);
		}
	}

	return localApiError('unknown_action', 400, 'Expected action: save, research, or sync_all.');
};
