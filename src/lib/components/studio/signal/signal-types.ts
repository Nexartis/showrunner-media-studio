// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import type {
	AdapterHealthRow,
	EntityKnowledgeCard,
	EntityMergeProposal,
	FrontierItem,
	HybridSearchHit,
	PublishedIssueRecord,
	ResearchTopic,
	ResearchTopicDetail,
	SignalEntityNode,
	SignalIssueSummary,
	SignalIssueWorkspace,
	SignalOntologyEdge,
	SignalSearchHit
} from '@nexartis/signal-core';

export type SignalWorkspaceTab = 'research' | 'composer' | 'flipper';

export interface ShowSummaryEntry {
	compId: string;
	title: string;
	clipCount: number;
	runtimeSeconds: number;
	broadcastPhase: string;
	channelName: string | null;
	linkedIssueNumber: number | null;
	linkedIssueStatus: string | null;
}

export interface ShowLineupEntry {
	position: number;
	cueId: string;
	title: string;
	artist: string;
	handle: string;
	monsterHandle: string;
	handleSyncPending: boolean;
	contentDid: string;
	creatorDid: string;
	sourceSha256: string;
	durationSeconds: number;
	timecode: string;
	genre: string;
	bpm: number | null;
	energyBand: string | null;
	moods: string[];
	themes: string[];
	isPremiere: boolean;
	thumbUrl: string;
	brandDecision: string;
	topicId: string | null;
	topicStatus: string;
	sourceDocSlug: string | null;
	sourceCount: number;
	claimCount: number;
	entityId: string | null;
}

export interface ShowContextCoverage {
	totalCreators: number;
	researchedCreators: number;
	verifiedCreators: number;
	unresearchedCreators: number;
	entityCount: number;
	relationshipCount: number;
	pendingMerges: number;
	pendingBrandSyncs: number;
	approvedSpreads: number;
	totalSpreads: number;
}

export interface OntologyGraphData {
	entities: SignalEntityNode[];
	relationships: SignalOntologyEdge[];
	proposals: EntityMergeProposal[];
}

export interface ShowContextResponse {
	ok: true;
	shows: ShowSummaryEntry[];
	activeShow: {
		compId: string;
		title: string;
		runtimeSeconds: number;
		clipCount: number;
		broadcastPhase: string;
		channelName: string | null;
		linkedIssueNumber: number | null;
	} | null;
	lineup: ShowLineupEntry[];
	cast: ShowLineupEntry[];
	lineupDiff: {
		stale: boolean;
		syncedCount: number;
		liveCount: number;
	};
	coverage: ShowContextCoverage;
	issues: SignalIssueSummary[];
	workspace: SignalIssueWorkspace | null;
	topics: ResearchTopic[];
	graph: OntologyGraphData;
	adapters: AdapterHealthRow[];
}

export interface HarvestedMediaItem {
	id: string;
	kind: string;
	sourceUrl: string;
	storagePath: string;
	mime: string;
	altText: string;
}

export type {
	AdapterHealthRow,
	EntityKnowledgeCard,
	EntityMergeProposal,
	FrontierItem,
	HybridSearchHit,
	PublishedIssueRecord,
	ResearchTopic,
	ResearchTopicDetail,
	SignalEntityNode,
	SignalIssueSummary,
	SignalIssueWorkspace,
	SignalOntologyEdge,
	SignalSearchHit
};

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

function renderInlineMarkdown(line: string): string {
	let out = escapeHtml(line);
	// Markdown links [label](https://...)
	out = out.replace(
		/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
		'<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
	);
	out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
	out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
	out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
	return out;
}

/**
 * Clean, XSS-safe Markdown -> Editorial HTML renderer for Dossier Reader,
 * Side-by-Side Composer Preview, and Interactive SIGNAL Flipper spreads.
 */
export function renderEditorialHtml(markdown: string): string {
	const lines = (markdown || '').split(/\r?\n/);
	const out: string[] = [];
	let inList = false;

	function closeList() {
		if (inList) {
			out.push('</ul>');
			inList = false;
		}
	}

	for (const raw of lines) {
		const line = raw.trim();
		if (!line) {
			closeList();
			continue;
		}
		if (line.startsWith('### ')) {
			closeList();
			out.push(`<h4>${renderInlineMarkdown(line.slice(4))}</h4>`);
		} else if (line.startsWith('## ')) {
			closeList();
			out.push(`<h3>${renderInlineMarkdown(line.slice(3))}</h3>`);
		} else if (line.startsWith('# ')) {
			closeList();
			out.push(`<h2>${renderInlineMarkdown(line.slice(2))}</h2>`);
		} else if (line.startsWith('> ')) {
			closeList();
			out.push(`<blockquote>${renderInlineMarkdown(line.slice(2))}</blockquote>`);
		} else if (line.startsWith('- ') || line.startsWith('* ')) {
			if (!inList) {
				out.push('<ul>');
				inList = true;
			}
			out.push(`<li>${renderInlineMarkdown(line.slice(2))}</li>`);
		} else if (line === '---') {
			closeList();
			out.push('<hr />');
		} else {
			closeList();
			out.push(`<p>${renderInlineMarkdown(line)}</p>`);
		}
	}
	closeList();
	return out.join('\n');
}
