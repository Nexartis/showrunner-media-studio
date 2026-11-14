// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

/**
 * The SIGNAL research outcome vocabulary. Branding review states extend this
 * with `pending`; one owner prevents the two unions drifting apart.
 */
export const RESEARCH_VALIDATION_STATUSES = [
	'verified',
	'needs_review',
	'unverified',
	'unavailable'
] as const;
export type ResearchValidationStatus = (typeof RESEARCH_VALIDATION_STATUSES)[number];

export interface ResearchDossier {
	slug: string;
	title: string;
	href: string;
	researchStatus: string;
}

export interface ResearchSource {
	label: string;
	url: string;
}

export interface ResearchValidation {
	status: ResearchValidationStatus;
	researchStatus: string;
	dossier: ResearchDossier | null;
	sources: ResearchSource[];
	conflictNotes: string[];
	excerpt: string;
	checkedAt: string;
	errorClass?: string;
	topicHref?: string;
}

export interface ResearchValidationInput {
	title: string;
	artist: string;
	handle?: string;
}

interface SearchHit {
	kind?: string;
	slug?: string;
	title?: string;
	excerpt?: string;
	href?: string;
	research_status?: string;
	document_type?: string;
}

interface CacheEntry {
	value: ResearchValidation;
	expires: number;
}

const CACHE_TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 512;
const cache = new Map<string, CacheEntry>();

function cacheSet(key: string, value: ResearchValidation, ttlMs: number): void {
	const now = Date.now();
	for (const [cachedKey, entry] of cache) {
		if (entry.expires <= now) cache.delete(cachedKey);
	}
	while (cache.size >= MAX_CACHE_ENTRIES) {
		const oldest = cache.keys().next();
		if (oldest.done) break;
		cache.delete(oldest.value);
	}
	cache.set(key, { value, expires: now + ttlMs });
}

export class ResearchValidationError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly status = 503
	) {
		super(message);
		this.name = 'ResearchValidationError';
	}
}

function baseUrl(): string {
	return (
		process.env.SIGNAL_RESEARCH_URL ??
		process.env.SIGNAL_OZZYDEV_CONSOLE_URL ??
		'http://127.0.0.1:5175'
	).replace(/\/$/, '');
}

async function jsonFetch<T>(url: string, timeoutMs = 5000): Promise<T> {
	const response = await fetch(url, {
		headers: { accept: 'application/json' },
		signal: AbortSignal.timeout(timeoutMs)
	});
	if (!response.ok) {
		throw new ResearchValidationError(
			'research_unreachable',
			`SIGNAL research returned HTTP ${response.status}`,
			503
		);
	}
	return (await response.json()) as T;
}

function cleanLine(value: string): string {
	return value
		.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
		.replace(/[*_`>#]/g, '')
		.replace(/\s+/g, ' ')
		.trim();
}

function extractSources(body: string): ResearchSource[] {
	const sources: ResearchSource[] = [];
	const seen = new Set<string>();
	for (const match of body.matchAll(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g)) {
		const url = match[2].replace(/[.,;]+$/, '');
		if (!url || seen.has(url)) continue;
		seen.add(url);
		sources.push({ label: cleanLine(match[1]).slice(0, 160), url });
		if (sources.length >= 8) break;
	}
	for (const match of body.matchAll(/https?:\/\/[^\s)\]]+/g)) {
		const url = match[0].replace(/[.,;]+$/, '');
		if (!url || seen.has(url)) continue;
		seen.add(url);
		sources.push({ label: 'Source', url });
		if (sources.length >= 8) break;
	}
	return sources;
}

function conflictNotes(body: string): string[] {
	return body
		.split('\n')
		.map(cleanLine)
		.filter((line) => line.length >= 24)
		.filter((line) =>
			/(collision|different .*name|excluded|unverified|open question|not verified|requires review|identity)/i.test(
				line
			)
		)
		.slice(0, 4);
}

const GENERIC_ARTISTS = new Set([
	'aimvs creator',
	'aimvs',
	'unknown',
	'unknown artist',
	'aimvs weekly show',
	'creator'
]);

function normalizeName(value: string): string {
	return value
		.toLowerCase()
		.replace(/&/g, ' and ')
		.replace(/\([^)]*\)/g, ' ')
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

function matchDossier(
	hit: SearchHit,
	body: string,
	artist: string,
	title: string
): { matched: boolean; artistInTitle: boolean; titleMatch: boolean; genericArtist: boolean } {
	const normalizedArtist = normalizeName(artist);
	const normalizedTitle = normalizeName(title);
	const genericArtist = !normalizedArtist || GENERIC_ARTISTS.has(normalizedArtist);
	const titleText = normalizeName(String(hit.title ?? ''));
	const documentText = normalizeName(`${hit.title ?? ''} ${body}`);
	const artistInTitle = !genericArtist
		? normalizedArtist.length >= 3 && titleText.includes(normalizedArtist)
		: false;
	const titleMatch = normalizedTitle.length >= 4 && documentText.includes(normalizedTitle);
	return {
		matched: genericArtist ? titleMatch : artistInTitle || titleMatch,
		artistInTitle,
		titleMatch,
		genericArtist
	};
}

function scoreDoc(hit: SearchHit, artist: string, title: string): number {
	const haystack = `${hit.title ?? ''} ${hit.excerpt ?? ''}`.toLowerCase();
	const artistMatch = artist ? haystack.includes(artist.toLowerCase()) : false;
	const titleMatch = title ? haystack.includes(title.toLowerCase()) : false;
	return (
		(artistMatch ? 2 : 0) + (titleMatch ? 2 : 0) + (hit.research_status === 'verified' ? 1 : 0)
	);
}

async function queryHits(query: string): Promise<SearchHit[]> {
	const payload = await jsonFetch<{ ok?: boolean; hits?: SearchHit[] }>(
		`${baseUrl()}/api/search?q=${encodeURIComponent(query)}&limit=6`
	);
	if (!payload.ok || !Array.isArray(payload.hits)) {
		throw new ResearchValidationError(
			'research_response_invalid',
			'SIGNAL search returned no usable hits',
			502
		);
	}
	return payload.hits;
}

export async function validateLabel(input: ResearchValidationInput): Promise<ResearchValidation> {
	const artist = input.artist.trim();
	const title = input.title.trim();
	const cacheKey = `${artist}\u0000${title}`;
	const cached = cache.get(cacheKey);
	if (cached && cached.expires > Date.now()) return cached.value;

	const checkedAt = new Date().toISOString();
	let hits: SearchHit[];
	try {
		hits = await queryHits([artist, title].filter(Boolean).join(' '));
		if (!hits.some((hit) => hit.kind === 'doc') && artist) hits = await queryHits(artist);
	} catch (error) {
		const failure: ResearchValidation = {
			status: 'unavailable',
			researchStatus: 'unavailable',
			dossier: null,
			sources: [],
			conflictNotes: [],
			excerpt: '',
			checkedAt,
			errorClass: error instanceof ResearchValidationError ? error.code : 'research_unreachable'
		};
		cacheSet(cacheKey, failure, 10_000);
		return failure;
	}

	const docs = hits
		.filter((hit) => hit.kind === 'doc' && hit.slug)
		.sort((a, b) => scoreDoc(b, artist, title) - scoreDoc(a, artist, title));
	const best = docs[0];

	if (!best?.slug) {
		const topicHit = hits.find((hit) => hit.kind === 'chunk' && hit.href);
		const result: ResearchValidation = {
			status: 'unverified',
			researchStatus: 'unverified',
			dossier: null,
			sources: topicHit?.excerpt ? extractSources(topicHit.excerpt) : [],
			conflictNotes: [],
			excerpt: topicHit?.excerpt ? cleanLine(topicHit.excerpt).slice(0, 500) : '',
			checkedAt,
			...(topicHit?.href ? { topicHref: `${baseUrl()}${topicHit.href}` } : {})
		};
		cacheSet(cacheKey, result, CACHE_TTL_MS);
		return result;
	}

	let body = best.excerpt ?? '';
	try {
		const detail = await jsonFetch<{ doc?: { body?: string } }>(
			`${baseUrl()}/api/docs/${encodeURIComponent(best.slug)}`
		);
		if (typeof detail.doc?.body === 'string' && detail.doc.body.trim()) body = detail.doc.body;
	} catch {
		// The search hit remains useful evidence even when the reader is unavailable.
	}

	const match = matchDossier(best, body, artist, title);
	if (!match.matched) {
		const topicHit = hits.find((hit) => hit.kind === 'chunk' && hit.href);
		const result: ResearchValidation = {
			status: 'unverified',
			researchStatus: 'unverified',
			dossier: null,
			sources: [],
			conflictNotes: [],
			excerpt: '',
			checkedAt,
			...(topicHit?.href ? { topicHref: `${baseUrl()}${topicHit.href}` } : {})
		};
		cacheSet(cacheKey, result, CACHE_TTL_MS);
		return result;
	}
	const exactTitle = match.titleMatch;
	const verifiedStatus =
		['verified', 'published'].includes(String(best.research_status ?? '')) &&
		match.artistInTitle &&
		exactTitle;
	const researchStatus = String(best.research_status ?? 'unknown');
	const result: ResearchValidation = {
		status: verifiedStatus ? 'verified' : 'needs_review',
		researchStatus,
		dossier: {
			slug: best.slug,
			title: best.title ?? best.slug,
			href: `${baseUrl()}${best.href ?? `/research/doc/${best.slug}`}`,
			researchStatus
		},
		sources: extractSources(body),
		conflictNotes: conflictNotes(body),
		excerpt: cleanLine(body).slice(0, 600),
		checkedAt
	};
	cacheSet(cacheKey, result, CACHE_TTL_MS);
	return result;
}

export async function validateLabels(
	items: ResearchValidationInput[],
	concurrency = 4
): Promise<ResearchValidation[]> {
	const results: ResearchValidation[] = new Array(items.length);
	let cursor = 0;
	async function worker(): Promise<void> {
		while (cursor < items.length) {
			const index = cursor++;
			results[index] = await validateLabel(items[index]);
		}
	}
	await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
	return results;
}

export async function createResearchTopic(input: {
	subject: string;
	featuredWork?: string;
	notes?: string;
}): Promise<{ topicId: string; href: string }> {
	const subject = input.subject.trim();
	if (!subject) {
		throw new ResearchValidationError(
			'research_subject_required',
			'A creator subject is required',
			422
		);
	}
	const response = await fetch(`${baseUrl()}/api/monster/topics`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', accept: 'application/json' },
		body: JSON.stringify({
			subject,
			featured_work: input.featuredWork ?? '',
			topic_kind: 'new-creator',
			notes: input.notes ?? 'AIMVS branding review validation request',
			link_pipeline: false
		}),
		signal: AbortSignal.timeout(8000)
	});
	if (!response.ok) {
		throw new ResearchValidationError(
			'research_topic_create_failed',
			`SIGNAL research topic create returned HTTP ${response.status}`,
			502
		);
	}
	const payload = (await response.json()) as { ok?: boolean; topic?: { id?: string } };
	const topicId = payload.topic?.id;
	if (!payload.ok || !topicId) {
		throw new ResearchValidationError(
			'research_topic_create_incomplete',
			'SIGNAL research did not return a topic id',
			502
		);
	}
	return { topicId, href: `${baseUrl()}/research/${topicId}` };
}
