// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Shared Creator Handle Discovery & Multi-Source Attribution Sync Workflows.
// Consumed by both `/api/branding/creators` and Agent OS MCP actions.

import { createOrFindTopic, runTopicResearch } from '@nexartis/signal-core';
import { listBrandingReviews, saveBrandingReview } from './branding-service';
import {
	isTrustedAttributionSource,
	listCreatorAttributions,
	normalizeCreatorKey,
	rankSocialHandles,
	upsertCreatorAttribution,
	type CreatorHandleCandidate
} from './creator-attributions';
import { resolveCreatorSocialsFromDid } from './did-social-resolver';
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
	featuredWork = '',
	creatorDid = ''
): Promise<{
	artist: string;
	topicId: string;
	candidates: CreatorHandleCandidate[];
	sources: Array<{ url: string; title?: string }>;
	exaConfigured: boolean;
}> {
	const cleanArtist = artist.trim();
	const cleanWork = featuredWork.trim();
	const cleanDid = creatorDid.trim();

	// 1. Check authoritative creator DID document first when available
	const didCandidates: CreatorHandleCandidate[] = [];
	const didSources: Array<{ url: string; title?: string }> = [];
	if (cleanDid) {
		const didRes = await resolveCreatorSocialsFromDid(cleanDid);
		if (didRes.status === 'resolved_with_handles') {
			didCandidates.push(...didRes.allHandles);
			if (didRes.resolvedUrl) {
				didSources.push({ url: didRes.resolvedUrl, title: `OCME Creator DID (${cleanArtist})` });
			}
			upsertCreatorAttribution({
				displayName: cleanArtist || didRes.creatorName,
				creatorDid: cleanDid,
				handle: didRes.primaryHandle,
				platform: didRes.primaryPlatform,
				allHandles: didRes.allHandles,
				sourceUrl: didRes.resolvedUrl ?? undefined,
				verificationSource: 'did',
				overwriteCurator: false
			});
		}
	}

	// 2. Run on-demand SIGNAL lookup and return candidates for explicit operator selection.
	// Never silently persist unverified SIGNAL guesses as primary handles.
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

	const signalCandidates: CreatorHandleCandidate[] = rankSocialHandles(
		detail.extractedHandles.map((h) => ({
			handle: h.handle,
			platform: h.platform,
			sourceUrl: detail.sources.find((s) =>
				s.url.toLowerCase().includes(h.handle.split('@')[1]?.toLowerCase() ?? '___')
			)?.url
		}))
	);

	// DID-verified handles always lead the list, followed by unverified SIGNAL candidates
	const seen = new Set(didCandidates.map((c) => c.handle.toLowerCase()));
	const candidates: CreatorHandleCandidate[] = [
		...didCandidates,
		...signalCandidates.filter((c) => !seen.has(c.handle.toLowerCase()))
	];

	return {
		artist: cleanArtist,
		topicId: detail.id,
		candidates,
		sources: [...didSources, ...detail.sources].slice(0, 8),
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
	const syncedFromDid: string[] = [];
	const didTargets = new Map<string, { displayName: string; creatorDid: string; creatorEmail?: string }>();

	// Collect creator DIDs from local intake items first
	const reviews = listBrandingReviews(runtime);
	for (const item of reviews.items) {
		if (item.isTest || !item.creatorDid?.trim()) continue;
		const key = item.creatorDid.trim();
		if (!didTargets.has(key)) {
			didTargets.set(key, {
				displayName: item.label.artist.trim(),
				creatorDid: key
			});
		}
	}

	// Enrich with live multi-source Showrunner/OCMECO creator DIDs
	try {
		const live = await fetchUnifiedMultiSourceCatalog({ fetchFn });
		if (live.source === 'live') {
			for (const item of live.items) {
				const key = item.creatorDid?.trim();
				if (!key) continue;
				if (!didTargets.has(key)) {
					didTargets.set(key, {
						displayName: item.creatorName,
						creatorDid: key,
						creatorEmail: item.creatorEmail
					});
				}
			}
		}
	} catch {
		// Live Showrunner may be offline; local DID sync still runs.
	}

	for (const target of didTargets.values()) {
		const res = await resolveCreatorSocialsFromDid(target.creatorDid, { fetchFn });
		if (res.status === 'resolved_with_handles') {
			const saved = upsertCreatorAttribution({
				displayName: target.displayName || res.creatorName,
				creatorDid: target.creatorDid,
				creatorEmail: target.creatorEmail,
				handle: res.primaryHandle,
				platform: res.primaryPlatform,
				allHandles: res.allHandles,
				sourceUrl: res.resolvedUrl ?? undefined,
				verificationSource: 'did',
				overwriteCurator: false
			});
			if (saved?.primaryHandle) {
				syncedFromDid.push(`${saved.displayName} (${saved.primaryHandle})`);
			}
		} else if (res.status === 'resolved_empty') {
			upsertCreatorAttribution({
				displayName: target.displayName || res.creatorName,
				creatorDid: target.creatorDid,
				creatorEmail: target.creatorEmail,
				handle: '',
				allHandles: [],
				sourceUrl: res.resolvedUrl ?? undefined,
				verificationSource: 'did',
				overwriteCurator: false,
				clearUntrustedWhenEmpty: true
			});
		}
	}

	// Only cascade curator-verified or DID-verified handles — never unverified SIGNAL guesses.
	const allAttr = listCreatorAttributions().filter((attr) =>
		isTrustedAttributionSource(attr.verificationSource)
	);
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
		scannedDocs: didTargets.size,
		syncedFromSignal: [],
		syncedFromSubmissions: [...new Set(syncedFromDid)],
		updatedShas: uniqueShas,
		updatedVideosCount: uniqueShas.length
	};
}
