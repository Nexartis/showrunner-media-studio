// SPDX-License-Identifier: MIT
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstat, mkdir, open, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { brandedMediaKind, canVerifyBrandedETagFromBytes, classifyShowrunnerAssetType, createShowrunnerBrandedClient, ShowrunnerBrandedError, type BrandedLibraryEntry, type DesktopBrandedLibraryEntry } from '../src/lib/server/showrunner-branded.ts';
import { readStoredDesktopSession } from '../src/lib/server/local-showrunner-session.ts';
import {
	didEquivalenceKey,
	LEGACY_PROD_DID_DOMAIN,
	parseOcmeWebvhDid
} from '../src/lib/did/ocme-did.ts';
import { readBoundedJsonResponse } from '../src/lib/server/showrunner-directory.ts';
import { createDesktopShowrunnerSession } from './dj-sets-showrunner-session.mts';

const run = promisify(execFile);
const reserveBytes = 512 * 1024 ** 2;
const maximumBytes = 8 * 1024 ** 3;
const pageSize = 50;
type PublishedEntry = Omit<BrandedLibraryEntry, 'mediaDid'> & { publishedAt: string; mediaDid?: never };
type Entry = (DesktopBrandedLibraryEntry | PublishedEntry) & { key: string };
type CachedItem = Omit<Entry, 'durationSeconds' | 'key'> & {
	id: string; path: string; sha256: string; cloudKey: string; bytes: number; mtimeMs: number; artist: string;
	width: number; height: number; durationSeconds: number; hasAudio: boolean;
	browserPreview?: { path: string; bytes: number; mtimeMs: number; ctimeMs: number } | null;
};
type Job = {
	key: string; phase: 'queued' | 'downloading' | 'verifying' | 'preparing-preview' | 'complete' | 'failed';
	received: number; bytes: number | null; item?: CachedItem; error?: string; message?: string;
};

const ISO_INSTANT_TZ = /(?:Z|[+-]\d{2}:?\d{2})$/iu;

function sameApprovalRevision(approvalUpdatedAt: string | undefined, publishedAt: string): boolean {
	if (typeof approvalUpdatedAt !== 'string' || typeof publishedAt !== 'string') return false;
	if (!ISO_INSTANT_TZ.test(approvalUpdatedAt) || !ISO_INSTANT_TZ.test(publishedAt)) return false;
	const expectedMs = Date.parse(publishedAt);
	const actualMs = Date.parse(approvalUpdatedAt);
	return Number.isFinite(expectedMs) && Number.isFinite(actualMs) && actualMs === expectedMs;
}

export class ShowrunnerLibraryError extends Error {
	constructor(readonly code: string, readonly status: number, message: string) { super(message); }
}

export function showrunnerBrowserPreviewPath(out: string, key: string, sha256: string) {
	const hash = /^[a-f0-9]{64}$/u;
	return hash.test(key) && hash.test(sha256) ? join(out, 'showrunner-cache', `${key}-${sha256}-browser.mp4`) : null;
}

async function probeVideo(file: string) {
	const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries',
		'format=format_name,duration:stream=codec_type,codec_name,width,height,duration', '-of', 'json', file],
	{ timeout: 15_000, maxBuffer: 512 * 1024 });
	const probe = JSON.parse(stdout);
	const video = probe.streams?.find((stream: { codec_type: string }) => stream.codec_type === 'video');
	const streamDuration = Number(video?.duration);
	const duration = Number.isFinite(streamDuration) && streamDuration > 0 ? streamDuration : Number(probe.format?.duration);
	const formats = String(probe.format?.format_name ?? '').split(',');
	const extension = formats.includes('mp4') ? '.mp4' : formats.includes('webm') ? '.webm' : '';
	if (!extension || !video?.width || !video.height || !Number.isFinite(duration) || duration <= 0) {
		throw new ShowrunnerLibraryError('showrunner_file_invalid', 422, 'The downloaded file has no usable video stream.');
	}
	const hasAudio = probe.streams.some((stream: { codec_type: string }) => stream.codec_type === 'audio');
	return { video, duration, extension, hasAudio };
}

export function createShowrunnerLibrary({ out, catalog, admit, fetchFn = fetch }: {
	out: string;
	catalog: () => Promise<{ items: CachedItem[] }>;
	admit: (item: CachedItem) => Promise<CachedItem>;
	fetchFn?: typeof fetch;
}) {
	function resolveActiveOrigin(): string | null {
		const hasExplicitEnvCreds = Boolean(
			process.env.SHOWRUNNER_COOKIE_HEADER?.trim() || process.env.SHOWRUNNER_STORAGE_STATE?.trim()
		);
		const envOrigin = process.env.SHOWRUNNER_BASE_URL?.trim();
		if (hasExplicitEnvCreds && envOrigin) return envOrigin.replace(/\/+$/u, '');
		const storedOrigin = readStoredDesktopSession()?.showrunnerBaseUrl?.trim();
		if (storedOrigin) return storedOrigin.replace(/\/+$/u, '');
		if (envOrigin) return envOrigin.replace(/\/+$/u, '');
		return null;
	}

	function requireActiveOrigin(): string {
		const active = resolveActiveOrigin();
		if (!active) {
			throw new ShowrunnerLibraryError(
				'showrunner_auth_required',
				401,
				'Connect a local Showrunner session to browse the cloud library. Cached media stays available locally.'
			);
		}
		return active;
	}

	const desktopSession = createDesktopShowrunnerSession(() => resolveActiveOrigin() ?? undefined, fetchFn);
	const root = join(out, 'showrunner-cache');
	const indexFile = join(root, 'library-index.json');
	let index: Map<string, Entry> | undefined;
	let indexOrigin: string | null | undefined;
	let indexSignature: string | null = null;
	let indexWrite = Promise.resolve();
	let downloads = Promise.resolve();
	const jobs = new Map<string, Job>();

	async function readIndex(activeOrigin: string | null = resolveActiveOrigin()) {
		let nextSignature: string | null = null;
		try {
			const info = await stat(indexFile);
			nextSignature = `${info.mtimeMs}:${info.size}`;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
				index = new Map();
				indexOrigin = activeOrigin;
				indexSignature = null;
				return index;
			}
		}
		if (index && indexOrigin === activeOrigin && indexSignature === nextSignature) return index;
		try {
			const saved = JSON.parse(await readFile(indexFile, 'utf8'));
			const matchesOrigin = activeOrigin ? saved.origin === activeOrigin : true;
			index = new Map(matchesOrigin && Array.isArray(saved.items)
				? saved.items.map((item: Entry) => [item.key, item]) : []);
			indexOrigin = activeOrigin;
			indexSignature = nextSignature;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
				throw new ShowrunnerLibraryError('showrunner_cache_invalid', 500, 'The saved Showrunner library index could not be read.');
			}
			index = new Map();
			indexOrigin = activeOrigin;
			indexSignature = null;
		}
		return index;
	}

	function remember(entries: Entry[], activeOrigin: string) {
		const write = indexWrite.then(async () => {
			const previous = await readIndex(activeOrigin);
			const updated = new Map(previous);
			const canonicalSlots = new Set<string>();
			const slotOf = (entry: Entry): string => {
				const cKey = didEquivalenceKey(entry.contentDid);
				if (!cKey) return '';
				const hasMedia = 'mediaDid' in entry && typeof entry.mediaDid === 'string' && entry.mediaDid.trim().length > 0;
				const isPublished = 'publishedAt' in entry && Boolean(entry.publishedAt);
				return `${cKey}|${hasMedia ? 'm' : 'n'}|${isPublished ? 'p' : 'd'}`;
			};
			for (const item of entries) {
				updated.set(item.key, item);
				const parsed = parseOcmeWebvhDid(item.contentDid);
				if (parsed?.isScidFirst && parsed.domain !== LEGACY_PROD_DID_DOMAIN) {
					const slot = slotOf(item);
					if (slot) canonicalSlots.add(slot);
				}
			}
			if (canonicalSlots.size > 0) {
				for (const [key, entry] of updated.entries()) {
					const parsed = parseOcmeWebvhDid(entry.contentDid);
					if (!parsed || (parsed.isScidFirst && parsed.domain !== LEGACY_PROD_DID_DOMAIN)) continue;
					const slot = slotOf(entry);
					if (slot && canonicalSlots.has(slot)) updated.delete(key);
				}
			}
			await mkdir(root, { recursive: true });
			const temporary = join(root, '.index-' + randomUUID());
			try {
				await writeFile(temporary, JSON.stringify({ origin: activeOrigin, items: [...updated.values()] }));
				await rename(temporary, indexFile);
				index = updated;
				indexOrigin = activeOrigin;
				const info = await stat(indexFile).catch(() => null);
				indexSignature = info ? `${info.mtimeMs}:${info.size}` : null;
			} finally { await rm(temporary, { force: true }); }
		});
		indexWrite = write.catch(() => {});
		return write;
	}

	function client() {
		let connection: ReturnType<typeof desktopSession.connect>;
		try {
			connection = desktopSession.connect();
		} catch (cause) {
			if (cause instanceof ShowrunnerBrandedError) throw new ShowrunnerLibraryError(cause.code, cause.status, cause.message);
			throw cause;
		}
		return {
			origin: new URL(connection.baseUrl).origin,
			api: createShowrunnerBrandedClient({
				baseUrl: connection.baseUrl, headers: {}, desktopLibraryPage: true, fetchFn: connection.fetchFn
			})
		};
	}

	async function publishedRequest(activeOrigin: string, path: string, query: URLSearchParams, timeout: number) {
		let response: Response;
		try {
			response = await fetchFn(new URL(path + '?' + query, activeOrigin), {
				redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeout)
			});
		} catch {
			throw new ShowrunnerLibraryError('showrunner_published_unreachable', 502, 'The published Showrunner gallery could not be reached.');
		}
		if (!response.ok) {
			await response.body?.cancel().catch(() => {});
			throw new ShowrunnerLibraryError('showrunner_published_refused', response.status,
				`The published Showrunner gallery returned HTTP ${response.status}.`);
		}
		return response;
	}

	async function listPublished(activeOrigin: string, q: string, offset: number) {
		const page = Math.floor(offset / pageSize) + 1;
		const response = await publishedRequest(activeOrigin, '/api/public/branded',
			new URLSearchParams({ q, page: String(page), limit: String(pageSize) }), 15_000);
		type GalleryPage = { success?: boolean; items?: Array<{ contentDid?: string; title?: string; creatorName?: string;
			genre?: string; description?: string; durationSeconds?: number; updatedAt?: string }>; total?: number; totalPages?: number };
		let body: GalleryPage;
		try {
			body = await readBoundedJsonResponse(response, 8 * 1024 ** 2) as GalleryPage;
		} catch {
			throw new ShowrunnerLibraryError('showrunner_published_response_invalid', 502, 'The published gallery returned an invalid page.');
		}
		if (body?.success !== true || !Array.isArray(body.items)) throw new ShowrunnerLibraryError(
			'showrunner_published_response_invalid', 502, 'The published gallery returned an invalid page.');
		const items = body.items.slice(offset % pageSize).flatMap<PublishedEntry>((row) => {
			if (typeof row?.contentDid !== 'string' || !/^did:[a-z0-9]+:[^\s]+$/u.test(row.contentDid) ||
				row.contentDid.length > 2000 || typeof row.title !== 'string' || !row.title.trim() ||
				typeof row.updatedAt !== 'string' || !Number.isFinite(Date.parse(row.updatedAt))) return [];
			const name = row.title.trim().slice(0, 2000);
			const genre = typeof row.genre === 'string' ? row.genre : '';
			const durationSeconds = typeof row.durationSeconds === 'number' && row.durationSeconds > 0 ? row.durationSeconds : null;
			const kind = brandedMediaKind(genre, name, durationSeconds);
			const assetType = classifyShowrunnerAssetType(genre, name, durationSeconds);
			return [{ name, title: name, contentDid: row.contentDid, publishedAt: row.updatedAt,
				creatorDid: '', creatorName: typeof row.creatorName === 'string' ? row.creatorName : '', genre, kind, assetType,
				description: typeof row.description === 'string' ? row.description.slice(0, 2000) : '',
				durationSeconds }];
		});
		return { items, total: Number.isSafeInteger(body.total) ? body.total! : items.length,
			nextOffset: Number.isSafeInteger(body.totalPages) && page < body.totalPages! ? page * pageSize : null };
	}

	async function cachedSource(entry: Entry, items: CachedItem[]) {
		const existing = items.find((item) => item.cloudKey === entry.key ||
			('publishedAt' in entry && item.contentDid === entry.contentDid &&
				sameApprovalRevision(item.approvalUpdatedAt, entry.publishedAt) && item.expectedSha256 &&
				item.expectedSha256 === item.sha256));
		if (!existing || (entry.expectedSha256 && entry.expectedSha256 !== existing.sha256)) return null;
		const file = await stat(existing.path).catch(() => null);
		return file?.isFile() && file.size === existing.bytes && file.mtimeMs === existing.mtimeMs ? existing : null;
	}

	async function list({ q, kind, offset, cacheOnly, published = false }: {
		q: string; kind: string; offset: number; cacheOnly: boolean; published?: boolean;
	}) {
		const useKind = (item: Pick<Entry, 'kind'>) => !kind || item.kind === kind;
		const activeOrigin = resolveActiveOrigin();
		const local = await readIndex(activeOrigin);
		if (published && !cacheOnly) {
			const origin = requireActiveOrigin();
			const page = await listPublished(origin, q, offset);
			const items = page.items.filter(useKind).map((item) => ({
				...item,
				key: createHash('sha256').update(JSON.stringify([origin, 'published', item.contentDid, item.publishedAt])).digest('hex')
			}));
			if (items.length) await remember(items, origin);
			const localMedia = items.length ? (await catalog()).items : [];
			return { ...page, source: 'published', items: await Promise.all(items.map(async (item) => ({
				...item, cachedLocally: Boolean(await cachedSource(item, localMedia))
			}))) };
		}
		if (!cacheOnly) {
			try {
				// When the operator filters Private Showrunner by `kind === 'bumper'` with an empty query,
				// query Showrunner's search with `bumper` (plus `intro` & `premiere` on page 0) so all 65+
				// bumpers/idents surface immediately instead of filtering only the top 50 music videos.
				const effectiveQuery = !q.trim() && kind === 'bumper' ? 'bumper' : q;
				const { origin, api } = client();
				const page = await api.list({ q: effectiveQuery, kind, offset });
				const extraItems: DesktopBrandedLibraryEntry[] = [];
				if (!q.trim() && kind === 'bumper' && offset === 0) {
					const [introPage, premierePage] = await Promise.all([
						api.list({ q: 'intro', kind, offset: 0 }).catch(() => ({ items: [] as DesktopBrandedLibraryEntry[] })),
						api.list({ q: 'premiere', kind, offset: 0 }).catch(() => ({ items: [] as DesktopBrandedLibraryEntry[] }))
					]);
					extraItems.push(...introPage.items, ...premierePage.items);
				}
				const combined = [...page.items, ...extraItems];
				const seen = new Set<string>();
				const seenMediaDids = new Set<string>();
				const items = combined
					.map((item) => ({
						...item,
						key: createHash('sha256').update(JSON.stringify([origin, item.contentDid, item.mediaDid ?? item.expectedSha256 ?? item.expectedETag ?? 'storage'])).digest('hex')
					}))
					.filter((item) => {
						if (seen.has(item.key)) return false;
						if (item.mediaDid && seenMediaDids.has(item.mediaDid)) return false;
						seen.add(item.key);
						if (item.mediaDid) seenMediaDids.add(item.mediaDid);
						return true;
					});
				if (items.length) await remember(items, origin);
				const filtered = items.filter(useKind);
				return { ...page, total: !q.trim() && kind === 'bumper' ? Math.max(page.total, filtered.length) : page.total, source: 'live', items: filtered };
			} catch (cause) {
				const error = cause instanceof ShowrunnerBrandedError ?
					new ShowrunnerLibraryError(cause.code, cause.status, cause.message) : cause;
				if (!local.size || !(error instanceof ShowrunnerLibraryError)) throw error;
				return cached(error.message);
			}
		}
		return cached();

		function cached(notice?: string) {
			const terms = q.toLowerCase().split(/\s+/u).filter(Boolean);
			const matching = [...local.values()].filter((item) => useKind(item) && terms.every((term) =>
				[item.title, item.creatorName, item.genre, item.description, item.contentDid].join(' ').toLowerCase().includes(term)));
			return { source: 'cached', notice, items: matching.slice(offset, offset + pageSize),
				nextOffset: matching.length > offset + pageSize ? offset + pageSize : null, total: matching.length };
		}
	}

	async function resolvePrivateFallback(entry: PublishedEntry & { key: string }, activeOrigin: string): Promise<{
		api: ReturnType<typeof createShowrunnerBrandedClient>;
		resolved: DesktopBrandedLibraryEntry;
	} | null> {
		let connected: ReturnType<typeof client>;
		try {
			connected = client();
		} catch {
			return null;
		}
		if (connected.origin !== new URL(activeOrigin).origin) return null;
		const targetEq = didEquivalenceKey(entry.contentDid);
		const matchesContentDid = (candidateDid: string) =>
			candidateDid === entry.contentDid || (Boolean(targetEq) && didEquivalenceKey(candidateDid) === targetEq);
		const matchesRevision = (candidate: Pick<DesktopBrandedLibraryEntry, 'contentDid' | 'approvalUpdatedAt'>) =>
			matchesContentDid(candidate.contentDid) && sameApprovalRevision(candidate.approvalUpdatedAt, entry.publishedAt);
		const local = await readIndex(connected.origin);
		for (const candidate of local.values()) {
			if (!('publishedAt' in candidate) && candidate.mediaDid && matchesRevision(candidate)) {
				return { api: connected.api, resolved: candidate };
			}
		}
		try {
			const page = await connected.api.list({ q: entry.title.slice(0, 120), kind: '', offset: 0 });
			const match = page.items.find(matchesRevision);
			if (match) return { api: connected.api, resolved: match };
		} catch {
			return null;
		}
		return null;
	}

	async function download(entry: Entry, job: Job, expectedOrigin: string | null) {
		const existing = await cachedSource(entry, (await catalog()).items);
		if (existing) {
			// A private search can pin the approval revision for a download cached by an older Studio.
			const approvalUpdatedAt = entry.expectedSha256 ? entry.approvalUpdatedAt : undefined;
			const updated = approvalUpdatedAt && approvalUpdatedAt !== existing.approvalUpdatedAt
				? { ...existing, approvalUpdatedAt, expectedSha256: entry.expectedSha256 } : existing;
			if (existing.browserPreview === null) return updated === existing ? existing : admit(updated);
			const expected = showrunnerBrowserPreviewPath(out, existing.cloudKey, existing.sha256);
			if (expected && existing.browserPreview?.path === expected) {
				const preview = await lstat(expected).catch(() => null);
				if (preview?.isFile() && preview.size === existing.browserPreview.bytes &&
					preview.mtimeMs === existing.browserPreview.mtimeMs &&
					preview.ctimeMs === existing.browserPreview.ctimeMs) {
					return updated === existing ? existing : admit(updated);
				}
			}
			job.phase = 'verifying';
			const probe = await probeVideo(existing.path);
			const browserPreview = await prepareBrowserPreview(existing.path, existing.sha256, probe, job, existing.cloudKey);
			return admit({ ...updated, browserPreview });
		}
		await mkdir(root, { recursive: true });
		const space = await statfs(root);
		const budget = Math.min(maximumBytes, space.bavail * space.bsize - reserveBytes);
		if (budget <= 0) throw new ShowrunnerLibraryError('showrunner_cache_disk_full', 507, 'Free local disk space before downloading this file.');
		let effectiveEntry: Entry = entry;
		let response: Response;
		if ('publishedAt' in entry) {
			const activeOrigin = requireActiveOrigin();
			if (expectedOrigin && new URL(activeOrigin).origin !== new URL(expectedOrigin).origin) {
				throw new ShowrunnerLibraryError('showrunner_session_changed', 401, 'The Showrunner session changed. Search the library again.');
			}
			try {
				response = await publishedRequest(
					activeOrigin,
					'/api/public/branded/stream',
					new URLSearchParams({ contentDid: entry.contentDid }),
					30 * 60_000
				);
			} catch (cause) {
				if (!(cause instanceof ShowrunnerLibraryError) || cause.status !== 404) throw cause;
				const fallback = await resolvePrivateFallback(entry, activeOrigin);
				if (!fallback) throw cause;
				effectiveEntry = { ...fallback.resolved, key: entry.key };
				response = await fallback.api.downloadDesktop(fallback.resolved);
			}
		} else {
			response = await client().api.downloadDesktop(entry);
		}
		const contentType = response.headers.get('content-type')?.split(';')[0] ?? '';
		if (!response.body || !(contentType.startsWith('video/') || contentType === 'application/octet-stream')) {
			await response.body?.cancel();
			throw new ShowrunnerLibraryError('showrunner_file_invalid', 422, 'Showrunner did not return a video file.');
		}
		const length = Number(response.headers.get('content-length'));
		const declared = Number.isSafeInteger(length) && length > 0 ? length : null;
		const body = response.body;
		if (declared && declared > budget) {
			await body.cancel();
			throw new ShowrunnerLibraryError('showrunner_cache_disk_full', 507, 'The selected file exceeds the available cache space.');
		}
		job.phase = 'downloading';
		job.bytes = declared;
		const temporary = join(root, '.part-' + randomUUID());
		const digest = createHash('sha256');
		const legacyHash = effectiveEntry.expectedETag && canVerifyBrandedETagFromBytes(effectiveEntry.expectedETag) ? createHash('md5') : null;
		try {
			const file = await open(temporary, 'wx');
			try {
				const reader = body.getReader();
				try {
					for (;;) {
						const { done, value } = await reader.read();
						if (done) break;
						job.received += value.byteLength;
						if (job.received > (declared ?? budget)) throw new ShowrunnerLibraryError(
							'showrunner_file_size_mismatch', 422, 'The received file exceeded its permitted byte count.');
						digest.update(value);
						legacyHash?.update(value);
						await file.writeFile(value);
					}
				} finally { await reader.cancel().catch(() => {}); }
			} finally { await file.close(); }
			if (!job.received || (declared && job.received !== declared)) throw new ShowrunnerLibraryError(
				'showrunner_file_size_mismatch', 422, 'Showrunner did not transfer the complete file.');
			job.phase = 'verifying';
			if (legacyHash) {
				const bytes = legacyHash.digest();
				// A single-part multipart ETag is MD5 of the part digest, followed by "-1".
				const actual = effectiveEntry.expectedETag?.endsWith('-1')
					? createHash('md5').update(bytes).digest('hex') + '-1'
					: bytes.toString('hex');
				if (actual !== effectiveEntry.expectedETag) throw new ShowrunnerLibraryError('showrunner_file_etag_mismatch', 422,
					'The downloaded bytes differ from the approved branded file. No cue was added.');
			}
			const sha256 = digest.digest('hex');
			if (effectiveEntry.expectedSha256 && effectiveEntry.expectedSha256 !== sha256) {
				throw new ShowrunnerLibraryError('showrunner_file_digest_mismatch', 422,
					'The downloaded bytes differ from the approved branded file. No cue was added.');
			}
			const probe = await probeVideo(temporary);
			const { video, duration, extension, hasAudio } = probe;
			const browserPreview = await prepareBrowserPreview(temporary, sha256, probe, job);
			const path = join(root, effectiveEntry.key + '-' + sha256 + extension);
			await rename(temporary, path);
			const info = await stat(path);
			const { key, ...metadata } = effectiveEntry;
			const item = await admit({ ...metadata, artist: metadata.creatorName, id: path, path, sha256, cloudKey: key,
				mtimeMs: info.mtimeMs, bytes: info.size,
				width: video.width, height: video.height, durationSeconds: duration,
				hasAudio, browserPreview });
			if (item.path !== path) await rm(path, { force: true });
			return item;
		} finally { await rm(temporary, { force: true }); }
	}

	async function prepareBrowserPreview(source: string, sha256: string, probe: Awaited<ReturnType<typeof probeVideo>>, job: Job, cacheKey = job.key) {
		if (probe.video.codec_name !== 'hevc') return null;
		job.phase = 'preparing-preview';
		await mkdir(root, { recursive: true });
		const path = showrunnerBrowserPreviewPath(out, cacheKey, sha256);
		if (!path) throw new ShowrunnerLibraryError('showrunner_preview_digest_invalid', 422,
			'The HEVC video has an invalid source checksum. Download the approved video again.');
		const temporary = join(root, '.preview-' + randomUUID() + '.mp4');
		try {
			const space = await statfs(root);
			const limit = Math.min(maximumBytes, space.bavail * space.bsize - reserveBytes);
			if (limit <= 0) throw new ShowrunnerLibraryError(
				'showrunner_cache_disk_full', 507, 'Free local disk space before preparing this preview.');
			await run('ffmpeg', ['-nostdin', '-v', 'error', '-i', source, '-map', '0:v:0', '-map', '0:a:0?',
				'-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'faster', '-crf', '20',
				'-fps_mode', 'passthrough', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart',
				'-fs', String(limit), temporary], { timeout: 30 * 60_000, maxBuffer: 512 * 1024 });
			const preview = await probeVideo(temporary);
			if (preview.video.codec_name !== 'h264' || preview.hasAudio !== probe.hasAudio ||
				Math.abs(preview.duration - probe.duration) > 0.075) throw new Error('HEVC preview failed validation');
			await rename(temporary, path);
			const info = await stat(path);
			return { path, bytes: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs };
		} catch (error) {
			if (error instanceof ShowrunnerLibraryError && error.status === 507) throw error;
			throw new ShowrunnerLibraryError('showrunner_preview_unavailable', 422,
				'The HEVC video was downloaded, but its browser preview could not be prepared.');
		} finally {
			await rm(temporary, { force: true });
		}
	}

	return {
		list,
		getJob: (key: string) => jobs.get(key) ?? null,
		async start(key: string) {
			const expectedOrigin = resolveActiveOrigin();
			const entry = (await readIndex(expectedOrigin)).get(key);
			const prior = jobs.get(key);
			if (prior && ['queued', 'downloading', 'verifying', 'preparing-preview'].includes(prior.phase)) return prior;
			if (!entry) throw new ShowrunnerLibraryError('showrunner_library_item_missing', 404, 'Search Showrunner again before downloading this item.');
			if (jobs.size >= 100) {
				for (const [id, job] of jobs) if (job.phase === 'complete' || job.phase === 'failed') jobs.delete(id);
			}
			if (jobs.size >= 100) throw new ShowrunnerLibraryError('showrunner_download_queue_full', 409, 'Wait for a download to finish before adding another.');
			const job: Job = { key, phase: 'queued', received: 0, bytes: null };
			jobs.set(key, job);
			downloads = downloads.then(async () => {
				try {
					job.item = await download(entry, job, expectedOrigin);
					job.phase = 'complete';
				} catch (error) {
					job.phase = 'failed';
					const classified = error instanceof ShowrunnerLibraryError || error instanceof ShowrunnerBrandedError;
					job.error = classified ? error.code : 'showrunner_download_failed';
					job.message = classified ? error.message : 'The branded video download or verification failed.';
				}
			});
			return job;
		}
	};
}
