// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// End-to-End Compilation Broadcast Publisher.
// Drives a rendered + mastered Show Compiler wheel all the way through:
//   1. Showrunner Playlist creation & OCME Registry registration (`POST /api/showrunner/playlists`)
//   2. Mastered broadcast MP4 upload via local `UploadPipeline` (`./ric-upload-pipeline`, `surfaceClass=showreel`)
//   3. Registry publish (`pipeline.publish`) with `derivedFrom=<playlistDid>`
//   4. Wheel link + HLS encode trigger (`POST /api/showrunner/playlists/{id}/wheel/link`)
//   5. Live HLS transcode polling (`GET /api/showrunner/playlists/{id}/wheel/transcode-status`)
//   6. Broadcaster channel attachment (`POST /api/showrunner/playlists/add-to-channel`)

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import {
	areWebvhDidsEquivalent,
	deriveFallbackSiteDid,
	didEquivalenceKey,
	didMatchesPlane,
	isCanonicalContentDid,
	LEGACY_PROD_DID_DOMAIN,
	parseOcmeWebvhDid
} from '../did/ocme-did';
import { ricDiskSource } from './ric-disk-source';
import { RicHttpError, UploadPipeline } from './ric-upload-pipeline';
import { writeJsonAtomic } from './atomic-file';
import {
	absorbDesktopSetCookieRotation,
	buildDesktopAuthHeaders,
	ensureFreshDesktopSession,
	hydrateLegacyDesktopSessionDid,
	markDesktopSessionNeedsReconnect,
	readStoredDesktopSession,
	refreshDesktopShowrunnerTokens,
	type StoredDesktopShowrunnerSession
} from './local-showrunner-session';
import { logger } from './logger';
import { ClassifiedError, classifyHttpStatus, parseRetryAfterMs, withRetry } from './resilience';
import { PLANE_HOSTS } from './studio-env';
import {
	validateOriginAttribution,
	type OriginAttribution
} from '../origin-attribution';

const execFileAsync = promisify(execFile);

export interface BroadcastChannelSummary {
	id: string;
	name: string;
	broadcasterDID: string;
	broadcasterDid?: string;
	status: string;
	channelNumber?: number | null;
	sortOrder?: number | null;
	createdAt?: string;
}

export type WheelPublishPhase =
	| 'idle'
	| 'registering_playlist'
	| 'probing_master'
	| 'uploading_wheel'
	| 'publishing_registry'
	| 'linking_wheel'
	| 'encoding_hls'
	| 'attaching_channel'
	| 'ready_for_broadcast'
	| 'published_to_broadcaster'
	| 'failed';

export interface CompilationBroadcastRecord {
	compId: string;
	title: string;
	planDigest: string;
	masterSha256: string;
	masterPath: string;
	phase: WheelPublishPhase;
	percent: number;
	message: string;
	error: string | null;
	playlistId: string | null;
	playlistDid: string | null;
	/** Set on disk before a non-idempotent POST, cleared by a definitive response. */
	playlistCreateUnconfirmed?: boolean;
	/** Evidence only. Never use a DID from a failed create to authorize a resume. */
	unconfirmedPlaylistDid?: string;
	wheelContentDid: string | null;
	wheelMediaDid: string | null;
	wheelStorageKey: string | null;
	hlsStatus: string | null;
	hlsPercent: number | null;
	hlsStageLabel: string | null;
	hlsEtaLabel: string | null;
	channelId: string | null;
	channelName: string | null;
	/** Pin automatic attachment to the same desktop account and site without storing an address. */
	attachmentScope?: string;
	channelAttachStatus: 'none' | 'deferred_pending_hls' | 'published' | 'failed';
	broadcastDid?: string;
	channelAttachLastErrorCode?: string | null;
	channelAttachRetryable?: boolean;
	channelAttachRetryMode?: 'post' | 'reconcile_only' | null;
	channelAttachAttempts?: number;
	channelAttachNextRetryAt?: string | null;
	channelAttachRemoteState?: 'not-channel-published' | 'published-never-aired' | 'aired' | null;
	showrunnerBaseUrl: string | null;
	startedAt: string;
	updatedAt: string;
	completedAt: string | null;
}

interface BroadcastStateFile {
	schema: 'aimvs-broadcast-publish-state/v1';
	updatedAt: string;
	records: Record<string, CompilationBroadcastRecord>;
}

const STATE_FILENAME = 'broadcast-publish-state.json';
const REGISTRY_CREATE_ERROR = 'Playlist create requires Registry playlistDid';

function needsCreateReconciliation(record: CompilationBroadcastRecord): boolean {
	if (record.playlistCreateUnconfirmed !== undefined) return record.playlistCreateUnconfirmed;
	// Earlier versions could save both identifiers on errors, or lose the row ID entirely.
	if (record.phase === 'registering_playlist') {
		// The legacy writer saved 16% and both identifiers together after successful registration.
		if (
			record.percent === 16 &&
			!record.error &&
			!record.unconfirmedPlaylistDid &&
			typeof record.playlistId === 'string' &&
			record.playlistId.trim() &&
			parseOcmeWebvhDid(record.playlistDid)?.entityType === 'playlist' &&
			(!record.playlistId.startsWith('did:') || areWebvhDidsEquivalent(record.playlistId, record.playlistDid))
		) return false;
		return record.percent >= 8;
	}
	if (record.phase !== 'failed') return false;
	if (record.error === REGISTRY_CREATE_ERROR) return true;
	if (record.percent !== 8) return false;
	if (record.playlistId || record.playlistDid) return true;
	// The old error formatter included a code only for typed refusals.
	return !['REGISTRY_UNAVAILABLE', 'PLAYLIST_REGISTRATION_FAILED', 'PLAYLIST_REGISTRATION_CONFLICT']
		.some((code) => record.error?.startsWith(`${REGISTRY_CREATE_ERROR} (${code})`));
}

function hasUnresolvedPlaylist(record: CompilationBroadcastRecord): boolean {
	return needsCreateReconciliation(record) ||
		Boolean(record.unconfirmedPlaylistDid) ||
		Boolean(record.playlistId) !== Boolean(record.playlistDid);
}

function isPreInsertRegistryFailure(status: number, code?: string): boolean {
	// These are emitted by Showrunner before createPlaylist. A generic 503 or
	// D1_TRANSIENT_UNAVAILABLE can also come from the post-insert error handler.
	return (status === 503 && code === 'REGISTRY_UNAVAILABLE') ||
		(status === 502 && code === 'PLAYLIST_REGISTRATION_FAILED') ||
		(status === 409 && code === 'PLAYLIST_REGISTRATION_CONFLICT');
}

export const SHOWRUNNER_SESSION_MISMATCH_CODE = 'showrunner_session_mismatch';

function normalizeShowrunnerBaseUrl(url: string | null | undefined): string | null {
	if (typeof url !== 'string') return null;
	const trimmed = url.trim().replace(/\/+$/u, '');
	if (!trimmed) return null;
	try {
		const parsed = new URL(trimmed);
		return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${parsed.pathname.replace(/\/+$/u, '')}`;
	} catch {
		return trimmed.toLowerCase();
	}
}

// Compare locally against the authorized Showrunner session. This is never a creator DID
// or a gateway credential. The Registry resolves the creator from the authenticated request.
function sessionScope(session: StoredDesktopShowrunnerSession): string {
	const site = session.siteDid?.trim() || deriveFallbackSiteDid(
		session.showrunnerDid, session.siteSlug || session.showrunnerSlug
	);
	return createHash('sha256').update(JSON.stringify([
		session.plane, session.email.trim().toLowerCase(),
		didEquivalenceKey(session.showrunnerDid), didEquivalenceKey(site)
	])).digest('hex');
}

const ACCOUNT_MISMATCH = SHOWRUNNER_SESSION_MISMATCH_CODE +
	': Switch back to the account and site used to publish this wheel.';

function assertAttachmentScope(
	record: CompilationBroadcastRecord,
	session: StoredDesktopShowrunnerSession
) {
	if (record.attachmentScope !== undefined && record.attachmentScope !== sessionScope(session)) {
		throw new Error(ACCOUNT_MISMATCH);
	}
}

function buildSessionMismatchMessage(
	recordBaseUrl: string | null,
	activeBaseUrl: string,
	action: string
): string {
	const expected = recordBaseUrl ?? '(unknown Showrunner tenant)';
	return `${SHOWRUNNER_SESSION_MISMATCH_CODE}: Cannot ${action} because this compilation belongs to ${expected}, but the active desktop session is connected to ${activeBaseUrl}. Switch back to ${expected} or re-publish to the current Showrunner.`;
}

function stateFilePath(outDir: string): string {
	return join(outDir, STATE_FILENAME);
}

async function readHttpErrorSnippet(response: Response): Promise<string> {
	const raw = (await response.text().catch(() => '')).trim();
	if (!raw) return '';
	try {
		const parsed = JSON.parse(raw) as { error?: unknown; message?: unknown };
		const candidate =
			typeof parsed?.error === 'string' && parsed.error.trim()
				? parsed.error.trim()
				: typeof parsed?.message === 'string' && parsed.message.trim()
					? parsed.message.trim()
					: '';
		if (candidate) return candidate.slice(0, 300);
	} catch {
		// Not JSON — fall back to bounded plain text snippet.
	}
	return raw.replace(/\s+/gu, ' ').slice(0, 300);
}

const broadcastStateCache = new Map<
	string,
	{ sig: string; records: Record<string, CompilationBroadcastRecord> }
>();

export function invalidateBroadcastStateCache(outDir?: string): void {
	if (outDir) broadcastStateCache.delete(stateFilePath(outDir));
	else broadcastStateCache.clear();
}

export function readBroadcastStateFile(
	outDir: string,
	requireValid = false
): Record<string, CompilationBroadcastRecord> {
	const file = stateFilePath(outDir);
	// Fast-path cache for non-mutating status reads: check local stat signature first.
	let statSig: string | null = null;
	if (!requireValid) {
		try {
			const st = statSync(file);
			statSig = `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
			const cached = broadcastStateCache.get(file);
			if (cached && cached.sig === statSig) {
				return structuredClone(cached.records);
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
				broadcastStateCache.delete(file);
				return {};
			}
		}
	}
	// Read directly so a transient EMFILE/EIO/ESTALE (where existsSync returns false)
	// can never be misclassified as an absent file and wipe persisted receipts on write.
	let raw: string;
	try {
		raw = readFileSync(file, 'utf8');
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
			broadcastStateCache.delete(file);
			return {};
		}
		if (requireValid) {
			throw Object.assign(new Error('Restore the unreadable broadcast state before retrying this wheel.'), {
				status: 409,
				code: 'showrunner_playlist_registration_required',
				cause: error
			});
		}
		logger.warn('showrunner_broadcast_state_read_failed', {
			file,
			code: (error as NodeJS.ErrnoException)?.code ?? 'unknown'
		});
		return {};
	}
	try {
		const parsed = JSON.parse(raw) as Partial<BroadcastStateFile>;
		if (parsed?.records && typeof parsed.records === 'object' && !Array.isArray(parsed.records)) {
			if (!requireValid && statSig) {
				broadcastStateCache.set(file, { sig: statSig, records: structuredClone(parsed.records) });
			}
			return parsed.records;
		}
	} catch {
		// Status reads can continue, but a write must never erase an unreadable receipt.
	}
	if (requireValid) {
		throw Object.assign(new Error('Restore the unreadable broadcast state before retrying this wheel.'), {
			status: 409, code: 'showrunner_playlist_registration_required'
		});
	}
	return {};
}

async function writeBroadcastStateFile(
	outDir: string,
	records: Record<string, CompilationBroadcastRecord>
): Promise<void> {
	const file = stateFilePath(outDir);
	const payload: BroadcastStateFile = {
		schema: 'aimvs-broadcast-publish-state/v1',
		updatedAt: new Date().toISOString(),
		records
	};
	await writeJsonAtomic(file, payload);
	try {
		const st = statSync(file);
		broadcastStateCache.set(file, {
			sig: `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`,
			records: structuredClone(records)
		});
	} catch {
		broadcastStateCache.delete(file);
	}
}

async function probeDurationSeconds(filePath: string): Promise<number | null> {
	const ffprobeBin = process.env.MEDIA_STUDIO_FFPROBE_PATH?.trim() || 'ffprobe';
	try {
		const { stdout } = await execFileAsync(
			ffprobeBin,
			[
				'-v',
				'error',
				'-show_entries',
				'format=duration',
				'-of',
				'default=noprint_wrappers=1:nokey=1',
				filePath
			],
			{ timeout: 15_000, maxBuffer: 1024 * 1024 }
		);
		const parsed = Number(String(stdout).trim());
		return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : null;
	} catch {
		return null;
	}
}

async function extractPosterDataUrl(
	videoPath: string,
	durationSeconds: number | null
): Promise<string | null> {
	const ffmpegBin = process.env.MEDIA_STUDIO_FFMPEG_PATH?.trim() || 'ffmpeg';
	const dur = durationSeconds && durationSeconds > 0 ? durationSeconds : 60;
	const seekSeconds = Math.min(Math.max(dur * 0.08, 6), 45);
	try {
		const { stdout } = await execFileAsync(
			ffmpegBin,
			[
				'-nostdin',
				'-hide_banner',
				'-loglevel',
				'error',
				'-ss',
				seekSeconds.toFixed(2),
				'-i',
				videoPath,
				'-frames:v',
				'1',
				'-vf',
				'scale=640:-2',
				'-f',
				'image2pipe',
				'-vcodec',
				'mjpeg',
				'-q:v',
				'4',
				'pipe:1'
			],
			{ encoding: 'buffer', maxBuffer: 4 * 1024 * 1024, timeout: 20_000 }
		);
		if (!stdout || stdout.length < 128) return null;
		return `data:image/jpeg;base64,${stdout.toString('base64')}`;
	} catch {
		return null;
	}
}

function needsSessionDidHydration(session: StoredDesktopShowrunnerSession): boolean {
	if (!session.siteDid?.trim() || !session.showrunnerDid?.trim()) return true;
	const sr = parseOcmeWebvhDid(session.showrunnerDid);
	const site = parseOcmeWebvhDid(session.siteDid);
	const srLegacy = sr !== null && (!sr.isScidFirst || sr.domain === LEGACY_PROD_DID_DOMAIN);
	const siteLegacy = site !== null && (!site.isScidFirst || site.domain === LEGACY_PROD_DID_DOMAIN);
	return srLegacy || siteLegacy;
}

function retryDelayFromResponseMs(res: Response, fallbackMs: number): number {
	const parsed = parseRetryAfterMs(res.headers.get('retry-after'));
	if (parsed !== null && parsed !== undefined && Number.isFinite(parsed) && parsed >= 0) {
		return Math.min(60_000, Math.max(250, parsed));
	}
	return fallbackMs;
}

async function resolveSession(
	fetchFn: typeof fetch,
	options: { hydrateLegacyDid?: boolean } = {}
): Promise<{
	session: StoredDesktopShowrunnerSession;
	baseUrl: string;
	gatewayUrl: string;
	showrunnerDid: string;
	siteDid: string;
}> {
	const raw = readStoredDesktopSession();
	if (!raw?.showrunnerBaseUrl) {
		throw Object.assign(new Error('Showrunner is not connected. Sign in from Settings first.'), {
			code: 'showrunner_not_connected',
			status: 401,
			needsReconnect: true
		});
	}
	const fresh = await ensureFreshDesktopSession({ session: raw, fetchFn });
	if (!fresh.ok) {
		throw Object.assign(new Error(fresh.message), {
			code: fresh.code,
			status: 401,
			needsReconnect: true
		});
	}
	let session = fresh.session;
	if (!session.siteDid?.trim() || (options.hydrateLegacyDid && needsSessionDidHydration(session))) {
		session = (await hydrateLegacyDesktopSessionDid({ session, fetchFn })) ?? session;
	}
	const baseUrl = session.showrunnerBaseUrl!.replace(/\/+$/u, '');
	const gatewayUrl = PLANE_HOSTS[session.plane].gateway;
	const showrunnerDid = session.showrunnerDid ?? '';
	const storedSiteDid = session.siteDid?.trim() || '';
	const slug = session.siteSlug || session.showrunnerSlug || '';
	const siteDid = storedSiteDid || deriveFallbackSiteDid(showrunnerDid, slug);
	if (!showrunnerDid || !siteDid) {
		throw Object.assign(
			new Error('Could not resolve Showrunner DID / Site DID from the active desktop session.'),
			{
				code: 'showrunner_identity_incomplete',
				status: 401,
				needsReconnect: true
			}
		);
	}
	return { session, baseUrl, gatewayUrl, showrunnerDid, siteDid };
}

export async function fetchBroadcastChannels(
	fetchFn: typeof fetch = fetch
): Promise<{
	ok: boolean;
	channels: BroadcastChannelSummary[];
	defaultChannelId: string | null;
	showrunnerBaseUrl: string | null;
	status?: number;
	code?: string;
	needsReconnect?: boolean;
	error?: string;
}> {
	try {
		const { session: initialSession, baseUrl } = await resolveSession(fetchFn);
		let session = initialSession;
		let refreshedOn401 = false;
		const url = `${baseUrl}/api/showrunner/channels`;
		const res = await withRetry(
			async () => {
				let response = await fetchFn(url, {
					headers: buildDesktopAuthHeaders(session),
					redirect: 'error',
					signal: AbortSignal.timeout(15_000)
				});
				session = absorbDesktopSetCookieRotation(response, session);
				if (response.status === 401 && !refreshedOn401) {
					refreshedOn401 = true;
					await response.body?.cancel().catch(() => undefined);
					const refreshed = await refreshDesktopShowrunnerTokens({ session, fetchFn });
					if (refreshed.ok) {
						session = refreshed.session;
						response = await fetchFn(url, {
							headers: buildDesktopAuthHeaders(session),
							redirect: 'error',
							signal: AbortSignal.timeout(15_000)
						});
						session = absorbDesktopSetCookieRotation(response, session);
					}
				}
				if (!response.ok) {
					const info = classifyHttpStatus(response.status, response.headers.get('retry-after'), url);
					if (info.disposition === 'transient') {
						await response.body?.cancel().catch(() => undefined);
						throw new ClassifiedError(info);
					}
				}
				return response;
			},
			{ maxAttempts: 3, baseDelayMs: 600, maxDelayMs: 6_000 }
		);
		if (!res.ok) {
			if (res.status === 401) {
				markDesktopSessionNeedsReconnect(session.email, session.plane);
			}
			const text = await res.text().catch(() => '');
			return {
				ok: false,
				channels: [],
				defaultChannelId: null,
				showrunnerBaseUrl: baseUrl,
				status: res.status,
				...(res.status === 401 ? { code: 'showrunner_auth_required', needsReconnect: true } : {}),
				error: `HTTP ${res.status}: ${text.slice(0, 160)}`
			};
		}
		const payload = (await res.json()) as {
			success?: boolean;
			channels?: BroadcastChannelSummary[];
			defaultChannelId?: string | null;
		};
		const defaultChannelId = payload.defaultChannelId ?? null;
		const channelRank = (ch: BroadcastChannelSummary): number => {
			if (typeof ch.channelNumber === 'number' && Number.isFinite(ch.channelNumber)) {
				return ch.channelNumber;
			}
			if (typeof ch.sortOrder === 'number' && Number.isFinite(ch.sortOrder)) {
				return ch.sortOrder;
			}
			return Number.MAX_SAFE_INTEGER;
		};
		const channels = (Array.isArray(payload.channels) ? [...payload.channels] : []).sort((a, b) => {
			if (defaultChannelId) {
				if (a.id === defaultChannelId && b.id !== defaultChannelId) return -1;
				if (b.id === defaultChannelId && a.id !== defaultChannelId) return 1;
			}
			const aMatchesPlane = didMatchesPlane(a.broadcasterDID || a.broadcasterDid, session.plane) ? 1 : 0;
			const bMatchesPlane = didMatchesPlane(b.broadcasterDID || b.broadcasterDid, session.plane) ? 1 : 0;
			if (bMatchesPlane !== aMatchesPlane) return bMatchesPlane - aMatchesPlane;
			const rankDiff = channelRank(a) - channelRank(b);
			if (rankDiff !== 0) return rankDiff;
			return (a.name ?? '').localeCompare(b.name ?? '');
		});
		return {
			ok: true,
			channels,
			defaultChannelId: defaultChannelId ?? channels[0]?.id ?? null,
			showrunnerBaseUrl: baseUrl
		};
	} catch (err) {
		const meta = err as { status?: number; code?: string; needsReconnect?: boolean } | null;
		return {
			ok: false,
			channels: [],
			defaultChannelId: null,
			showrunnerBaseUrl: null,
			...(typeof meta?.status === 'number' ? { status: meta.status } : {}),
			...(typeof meta?.code === 'string' ? { code: meta.code } : {}),
			...(meta?.needsReconnect === true ? { needsReconnect: true } : {}),
			error: err instanceof Error ? err.message : String(err)
		};
	}
}

export interface StartWheelPublishParams {
	outDir: string;
	compId: string;
	title: string;
	description?: string;
	planDigest: string;
	masterPath: string;
	masterSha256: string;
	entries: Array<{
		order: number;
		title: string;
		creatorName: string;
		contentDid: string;
		mediaDid?: string | null;
		splitSheetId?: string;
		splitAllocationVersionId?: string;
		compiledContentHash?: string;
		compiledMediaHash?: string;
		sourceType?: 'creator' | 'branded' | string;
		durationSeconds?: number;
		originAttribution?: OriginAttribution | null;
	}>;
	originalCsv?: string;
	channelId?: string | null;
	channelName?: string | null;
	publishToBroadcaster?: boolean;
	fetchFn?: typeof fetch;
}

const ACTIVE_UPLOAD_PHASES = new Set<WheelPublishPhase>([
	'registering_playlist',
	'probing_master',
	'uploading_wheel',
	'publishing_registry',
	'linking_wheel',
	'attaching_channel'
]);

const MAX_ATTACH_RECOVERY_ATTEMPTS = 6;
const ATTACH_RECOVERY_BACKOFF_MS = [30_000, 60_000, 120_000, 240_000, 300_000, 300_000] as const;

export function needsAttachRecovery(rec: CompilationBroadcastRecord | null | undefined): boolean {
	if (!rec?.playlistId || !rec.channelId) return false;
	if (rec.channelAttachStatus !== 'failed') return false;
	if (rec.channelAttachRetryable !== true) return false;
	if ((rec.channelAttachAttempts ?? 0) >= MAX_ATTACH_RECOVERY_ATTEMPTS) return false;
	if (rec.error?.startsWith(SHOWRUNNER_SESSION_MISMATCH_CODE)) return false;
	return rec.channelAttachRetryMode === 'post' || rec.channelAttachRetryMode === 'reconcile_only';
}

function samePlaylistRef(a: string | null | undefined, b: string | null | undefined): boolean {
	return Boolean(a && b && (a === b || areWebvhDidsEquivalent(a, b)));
}

function nextAttachRetryIso(attempts: number): string {
	const idx = Math.min(Math.max(0, attempts), ATTACH_RECOVERY_BACKOFF_MS.length - 1);
	return new Date(Date.now() + ATTACH_RECOVERY_BACKOFF_MS[idx]!).toISOString();
}

function clearAttachRecoveryFields(rec: CompilationBroadcastRecord): void {
	delete rec.channelAttachLastErrorCode;
	delete rec.channelAttachRetryable;
	delete rec.channelAttachRetryMode;
	delete rec.channelAttachAttempts;
	delete rec.channelAttachNextRetryAt;
	delete rec.channelAttachRemoteState;
}

class ShowrunnerWheelPublishManager {
	private activeJobs = new Map<string, CompilationBroadcastRecord>();
	private startingJobs = new Map<string, Promise<CompilationBroadcastRecord>>();
	private attachLocks = new Map<string, Promise<CompilationBroadcastRecord>>();
	private writeLock: Promise<void> = Promise.resolve();
	private hlsWatchers = new Map<string, ReturnType<typeof setInterval>>();
	private hlsPollInFlight = new Set<string>();
	private lastNonBlockingPollAt = new Map<string, number>();
	private uploadFinishedListeners = new Set<() => void>();

	private jobKey(outDir: string, compId: string): string {
		return `${outDir}::${compId}`;
	}

	getActiveUploads(outDir?: string): Array<{ compId: string; phase: WheelPublishPhase; percent: number }> {
		const out: Array<{ compId: string; phase: WheelPublishPhase; percent: number }> = [];
		const prefix = outDir ? `${outDir}::` : null;
		for (const [key, rec] of this.activeJobs.entries()) {
			if (prefix && !key.startsWith(prefix)) continue;
			if (ACTIVE_UPLOAD_PHASES.has(rec.phase)) {
				out.push({ compId: rec.compId, phase: rec.phase, percent: rec.percent });
			}
		}
		return out;
	}

	hasActiveUpload(outDir?: string): boolean {
		return this.getActiveUploads(outDir).length > 0;
	}

	onUploadFinished(listener: () => void): () => void {
		this.uploadFinishedListeners.add(listener);
		return () => {
			this.uploadFinishedListeners.delete(listener);
		};
	}

	private notifyUploadFinished(): void {
		for (const listener of this.uploadFinishedListeners) {
			try {
				listener();
			} catch {
				// Listener failure never affects upload completion
			}
		}
	}

	private attachKey(outDir: string, compId: string, channelId: string): string {
		return `${outDir}::${compId}::${channelId}`;
	}

	getPersistedRecords(outDir: string): Record<string, CompilationBroadcastRecord> {
		return readBroadcastStateFile(outDir);
	}

	async reconcileInterruptedJobs(outDir: string): Promise<number> {
		if (process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT === '1') return 0;
		const transientPhases = new Set<WheelPublishPhase>([
			'registering_playlist',
			'probing_master',
			'uploading_wheel',
			'publishing_registry',
			'linking_wheel',
			'attaching_channel'
		]);
		const records = readBroadcastStateFile(outDir);
		let reconciled = 0;
		const now = new Date().toISOString();
		for (const [compId, rec] of Object.entries(records)) {
			if (this.activeJobs.has(this.jobKey(outDir, compId))) continue;
			if (!transientPhases.has(rec.phase)) continue;
			if (needsCreateReconciliation(rec)) rec.playlistCreateUnconfirmed = true;
			rec.phase = 'failed';
			rec.error = rec.playlistCreateUnconfirmed
				? 'Playlist creation was interrupted. Check Showrunner for the saved row before retrying.'
				: 'Interrupted by app restart — click Re-sync to resume.';
			rec.message = rec.error;
			rec.updatedAt = now;
			await this.persistRecord(outDir, rec);
			reconciled += 1;
		}
		return reconciled;
	}

	async recordExternalFailure(
		outDir: string,
		compId: string,
		message: string,
		context?: {
			planDigest?: string;
			title?: string;
			channelId?: string | null;
			channelName?: string | null;
		}
	): Promise<void> {
		const existing =
			this.activeJobs.get(this.jobKey(outDir, compId)) ?? readBroadcastStateFile(outDir)[compId];
		// Each slot has one durable receipt. A refused retry must preserve it across plan changes.
		if (existing && hasUnresolvedPlaylist(existing)) return;
		const samePlan = Boolean(
			existing &&
				(!context?.planDigest || !existing.planDigest || existing.planDigest === context.planDigest)
		);
		const now = new Date().toISOString();
		const record: CompilationBroadcastRecord =
			samePlan && existing
				? {
						...structuredClone(existing),
						planDigest: existing.planDigest || context?.planDigest || '',
						title: existing.title && existing.title !== compId ? existing.title : (context?.title || existing.title),
						channelId: existing.channelId ?? context?.channelId ?? null,
						channelName: existing.channelName ?? context?.channelName ?? null,
						phase: 'failed',
						error: message,
						message: `Auto-publish failed: ${message}`,
						updatedAt: now
					}
				: {
						compId,
						title: context?.title || compId,
						planDigest: context?.planDigest || '',
						masterSha256: '',
						masterPath: '',
						phase: 'failed',
						percent: 0,
						message: `Auto-publish failed: ${message}`,
						error: message,
						playlistId: null,
						playlistDid: null,
						wheelContentDid: null,
						wheelMediaDid: null,
						wheelStorageKey: null,
						hlsStatus: null,
						hlsPercent: null,
						hlsStageLabel: null,
						hlsEtaLabel: null,
						channelId: context?.channelId ?? null,
						channelName: context?.channelName ?? null,
						channelAttachStatus: 'failed',
						showrunnerBaseUrl: null,
						startedAt: now,
						updatedAt: now,
						completedAt: null
					};
		await this.persistRecord(outDir, record);
	}

	hasActiveHlsWatcher(outDir: string): boolean {
		return this.hlsWatchers.has(outDir);
	}

	stopHlsWatcher(outDir: string): void {
		const timer = this.hlsWatchers.get(outDir);
		if (timer) {
			clearInterval(timer);
			this.hlsWatchers.delete(outDir);
		}
	}

	/**
	 * Starts a lightweight 30-second background watcher for an output directory so
	 * any wheel in `encoding_hls` / `deferred_pending_hls` automatically calls
	 * `add-to-channel` the instant HLS transcoding finishes (zero operator clicks).
	 */
	ensureHlsWatcher(outDir: string, fetchFn: typeof fetch = fetch): void {
		if (process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT === '1' || this.hlsWatchers.has(outDir)) return;
		const tick = async () => {
			if (this.hlsPollInFlight.has(outDir)) return;
			this.hlsPollInFlight.add(outDir);
			try {
				const records = await this.getStatus(outDir, undefined, { pollRemoteHls: true, fetchFn });
				const hasPending = Object.values(records).some(
					(r) =>
						!r.error?.startsWith(SHOWRUNNER_SESSION_MISMATCH_CODE) &&
						(r.phase === 'encoding_hls' ||
							r.channelAttachStatus === 'deferred_pending_hls' ||
							needsAttachRecovery(r) ||
							((r.phase === 'attaching_channel' || r.phase === 'published_to_broadcaster') &&
								r.hlsStatus !== 'ready'))
				);
				if (!hasPending) {
					this.stopHlsWatcher(outDir);
				}
			} catch {
				// Best-effort background poll; retries on next tick
			} finally {
				this.hlsPollInFlight.delete(outDir);
			}
		};
		const timer = setInterval(() => {
			void tick();
		}, 30_000);
		if (typeof timer.unref === 'function') timer.unref();
		this.hlsWatchers.set(outDir, timer);
	}

	private hasActiveAttachLock(outDir: string, compId: string): boolean {
		const attachPrefix = `${outDir}::${compId}::`;
		for (const key of this.attachLocks.keys()) {
			if (key.startsWith(attachPrefix)) return true;
		}
		return false;
	}

	private async persistRecord(outDir: string, record: CompilationBroadcastRecord): Promise<void> {
		const op = this.writeLock
			.catch(() => undefined)
			.then(async () => {
				const all = readBroadcastStateFile(outDir, true);
				all[record.compId] = structuredClone(record);
				await writeBroadcastStateFile(outDir, all);
			});
		this.writeLock = op.catch(() => undefined);
		await op;
	}

	private async persistRecordIfUnchanged(
		outDir: string,
		expectedJson: string,
		nextRecord: CompilationBroadcastRecord
	): Promise<{ persisted: boolean; latest?: CompilationBroadcastRecord }> {
		let outcome: { persisted: boolean; latest?: CompilationBroadcastRecord } = { persisted: false };
		const op = this.writeLock
			.catch(() => undefined)
			.then(async () => {
				invalidateBroadcastStateCache(outDir);
				const all = readBroadcastStateFile(outDir, true);
				const jobKey = this.jobKey(outDir, nextRecord.compId);
				const activeJob = this.activeJobs.get(jobKey);
				const onDisk = all[nextRecord.compId];
				const latest =
					activeJob && JSON.stringify(activeJob) !== expectedJson ? activeJob : onDisk;
				if (JSON.stringify(latest) !== expectedJson) {
					outcome = {
						persisted: false,
						...(latest ? { latest: structuredClone(latest) } : {})
					};
					return;
				}
				const cloned = structuredClone(nextRecord);
				all[nextRecord.compId] = cloned;
				await writeBroadcastStateFile(outDir, all);
				if (activeJob) {
					this.activeJobs.set(jobKey, structuredClone(cloned));
				}
				outcome = { persisted: true, latest: structuredClone(cloned) };
			});
		this.writeLock = op.catch(() => undefined);
		await op;
		return outcome;
	}

	private async persistAttachUpdate(
		outDir: string,
		identity: {
			compId: string;
			playlistId: string | null;
			startedAt: string;
			showrunnerBaseUrl: string | null;
		},
		applyFn: (latest: CompilationBroadcastRecord) => void
	): Promise<
		| { status: 'persisted'; record: CompilationBroadcastRecord }
		| { status: 'deleted' }
		| { status: 'replaced'; latest: CompilationBroadcastRecord }
	> {
		let outcome:
			| { status: 'persisted'; record: CompilationBroadcastRecord }
			| { status: 'deleted' }
			| { status: 'replaced'; latest: CompilationBroadcastRecord } = { status: 'deleted' };
		const op = this.writeLock
			.catch(() => undefined)
			.then(async () => {
				invalidateBroadcastStateCache(outDir);
				const all = readBroadcastStateFile(outDir, true);
				const jobKey = this.jobKey(outDir, identity.compId);
				const activeJob = this.activeJobs.get(jobKey);
				const onDisk = all[identity.compId];
				if (!onDisk) {
					outcome = { status: 'deleted' };
					return;
				}
				const sameIdentity =
					onDisk.playlistId === identity.playlistId &&
					onDisk.startedAt === identity.startedAt &&
					normalizeShowrunnerBaseUrl(onDisk.showrunnerBaseUrl) ===
						normalizeShowrunnerBaseUrl(identity.showrunnerBaseUrl);
				if (!sameIdentity) {
					outcome = { status: 'replaced', latest: structuredClone(onDisk) };
					return;
				}
				const next = structuredClone(onDisk);
				applyFn(next);
				all[identity.compId] = structuredClone(next);
				await writeBroadcastStateFile(outDir, all);
				if (
					activeJob &&
					activeJob.playlistId === identity.playlistId &&
					activeJob.startedAt === identity.startedAt
				) {
					this.activeJobs.set(jobKey, structuredClone(next));
				}
				outcome = { status: 'persisted', record: structuredClone(next) };
			});
		this.writeLock = op.catch(() => undefined);
		await op;
		return outcome;
	}

	async getStatus(
		outDir: string,
		compId?: string,
		options: { pollRemoteHls?: boolean; nonBlockingPoll?: boolean; fetchFn?: typeof fetch } = {}
	): Promise<Record<string, CompilationBroadcastRecord>> {
		const stored = readBroadcastStateFile(outDir);
		const prefix = `${outDir}::`;
		for (const [key, active] of this.activeJobs.entries()) {
			if (key.startsWith(prefix)) {
				stored[active.compId] = structuredClone(active);
			}
		}
		const targetIds = compId ? (stored[compId] ? [compId] : []) : Object.keys(stored);
		const pollCandidateIds = options.pollRemoteHls && process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT !== '1'
			? targetIds.filter((id) => {
					if (this.hasActiveAttachLock(outDir, id)) return false;
					const rec = stored[id];
					if (!rec?.playlistId) return false;
					// Never clobber an active pre-HLS upload/publish pipeline with remote HLS polling
					const activeJob = this.activeJobs.get(this.jobKey(outDir, id));
					if (
						activeJob &&
						activeJob.phase !== 'encoding_hls' &&
						activeJob.phase !== 'published_to_broadcaster'
					) {
						return false;
					}
					return (
						rec.phase === 'encoding_hls' ||
						rec.channelAttachStatus === 'deferred_pending_hls' ||
						needsAttachRecovery(rec) ||
						(rec.phase === 'published_to_broadcaster' && rec.hlsStatus !== 'ready')
					);
				})
			: [];
		if (pollCandidateIds.length > 0 && options.nonBlockingPoll) {
			const now = Date.now();
			const lastAt = this.lastNonBlockingPollAt.get(outDir) ?? 0;
			if (!this.hlsPollInFlight.has(outDir) && now - lastAt >= 4_000) {
				this.lastNonBlockingPollAt.set(outDir, now);
				this.hlsPollInFlight.add(outDir);
				void this.getStatus(outDir, compId, {
					pollRemoteHls: true,
					nonBlockingPoll: false,
					fetchFn: options.fetchFn
				})
					.catch(() => undefined)
					.finally(() => {
						this.hlsPollInFlight.delete(outDir);
					});
			}
			if (compId) {
				return stored[compId] ? { [compId]: stored[compId] } : {};
			}
			return stored;
		}
		if (pollCandidateIds.length > 0) {
			const fetchFn = options.fetchFn ?? fetch;
			try {
				const { session, baseUrl } = await resolveSession(fetchFn);
				const normalizedActiveBaseUrl = normalizeShowrunnerBaseUrl(baseUrl);
				let currentSession = session;
				for (const id of pollCandidateIds) {
					if (this.hasActiveAttachLock(outDir, id)) continue;
					const rec = stored[id];
					if (!rec?.playlistId) continue;
					const normalizedRecBaseUrl = normalizeShowrunnerBaseUrl(rec.showrunnerBaseUrl);
					if (rec.attachmentScope !== undefined && rec.attachmentScope !== sessionScope(currentSession)) {
						rec.error = ACCOUNT_MISMATCH;
						rec.message = rec.error;
						continue;
					}
					if (!normalizedRecBaseUrl || normalizedRecBaseUrl !== normalizedActiveBaseUrl) {
						const diagnostic = buildSessionMismatchMessage(
							normalizedRecBaseUrl,
							normalizedActiveBaseUrl ?? baseUrl,
							'poll remote HLS status'
						);
						logger.warn(SHOWRUNNER_SESSION_MISMATCH_CODE, {
							action: 'poll_hls_status',
							compId: id,
							playlistId: rec.playlistId,
							recordShowrunnerBaseUrl: rec.showrunnerBaseUrl,
							activeShowrunnerBaseUrl: baseUrl
						});
						rec.error = diagnostic;
						rec.message = diagnostic;
						continue;
					}
					// Handle failed-but-recoverable channel attachments (bounded backoff, read-only
					// /airings reconciliation for ambiguous/post-dispatch failures, or bounded POST
					// retry ONLY for proven preDispatch transient errors).
					if (needsAttachRecovery(rec) && rec.hlsStatus === 'ready') {
						const dueMs = rec.channelAttachNextRetryAt ? Date.parse(rec.channelAttachNextRetryAt) : 0;
						if (Number.isFinite(dueMs) && dueMs > Date.now()) {
							continue;
						}
						try {
							const expectedJson = JSON.stringify(rec);
							invalidateBroadcastStateCache(outDir);
							const activeJob = this.activeJobs.get(this.jobKey(outDir, id));
							const onDisk = readBroadcastStateFile(outDir)[id];
							const latest =
								activeJob && JSON.stringify(activeJob) !== expectedJson ? activeJob : onDisk;
							if (JSON.stringify(latest) !== expectedJson) {
								if (latest) stored[id] = structuredClone(latest);
								else delete stored[id];
								continue;
							}
							assertAttachmentScope(rec, currentSession);
							if (rec.channelAttachRetryMode === 'reconcile_only') {
								const reconciled = await this.reconcileFromAirings({
									baseUrl,
									session: currentSession,
									rec,
									channelId: rec.channelId!,
									fetchFn
								});
								currentSession = reconciled.session;
								if (reconciled.broadcastDid) {
									const nextRec = structuredClone(rec);
									nextRec.error = null;
									delete nextRec.attachmentScope;
									clearAttachRecoveryFields(nextRec);
									nextRec.broadcastDid = reconciled.broadcastDid;
									nextRec.channelAttachStatus = 'published';
									nextRec.phase = 'published_to_broadcaster';
									nextRec.percent = 100;
									nextRec.completedAt = nextRec.completedAt ?? new Date().toISOString();
									nextRec.message = `Live on ${nextRec.channelName || nextRec.channelId} (${reconciled.broadcastDid}) and ready to schedule.`;
									nextRec.updatedAt = new Date().toISOString();
									const saved = await this.persistRecordIfUnchanged(outDir, expectedJson, nextRec);
									if (!saved.persisted) {
										if (saved.latest) stored[id] = structuredClone(saved.latest);
										else delete stored[id];
										continue;
									}
									stored[id] = structuredClone(nextRec);
									logger.info('showrunner_wheel_background_reconciled_from_airings', {
										compId: id,
										playlistId: nextRec.playlistId,
										broadcastDid: reconciled.broadcastDid
									});
									continue;
								}
								const nextRec = structuredClone(rec);
								const nextAttempts = (nextRec.channelAttachAttempts ?? 0) + 1;
								nextRec.channelAttachAttempts = nextAttempts;
								if (
									reconciled.pubState === 'not-channel-published' ||
									reconciled.pubState === 'published-never-aired' ||
									reconciled.pubState === 'aired'
								) {
									nextRec.channelAttachRemoteState = reconciled.pubState;
								}
								if (nextAttempts >= MAX_ATTACH_RECOVERY_ATTEMPTS) {
									nextRec.channelAttachRetryable = false;
									nextRec.channelAttachNextRetryAt = null;
								} else {
									nextRec.channelAttachNextRetryAt = nextAttachRetryIso(nextAttempts);
								}
								nextRec.updatedAt = new Date().toISOString();
								const saved = await this.persistRecordIfUnchanged(outDir, expectedJson, nextRec);
								if (!saved.persisted) {
									if (saved.latest) stored[id] = structuredClone(saved.latest);
									else delete stored[id];
									continue;
								}
								stored[id] = structuredClone(nextRec);
								continue;
							}
							if (rec.channelAttachRetryMode === 'post') {
								try {
									const attached = await this.attachChannel({
										outDir,
										compId: id,
										channelId: rec.channelId!,
										channelName: rec.channelName,
										fetchFn
									});
									stored[id] = attached;
								} catch {
									const persisted = readBroadcastStateFile(outDir)[id];
									if (persisted) stored[id] = persisted;
								}
								continue;
							}
						} catch {
							// Best-effort background attach recovery
						}
						continue;
					}
					try {
						const expectedJson = JSON.stringify(rec);
						const statusUrl = `${baseUrl}/api/showrunner/playlists/${encodeURIComponent(rec.playlistId)}/wheel/transcode-status`;
						let res = await fetchFn(statusUrl, {
							headers: buildDesktopAuthHeaders(currentSession),
							redirect: 'error',
							signal: AbortSignal.timeout(10_000)
						});
						currentSession = absorbDesktopSetCookieRotation(res, currentSession);
						if (res.status === 401) {
							await res.body?.cancel().catch(() => undefined);
							const refreshed = await refreshDesktopShowrunnerTokens({
								session: currentSession,
								fetchFn
							});
							if (refreshed.ok) {
								currentSession = refreshed.session;
								res = await fetchFn(statusUrl, {
									headers: buildDesktopAuthHeaders(currentSession),
									redirect: 'error',
									signal: AbortSignal.timeout(10_000)
								});
								currentSession = absorbDesktopSetCookieRotation(res, currentSession);
							}
						}
						if (!res.ok) continue;
						const data = (await res.json()) as {
							success?: boolean;
							hlsStatus?: string | null;
							publicationReadiness?: {
								ready?: boolean;
								message?: string;
								reasons?: string[];
							} | null;
							job?: {
								status?: string;
								percent?: number;
								stageLabel?: string;
								etaLabel?: string;
								error?: string | null;
								errorMessage?: string | null;
							} | null;
						};
						if (data.success !== true) continue;
						// A replacement may have taken this slot while the HLS read was in flight.
						// Never persist an old selection over the new receipt or attach it.
						invalidateBroadcastStateCache(outDir);
						const activeJob = this.activeJobs.get(this.jobKey(outDir, id));
						const onDisk = readBroadcastStateFile(outDir)[id];
						const latest =
							activeJob && JSON.stringify(activeJob) !== expectedJson ? activeJob : onDisk;
						if (JSON.stringify(latest) !== expectedJson) {
							if (latest) stored[id] = structuredClone(latest);
							else delete stored[id];
							continue;
						}
						assertAttachmentScope(rec, currentSession);
						const nextRec = structuredClone(rec);
						if (nextRec.error?.startsWith(SHOWRUNNER_SESSION_MISMATCH_CODE)) {
							nextRec.error = null;
						}
						nextRec.hlsStatus = data.hlsStatus ?? nextRec.hlsStatus;
						if (data.job) {
							if (typeof data.job.percent === 'number') nextRec.hlsPercent = data.job.percent;
							if (data.job.stageLabel) nextRec.hlsStageLabel = data.job.stageLabel;
							if (data.job.etaLabel) nextRec.hlsEtaLabel = data.job.etaLabel;
						}
						// Showrunner transcode-callback leaves showWheelHlsStatus='pending' on durable
						// creators/ keys when encoding fails while marking transcode_jobs.status='failed'.
						const hlsTerminallyFailed =
							nextRec.hlsStatus === 'failed' ||
							nextRec.hlsStatus === 'needs_reupload' ||
							(data.job?.status === 'failed' && data.hlsStatus !== 'ready');
						const readinessBlocked =
							nextRec.hlsStatus === 'ready' && data.publicationReadiness?.ready === false;
						if (hlsTerminallyFailed) {
							const reason =
								data.job?.errorMessage?.trim() ||
								data.job?.error?.trim() ||
								(nextRec.hlsStatus === 'needs_reupload'
									? 'HLS source mezzanine requires re-upload.'
									: 'HLS transcode failed on Showrunner encoder.');
							nextRec.phase = 'failed';
							nextRec.hlsStatus = nextRec.hlsStatus === 'needs_reupload' ? 'needs_reupload' : 'failed';
							if (nextRec.channelAttachStatus === 'deferred_pending_hls') {
								nextRec.channelAttachStatus = 'failed';
							}
							nextRec.error = reason;
							nextRec.message = reason;
						} else if (readinessBlocked) {
							const reasons = data.publicationReadiness?.reasons?.length
								? ` (${data.publicationReadiness.reasons.join(', ')})`
								: '';
							nextRec.message = `${data.publicationReadiness?.message || 'Finalizing HLS stream package…'}${reasons}`;
						} else if (data.hlsStatus === 'ready') {
							// Do not reuse an earlier, blocked ready status when this response omits it.
							nextRec.hlsPercent = 100;
							if (nextRec.channelAttachStatus === 'deferred_pending_hls' && nextRec.channelId) {
								nextRec.updatedAt = new Date().toISOString();
								const saved = await this.persistRecordIfUnchanged(outDir, expectedJson, nextRec);
								if (!saved.persisted) {
									if (saved.latest) stored[id] = structuredClone(saved.latest);
									else delete stored[id];
									continue;
								}
								stored[id] = structuredClone(nextRec);
								try {
									const attached = await this.attachChannel({
										outDir,
										compId: id,
										channelId: nextRec.channelId,
										channelName: nextRec.channelName,
										fetchFn
									});
									stored[id] = attached;
									continue;
								} catch (attachErr) {
									logger.warn('showrunner_wheel_auto_attach_failed', {
										compId: id,
										playlistId: nextRec.playlistId,
										error: attachErr instanceof Error ? attachErr.message : String(attachErr)
									});
									// Do NOT fall through and overwrite the failed status persisted by attachChannel
									// with stale `deferred_pending_hls` (which would retry forever every 30s).
									const persistedAfterFailure = readBroadcastStateFile(outDir)[id];
									if (persistedAfterFailure) {
										stored[id] = persistedAfterFailure;
									}
									continue;
								}
							} else if (nextRec.channelAttachStatus === 'published' && nextRec.broadcastDid) {
								nextRec.phase = 'published_to_broadcaster';
								nextRec.percent = 100;
								nextRec.message = `HLS ready & live on ${nextRec.channelName || 'broadcaster channel'}.`;
							} else if (nextRec.phase === 'encoding_hls') {
								nextRec.phase = 'ready_for_broadcast';
								nextRec.percent = 100;
								nextRec.message = 'HLS encoding complete. Ready to attach to a broadcast channel.';
							}
							nextRec.completedAt = nextRec.completedAt ?? new Date().toISOString();
						}
						nextRec.updatedAt = new Date().toISOString();
						const saved = await this.persistRecordIfUnchanged(outDir, expectedJson, nextRec);
						if (!saved.persisted) {
							if (saved.latest) stored[id] = structuredClone(saved.latest);
							else delete stored[id];
							continue;
						}
						stored[id] = structuredClone(nextRec);
					} catch {
						// Best-effort remote HLS poll
					}
				}
			} catch {
				// Offline or disconnected — return persisted records as-is
			}
		}
		if (compId) {
			return stored[compId] ? { [compId]: stored[compId] } : {};
		}
		return stored;
	}

	private async reconcileFromAirings(args: {
		baseUrl: string;
		session: StoredDesktopShowrunnerSession;
		rec: CompilationBroadcastRecord;
		channelId: string;
		fetchFn: typeof fetch;
	}): Promise<{
		session: StoredDesktopShowrunnerSession;
		pubState?: 'not-channel-published' | 'published-never-aired' | 'aired' | string;
		broadcastDid?: string;
	}> {
		let currentSession = args.session;
		const { baseUrl, rec, channelId, fetchFn } = args;
		if (!rec.playlistId) return { session: currentSession };
		const playlistDid = rec.playlistDid ?? rec.playlistId;
		let pubState: string | undefined;
		let cursor: string | null = null;
		const maxPages = 5;

		for (let page = 0; page < maxPages; page += 1) {
			const qs = new URLSearchParams({ limit: '50' });
			if (cursor) qs.set('cursor', cursor);
			const airUrl = `${baseUrl}/api/showrunner/playlists/${encodeURIComponent(rec.playlistId)}/airings?${qs}`;
			let airRes: Response;
			let refreshedOn401 = false;
			try {
				airRes = await withRetry(
					async () => {
						let response = await fetchFn(airUrl, {
							headers: buildDesktopAuthHeaders(currentSession),
							redirect: 'error',
							signal: AbortSignal.timeout(15_000)
						});
						currentSession = absorbDesktopSetCookieRotation(response, currentSession);
						if (response.status === 401 && !refreshedOn401) {
							refreshedOn401 = true;
							await response.body?.cancel().catch(() => undefined);
							const refreshed = await refreshDesktopShowrunnerTokens({
								session: currentSession,
								fetchFn
							});
							if (refreshed.ok) {
								assertAttachmentScope(rec, refreshed.session);
								currentSession = refreshed.session;
								response = await fetchFn(airUrl, {
									headers: buildDesktopAuthHeaders(currentSession),
									redirect: 'error',
									signal: AbortSignal.timeout(15_000)
								});
								currentSession = absorbDesktopSetCookieRotation(response, currentSession);
							}
						}
						if (!response.ok) {
							const info = classifyHttpStatus(
								response.status,
								response.headers.get('retry-after'),
								airUrl
							);
							if (info.disposition === 'transient') {
								await response.body?.cancel().catch(() => undefined);
								throw new ClassifiedError(info);
							}
						}
						return response;
					},
					{ maxAttempts: 2, baseDelayMs: 500, maxDelayMs: 2_500 }
				);
			} catch {
				return { session: currentSession, pubState };
			}
			const airBody = ((await airRes.json().catch(() => null)) ?? {}) as {
				success?: boolean;
				data?: {
					playlistDid?: string;
					summary?: { publicationState?: string };
					records?: Array<{ playlistDid?: string; channelId?: string; broadcastDid?: string }>;
					page?: { nextCursor?: string | null };
				};
			};
			const exactPlaylist =
				airRes.ok &&
				airBody.success === true &&
				samePlaylistRef(airBody.data?.playlistDid, playlistDid);
			if (!exactPlaylist) {
				return { session: currentSession, pubState };
			}
			const reportedState = airBody.data?.summary?.publicationState;
			if (typeof reportedState === 'string' && !pubState) {
				pubState = reportedState;
			}
			if (pubState?.startsWith('published') || pubState === 'aired') {
				const records = airBody.data?.records;
				const match = (Array.isArray(records) ? records : []).find(
					(row) =>
						samePlaylistRef(row?.playlistDid, playlistDid) &&
						row.channelId === channelId &&
						typeof row.broadcastDid === 'string' &&
						parseOcmeWebvhDid(row.broadcastDid)?.entityType === 'broadcast' &&
						didMatchesPlane(row.broadcastDid, currentSession.plane)
				)?.broadcastDid;
				if (match) {
					return { session: currentSession, pubState, broadcastDid: match };
				}
			}
			const nextCursor = airBody.data?.page?.nextCursor;
			if (!nextCursor || typeof nextCursor !== 'string') break;
			cursor = nextCursor;
		}
		return { session: currentSession, pubState };
	}

	async attachChannel(params: {
		outDir: string;
		compId: string;
		channelId: string;
		channelName?: string | null;
		fetchFn?: typeof fetch;
	}): Promise<CompilationBroadcastRecord> {
		const lockKey = this.attachKey(params.outDir, params.compId, params.channelId);
		const inFlight = this.attachLocks.get(lockKey);
		if (inFlight) {
			return inFlight;
		}
		const op = this.attachChannelUnlocked(params).finally(() => {
			if (this.attachLocks.get(lockKey) === op) {
				this.attachLocks.delete(lockKey);
			}
		});
		this.attachLocks.set(lockKey, op);
		return op;
	}

	private async attachChannelUnlocked(params: {
		outDir: string;
		compId: string;
		channelId: string;
		channelName?: string | null;
		fetchFn?: typeof fetch;
	}): Promise<CompilationBroadcastRecord> {
		const fetchFn = params.fetchFn ?? fetch;
		const stored = readBroadcastStateFile(params.outDir);
		const rawRec =
			this.activeJobs.get(this.jobKey(params.outDir, params.compId)) ?? stored[params.compId];
		if (!rawRec?.playlistId || needsCreateReconciliation(rawRec)) {
			throw new Error('Register and upload this compilation wheel before attaching a channel.');
		}
		const attachIdentity = {
			compId: params.compId,
			playlistId: rawRec.playlistId,
			startedAt: rawRec.startedAt,
			showrunnerBaseUrl: rawRec.showrunnerBaseUrl
		};
		const rec = structuredClone(rawRec);
		function throwDeletedRecordError(broadcastDid?: string): never {
			logger.warn('showrunner_wheel_record_deleted', {
				compId: params.compId,
				playlistId: rec.playlistId,
				channelId: params.channelId,
				...(broadcastDid ? { broadcastDid } : {})
			});
			throw Object.assign(
				new Error(
					broadcastDid
						? `Compilation broadcast record was deleted during channel attach (remote broadcast ${broadcastDid} may still exist).`
						: 'Compilation broadcast record was deleted during channel attach.'
				),
				{
					status: 409,
					code: 'showrunner_wheel_record_deleted',
					...(broadcastDid ? { broadcastDid } : {})
				}
			);
		}
		const { session: initialSession, baseUrl } = await resolveSession(fetchFn);
		const normalizedRecBaseUrl = normalizeShowrunnerBaseUrl(rec.showrunnerBaseUrl);
		const normalizedActiveBaseUrl = normalizeShowrunnerBaseUrl(baseUrl);
		if (!normalizedRecBaseUrl || normalizedRecBaseUrl !== normalizedActiveBaseUrl) {
			const diagnostic = buildSessionMismatchMessage(
				normalizedRecBaseUrl,
				normalizedActiveBaseUrl ?? baseUrl,
				'attach this compilation to a broadcaster channel'
			);
			logger.warn(SHOWRUNNER_SESSION_MISMATCH_CODE, {
				action: 'attach_channel',
				compId: params.compId,
				playlistId: rec.playlistId,
				channelId: params.channelId,
				recordShowrunnerBaseUrl: rec.showrunnerBaseUrl,
				activeShowrunnerBaseUrl: baseUrl
			});
			throw new Error(diagnostic);
		}
		assertAttachmentScope(rec, initialSession);
		let session = initialSession;
		const lastAttempt: { preDispatch: boolean; status: number | null } = {
			preDispatch: false,
			status: null
		};
		const callAddToChannel = async () => {
			let refreshedOn401 = false;
			const attachUrl = `${baseUrl}/api/showrunner/playlists/add-to-channel`;
			type AttachBody = {
				success?: boolean;
				code?: string;
				deferred?: boolean;
				preDispatch?: boolean;
				error?: string;
				message?: string;
				data?: {
					playlistId?: string;
					channelId?: string;
					broadcast?: { id?: string; broadcastDid?: string; channelId?: string };
				};
			};
			return withRetry(
				async () => {
					lastAttempt.preDispatch = false;
					lastAttempt.status = null;
					let response = await fetchFn(attachUrl, {
						method: 'POST',
						headers: {
							...buildDesktopAuthHeaders(session),
							'content-type': 'application/json'
						},
						body: JSON.stringify({
							playlistId: rec.playlistId,
							channelId: params.channelId
						}),
						redirect: 'error',
						signal: AbortSignal.timeout(30_000)
					});
					session = absorbDesktopSetCookieRotation(response, session);
					if (response.status === 401 && !refreshedOn401) {
						refreshedOn401 = true;
						await response.body?.cancel().catch(() => undefined);
						const refreshed = await refreshDesktopShowrunnerTokens({ session, fetchFn });
						if (refreshed.ok) {
							assertAttachmentScope(rec, refreshed.session);
							session = refreshed.session;
							response = await fetchFn(attachUrl, {
								method: 'POST',
								headers: {
									...buildDesktopAuthHeaders(session),
									'content-type': 'application/json'
								},
								body: JSON.stringify({
									playlistId: rec.playlistId,
									channelId: params.channelId
								}),
								redirect: 'error',
								signal: AbortSignal.timeout(30_000)
							});
							session = absorbDesktopSetCookieRotation(response, session);
						}
					}
					const body = ((await response.json().catch(() => null)) ?? {}) as AttachBody;
					lastAttempt.status = response.status;
					lastAttempt.preDispatch = body.preDispatch === true;
					// Never blindly retry ambiguous post-dispatch 502/504 responses. Only retry a
					// 502/504 inline when Showrunner explicitly guarantees `preDispatch: true`.
					const safePreDispatch5xx =
						(response.status === 502 || response.status === 504) && body.preDispatch === true;
					if (!response.ok && ((response.status !== 502 && response.status !== 504) || safePreDispatch5xx)) {
						const info = classifyHttpStatus(
							response.status,
							response.headers.get('retry-after'),
							attachUrl
						);
						if (info.disposition === 'transient') {
							const detail = body.error || body.message || '';
							throw new ClassifiedError({
								...info,
								message: detail ? `${info.message}: ${detail}` : info.message
							});
						}
					}
					return { res: response, body };
				},
				{ maxAttempts: 3, baseDelayMs: 800, maxDelayMs: 8_000 }
			);
		};

		let res: Response | null = null;
		let body: {
			success?: boolean;
			code?: string;
			deferred?: boolean;
			preDispatch?: boolean;
			error?: string;
			message?: string;
			data?: {
				playlistId?: string;
				channelId?: string;
				broadcast?: { id?: string; broadcastDid?: string; channelId?: string };
			};
		} = {};
		let addToChannelThrown: unknown = null;
		try {
			({ res, body } = await callAddToChannel());
		} catch (err) {
			addToChannelThrown = err;
		}
		let confirmedBroadcastDid: string | undefined;
		let observedRemoteState:
			| 'not-channel-published'
			| 'published-never-aired'
			| 'aired'
			| null = null;

		const runReconcile = async () => {
			const reconciled = await this.reconcileFromAirings({
				baseUrl,
				session,
				rec,
				channelId: params.channelId,
				fetchFn
			});
			session = reconciled.session;
			if (
				reconciled.pubState === 'not-channel-published' ||
				reconciled.pubState === 'published-never-aired' ||
				reconciled.pubState === 'aired'
			) {
				observedRemoteState = reconciled.pubState;
			}
			return reconciled;
		};

		if (res && res.status === 409 && body.code === 'CHANNEL_ATTACHED') {
			const reconciled = await runReconcile();
			// A local deferred selection never proves ownership of an older remote intent.
			if (
				rec.hlsStatus === 'ready' &&
				reconciled.pubState === 'not-channel-published' &&
				rec.attachmentScope === undefined
			) {
				try {
					const rmRes = await fetchFn(`${baseUrl}/api/showrunner/playlists/remove-from-channel`, {
						method: 'POST',
						headers: {
							...buildDesktopAuthHeaders(session),
							'content-type': 'application/json'
						},
						body: JSON.stringify({
							playlistId: rec.playlistId,
							channelId: params.channelId
						}),
						redirect: 'error',
						signal: AbortSignal.timeout(15_000)
					});
					session = absorbDesktopSetCookieRotation(rmRes, session);
					if (rmRes.ok) {
						({ res, body } = await callAddToChannel());
					}
				} catch {
					// Fall through to standard error handling
				}
			} else if (reconciled.broadcastDid) {
				confirmedBroadcastDid = reconciled.broadcastDid;
			}
		}

		// MusicVideoShow queues an intent. Core Showrunner returns WHEEL_NOT_READY
		// before creating an intent. In both cases a pending encode needs a watcher.
		const pendingHlsStates = new Set(['pending', 'queued', 'encoding', 'processing']);
		const waitingForHls =
			res !== null &&
			res.status === 409 &&
			body.success === false &&
			(body.deferred === true ||
				(body.code === 'WHEEL_NOT_READY' &&
					typeof rec.hlsStatus === 'string' &&
					pendingHlsStates.has(rec.hlsStatus.toLowerCase())));
		if (waitingForHls) {
			const saved = await this.persistAttachUpdate(params.outDir, attachIdentity, (latest) => {
				latest.channelId = params.channelId;
				latest.channelName = params.channelName ?? latest.channelName ?? params.channelId;
				latest.channelAttachStatus = 'deferred_pending_hls';
				delete latest.broadcastDid;
				clearAttachRecoveryFields(latest);
				latest.phase = 'encoding_hls';
				latest.error = null;
				latest.message = `Queued for ${latest.channelName} — auto-publishes when HLS encoding finishes.`;
				latest.updatedAt = new Date().toISOString();
			});
			if (saved.status === 'deleted') {
				throwDeletedRecordError();
			}
			if (saved.status === 'replaced') {
				return saved.latest;
			}
			this.ensureHlsWatcher(params.outDir, fetchFn);
			return saved.record;
		}

		// Both Showrunner endpoints echo the saved playlist and channel. Accept either
		// rec.playlistId OR rec.playlistDid (healed canonical DID) so a valid 200 OK
		// is never rejected after playlist-DID migration.
		const broadcast = body.data?.broadcast;
		const returnedBroadcastDid = broadcast?.broadcastDid;
		const matchesExpectedPlaylist =
			samePlaylistRef(body.data?.playlistId, rec.playlistId) ||
			(Boolean(rec.playlistDid) && samePlaylistRef(body.data?.playlistId, rec.playlistDid));
		if (
			res &&
			res.ok &&
			body.success === true &&
			body.deferred === false &&
			matchesExpectedPlaylist &&
			body.data?.channelId === params.channelId &&
			typeof returnedBroadcastDid === 'string' &&
			broadcast?.id === returnedBroadcastDid &&
			(broadcast.channelId == null || broadcast.channelId === params.channelId) &&
			parseOcmeWebvhDid(returnedBroadcastDid)?.entityType === 'broadcast' &&
			didMatchesPlane(returnedBroadcastDid, session.plane)
		) {
			confirmedBroadcastDid = returnedBroadcastDid;
		}
		// Auto-reconcile ambiguous / 500 / 502 / 503 / 504 / timeout / unconfirmed replies
		// against read-only /airings so an upstream receipt lag never strands an operator when
		// the broadcast is already live on the channel.
		const ambiguousAttach =
			!confirmedBroadcastDid &&
			(addToChannelThrown !== null ||
				(res !== null &&
					(res.status === 502 ||
						res.status === 503 ||
						res.status === 504 ||
						res.status === 500 ||
						(res.ok && body.success !== false))));
		if (ambiguousAttach) {
			const reconciled = await runReconcile();
			if (reconciled.broadcastDid) {
				confirmedBroadcastDid = reconciled.broadcastDid;
				logger.info('showrunner_wheel_attach_reconciled_from_airings', {
					compId: params.compId,
					playlistId: rec.playlistId,
					channelId: params.channelId,
					broadcastDid: confirmedBroadcastDid,
					priorStatus: res?.status ?? 'thrown'
				});
			}
		}
		if (!confirmedBroadcastDid) {
			if (res?.status === 401) {
				markDesktopSessionNeedsReconnect(session.email, session.plane);
			}
			const unconfirmed = Boolean(res?.ok && body.success !== false);
			const errorCode = unconfirmed
				? 'attach_channel_unconfirmed'
				: body.code ||
					(res?.status === 401 ? 'showrunner_auth_required' : 'attach_channel_failed');
			const status = res ? (res.ok ? 502 : res.status) : (lastAttempt.status ?? 502);

			const effectiveStatus = res?.status ?? lastAttempt.status;
			const isPreDispatchRetryable =
				body.preDispatch === true ||
				lastAttempt.preDispatch ||
				effectiveStatus === 408 ||
				effectiveStatus === 429;
			const isReconcileOnlyRetryable =
				!isPreDispatchRetryable &&
				(ambiguousAttach ||
					(res?.status === 409 &&
						(body.code === 'CHANNEL_ATTACHED' || body.code === 'broadcast_receipt_unconfirmed')));
			const errorMessage = unconfirmed
				? 'Showrunner did not return a confirmed broadcast DID. Verify the channel attachment before retrying.'
				: body.error ||
					body.message ||
					(addToChannelThrown instanceof Error
						? addToChannelThrown.message
						: `add-to-channel HTTP ${res?.status ?? 'network_error'}`);

			const saved = await this.persistAttachUpdate(params.outDir, attachIdentity, (latest) => {
				const sameChannel = latest.channelId === params.channelId;
				latest.channelId = params.channelId;
				latest.channelName =
					params.channelName ?? (sameChannel ? latest.channelName : undefined) ?? params.channelId;
				latest.channelAttachStatus = 'failed';
				delete latest.broadcastDid;
				latest.channelAttachLastErrorCode = errorCode;
				latest.channelAttachRemoteState = observedRemoteState;
				const nextAttempts = (latest.channelAttachAttempts ?? 0) + 1;
				if (
					(isPreDispatchRetryable || isReconcileOnlyRetryable) &&
					nextAttempts < MAX_ATTACH_RECOVERY_ATTEMPTS
				) {
					latest.channelAttachRetryable = true;
					latest.channelAttachRetryMode = isPreDispatchRetryable ? 'post' : 'reconcile_only';
					latest.channelAttachAttempts = nextAttempts;
					latest.channelAttachNextRetryAt = nextAttachRetryIso(nextAttempts);
				} else {
					latest.channelAttachRetryable = false;
					latest.channelAttachRetryMode = null;
					latest.channelAttachNextRetryAt = null;
				}
				latest.error = errorMessage;
				if (latest.hlsStatus === 'ready') {
					latest.phase = 'ready_for_broadcast';
					latest.message = `HLS ready, but channel attach failed: ${errorMessage}`;
				} else if (latest.phase === 'attaching_channel') {
					latest.phase = 'encoding_hls';
					latest.message = `Channel attach failed: ${errorMessage}`;
				}
				latest.updatedAt = new Date().toISOString();
			});
			if (saved.status === 'deleted') {
				throwDeletedRecordError();
			}
			if (
				saved.status === 'replaced' &&
				saved.latest.phase === 'published_to_broadcaster' &&
				samePlaylistRef(saved.latest.playlistId, rec.playlistId)
			) {
				return saved.latest;
			}
			if (saved.status === 'persisted' && saved.record.channelAttachRetryable) {
				this.ensureHlsWatcher(params.outDir, fetchFn);
			}
			throw Object.assign(new Error(errorMessage), {
				status,
				code: errorCode,
				...(res?.status === 401 ? { needsReconnect: true } : {})
			});
		}
		const saved = await this.persistAttachUpdate(params.outDir, attachIdentity, (latest) => {
			latest.channelId = params.channelId;
			latest.channelName = params.channelName ?? latest.channelName ?? params.channelId;
			latest.error = null;
			delete latest.attachmentScope;
			clearAttachRecoveryFields(latest);
			latest.broadcastDid = confirmedBroadcastDid;
			latest.channelAttachStatus = 'published';
			latest.phase = 'published_to_broadcaster';
			latest.percent = 100;
			latest.completedAt = latest.completedAt ?? new Date().toISOString();
			latest.message = `Live on ${latest.channelName} (${confirmedBroadcastDid}) and ready to schedule.`;
			latest.updatedAt = new Date().toISOString();
		});
		if (saved.status === 'deleted') {
			throwDeletedRecordError(confirmedBroadcastDid);
		}
		if (saved.status === 'replaced') {
			return saved.latest;
		}
		// Attachment alone cannot prove that a reused compilation slot still
		// contains the published master. Defer cleanup to the verified sweep.
		return saved.record;
	}

	async startPublish(params: StartWheelPublishParams): Promise<CompilationBroadcastRecord> {
		const key = this.jobKey(params.outDir, params.compId);
		const inFlightStart = this.startingJobs.get(key);
		if (inFlightStart) {
			return inFlightStart;
		}
		const existingActive = this.activeJobs.get(key);
		if (
			existingActive &&
			!['failed', 'ready_for_broadcast', 'published_to_broadcaster', 'encoding_hls'].includes(
				existingActive.phase
			)
		) {
			return structuredClone(existingActive);
		}
		const startOp = this.startPublishUnlocked(params, key).finally(() => {
			if (this.startingJobs.get(key) === startOp) {
				this.startingJobs.delete(key);
			}
		});
		this.startingJobs.set(key, startOp);
		return startOp;
	}

	private async startPublishUnlocked(
		params: StartWheelPublishParams,
		jobKey: string
	): Promise<CompilationBroadcastRecord> {
		if (!existsSync(params.masterPath)) {
			throw new Error('Broadcast master MP4 is missing on disk. Render and master first.');
		}
		for (const entry of params.entries) {
			if (entry.originAttribution != null) {
				const check = validateOriginAttribution(entry.originAttribution);
				if (!check.ok) {
					throw new Error(`Invalid originAttribution for playlist entry ${entry.contentDid}: ${check.error}`);
				}
			}
		}
		const fetchFn = params.fetchFn ?? fetch;
		const resolved = await resolveSession(fetchFn);

		const now = new Date().toISOString();
		const prior = readBroadcastStateFile(params.outDir, true)[params.compId];
		const normalizedResolvedBaseUrl = normalizeShowrunnerBaseUrl(resolved.baseUrl);
		const sameTenantPrior =
			Boolean(prior) &&
			normalizeShowrunnerBaseUrl(prior?.showrunnerBaseUrl) === normalizedResolvedBaseUrl;
		const samePlan =
			sameTenantPrior && prior.planDigest === params.planDigest && prior.title === params.title;
		// Keep an uncertain create across title, tenant and plan changes.
		const needsReconciliation = prior && hasUnresolvedPlaylist(prior);
		const canReusePlaylist = Boolean(samePlan && prior.playlistId && !needsReconciliation);

		// New playlists request approval. Only a live tenant binding can authorize it.
		// A registered wheel can also be resumed by a Showrunner operator.
		// The standalone MCP process cannot load SvelteKit environment modules at startup.
		const { fetchShowrunnerBinding } = await import('./showrunner-binding');
		const access = await fetchShowrunnerBinding({
			baseUrl: resolved.baseUrl,
			accessToken: resolved.session.accessToken,
			allowedOrigins: [resolved.baseUrl],
			fetchFn
		});
		if (!access.ok) {
			throw Object.assign(new Error(access.message), {
				status: access.status, code: access.code, needsReconnect: access.status === 401
			});
		}
		const actor = access.binding;
		if (
			actor.email.trim().toLowerCase() !== resolved.session.email.trim().toLowerCase() ||
			!areWebvhDidsEquivalent(actor.did, resolved.showrunnerDid) ||
			!areWebvhDidsEquivalent(actor.siteDid, resolved.siteDid)
		) {
			throw Object.assign(new Error('Reconnect to the Showrunner account and site used for this wheel.'), {
				status: 409, code: SHOWRUNNER_SESSION_MISMATCH_CODE, needsReconnect: true
			});
		}
		const canResume = canReusePlaylist && Boolean(prior?.playlistDid);
		if (
			actor.membershipStatus !== 'active' ||
			(actor.role !== 'admin' && !(canResume && actor.role === 'showrunner'))
		) {
			throw Object.assign(new Error('A Showrunner admin must approve the playlist. The master is still on disk. Ask an admin to publish this package.'), {
				status: 403, code: 'showrunner_playlist_admin_required'
			});
		}
		if (needsReconciliation) {
			throw Object.assign(new Error('An earlier attempt may have saved this playlist. Have an admin reconcile the existing Showrunner row before retrying this wheel.'), {
				status: 409, code: 'showrunner_playlist_registration_required'
			});
		}
		const record: CompilationBroadcastRecord = {
			compId: params.compId,
			title: params.title,
			planDigest: params.planDigest,
			masterSha256: params.masterSha256,
			masterPath: params.masterPath,
			phase: 'registering_playlist',
			percent: 5,
			message: canReusePlaylist
				? 'Reusing registered Showrunner playlist…'
				: 'Registering compilation playlist & track attribution in Showrunner + OCME Registry…',
			error: null,
			playlistId: canReusePlaylist ? prior!.playlistId : null,
			playlistDid: canReusePlaylist ? prior!.playlistDid : null,
			wheelContentDid: canReusePlaylist && prior?.masterSha256 === params.masterSha256 ? prior.wheelContentDid : null,
			wheelMediaDid: canReusePlaylist && prior?.masterSha256 === params.masterSha256 ? prior.wheelMediaDid : null,
			wheelStorageKey: canReusePlaylist && prior?.masterSha256 === params.masterSha256 ? prior.wheelStorageKey : null,
			hlsStatus: null,
			hlsPercent: null,
			hlsStageLabel: null,
			hlsEtaLabel: null,
			channelId: params.channelId ?? (sameTenantPrior ? prior?.channelId : null) ?? null,
			channelName: params.channelName ?? (sameTenantPrior ? prior?.channelName : null) ?? null,
			channelAttachStatus: 'none',
			showrunnerBaseUrl: resolved.baseUrl,
			startedAt: now,
			updatedAt: now,
			completedAt: null
		};

		const activeResolved = {
			...resolved,
			showrunnerDid: actor.did.trim(),
			siteDid: actor.siteDid.trim()
		};
		this.activeJobs.set(jobKey, record);
		await this.persistRecord(params.outDir, record);

		void this.runPublishPipeline(record, params, activeResolved, fetchFn);
		return structuredClone(record);
	}

	private async runPublishPipeline(
		record: CompilationBroadcastRecord,
		params: StartWheelPublishParams,
		resolved: {
			session: StoredDesktopShowrunnerSession;
			baseUrl: string;
			gatewayUrl: string;
			showrunnerDid: string;
			siteDid: string;
		},
		fetchFn: typeof fetch
	): Promise<void> {
		let session = resolved.session;
		const { baseUrl, gatewayUrl } = resolved;
		let showrunnerDid = resolved.showrunnerDid;
		let siteDid = resolved.siteDid;

		const touch = async (patch: Partial<CompilationBroadcastRecord>) => {
			Object.assign(record, patch, { updatedAt: new Date().toISOString() });
			await this.persistRecord(params.outDir, record);
		};

		const pinnedScope = sessionScope(resolved.session);
		const pinnedBaseUrl = normalizeShowrunnerBaseUrl(record.showrunnerBaseUrl ?? baseUrl);
		const assertPinnedTenant = (
			candidate: StoredDesktopShowrunnerSession | null | undefined,
			action: string
		) => {
			if (!candidate || sessionScope(candidate) !== pinnedScope) {
				throw new Error(ACCOUNT_MISMATCH);
			}
			const candidateBaseUrl = normalizeShowrunnerBaseUrl(candidate.showrunnerBaseUrl);
			if (!pinnedBaseUrl || !candidateBaseUrl || candidateBaseUrl !== pinnedBaseUrl) {
				const diagnostic = buildSessionMismatchMessage(
					pinnedBaseUrl,
					candidateBaseUrl ?? '(disconnected)',
					'continue publishing this compilation'
				);
				logger.warn(SHOWRUNNER_SESSION_MISMATCH_CODE, {
					action,
					compId: params.compId,
					playlistId: record.playlistId,
					recordShowrunnerBaseUrl: record.showrunnerBaseUrl,
					activeShowrunnerBaseUrl: candidate?.showrunnerBaseUrl ?? null
				});
				throw new Error(diagnostic);
			}
		};

		let lastRefreshAt = Date.now();
		const refreshSession = async (force = false) => {
			const storedSession = readStoredDesktopSession();
			assertPinnedTenant(storedSession, 'refresh_session_stored');
			if (!force && Date.now() - lastRefreshAt < 60_000) return { ok: true as const, session };
			const baseSession = storedSession ?? session;
			assertPinnedTenant(baseSession, 'refresh_session_pre');
			// On reactive 401 (force=true), rotate unconditionally via refreshDesktopShowrunnerTokens
			// even if the revoked JWT's exp is still far out. On proactive checks (force=false),
			// use ensureFreshDesktopSession with the standard 300s TTL buffer so we do NOT burn
			// single-use Sentinel refresh tokens every few minutes during a 60-minute JWT window.
			const fresh = force
				? await refreshDesktopShowrunnerTokens({ session: baseSession, fetchFn })
				: await ensureFreshDesktopSession({ session: baseSession, fetchFn, minTtlSeconds: 300 });
			if (fresh.ok) {
				assertPinnedTenant(fresh.session, 'refresh_session_post');
				session = fresh.session;
				lastRefreshAt = Date.now();
				return { ok: true as const, session };
			}
			return { ok: false as const, session, message: fresh.message };
		};

		try {
			// ── Stage 1: Create & register playlist in Showrunner + OCME Registry ──
			if (!record.playlistId) {
				await touch({
					phase: 'registering_playlist',
					percent: 8,
					message: 'Registering compilation playlist & creator attribution on Showrunner…'
				});
				await refreshSession(false);
				const broadcastSchedule = params.entries.map((e) => {
					let validatedOrigin: OriginAttribution | undefined;
					if (e.originAttribution != null) {
						const check = validateOriginAttribution(e.originAttribution);
						if (!check.ok) {
							throw new Error(`Invalid originAttribution for playlist entry ${e.contentDid}: ${check.error}`);
						}
						validatedOrigin = check.originAttribution;
					}
					return {
						broadcastId: e.contentDid,
						contentDid: e.contentDid,
						...(e.mediaDid?.trim() ? { mediaDid: e.mediaDid.trim() } : {}),
						...(e.splitSheetId ? { splitSheetId: e.splitSheetId } : {}),
						...(e.splitAllocationVersionId ? { splitAllocationVersionId: e.splitAllocationVersionId } : {}),
						...(e.compiledContentHash ? { compiledContentHash: e.compiledContentHash } : {}),
						...(e.compiledMediaHash ? { compiledMediaHash: e.compiledMediaHash } : {}),
						...(e.sourceType?.trim() ? { sourceType: e.sourceType.trim() } : {}),
						order: e.order,
						durationSeconds: Math.max(1, Math.round(e.durationSeconds ?? 0)),
						title: e.title,
						creatorName: e.creatorName,
						...(validatedOrigin ? { originAttribution: validatedOrigin } : {})
					};
				});
				let createRes: Response | null = null;
				let created: {
					success?: boolean;
					code?: string;
					retryable?: boolean;
					registrationDeferred?: boolean;
					reasons?: string[];
					playlistDid?: string;
					did?: string;
					data?: { id?: string; playlistDid?: string; did?: string };
					playlist?: { id?: string; playlistDid?: string; did?: string };
					id?: string;
					error?: string;
					message?: string;
					registrationWarning?: { reason?: string; message?: string };
					requestId?: string;
				} = {};
				let refreshedCreateOn401 = false;
				let persistedRowId: string | null = null;
				let persistedDid: string | null = null;
				// If the process exits or the response is lost, a restart must not replay this POST.
				await touch({ playlistCreateUnconfirmed: true });
				for (let attempt = 1; attempt <= 3; attempt += 1) {
					createRes = await fetchFn(`${baseUrl}/api/showrunner/playlists`, {
						method: 'POST',
						headers: {
							...buildDesktopAuthHeaders(session),
							'content-type': 'application/json'
						},
						body: JSON.stringify({
							title: params.title,
							description:
								params.description ||
								`Compiled in Showrunner Media Studio (${params.compId} · plan ${params.planDigest.slice(0, 12)})`,
							broadcastSchedule,
							status: 'approved',
							...(params.originalCsv ? { originalCsv: params.originalCsv } : {})
						}),
						redirect: 'error',
						signal: AbortSignal.timeout(30_000)
					});
					session = absorbDesktopSetCookieRotation(createRes, session);
					created = ((await createRes.json().catch(() => null)) ?? {}) as typeof created;
					persistedRowId = created.data?.id || created.playlist?.id || created.id || null;
					persistedDid =
						created.data?.playlistDid || created.data?.did ||
						created.playlist?.playlistDid || created.playlist?.did ||
						created.playlistDid || created.did ||
						(persistedRowId?.startsWith('did:') ? persistedRowId : null);
					if (createRes.ok && created.success !== false) break;
					// A partial row is also evidence. Never let a retry hint override it.
					if (created.data || created.playlist || persistedRowId || persistedDid ||
						created.registrationDeferred === true) break;

					const preInsert = created.success === false &&
						isPreInsertRegistryFailure(createRes.status, created.code);
					const authRejected = createRes.status === 401 && created.success === false &&
						created.error === 'Authentication required' && !created.registrationWarning;
					if (created.retryable !== false && authRejected && !refreshedCreateOn401 && attempt < 3) {
						refreshedCreateOn401 = true;
						const ref = await refreshSession(true);
						if (ref.ok) continue;
					}
					const isTransientCreate = preInsert && created.retryable === true;
					if (isTransientCreate && attempt < 3) {
						const delayMs = retryDelayFromResponseMs(createRes, attempt * 2000);
						await new Promise((r) => setTimeout(r, delayMs));
						continue;
					}
					// A validation or authentication refusal can be corrected by the operator.
					// SvelteKit error(403, ...) emits { message } without a success field.
					const createReasonText =
						(typeof created.error === 'string' && created.error.trim()) ||
						(typeof created.message === 'string' && created.message.trim()) ||
						'';
					const deterministicJsonRefusal =
						created.success === false ||
						(!('success' in created) && createRes.status === 403 && createReasonText.length > 0);
					if (preInsert || authRejected || (
						[400, 403, 422].includes(createRes.status) && deterministicJsonRefusal &&
						created.error !== REGISTRY_CREATE_ERROR && !created.registrationWarning
					)) {
						record.playlistCreateUnconfirmed = false;
					}
					break;
				}
				if (!createRes || !createRes.ok || created.success === false) {
					if (persistedRowId || persistedDid) {
						await touch({
							playlistId: persistedRowId,
							unconfirmedPlaylistDid: persistedDid ?? undefined
						});
					}
					if (createRes?.status === 401) {
						markDesktopSessionNeedsReconnect(session.email, session.plane);
					}
					const codeDetail = created.code ? ` (${created.code})` : '';
					const reasonsDetail =
						Array.isArray(created.reasons) && created.reasons.length > 0
							? ` [${created.reasons.join(', ')}]`
							: '';
					const warnDetail = created.registrationWarning
						? ` [${created.registrationWarning.reason ?? 'unknown'}: ${created.registrationWarning.message ?? ''}]`
						: '';
					const reqDetail = created.requestId ? ` (requestId=${created.requestId})` : '';
					throw new Error(
						`${created.error || created.message || `Showrunner playlist registration failed (HTTP ${createRes?.status ?? 'network'}).`}${codeDetail}${reasonsDetail}${warnDetail}${reqDetail}`
					);
				}
				const pl = created.data ?? created.playlist ?? created;
				const playlistId = persistedRowId;
				if (!playlistId) {
					if (persistedDid) await touch({ unconfirmedPlaylistDid: persistedDid });
					throw new Error('Showrunner created playlist but returned no playlist ID.');
				}
				const playlistDid = persistedDid;
				const playlistStatus = (pl as { status?: string }).status;
				if (!playlistDid || (playlistStatus && playlistStatus !== 'approved') || created.registrationDeferred === true) {
					await touch({ playlistId, unconfirmedPlaylistDid: playlistDid ?? undefined });
					const reason = playlistStatus && playlistStatus !== 'approved'
						? playlistStatus : 'awaiting registration';
					throw new Error(`Showrunner saved playlist ${playlistId} as ${reason}. An admin must resolve pending items before upload. The master is still on disk.`);
				}
				if (created.registrationWarning) {
					logger.warn('showrunner_wheel_playlist_registration_warning', {
						compId: params.compId,
						playlistId,
						warningReason: created.registrationWarning.reason ?? null,
						warningMessage: created.registrationWarning.message ?? null
					});
				}
				await touch({
					playlistId,
					playlistDid,
					playlistCreateUnconfirmed: false,
					percent: 16,
					message: created.registrationWarning
						? `Playlist registered with warning (${created.registrationWarning.reason ?? 'projection'}). Probing broadcast master…`
						: `Playlist registered (${playlistId.slice(0, 28)}…). Probing broadcast master…`
				});
			}

			// ── Stage 2: Probe duration & extract 640px JPEG thumbnail ──
			await touch({
				phase: 'probing_master',
				percent: 20,
				message: 'Probing mastered MP4 duration and extracting show poster frame…'
			});
			const st = statSync(params.masterPath);
			if (!st.isFile() || st.size <= 0) {
				throw new Error('Broadcast master MP4 is missing or empty.');
			}
			const rawDurationSeconds = await probeDurationSeconds(params.masterPath);
			const durationSeconds =
				rawDurationSeconds !== null && Number.isFinite(rawDurationSeconds) && rawDurationSeconds > 0
					? Math.floor(rawDurationSeconds)
					: null;
			const thumbnailBase64 = await extractPosterDataUrl(params.masterPath, durationSeconds);

			// ── Stage 3: Upload mastered wheel via local UploadPipeline ──
			await touch({
				phase: 'uploading_wheel',
				percent: 24,
				message: `Uploading broadcast wheel (${(st.size / 1_048_576).toFixed(0)} MB) to RIC Gateway…`
			});
			await refreshSession(false);
			if (durationSeconds === null) {
				throw new Error(
					'Could not probe broadcast master MP4 duration (ffprobe returned no valid duration). Aborting before upload because RIC Gateway requires durationSeconds > 0.'
				);
			}
			if (!record.playlistDid) {
				throw new Error(
					`Showrunner playlist (${record.playlistId ?? 'unknown'}) has no Registry playlistDid. Sync or repair the playlist on Showrunner before uploading the wheel (required for X-Upload-Derived-From).`
				);
			}
			if (
				parseOcmeWebvhDid(record.playlistDid)?.entityType !== 'playlist' ||
				!didMatchesPlane(record.playlistDid, session.plane) ||
				(record.playlistId?.startsWith('did:') && !areWebvhDidsEquivalent(record.playlistId, record.playlistDid))
			) {
				throw new Error('The registered playlist does not match this upload. Check the Showrunner account and playlist.');
			}
			if (needsSessionDidHydration(session)) {
				const hydrated = await hydrateLegacyDesktopSessionDid({ session, fetchFn });
				if (hydrated) {
					assertPinnedTenant(hydrated, 'hydrate_did_pre_gateway');
					session = hydrated;
					if (hydrated.showrunnerDid?.trim()) showrunnerDid = hydrated.showrunnerDid.trim();
					if (hydrated.siteDid?.trim()) siteDid = hydrated.siteDid.trim();
				}
			}
			const fileName = basename(params.masterPath);

			const gatewayFetch: typeof fetch = async (resource, init = {}) => {
				// Proactively refresh only when expiring within 300s (without burning
				// single-use refresh tokens on every request), while asserting on every
				// gateway call that the desktop session has not switched Showrunner tenants.
				await refreshSession(false);
				const urlStr =
					typeof resource === 'string'
						? resource
						: resource instanceof URL
							? resource.href
							: resource.url;
				const target = new URL(urlStr);
				if (target.origin !== new URL(gatewayUrl).origin || target.username || target.password) {
					throw new Error('Refusing to send Showrunner authorization outside the configured RIC Gateway.');
				}
				const urlPath = target.pathname;
				const pipelineHandlesRetries =
					urlPath === '/api/upload/chunk' ||
					urlPath === '/api/upload/init' ||
					urlPath === '/api/upload/finalize' ||
					urlPath === '/api/upload/check-duplicate' ||
					urlPath === '/api/upload/finalize/status' ||
					urlPath.endsWith('/publish');
				const buildHeaders = () => {
					const headers = new Headers(resource instanceof Request ? resource.headers : undefined);
					for (const [key, value] of new Headers(init.headers).entries()) {
						headers.set(key, value);
					}
					headers.set('Authorization', `Bearer ${session.accessToken}`);
					headers.set('X-Showrunner-DID', showrunnerDid);
					headers.set('X-Source-Site-DID', siteDid);
					headers.set('X-Upload-Surface-Class', 'showreel');
					if (record.playlistDid) {
						headers.set('X-Upload-Derived-From', record.playlistDid);
					}
					return headers;
				};

				const requestInit = init;
				const isStreamBody =
					typeof ReadableStream !== 'undefined' && requestInit.body instanceof ReadableStream;
				let refreshedGatewayOn401 = false;
				const perAttemptTimeoutMs = urlPath === '/api/upload/chunk' ? 180_000 : 60_000;
				const res = await withRetry(
					async () => {
						const reqSignal = requestInit.signal
							? AbortSignal.any([requestInit.signal, AbortSignal.timeout(perAttemptTimeoutMs)])
							: AbortSignal.timeout(perAttemptTimeoutMs);
						let response = await fetchFn(resource, {
							...requestInit,
							headers: buildHeaders(),
							redirect: 'error',
							signal: reqSignal
						});
						if (response.status === 401 && !isStreamBody && !refreshedGatewayOn401) {
							refreshedGatewayOn401 = true;
							await response.body?.cancel().catch(() => undefined);
							const ref = await refreshSession(true);
							if (ref.ok) {
								const retrySignal = requestInit.signal
									? AbortSignal.any([requestInit.signal, AbortSignal.timeout(perAttemptTimeoutMs)])
									: AbortSignal.timeout(perAttemptTimeoutMs);
								response = await fetchFn(resource, {
									...requestInit,
									headers: buildHeaders(),
									redirect: 'error',
									signal: retrySignal
								});
							}
						}
						if (!response.ok && !isStreamBody && !pipelineHandlesRetries) {
							const info = classifyHttpStatus(
								response.status,
								response.headers.get('retry-after'),
								urlStr
							);
							if (info.disposition === 'transient') {
								await response.body?.cancel().catch(() => undefined);
								throw new ClassifiedError(info);
							}
						}
						return response;
					},
					{
						maxAttempts: isStreamBody || pipelineHandlesRetries ? 1 : 3,
						baseDelayMs: 1_000,
						maxDelayMs: 12_000
					}
				);
				return res;
			};

			const pipeline = new UploadPipeline({
				gatewayUrl,
				accessToken: session.accessToken,
				fetchFn: gatewayFetch,
				persistence: 'none',
				uploadCorrelationId: `studio-wheel-${params.compId}-${params.masterSha256.slice(0, 16)}`,
				onPipelineProgress: (evt) => {
					const mapped = Math.min(78, Math.max(24, Math.round(24 + evt.percent * 54)));
					record.percent = mapped;
					record.message = `Uploading broadcast wheel (${Math.round(evt.percent * 100)}%)…`;
					record.updatedAt = new Date().toISOString();
				}
			});

			const file = ricDiskSource(params.masterPath, fileName, 'video/mp4', params.masterSha256);
			const handle = pipeline.start(file, {
				title: params.title,
				filename: fileName,
				mimeType: 'video/mp4',
				fileSize: file.size,
				...(durationSeconds && durationSeconds > 0 ? { durationSeconds } : {}),
				...(thumbnailBase64 ? { thumbnailBase64 } : {})
			});
			const uploaded = await handle.complete;
			const uploadedContentDid = uploaded.contentDid?.trim() || '';
			const uploadedStorageKey = uploaded.storageKey?.trim() || '';
			if (!uploadedContentDid || !uploadedStorageKey) {
				throw new Error('RIC Gateway upload completed without contentDid or storageKey.');
			}

			// ── Stage 4: Publish wheel asset in OCME Registry ──
			await touch({
				phase: 'publishing_registry',
				percent: 82,
				wheelContentDid: uploadedContentDid,
				wheelStorageKey: uploadedStorageKey,
				message: 'Publishing broadcast wheel to OCME Registry…'
			});
			await refreshSession(false);
			const publishMeta = {
				title: params.title,
				surfaceClass: 'showreel',
				...(record.playlistDid ? { derivedFrom: record.playlistDid } : {})
			} as Parameters<UploadPipeline['publish']>[1];
			let published: { contentDid?: string; mediaDid?: string | null };
			try {
				published = await pipeline.publish(uploadedContentDid, publishMeta);
			} catch (err) {
				// A failed lookup must not become a direct publish or a wheel link.
				if (isCanonicalContentDid(uploadedContentDid)) throw err;
				if (err instanceof RicHttpError && err.code === 'CREATOR_DID_REQUIRED') {
					throw err;
				}
				const msg = err instanceof Error ? err.message : String(err);
				const statusCode = err instanceof RicHttpError ? err.statusCode : undefined;
				const isAlreadyRegistered =
					statusCode === 409 &&
					!/CREATOR_DID_REQUIRED/iu.test(msg) &&
					((err instanceof RicHttpError && err.code === 'ALREADY_PUBLISHED') ||
						/already published|already been registered|already exists/iu.test(msg));
				const isDeterministic4xx =
					typeof statusCode === 'number' &&
					statusCode >= 400 &&
					statusCode < 500 &&
					statusCode !== 408 &&
					statusCode !== 429;
				if (isAlreadyRegistered) {
					if (!isCanonicalContentDid(uploadedContentDid)) {
						throw new Error(
							`RIC Gateway reported already-registered (409) for provisional draft ID ${uploadedContentDid}; cannot link without a canonical did:webvh content DID.`,
							{ cause: err }
						);
					}
					logger.info('showrunner_wheel_publish_already_registered', {
						compId: params.compId,
						contentDid: uploadedContentDid,
						isDuplicate: Boolean(uploaded.isDuplicate)
					});
					published = { contentDid: uploadedContentDid, mediaDid: null };
				} else if (isDeterministic4xx) {
					throw err;
				} else {
					// Direct Gateway publish fallback when SDK wrapper rejects a recovered draft DID
					const directPubRes = await gatewayFetch(
						`${gatewayUrl}/api/content/${encodeURIComponent(uploadedContentDid)}/publish`,
						{
							method: 'POST',
							headers: { 'content-type': 'application/json' },
							body: JSON.stringify(publishMeta),
							signal: AbortSignal.timeout(45_000)
						}
					);
					const directPub = (await directPubRes.json().catch(() => ({}))) as {
						success?: boolean;
						data?: { contentDid?: string; mediaDid?: string | null };
						contentDid?: string;
						mediaDid?: string | null;
						error?: string;
						message?: string;
						enrollUrl?: string;
						requestId?: string;
					};
					if (!directPubRes.ok || directPub.success === false) {
						const baseErr =
							directPub.message && directPub.error && directPub.message !== directPub.error
								? `${directPub.error}: ${directPub.message}`
								: directPub.message || directPub.error || msg;
						const enroll = directPub.enrollUrl ? ` (Initialize creator identity at ${directPub.enrollUrl})` : '';
						const req = directPub.requestId ? ` (requestId=${directPub.requestId})` : '';
						throw new Error(`${baseErr}${enroll}${req}`, { cause: err });
					}
					published = directPub.data ?? directPub;
				}
			}
			const linkContentDid = published.contentDid || uploadedContentDid;
			const linkMediaDid = published.mediaDid?.trim() || null;

			// ── Stage 5: Link wheel to Showrunner playlist (triggers HLS encoder queue!) ──
			await touch({
				phase: 'linking_wheel',
				percent: 88,
				wheelContentDid: linkContentDid,
				wheelMediaDid: linkMediaDid,
				message: 'Linking wheel to playlist & enqueueing HLS broadcast transcode…'
			});
			await refreshSession(false);
			const linkUrl = `${baseUrl}/api/showrunner/playlists/${encodeURIComponent(record.playlistId!)}/wheel/link`;
			const linkBody = JSON.stringify({
				contentDid: linkContentDid,
				mediaDid: linkMediaDid,
				storageKey: uploadedStorageKey,
				fileHash: uploaded.fileHash,
				fileSize: file.size,
				filename: fileName,
				thumbnailBase64,
				durationSeconds: durationSeconds !== null ? Math.floor(durationSeconds) : null
			});
			let refreshedLinkOn401 = false;
			const linkRes = await withRetry(
				async () => {
					let response = await fetchFn(linkUrl, {
						method: 'POST',
						headers: {
							...buildDesktopAuthHeaders(session),
							'content-type': 'application/json'
						},
						body: linkBody,
						redirect: 'error',
						signal: AbortSignal.timeout(30_000)
					});
					session = absorbDesktopSetCookieRotation(response, session);
					if (response.status === 401 && !refreshedLinkOn401) {
						refreshedLinkOn401 = true;
						await response.body?.cancel().catch(() => undefined);
						await refreshSession(true);
						response = await fetchFn(linkUrl, {
							method: 'POST',
							headers: {
								...buildDesktopAuthHeaders(session),
								'content-type': 'application/json'
							},
							body: linkBody,
							redirect: 'error',
							signal: AbortSignal.timeout(30_000)
						});
						session = absorbDesktopSetCookieRotation(response, session);
					}
					// Do not blindly retry /wheel/link on 502/504: Showrunner may have already
					// saved the wheel in D1 and enqueued an HLS job before a trailing fan-out error.
					if (!response.ok && response.status !== 502 && response.status !== 504) {
						const info = classifyHttpStatus(
							response.status,
							response.headers.get('retry-after'),
							linkUrl
						);
						if (info.disposition === 'transient') {
							const snippet = await readHttpErrorSnippet(response);
							throw new ClassifiedError({
								...info,
								message: snippet ? `${info.message}: ${snippet}` : info.message
							});
						}
					}
					return response;
				},
				{ maxAttempts: 3, baseDelayMs: 800, maxDelayMs: 8_000 }
			);
			const linkRaw = await linkRes.text().catch(() => '');
			let linked: {
				success?: boolean;
				showWheelHlsStatus?: string;
				hlsStatus?: string;
				publicationReadiness?: { ready?: boolean } | null;
				error?: string;
				message?: string;
			} = {};
			try {
				if (linkRaw.trim()) linked = JSON.parse(linkRaw) as typeof linked;
			} catch {
				// Non-JSON error body; keep linkRaw for diagnostic snippet below.
			}
			if (!linkRes.ok || linked.success !== true) {
				if (linkRes.status === 401) {
					markDesktopSessionNeedsReconnect(session.email, session.plane);
				}
				const snippet = linkRaw.replace(/\s+/gu, ' ').trim().slice(0, 300);
				const detail = linked.error || linked.message || snippet;
				throw new Error(
					detail
						? `Wheel link failed (HTTP ${linkRes.status}): ${detail}`
						: `Wheel link failed (HTTP ${linkRes.status}).`
				);
			}

			const linkedHlsStatus = linked.showWheelHlsStatus ?? linked.hlsStatus ?? 'pending';
			if (linkedHlsStatus === 'failed' || linkedHlsStatus === 'needs_reupload') {
				throw new Error('Showrunner could not encode this wheel. Check the HLS source before attaching a channel.');
			}
			const linkReady = linkedHlsStatus === 'ready' && linked.publicationReadiness?.ready !== false;
			const linkReadyWithoutAttach = linkReady && params.publishToBroadcaster === false;
			await touch({
				phase: linkReadyWithoutAttach ? 'ready_for_broadcast' : 'encoding_hls',
				percent: linkReadyWithoutAttach ? 100 : 92,
				hlsStatus: linkedHlsStatus,
				hlsPercent: linkedHlsStatus === 'ready' ? 100 : 0,
				hlsStageLabel: linkedHlsStatus === 'ready' ? 'Complete' : 'Queued for HLS encoding',
				message: linkReadyWithoutAttach
					? 'HLS encoding complete. Ready to attach to a broadcast channel.'
					: 'Wheel uploaded & linked. HLS broadcast encoding started…',
				...(linkReadyWithoutAttach ? { completedAt: record.completedAt ?? new Date().toISOString() } : {})
			});
			if (!linkReady) {
				this.ensureHlsWatcher(params.outDir, fetchFn);
			}

			// ── Stage 6: Attach to Broadcast Channel (deferred publish intent if HLS still encoding) ──
			if (params.publishToBroadcaster !== false) {
				let targetChannelId = params.channelId ?? record.channelId ?? null;
				let targetChannelName = params.channelName ?? record.channelName ?? null;
				if (!targetChannelId) {
					await refreshSession(false);
					const ch = await fetchBroadcastChannels(fetchFn);
					const chBaseUrl = normalizeShowrunnerBaseUrl(ch.showrunnerBaseUrl);
					if (ch.ok && (!pinnedBaseUrl || !chBaseUrl || chBaseUrl !== pinnedBaseUrl)) {
						throw new Error(
							buildSessionMismatchMessage(
								pinnedBaseUrl,
								chBaseUrl ?? '(disconnected)',
								'resolve broadcaster channels'
							)
						);
					}
					targetChannelId = ch.defaultChannelId ?? ch.channels[0]?.id ?? null;
					targetChannelName =
						ch.channels.find((c) => c.id === targetChannelId)?.name ?? targetChannelName;
				}
				if (targetChannelId && !linkReady) {
					// Save the selected channel locally. The watcher makes the first attachment
					// only after a fresh, unblocked ready response for this playlist.
					await touch({
						channelId: targetChannelId,
						channelName: targetChannelName,
						attachmentScope: pinnedScope,
						channelAttachStatus: 'deferred_pending_hls',
						message: 'Waiting for the HLS package before adding the show to the selected channel.'
					});
				} else if (targetChannelId) {
					await touch({
						attachmentScope: pinnedScope,
						phase: 'attaching_channel',
						percent: 96,
						channelId: targetChannelId,
						channelName: targetChannelName,
						message: `Attaching to broadcaster channel (${targetChannelName || targetChannelId})…`
					});
					await this.attachChannel({
						outDir: params.outDir,
						compId: params.compId,
						channelId: targetChannelId,
						channelName: targetChannelName,
						fetchFn
					});
				} else if (linkReady) {
					await touch({
						phase: 'ready_for_broadcast',
						percent: 100,
						completedAt: record.completedAt ?? new Date().toISOString(),
						message:
							'HLS encoding complete. No default channel was available — select a channel to attach.'
					});
				}
			}

			logger.info('showrunner_wheel_publish_submitted', {
				compId: params.compId,
				playlistId: record.playlistId,
				wheelContentDid: record.wheelContentDid,
				channelId: record.channelId,
				phase: record.phase
			});
		} catch (cause) {
			const msg = cause instanceof Error ? cause.message : String(cause);
			logger.error('showrunner_wheel_publish_failed', { compId: params.compId, error: msg });
			const preservedPhase =
				record.hlsStatus === 'ready'
					? 'ready_for_broadcast'
					: record.phase === 'encoding_hls' ||
						  (record.phase === 'attaching_channel' && Boolean(record.wheelContentDid))
						? 'encoding_hls'
						: 'failed';
			await touch({
				phase: preservedPhase,
				...(preservedPhase !== 'failed' ? { channelAttachStatus: 'failed' } : {}),
				error: msg,
				message:
					preservedPhase === 'ready_for_broadcast'
						? `HLS ready, but channel attach failed: ${msg}`
						: preservedPhase === 'encoding_hls'
							? `Wheel uploaded & encoding HLS, but channel attach failed: ${msg}`
							: `Broadcast publish failed: ${msg}`
			}).catch((persistErr) => {
				logger.error('showrunner_wheel_publish_persist_failed', {
					compId: params.compId,
					error: persistErr instanceof Error ? persistErr.message : String(persistErr)
				});
			});
		} finally {
			this.activeJobs.delete(this.jobKey(params.outDir, params.compId));
			if (!this.hasActiveUpload()) {
				this.notifyUploadFinished();
			}
		}
	}
}

let singleton: ShowrunnerWheelPublishManager | null = null;

export function getShowrunnerWheelPublishManager(): ShowrunnerWheelPublishManager {
	if (!singleton) singleton = new ShowrunnerWheelPublishManager();
	return singleton;
}
