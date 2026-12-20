// SPDX-License-Identifier: MIT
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
import {
	listBrandingReviews,
	startRebrandJob
} from '$lib/server/branding-service';
import {
	isTrustedAttributionSource,
	listCreatorAttributions,
	normalizeAttributionHandle,
	normalizeCreatorKey,
	upsertCreatorAttribution,
	type CreatorHandleCandidate
} from '$lib/server/creator-attributions';
import {
	cascadeHandleToCreatorVideos,
	researchCreatorHandle,
	syncAllCreatorAttributions
} from '$lib/server/creator-handle-workflows';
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
		const artist = item.label.artist.trim() || 'Unknown Creator';
		const key = normalizeCreatorKey(artist);
		if (!key) continue;
		const rawReg = registry.get(key);
		const reg =
			rawReg && isTrustedAttributionSource(rawReg.verificationSource) ? rawReg : undefined;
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
		const creatorDid = typeof body.creatorDid === 'string' ? body.creatorDid.trim() : '';
		if (!artist) {
			return localApiError('artist_required', 400, 'Artist name is required for handle research.');
		}

		try {
			const res = await researchCreatorHandle(artist, featuredWork, creatorDid);
			return json({ ok: true, ...res }, { headers: NO_STORE });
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
			const synced = await syncAllCreatorAttributions(runtime, event.fetch);

			let job = null;
			if (rebrand && synced.updatedShas.length > 0) {
				try {
					job = startRebrandJob(runtime, synced.updatedShas, {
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
					scannedDocs: synced.scannedDocs,
					syncedFromSignal: synced.syncedFromSignal,
					syncedFromSubmissions: synced.syncedFromSubmissions,
					updatedVideosCount: synced.updatedVideosCount,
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
