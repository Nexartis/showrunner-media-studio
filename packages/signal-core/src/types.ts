// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

/**
 * Minimal Cloudflare D1-compatible database interface implemented by both
 * Cloudflare D1 (in nexartis-research-flipper / Workers) and better-sqlite3
 * (in Showrunner Media Studio desktop runtime).
 */
export interface SignalStatement {
	bind(...values: unknown[]): SignalStatement;
	first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
	all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: boolean }>;
	run(): Promise<{
		success: boolean;
		meta: { changes: number; last_row_id: number };
	}>;
}

export interface SignalDatabase {
	prepare(sql: string): SignalStatement;
	batch(statements: SignalStatement[]): Promise<unknown[]>;
	exec(sql: string): Promise<unknown>;
	close?(): void;
}

export type TopicKind =
	| 'creator'
	| 'new-creator'
	| 'premiere'
	| 'sponsor'
	| 'tool'
	| 'event'
	| 'network';

export type TopicStatus =
	| 'open'
	| 'running'
	| 'needs_operator'
	| 'draft_ready'
	| 'handed_off'
	| 'cancelled';

export type PipelineStage =
	| 'research'
	| 'analysis'
	| 'drafting'
	| 'review'
	| 'approved'
	| 'published';

export type DraftVariant = 'creator-first' | 'work-first' | 'digest';

export interface SignalDoc {
	slug: string;
	title: string;
	category: string;
	sourcePath: string;
	excerpt: string;
	wordCount: number;
	body: string;
	ingestedAt: string;
	documentType: string;
	researchStatus: 'verified' | 'needs_review' | 'draft' | 'unverified';
	visibility: 'internal' | 'public';
	claimCount: number;
	sourceCount: number;
}

export interface SignalSearchHit {
	key: string;
	kind: 'doc' | 'topic';
	id: string;
	slug: string;
	title: string;
	excerpt: string;
	document_type: string;
	research_status: string;
	word_count: number;
	href: string;
	score: number;
}

export interface ResearchTopic {
	id: string;
	pipelineTaskId: string | null;
	subject: string;
	topicKind: TopicKind;
	featuredWork: string;
	seedHandles: string[];
	seedUrls: string[];
	notes: string;
	status: TopicStatus;
	sourceDocSlug: string | null;
	createdAt: string;
	updatedAt: string;
	latestRun?: ResearchRun | null;
	sourceCount?: number;
	claimCount?: number;
}

export interface ResearchRun {
	id: string;
	topicId: string;
	mode: 'plan' | 'discover' | 'full';
	status: 'queued' | 'running' | 'needs_operator' | 'succeeded' | 'failed' | 'cancelled';
	currentStep: string;
	actor: string;
	errorClass: string | null;
	errorMessage: string | null;
	startedAt: string | null;
	endedAt: string | null;
	createdAt: string;
	updatedAt: string;
}

export interface ResearchRunEvent {
	id: number;
	runId: string;
	topicId: string;
	eventType: string;
	step: string | null;
	adapter: string | null;
	payload: Record<string, unknown>;
	createdAt: string;
}

export interface ResearchSourceRecord {
	id: string;
	url: string;
	label: string;
	domain: string;
	sourceTier: number;
	accessedAt: string;
}

export interface ResearchClaimRecord {
	id: string;
	docSlug: string;
	claimText: string;
	confidence: string;
	verified: boolean;
	sources: ResearchSourceRecord[];
}

export interface ResearchTopicDetail extends ResearchTopic {
	doc: SignalDoc | null;
	runs: ResearchRun[];
	events: ResearchRunEvent[];
	claims: ResearchClaimRecord[];
	sources: ResearchSourceRecord[];
	extractedHandles: Array<{ handle: string; platform: string }>;
}

export interface ShowLineupTrack {
	title: string;
	artist: string;
	handle?: string;
	platform?: string;
	contentDid?: string;
	sourceSha256?: string;
	durationSeconds?: number;
	genre?: string;
	isPremiere?: boolean;
	position: number;
}

export interface ShowBroadcastInput {
	compId: string;
	showTitle: string;
	broadcastDate?: string;
	showrunnerName?: string;
	showrunnerBaseUrl?: string;
	tracks: ShowLineupTrack[];
	actor?: string;
}

export interface ShowBroadcastLink {
	compId: string;
	issueNumber: number;
	showTitle: string;
	broadcastDate: string;
	showrunnerName: string;
	trackCount: number;
	syncedAt: string;
	publishedBundlePath: string | null;
}

export interface SignalIssueSummary {
	issueNumber: number;
	label: string;
	title: string;
	mission: string;
	status: 'active' | 'review' | 'ready' | 'published';
	publishedAt: string | null;
	topicCount: number;
	approvedTopics: number;
	publishedTopics: number;
	openTopics: number;
	linkedShow: ShowBroadcastLink | null;
	createdAt: string;
	updatedAt: string;
}

export interface SignalDraft {
	id: string;
	taskId: string;
	variant: DraftVariant;
	angle: string;
	title: string;
	dek: string;
	body: string;
	status: 'proposed' | 'selected' | 'approved' | 'superseded';
	version: number;
	generatedAt: string;
	selectedAt: string | null;
	approvedAt: string | null;
}

export interface SignalQualityFinding {
	kind: 'voice' | 'structure' | 'evidence';
	severity: 'error' | 'warning' | 'info';
	label: string;
	detail: string;
}

export interface SignalQualityReview {
	id?: number;
	articleId: string;
	articleRevision: number;
	voiceScore: number;
	citationScore: number;
	findings: SignalQualityFinding[];
	actor: string;
	createdAt: string;
}

export interface SignalArticle {
	id: string;
	taskId: string;
	title: string;
	dek: string;
	body: string;
	plainText: string;
	status: 'draft' | 'review' | 'approved' | 'published';
	revision: number;
	wordCount: number;
	createdAt: string;
	updatedAt: string;
	approvedAt: string | null;
	publishedAt: string | null;
	latestQuality: SignalQualityReview | null;
}

export interface SignalEditorialTask {
	id: string;
	issueNumber: number;
	topicSlug: string;
	title: string;
	subject: string;
	featuredWork: string;
	topicKind: 'new-creator' | 'premiere';
	editorialSection: string;
	coreRank: number | null;
	stage: PipelineStage;
	sourceDocSlug: string | null;
	selectedDraftId: string | null;
	currentArticleId: string | null;
	sortOrder: number;
	claimCount: number;
	sourceCount: number;
	draftCount: number;
	researchStatus: string;
	createdAt: string;
	updatedAt: string;
	drafts?: SignalDraft[];
	article?: SignalArticle | null;
	doc?: SignalDoc | null;
}

export interface SignalIssueWorkspace {
	issue: SignalIssueSummary;
	tasks: SignalEditorialTask[];
	publications: PublishedIssueRecord[];
}

export interface PublishedIssueRecord {
	issueNumber: number;
	label: string;
	title: string;
	publishedAt: string;
	actor: string;
	bundleDir: string;
	htmlPath: string;
	markdownPath: string;
	manifestPath: string;
	articleCount: number;
	compId: string | null;
}

export interface SignalVoiceModel {
	id: string;
	name: string;
	version: number;
	vocabulary: {
		banned: string[];
		preferred: string[];
	};
}

export class SignalCoreError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
		readonly details?: unknown
	) {
		super(message);
		this.name = 'SignalCoreError';
	}
}
