// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Embedded SIGNAL Research Monster Engine.
// Performs real source-grounded discovery (Exa API when configured + DuckDuckGo
// HTML / direct URL capture fallback + Showrunner submission metadata),
// persists content-addressed captures, extracts verified social handles and
// claims, and compiles canonical SIGNAL creator dossiers into SQLite + FTS5.

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
	captureUrlMultiAdapter,
	discoverViaDirectHandleProbes,
	discoverViaDuckDuckGo,
	discoverViaJinaSearch,
	discoverViaYouTubeSearch,
	type SignalProviderEnv
} from './adapters.ts';
import {
	extractSocialHandles,
	getSignalDoc,
	normalizeSubjectKey,
	slugify,
	upsertSignalDoc
} from './corpus.ts';
import {
	enqueueFrontierUrls,
	harvestMediaAssets,
	listTopicFrontier,
	projectDossierToOntology
} from './ontology-engine.ts';
import { indexDocumentAndCaptures } from './vector-search.ts';
import { classifyNetworkError } from './resilience.ts';
import {
	SignalCoreError,
	type ResearchClaimRecord,
	type ResearchRun,
	type ResearchSourceRecord,
	type ResearchTopic,
	type ResearchTopicDetail,
	type SignalDatabase,
	type TopicKind,
	type TopicStatus
} from './types.ts';

const VALID_TOPIC_KINDS = new Set<TopicKind>([
	'creator',
	'new-creator',
	'premiere',
	'sponsor',
	'tool',
	'event',
	'network'
]);

function sha256Hex(content: string): string {
	return createHash('sha256').update(content, 'utf8').digest('hex');
}

function nowIso(): string {
	return new Date().toISOString();
}

function safeJsonArray(raw: unknown): string[] {
	if (Array.isArray(raw)) return raw.filter((v): v is string => typeof v === 'string');
	if (typeof raw !== 'string') return [];
	try {
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
	} catch {
		return [];
	}
}

function domainOf(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./, '');
	} catch {
		return 'local';
	}
}

const SHOWRUNNER_PLATFORM_DOMAINS = [
	'musicvideoshow.ai',
	'ocmeco.org',
	'ocmeregistry.com',
	'dropasignal.link',
	'centerstageai.link',
	'thesoundroom.link'
];

function isShowrunnerPlatformUrl(url: string): boolean {
	const host = domainOf(url).toLowerCase();
	return SHOWRUNNER_PLATFORM_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
}

function sourceTierForDomain(domain: string): number {
	const d = domain.toLowerCase();
	if (
		d.includes('musicvideoshow.ai') ||
		d.includes('ocmeregistry.com') ||
		d.includes('x.com') ||
		d.includes('twitter.com') ||
		d.includes('instagram.com') ||
		d.includes('youtube.com') ||
		d.includes('spotify.com') ||
		d.includes('bandcamp.com') ||
		d.includes('suno.com') ||
		d.includes('udio.com')
	) {
		return 1;
	}
	if (d.includes('github.com') || d.includes('tiktok.com') || d.includes('soundcloud.com')) {
		return 2;
	}
	return 3;
}

function stripHtmlToText(html: string): string {
	return html
		.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
		.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
		.replace(/<[^>]+>/g, ' ')
		.replace(/&amp;/g, '&')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&nbsp;/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

interface DiscoveredHit {
	url: string;
	title: string;
	snippet: string;
	adapter: string;
}

async function discoverViaExa(
	query: string,
	apiKey: string,
	fetchFn: typeof fetch
): Promise<DiscoveredHit[]> {
	const res = await fetchFn('https://api.exa.ai/search', {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-api-key': apiKey
		},
		body: JSON.stringify({
			query,
			numResults: 5,
			contents: { text: { maxCharacters: 1200 } }
		}),
		signal: AbortSignal.timeout(10_000)
	});
	if (!res.ok) return [];
	const data = (await res.json()) as {
		results?: Array<{ url?: string; title?: string; text?: string }>;
	};
	return (data.results ?? [])
		.filter((r) => typeof r.url === 'string' && r.url.startsWith('http'))
		.map((r) => ({
			url: r.url!,
			title: String(r.title || r.url).slice(0, 160),
			snippet: String(r.text || '').slice(0, 900),
			adapter: 'exa'
		}));
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
	const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
	if (!h || h === 'localhost' || h === '::1' || h.endsWith('.local') || h.endsWith('.internal')) {
		return true;
	}
	if (/^127\./.test(h) || /^10\./.test(h) || /^169\.254\./.test(h) || /^0\./.test(h)) return true;
	if (/^192\.168\./.test(h)) return true;
	if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
	if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)) return true;
	if (/^(fc|fd|fe[89ab])[0-9a-f]{2}:/i.test(h)) return true;
	return false;
}

function isSafePublicResearchUrl(raw: string): boolean {
	try {
		const parsed = new URL(raw);
		if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
		if (parsed.username || parsed.password) return false;
		if (parsed.port && parsed.port !== '80' && parsed.port !== '443') return false;
		return !isPrivateOrLoopbackHost(parsed.hostname);
	} catch {
		return false;
	}
}

async function fetchPublicPageText(
	url: string,
	fetchFn: typeof fetch
): Promise<{ status: number; title: string; text: string } | null> {
	try {
		if (!isSafePublicResearchUrl(url)) return null;
		let currentUrl = url;
		let res: Response | null = null;
		for (let hop = 0; hop < 4; hop++) {
			res = await fetchFn(currentUrl, {
				headers: {
					'user-agent': 'ShowrunnerMediaStudio/1.0 SIGNAL-ResearchMonster',
					accept: 'text/html,text/plain,application/json'
				},
				redirect: 'manual',
				signal: AbortSignal.timeout(7_000)
			});
			if (res.status >= 300 && res.status < 400) {
				const loc = res.headers.get('location');
				if (!loc) return null;
				const nextUrl = new URL(loc, currentUrl).toString();
				if (!isSafePublicResearchUrl(nextUrl)) return null;
				currentUrl = nextUrl;
				continue;
			}
			break;
		}
		if (!res || !res.ok) return null;
		const contentType = res.headers.get('content-type') || '';
		if (!/text|json|xml|html/i.test(contentType)) return null;
		const raw = (await res.text()).slice(0, 180_000);
		const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
		const title = titleMatch ? stripHtmlToText(titleMatch[1]).slice(0, 160) : domainOf(url);
		// Preserve embedded social profile handles from YouTube/social script metadata BEFORE stripping <script>,
		// but never scrape platform-own footer links from Showrunner/OCMECO homepages.
		const embeddedProfileLinks: string[] = [];
		if (!isShowrunnerPlatformUrl(url)) {
			// Capture X/Twitter links even when JSON-escaped (`x.com\/handle`) or YouTube-redirect-encoded (`x.com%2Fhandle`)
			for (const m of raw.matchAll(
				/(?:https?(?::\/\/|%3A%2F%2F|:\\\/\\\/))?(?:www\.|mobile\.)?(?:x\.com|twitter\.com)(?:\/|%2F|\\\/)([A-Za-z0-9_]{2,30})(?:\/|%2F|\\\/|\?|"|'|&|\s|$)/giu
			)) {
				embeddedProfileLinks.push(`https://x.com/${m[1]}`);
			}
			for (const m of raw.matchAll(
				/"ownerProfileUrl"\s*:\s*"(?:https?:\/\/(?:www\.)?youtube\.com)?\/@([A-Za-z0-9_.-]{2,36})"/giu
			)) {
				embeddedProfileLinks.push(`https://www.youtube.com/@${m[1]}`);
			}
			for (const m of raw.matchAll(
				/https?:\/\/(?:www\.)?(?:x\.com|twitter\.com|instagram\.com|tiktok\.com\/@|suno\.com\/@|udio\.com\/creators)\/[A-Za-z0-9_.-]{2,36}/giu
			)) {
				embeddedProfileLinks.push(m[0]);
			}
		}
		// Always prioritize X/Twitter links first so they are never truncated out of the evidence prefix
		const uniqueLinks = [...new Set(embeddedProfileLinks)]
			.sort((a, b) => {
				const ax = /https?:\/\/(?:www\.|mobile\.)?(?:x\.com|twitter\.com)\//i.test(a) ? 0 : 1;
				const bx = /https?:\/\/(?:www\.|mobile\.)?(?:x\.com|twitter\.com)\//i.test(b) ? 0 : 1;
				return ax - bx;
			})
			.slice(0, 8);
		const prefix = uniqueLinks.length > 0 ? `Discovered profiles: ${uniqueLinks.join(' ')}\n\n` : '';
		return {
			status: res.status,
			title,
			text: `${prefix}${stripHtmlToText(raw)}`.slice(0, 4000)
		};
	} catch {
		return null;
	}
}

export interface CreateTopicInput {
	subject: string;
	topicKind?: TopicKind;
	featuredWork?: string;
	seedHandles?: string[];
	seedUrls?: string[];
	notes?: string;
	pipelineTaskId?: string | null;
}

export interface RunResearchOptions {
	workspaceRoot?: string;
	exaApiKey?: string;
	providerEnv?: SignalProviderEnv;
	depth?: 'standard' | 'deep' | 'exhaustive';
	compId?: string | null;
	showTitle?: string | null;
	showrunnerName?: string | null;
	genre?: string;
	contentDid?: string | null;
	creatorDid?: string | null;
	actor?: string;
	fetchFn?: typeof fetch;
	skipNetwork?: boolean;
	/** Optional non-PII handle probe hints (e.g. derived from creator submission handle/email suffix). */
	handleHints?: string[];
	/** Optional submission description/transcript keywords to disambiguate common creator names. */
	contextText?: string;
	/** Wall-clock budget for the research run (default 90_000ms). */
	deadlineMs?: number;
}

interface RawTopicRow {
	id: string;
	pipeline_task_id: string | null;
	subject: string;
	topic_kind: TopicKind;
	featured_work: string;
	seed_handles_json: string;
	seed_urls_json: string;
	notes: string;
	status: TopicStatus;
	source_doc_slug: string | null;
	created_at: string;
	updated_at: string;
	source_count?: number;
	claim_count?: number;
}

function mapTopicRow(row: RawTopicRow): ResearchTopic {
	return {
		id: row.id,
		pipelineTaskId: row.pipeline_task_id,
		subject: row.subject,
		topicKind: row.topic_kind,
		featuredWork: row.featured_work,
		seedHandles: safeJsonArray(row.seed_handles_json),
		seedUrls: safeJsonArray(row.seed_urls_json),
		notes: row.notes,
		status: row.status,
		sourceDocSlug: row.source_doc_slug,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		...(row.source_count !== undefined ? { sourceCount: Number(row.source_count) } : {}),
		...(row.claim_count !== undefined ? { claimCount: Number(row.claim_count) } : {})
	};
}

interface RawRunRow {
	id: string;
	topic_id: string;
	mode: 'plan' | 'discover' | 'full';
	status: ResearchRun['status'];
	current_step: string;
	actor: string;
	error_class: string | null;
	error_message: string | null;
	started_at: string | null;
	ended_at: string | null;
	created_at: string;
	updated_at: string;
}

function mapRunRow(row: RawRunRow): ResearchRun {
	return {
		id: row.id,
		topicId: row.topic_id,
		mode: row.mode,
		status: row.status,
		currentStep: row.current_step,
		actor: row.actor,
		errorClass: row.error_class,
		errorMessage: row.error_message,
		startedAt: row.started_at,
		endedAt: row.ended_at,
		createdAt: row.created_at,
		updatedAt: row.updated_at
	};
}

async function recordRunEvent(
	db: SignalDatabase,
	event: {
		runId: string;
		topicId: string;
		eventType: string;
		step?: string;
		adapter?: string;
		payload?: Record<string, unknown>;
	}
): Promise<void> {
	await db
		.prepare(
			`INSERT INTO research_run_events (run_id, topic_id, event_type, step, adapter, payload_json, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`
		)
		.bind(
			event.runId,
			event.topicId,
			event.eventType,
			event.step ?? null,
			event.adapter ?? null,
			JSON.stringify(event.payload ?? {}),
			nowIso()
		)
		.run();
}

export async function createOrFindTopic(
	db: SignalDatabase,
	input: CreateTopicInput
): Promise<{ topic: ResearchTopic; created: boolean }> {
	const subject = String(input.subject || '').trim();
	if (!subject) {
		throw new SignalCoreError(400, 'subject_required', 'Research topic subject is required.');
	}
	const topicKind: TopicKind =
		input.topicKind && VALID_TOPIC_KINDS.has(input.topicKind) ? input.topicKind : 'creator';
	const subjectNorm = normalizeSubjectKey(subject);

	const existing = await db
		.prepare('SELECT * FROM research_topics WHERE subject_normalized = ? LIMIT 1')
		.bind(subjectNorm)
		.first<RawTopicRow>();

	const now = nowIso();
	if (existing) {
		const mergedHandles = [
			...new Set([
				...safeJsonArray(existing.seed_handles_json),
				...(input.seedHandles ?? []).map((h) => h.trim()).filter(Boolean)
			])
		];
		const mergedUrls = [
			...new Set([
				...safeJsonArray(existing.seed_urls_json),
				...(input.seedUrls ?? []).map((u) => u.trim()).filter(Boolean)
			])
		];
		const featuredWork = existing.featured_work || String(input.featuredWork || '').trim();
		const notes =
			input.notes && !existing.notes.includes(input.notes)
				? [existing.notes, input.notes].filter(Boolean).join('\n')
				: existing.notes;
		await db
			.prepare(
				`UPDATE research_topics
				 SET featured_work = ?, seed_handles_json = ?, seed_urls_json = ?, notes = ?, updated_at = ?
				 WHERE id = ?`
			)
			.bind(
				featuredWork,
				JSON.stringify(mergedHandles),
				JSON.stringify(mergedUrls),
				notes,
				now,
				existing.id
			)
			.run();
		const refreshed = await db
			.prepare('SELECT * FROM research_topics WHERE id = ?')
			.bind(existing.id)
			.first<RawTopicRow>();
		return { topic: mapTopicRow(refreshed ?? existing), created: false };
	}

	const id = `top_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
	const handles = [...new Set((input.seedHandles ?? []).map((h) => h.trim()).filter(Boolean))];
	const urls = [...new Set((input.seedUrls ?? []).map((u) => u.trim()).filter(Boolean))];
	await db
		.prepare(
			`INSERT INTO research_topics (
				id, pipeline_task_id, subject, subject_normalized, topic_kind, featured_work,
				seed_handles_json, seed_urls_json, notes, status, source_doc_slug, created_at, updated_at
			 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, ?, ?)`
		)
		.bind(
			id,
			input.pipelineTaskId ?? null,
			subject,
			subjectNorm,
			topicKind,
			String(input.featuredWork || '').trim(),
			JSON.stringify(handles),
			JSON.stringify(urls),
			String(input.notes || '').trim(),
			now,
			now
		)
		.run();

	const inserted = await db
		.prepare('SELECT * FROM research_topics WHERE id = ?')
		.bind(id)
		.first<RawTopicRow>();
	return { topic: mapTopicRow(inserted!), created: true };
}

export async function listTopics(
	db: SignalDatabase,
	opts: { status?: string; kind?: string; limit?: number } = {}
): Promise<ResearchTopic[]> {
	const limit = Math.min(200, Math.max(1, opts.limit ?? 100));
	const clauses: string[] = [];
	const params: unknown[] = [];
	if (opts.status) {
		clauses.push('t.status = ?');
		params.push(opts.status);
	}
	if (opts.kind) {
		clauses.push('t.topic_kind = ?');
		params.push(opts.kind);
	}
	const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
	params.push(limit);

	const { results } = await db
		.prepare(
			`SELECT t.*,
				(SELECT COUNT(*) FROM research_claims c WHERE c.doc_slug = t.source_doc_slug) AS claim_count,
				(SELECT COUNT(DISTINCT cs.source_id)
					FROM research_claims c
					JOIN research_claim_sources cs ON cs.claim_id = c.id
					WHERE c.doc_slug = t.source_doc_slug) AS source_count
			 FROM research_topics t
			 ${where}
			 ORDER BY t.updated_at DESC
			 LIMIT ?`
		)
		.bind(...params)
		.all<RawTopicRow>();

	return (results ?? []).map(mapTopicRow);
}

export async function getTopicDetail(
	db: SignalDatabase,
	topicId: string
): Promise<ResearchTopicDetail | null> {
	const row = await db
		.prepare('SELECT * FROM research_topics WHERE id = ?')
		.bind(topicId)
		.first<RawTopicRow>();
	if (!row) return null;

	const topic = mapTopicRow(row);
	const doc = topic.sourceDocSlug ? await getSignalDoc(db, topic.sourceDocSlug) : null;
	const { results: runRows } = await db
		.prepare('SELECT * FROM research_runs WHERE topic_id = ? ORDER BY created_at DESC LIMIT 10')
		.bind(topicId)
		.all<RawRunRow>();
	const { results: eventRows } = await db
		.prepare(
			'SELECT * FROM research_run_events WHERE topic_id = ? ORDER BY id DESC LIMIT 40'
		)
		.bind(topicId)
		.all<{
			id: number;
			run_id: string;
			topic_id: string;
			event_type: string;
			step: string | null;
			adapter: string | null;
			payload_json: string;
			created_at: string;
		}>();

	const claims: ResearchClaimRecord[] = [];
	const sourcesMap = new Map<string, ResearchSourceRecord>();
	if (topic.sourceDocSlug) {
		const { results: claimRows } = await db
			.prepare('SELECT * FROM research_claims WHERE doc_slug = ? ORDER BY created_at ASC')
			.bind(topic.sourceDocSlug)
			.all<{
				id: string;
				doc_slug: string;
				claim_text: string;
				confidence: string;
				verified: number;
			}>();

		for (const c of claimRows ?? []) {
			const { results: srcRows } = await db
				.prepare(
					`SELECT s.* FROM research_sources s
					 JOIN research_claim_sources cs ON cs.source_id = s.id
					 WHERE cs.claim_id = ?`
				)
				.bind(c.id)
				.all<{
					id: string;
					url: string;
					label: string;
					domain: string;
					source_tier: number;
					accessed_at: string;
				}>();
			const mappedSources: ResearchSourceRecord[] = (srcRows ?? []).map((s) => {
				const rec: ResearchSourceRecord = {
					id: s.id,
					url: s.url,
					label: s.label,
					domain: s.domain,
					sourceTier: Number(s.source_tier ?? 2),
					accessedAt: s.accessed_at
				};
				sourcesMap.set(s.id, rec);
				return rec;
			});
			claims.push({
				id: c.id,
				docSlug: c.doc_slug,
				claimText: c.claim_text,
				confidence: c.confidence,
				verified: Boolean(c.verified),
				sources: mappedSources
			});
		}
	}

	const extractedHandles = extractSocialHandles(
		`${topic.seedHandles.join(' ')}\n${topic.notes}\n${doc?.body ?? ''}`
	);

	return {
		...topic,
		doc,
		runs: (runRows ?? []).map(mapRunRow),
		events: (eventRows ?? []).map((e) => {
			let payload: Record<string, unknown>;
			try {
				payload = JSON.parse(e.payload_json || '{}') as Record<string, unknown>;
			} catch {
				payload = {};
			}
			return {
				id: e.id,
				runId: e.run_id,
				topicId: e.topic_id,
				eventType: e.event_type,
				step: e.step,
				adapter: e.adapter,
				payload,
				createdAt: e.created_at
			};
		}),
		claims,
		sources: [...sourcesMap.values()],
		extractedHandles
	};
}

async function upsertSource(
	db: SignalDatabase,
	source: { url: string; label: string }
): Promise<ResearchSourceRecord> {
	const id = `src_${sha256Hex(source.url).slice(0, 14)}`;
	const domain = domainOf(source.url);
	const tier = sourceTierForDomain(domain);
	const accessedAt = nowIso();
	await db
		.prepare(
			`INSERT INTO research_sources (id, url, label, domain, source_tier, accessed_at)
			 VALUES (?, ?, ?, ?, ?, ?)
			 ON CONFLICT(url) DO UPDATE SET
			   label = CASE WHEN excluded.label != '' THEN excluded.label ELSE research_sources.label END,
			   accessed_at = excluded.accessed_at`
		)
		.bind(id, source.url, source.label.slice(0, 180), domain, tier, accessedAt)
		.run();
	const row = await db
		.prepare('SELECT * FROM research_sources WHERE url = ?')
		.bind(source.url)
		.first<{
			id: string;
			url: string;
			label: string;
			domain: string;
			source_tier: number;
			accessed_at: string;
		}>();
	return {
		id: row?.id ?? id,
		url: row?.url ?? source.url,
		label: row?.label ?? source.label,
		domain: row?.domain ?? domain,
		sourceTier: Number(row?.source_tier ?? tier),
		accessedAt: row?.accessed_at ?? accessedAt
	};
}

async function recordFrontierAttempt(
	db: SignalDatabase,
	itemId: string,
	ok: boolean,
	errorClass = ''
): Promise<void> {
	const now = nowIso();
	if (ok) {
		await db
			.prepare(
				`UPDATE research_url_frontier
				 SET status = 'fetched', fetched_at = ?, last_error_class = '', next_retry_at = NULL
				 WHERE id = ?`
			)
			.bind(now, itemId)
			.run();
		return;
	}
	const row = await db
		.prepare(`SELECT attempt_count, max_attempts FROM research_url_frontier WHERE id = ?`)
		.bind(itemId)
		.first<{ attempt_count?: number; max_attempts?: number }>();
	const nextAttempts = Number(row?.attempt_count ?? 0) + 1;
	const maxAttempts = Math.max(1, Number(row?.max_attempts ?? 3));
	const exhausted = nextAttempts >= maxAttempts;
	const backoffMs = Math.min(30 * 60_000, 120_000 * Math.pow(2, Math.max(0, nextAttempts - 1)));
	const nextRetryAt = exhausted ? null : new Date(Date.now() + backoffMs).toISOString();
	await db
		.prepare(
			`UPDATE research_url_frontier
			 SET status = ?, attempt_count = ?, last_error_class = ?, next_retry_at = ?, fetched_at = ?
			 WHERE id = ?`
		)
		.bind(exhausted ? 'failed' : 'queued', nextAttempts, errorClass || 'fetch_failed', nextRetryAt, now, itemId)
		.run();
}

/**
 * Execute a full Research Monster run for a topic:
 * plan -> discover -> capture -> extract -> compile -> verify.
 */
export async function runTopicResearch(
	db: SignalDatabase,
	topicId: string,
	opts: RunResearchOptions = {}
): Promise<ResearchTopicDetail> {
	const deadlineAt = Date.now() + Math.max(10_000, opts.deadlineMs ?? 90_000);
	const topicRow = await db
		.prepare('SELECT * FROM research_topics WHERE id = ?')
		.bind(topicId)
		.first<RawTopicRow>();
	if (!topicRow) {
		throw new SignalCoreError(404, 'topic_not_found', `Research topic ${topicId} not found.`);
	}
	const topic = mapTopicRow(topicRow);
	const fetchFn = opts.fetchFn ?? fetch;
	const actor = opts.actor || 'signal-research-monster';
	const runId = `run_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
	const startedAt = nowIso();

	await db
		.prepare(
			`INSERT INTO research_runs (id, topic_id, mode, plan_json, status, current_step, actor, started_at, created_at, updated_at)
			 VALUES (?, ?, 'full', ?, 'running', 'plan', ?, ?, ?, ?)`
		)
		.bind(
			runId,
			topicId,
			JSON.stringify({
				queries: [
					`"${topic.subject}" AI music video`,
					topic.featuredWork ? `"${topic.subject}" "${topic.featuredWork}"` : `"${topic.subject}" official social`
				]
			}),
			actor,
			startedAt,
			startedAt,
			startedAt
		)
		.run();

	await db
		.prepare("UPDATE research_topics SET status = 'running', updated_at = ? WHERE id = ?")
		.bind(startedAt, topicId)
		.run();

	await recordRunEvent(db, {
		runId,
		topicId,
		eventType: 'run.started',
		step: 'plan',
		payload: { subject: topic.subject, featuredWork: topic.featuredWork }
	});

	try {
		const discovered: DiscoveredHit[] = [];

		// Seed URLs first (always tier-1 operator/Showrunner context)
		for (const url of topic.seedUrls) {
			if (/^https?:\/\//i.test(url)) {
				discovered.push({
					url,
					title: `${topic.subject} — Submitted Reference`,
					snippet: topic.notes || `Submitted alongside ${topic.featuredWork || topic.subject}.`,
					adapter: 'seed'
				});
			}
		}

		// Live public discovery unless explicitly offline/unit test mode
		if (!opts.skipNetwork) {
			await db
				.prepare("UPDATE research_runs SET current_step = 'discover', updated_at = ? WHERE id = ?")
				.bind(nowIso(), runId)
				.run();

			const queries = [
				`"${topic.subject}" (site:x.com OR site:twitter.com)`,
				topic.featuredWork
					? `"${topic.subject}" "${topic.featuredWork}" (youtube OR suno OR music video)`
					: `"${topic.subject}" AI music creator`,
				`"${topic.subject}" (site:youtube.com OR site:instagram.com OR site:tiktok.com OR site:suno.com)`
			];

			const env: SignalProviderEnv = {
				...opts.providerEnv,
				exaApiKey:
					opts.providerEnv?.exaApiKey?.trim() ||
					opts.exaApiKey?.trim() ||
					process.env.EXA_API_KEY?.trim() ||
					process.env.SIGNAL_EXA_API_KEY?.trim() ||
					undefined
			};
			const exaKey = env.exaApiKey ?? '';

			if (exaKey) {
				let exaTotal = 0;
				for (const q of queries) {
					const exaHits = await discoverViaExa(q, exaKey, fetchFn).catch(() => []);
					discovered.push(...exaHits);
					exaTotal += exaHits.length;
					if (discovered.length >= 8) break;
				}
				await recordRunEvent(db, {
					runId,
					topicId,
					eventType: 'discover.completed',
					step: 'discover',
					adapter: 'exa',
					payload: { count: exaTotal, queries }
				});
			}

			if (discovered.length < 4 && env.jinaApiKey) {
				let jinaTotal = 0;
				for (const q of queries.slice(0, 2)) {
					const jinaHits = await discoverViaJinaSearch(q, env.jinaApiKey, fetchFn).catch(() => []);
					discovered.push(...jinaHits);
					jinaTotal += jinaHits.length;
					if (discovered.length >= 6) break;
				}
				if (jinaTotal > 0) {
					await recordRunEvent(db, {
						runId,
						topicId,
						eventType: 'discover.completed',
						step: 'discover',
						adapter: 'jina_search',
						payload: { count: jinaTotal }
					});
				}
			}

			// Zero-key native YouTube channel & video discovery (works out-of-the-box without Exa/Jina keys)
			if (discovered.length < 4 && Date.now() < deadlineAt) {
				const contextText = [opts.contextText || '', topic.notes || ''].filter(Boolean).join('\n');
				const ytHits = await discoverViaYouTubeSearch(
					topic.subject,
					topic.featuredWork,
					contextText,
					fetchFn
				).catch(() => []);
				if (ytHits.length > 0) {
					discovered.push(...ytHits);
				}
				await recordRunEvent(db, {
					runId,
					topicId,
					eventType: 'discover.completed',
					step: 'discover',
					adapter: 'youtube_search',
					payload: { count: ytHits.length }
				});
			}

			// Zero-key direct platform handle probing (verifies canonical vanity handle + relevance)
			if (discovered.length < 3 && Date.now() < deadlineAt) {
				const contextText = [opts.contextText || '', topic.notes || ''].filter(Boolean).join('\n');
				const seedHandleValues = [
					...topic.seedHandles.map((h) => h.replace(/^[A-Za-z]+:\s*@?/u, '')),
					...(opts.handleHints ?? [])
				];
				const probeHits = await discoverViaDirectHandleProbes(
					topic.subject,
					topic.featuredWork,
					seedHandleValues,
					contextText,
					fetchFn
				).catch(() => []);
				if (probeHits.length > 0) {
					discovered.push(...probeHits);
				}
				if (probeHits.length > 0 || seedHandleValues.length > 0) {
					await recordRunEvent(db, {
						runId,
						topicId,
						eventType: 'discover.completed',
						step: 'discover',
						adapter: 'direct_handle_probe',
						payload: { count: probeHits.length }
					});
				}
			}

			if (discovered.length < 2 && Date.now() < deadlineAt) {
				let ddgTotal = 0;
				for (const q of queries) {
					const ddgHits = await discoverViaDuckDuckGo(q, fetchFn).catch(() => []);
					discovered.push(...ddgHits);
					ddgTotal += ddgHits.length;
					if (discovered.length >= 5) break;
				}
				await recordRunEvent(db, {
					runId,
					topicId,
					eventType: 'discover.completed',
					step: 'discover',
					adapter: 'ddg-html',
					payload: { count: ddgTotal, queries }
				});
			}
		}

		const depthLevel = opts.depth === 'exhaustive' ? 3 : opts.depth === 'standard' ? 1 : 2;
		const maxWave1Urls = depthLevel >= 3 ? 7 : depthLevel === 2 ? 6 : 5;

		// Deduplicate discovered URLs
		const uniqueHits: DiscoveredHit[] = [];
		const seenUrls = new Set<string>();
		for (const h of discovered) {
			const norm = h.url.replace(/\/+$/, '').toLowerCase();
			if (seenUrls.has(norm)) continue;
			seenUrls.add(norm);
			uniqueHits.push(h);
			if (uniqueHits.length >= maxWave1Urls) break;
		}

		// Capture stage (multi-adapter: yt-dlp YouTube + Jina Reader + SSRF Direct)
		await db
			.prepare("UPDATE research_runs SET current_step = 'capture', updated_at = ? WHERE id = ?")
			.bind(nowIso(), runId)
			.run();

		const providerEnv: SignalProviderEnv = {
			...opts.providerEnv,
			exaApiKey: opts.providerEnv?.exaApiKey || opts.exaApiKey
		};

		const capturedEvidence: Array<{
			source: ResearchSourceRecord;
			title: string;
			excerpt: string;
			text: string;
		}> = [];
		const outboundForFrontier: string[] = [];

		for (const hit of uniqueHits) {
			if (Date.now() >= deadlineAt) break;
			try {
				const multi = opts.skipNetwork ? null : await captureUrlMultiAdapter(hit.url, providerEnv, fetchFn);
				const fetched = multi ? null : opts.skipNetwork ? null : await fetchPublicPageText(hit.url, fetchFn);
				const bodyText = multi?.markdown || fetched?.text || hit.snippet || hit.title;
				const title = multi?.title || fetched?.title || hit.title;
				const method = multi?.retrievalMethod ?? hit.adapter;
				const markdown = `Source: ${hit.url}\nAdapter: ${method}\nTitle: ${title}\n\n${bodyText}\n`;
				const sha = sha256Hex(markdown);
				const storageRel = `content/.captures/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}.md`;

				if (opts.workspaceRoot) {
					const abs = join(opts.workspaceRoot, storageRel);
					await mkdir(dirname(abs), { recursive: true });
					await writeFile(abs, markdown, 'utf8');
				}

				const source = await upsertSource(db, { url: hit.url, label: title });
				const capId = `cap_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
				await db
					.prepare(
						`INSERT INTO research_captures (
							id, topic_id, run_id, canonical_url, normalized_url, content_sha256, storage_path,
							http_status, retrieval_method, title, byte_size, excerpt, accessed_at, created_at
						 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
					)
					.bind(
						capId,
						topicId,
						runId,
						hit.url,
						hit.url.toLowerCase(),
						sha,
						storageRel,
						multi?.httpStatus ?? fetched?.status ?? null,
						method,
						title,
						Buffer.byteLength(markdown, 'utf8'),
						bodyText.slice(0, 320),
						nowIso(),
						nowIso()
					)
					.run();

				await db
					.prepare(`INSERT OR IGNORE INTO research_topic_captures (topic_id, capture_id, role) VALUES (?, ?, 'source')`)
					.bind(topicId, capId)
					.run();

				if (multi?.outboundUrls?.length) {
					outboundForFrontier.push(...multi.outboundUrls);
				}
				if (!opts.skipNetwork && opts.workspaceRoot && multi?.imageUrls?.length && Date.now() < deadlineAt) {
					await harvestMediaAssets(db, {
						topicId,
						captureId: capId,
						workspaceRoot: opts.workspaceRoot,
						imageUrls: multi.imageUrls,
						subject: topic.subject,
						fetchFn
					}).catch(() => 0);
				}

				capturedEvidence.push({
					source,
					title,
					excerpt: bodyText.slice(0, 320),
					text: bodyText
				});
			} catch {
				// Isolate single-URL capture/storage failures so healthy URLs still compile.
			}
		}

		// Recursive Frontier enqueue + optional depth-2/3 wave
		if (outboundForFrontier.length > 0 && Date.now() < deadlineAt) {
			const queuedCount = await enqueueFrontierUrls(db, {
				topicId,
				subject: topic.subject,
				featuredWork: topic.featuredWork,
				urls: outboundForFrontier.filter((u) => !seenUrls.has(u.replace(/\/+$/, '').toLowerCase())),
				depth: 2
			});
			if (queuedCount > 0) {
				await recordRunEvent(db, {
					runId,
					topicId,
					eventType: 'frontier.queued',
					step: 'deepen',
					payload: { depth: 2, queuedCount }
				});
			}
			if (!opts.skipNetwork && depthLevel >= 2 && capturedEvidence.length < maxWave1Urls && Date.now() < deadlineAt) {
				const frontier = (await listTopicFrontier(db, topicId))
					.filter((f) => f.status === 'queued' && f.onTarget)
					.slice(0, depthLevel >= 3 ? 3 : 2);
				for (const item of frontier) {
					if (Date.now() >= deadlineAt) break;
					try {
						const page = await captureUrlMultiAdapter(item.url, providerEnv, fetchFn);
						await recordFrontierAttempt(db, item.id, Boolean(page), page ? '' : 'capture_empty');
						if (!page) continue;
						const src = await upsertSource(db, { url: item.url, label: page.title });
						capturedEvidence.push({
							source: src,
							title: page.title,
							excerpt: page.markdown.slice(0, 320),
							text: page.markdown
						});
						if (depthLevel >= 3 && page.outboundUrls.length > 0) {
							await enqueueFrontierUrls(db, {
								topicId,
								subject: topic.subject,
								featuredWork: topic.featuredWork,
								urls: page.outboundUrls,
								depth: 3
							});
						}
					} catch (err) {
						const info = classifyNetworkError(err);
						await recordFrontierAttempt(db, item.id, false, info.code).catch(() => undefined);
					}
				}
			}
		}

		// Extract & Compile stage
		await db
			.prepare("UPDATE research_runs SET current_step = 'compile', updated_at = ? WHERE id = ?")
			.bind(nowIso(), runId)
			.run();

		const combinedText = [
			topic.seedHandles.join(' '),
			topic.notes,
			...capturedEvidence
				.filter((e) => !isShowrunnerPlatformUrl(e.source.url))
				.map((e) => `${e.source.url} ${e.title} ${e.text}`)
		].join('\n');

		const handles = extractSocialHandles(combinedText);
		const slug = `creator-${slugify(topic.subject)}`;
		const targetRelPath = `content/creators/${slug}.md`;
		const existingDoc = await getSignalDoc(db, slug);

		// Anti-poisoning guard: during a live network outage (0 sources captured and
		// 0 handles found), NEVER overwrite an already-verified dossier or delete its
		// claims, and NEVER pin `source_doc_slug` to an empty skeleton that would
		// permanently lock out future Auto-Pilot retries.
		if (!opts.skipNetwork && capturedEvidence.length === 0 && handles.length === 0) {
			const finishedAt = nowIso();
			const preserveExistingVerified = Boolean(
				existingDoc && ['verified', 'published'].includes(existingDoc.researchStatus)
			);
			await db
				.prepare(
					`UPDATE research_runs
					 SET status = 'failed', current_step = 'capture', error_class = 'research_no_network_evidence',
					     error_message = ?, ended_at = ?, updated_at = ?
					 WHERE id = ?`
				)
				.bind(
					preserveExistingVerified
						? 'No live sources captured; preserved existing verified dossier.'
						: 'No live sources or handles captured (network/adapter empty); left topic eligible for retry.',
					finishedAt,
					finishedAt,
					runId
				)
				.run();
			await db
				.prepare(`UPDATE research_topics SET status = ?, updated_at = ? WHERE id = ?`)
				.bind(preserveExistingVerified ? 'draft_ready' : 'needs_operator', finishedAt, topicId)
				.run();
			await recordRunEvent(db, {
				runId,
				topicId,
				eventType: 'run.no_evidence_preserved',
				step: 'capture',
				payload: { preservedExistingVerified: preserveExistingVerified }
			});
			const detail = await getTopicDetail(db, topicId);
			return detail!;
		}

		// Also protect an already-verified dossier from being downgraded by a thin partial run.
		const existingVerified = Boolean(
			existingDoc && ['verified', 'published'].includes(existingDoc.researchStatus)
		);

		const claimLines: Array<{ text: string; sources: ResearchSourceRecord[]; verified: boolean }> =
			[];

		if (topic.featuredWork) {
			const publicationName = opts.showrunnerName?.trim() || 'Showrunner';
			claimLines.push({
				text: `${topic.subject} submitted the featured work "${topic.featuredWork}" for ${publicationName} broadcast consideration.`,
				sources: capturedEvidence.slice(0, 2).map((e) => e.source),
				verified: true
			});
		}
		if (handles.length > 0) {
			claimLines.push({
				text: `Verified public creator attribution handles: ${handles.map((h) => h.handle).join(', ')}.`,
				sources: capturedEvidence.slice(0, 2).map((e) => e.source),
				verified: capturedEvidence.length > 0 || topic.seedHandles.length > 0
			});
		}
		for (const ev of capturedEvidence.slice(0, 3)) {
			const cleanSentence = ev.excerpt.replace(/\s+/g, ' ').trim();
			if (cleanSentence.length >= 24) {
				claimLines.push({
					text: `${ev.title}: ${cleanSentence.slice(0, 240)}`,
					sources: [ev.source],
					verified: ev.source.sourceTier <= 2
				});
			}
		}

		const verifiedStatus: 'verified' | 'needs_review' =
			capturedEvidence.length >= 2 || (capturedEvidence.length >= 1 && handles.length > 0)
				? 'verified'
				: 'needs_review';

		const mdLines: string[] = [
			`# ${topic.subject}`,
			'',
			`- **Kind:** ${topic.topicKind}`,
			`- **Status:** ${verifiedStatus}`,
			...(topic.featuredWork ? [`- **Featured Work:** ${topic.featuredWork}`] : []),
			...(handles.length
				? [`- **Social Handles:** ${handles.map((h) => h.handle).join(' · ')}`]
				: ['- **Social Handles:** Pending curator verification']),
			`- **Updated:** ${nowIso()}`,
			'',
			'## Summary & Attribution Notes',
			'',
			topic.notes ||
				`Creator dossier compiled by SIGNAL Research Monster for ${topic.subject}${topic.featuredWork ? ` ("${topic.featuredWork}")` : ''}.`,
			''
		];

		if (claimLines.length > 0) {
			mdLines.push('## Verified & Observed Claims', '');
			for (const c of claimLines) {
				const cites = c.sources.map((s) => `[${s.domain}](${s.url})`).join(', ');
				mdLines.push(`- ${c.text}${cites ? ` (${cites})` : ''}`);
			}
			mdLines.push('');
		}

		if (capturedEvidence.length > 0) {
			mdLines.push('## Captured Sources', '');
			for (const ev of capturedEvidence) {
				mdLines.push(`- [${ev.title}](${ev.source.url}) — Tier ${ev.source.sourceTier}`);
			}
			mdLines.push('');
		}

		const markdownBody = mdLines.join('\n');

		if (existingVerified && verifiedStatus !== 'verified') {
			const finishedAt = nowIso();
			await db
				.prepare(
					`UPDATE research_runs
					 SET status = 'succeeded', current_step = 'verify', ended_at = ?, updated_at = ?
					 WHERE id = ?`
				)
				.bind(finishedAt, finishedAt, runId)
				.run();
			await db
				.prepare(`UPDATE research_topics SET status = 'draft_ready', updated_at = ? WHERE id = ?`)
				.bind(finishedAt, topicId)
				.run();
			await recordRunEvent(db, {
				runId,
				topicId,
				eventType: 'run.preserved_verified_dossier',
				step: 'verify',
				payload: { slug, sourcesCaptured: capturedEvidence.length }
			});
			const detail = await getTopicDetail(db, topicId);
			return detail!;
		}

		if (opts.workspaceRoot) {
			const abs = join(opts.workspaceRoot, targetRelPath);
			await mkdir(dirname(abs), { recursive: true });
			await writeFile(abs, markdownBody, 'utf8');
		}

		await upsertSignalDoc(db, {
			slug,
			title: topic.subject,
			category: 'creators',
			sourcePath: targetRelPath,
			body: markdownBody,
			documentType: topic.topicKind,
			researchStatus: verifiedStatus,
			visibility: 'internal',
			subjectKey: normalizeSubjectKey(topic.subject)
		});

		// Replace claims for this dossier cleanly so re-runs stay idempotent
		await db.prepare('DELETE FROM research_claims WHERE doc_slug = ?').bind(slug).run();
		for (const c of claimLines) {
			const claimId = `clm_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
			await db
				.prepare(
					`INSERT INTO research_claims (id, doc_slug, claim_text, confidence, verified, created_at)
					 VALUES (?, ?, ?, ?, ?, ?)`
				)
				.bind(claimId, slug, c.text, c.verified ? 'verified' : 'observed', c.verified ? 1 : 0, nowIso())
				.run();
			for (const src of c.sources) {
				await db
					.prepare(
						'INSERT OR IGNORE INTO research_claim_sources (claim_id, source_id) VALUES (?, ?)'
					)
					.bind(claimId, src.id)
					.run();
			}
		}

		// Project canonical entities, mentions, relationships & local hybrid vectors
		const onto = await projectDossierToOntology(db, {
			docSlug: slug,
			subject: topic.subject,
			topicKind: topic.topicKind,
			featuredWork: topic.featuredWork,
			markdown: markdownBody,
			handles,
			genre: opts.genre,
			compId: opts.compId,
			showTitle: opts.showTitle,
			contentDid: opts.contentDid,
			creatorDid: opts.creatorDid
		}).catch(() => null);

		await indexDocumentAndCaptures(db, {
			topicId,
			docSlug: slug,
			title: topic.subject,
			markdown: markdownBody,
			sourceKind: 'doc'
		}).catch(() => undefined);

		const finishedAt = nowIso();
		const finalTopicStatus: TopicStatus =
			verifiedStatus === 'verified' ? 'draft_ready' : 'needs_operator';

		await db
			.prepare(
				`UPDATE research_topics
				 SET status = ?, source_doc_slug = ?, updated_at = ?
				 WHERE id = ?`
			)
			.bind(finalTopicStatus, slug, finishedAt, topicId)
			.run();

		// Link any matching editorial pipeline tasks that reference this creator
		await db
			.prepare(
				`UPDATE pipeline_tasks
				 SET source_doc_slug = COALESCE(source_doc_slug, ?), updated_at = ?
				 WHERE lower(subject) = lower(?)`
			)
			.bind(slug, finishedAt, topic.subject)
			.run();

		await db
			.prepare(
				`UPDATE research_runs
				 SET status = 'succeeded', current_step = 'verify', ended_at = ?, updated_at = ?
				 WHERE id = ?`
			)
			.bind(finishedAt, finishedAt, runId)
			.run();

		await recordRunEvent(db, {
			runId,
			topicId,
			eventType: 'run.succeeded',
			step: 'verify',
			payload: {
				slug,
				sourcesCaptured: capturedEvidence.length,
				handlesFound: handles.map((h) => h.handle),
				entitiesExtracted: onto?.extractedCount ?? 0,
				relationshipsCreated: onto?.relationshipsCreated ?? 0,
				researchStatus: verifiedStatus
			}
		});

		const detail = await getTopicDetail(db, topicId);
		return detail!;
	} catch (cause) {
		const msg = cause instanceof Error ? cause.message : String(cause);
		const failedAt = nowIso();
		await db
			.prepare(
				`UPDATE research_runs
				 SET status = 'failed', error_class = 'research_run_failed', error_message = ?, ended_at = ?, updated_at = ?
				 WHERE id = ?`
			)
			.bind(msg, failedAt, failedAt, runId)
			.run();
		await db
			.prepare("UPDATE research_topics SET status = 'needs_operator', updated_at = ? WHERE id = ?")
			.bind(failedAt, topicId)
			.run();
		await recordRunEvent(db, {
			runId,
			topicId,
			eventType: 'run.failed',
			payload: { error: msg }
		});
		throw new SignalCoreError(500, 'research_run_failed', msg);
	}
}

export async function deepenTopicFrontier(
	db: SignalDatabase,
	topicId: string,
	opts: RunResearchOptions & { maxUrls?: number } = {}
): Promise<{
	fetched: number;
	failed: number;
	queuedNext: number;
	detail: ResearchTopicDetail | null;
}> {
	const topic = await getTopicDetail(db, topicId);
	if (!topic) throw new SignalCoreError(404, 'topic_not_found', `Research topic ${topicId} not found.`);
	const now = nowIso();
	const frontierRows = await db
		.prepare(
			`SELECT id, url, depth FROM research_url_frontier
			 WHERE topic_id = ? AND status = 'queued'
			   AND (next_retry_at IS NULL OR next_retry_at <= ?)
			 ORDER BY priority_score DESC, depth ASC
			 LIMIT ?`
		)
		.bind(topicId, now, Math.min(8, Math.max(1, opts.maxUrls ?? 4)))
		.all<{ id: string; url: string; depth: number }>();
	const frontier = frontierRows.results ?? [];

	const env: SignalProviderEnv = {
		...opts.providerEnv,
		exaApiKey: opts.providerEnv?.exaApiKey || opts.exaApiKey
	};
	const fetchFn = opts.fetchFn ?? fetch;
	let fetched = 0;
	let failed = 0;
	let queuedNext = 0;

	for (const item of frontier) {
		try {
			const page = opts.skipNetwork ? null : await captureUrlMultiAdapter(item.url, env, fetchFn);
			await recordFrontierAttempt(db, item.id, Boolean(page), page ? '' : 'capture_empty');
			if (!page) {
				failed++;
				continue;
			}
			fetched++;
			const src = await upsertSource(db, { url: item.url, label: page.title });
			if (topic.doc?.slug) {
				const claimId = `clm_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
				await db
					.prepare(
						`INSERT INTO research_claims (id, doc_slug, claim_text, confidence, verified, created_at)
						 VALUES (?, ?, ?, 'observed', ?, ?)`
					)
					.bind(
						claimId,
						topic.doc.slug,
						`${page.title}: ${page.markdown.slice(0, 220)}`,
						src.sourceTier <= 2 ? 1 : 0,
						nowIso()
					)
					.run();
				await db
					.prepare(`INSERT OR IGNORE INTO research_claim_sources (claim_id, source_id) VALUES (?, ?)`)
					.bind(claimId, src.id)
					.run();
				await indexDocumentAndCaptures(db, {
					topicId,
					docSlug: topic.doc.slug,
					title: page.title,
					markdown: page.markdown,
					sourceKind: 'capture'
				}).catch(() => undefined);
			}
			if (opts.workspaceRoot && page.imageUrls.length > 0) {
				await harvestMediaAssets(db, {
					topicId,
					workspaceRoot: opts.workspaceRoot,
					imageUrls: page.imageUrls,
					subject: topic.subject,
					fetchFn
				}).catch(() => 0);
			}
			if (item.depth < 3 && page.outboundUrls.length > 0) {
				queuedNext += await enqueueFrontierUrls(db, {
					topicId,
					subject: topic.subject,
					featuredWork: topic.featuredWork,
					urls: page.outboundUrls,
					depth: item.depth + 1
				});
			}
		} catch (err) {
			failed++;
			const info = classifyNetworkError(err);
			await recordFrontierAttempt(db, item.id, false, info.code).catch(() => undefined);
		}
	}

	const refreshed = await getTopicDetail(db, topicId);
	if (refreshed?.doc) {
		await projectDossierToOntology(db, {
			docSlug: refreshed.doc.slug,
			subject: refreshed.subject,
			topicKind: refreshed.topicKind,
			featuredWork: refreshed.featuredWork,
			markdown: refreshed.doc.body,
			handles: refreshed.extractedHandles,
			compId: opts.compId,
			showTitle: opts.showTitle
		}).catch(() => undefined);
	}
	return { fetched, failed, queuedNext, detail: refreshed };
}
