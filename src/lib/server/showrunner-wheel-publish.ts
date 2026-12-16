// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// End-to-End Compilation Broadcast Publisher.
// Drives a rendered + mastered Show Compiler wheel all the way through:
//   1. Showrunner Playlist creation & OCME Registry registration (`POST /api/showrunner/playlists`)
//   2. Mastered broadcast MP4 upload via `@nexartis/ric-sdk/core` UploadPipeline (`surfaceClass=showreel`)
//   3. Registry publish (`pipeline.publish`) with `derivedFrom=<playlistDid>`
//   4. Wheel link + HLS encode trigger (`POST /api/showrunner/playlists/{id}/wheel/link`)
//   5. Live HLS transcode polling (`GET /api/showrunner/playlists/{id}/wheel/transcode-status`)
//   6. Broadcaster channel attachment (`POST /api/showrunner/playlists/add-to-channel`)

import { execFile } from 'node:child_process';
import { existsSync, openAsBlob, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import {
	deriveFallbackSiteDid,
	didMatchesPlane,
	isCanonicalContentDid,
	LEGACY_PROD_DID_DOMAIN,
	parseOcmeWebvhDid
} from '../did/ocme-did';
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
	resolveDesktopIntakeRoot,
	type StoredDesktopShowrunnerSession
} from './local-showrunner-session';
import { archiveAndPrunePublishedWheelAsync, readDiskHygienePolicy } from './disk-hygiene';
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
	wheelContentDid: string | null;
	wheelMediaDid: string | null;
	wheelStorageKey: string | null;
	hlsStatus: string | null;
	hlsPercent: number | null;
	hlsStageLabel: string | null;
	hlsEtaLabel: string | null;
	channelId: string | null;
	channelName: string | null;
	channelAttachStatus: 'none' | 'deferred_pending_hls' | 'published' | 'failed';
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

export function readBroadcastStateFile(outDir: string): Record<string, CompilationBroadcastRecord> {
	const file = stateFilePath(outDir);
	if (!existsSync(file)) return {};
	try {
		const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<BroadcastStateFile>;
		if (parsed && typeof parsed.records === 'object' && parsed.records) {
			return parsed.records;
		}
	} catch {
		// ignore malformed file
	}
	return {};
}

async function writeBroadcastStateFile(
	outDir: string,
	records: Record<string, CompilationBroadcastRecord>
): Promise<void> {
	const payload: BroadcastStateFile = {
		schema: 'aimvs-broadcast-publish-state/v1',
		updatedAt: new Date().toISOString(),
		records
	};
	await writeJsonAtomic(stateFilePath(outDir), payload);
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

class ShowrunnerWheelPublishManager {
	private activeJobs = new Map<string, CompilationBroadcastRecord>();
	private startingJobs = new Map<string, Promise<CompilationBroadcastRecord>>();
	private attachLocks = new Map<string, Promise<CompilationBroadcastRecord>>();
	private writeLock: Promise<void> = Promise.resolve();
	private hlsWatchers = new Map<string, ReturnType<typeof setInterval>>();
	private hlsPollInFlight = new Set<string>();

	private jobKey(outDir: string, compId: string): string {
		return `${outDir}::${compId}`;
	}

	private attachKey(outDir: string, compId: string, channelId: string): string {
		return `${outDir}::${compId}::${channelId}`;
	}

	getPersistedRecords(outDir: string): Record<string, CompilationBroadcastRecord> {
		return readBroadcastStateFile(outDir);
	}

	async reconcileInterruptedJobs(outDir: string): Promise<number> {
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
			rec.phase = 'failed';
			rec.error = 'Interrupted by app restart — click Re-sync to resume.';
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
		message: string
	): Promise<void> {
		const existing =
			this.activeJobs.get(this.jobKey(outDir, compId)) ?? readBroadcastStateFile(outDir)[compId];
		const now = new Date().toISOString();
		const record: CompilationBroadcastRecord = existing
			? {
					...structuredClone(existing),
					phase: 'failed',
					error: message,
					message: `Auto-publish failed: ${message}`,
					updatedAt: now
				}
			: {
					compId,
					title: compId,
					planDigest: '',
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
					channelId: null,
					channelName: null,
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
		if (this.hlsWatchers.has(outDir)) return;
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
							(r.phase === 'attaching_channel' && r.hlsStatus !== 'ready'))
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

	private async persistRecord(outDir: string, record: CompilationBroadcastRecord): Promise<void> {
		const op = this.writeLock
			.catch(() => undefined)
			.then(async () => {
				const all = readBroadcastStateFile(outDir);
				all[record.compId] = structuredClone(record);
				await writeBroadcastStateFile(outDir, all);
			});
		this.writeLock = op;
		await op;
	}

	async getStatus(
		outDir: string,
		compId?: string,
		options: { pollRemoteHls?: boolean; fetchFn?: typeof fetch } = {}
	): Promise<Record<string, CompilationBroadcastRecord>> {
		const stored = readBroadcastStateFile(outDir);
		const prefix = `${outDir}::`;
		for (const [key, active] of this.activeJobs.entries()) {
			if (key.startsWith(prefix)) {
				stored[active.compId] = structuredClone(active);
			}
		}
		const targetIds = compId ? (stored[compId] ? [compId] : []) : Object.keys(stored);
		const pollCandidateIds = options.pollRemoteHls
			? targetIds.filter((id) => {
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
						(rec.phase === 'published_to_broadcaster' && rec.hlsStatus !== 'ready')
					);
				})
			: [];
		if (pollCandidateIds.length > 0) {
			const fetchFn = options.fetchFn ?? fetch;
			try {
				const { session, baseUrl } = await resolveSession(fetchFn);
				const normalizedActiveBaseUrl = normalizeShowrunnerBaseUrl(baseUrl);
				let currentSession = session;
				for (const id of pollCandidateIds) {
					const rec = stored[id];
					if (!rec?.playlistId) continue;
					const normalizedRecBaseUrl = normalizeShowrunnerBaseUrl(rec.showrunnerBaseUrl);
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
					try {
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
						if (!data.success) continue;
						if (rec.error?.startsWith(SHOWRUNNER_SESSION_MISMATCH_CODE)) {
							rec.error = null;
						}
						rec.hlsStatus = data.hlsStatus ?? rec.hlsStatus;
						if (data.job) {
							if (typeof data.job.percent === 'number') rec.hlsPercent = data.job.percent;
							if (data.job.stageLabel) rec.hlsStageLabel = data.job.stageLabel;
							if (data.job.etaLabel) rec.hlsEtaLabel = data.job.etaLabel;
						}
						// Showrunner transcode-callback leaves showWheelHlsStatus='pending' on durable
						// creators/ keys when encoding fails while marking transcode_jobs.status='failed'.
						const hlsTerminallyFailed =
							rec.hlsStatus === 'failed' ||
							rec.hlsStatus === 'needs_reupload' ||
							(data.job?.status === 'failed' && rec.hlsStatus !== 'ready');
						const readinessBlocked =
							rec.hlsStatus === 'ready' && data.publicationReadiness?.ready === false;
						if (hlsTerminallyFailed) {
							const reason =
								data.job?.errorMessage?.trim() ||
								data.job?.error?.trim() ||
								(rec.hlsStatus === 'needs_reupload'
									? 'HLS source mezzanine requires re-upload.'
									: 'HLS transcode failed on Showrunner encoder.');
							rec.phase = 'failed';
							rec.hlsStatus = rec.hlsStatus === 'needs_reupload' ? 'needs_reupload' : 'failed';
							if (rec.channelAttachStatus === 'deferred_pending_hls') {
								rec.channelAttachStatus = 'failed';
							}
							rec.error = reason;
							rec.message = reason;
						} else if (readinessBlocked) {
							const reasons = data.publicationReadiness?.reasons?.length
								? ` (${data.publicationReadiness.reasons.join(', ')})`
								: '';
							rec.message = `${data.publicationReadiness?.message || 'Finalizing HLS stream package…'}${reasons}`;
						} else if (rec.hlsStatus === 'ready') {
							rec.hlsPercent = 100;
							if (rec.channelAttachStatus === 'deferred_pending_hls' && rec.channelId) {
								rec.updatedAt = new Date().toISOString();
								await this.persistRecord(outDir, rec);
								try {
									const attached = await this.attachChannel({
										outDir,
										compId: id,
										channelId: rec.channelId,
										channelName: rec.channelName,
										fetchFn
									});
									stored[id] = attached;
									continue;
								} catch (attachErr) {
									logger.warn('showrunner_wheel_auto_attach_failed', {
										compId: id,
										playlistId: rec.playlistId,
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
							} else if (rec.channelAttachStatus === 'published') {
								rec.phase = 'published_to_broadcaster';
								rec.percent = 100;
								rec.message = `HLS ready & live on ${rec.channelName || 'broadcaster channel'}.`;
							} else if (rec.phase === 'encoding_hls') {
								rec.phase = 'ready_for_broadcast';
								rec.percent = 100;
								rec.message = 'HLS encoding complete. Ready to attach to a broadcast channel.';
							}
							rec.completedAt = rec.completedAt ?? new Date().toISOString();
						}
						rec.updatedAt = new Date().toISOString();
						await this.persistRecord(outDir, rec);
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
		const rec = this.activeJobs.get(this.jobKey(params.outDir, params.compId)) ?? stored[params.compId];
		if (!rec?.playlistId) {
			throw new Error('Register and upload this compilation wheel before attaching a channel.');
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
		let session = initialSession;
		const callAddToChannel = async () => {
			let refreshedOn401 = false;
			const attachUrl = `${baseUrl}/api/showrunner/playlists/add-to-channel`;
			const res = await withRetry(
				async () => {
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
					if (!response.ok) {
						const info = classifyHttpStatus(
							response.status,
							response.headers.get('retry-after'),
							attachUrl
						);
						if (info.disposition === 'transient') {
							await response.body?.cancel().catch(() => undefined);
							throw new ClassifiedError(info);
						}
					}
					return response;
				},
				{ maxAttempts: 3, baseDelayMs: 800, maxDelayMs: 8_000 }
			);
			const body = (await res.json().catch(() => ({}))) as {
				success?: boolean;
				status?: string;
				code?: string;
				deferred?: boolean;
				error?: string;
				message?: string;
				data?: { broadcast?: { broadcastDid?: string; id?: string } };
			};
			return { res, body };
		};

		let { res, body } = await callAddToChannel();
		let alreadyPublishedOnChannel = false;

		// Recover from a stuck non-published intent OR confirm already-published state on 409 CHANNEL_ATTACHED
		if (res.status === 409 && body.code === 'CHANNEL_ATTACHED' && rec.hlsStatus === 'ready') {
			try {
				const airRes = await fetchFn(
					`${baseUrl}/api/showrunner/playlists/${encodeURIComponent(rec.playlistId)}/airings`,
					{
						headers: buildDesktopAuthHeaders(session),
						redirect: 'error',
						signal: AbortSignal.timeout(15_000)
					}
				);
				session = absorbDesktopSetCookieRotation(airRes, session);
				const airBody = (await airRes.json().catch(() => ({}))) as {
					data?: {
						summary?: {
							publicationState?: string;
							channelIds?: string[];
							channels?: Array<{ channelId?: string; id?: string }>;
						};
						broadcasts?: Array<{ channelId?: string }>;
						records?: Array<{ channelId?: string }>;
					};
				};
				const pubState = airBody.data?.summary?.publicationState ?? '';
				const mentionedChannelIds = new Set<string>([
					...(airBody.data?.summary?.channelIds ?? []),
					...(airBody.data?.summary?.channels ?? [])
						.map((c) => c.channelId ?? c.id ?? '')
						.filter(Boolean),
					...(airBody.data?.broadcasts ?? []).map((b) => b.channelId ?? '').filter(Boolean),
					...(airBody.data?.records ?? []).map((r) => r.channelId ?? '').filter(Boolean)
				]);
				const matchesTargetChannel =
					mentionedChannelIds.size > 0
						? mentionedChannelIds.has(params.channelId)
						: !rec.channelId || rec.channelId === params.channelId;
				if (pubState === 'not-channel-published') {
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
				} else if (
					(pubState.startsWith('published') || pubState === 'aired') &&
					matchesTargetChannel
				) {
					alreadyPublishedOnChannel = true;
				}
			} catch {
				// Fall through to standard error handling
			}
		}

		// Showrunner returns HTTP 409 with `deferred: true` while HLS is still encoding.
		// Treat that as a valid queued attachment and start the autonomous HLS watcher.
		if (body.deferred === true) {
			rec.channelId = params.channelId;
			rec.channelName = params.channelName ?? rec.channelName ?? params.channelId;
			rec.channelAttachStatus = 'deferred_pending_hls';
			rec.phase = 'encoding_hls';
			rec.error = null;
			rec.message = `Queued for ${rec.channelName} — auto-publishes when HLS encoding finishes.`;
			rec.updatedAt = new Date().toISOString();
			await this.persistRecord(params.outDir, rec);
			this.ensureHlsWatcher(params.outDir, fetchFn);
			return structuredClone(rec);
		}

		if (!alreadyPublishedOnChannel && (!res.ok || body.success === false)) {
			if (res.status === 401) {
				markDesktopSessionNeedsReconnect(session.email, session.plane);
			}
			rec.channelAttachStatus = 'failed';
			rec.error = body.error || body.message || `add-to-channel HTTP ${res.status}`;
			if (rec.phase === 'encoding_hls' && rec.hlsStatus === 'ready') {
				rec.phase = 'ready_for_broadcast';
				rec.message = `HLS ready, but channel attach failed: ${rec.error}`;
			}
			rec.updatedAt = new Date().toISOString();
			await this.persistRecord(params.outDir, rec);
			throw Object.assign(new Error(rec.error), {
				status: res.status,
				code: body.code || (res.status === 401 ? 'showrunner_auth_required' : 'attach_channel_failed'),
				...(res.status === 401 ? { needsReconnect: true } : {})
			});
		}
		rec.channelId = params.channelId;
		rec.channelName = params.channelName ?? rec.channelName ?? params.channelId;
		rec.error = null;
		const serverConfirmedPublished =
			body.deferred === false || Boolean(body.data?.broadcast?.broadcastDid || body.data?.broadcast?.id);
		if (
			!alreadyPublishedOnChannel &&
			!serverConfirmedPublished &&
			(body.status === 'pending' || rec.hlsStatus !== 'ready')
		) {
			rec.channelAttachStatus = 'deferred_pending_hls';
			rec.phase = 'encoding_hls';
			rec.message = `Queued for ${rec.channelName} — auto-publishes when HLS encoding finishes.`;
			this.ensureHlsWatcher(params.outDir, fetchFn);
		} else {
			const broadcastDid = body.data?.broadcast?.broadcastDid || body.data?.broadcast?.id || null;
			rec.channelAttachStatus = 'published';
			rec.phase = 'published_to_broadcaster';
			rec.percent = 100;
			rec.completedAt = rec.completedAt ?? new Date().toISOString();
			rec.message = broadcastDid
				? `Live on ${rec.channelName} (${broadcastDid}) and ready to schedule.`
				: `Published to ${rec.channelName} and available to the broadcaster.`;
		}
		rec.updatedAt = new Date().toISOString();
		await this.persistRecord(params.outDir, rec);
		if (rec.phase === 'published_to_broadcaster' && rec.hlsStatus === 'ready') {
			const policy = readDiskHygienePolicy(resolveDesktopIntakeRoot());
			if (policy.autoDeletePublishedWheels) {
				// Wheel is verified live on the channel with HLS ready and permanent R2 bytes;
				// archive to configured published_archive storage (e.g. Synology NAS) and reclaim
				// local SSD MP4s asynchronously without blocking the HTTP response.
				void archiveAndPrunePublishedWheelAsync(params.outDir, params.compId).catch(() => {
					// Non-fatal: periodic disk hygiene sweep will retry
				});
			}
		}
		return structuredClone(rec);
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
		const prior = readBroadcastStateFile(params.outDir)[params.compId];
		const normalizedResolvedBaseUrl = normalizeShowrunnerBaseUrl(resolved.baseUrl);
		const sameTenantPrior =
			Boolean(prior) &&
			normalizeShowrunnerBaseUrl(prior?.showrunnerBaseUrl) === normalizedResolvedBaseUrl;
		const canReusePlaylist = Boolean(
			sameTenantPrior &&
				prior?.playlistId &&
				prior.planDigest === params.planDigest &&
				prior.title === params.title
		);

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

		this.activeJobs.set(jobKey, record);
		await this.persistRecord(params.outDir, record);

		void this.runPublishPipeline(record, params, resolved, fetchFn);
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

		const pinnedBaseUrl = normalizeShowrunnerBaseUrl(record.showrunnerBaseUrl ?? baseUrl);
		const assertPinnedTenant = (
			candidate: StoredDesktopShowrunnerSession | null | undefined,
			action: string
		) => {
			const candidateBaseUrl = normalizeShowrunnerBaseUrl(candidate?.showrunnerBaseUrl);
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
			if (storedSession) {
				assertPinnedTenant(storedSession, 'refresh_session_stored');
			}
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
					reasons?: string[];
					data?: { id?: string; playlistDid?: string; did?: string };
					playlist?: { id?: string; playlistDid?: string; did?: string };
					id?: string;
					error?: string;
					registrationWarning?: { reason?: string; message?: string };
					requestId?: string;
				} = {};
				let refreshedCreateOn401 = false;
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
					created = (await createRes.json().catch(() => ({}))) as typeof created;
					if (createRes.ok && created.success !== false) break;
					// Never retry POST if the server already persisted a draft/pending_approval row
					// (e.g. musicvideoshow-ai returning `data.id` on Registry failure), or we would
					// create duplicate playlists on every retry.
					const persistedRowId = created.data?.id ?? created.playlist?.id ?? created.id ?? null;
					if (persistedRowId) break;
					if (createRes.status === 401 && !refreshedCreateOn401 && attempt < 3) {
						refreshedCreateOn401 = true;
						const ref = await refreshSession(true);
						if (!ref.ok) break;
						continue;
					}
					const isTransientCreate =
						createRes.status === 429 ||
						createRes.status === 502 ||
						createRes.status === 503 ||
						createRes.status === 504 ||
						(createRes.status >= 500 && created.retryable !== false) ||
						created.retryable === true;
					if (isTransientCreate && attempt < 3) {
						const delayMs = retryDelayFromResponseMs(createRes, attempt * 2000);
						await new Promise((r) => setTimeout(r, delayMs));
						continue;
					}
					break;
				}
				if (!createRes || !createRes.ok || created.success === false) {
					if (createRes?.status === 401) {
						markDesktopSessionNeedsReconnect(session.email, session.plane);
					}
					const persistedRowId = created.data?.id ?? created.playlist?.id ?? created.id ?? null;
					const persistedDid =
						created.data?.playlistDid ??
						created.data?.did ??
						created.playlist?.playlistDid ??
						created.playlist?.did ??
						(persistedRowId?.startsWith('did:') ? persistedRowId : null);
					if (persistedRowId) {
						await touch({ playlistId: persistedRowId, playlistDid: persistedDid });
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
						`${created.error || `Showrunner playlist registration failed (HTTP ${createRes?.status ?? 'network'}).`}${codeDetail}${reasonsDetail}${warnDetail}${reqDetail}`
					);
				}
				const pl = created.data ?? created.playlist ?? created;
				const playlistId = pl?.id ?? null;
				if (!playlistId) {
					throw new Error('Showrunner created playlist but returned no playlist ID.');
				}
				const playlistDid =
					(pl as { playlistDid?: string; did?: string }).playlistDid ??
					(pl as { did?: string }).did ??
					(playlistId.startsWith('did:') ? playlistId : null);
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

			// ── Stage 3: Upload mastered wheel via @nexartis/ric-sdk UploadPipeline ──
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
			const finalizeState: { pollUrl: string | null; storageKey: string | null } = {
				pollUrl: null,
				storageKey: null
			};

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
				let urlPath = urlStr;
				try {
					urlPath = new URL(urlStr).pathname;
				} catch {
					// keep raw string
				}
				const isFinalizeCreate = urlPath === '/api/upload/finalize';
				const pipelineHandlesRetries =
					urlPath === '/api/upload/chunk' ||
					urlPath === '/api/upload/check-duplicate' ||
					urlPath === '/api/upload/finalize/status';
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
				if (res.ok && (urlPath === '/api/upload/init' || isFinalizeCreate)) {
					try {
						const peek = (await res.clone().json()) as {
							data?: {
								storageKey?: string;
								finalizeJobId?: string;
								pollPath?: string;
								jobId?: string;
								pollUrl?: string;
								status?: string;
							};
						};
						if (peek?.data?.storageKey) {
							finalizeState.storageKey = peek.data.storageKey;
						}
						if (isFinalizeCreate && peek?.data) {
							const rawPoll =
								peek.data.pollPath?.trim() ||
								peek.data.pollUrl?.trim() ||
								(peek.data.finalizeJobId?.trim()
									? `/api/upload/finalize/status?jobId=${encodeURIComponent(peek.data.finalizeJobId.trim())}`
									: peek.data.jobId?.trim()
										? `/api/upload/finalize/status?jobId=${encodeURIComponent(peek.data.jobId.trim())}`
										: '');
							if (rawPoll) {
								finalizeState.pollUrl = rawPoll;
							}
						}
					} catch {
						// Non-JSON or already consumed
					}
				}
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

			const blob = await openAsBlob(params.masterPath, { type: 'video/mp4' });
			const file = new File([blob], fileName, { type: 'video/mp4' });
			const handle = pipeline.start(file, {
				title: params.title,
				filename: fileName,
				mimeType: 'video/mp4',
				fileSize: file.size,
				...(durationSeconds && durationSeconds > 0 ? { durationSeconds } : {}),
				...(thumbnailBase64 ? { thumbnailBase64 } : {})
			});
			const uploaded = await handle.complete;
			let uploadedContentDid = uploaded.contentDid?.trim() || '';
			let uploadedStorageKey = uploaded.storageKey?.trim() || finalizeState.storageKey || '';
			if (!uploadedContentDid || !uploadedStorageKey) {
				// Large (>1 GB) uploads return HTTP 202 async finalize from RIC Gateway while R2
				// checksum verification & draft creation finish in the background (~15–45s).
				// Poll the finalize job status endpoint (when provided) and check-duplicate with
				// the canonical SHA-256 until the draft DID & storageKey materialize.
				await touch({
					phase: 'uploading_wheel',
					percent: 80,
					message: 'Verifying uploaded broadcast wheel checksum on RIC Gateway…'
				});
				const gatewayOrigin = new URL(gatewayUrl).origin;
				const deadline = Date.now() + 5 * 60_000;
				while ((!uploadedContentDid || !uploadedStorageKey) && Date.now() < deadline) {
					await refreshSession(false);
					const pollUrl = finalizeState.pollUrl;
					if (pollUrl) {
						try {
							const pollParsed = new URL(pollUrl, gatewayUrl);
							if (pollParsed.origin !== gatewayOrigin) {
								throw new RicHttpError(
									'RIC Gateway async finalize returned a cross-origin poll URL; refusing to forward credentials.',
									502,
									{ code: 'ASYNC_FINALIZE_INVALID_POLL_URL' }
								);
							}
							const pollRes = await gatewayFetch(pollParsed.href, {
								method: 'GET',
								signal: AbortSignal.timeout(15_000)
							});
							const pollJson = (await pollRes.json().catch(() => ({}))) as {
								data?: {
									status?: string;
									error?: string;
									contentDid?: string;
									draftId?: string;
									storageKey?: string;
									result?: { contentDid?: string; draftId?: string; storageKey?: string };
								};
							};
							const pd = pollJson.data;
							if (pd?.status === 'failed') {
								const detail = pd.error?.trim();
								throw new RicHttpError(
									detail
										? `RIC Gateway async finalize failed: ${detail}`
										: 'RIC Gateway async finalize failed.',
									500,
									{ code: 'ASYNC_FINALIZE_FAILED' }
								);
							}
							const candDid =
								pd?.contentDid || pd?.draftId || pd?.result?.contentDid || pd?.result?.draftId || '';
							const candKey = pd?.storageKey || pd?.result?.storageKey || '';
							if (candDid.trim()) uploadedContentDid = candDid.trim();
							if (candKey.trim()) uploadedStorageKey = candKey.trim();
							if (uploadedContentDid && uploadedStorageKey) break;
						} catch (pollErr) {
							if (
								pollErr instanceof RicHttpError &&
								(pollErr.code === 'ASYNC_FINALIZE_FAILED' ||
									pollErr.code === 'ASYNC_FINALIZE_INVALID_POLL_URL')
							) {
								throw pollErr;
							}
							// Transient poll timeout or network hiccup — fall through to check-duplicate & retry
						}
					}
					try {
						const dupRes = await gatewayFetch(`${gatewayUrl}/api/upload/check-duplicate`, {
							method: 'POST',
							headers: { 'content-type': 'application/json' },
							body: JSON.stringify({
								fileHash: params.masterSha256,
								fileName,
								fileSize: file.size
							}),
							signal: AbortSignal.timeout(15_000)
						});
						const dupJson = (await dupRes.json().catch(() => ({}))) as {
							data?: {
								isDuplicate?: boolean;
								existingContentDid?: string;
								existingStorageKey?: string;
								existingFiles?: string[];
							};
							isDuplicate?: boolean;
							existingContentDid?: string;
							existingStorageKey?: string;
							existingFiles?: string[];
						};
						const dup = dupJson.data ?? dupJson;
						uploadedContentDid = uploadedContentDid || dup.existingContentDid?.trim() || '';
						uploadedStorageKey =
							uploadedStorageKey || dup.existingStorageKey?.trim() || dup.existingFiles?.[0]?.trim() || '';
						if (uploadedContentDid && uploadedStorageKey) break;
					} catch {
						// Retry on next tick until deadline
					}
					await new Promise((r) => setTimeout(r, 3_000));
				}
			}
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
				fileHash: uploaded.fileHash || params.masterSha256,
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
					if (!response.ok) {
						const info = classifyHttpStatus(
							response.status,
							response.headers.get('retry-after'),
							linkUrl
						);
						if (info.disposition === 'transient') {
							await response.body?.cancel().catch(() => undefined);
							throw new ClassifiedError(info);
						}
					}
					return response;
				},
				{ maxAttempts: 3, baseDelayMs: 800, maxDelayMs: 8_000 }
			);
			const linked = (await linkRes.json().catch(() => ({}))) as {
				success?: boolean;
				showWheelHlsStatus?: string;
				hlsStatus?: string;
				error?: string;
			};
			if (!linkRes.ok || linked.success === false) {
				if (linkRes.status === 401) {
					markDesktopSessionNeedsReconnect(session.email, session.plane);
				}
				throw new Error(linked.error || `Wheel link failed (HTTP ${linkRes.status}).`);
			}

			const linkedHlsStatus = linked.showWheelHlsStatus ?? linked.hlsStatus ?? 'pending';
			const linkReadyWithoutAttach =
				linkedHlsStatus === 'ready' && params.publishToBroadcaster === false;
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
			if (linkedHlsStatus !== 'ready') {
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
				if (targetChannelId) {
					await touch({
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
				} else if (linkedHlsStatus === 'ready') {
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
			await touch({
				phase: 'failed',
				error: msg,
				message: `Broadcast publish failed: ${msg}`
			});
		} finally {
			this.activeJobs.delete(this.jobKey(params.outDir, params.compId));
		}
	}
}

let singleton: ShowrunnerWheelPublishManager | null = null;

export function getShowrunnerWheelPublishManager(): ShowrunnerWheelPublishManager {
	if (!singleton) singleton = new ShowrunnerWheelPublishManager();
	return singleton;
}
