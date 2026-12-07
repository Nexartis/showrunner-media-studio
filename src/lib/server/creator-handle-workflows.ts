// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Shared Creator Handle Discovery & Multi-Source Attribution Sync Workflows.
// Consumed by both `/api/branding/creators` and Agent OS MCP actions.

import { createOrFindTopic, extractSocialHandles, runTopicResearch } from '@nexartis/signal-core';
import { listBrandingReviews, saveBrandingReview } from './branding-service';
import {
	listCreatorAttributions,
	normalizeCreatorKey,
	rankSocialHandles,
	syncAttributionsFromSignalDb,
	upsertCreatorAttribution,
	type CreatorHandleCandidate
} from './creator-attributions';
import { fetchUnifiedMultiSourceCatalog } from './multi-source-catalog';
import { clearResearchValidationCache, resolveExaApiKey } from './research-validation';
import { getEmbeddedSignalRuntime, resolveSignalProviderEnv } from './signal-runtime';
import { getShowrunnerAutopilot } from './showrunner-autopilot';

export function cascadeHandleToCreatorVideos(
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
				handle: handle.trim(),
				platform: platform || item.label.platform || 'X',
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

export async function researchCreatorHandle(
	artist: string,
	featuredWork = ''
): Promise<{
	artist: string;
	topicId: string;
	candidates: CreatorHandleCandidate[];
	sources: Array<{ url: string; title?: string }>;
	exaConfigured: boolean;
}> {
	const cleanArtist = artist.trim();
	const cleanWork = featuredWork.trim();
	const sigRuntime = await getEmbeddedSignalRuntime();
	const { topic } = await createOrFindTopic(sigRuntime.db, {
		subject: cleanArtist,
		topicKind: 'new-creator',
		featuredWork: cleanWork,
		notes: `Targeted social attribution discovery for ${cleanArtist}${cleanWork ? ` ("${cleanWork}")` : ''}.`
	});
	const providerEnv = await resolveSignalProviderEnv();
	const detail = await runTopicResearch(sigRuntime.db, topic.id, {
		workspaceRoot: sigRuntime.workspaceRoot,
		exaApiKey: providerEnv.exaApiKey ?? resolveExaApiKey(),
		providerEnv,
		actor: 'branding-handle-research'
	});
	clearResearchValidationCache();
	getShowrunnerAutopilot().markKnowledgeGraphDirty();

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
			displayName: cleanArtist,
			handle: candidates[0].handle,
			platform: candidates[0].platform,
			allHandles: candidates,
			sourceUrl: candidates[0].sourceUrl,
			verificationSource: 'signal',
			overwriteCurator: false
		});
	}

	return {
		artist: cleanArtist,
		topicId: detail.id,
		candidates,
		sources: detail.sources.slice(0, 8),
		exaConfigured: Boolean(resolveExaApiKey())
	};
}

export async function syncAllCreatorAttributions(
	runtime: Record<string, unknown>,
	fetchFn?: typeof fetch
): Promise<{
	scannedDocs: number;
	syncedFromSignal: string[];
	syncedFromSubmissions: string[];
	updatedShas: string[];
	updatedVideosCount: number;
}> {
	const fromSignal = await syncAttributionsFromSignalDb();
	const fromSubmissions: string[] = [];

	try {
		const live = await fetchUnifiedMultiSourceCatalog({ fetchFn });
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

	const uniqueShas = [...new Set(allUpdatedShas)];
	return {
		scannedDocs: fromSignal.scannedDocs,
		syncedFromSignal: fromSignal.syncedCreators,
		syncedFromSubmissions: [...new Set(fromSubmissions)],
		updatedShas: uniqueShas,
		updatedVideosCount: uniqueShas.length
	};
}
