// SPDX-License-Identifier: MIT
import { unflatten } from 'devalue';
import { readBoundedJsonResponse } from './showrunner-directory';

export class ShowrunnerBrandedError extends Error {
	constructor(readonly code: string, readonly status: number, message: string) { super(message); }
}

export type ShowrunnerAssetType =
	| 'music_video'
	| 'bumper'
	| 'premiere_drop'
	| 'opening'
	| 'signoff'
	| 'promo'
	| 'movie';

export interface BrandedLibraryEntry {
	name: string;
	title: string;
	creatorName: string;
	creatorDid: string;
	contentDid: string;
	mediaDid: string;
	expectedSha256?: string;
	expectedETag?: string;
	approvalUpdatedAt?: string;
	description?: string;
	genre: string;
	kind: 'clip' | 'bumper';
	assetType?: ShowrunnerAssetType;
	durationSeconds: number | null;
}

export type DesktopBrandedLibraryEntry = Omit<BrandedLibraryEntry, 'mediaDid'> & { mediaDid?: string };

interface FeedRow {
	assignment?: { brandedMediaDid?: string; contentDid?: string; status?: string; genre?: string;
		brandedTitle?: string; brandedCreatorName?: string; brandedFileHash?: string; updatedAt?: Date | string; brandedDescription?: string };
	content?: { did?: string; title?: string; creatorDid?: string; creatorName?: string; genre?: string; durationSeconds?: number; description?: string };
	creator?: { did?: string; displayName?: string; name?: string };
	hls?: { durationSeconds?: number };
}

const did = /^did:[a-z0-9]+:[^\s]+$/u;
const clean = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 2000) : '';
const normalizeETag = (value: unknown) => clean(value).replace(/^"|"$/gu, '').toLowerCase();

export function canVerifyBrandedETagFromBytes(etag: string) {
	return /^[a-f0-9]{32}(?:-1)?$/u.test(etag);
}

function brandedFingerprint(value: unknown) {
	const hash = normalizeETag(value);
	if (/^[a-f0-9]{64}$/u.test(hash)) return { expectedSha256: hash };
	if (/^[a-f0-9]{32}(?:-[1-9]\d*)?$/u.test(hash)) return { expectedETag: hash };
	return {};
}

const BUMPER_GENRE_RE = /^(?:bumper|station bumper|interlude|ident|drop|intro|outro|opening|sign[- ]?off|promo|sponsor)$/iu;
const PREMIERE_BUMPER_RE = /\b(?:world\s+premiere\s+(?:bumper|drop|ident|intro)|premiere\s+(?:bumper|drop|ident|intro)|wp[-_\s]?drop)\b/iu;
const OPENING_RE = /\b(?:channel\s*intro|show\s*intro|intro\s*bumper|opening\s*(?:bumper|ident|theme)?)\b/iu;
const SIGNOFF_RE = /\b(?:end\s*cap|sign[- ]?off|show\s*outro|outro\s*bumper)\b/iu;
const BUMPER_TITLE_RE = /(?:bumper|\b(?:station\s*id|ident|interlude|end\s*cap|sign[- ]?off|wp[-_\s]?drop)\b)/iu;
const PROMO_TITLE_RE = /\b(?:promo|sponsor|commercial|trailer|teaser)\b/iu;

export function classifyShowrunnerAssetType(
	genre: string,
	title: string,
	durationSeconds?: number | null
): ShowrunnerAssetType {
	const g = (genre ?? '').trim();
	const t = (title ?? '').trim();
	const dur = typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds > 0
		? durationSeconds
		: null;
	if (PREMIERE_BUMPER_RE.test(t) || (dur !== null && dur < 45 && /\bpremiere\b/iu.test(`${g} ${t}`))) {
		return 'premiere_drop';
	}
	if (OPENING_RE.test(t) || /^(?:intro|opening)$/iu.test(g)) return 'opening';
	if (SIGNOFF_RE.test(t) || /^(?:outro|sign[- ]?off|end[- ]?cap)$/iu.test(g)) return 'signoff';
	if (PROMO_TITLE_RE.test(t) || /^(?:promo|sponsor)$/iu.test(g)) return 'promo';
	if (BUMPER_GENRE_RE.test(g) || BUMPER_TITLE_RE.test(t) || (dur !== null && dur < 45)) {
		return 'bumper';
	}
	if (/^(?:movie|film|short[_\s-]?film)$/iu.test(g)) return 'movie';
	return 'music_video';
}

export function brandedMediaKind(
	genre: string,
	title: string,
	durationSeconds?: number | null
): BrandedLibraryEntry['kind'] {
	const assetType = classifyShowrunnerAssetType(genre, title, durationSeconds);
	return assetType === 'bumper' ||
		assetType === 'premiere_drop' ||
		assetType === 'opening' ||
		assetType === 'signoff' ||
		assetType === 'promo'
		? 'bumper'
		: 'clip';
}

async function requireVideo(response: Response) {
	const type = response.headers.get('content-type')?.split(';')[0] ?? '';
	if (!response.body || !(type.startsWith('video/') || type === 'application/octet-stream')) {
		await response.body?.cancel();
		throw new ShowrunnerBrandedError('showrunner_file_invalid', 422, 'Showrunner did not return a video file.');
	}
	return response;
}

async function requireExactBrandedVideo(response: Response) {
	if (response.status !== 200 || response.headers.has('x-branded-media-fallback')) {
		await response.body?.cancel();
		throw new ShowrunnerBrandedError('showrunner_exact_branded_file_unavailable', 422,
			'Showrunner did not return the complete approved branded video.');
	}
	return requireVideo(response);
}

function brandedEntry(row: FeedRow): DesktopBrandedLibraryEntry | null {
	const assignment = row?.assignment;
	const content = row?.content;
	const title = clean(assignment?.brandedTitle) || clean(content?.title);
	const contentDid = clean(assignment?.contentDid) || clean(content?.did);
	const mediaDid = clean(assignment?.brandedMediaDid);
	if (!title || assignment?.status !== 'branded_approved' || !did.test(contentDid)) return null;
	const approvalUpdatedAt = assignment.updatedAt instanceof Date ? assignment.updatedAt.getTime() :
		typeof assignment.updatedAt === 'string' ? Date.parse(assignment.updatedAt) : NaN;
	const genre = clean(assignment.genre) || clean(content?.genre);
	const duration = row.hls?.durationSeconds ?? content?.durationSeconds;
	const durationSeconds = typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : null;
	const assetType = classifyShowrunnerAssetType(genre, title, durationSeconds);
	return {
		name: title, title, contentDid, genre,
		description: clean(assignment.brandedDescription) || clean(content?.description),
		...(did.test(mediaDid) ? { mediaDid } : {}),
		...brandedFingerprint(assignment.brandedFileHash),
		...(Number.isFinite(approvalUpdatedAt) ? { approvalUpdatedAt: new Date(approvalUpdatedAt).toISOString() } : {}),
		kind: brandedMediaKind(genre, title, durationSeconds),
		assetType,
		creatorName: clean(assignment?.brandedCreatorName) || clean(content?.creatorName) || clean(row.creator?.displayName) || clean(row.creator?.name),
		creatorDid: clean(content?.creatorDid) || clean(row.creator?.did),
		durationSeconds
	};
}

/** Call only after the caller has resolved and authorized the site and credential. */
export function createShowrunnerBrandedClient({ baseUrl, headers, desktopLibraryPage = false, fetchFn = fetch }: {
	baseUrl: string;
	headers: Record<string, string>;
	desktopLibraryPage?: boolean;
	fetchFn?: typeof fetch;
}) {
	async function request(path: string, query: URLSearchParams, timeout: number) {
		let response: Response;
		try {
			response = await fetchFn(baseUrl + path + (query.size ? '?' + query : ''), {
				headers, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeout)
			});
		} catch (cause) {
			if (cause instanceof ShowrunnerBrandedError) throw cause;
			throw new ShowrunnerBrandedError('showrunner_unreachable', 502, 'Showrunner could not be reached.');
		}
		if (!response.ok) throw new ShowrunnerBrandedError('showrunner_library_refused', response.status,
			`Showrunner returned HTTP ${response.status}. Check the connected session and the branded asset’s availability.`);
		return response;
	}

	async function listDesktopPage(q: string, offset: number) {
		const pageSize = 50;
		const page = Math.floor(offset / pageSize) + 1;
		const response = await request('/showrunner/branded-library/__data.json',
			new URLSearchParams({ q, view: 'videos', page: String(page) }), 15_000);
		const invalid = () => new ShowrunnerBrandedError('showrunner_library_response_invalid', 502,
			'Showrunner returned an invalid private library page.');
		let envelope: { type?: string; nodes?: Array<{ type?: string; data?: unknown[] } | null> };
		try {
			envelope = await readBoundedJsonResponse(response, 8 * 1024 ** 2, { firstRecord: true }) as typeof envelope;
		} catch {
			throw invalid();
		}
		if (envelope?.type === 'redirect') throw new ShowrunnerBrandedError('showrunner_auth_required', 401,
			'Reconnect the desktop Showrunner session to search the private library.');
		const node = Array.isArray(envelope?.nodes) ? envelope.nodes.at(-1) : null;
		if (envelope?.type !== 'data' || node?.type !== 'data' || !Array.isArray(node.data)) throw invalid();
		let payload: { brandedContent?: FeedRow[]; error?: string; total?: number; totalPages?: number };
		try {
			payload = unflatten(node.data) as typeof payload;
		} catch {
			throw invalid();
		}
		if (!Array.isArray(payload?.brandedContent) || payload.error) throw invalid();
		const items = payload.brandedContent.slice(offset % pageSize).map(brandedEntry)
			.filter((item): item is DesktopBrandedLibraryEntry => Boolean(item));
		return { items, total: Number.isSafeInteger(payload.total) ? payload.total! : items.length,
			nextOffset: Number.isSafeInteger(payload.totalPages) && page < payload.totalPages! ? page * pageSize : null };
	}

	async function downloadDesktopObject(contentDid: string) {
		let response: Response;
		try {
			response = await request('/api/showrunner/branded/presigned-url',
				new URLSearchParams({ contentDid }), 15_000);
		} catch (err) {
			if (err instanceof ShowrunnerBrandedError && err.status === 404) {
				// Core Cubi Showrunner v2 tenants do not expose /presigned-url; stream by contentDid instead.
				return request('/api/showrunner/branded/stream',
					new URLSearchParams({ contentDid, download: '1' }), 30 * 60_000);
			}
			throw err;
		}
		const unavailable = () => new ShowrunnerBrandedError('showrunner_branded_object_invalid', 502,
			'Showrunner did not return a valid authorized branded object.');
		let objectUrl: URL;
		try {
			const file = await readBoundedJsonResponse(response, 16 * 1024) as { success?: boolean; url?: string; source?: string };
			if (file?.success !== true || file.source !== 'r2' || typeof file.url !== 'string') throw unavailable();
			objectUrl = new URL(file.url);
		} catch {
			throw unavailable();
		}
		if (objectUrl.protocol !== 'https:' || objectUrl.username || objectUrl.password || objectUrl.port ||
			!/^[a-z0-9.-]+\.[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/u.test(objectUrl.hostname) ||
			!objectUrl.searchParams.get('X-Amz-Signature')) throw unavailable();
		let object: Response;
		try {
			object = await fetchFn(objectUrl, {
				redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30 * 60_000)
			});
		} catch {
			throw new ShowrunnerBrandedError('showrunner_branded_object_unreachable', 502,
				'The authorized branded object could not be reached.');
		}
		if (!object.ok) throw new ShowrunnerBrandedError('showrunner_branded_object_refused', object.status,
			`The authorized branded object returned HTTP ${object.status}.`);
		return object;
	}

	return {
		async list({ q, kind, offset }: { q: string; kind: string; offset: number }) {
			if (q.length > 300 || !['', 'clip', 'bumper'].includes(kind) || !Number.isSafeInteger(offset) || offset < 0) {
				throw new ShowrunnerBrandedError('showrunner_library_query_invalid', 400, 'The Showrunner search query is invalid.');
			}
			if (desktopLibraryPage) return listDesktopPage(q, offset);
			const query = new URLSearchParams({ q, offset: String(offset), limit: '50' });
			if (kind === 'bumper') query.set('genre', 'Bumper');
			const response = await request('/api/showrunner/branded-library', query, 15_000);
			let body: { success?: boolean; items?: FeedRow[]; nextOffset?: number; hasMore?: boolean; total?: number };
			try {
				body = await readBoundedJsonResponse(response, 8 * 1024 ** 2) as typeof body;
			} catch {
				throw new ShowrunnerBrandedError('showrunner_library_response_invalid', 502, 'Showrunner returned an invalid library page.');
			}
			if (body?.success !== true || !Array.isArray(body.items)) throw new ShowrunnerBrandedError(
				'showrunner_library_response_invalid', 502, 'Showrunner returned an invalid library page.');
			const items = body.items.map(brandedEntry).filter((item): item is BrandedLibraryEntry => Boolean(item?.mediaDid));
			const nextOffset = body.hasMore && Number.isSafeInteger(body.nextOffset) && body.nextOffset! > offset
				? body.nextOffset! : null;
			return { items, nextOffset, total: body.total ?? items.length };
		},
		async download({ contentDid, mediaDid, filename }: {
			contentDid?: string;
			mediaDid?: string;
			filename?: string;
		}) {
			const identifier = contentDid ?? mediaDid ?? '';
			if (!did.test(identifier) || identifier.length > 2000) throw new ShowrunnerBrandedError(
				'showrunner_library_key_invalid', 400, 'Choose an exact branded media item.');
			// Content DID uses the scoped approved assignment on newer Showrunner.
			// Older tenant catalogs can still identify their branded entry by media DID.
			const params = new URLSearchParams({
				[contentDid === undefined ? 'mediaDid' : 'contentDid']: identifier,
				download: '1'
			});
			if (filename) params.set('filename', filename.slice(0, 220));
			return requireExactBrandedVideo(await request('/api/showrunner/branded/stream', params, 30 * 60_000));
		},
		async downloadDesktop({ contentDid, mediaDid, expectedETag }: Pick<DesktopBrandedLibraryEntry, 'contentDid' | 'mediaDid' | 'expectedETag'>) {
			const identifier = mediaDid ?? contentDid;
			if (!did.test(identifier) || identifier.length > 2000) throw new ShowrunnerBrandedError(
				'showrunner_library_key_invalid', 400, 'Choose an exact branded media item.');
			// Registered assets carry the approved media identity. Only legacy entries need the content-key signer.
			const response = mediaDid
				? await request('/api/media/' + encodeURIComponent(mediaDid) + '/stream', new URLSearchParams(), 30 * 60_000)
				: await downloadDesktopObject(contentDid);
			await requireExactBrandedVideo(response);
			if (!mediaDid && expectedETag && !canVerifyBrandedETagFromBytes(expectedETag) &&
				normalizeETag(response.headers.get('etag')) !== expectedETag) {
				await response.body?.cancel();
				throw new ShowrunnerBrandedError('showrunner_file_etag_mismatch', 422,
					'The stored object fingerprint differs from the approved branded file. No cue was added.');
			}
			return response;
		}
	};
}
