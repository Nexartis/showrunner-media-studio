// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import type { SignalDatabase, SignalDoc, SignalSearchHit } from './types.ts';

export function slugify(input: string): string {
	const clean = String(input || '')
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 72);
	return clean || 'untitled';
}

export function normalizeSubjectKey(input: string): string {
	return String(input || '')
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

export function countWords(text: string): number {
	const cleaned = String(text || '')
		.replace(/[#*_`>[\]()]/g, ' ')
		.trim();
	if (!cleaned) return 0;
	return cleaned.split(/\s+/).filter(Boolean).length;
}

const HANDLE_PRIORITY: Record<string, number> = {
	X: 0,
	YT: 1,
	IG: 2,
	TikTok: 3,
	Suno: 4,
	Udio: 5
};

const PLATFORM_OWN_HANDLES = new Set([
	'aimusicvideo',
	'aimvshow',
	'musicvideoshow',
	'musicvideoshowai',
	'ocmeco',
	'ocmeregistry',
	'nexartis',
	'dropasignal',
	'centerstageai',
	'thesoundroom'
]);

export function extractSocialHandles(text: string): Array<{ handle: string; platform: string }> {
	const found: Array<{ handle: string; platform: string }> = [];
	const seen = new Set<string>();
	const push = (platform: string, rawHandle: string) => {
		const clean = rawHandle.replace(/^@+/, '').replace(/[.,;:!?)'"\\]+$/, '');
		if (!clean || clean.length < 2 || clean.length > 36) return;
		const normalized = clean.toLowerCase();
		if (PLATFORM_OWN_HANDLES.has(normalized)) return;
		const key = `${platform}:${normalized}`;
		if (seen.has(key)) return;
		seen.add(key);
		found.push({ handle: `${platform}: @${clean}`, platform });
	};

	for (const m of text.matchAll(
		/\b(X|Twitter|IG|Instagram|YT|YouTube|TikTok|Suno|Udio):\s*@([A-Za-z0-9_.-]{2,36})\b/giu
	)) {
		const rawPlat = m[1].toLowerCase();
		const plat =
			rawPlat === 'twitter' || rawPlat === 'x'
				? 'X'
				: rawPlat === 'instagram' || rawPlat === 'ig'
					? 'IG'
					: rawPlat === 'youtube' || rawPlat === 'yt'
						? 'YT'
						: rawPlat === 'tiktok'
							? 'TikTok'
							: rawPlat === 'suno'
								? 'Suno'
								: 'Udio';
		push(plat, m[2]);
	}
	const skipX = new Set([
		'home',
		'explore',
		'search',
		'intent',
		'i',
		'share',
		'hashtag',
		'status',
		'settings',
		'tos',
		'privacy',
		'login'
	]);
	for (const m of text.matchAll(
		/https?:\/\/(?:www\.|mobile\.)?(?:x\.com|twitter\.com)\/([A-Za-z0-9_]{2,30})(?:\/|$|\?|\s)/giu
	)) {
		if (!skipX.has(m[1].toLowerCase())) push('X', m[1]);
	}
	const skipIg = new Set(['p', 'reel', 'reels', 'explore', 'stories', 'accounts', 'tv', 'share']);
	for (const m of text.matchAll(
		/https?:\/\/(?:www\.)?instagram\.com\/([A-Za-z0-9_.]{2,30})(?:\/|$|\?|\s)/giu
	)) {
		if (!skipIg.has(m[1].toLowerCase())) push('IG', m[1]);
	}
	for (const m of text.matchAll(
		/https?:\/\/(?:www\.|m\.)?youtube\.com\/@([A-Za-z0-9_.-]{2,36})(?:\/|$|\?|\s)/giu
	)) {
		push('YT', m[1]);
	}
	// YouTube embedded player JSON metadata — ONLY ownerProfileUrl (never canonicalBaseUrl,
	// which also appears for sidebar recommended channels on watch pages)
	for (const m of text.matchAll(/"ownerProfileUrl"\s*:\s*"(?:https?:\/\/(?:www\.)?youtube\.com)?\/@([A-Za-z0-9_.-]{2,36})"/giu)) {
		push('YT', m[1]);
	}
	for (const m of text.matchAll(
		/https?:\/\/(?:www\.)?tiktok\.com\/@([A-Za-z0-9_.]{2,32})(?:\/|$|\?|\s)/giu
	)) {
		push('TikTok', m[1]);
	}
	for (const m of text.matchAll(
		/https?:\/\/(?:www\.)?(?:suno\.com|suno\.ai)\/@([A-Za-z0-9_.-]{2,36})(?:\/|$|\?|\s)/giu
	)) {
		push('Suno', m[1]);
	}
	for (const m of text.matchAll(
		/https?:\/\/(?:www\.)?udio\.com\/creators\/([A-Za-z0-9_.-]{2,36})(?:\/|$|\?|\s)/giu
	)) {
		push('Udio', m[1]);
	}
	return found.sort(
		(a, b) => (HANDLE_PRIORITY[a.platform] ?? 99) - (HANDLE_PRIORITY[b.platform] ?? 99)
	);
}

function normalizedWords(value: string): string[] {
	return String(value || '')
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.toLowerCase()
		.replace(/[^a-z0-9@]+/g, ' ')
		.trim()
		.split(/\s+/)
		.filter(Boolean);
}

export function titleMatchScore(query: string, title: string): number {
	const queryWords = normalizedWords(query);
	const titleWords = normalizedWords(title);
	if (!queryWords.length || !titleWords.length) return 0;
	const querySet = new Set(queryWords);
	const titleSet = new Set(titleWords);
	const shared = titleWords.filter((word) => querySet.has(word)).length;
	if (!shared) return 0;
	const queryCoverage = shared / querySet.size;
	const titleCoverage = shared / titleSet.size;
	const normalizedQuery = queryWords.join(' ');
	const normalizedTitle = titleWords.join(' ');
	const phraseBonus =
		normalizedQuery.includes(normalizedTitle) || normalizedTitle.includes(normalizedQuery) ? 1 : 0;
	return phraseBonus + queryCoverage + titleCoverage;
}

function ftsQueryString(raw: string): string {
	const terms = normalizedWords(raw)
		.map((t) => t.replace(/^@/, ''))
		.filter((t) => t.length >= 2)
		.slice(0, 8);
	if (terms.length === 0) return '';
	return terms.map((t) => `"${t.replaceAll('"', '')}"*`).join(' OR ');
}

export interface UpsertSignalDocInput {
	slug: string;
	title: string;
	category: string;
	sourcePath: string;
	excerpt?: string;
	body: string;
	documentType?: string;
	researchStatus?: 'verified' | 'needs_review' | 'draft' | 'unverified';
	visibility?: 'internal' | 'public';
	subjectKey?: string;
}

export async function upsertSignalDoc(
	db: SignalDatabase,
	input: UpsertSignalDocInput
): Promise<SignalDoc> {
	const now = new Date().toISOString();
	const excerpt =
		input.excerpt?.trim() ||
		input.body
			.split('\n')
			.map((l) => l.replace(/^#+\s*/, '').trim())
			.filter((l) => l.length > 20)
			.slice(0, 2)
			.join(' ')
			.slice(0, 280);
	const wordCount = countWords(input.body);
	const documentType = input.documentType || input.category || 'creator';
	const researchStatus = input.researchStatus || 'needs_review';
	const visibility = input.visibility || 'internal';
	const subjectKey = input.subjectKey || normalizeSubjectKey(input.title);

	await db
		.prepare(
			`INSERT INTO docs (slug, title, category, source_path, excerpt, word_count, body, ingested_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(slug) DO UPDATE SET
			   title = excluded.title,
			   category = excluded.category,
			   source_path = excluded.source_path,
			   excerpt = excluded.excerpt,
			   word_count = excluded.word_count,
			   body = excluded.body,
			   ingested_at = excluded.ingested_at`
		)
		.bind(
			input.slug,
			input.title,
			input.category,
			input.sourcePath,
			excerpt,
			wordCount,
			input.body,
			now
		)
		.run();

	await db
		.prepare(
			`INSERT INTO research_documents (doc_slug, document_type, research_status, visibility, subject_key, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?)
			 ON CONFLICT(doc_slug) DO UPDATE SET
			   document_type = excluded.document_type,
			   research_status = excluded.research_status,
			   visibility = excluded.visibility,
			   subject_key = excluded.subject_key,
			   updated_at = excluded.updated_at`
		)
		.bind(input.slug, documentType, researchStatus, visibility, subjectKey, now)
		.run();

	await db.prepare('DELETE FROM docs_fts WHERE slug = ?').bind(input.slug).run();
	await db
		.prepare('INSERT INTO docs_fts (slug, title, category, excerpt, body) VALUES (?, ?, ?, ?, ?)')
		.bind(input.slug, input.title, input.category, excerpt, input.body)
		.run();

	const doc = await getSignalDoc(db, input.slug);
	if (!doc) {
		throw new Error(`Failed to reload persisted SIGNAL document ${input.slug}`);
	}
	return doc;
}

interface RawDocRow {
	slug: string;
	title: string;
	category: string;
	source_path: string;
	excerpt: string;
	word_count: number;
	body: string;
	ingested_at: string;
	document_type: string | null;
	research_status: string | null;
	visibility: string | null;
	claim_count: number | null;
	source_count: number | null;
}

function mapDocRow(row: RawDocRow): SignalDoc {
	return {
		slug: row.slug,
		title: row.title,
		category: row.category,
		sourcePath: row.source_path,
		excerpt: row.excerpt,
		wordCount: Number(row.word_count ?? 0),
		body: row.body,
		ingestedAt: row.ingested_at,
		documentType: row.document_type || row.category || 'creator',
		researchStatus: (row.research_status as SignalDoc['researchStatus']) || 'needs_review',
		visibility: (row.visibility as SignalDoc['visibility']) || 'internal',
		claimCount: Number(row.claim_count ?? 0),
		sourceCount: Number(row.source_count ?? 0)
	};
}

export async function getSignalDoc(db: SignalDatabase, slug: string): Promise<SignalDoc | null> {
	const row = await db
		.prepare(
			`SELECT d.*, rd.document_type, rd.research_status, rd.visibility,
				(SELECT COUNT(*) FROM research_claims c WHERE c.doc_slug = d.slug) AS claim_count,
				(SELECT COUNT(DISTINCT cs.source_id)
					FROM research_claims c
					JOIN research_claim_sources cs ON cs.claim_id = c.id
					WHERE c.doc_slug = d.slug) AS source_count
			 FROM docs d
			 LEFT JOIN research_documents rd ON rd.doc_slug = d.slug
			 WHERE d.slug = ?`
		)
		.bind(slug)
		.first<RawDocRow>();
	return row ? mapDocRow(row) : null;
}

export async function listSignalDocs(
	db: SignalDatabase,
	opts: { category?: string; limit?: number } = {}
): Promise<SignalDoc[]> {
	const limit = Math.min(200, Math.max(1, opts.limit ?? 100));
	const sql = opts.category
		? `SELECT d.*, rd.document_type, rd.research_status, rd.visibility,
				(SELECT COUNT(*) FROM research_claims c WHERE c.doc_slug = d.slug) AS claim_count,
				(SELECT COUNT(DISTINCT cs.source_id)
					FROM research_claims c
					JOIN research_claim_sources cs ON cs.claim_id = c.id
					WHERE c.doc_slug = d.slug) AS source_count
			 FROM docs d
			 LEFT JOIN research_documents rd ON rd.doc_slug = d.slug
			 WHERE d.category = ?
			 ORDER BY d.ingested_at DESC
			 LIMIT ?`
		: `SELECT d.*, rd.document_type, rd.research_status, rd.visibility,
				(SELECT COUNT(*) FROM research_claims c WHERE c.doc_slug = d.slug) AS claim_count,
				(SELECT COUNT(DISTINCT cs.source_id)
					FROM research_claims c
					JOIN research_claim_sources cs ON cs.claim_id = c.id
					WHERE c.doc_slug = d.slug) AS source_count
			 FROM docs d
			 LEFT JOIN research_documents rd ON rd.doc_slug = d.slug
			 ORDER BY d.ingested_at DESC
			 LIMIT ?`;
	const stmt = opts.category ? db.prepare(sql).bind(opts.category, limit) : db.prepare(sql).bind(limit);
	const { results } = await stmt.all<RawDocRow>();
	return (results ?? []).map(mapDocRow);
}

export async function searchSignalCorpus(
	db: SignalDatabase,
	opts: { query: string; limit?: number }
): Promise<SignalSearchHit[]> {
	const query = String(opts.query || '').trim();
	const limit = Math.min(40, Math.max(1, opts.limit ?? 12));
	if (!query) return [];

	const bySlug = new Map<string, SignalSearchHit>();

	// 1. Title coverage ranking (high precision for creator names & track titles)
	const { results: allDocs } = await db
		.prepare(
			`SELECT d.slug, d.title, d.excerpt, d.category, d.word_count,
				rd.document_type, rd.research_status
			 FROM docs d
			 LEFT JOIN research_documents rd ON rd.doc_slug = d.slug
			 LIMIT 2000`
		)
		.all<{
			slug: string;
			title: string;
			excerpt: string;
			category: string;
			word_count: number;
			document_type: string | null;
			research_status: string | null;
		}>();

	for (const row of allDocs ?? []) {
		const score = Math.max(
			titleMatchScore(query, row.title),
			titleMatchScore(query, `${row.title} ${row.slug.replaceAll('-', ' ')}`) * 0.95
		);
		if (score <= 0) continue;
		bySlug.set(row.slug, {
			key: `doc:${row.slug}`,
			kind: 'doc',
			id: row.slug,
			slug: row.slug,
			title: row.title,
			excerpt: row.excerpt,
			document_type: row.document_type || row.category || 'creator',
			research_status: row.research_status || 'needs_review',
			word_count: Number(row.word_count ?? 0),
			href: `/signal?doc=${encodeURIComponent(row.slug)}`,
			score: score * 2
		});
	}

	// 2. SQLite FTS5 lexical match across full dossier bodies
	const fts = ftsQueryString(query);
	if (fts) {
		try {
			const { results: ftsRows } = await db
				.prepare(
					`SELECT f.slug, d.title, d.category, d.word_count,
						snippet(docs_fts, 4, '', '', '…', 24) AS snippet_excerpt,
						d.excerpt AS fallback_excerpt,
						rd.document_type, rd.research_status
					 FROM docs_fts f
					 JOIN docs d ON d.slug = f.slug
					 LEFT JOIN research_documents rd ON rd.doc_slug = d.slug
					 WHERE docs_fts MATCH ?
					 ORDER BY bm25(docs_fts)
					 LIMIT ?`
				)
				.bind(fts, limit)
				.all<{
					slug: string;
					title: string;
					category: string;
					word_count: number;
					snippet_excerpt: string;
					fallback_excerpt: string;
					document_type: string | null;
					research_status: string | null;
				}>();

			(ftsRows ?? []).forEach((row, idx) => {
				const ftsScore = 1 / (idx + 1);
				const existing = bySlug.get(row.slug);
				if (existing) {
					existing.score += ftsScore;
					if (!existing.excerpt && row.snippet_excerpt) {
						existing.excerpt = row.snippet_excerpt;
					}
				} else {
					bySlug.set(row.slug, {
						key: `doc:${row.slug}`,
						kind: 'doc',
						id: row.slug,
						slug: row.slug,
						title: row.title,
						excerpt: row.snippet_excerpt || row.fallback_excerpt || '',
						document_type: row.document_type || row.category || 'creator',
						research_status: row.research_status || 'needs_review',
						word_count: Number(row.word_count ?? 0),
						href: `/signal?doc=${encodeURIComponent(row.slug)}`,
						score: ftsScore
					});
				}
			});
		} catch {
			// Malformed FTS syntax gracefully degrades to title hits
		}
	}

	return [...bySlug.values()]
		.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
		.slice(0, limit);
}
