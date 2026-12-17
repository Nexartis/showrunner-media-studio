// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Desktop-native SIGNAL Research Monster multi-adapter discovery, capture,
// YouTube metadata/transcript extraction, and optional LLM synthesis layer.

import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
	ClassifiedError,
	classifyHttpStatus,
	classifyNetworkError,
	withRetry
} from './resilience.ts';

const execFileAsync = promisify(execFile);

export interface SignalProviderEnv {
	exaApiKey?: string;
	jinaApiKey?: string;
	openrouterApiKey?: string;
	anthropicApiKey?: string;
	openaiApiKey?: string;
	voyageApiKey?: string;
	openrouterModel?: string;
}

export interface AdapterHealthRow {
	id: string;
	label: string;
	category: 'search' | 'fetch' | 'media' | 'ai' | 'embed';
	status: 'ready' | 'fallback' | 'unconfigured';
	detail: string;
}

export interface DiscoveredHit {
	url: string;
	title: string;
	snippet: string;
	adapter: string;
	score?: number;
}

export interface CapturedPage {
	url: string;
	title: string;
	markdown: string;
	html?: string;
	httpStatus: number;
	retrievalMethod: 'jina_reader' | 'direct_fetch' | 'yt_dlp' | 'youtube_native' | 'exa_snippet';
	imageUrls: string[];
	outboundUrls: string[];
	transcript?: string;
}

let cachedYtDlpPath: string | null | undefined;
let cachedYtDlpNullCheckedAtMs = 0;
const YT_DLP_NULL_TTL_MS = 60_000;

export async function detectYtDlpBinary(): Promise<string | null> {
	if (typeof cachedYtDlpPath === 'string') return cachedYtDlpPath;
	if (cachedYtDlpPath === null && Date.now() - cachedYtDlpNullCheckedAtMs < YT_DLP_NULL_TTL_MS) {
		return null;
	}
	for (const candidate of [
		'/opt/homebrew/bin/yt-dlp',
		'/usr/local/bin/yt-dlp',
		'/usr/bin/yt-dlp',
		'yt-dlp'
	]) {
		try {
			await execFileAsync(candidate, ['--version'], { timeout: 3000 });
			cachedYtDlpPath = candidate;
			return candidate;
		} catch {
			// continue
		}
	}
	cachedYtDlpPath = null;
	cachedYtDlpNullCheckedAtMs = Date.now();
	return null;
}

export async function probeSignalAdapters(env: SignalProviderEnv): Promise<AdapterHealthRow[]> {
	const ytDlp = await detectYtDlpBinary();
	return [
		{
			id: 'exa',
			label: 'Exa Semantic Search',
			category: 'search',
			status: env.exaApiKey ? 'ready' : 'unconfigured',
			detail: env.exaApiKey ? 'Keychain / env key active' : 'Optional — add Exa key in Settings'
		},
		{
			id: 'jina_search',
			label: 'Jina Web Search',
			category: 'search',
			status: env.jinaApiKey ? 'ready' : 'unconfigured',
			detail: env.jinaApiKey
				? 'Authenticated s.jina.ai'
				: 'Optional — requires Jina API key in Settings'
		},
		{
			id: 'youtube_native',
			label: 'YouTube Native Discovery & Capture',
			category: 'search',
			status: 'ready',
			detail: 'Zero-key YouTube channel, handle & metadata harvester active'
		},
		{
			id: 'jina_reader',
			label: 'Jina Markdown Reader',
			category: 'fetch',
			status: env.jinaApiKey ? 'ready' : 'fallback',
			detail: env.jinaApiKey ? 'Authenticated r.jina.ai' : 'Zero-config clean Markdown reader'
		},
		{
			id: 'duckduckgo',
			label: 'DuckDuckGo Discovery',
			category: 'search',
			status: 'fallback',
			detail: 'Zero-key fallback search active'
		},
		{
			id: 'yt_dlp',
			label: 'YouTube Metadata & VTT Transcripts',
			category: 'media',
			status: ytDlp ? 'ready' : 'unconfigured',
			detail: ytDlp ? `Detected ${ytDlp}` : 'Install yt-dlp for YouTube transcripts & media'
		},
		{
			id: 'llm',
			label: 'SIGNAL AI Synthesis & Rewrite',
			category: 'ai',
			status:
				env.openrouterApiKey || env.anthropicApiKey || env.openaiApiKey
					? 'ready'
					: 'fallback',
			detail: env.openrouterApiKey
				? 'OpenRouter active'
				: env.anthropicApiKey
					? 'Anthropic active'
					: env.openaiApiKey
						? 'OpenAI active'
						: 'Offline deterministic synthesis (add AI key in Settings for LLM)'
		},
		{
			id: 'embed',
			label: 'Hybrid Vector Index',
			category: 'embed',
			status: env.voyageApiKey ? 'ready' : 'fallback',
			detail: env.voyageApiKey
				? 'Voyage neural vectors + FTS5'
				: 'Local hash_ngram vectors + 4 FTS5 indexes (100% offline)'
		}
	];
}

export function isSafePublicResearchUrl(rawUrl: string): boolean {
	try {
		const parsed = new URL(rawUrl);
		if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
		const host = parsed.hostname.toLowerCase();
		if (
			host === 'localhost' ||
			host === '127.0.0.1' ||
			host === '::1' ||
			host === '0.0.0.0' ||
			host.endsWith('.local') ||
			host.endsWith('.internal')
		) {
			return false;
		}
		if (/^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return false;
		return true;
	} catch {
		return false;
	}
}

export function stripHtmlToText(html: string): string {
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

export function extractUrlsFromText(text: string, baseUrl: string): {
	imageUrls: string[];
	outboundUrls: string[];
} {
	const images = new Set<string>();
	const links = new Set<string>();
	const ogMatches = text.matchAll(
		/<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image)["'][^>]+content=["']([^"']+)["']/gi
	);
	for (const m of ogMatches) {
		try {
			const resolved = new URL(m[1], baseUrl).href;
			if (isSafePublicResearchUrl(resolved)) images.add(resolved);
		} catch {
			// skip
		}
	}
	const mdImgMatches = text.matchAll(/!\[[^\]]*\]\((https?:\/\/[^\s)]+)\)/g);
	for (const m of mdImgMatches) {
		if (isSafePublicResearchUrl(m[1]) && !/pixel|tracker|spacer|favicon/i.test(m[1])) {
			images.add(m[1]);
		}
	}
	const hrefMatches = text.matchAll(/href=["'](https?:\/\/[^"'\s]+)["']/gi);
	for (const m of hrefMatches) {
		if (isSafePublicResearchUrl(m[1])) links.add(m[1]);
	}
	const mdLinkMatches = text.matchAll(/(?<!!)\[[^\]]+\]\((https?:\/\/[^\s)]+)\)/g);
	for (const m of mdLinkMatches) {
		if (isSafePublicResearchUrl(m[1])) links.add(m[1]);
	}
	return {
		imageUrls: [...images].slice(0, 8),
		outboundUrls: [...links].slice(0, 30)
	};
}

async function fetchTransientAware(
	url: string,
	init: RequestInit,
	fetchFn: typeof fetch,
	opts: { maxAttempts?: number; baseDelayMs?: number; maxDelayMs?: number } = {}
): Promise<Response> {
	return withRetry(
		async () => {
			const res = await fetchFn(url, init);
			if (!res.ok) {
				const info = classifyHttpStatus(res.status, res.headers.get('retry-after'), url);
				if (info.disposition === 'transient') {
					try {
						await res.body?.cancel();
					} catch {
						// ignore
					}
					throw new ClassifiedError(info);
				}
			}
			return res;
		},
		{
			maxAttempts: opts.maxAttempts ?? 3,
			baseDelayMs: opts.baseDelayMs ?? 500,
			maxDelayMs: opts.maxDelayMs ?? 6_000
		}
	);
}

async function readBoundedResponseText(res: Response, maxBytes: number): Promise<string> {
	if (!res.body) return (await res.text()).slice(0, maxBytes);
	const reader = res.body.getReader();
	const decoder = new TextDecoder('utf-8', { fatal: false });
	let out = '';
	let total = 0;
	try {
		while (total < maxBytes) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value || value.byteLength === 0) continue;
			const remaining = maxBytes - total;
			const chunk = value.byteLength > remaining ? value.subarray(0, remaining) : value;
			total += chunk.byteLength;
			out += decoder.decode(chunk, { stream: true });
			if (total >= maxBytes) {
				await reader.cancel().catch(() => undefined);
				break;
			}
		}
		out += decoder.decode();
	} finally {
		try {
			reader.releaseLock();
		} catch {
			// ignore
		}
	}
	return out;
}

async function fetchPublicUrlSafely(
	initialUrl: string,
	headers: Record<string, string>,
	timeoutMs: number,
	fetchFn: typeof fetch
): Promise<{ response: Response; finalUrl: string } | null> {
	let currentUrl = initialUrl;
	for (let hop = 0; hop < 5; hop += 1) {
		if (!isSafePublicResearchUrl(currentUrl)) return null;
		const res = await fetchTransientAware(
			currentUrl,
			{
				headers,
				redirect: 'manual',
				signal: AbortSignal.timeout(timeoutMs)
			},
			fetchFn,
			{ maxAttempts: 2, baseDelayMs: 500, maxDelayMs: 3_000 }
		);
		if (res.status >= 300 && res.status < 400) {
			const loc = res.headers.get('location');
			try {
				await res.body?.cancel();
			} catch {
				// ignore
			}
			if (!loc) return null;
			try {
				currentUrl = new URL(loc, currentUrl).href;
			} catch {
				return null;
			}
			continue;
		}
		return { response: res, finalUrl: currentUrl };
	}
	return null;
}

export async function discoverViaExa(
	query: string,
	apiKey: string,
	fetchFn: typeof fetch = fetch
): Promise<DiscoveredHit[]> {
	try {
		const res = await fetchTransientAware(
			'https://api.exa.ai/search',
			{
				method: 'POST',
				headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
				body: JSON.stringify({
					query,
					numResults: 6,
					contents: { text: { maxCharacters: 1600 } }
				}),
				signal: AbortSignal.timeout(10_000)
			},
			fetchFn,
			{ maxAttempts: 3, baseDelayMs: 600, maxDelayMs: 5_000 }
		);
		if (!res.ok) return [];
		const data = (await res.json()) as {
			results?: Array<{ url?: string; title?: string; text?: string; score?: number }>;
		};
		return (data.results ?? [])
			.filter((r) => typeof r.url === 'string' && isSafePublicResearchUrl(r.url))
			.map((r) => ({
				url: r.url!,
				title: String(r.title || r.url).slice(0, 180),
				snippet: String(r.text || '').slice(0, 1200),
				adapter: 'exa',
				score: typeof r.score === 'number' ? r.score : 0.85
			}));
	} catch {
		return [];
	}
}

export async function discoverViaJinaSearch(
	query: string,
	jinaApiKey?: string,
	fetchFn: typeof fetch = fetch
): Promise<DiscoveredHit[]> {
	try {
		const headers: Record<string, string> = {
			accept: 'application/json',
			'x-respond-with': 'no-content'
		};
		if (jinaApiKey) headers.authorization = `Bearer ${jinaApiKey}`;
		const res = await fetchTransientAware(
			`https://s.jina.ai/${encodeURIComponent(query)}`,
			{
				headers,
				signal: AbortSignal.timeout(9_000)
			},
			fetchFn,
			{ maxAttempts: 3, baseDelayMs: 700, maxDelayMs: 6_000 }
		);
		if (!res.ok) return [];
		const data = (await res.json()) as {
			data?: Array<{ url?: string; title?: string; description?: string; content?: string }>;
		};
		return (data.data ?? [])
			.filter((r) => typeof r.url === 'string' && isSafePublicResearchUrl(r.url))
			.slice(0, 6)
			.map((r) => ({
				url: r.url!,
				title: String(r.title || r.url).slice(0, 180),
				snippet: String(r.description || r.content || '').slice(0, 1000),
				adapter: 'jina_search',
				score: 0.78
			}));
	} catch {
		return [];
	}
}

export async function discoverViaDuckDuckGo(
	query: string,
	fetchFn: typeof fetch = fetch
): Promise<DiscoveredHit[]> {
	try {
		const res = await fetchTransientAware(
			`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
			{
				headers: { 'user-agent': 'Mozilla/5.0 (compatible; ShowrunnerSignalMonster/2.0)' },
				signal: AbortSignal.timeout(8_000)
			},
			fetchFn,
			{ maxAttempts: 2, baseDelayMs: 800, maxDelayMs: 3_000 }
		);
		if (!res.ok) return [];
		const html = await readBoundedResponseText(res, 256_000);
		// Detect anti-bot challenge pages immediately without hammering DDG
		if (/(anomaly\.js|challenge-form|verify you are human|bots use duckduckgo)/i.test(html)) {
			return [];
		}
		const hits: DiscoveredHit[] = [];
		const regex = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
		let match: RegExpExecArray | null;
		while ((match = regex.exec(html)) !== null && hits.length < 6) {
			let href = match[1];
			if (href.includes('uddg=')) {
				const uddg = new URLSearchParams(href.split('?')[1] ?? '').get('uddg');
				if (uddg) href = uddg;
			}
			if (!isSafePublicResearchUrl(href)) continue;
			hits.push({
				url: href,
				title: stripHtmlToText(match[2]).slice(0, 180) || href,
				snippet: '',
				adapter: 'duckduckgo',
				score: 0.62
			});
		}
		return hits;
	} catch {
		return [];
	}
}

export async function captureYouTubeWithYtDlp(url: string): Promise<CapturedPage | null> {
	const bin = await detectYtDlpBinary();
	if (!bin) return null;
	if (!/(youtube\.com\/(watch|@|channel|shorts)|youtu\.be\/)/i.test(url)) return null;
	let tempDir: string | null = null;
	try {
		tempDir = await mkdtemp(join(tmpdir(), 'signal-ytdlp-'));
		const { stdout } = await withRetry(
			async () => {
				try {
					return await execFileAsync(
						bin,
						[
							'--dump-single-json',
							'--skip-download',
							'--write-auto-subs',
							'--sub-lang',
							'en.*',
							'--sub-format',
							'vtt',
							'-o',
							join(tempDir!, '%(id)s.%(ext)s'),
							url
						],
						{ timeout: 18_000, maxBuffer: 6 * 1024 * 1024 }
					);
				} catch (err) {
					const rec = err as { stderr?: string; message?: string; code?: string };
					const text = `${rec?.stderr ?? ''} ${rec?.message ?? ''}`;
					// Fail fast on private/removed/age-gated/sign-in-required videos
					if (
						/(private video|video unavailable|sign in to confirm|age-restricted|not available|404)/i.test(
							text
						)
					) {
						throw new ClassifiedError(
							{
								disposition: 'permanent',
								code: 'yt_dlp_unavailable',
								message: text.slice(-240)
							},
							err
						);
					}
					if (
						/(timed out|429|500|502|503|504|connection reset|temporarily unavailable|urlopen error)/i.test(
							text
						) ||
						rec?.code === 'ETIMEDOUT'
					) {
						throw new ClassifiedError(
							{
								disposition: 'transient',
								code: 'yt_dlp_transient',
								message: text.slice(-240)
							},
							err
						);
					}
					throw new ClassifiedError(classifyNetworkError(err), err);
				}
			},
			{ maxAttempts: 2, baseDelayMs: 1_000, maxDelayMs: 3_000 }
		);
		const info = JSON.parse(stdout) as {
			title?: string;
			channel?: string;
			uploader?: string;
			uploader_id?: string;
			channel_follower_count?: number;
			description?: string;
			thumbnail?: string;
			webpage_url?: string;
			upload_date?: string;
		};
		let transcript = '';
		const files = await readdir(tempDir);
		const vtt = files.find((f) => f.endsWith('.vtt'));
		if (vtt) {
			const rawVtt = await readFile(join(tempDir, vtt), 'utf8');
			transcript = rawVtt
				.replace(/WEBVTT[\s\S]*?\n\n/i, '')
				.replace(/\d{2}:\d{2}:\d{2}\.\d{3}\s+-->\s+[^\n]+/g, '')
				.replace(/<[^>]+>/g, '')
				.replace(/\s+/g, ' ')
				.trim()
				.slice(0, 4000);
		}
		const lines = [
			`# ${info.title || url}`,
			info.channel ? `- Channel: ${info.channel}` : '',
			info.uploader_id ? `- Handle: ${info.uploader_id}` : '',
			typeof info.channel_follower_count === 'number'
				? `- Subscribers: ${info.channel_follower_count.toLocaleString()}`
				: '',
			info.upload_date ? `- Uploaded: ${info.upload_date}` : '',
			'',
			info.description ? String(info.description).slice(0, 4000) : '',
			transcript ? `\n## Transcript Excerpt\n${transcript}` : ''
		].filter(Boolean);
		const markdown = lines.join('\n');
		const extracted = extractUrlsFromText(markdown, info.webpage_url || url);
		const imageUrls = [
			...(info.thumbnail && isSafePublicResearchUrl(info.thumbnail) ? [info.thumbnail] : []),
			...extracted.imageUrls
		];
		return {
			url: info.webpage_url || url,
			title: String(info.title || url).slice(0, 180),
			markdown,
			httpStatus: 200,
			retrievalMethod: 'yt_dlp',
			imageUrls: [...new Set(imageUrls)].slice(0, 6),
			outboundUrls: extracted.outboundUrls,
			transcript
		};
	} catch {
		return null;
	} finally {
		if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
	}
}

const GENERIC_CREATOR_STOP_WORDS = new Set([
	'the',
	'and',
	'for',
	'with',
	'from',
	'official',
	'music',
	'video',
	'videos',
	'studio',
	'studios',
	'records',
	'record',
	'productions',
	'production',
	'channel',
	'tv',
	'ai',
	'art',
	'arts',
	'project',
	'collective',
	'band',
	'entertainment',
	'media',
	'branded',
	'bumper',
	'aimvs',
	'aimv',
	'visualizer',
	'episode',
	'ep',
	'part',
	'pt',
	'vol',
	'feat',
	'ft',
	'remix',
	'cover',
	'original',
	'version',
	'show',
	'forum',
	'new',
	'our',
	'why',
	'how',
	'what',
	'that',
	'this',
	'both',
	'about',
	'without'
]);

const BROWSER_USER_AGENT =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function compactAlphaNum(value: string): string {
	return String(value || '')
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]/g, '');
}

function significantTokens(value: string): string[] {
	return String(value || '')
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim()
		.split(/\s+/)
		.filter((w) => w.length >= 3 && !GENERIC_CREATOR_STOP_WORDS.has(w));
}

function hasWordToken(haystack: string, token: string): boolean {
	if (!token) return false;
	const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(haystack);
}

function extractYtInitialData(html: string): Record<string, unknown> | null {
	const patterns = [
		/var\s+ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/,
		/window\["ytInitialData"\]\s*=\s*(\{[\s\S]*?\});\s*<\/script>/,
		/ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/
	];
	for (const re of patterns) {
		const m = html.match(re);
		if (!m?.[1]) continue;
		try {
			return JSON.parse(m[1]) as Record<string, unknown>;
		} catch {
			// continue to next pattern
		}
	}
	return null;
}

function youtubeRunsText(node: unknown): string {
	if (!node || typeof node !== 'object') return '';
	const rec = node as { simpleText?: unknown; runs?: Array<{ text?: unknown }> };
	if (typeof rec.simpleText === 'string') return rec.simpleText;
	if (Array.isArray(rec.runs)) {
		return rec.runs.map((r) => (typeof r?.text === 'string' ? r.text : '')).join('');
	}
	return '';
}

function normalizeYouTubeCanonicalUrl(rawPathOrUrl: string): string | null {
	const trimmed = String(rawPathOrUrl || '').trim();
	if (!trimmed) return null;
	if (/^https?:\/\//i.test(trimmed)) {
		return trimmed.replace(/^http:\/\//i, 'https://');
	}
	if (trimmed.startsWith('/')) {
		return `https://www.youtube.com${trimmed}`;
	}
	if (trimmed.startsWith('@')) {
		return `https://www.youtube.com/${trimmed}`;
	}
	return null;
}

function extractYouTubeHandleFromUrl(url: string): string | null {
	const m = String(url || '').match(/youtube\.com\/@([A-Za-z0-9_.-]{2,36})(?:\/|$|\?)/i);
	return m?.[1] ? `@${m[1]}` : null;
}

const CREATOR_DOMAIN_CUES =
	/\b(music|song|songs|suno|udio|ai\s*music|ai\s*video|beats|artist|band|visualizer|aimvs|filmmaker|animation|composer|singer|track|tracks|album|ep|indie|producer|soundtrack|synth|hip.?hop|rock|metal|folk|electronic|cyberpunk)\b/i;

const CONSUMER_BRAND_AD_NOISE =
	/\b(commercial|ugc\s*campaign|candy|juicy|fruit\s*chew|wrigley|snack|unexplainably\s*juicy|train\s*chaser|railfan)\b/i;

function isDistinctiveCoinedCreatorName(subject: string): boolean {
	const trimmed = String(subject || '').trim();
	const compact = compactAlphaNum(trimmed);
	if (compact.length >= 11) return true;
	// CamelCase, digits, underscores, or dots signal a coined creator handle (e.g. MirrorizeAI, KiraPalette, VYD3N, StinaStar_Lotus)
	if (/[0-9_.]/.test(trimmed)) return compact.length >= 5;
	if (/[a-z][A-Z]/.test(trimmed) || /[A-Z]{2,}[a-z]/.test(trimmed)) return compact.length >= 7;
	return false;
}

function tokensAppearInOrder(haystack: string, tokens: string[]): boolean {
	let cursor = 0;
	for (const token of tokens) {
		const idx = haystack.indexOf(token, cursor);
		if (idx < 0) return false;
		cursor = idx + token.length;
	}
	return true;
}

function scoreCreatorMatch(params: {
	subject: string;
	featuredWork?: string;
	contextText?: string;
	candidateTitle: string;
	candidateHandle?: string;
	candidateBody?: string;
	isHinted?: boolean;
}): boolean {
	const subjectCompact = compactAlphaNum(params.subject);
	const titleCompact = compactAlphaNum(params.candidateTitle);
	const handleCompact = compactAlphaNum(params.candidateHandle || '');
	const candidateIdentity = `${params.candidateTitle} ${params.candidateHandle || ''}`.toLowerCase();
	const bodyNorm = `${candidateIdentity} ${params.candidateBody || ''}`.toLowerCase();
	const subjectTokens = significantTokens(params.subject);
	const workTokens = significantTokens(params.featuredWork || '');
	const contextTokens = significantTokens(params.contextText || '').filter((t) => t.length >= 4);

	// Reject obvious commercial/brand/unrelated-niche collisions immediately unless featuredWork overlaps
	const matchedWorkTokens = workTokens.filter((t) => hasWordToken(bodyNorm, t));
	if (CONSUMER_BRAND_AD_NOISE.test(bodyNorm) && matchedWorkTokens.length === 0) {
		return false;
	}

	const isSinglePlainWord =
		subjectTokens.length === 1 && !/\s/.test(params.subject.trim()) && !isDistinctiveCoinedCreatorName(params.subject);

	// 1. Direct compact name match for distinctive/coined names (e.g. MirrorizeAI, KiraPalette, kawaiighostbride)
	// For single plain dictionary words (e.g. "Starburst", "Jackal", "Paradox"), require creator/music cues or featured-work overlap.
	if (
		subjectCompact.length >= 7 &&
		((titleCompact.length >= 6 &&
			(titleCompact === subjectCompact || titleCompact.includes(subjectCompact) || subjectCompact.includes(titleCompact))) ||
			(handleCompact.length >= 6 &&
				(handleCompact === subjectCompact || handleCompact.includes(subjectCompact))))
	) {
		if (!isSinglePlainWord) return true;
		if (matchedWorkTokens.length >= 1 || CREATOR_DOMAIN_CUES.test(bodyNorm)) {
			return true;
		}
	}

	// 2. Multi-token subject match (e.g., "A Dark Orchestra", "JC De La Torre", "Tomislav Rupic")
	// Require tokens to appear IN ORDER so "Train Chaser Elliot" != "Elliot Chaser" and "TheKrayonKids" != "Kid Krayon".
	if (subjectTokens.length >= 2) {
		const titleLower = params.candidateTitle.toLowerCase();
		const handleLower = (params.candidateHandle || '').toLowerCase();
		if (
			tokensAppearInOrder(titleLower, subjectTokens) ||
			tokensAppearInOrder(handleLower, subjectTokens)
		) {
			return true;
		}
	}

	// 3. Featured work overlap — subject MUST match the channel/author identity (not just the video title!)
	if (workTokens.length > 0 && subjectTokens.length > 0) {
		const identityMatchesSubject = subjectTokens.every((t) => candidateIdentity.includes(t));
		if (
			identityMatchesSubject &&
			(matchedWorkTokens.length >= 2 || matchedWorkTokens.some((t) => t.length >= 6))
		) {
			return true;
		}
	}

	// 4. Hinted handle match (e.g., email-derived @JoeGreen-n9j -> @FP_n9j "The Freedom and Prosperity Forum")
	// Require overlap with contextText or featuredWork initials/tokens so random handles are never accepted.
	if (params.isHinted) {
		const matchedContext = contextTokens.filter((t) => hasWordToken(bodyNorm, t));
		if (matchedContext.length >= 2) return true;
		const matchedSubject = subjectTokens.filter((t) => hasWordToken(bodyNorm, t));
		if (matchedSubject.length >= 1 && (matchedContext.length >= 1 || matchedWorkTokens.length >= 1)) {
			return true;
		}
		// Match abbreviated featured-work initials (e.g., "001 FP" -> "Freedom and Prosperity")
		const abbr = (params.featuredWork || '').match(/\b([A-Z]{2,4})\b/);
		if (abbr) {
			const titleInitials = significantTokens(params.candidateTitle)
				.map((w) => w[0]?.toUpperCase() || '')
				.join('');
			if (titleInitials.includes(abbr[1]) && matchedContext.length >= 1) return true;
		}
	}

	return false;
}

export function deriveCandidateHandles(subject: string, handleHints: string[] = []): Array<{
	handle: string;
	hinted: boolean;
}> {
	const out: Array<{ handle: string; hinted: boolean }> = [];
	const seen = new Set<string>();
	const add = (raw: string, hinted: boolean) => {
		const clean = raw
			.trim()
			.replace(/^@+/, '')
			.replace(/[^A-Za-z0-9_.-]/g, '');
		if (clean.length < 3 || clean.length > 36) return;
		const key = clean.toLowerCase();
		if (seen.has(key)) return;
		seen.add(key);
		out.push({ handle: clean, hinted });
	};

	for (const h of handleHints) {
		add(h, true);
	}

	const compact = String(subject || '')
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/[^A-Za-z0-9_.-]/g, '');
	const alphaNumLen = compact.replace(/[^A-Za-z0-9]/g, '').length;
	// Only probe raw subject directly as a handle when it is distinctive (>= 7 alnum chars)
	if (alphaNumLen >= 7) {
		add(compact, false);
		const noPunct = compact.replace(/[._-]+/g, '');
		if (noPunct.length >= 7) add(noPunct, false);
	}

	return out.slice(0, 4);
}

export async function discoverViaYouTubeSearch(
	subject: string,
	featuredWork = '',
	contextText = '',
	fetchFn: typeof fetch = fetch
): Promise<DiscoveredHit[]> {
	const cleanSubject = String(subject || '').trim();
	if (!cleanSubject) return [];
	const queries = [
		featuredWork.trim() ? `${cleanSubject} ${featuredWork.trim()}` : `${cleanSubject} official`,
		cleanSubject
	];
	const hits: DiscoveredHit[] = [];
	const seen = new Set<string>();

	for (const q of queries) {
		try {
			const fetched = await fetchPublicUrlSafely(
				`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
				{
					'user-agent': BROWSER_USER_AGENT,
					'accept-language': 'en-US,en;q=0.9',
					accept: 'text/html,application/xhtml+xml'
				},
				9_000,
				fetchFn
			);
			if (!fetched || !fetched.response.ok) continue;
			const html = await readBoundedResponseText(fetched.response, 1_800_000);
			const data = extractYtInitialData(html);
			if (!data) continue;
			const sections =
				(
					data as {
						contents?: {
							twoColumnSearchResultsRenderer?: {
								primaryContents?: {
									sectionListRenderer?: {
										contents?: Array<{
											itemSectionRenderer?: { contents?: Array<Record<string, unknown>> };
										}>;
									};
								};
							};
						};
					}
				)?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents ?? [];

			for (const sec of sections) {
				for (const item of sec?.itemSectionRenderer?.contents ?? []) {
					if (item.channelRenderer && typeof item.channelRenderer === 'object') {
						const c = item.channelRenderer as Record<string, unknown>;
						const title = youtubeRunsText(c.title);
						const nav = (
							c.navigationEndpoint as {
								browseEndpoint?: { canonicalBaseUrl?: string; browseId?: string };
							}
						)?.browseEndpoint;
						const url = normalizeYouTubeCanonicalUrl(
							nav?.canonicalBaseUrl || (nav?.browseId ? `/channel/${nav.browseId}` : '')
						);
						const handle = url ? extractYouTubeHandleFromUrl(url) ?? '' : '';
						const desc = youtubeRunsText(c.descriptionSnippet);
						const subs = youtubeRunsText(c.videoCountText) || youtubeRunsText(c.subscriberCountText);
						if (!url || seen.has(url.toLowerCase())) continue;
						if (
							!scoreCreatorMatch({
								subject: cleanSubject,
								featuredWork,
								contextText,
								candidateTitle: title,
								candidateHandle: handle,
								candidateBody: desc
							})
						) {
							continue;
						}
						seen.add(url.toLowerCase());
						hits.push({
							url,
							title: `${title || cleanSubject} — YouTube Channel`.slice(0, 180),
							snippet: [
								handle ? `YT: ${handle}` : '',
								subs ? `(${subs})` : '',
								desc
							]
								.filter(Boolean)
								.join(' ')
								.slice(0, 1000),
							adapter: 'youtube_search',
							score: 0.84
						});
					} else if (item.videoRenderer && typeof item.videoRenderer === 'object') {
						const v = item.videoRenderer as Record<string, unknown>;
						const videoId = typeof v.videoId === 'string' ? v.videoId : '';
						const title = youtubeRunsText(v.title);
						const author = youtubeRunsText(v.ownerText) || youtubeRunsText(v.longBylineText);
						const ownerRuns = (
							(v.ownerText || v.longBylineText) as {
								runs?: Array<{
									navigationEndpoint?: { browseEndpoint?: { canonicalBaseUrl?: string } };
								}>;
							}
						)?.runs;
						const authorBase = ownerRuns?.[0]?.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl ?? '';
						const channelUrl = normalizeYouTubeCanonicalUrl(authorBase);
						const handle = channelUrl ? extractYouTubeHandleFromUrl(channelUrl) ?? '' : '';
						if (!videoId) continue;
						// Require author relevance to creator subject before accepting video hit
						const authorMatches = scoreCreatorMatch({
							subject: cleanSubject,
							featuredWork,
							contextText,
							candidateTitle: author,
							candidateHandle: handle,
							candidateBody: title
						});
						if (!authorMatches) continue;
						if (channelUrl && !seen.has(channelUrl.toLowerCase())) {
							seen.add(channelUrl.toLowerCase());
							hits.push({
								url: channelUrl,
								title: `${author || cleanSubject} — YouTube Channel`.slice(0, 180),
								snippet: `${handle ? `YT: ${handle} — ` : ''}Published "${title}" on YouTube.`.slice(0, 1000),
								adapter: 'youtube_search',
								score: 0.82
							});
						}
						const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
						if (!seen.has(watchUrl.toLowerCase())) {
							seen.add(watchUrl.toLowerCase());
							hits.push({
								url: watchUrl,
								title: `${title} — ${author}`.slice(0, 180),
								snippet: `${handle ? `YT: ${handle} — ` : ''}${title} by ${author}`.slice(0, 1000),
								adapter: 'youtube_search',
								score: 0.78
							});
						}
					}
					if (hits.length >= 6) break;
				}
				if (hits.length >= 6) break;
			}
		} catch {
			// continue to next query
		}
		if (hits.length >= 4) break;
	}

	return hits.slice(0, 6);
}

export async function discoverViaDirectHandleProbes(
	subject: string,
	featuredWork = '',
	handleHints: string[] = [],
	contextText = '',
	fetchFn: typeof fetch = fetch
): Promise<DiscoveredHit[]> {
	const candidates = deriveCandidateHandles(subject, handleHints);
	if (candidates.length === 0) return [];
	const hits: DiscoveredHit[] = [];
	const seen = new Set<string>();

	for (const cand of candidates) {
		try {
			const probeUrl = `https://www.youtube.com/@${cand.handle}`;
			const fetched = await fetchPublicUrlSafely(
				probeUrl,
				{
					'user-agent': BROWSER_USER_AGENT,
					'accept-language': 'en-US,en;q=0.9',
					accept: 'text/html,application/xhtml+xml'
				},
				8_000,
				fetchFn
			);
			if (!fetched || !fetched.response.ok) continue;
			const html = await readBoundedResponseText(fetched.response, 1_500_000);
			const data = extractYtInitialData(html);
			const meta = (
				data as {
					metadata?: {
						channelMetadataRenderer?: {
							title?: string;
							description?: string;
							vanityChannelUrl?: string;
							keywords?: string;
						};
					};
				} | null
			)?.metadata?.channelMetadataRenderer;
			if (!meta?.title) continue;
			const canonicalUrl =
				normalizeYouTubeCanonicalUrl(meta.vanityChannelUrl || fetched.finalUrl) || probeUrl;
			if (seen.has(canonicalUrl.toLowerCase())) continue;
			const canonicalHandle = extractYouTubeHandleFromUrl(canonicalUrl) || `@${cand.handle}`;
			if (
				!scoreCreatorMatch({
					subject,
					featuredWork,
					contextText,
					candidateTitle: meta.title,
					candidateHandle: canonicalHandle,
					candidateBody: `${meta.description || ''} ${meta.keywords || ''}`,
					isHinted: cand.hinted
				})
			) {
				continue;
			}
			seen.add(canonicalUrl.toLowerCase());
			hits.push({
				url: canonicalUrl,
				title: `${meta.title} — YouTube Channel`.slice(0, 180),
				snippet: [
					`YT: ${canonicalHandle}`,
					meta.description ? meta.description.slice(0, 700) : '',
					meta.keywords ? `Keywords: ${meta.keywords.slice(0, 200)}` : ''
				]
					.filter(Boolean)
					.join(' — ')
					.slice(0, 1000),
				adapter: 'direct_handle_probe',
				score: 0.88
			});
			if (hits.length >= 2) break;
		} catch {
			// continue to next candidate
		}
	}

	return hits;
}

export async function captureYouTubePageNative(
	url: string,
	fetchFn: typeof fetch = fetch
): Promise<CapturedPage | null> {
	if (!/(?:^https?:\/\/)?(?:www\.|m\.)?(?:youtube\.com\/(@|channel\/|c\/|user\/|watch\?v=|shorts\/)|youtu\.be\/)/i.test(url)) {
		return null;
	}
	try {
		const fetched = await fetchPublicUrlSafely(
			url,
			{
				'user-agent': BROWSER_USER_AGENT,
				'accept-language': 'en-US,en;q=0.9',
				accept: 'text/html,application/xhtml+xml'
			},
			9_000,
			fetchFn
		);
		if (!fetched || !fetched.response.ok) return null;
		const html = await readBoundedResponseText(fetched.response, 1_800_000);
		const data = extractYtInitialData(html);
		if (!data) return null;

		const meta = (
			data as {
				metadata?: {
					channelMetadataRenderer?: {
						title?: string;
						description?: string;
						vanityChannelUrl?: string;
						channelUrl?: string;
						keywords?: string;
						avatar?: { thumbnails?: Array<{ url?: string }> };
					};
				};
			}
		)?.metadata?.channelMetadataRenderer;

		if (meta?.title) {
			const canonicalUrl =
				normalizeYouTubeCanonicalUrl(meta.vanityChannelUrl || meta.channelUrl || fetched.finalUrl) ||
				fetched.finalUrl;
			const handle = extractYouTubeHandleFromUrl(canonicalUrl);
			const avatarUrls = (meta.avatar?.thumbnails ?? [])
				.map((t) => t.url)
				.filter((u): u is string => typeof u === 'string' && isSafePublicResearchUrl(u));

			// Collect recent video titles & outbound social links from ytInitialData
			const recentTitles: string[] = [];
			const tabs =
				(
					data as {
						contents?: {
							twoColumnBrowseResultsRenderer?: {
								tabs?: Array<{
									tabRenderer?: {
										content?: {
											richGridRenderer?: {
												contents?: Array<{
													richItemRenderer?: {
														content?: { videoRenderer?: { title?: unknown; videoId?: string } };
													};
												}>;
											};
										};
									};
								}>;
							};
						};
					}
				)?.contents?.twoColumnBrowseResultsRenderer?.tabs ?? [];
			for (const tab of tabs) {
				for (const item of tab?.tabRenderer?.content?.richGridRenderer?.contents ?? []) {
					const vr = item?.richItemRenderer?.content?.videoRenderer;
					if (vr?.title) {
						const t = youtubeRunsText(vr.title).trim();
						if (t && recentTitles.length < 8) recentTitles.push(t);
					}
				}
			}

			// Extract social profile links embedded in channel header/description JSON
			const rawJson = JSON.stringify(data);
			const outbound = new Set<string>();
			for (const m of rawJson.matchAll(
				/https?:\/\/(?:www\.)?(?:x\.com|twitter\.com|instagram\.com|tiktok\.com|suno\.com|suno\.ai|udio\.com|linktr\.ee|bandcamp\.com|soundcloud\.com|spotify\.com)\/[A-Za-z0-9_@./-]{2,80}/gi
			)) {
				const cleanUrl = m[0].replace(/[\\",;)]+$/, '');
				if (isSafePublicResearchUrl(cleanUrl)) outbound.add(cleanUrl);
				if (outbound.size >= 12) break;
			}
			// Also decode YouTube redirect links (?q=https%3A%2F%2F...)
			for (const m of rawJson.matchAll(/[?&]q=(https?%3A%2F%2F[^"&\\]+)/gi)) {
				try {
					const decoded = decodeURIComponent(m[1]);
					if (
						isSafePublicResearchUrl(decoded) &&
						!/(youtube\.com|google\.com|gstatic\.com)/i.test(decoded)
					) {
						outbound.add(decoded);
					}
				} catch {
					// ignore malformed encoded url
				}
				if (outbound.size >= 16) break;
			}

			const lines = [
				`# ${meta.title}`,
				handle ? `- Handle: YT: ${handle}` : '',
				`- Channel URL: ${canonicalUrl}`,
				meta.keywords ? `- Keywords: ${meta.keywords}` : '',
				'',
				meta.description ? `## About\n${meta.description.slice(0, 4000)}` : '',
				recentTitles.length > 0
					? `\n## Recent Uploads\n${recentTitles.map((t) => `- ${t}`).join('\n')}`
					: '',
				outbound.size > 0
					? `\n## Linked Profiles\n${[...outbound].map((u) => `- ${u}`).join('\n')}`
					: ''
			].filter(Boolean);

			return {
				url: canonicalUrl,
				title: `${meta.title} — YouTube`.slice(0, 180),
				markdown: lines.join('\n'),
				httpStatus: fetched.response.status,
				retrievalMethod: 'youtube_native',
				imageUrls: [...new Set(avatarUrls)].slice(0, 4),
				outboundUrls: [...outbound].slice(0, 20)
			};
		}

		// Watch / Shorts page fallback via ytInitialPlayerResponse or meta tags
		const titleMatch = html.match(/<meta\s+name="title"\s+content="([^"]+)"/i);
		const descMatch = html.match(/<meta\s+name="description"\s+content="([^"]*)"/i);
		const ownerProfileMatch = html.match(
			/"ownerProfileUrl"\s*:\s*"(?:https?:\/\/(?:www\.)?youtube\.com)?(\/@[A-Za-z0-9_.-]{2,36})"/i
		);
		const authorMatch = html.match(/"ownerChannelName"\s*:\s*"([^"]{2,120})"/i);
		if (titleMatch?.[1] || authorMatch?.[1]) {
			const pageTitle = stripHtmlToText(titleMatch?.[1] || fetched.finalUrl);
			const ownerHandle = ownerProfileMatch?.[1] ? ownerProfileMatch[1].replace(/^\//, '') : '';
			const ownerChannelUrl = ownerHandle ? `https://www.youtube.com/${ownerHandle}` : '';
			const extracted = extractUrlsFromText(html, fetched.finalUrl);
			const lines = [
				`# ${pageTitle}`,
				authorMatch?.[1] ? `- Channel: ${authorMatch[1]}` : '',
				ownerHandle ? `- Handle: YT: ${ownerHandle}` : '',
				ownerChannelUrl ? `- Channel URL: ${ownerChannelUrl}` : '',
				'',
				descMatch?.[1] ? stripHtmlToText(descMatch[1]).slice(0, 3000) : ''
			].filter(Boolean);
			return {
				url: fetched.finalUrl,
				title: pageTitle.slice(0, 180),
				markdown: lines.join('\n'),
				httpStatus: fetched.response.status,
				retrievalMethod: 'youtube_native',
				imageUrls: extracted.imageUrls.slice(0, 4),
				outboundUrls: [
					...(ownerChannelUrl ? [ownerChannelUrl] : []),
					...extracted.outboundUrls
				].slice(0, 20)
			};
		}
		return null;
	} catch {
		return null;
	}
}

export async function captureUrlMultiAdapter(
	url: string,
	env: SignalProviderEnv,
	fetchFn: typeof fetch = fetch
): Promise<CapturedPage | null> {
	if (!isSafePublicResearchUrl(url)) return null;
	// 1. YouTube metadata + transcript via yt-dlp when available
	const yt = await captureYouTubeWithYtDlp(url);
	if (yt) return yt;
	// 1b. Zero-key native YouTube channel/video capture (parses ytInitialData cleanly without yt-dlp)
	const ytNative = await captureYouTubePageNative(url, fetchFn);
	if (ytNative) return ytNative;
	// 2. Jina Reader clean Markdown (with optional API key + transient retry)
	try {
		const headers: Record<string, string> = {
			accept: 'text/plain',
			'x-with-links-summary': 'true',
			'x-with-images-summary': 'true'
		};
		if (env.jinaApiKey) headers.authorization = `Bearer ${env.jinaApiKey}`;
		const res = await fetchTransientAware(
			`https://r.jina.ai/${url}`,
			{
				headers,
				signal: AbortSignal.timeout(9_000)
			},
			fetchFn,
			{ maxAttempts: 2, baseDelayMs: 600, maxDelayMs: 3_500 }
		);
		if (res.ok) {
			const md = (await readBoundedResponseText(res, 64_000)).slice(0, 18_000);
			if (md.trim().length > 140) {
				const titleMatch = md.match(/^Title:\s*(.+)$/m) ?? md.match(/^#\s+(.+)$/m);
				const extracted = extractUrlsFromText(md, url);
				return {
					url,
					title: (titleMatch?.[1] || url).trim().slice(0, 180),
					markdown: md,
					httpStatus: res.status,
					retrievalMethod: 'jina_reader',
					imageUrls: extracted.imageUrls,
					outboundUrls: extracted.outboundUrls
				};
			}
		}
	} catch {
		// fall through to direct fetch
	}
	// 3. Direct SSRF-guarded HTTP fetch with hop-by-hop redirect validation & streaming size cap
	try {
		const fetched = await fetchPublicUrlSafely(
			url,
			{
				'user-agent': 'nexartis-research-monster/2.0 (+local SIGNAL desktop)',
				accept: 'text/html,text/plain;q=0.9,*/*;q=0.5'
			},
			8_000,
			fetchFn
		);
		if (!fetched || !fetched.response.ok) return null;
		const contentType = (fetched.response.headers.get('content-type') ?? '').toLowerCase();
		if (
			contentType &&
			!/(text\/|html|json|xml|xhtml)/i.test(contentType)
		) {
			try {
				await fetched.response.body?.cancel();
			} catch {
				// ignore
			}
			return null;
		}
		const html = await readBoundedResponseText(fetched.response, 256_000);
		const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
		const extracted = extractUrlsFromText(html, fetched.finalUrl);
		const text = stripHtmlToText(html).slice(0, 14_000);
		return {
			url: fetched.finalUrl,
			title: (titleMatch ? stripHtmlToText(titleMatch[1]) : fetched.finalUrl).slice(0, 180),
			markdown: text,
			html,
			httpStatus: fetched.response.status,
			retrievalMethod: 'direct_fetch',
			imageUrls: extracted.imageUrls,
			outboundUrls: extracted.outboundUrls
		};
	} catch {
		return null;
	}
}

export async function callSignalLlm(
	env: SignalProviderEnv,
	systemPrompt: string,
	userPrompt: string,
	fetchFn: typeof fetch = fetch
): Promise<{ text: string; model: string } | null> {
	if (env.openrouterApiKey) {
		try {
			const model = env.openrouterModel || 'anthropic/claude-3.5-sonnet';
			const res = await fetchTransientAware(
				'https://openrouter.ai/api/v1/chat/completions',
				{
					method: 'POST',
					headers: {
						'content-type': 'application/json',
						authorization: `Bearer ${env.openrouterApiKey}`,
						'http-referer': 'https://musicvideoshow.ai',
						'x-title': 'Showrunner Media Studio SIGNAL'
					},
					body: JSON.stringify({
						model,
						temperature: 0.3,
						max_tokens: 1800,
						messages: [
							{ role: 'system', content: systemPrompt },
							{ role: 'user', content: userPrompt }
						]
					}),
					signal: AbortSignal.timeout(25_000)
				},
				fetchFn,
				{ maxAttempts: 3, baseDelayMs: 900, maxDelayMs: 8_000 }
			);
			if (res.ok) {
				const data = (await res.json()) as {
					choices?: Array<{ message?: { content?: string } }>;
				};
				const text = data.choices?.[0]?.message?.content?.trim();
				if (text) return { text, model };
			}
		} catch {
			// fall through to next configured provider
		}
	}
	if (env.anthropicApiKey) {
		try {
			const model = 'claude-3-5-sonnet-latest';
			const res = await fetchTransientAware(
				'https://api.anthropic.com/v1/messages',
				{
					method: 'POST',
					headers: {
						'content-type': 'application/json',
						'x-api-key': env.anthropicApiKey,
						'anthropic-version': '2023-06-01'
					},
					body: JSON.stringify({
						model,
						max_tokens: 1800,
						system: systemPrompt,
						messages: [{ role: 'user', content: userPrompt }]
					}),
					signal: AbortSignal.timeout(25_000)
				},
				fetchFn,
				{ maxAttempts: 3, baseDelayMs: 900, maxDelayMs: 8_000 }
			);
			if (res.ok) {
				const data = (await res.json()) as { content?: Array<{ text?: string }> };
				const text = data.content?.map((c) => c.text ?? '').join('\n').trim();
				if (text) return { text, model };
			}
		} catch {
			// fall through to next configured provider
		}
	}
	if (env.openaiApiKey) {
		try {
			const model = 'gpt-4o-mini';
			const res = await fetchTransientAware(
				'https://api.openai.com/v1/chat/completions',
				{
					method: 'POST',
					headers: {
						'content-type': 'application/json',
						authorization: `Bearer ${env.openaiApiKey}`
					},
					body: JSON.stringify({
						model,
						temperature: 0.3,
						max_tokens: 1800,
						messages: [
							{ role: 'system', content: systemPrompt },
							{ role: 'user', content: userPrompt }
						]
					}),
					signal: AbortSignal.timeout(25_000)
				},
				fetchFn,
				{ maxAttempts: 3, baseDelayMs: 900, maxDelayMs: 8_000 }
			);
			if (res.ok) {
				const data = (await res.json()) as {
					choices?: Array<{ message?: { content?: string } }>;
				};
				const text = data.choices?.[0]?.message?.content?.trim();
				if (text) return { text, model };
			}
		} catch {
			// fall through
		}
	}
	return null;
}
