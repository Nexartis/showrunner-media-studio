// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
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
	retrievalMethod: 'jina_reader' | 'direct_fetch' | 'yt_dlp' | 'exa_snippet';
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
			status: env.jinaApiKey ? 'ready' : 'fallback',
			detail: env.jinaApiKey ? 'Authenticated s.jina.ai' : 'Zero-config public rate limit'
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

export async function captureUrlMultiAdapter(
	url: string,
	env: SignalProviderEnv,
	fetchFn: typeof fetch = fetch
): Promise<CapturedPage | null> {
	if (!isSafePublicResearchUrl(url)) return null;
	// 1. YouTube metadata + transcript via yt-dlp when available
	const yt = await captureYouTubeWithYtDlp(url);
	if (yt) return yt;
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
