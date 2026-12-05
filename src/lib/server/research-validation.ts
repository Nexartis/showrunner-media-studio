// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
	createOrFindTopic,
	getSignalDoc,
	runTopicResearch,
	searchSignalCorpus
} from '../../../packages/signal-core/src/index';
import { resolveDesktopIntakeRoot } from './local-showrunner-session';
import { getEmbeddedSignalRuntime, resolveSignalProviderEnv } from './signal-runtime';
import { ClassifiedError, SingleFlight, classifyHttpStatus, withRetry } from './resilience';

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

function signalConfigPath(): string {
	const explicit = process.env.MEDIA_STUDIO_SIGNAL_CONFIG_PATH?.trim();
	if (explicit) return resolve(explicit);
	return join(dirname(resolveDesktopIntakeRoot()), 'signal-config.json');
}

interface SavedSignalConfig {
	url?: string;
	exaApiKey?: string;
}

function readSavedSignalConfig(): SavedSignalConfig {
	try {
		const path = signalConfigPath();
		if (!existsSync(path)) return {};
		const parsed = JSON.parse(readFileSync(path, 'utf8')) as SavedSignalConfig;
		return parsed && typeof parsed === 'object' ? parsed : {};
	} catch {
		return {};
	}
}

function writeSavedSignalConfig(next: SavedSignalConfig): void {
	const path = signalConfigPath();
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.${process.pid}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
	renameSync(tmp, path);
}

export function readSavedSignalDeskUrl(): string | null {
	const url = readSavedSignalConfig().url;
	return typeof url === 'string' && url.trim() ? url.trim() : null;
}

export function resolveExaApiKey(): string {
	return (
		process.env.EXA_API_KEY?.trim() ||
		process.env.SIGNAL_EXA_API_KEY?.trim() ||
		readSavedSignalConfig().exaApiKey?.trim() ||
		''
	);
}

export function saveExaApiKey(rawKey: string): boolean {
	const current = readSavedSignalConfig();
	const trimmed = rawKey.trim();
	const next: SavedSignalConfig = {
		...current,
		...(trimmed ? { exaApiKey: trimmed } : {})
	};
	if (!trimmed) delete next.exaApiKey;
	writeSavedSignalConfig(next);
	return Boolean(trimmed);
}

export function saveSignalDeskUrl(rawUrl: string): string {
	const trimmed = rawUrl.trim();
	if (!trimmed) {
		throw new ResearchValidationError('signal_url_required', 'SIGNAL Research Desk URL is required.', 400);
	}
	const current = readSavedSignalConfig();
	if (trimmed.toLowerCase() === 'embedded') {
		writeSavedSignalConfig({ ...current, url: 'embedded' });
		cache.clear();
		return 'embedded';
	}
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new ResearchValidationError('signal_url_invalid', 'Enter "embedded" or a valid http:// or https:// URL.', 400);
	}
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		throw new ResearchValidationError('signal_url_invalid', 'SIGNAL URL must use http:// or https://.', 400);
	}
	const normalized = `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/$/u, '');
	writeSavedSignalConfig({ ...current, url: normalized });
	cache.clear();
	return normalized;
}

export function resolveSignalDeskUrl(): string {
	return (
		process.env.SIGNAL_RESEARCH_URL?.trim() ||
		process.env.SIGNAL_OZZYDEV_CONSOLE_URL?.trim() ||
		readSavedSignalDeskUrl() ||
		'embedded'
	).replace(/\/$/u, '');
}

export function isEmbeddedSignalMode(): boolean {
	return resolveSignalDeskUrl().toLowerCase() === 'embedded';
}

function baseUrl(): string {
	return resolveSignalDeskUrl();
}

export interface SignalDeskHealth {
	connected: boolean;
	status: 'connected' | 'offline';
	mode: 'embedded' | 'remote';
	url: string;
	checkedAt: string;
	corpusReachable: boolean;
	monsterReady: boolean;
	exaConfigured: boolean;
	error?: string;
}

export async function probeSignalHealth(): Promise<SignalDeskHealth> {
	const url = resolveSignalDeskUrl();
	const checkedAt = new Date().toISOString();
	const exaConfigured = Boolean(resolveExaApiKey());

	if (url.toLowerCase() === 'embedded') {
		try {
			const runtime = await getEmbeddedSignalRuntime();
			await runtime.db.prepare('SELECT 1 AS ok').first();
			return {
				connected: true,
				status: 'connected',
				mode: 'embedded',
				url: 'embedded',
				checkedAt,
				corpusReachable: true,
				monsterReady: true,
				exaConfigured
			};
		} catch (cause) {
			return {
				connected: false,
				status: 'offline',
				mode: 'embedded',
				url: 'embedded',
				checkedAt,
				corpusReachable: false,
				monsterReady: false,
				exaConfigured,
				error: cause instanceof Error ? cause.message : String(cause)
			};
		}
	}

	let monsterReady = false;
	let corpusReachable = false;
	let error: string | undefined;

	try {
		const [healthRes, searchRes] = await Promise.all([
			fetch(`${url}/api/monster/health`, {
				headers: { accept: 'application/json' },
				signal: AbortSignal.timeout(3000)
			}).catch(() => null),
			fetch(`${url}/api/search?q=creator&limit=1`, {
				headers: { accept: 'application/json' },
				signal: AbortSignal.timeout(3000)
			}).catch(() => null)
		]);
		if (healthRes?.ok) monsterReady = true;
		if (searchRes?.ok) corpusReachable = true;
		if (!monsterReady && !corpusReachable) {
			error = `Could not reach SIGNAL Research Desk at ${url}`;
		}
	} catch (cause) {
		error = cause instanceof Error ? cause.message : String(cause);
	}

	const connected = monsterReady || corpusReachable;
	return {
		connected,
		status: connected ? 'connected' : 'offline',
		mode: 'remote',
		url,
		checkedAt,
		corpusReachable,
		monsterReady,
		exaConfigured,
		...(error ? { error } : {})
	};
}

export function extractSocialHandleFromBody(
	body: string
): { handle: string; platform: string } | null {
	const explicit = body.match(/\b(X|IG|YT|TikTok|Suno|Udio):\s*(@[A-Za-z0-9_.-]{1,36})\b/u);
	if (explicit) {
		return { handle: `${explicit[1]}: ${explicit[2]}`, platform: explicit[1] };
	}
	const xUrl = body.match(/https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/([A-Za-z0-9_]{1,30})\b/iu);
	if (xUrl && !['home', 'explore', 'search', 'intent', 'i'].includes(xUrl[1].toLowerCase())) {
		return { handle: `X: @${xUrl[1]}`, platform: 'X' };
	}
	const igUrl = body.match(/https?:\/\/(?:www\.)?instagram\.com\/([A-Za-z0-9_.]{1,30})\b/iu);
	if (igUrl && !['p', 'reel', 'explore', 'stories'].includes(igUrl[1].toLowerCase())) {
		return { handle: `IG: @${igUrl[1]}`, platform: 'IG' };
	}
	return null;
}

async function jsonFetch<T>(url: string, timeoutMs = 5000): Promise<T> {
	return withRetry(
		async () => {
			const response = await fetch(url, {
				headers: { accept: 'application/json' },
				signal: AbortSignal.timeout(timeoutMs)
			});
			if (!response.ok) {
				const info = classifyHttpStatus(response.status, response.headers.get('retry-after'), url);
				if (info.disposition === 'transient') {
					throw new ClassifiedError(info);
				}
				const statusCode =
					response.status === 401 || response.status === 403
						? response.status
						: response.status === 404
							? 404
							: 503;
				const errorCode =
					response.status === 401 || response.status === 403
						? 'research_auth_failed'
						: response.status === 404
							? 'research_not_found'
							: 'research_unreachable';
				throw new ResearchValidationError(
					errorCode,
					`SIGNAL research returned HTTP ${response.status}`,
					statusCode
				);
			}
			return (await response.json()) as T;
		},
		{ maxAttempts: 3, baseDelayMs: 400, maxDelayMs: 3_000 }
	).catch((err) => {
		if (err instanceof ResearchValidationError) throw err;
		throw new ResearchValidationError(
			'research_unreachable',
			err instanceof Error ? err.message : 'SIGNAL research request failed',
			503
		);
	});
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
	if (isEmbeddedSignalMode()) {
		const { db } = await getEmbeddedSignalRuntime();
		const hits = await searchSignalCorpus(db, { query, limit: 6 });
		return hits.map((h) => ({
			kind: h.kind,
			slug: h.slug,
			title: h.title,
			excerpt: h.excerpt,
			href: h.href,
			research_status: h.research_status,
			document_type: h.document_type
		}));
	}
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

async function fetchDocBody(slug: string): Promise<string | null> {
	if (isEmbeddedSignalMode()) {
		const { db } = await getEmbeddedSignalRuntime();
		const doc = await getSignalDoc(db, slug);
		return doc?.body ?? null;
	}
	const detail = await jsonFetch<{ doc?: { body?: string } }>(
		`${baseUrl()}/api/docs/${encodeURIComponent(slug)}`
	);
	return typeof detail.doc?.body === 'string' && detail.doc.body.trim() ? detail.doc.body : null;
}

const validationFlight = new SingleFlight<ResearchValidation>();

export function clearResearchValidationCache(): void {
	cache.clear();
}

export async function validateLabel(input: ResearchValidationInput): Promise<ResearchValidation> {
	const artist = input.artist.trim();
	const title = input.title.trim();
	const cacheKey = `${artist}\u0000${title}`;
	const cached = cache.get(cacheKey);
	if (cached && cached.expires > Date.now()) return cached.value;

	return validationFlight.run(cacheKey, async () => {
		const rechecked = cache.get(cacheKey);
		if (rechecked && rechecked.expires > Date.now()) return rechecked.value;

		const checkedAt = new Date().toISOString();
		let hits: SearchHit[];
		try {
			hits = await queryHits([artist, title].filter(Boolean).join(' '));
			if (!hits.some((hit) => hit.kind === 'doc') && artist) hits = await queryHits(artist);
		} catch (error) {
			// Do NOT negative-cache transient unavailability so immediate recovery works on next call
			return {
				status: 'unavailable',
				researchStatus: 'unavailable',
				dossier: null,
				sources: [],
				conflictNotes: [],
				excerpt: '',
				checkedAt,
				errorClass: error instanceof ResearchValidationError ? error.code : 'research_unreachable'
			};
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
		let docBodyFetchFailed = false;
		try {
			const fullBody = await fetchDocBody(best.slug);
			if (fullBody) body = fullBody;
		} catch {
			// The search hit remains useful evidence, but do NOT cache degraded excerpt-only verdicts!
			docBodyFetchFailed = true;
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
			if (!docBodyFetchFailed) cacheSet(cacheKey, result, CACHE_TTL_MS);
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
				href: isEmbeddedSignalMode()
					? `/?station=signal&doc=${encodeURIComponent(best.slug)}`
					: `${baseUrl()}${best.href ?? `/research/doc/${best.slug}`}`,
				researchStatus
			},
			sources: extractSources(body),
			conflictNotes: conflictNotes(body),
			excerpt: cleanLine(body).slice(0, 600),
			checkedAt
		};
		if (!docBodyFetchFailed) cacheSet(cacheKey, result, CACHE_TTL_MS);
		return result;
	});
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
			try {
				results[index] = await validateLabel(items[index]);
			} catch (err) {
				results[index] = {
					status: 'unavailable',
					researchStatus: 'unavailable',
					dossier: null,
					sources: [],
					conflictNotes: [],
					excerpt: '',
					checkedAt: new Date().toISOString(),
					errorClass: err instanceof ResearchValidationError ? err.code : 'research_unreachable'
				};
			}
		}
	}
	await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
	return results;
}

export async function createResearchTopic(input: {
	subject: string;
	featuredWork?: string;
	notes?: string;
	seedHandles?: string[];
	seedUrls?: string[];
	runImmediately?: boolean;
}): Promise<{ topicId: string; href: string; docSlug?: string | null }> {
	const subject = input.subject.trim();
	if (!subject) {
		throw new ResearchValidationError(
			'research_subject_required',
			'A creator subject is required',
			422
		);
	}

	if (isEmbeddedSignalMode()) {
		const { db, workspaceRoot } = await getEmbeddedSignalRuntime();
		const { topic } = await createOrFindTopic(db, {
			subject,
			featuredWork: input.featuredWork ?? '',
			topicKind: 'new-creator',
			seedHandles: input.seedHandles ?? [],
			seedUrls: input.seedUrls ?? [],
			notes: input.notes ?? 'AIMVS branding review validation request'
		});
		let docSlug = topic.sourceDocSlug;
		if (input.runImmediately !== false) {
			const providerEnv = await resolveSignalProviderEnv();
			const detail = await runTopicResearch(db, topic.id, {
				workspaceRoot,
				exaApiKey: providerEnv.exaApiKey ?? resolveExaApiKey(),
				providerEnv,
				actor: 'branding-review-operator'
			});
			docSlug = detail.sourceDocSlug;
			cache.clear();
		}
		return {
			topicId: topic.id,
			href: `/?station=signal&topic=${encodeURIComponent(topic.id)}`,
			docSlug
		};
	}

	const response = await withRetry(
		async () => {
			const res = await fetch(`${baseUrl()}/api/monster/topics`, {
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
			if (!res.ok) {
				const info = classifyHttpStatus(res.status, res.headers.get('retry-after'));
				if (info.disposition === 'transient') {
					throw new ClassifiedError(info);
				}
			}
			return res;
		},
		{ maxAttempts: 3, baseDelayMs: 500, maxDelayMs: 4_000 }
	);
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
