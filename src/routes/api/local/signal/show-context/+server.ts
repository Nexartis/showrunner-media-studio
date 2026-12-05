// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Unified Show-Editorial Hydration Endpoint:
// GET /api/local/signal/show-context?compId=<id>
// Joins live Show Compiler compilations/catalog/broadcast state + Brand & Label
// attributions + embedded SIGNAL SQLite (issues, topics, ontology graph, spreads)
// in one zero-waterfall round-trip so Research & SIGNAL auto-binds to the active show.

import * as privateEnv from '$app/env/private';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	getIssueWorkspace,
	listIssues,
	listOntologyGraph,
	listTopics,
	normalizeSubjectKey,
	probeSignalAdapters
} from '@nexartis/signal-core';
import { listBrandingReviews } from '$lib/server/branding-service';
import { listCreatorAttributions, normalizeCreatorKey } from '$lib/server/creator-attributions';
import { getEmbeddedSignalRuntime, resolveSignalProviderEnv } from '$lib/server/signal-runtime';
import { isResponse, requireLocalControlPlane } from '../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

interface RawCompilerComp {
	id: string;
	name?: string;
	title?: string;
	targetMinutes?: number;
	items?: Array<{ id: string; kind: string; role?: string }>;
}

interface RawCatalogItem {
	id: string;
	name?: string;
	title?: string;
	artist?: string;
	creatorName?: string;
	handle?: string;
	contentDid?: string;
	creatorDid?: string;
	sourceSha256?: string;
	durationSeconds?: number;
	genre?: string;
	bpm?: number;
	energyBand?: string;
	moods?: string[];
	themes?: string[];
	neverAired?: boolean;
	airingCount?: number;
}

function formatTimecodeShort(seconds: number): string {
	const safe = Math.max(0, Math.floor(seconds));
	const m = Math.floor(safe / 60);
	const s = safe % 60;
	return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const requestedCompId = event.url.searchParams.get('compId')?.trim() || null;
	const requestedIssueParam = event.url.searchParams.get('issue')?.trim() || null;

	const [runtime, providerEnv, stateRes, broadcastRes] = await Promise.all([
		getEmbeddedSignalRuntime(),
		resolveSignalProviderEnv(),
		event.fetch('/api/local/show-compiler/state', { headers: { accept: 'application/json' } }).catch(
			() => null
		),
		event
			.fetch('/api/local/show-compiler/broadcast/status', {
				headers: { accept: 'application/json' }
			})
			.catch(() => null)
	]);

	const stateData = stateRes?.ok
		? ((await stateRes.json().catch(() => null)) as {
				state?: { comps?: RawCompilerComp[] };
				catalog?: RawCatalogItem[];
			} | null)
		: null;
	const broadcastData = broadcastRes?.ok
		? ((await broadcastRes.json().catch(() => null)) as {
				records?: Record<string, { phase?: string; playlistId?: string | null; channelName?: string | null }>;
			} | null)
		: null;

	const comps = stateData?.state?.comps ?? [];
	const catalogById = new Map((stateData?.catalog ?? []).map((item) => [item.id, item]));
	const broadcastByComp = broadcastData?.records ?? {};

	const [issues, topics, graph, adapters] = await Promise.all([
		listIssues(runtime.db),
		listTopics(runtime.db, { limit: 150 }),
		listOntologyGraph(runtime.db, { limit: 120 }),
		probeSignalAdapters(providerEnv)
	]);

	const issueByComp = new Map(
		issues
			.filter((i) => i.linkedShow?.compId)
			.map((i) => [i.linkedShow!.compId, i])
	);
	const topicByNorm = new Map(topics.map((t) => [normalizeSubjectKey(t.subject), t]));

	// Brand & Label attribution state
	const runtimeEnv = { ...privateEnv, ...(typeof process !== 'undefined' ? process.env : {}) };
	let brandReviews: ReturnType<typeof listBrandingReviews>['items'] = [];
	try {
		brandReviews = listBrandingReviews(runtimeEnv).items.filter((i) => !i.isTest);
	} catch {
		brandReviews = [];
	}
	const attrByCreator = new Map(listCreatorAttributions().map((a) => [a.creatorKey, a]));
	const brandBySha = new Map(brandReviews.map((b) => [b.sourceSha256, b]));

	const shows = comps.map((c) => {
		const clipItems = (c.items ?? []).filter((i) => i.kind === 'clip');
		const runtimeSeconds = (c.items ?? []).reduce(
			(sum, i) => sum + (catalogById.get(i.id)?.durationSeconds ?? 0),
			0
		);
		const linked = issueByComp.get(c.id) ?? null;
		const pub = broadcastByComp[c.id] ?? null;
		return {
			compId: c.id,
			title: c.title || c.name || c.id,
			clipCount: clipItems.length,
			runtimeSeconds: Math.round(runtimeSeconds),
			broadcastPhase: pub?.phase ?? 'local',
			channelName: pub?.channelName ?? null,
			linkedIssueNumber: linked?.issueNumber ?? null,
			linkedIssueStatus: linked?.status ?? null
		};
	});

	// Auto-bind resolution order: ?compId -> ?issue's linkedShow -> first Show Compiler show
	let activeComp: RawCompilerComp | null = null;
	if (requestedCompId) {
		activeComp = comps.find((c) => c.id === requestedCompId) ?? null;
	}
	if (!activeComp && requestedIssueParam) {
		const issueNum = Number(requestedIssueParam);
		const matched = issues.find((i) => i.issueNumber === issueNum);
		if (matched?.linkedShow?.compId) {
			activeComp = comps.find((c) => c.id === matched.linkedShow!.compId) ?? null;
		}
	}
	if (!activeComp && comps.length > 0) {
		activeComp = comps[0];
	}

	const linkedIssue = activeComp ? (issueByComp.get(activeComp.id) ?? null) : null;
	const fallbackIssueNumber = requestedIssueParam
		? Number(requestedIssueParam)
		: (linkedIssue?.issueNumber ?? issues[0]?.issueNumber ?? null);
	const workspace =
		fallbackIssueNumber && Number.isFinite(fallbackIssueNumber)
			? await getIssueWorkspace(runtime.db, fallbackIssueNumber)
			: null;

	// Build enriched lineup for the bound show
	let cumulativeSec = 0;
	const lineup = (activeComp?.items ?? [])
		.filter((i) => i.kind === 'clip')
		.map((cue, idx) => {
			const cat = catalogById.get(cue.id);
			const dur = Math.max(0, Math.round(cat?.durationSeconds ?? 0));
			const startTimecode = formatTimecodeShort(cumulativeSec);
			cumulativeSec += dur;
			const artist = (cat?.artist || cat?.creatorName || '').trim() || 'Independent Creator';
			const normKey = normalizeSubjectKey(artist);
			const creatorKey = normalizeCreatorKey(artist);
			const topic = topicByNorm.get(normKey) ?? null;
			const attr = attrByCreator.get(creatorKey) ?? null;
			const brandItem = cat?.sourceSha256 ? brandBySha.get(cat.sourceSha256) ?? null : null;
			const currentHandle = (brandItem?.label.handle || attr?.primaryHandle || cat?.handle || '').trim();
			const entity = graph.entities.find(
				(e) => e.entityType === 'creator' && e.normalizedName === normKey
			);
			const monsterHandle = entity?.primaryHandle?.trim() || '';
			const handleSyncPending = Boolean(
				monsterHandle && monsterHandle.toLowerCase() !== currentHandle.toLowerCase()
			);

			return {
				position: idx + 1,
				cueId: cue.id,
				title: cat?.title || cat?.name || cue.id,
				artist,
				handle: currentHandle,
				monsterHandle,
				handleSyncPending,
				contentDid: cat?.contentDid || '',
				creatorDid: cat?.creatorDid || '',
				sourceSha256: cat?.sourceSha256 || '',
				durationSeconds: dur,
				timecode: startTimecode,
				genre: cat?.genre || '',
				bpm: cat?.bpm ?? null,
				energyBand: cat?.energyBand ?? null,
				moods: cat?.moods ?? [],
				themes: cat?.themes ?? [],
				isPremiere: cue.role === 'premiere' || Boolean(cat?.neverAired),
				thumbUrl: `/api/local/show-compiler/thumb/${encodeURIComponent(cue.id)}`,
				brandDecision: brandItem?.decision ?? 'untracked',
				topicId: topic?.id ?? null,
				topicStatus: topic?.status ?? 'untracked',
				sourceDocSlug: topic?.sourceDocSlug ?? null,
				sourceCount: topic?.sourceCount ?? 0,
				claimCount: topic?.claimCount ?? 0,
				entityId: entity?.id ?? null
			};
		});

	// Compute unique cast & coverage metrics
	const uniqueCast = new Map<string, (typeof lineup)[number]>();
	for (const track of lineup) {
		const k = normalizeSubjectKey(track.artist);
		if (!uniqueCast.has(k)) uniqueCast.set(k, track);
	}
	const castList = [...uniqueCast.values()];
	const researchedCreators = castList.filter((c) => Boolean(c.sourceDocSlug)).length;
	const verifiedCreators = castList.filter(
		(c) => c.topicStatus === 'draft_ready' || c.topicStatus === 'handed_off'
	).length;
	const pendingBrandSyncs = castList.filter((c) => c.handleSyncPending).length;

	const linkedTrackCount = workspace?.issue.linkedShow?.trackCount ?? 0;
	const lineupStale = Boolean(
		activeComp && workspace?.issue.linkedShow && linkedTrackCount !== lineup.length
	);

	const tasks = workspace?.tasks ?? [];
	const approvedSpreads = tasks.filter(
		(t) => t.article && (t.article.status === 'approved' || t.article.status === 'published')
	).length;

	return json(
		{
			ok: true,
			shows,
			activeShow: activeComp
				? {
						compId: activeComp.id,
						title: activeComp.title || activeComp.name || activeComp.id,
						runtimeSeconds: Math.round(cumulativeSec),
						clipCount: lineup.length,
						broadcastPhase: broadcastByComp[activeComp.id]?.phase ?? 'local',
						channelName: broadcastByComp[activeComp.id]?.channelName ?? null,
						linkedIssueNumber: linkedIssue?.issueNumber ?? null
					}
				: null,
			lineup,
			cast: castList,
			lineupDiff: {
				stale: lineupStale,
				syncedCount: linkedTrackCount,
				liveCount: lineup.length
			},
			coverage: {
				totalCreators: castList.length,
				researchedCreators,
				verifiedCreators,
				unresearchedCreators: Math.max(0, castList.length - researchedCreators),
				entityCount: graph.entities.length,
				relationshipCount: graph.relationships.length,
				pendingMerges: graph.proposals.filter((p) => p.status === 'pending').length,
				pendingBrandSyncs,
				approvedSpreads,
				totalSpreads: tasks.length
			},
			issues,
			workspace,
			topics,
			graph,
			adapters
		},
		{ headers: NO_STORE }
	);
};
