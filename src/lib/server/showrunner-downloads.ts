// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Durable, observable Showrunner video download manager for local desktop
// workstations. Streams authenticated media directly from the connected
// Showrunner to atomic `.part` files, computes SHA-256 custody digests on the
// fly, persists queue history across restarts, and exposes real-time progress.

import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import {
	createReadStream,
	createWriteStream,
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { extractSocialHandles } from '../../../packages/signal-core/src/index';
import {
	absorbDesktopSetCookieRotation,
	ensureFreshDesktopSession,
	refreshDesktopShowrunnerTokens,
	resolveConfiguredSources,
	resolveDesktopIntakeRoot,
	type ContentSourceType
} from './local-showrunner-session';
import { resolveLocalShowrunnerSession } from './showrunner-live';
import { PLANE_HOSTS } from './studio-env';

export type DownloadJobStatus =
	| 'queued'
	| 'downloading'
	| 'verifying'
	| 'completed'
	| 'failed'
	| 'cancelled';

export interface ShowrunnerDownloadJob {
	id: string;
	contentDid: string;
	mediaDid: string;
	title: string;
	creatorName: string;
	creatorEmail: string;
	creatorDid?: string;
	description?: string;
	genre: string;
	showrunnerBaseUrl: string;
	showrunnerName: string;
	sourceType?: ContentSourceType;
	kind: 'original' | 'branded';
	status: DownloadJobStatus;
	bytesDownloaded: number;
	totalBytes: number | null;
	percent: number;
	speedBytesPerSec: number;
	etaSeconds: number | null;
	sha256: string | null;
	fileName: string | null;
	localPath: string | null;
	errorCode: string | null;
	errorMessage: string | null;
	createdAt: string;
	startedAt: string | null;
	completedAt: string | null;
	updatedAt: string;
}

export interface DownloadQueueSummary {
	total: number;
	activeCount: number;
	queuedCount: number;
	completedCount: number;
	failedCount: number;
	cancelledCount: number;
	bytesDownloaded: number;
	totalBytes: number;
	overallPercent: number | null;
	aggregateSpeedBytesPerSec: number;
	etaSeconds: number | null;
}

export interface DownloadSnapshot {
	intakeDir: string;
	summary: DownloadQueueSummary;
	jobs: ShowrunnerDownloadJob[];
}

export interface EnqueueDownloadInput {
	contentDid: string;
	mediaDid?: string;
	title: string;
	creatorName?: string;
	creatorEmail?: string;
	creatorDid?: string;
	description?: string;
	genre?: string;
	sourceType?: ContentSourceType;
	sourceBaseUrl?: string;
	sourceName?: string;
	kind?: 'original' | 'branded';
}

export interface DownloadManagerOptions {
	intakeRoot?: string;
	maxConcurrent?: number;
	sessionPath?: string;
	fetchFn?: typeof fetch;
}

interface JournalFile {
	schemaVersion: 1;
	jobs: ShowrunnerDownloadJob[];
}

function sanitizeSegment(value: string, fallback: string): string {
	const withoutControls = [...value]
		.map((ch) => ((ch.codePointAt(0) ?? 0) < 0x20 || ch.codePointAt(0) === 0x7f ? '_' : ch))
		.join('');
	const cleaned = withoutControls
		.replace(/[<>:"/\\|?*]/gu, '_')
		.replace(/\s+/gu, ' ')
		.trim()
		.slice(0, 120);
	return cleaned || fallback;
}

function didSlug(did: string): string {
	return did.replace(/[^a-zA-Z0-9._-]/gu, '_').slice(0, 96);
}

function hostSlug(baseUrl: string): string {
	try {
		return sanitizeSegment(new URL(baseUrl).host.toLowerCase(), 'showrunner');
	} catch {
		return 'showrunner';
	}
}

function parseContentDispositionFilename(header: string | null): string | null {
	if (!header) return null;
	const starMatch = /filename\*\s*=\s*UTF-8''([^;]+)/iu.exec(header);
	if (starMatch?.[1]) {
		try {
			return decodeURIComponent(starMatch[1].trim());
		} catch {
			return starMatch[1].trim();
		}
	}
	const basicMatch = /filename\s*=\s*"?([^";]+)"?/iu.exec(header);
	return basicMatch?.[1]?.trim() || null;
}

const SAFE_VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv']);

function inferExtension(fileName: string | null, contentType: string | null): string {
	if (fileName) {
		const ext = extname(fileName).toLowerCase();
		if (SAFE_VIDEO_EXTENSIONS.has(ext)) return ext;
	}
	const type = (contentType ?? '').toLowerCase();
	if (type.includes('quicktime')) return '.mov';
	if (type.includes('webm')) return '.webm';
	if (type.includes('x-matroska')) return '.mkv';
	return '.mp4';
}

function isDisallowedRedirectHost(hostname: string): boolean {
	const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
	if (!h || h === 'localhost' || h === '::1' || h.endsWith('.local')) return true;
	if (/^127\./.test(h) || /^10\./.test(h) || /^169\.254\./.test(h) || /^0\./.test(h)) return true;
	if (/^192\.168\./.test(h)) return true;
	if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
	if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)) return true;
	if (/^(fc|fd|fe[89ab])[0-9a-f]{2}:/i.test(h)) return true;
	return false;
}

async function hashFileSha256(filePath: string): Promise<string> {
	return new Promise((resolveHash, rejectHash) => {
		const hash = createHash('sha256');
		const stream = createReadStream(filePath);
		stream.on('data', (chunk) => hash.update(chunk));
		stream.on('end', () => resolveHash(hash.digest('hex')));
		stream.on('error', rejectHash);
	});
}

function todayFolder(): string {
	return new Date().toISOString().slice(0, 10);
}

export class ShowrunnerDownloadManager {
	private readonly intakeRoot: string;
	private readonly journalPath: string;
	private readonly maxConcurrent: number;
	private readonly sessionPath?: string;
	private readonly fetchFn: typeof fetch;
	private jobs: ShowrunnerDownloadJob[] = [];
	private readonly activeControllers = new Map<string, AbortController>();
	private readonly runningIds = new Set<string>();
	private readonly completionListeners = new Set<(job: ShowrunnerDownloadJob) => void>();
	private lastJournalWriteMs = 0;

	onJobCompleted(listener: (job: ShowrunnerDownloadJob) => void): () => void {
		this.completionListeners.add(listener);
		return () => {
			this.completionListeners.delete(listener);
		};
	}

	private notifyCompleted(job: ShowrunnerDownloadJob): void {
		for (const listener of this.completionListeners) {
			try {
				listener(job);
			} catch {
				// Listener failure never affects download durability
			}
		}
	}

	constructor(options: DownloadManagerOptions = {}) {
		this.intakeRoot = resolve(options.intakeRoot ?? resolveDesktopIntakeRoot());
		this.journalPath = join(this.intakeRoot, 'downloads-journal.json');
		this.maxConcurrent = Math.max(1, Math.min(4, options.maxConcurrent ?? 2));
		this.sessionPath = options.sessionPath;
		this.fetchFn = options.fetchFn ?? fetch;
		this.loadJournal();
	}

	private loadJournal(): void {
		if (!existsSync(this.journalPath)) return;
		try {
			const parsed = JSON.parse(readFileSync(this.journalPath, 'utf8')) as Partial<JournalFile>;
			if (!Array.isArray(parsed.jobs)) return;
			const now = new Date().toISOString();
			let changed = false;
			this.jobs = parsed.jobs.map((job) => {
				if (job.status === 'downloading' || job.status === 'verifying' || job.status === 'queued') {
					changed = true;
					return {
						...job,
						status: 'failed',
						speedBytesPerSec: 0,
						etaSeconds: null,
						errorCode: 'interrupted_by_restart',
						errorMessage: 'Download was interrupted when Media Studio restarted. Click Retry to resume.',
						updatedAt: now
					};
				}
				return job;
			});
			if (changed) this.persistJournal(true);
			if (this.deduplicateJobs()) this.persistJournal(true);
		} catch {
			this.jobs = [];
		}
	}

	/**
	 * Keep the download queue clean across restarts and retries:
	 * - Prune any failed/cancelled row whose contentDid+kind already has a completed
	 *   (present on disk), downloading, verifying, or queued job.
	 * - Collapse duplicate failed/cancelled rows for the same contentDid+kind to the
	 *   single newest entry so Reconnect/Retry never downloads the same video twice.
	 */
	private deduplicateJobs(): boolean {
		const activeOrDoneKeys = new Set<string>();
		for (const job of this.jobs) {
			const key = `${job.contentDid}::${job.kind}`;
			if (
				job.status === 'queued' ||
				job.status === 'downloading' ||
				job.status === 'verifying' ||
				(job.status === 'completed' && job.localPath && existsSync(job.localPath))
			) {
				activeOrDoneKeys.add(key);
			}
		}
		const seenTerminalKeys = new Set<string>();
		const next: ShowrunnerDownloadJob[] = [];
		for (const job of this.jobs) {
			const key = `${job.contentDid}::${job.kind}`;
			if (job.status === 'failed' || job.status === 'cancelled') {
				if (activeOrDoneKeys.has(key) || seenTerminalKeys.has(key)) {
					continue;
				}
				seenTerminalKeys.add(key);
			}
			next.push(job);
		}
		if (next.length === this.jobs.length) return false;
		this.jobs = next;
		return true;
	}

	private persistJournal(force = false): void {
		const now = Date.now();
		if (!force && now - this.lastJournalWriteMs < 1500) return;
		this.lastJournalWriteMs = now;
		try {
			mkdirSync(this.intakeRoot, { recursive: true, mode: 0o700 });
			const tmp = `${this.journalPath}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`;
			const payload: JournalFile = {
				schemaVersion: 1,
				jobs: this.jobs.slice(0, 250)
			};
			writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
			renameSync(tmp, this.journalPath);
		} catch {
			// Persistence failures must not crash active transfers.
		}
	}

	getSnapshot(): DownloadSnapshot {
		let activeCount = 0;
		let queuedCount = 0;
		let completedCount = 0;
		let failedCount = 0;
		let cancelledCount = 0;
		let bytesDownloaded = 0;
		let totalBytes = 0;
		let aggregateSpeedBytesPerSec = 0;
		let remainingBytes = 0;
		let hasKnownTotals = false;

		for (const job of this.jobs) {
			if (job.status === 'downloading' || job.status === 'verifying') {
				activeCount += 1;
				aggregateSpeedBytesPerSec += job.speedBytesPerSec;
			} else if (job.status === 'queued') {
				queuedCount += 1;
			} else if (job.status === 'completed') {
				completedCount += 1;
			} else if (job.status === 'failed') {
				failedCount += 1;
			} else if (job.status === 'cancelled') {
				cancelledCount += 1;
			}

			if (
				job.status === 'downloading' ||
				job.status === 'verifying' ||
				job.status === 'queued' ||
				job.status === 'completed'
			) {
				bytesDownloaded += job.bytesDownloaded;
				if (typeof job.totalBytes === 'number' && job.totalBytes > 0) {
					hasKnownTotals = true;
					totalBytes += job.totalBytes;
					if (job.status !== 'completed') {
						remainingBytes += Math.max(0, job.totalBytes - job.bytesDownloaded);
					}
				}
			}
		}

		const overallPercent =
			hasKnownTotals && totalBytes > 0
				? Math.min(100, Math.round((bytesDownloaded / totalBytes) * 1000) / 10)
				: activeCount === 0 && queuedCount === 0 && completedCount > 0
					? 100
					: null;

		const etaSeconds =
			aggregateSpeedBytesPerSec > 0 && remainingBytes > 0
				? Math.ceil(remainingBytes / aggregateSpeedBytesPerSec)
				: null;

		return {
			intakeDir: this.intakeRoot,
			summary: {
				total: this.jobs.length,
				activeCount,
				queuedCount,
				completedCount,
				failedCount,
				cancelledCount,
				bytesDownloaded,
				totalBytes,
				overallPercent,
				aggregateSpeedBytesPerSec,
				etaSeconds
			},
			jobs: this.jobs.map((job) => ({ ...job }))
		};
	}

	enqueue(items: EnqueueDownloadInput[]): {
		ok: boolean;
		added: number;
		skipped: number;
		code?: string;
		message?: string;
		snapshot: DownloadSnapshot;
	} {
		const session = resolveLocalShowrunnerSession(undefined, this.sessionPath);
		if (!session.ok) {
			return {
				ok: false,
				added: 0,
				skipped: items.length,
				code: session.code,
				message: session.message,
				snapshot: this.getSnapshot()
			};
		}

		const showrunnerName =
			('storedSession' in session && session.storedSession?.showrunnerName) ||
			hostSlug(session.baseUrl);
		const now = new Date().toISOString();
		let added = 0;
		let skipped = 0;

		for (const item of items) {
			const contentDid = item.contentDid?.trim();
			if (!contentDid) {
				skipped += 1;
				continue;
			}
			const kind = item.kind === 'branded' ? 'branded' : 'original';
			const existing = this.jobs.find(
				(job) =>
					job.contentDid === contentDid &&
					job.kind === kind &&
					(job.status === 'queued' ||
						job.status === 'downloading' ||
						job.status === 'verifying' ||
						(job.status === 'completed' && job.localPath && existsSync(job.localPath)))
			);
			if (existing) {
				skipped += 1;
				continue;
			}

			const itemBaseUrl = item.sourceBaseUrl?.trim().replace(/\/+$/u, '') || session.baseUrl;
			const itemSourceName = item.sourceName?.trim() || showrunnerName;
			const itemSourceType: ContentSourceType =
				item.sourceType === 'ocmeco' ? 'ocmeco' : 'showrunner';

			const job: ShowrunnerDownloadJob = {
				id: `dl-${randomUUID().slice(0, 12)}`,
				contentDid,
				mediaDid: item.mediaDid?.trim() || contentDid.replace(':content:', ':media:'),
				title: item.title?.trim() || contentDid,
				creatorName: item.creatorName?.trim() || 'Unknown creator',
				creatorEmail: item.creatorEmail?.trim() || '',
				creatorDid: item.creatorDid?.trim() || '',
				description: item.description?.trim().slice(0, 4000) || '',
				genre: item.genre?.trim() || '',
				showrunnerBaseUrl: itemBaseUrl,
				showrunnerName: itemSourceName,
				sourceType: itemSourceType,
				kind,
				status: 'queued',
				bytesDownloaded: 0,
				totalBytes: null,
				percent: 0,
				speedBytesPerSec: 0,
				etaSeconds: null,
				sha256: null,
				fileName: null,
				localPath: null,
				errorCode: null,
				errorMessage: null,
				createdAt: now,
				startedAt: null,
				completedAt: null,
				updatedAt: now
			};
			this.jobs.unshift(job);
			added += 1;
		}

		this.persistJournal(true);
		this.pumpQueue();

		return {
			ok: true,
			added,
			skipped,
			snapshot: this.getSnapshot()
		};
	}

	retry(id?: string): DownloadSnapshot {
		this.deduplicateJobs();
		const now = new Date().toISOString();
		for (const job of this.jobs) {
			if (id && job.id !== id) continue;
			if (job.status === 'failed' || job.status === 'cancelled') {
				job.status = 'queued';
				job.bytesDownloaded = 0;
				job.percent = 0;
				job.speedBytesPerSec = 0;
				job.etaSeconds = null;
				job.errorCode = null;
				job.errorMessage = null;
				job.completedAt = null;
				job.updatedAt = now;
			}
		}
		this.persistJournal(true);
		this.pumpQueue();
		return this.getSnapshot();
	}

	retryAuthFailed(): number {
		this.deduplicateJobs();
		const recoverable = new Set([
			'showrunner_auth_required',
			'interrupted_by_restart',
			'download_failed'
		]);
		const now = new Date().toISOString();
		let retried = 0;
		for (const job of this.jobs) {
			if (job.status === 'failed' && job.errorCode && recoverable.has(job.errorCode)) {
				job.status = 'queued';
				job.bytesDownloaded = 0;
				job.percent = 0;
				job.speedBytesPerSec = 0;
				job.etaSeconds = null;
				job.errorCode = null;
				job.errorMessage = null;
				job.completedAt = null;
				job.updatedAt = now;
				retried += 1;
			}
		}
		if (retried > 0) {
			this.persistJournal(true);
			this.pumpQueue();
		}
		return retried;
	}

	cancel(id?: string): DownloadSnapshot {
		const now = new Date().toISOString();
		for (const job of this.jobs) {
			if (id && job.id !== id) continue;
			if (job.status === 'queued') {
				job.status = 'cancelled';
				job.speedBytesPerSec = 0;
				job.etaSeconds = null;
				job.updatedAt = now;
			} else if (job.status === 'downloading' || job.status === 'verifying') {
				job.status = 'cancelled';
				job.speedBytesPerSec = 0;
				job.etaSeconds = null;
				job.updatedAt = now;
				this.activeControllers.get(job.id)?.abort();
			}
		}
		this.persistJournal(true);
		return this.getSnapshot();
	}

	clearFinished(): DownloadSnapshot {
		this.jobs = this.jobs.filter(
			(job) => job.status === 'queued' || job.status === 'downloading' || job.status === 'verifying'
		);
		this.persistJournal(true);
		return this.getSnapshot();
	}

	openFolder(targetPath?: string | null): { ok: boolean; path: string; message?: string } {
		mkdirSync(this.intakeRoot, { recursive: true });
		const canonicalRoot = realpathSync(this.intakeRoot);
		let openTarget = canonicalRoot;
		if (targetPath?.trim()) {
			const candidate = resolve(targetPath.trim());
			if (existsSync(candidate)) {
				try {
					const canonicalCandidate = realpathSync(candidate);
					const rel = relative(canonicalRoot, canonicalCandidate);
					const inside =
						rel === '' || (!rel.startsWith('..') && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
					if (inside) {
						const dir = statSync(canonicalCandidate).isDirectory()
							? canonicalCandidate
							: dirname(canonicalCandidate);
						if (!dir.toLowerCase().endsWith('.app')) {
							openTarget = dir;
						}
					}
				} catch {
					// Keep canonicalRoot on invalid symlink
				}
			}
		}
		try {
			const cmd =
				process.platform === 'darwin'
					? 'open'
					: process.platform === 'win32'
						? 'explorer'
						: 'xdg-open';
			const args = process.platform === 'darwin' ? ['-a', 'Finder', openTarget] : [openTarget];
			const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
			child.unref();
			return { ok: true, path: openTarget };
		} catch (error) {
			return {
				ok: false,
				path: openTarget,
				message: error instanceof Error ? error.message : 'Unable to open intake folder.'
			};
		}
	}

	private pumpQueue(): void {
		while (this.runningIds.size < this.maxConcurrent) {
			const next = [...this.jobs].reverse().find((job) => job.status === 'queued');
			if (!next) break;
			this.runningIds.add(next.id);
			void this.runJob(next).finally(() => {
				this.runningIds.delete(next.id);
				this.activeControllers.delete(next.id);
				this.pumpQueue();
			});
		}
	}

	private async runJob(job: ShowrunnerDownloadJob): Promise<void> {
		const controller = new AbortController();
		this.activeControllers.set(job.id, controller);

		job.status = 'downloading';
		job.startedAt = new Date().toISOString();
		job.updatedAt = job.startedAt;
		job.errorCode = null;
		job.errorMessage = null;
		this.persistJournal(true);

		let partPath: string | null = null;
		try {
			const session = resolveLocalShowrunnerSession(job.showrunnerBaseUrl, this.sessionPath);
			if (!session.ok) {
				throw Object.assign(new Error(session.message), { code: session.code });
			}

			let storedSession =
				'storedSession' in session && session.storedSession ? session.storedSession : null;
			if (storedSession) {
				const fresh = await ensureFreshDesktopSession({
					session: storedSession,
					sessionPath: this.sessionPath,
					fetchFn: this.fetchFn
				});
				if (fresh.ok) storedSession = fresh.session;
			}

			if (storedSession) {
				// F-03: Refuse arbitrary caller-supplied sourceBaseUrl values not configured on this session
				const allowedOrigins = new Set<string>();
				if (storedSession.showrunnerBaseUrl) {
					try {
						allowedOrigins.add(new URL(storedSession.showrunnerBaseUrl).origin);
					} catch {
						// ignore
					}
				}
				for (const src of resolveConfiguredSources(storedSession)) {
					try {
						allowedOrigins.add(new URL(src.baseUrl).origin);
					} catch {
						// ignore
					}
				}
				for (const plane of Object.values(PLANE_HOSTS)) {
					try {
						allowedOrigins.add(new URL(plane.ocmeco).origin);
					} catch {
						// ignore
					}
				}
				if (job.showrunnerBaseUrl) {
					let requestedOrigin = '';
					try {
						requestedOrigin = new URL(job.showrunnerBaseUrl).origin;
					} catch {
						requestedOrigin = '';
					}
					if (!requestedOrigin || !allowedOrigins.has(requestedOrigin)) {
						throw Object.assign(
							new Error('Download source origin is not in configured Showrunner sources.'),
							{ code: 'untrusted_download_source' }
						);
					}
				}
			}

			// F-03: Never send long-lived refresh_token on media downloads; use Bearer + access_token only
			const buildDownloadHeaders = (): Record<string, string> => {
				if (storedSession) {
					return {
						authorization: `Bearer ${storedSession.accessToken}`,
						cookie: `access_token=${storedSession.accessToken}`
					};
				}
				return { cookie: session.cookie };
			};

			const fetchFollowingSafeRedirects = async (
				initialUrl: string,
				initialHeaders: Record<string, string>
			): Promise<Response> => {
				let currentUrl = initialUrl;
				const initialOrigin = new URL(initialUrl).origin;
				let headers: Record<string, string> = { ...initialHeaders };
				for (let hop = 0; hop < 6; hop++) {
					const res = await this.fetchFn(currentUrl, {
						headers,
						redirect: 'manual',
						signal: controller.signal
					});
					const isSameOrigin = new URL(currentUrl).origin === initialOrigin;
					if (storedSession && isSameOrigin) {
						storedSession = absorbDesktopSetCookieRotation(res, storedSession, this.sessionPath);
					}
					if (res.status >= 300 && res.status < 400) {
						const loc = res.headers.get('location');
						if (!loc) return res;
						const nextUrl = new URL(loc, currentUrl);
						const crossesOrigin = nextUrl.origin !== initialOrigin;
						if (crossesOrigin) {
							if (
								(nextUrl.protocol !== 'https:' && nextUrl.protocol !== 'http:') ||
								isDisallowedRedirectHost(nextUrl.hostname)
							) {
								throw Object.assign(
									new Error(`Blocked unsafe cross-origin download redirect to ${nextUrl.hostname}.`),
									{ code: 'unsafe_download_redirect' }
								);
							}
							// Strip credentials before following any cross-origin CDN/R2/S3 presigned URL
							headers = {};
						}
						currentUrl = nextUrl.toString();
						continue;
					}
					return res;
				}
				throw Object.assign(new Error('Too many redirects during video download.'), {
					code: 'download_too_many_redirects'
				});
			};

			const fetchWithAuthRetry = async (targetUrl: string): Promise<Response> => {
				let res = await fetchFollowingSafeRedirects(targetUrl, buildDownloadHeaders());
				if ((res.status === 401 || res.status === 403) && storedSession) {
					const refreshed = await refreshDesktopShowrunnerTokens({
						session: storedSession,
						sessionPath: this.sessionPath,
						fetchFn: this.fetchFn
					});
					if (refreshed.ok) {
						storedSession = refreshed.session;
						res = await fetchFollowingSafeRedirects(targetUrl, buildDownloadHeaders());
					}
				}
				return res;
			};

			let response: Response;
			if (job.sourceType === 'ocmeco' && job.kind !== 'branded') {
				// Custody-compliant sanctioned download order for ocmeco.org items:
				// 1. Owner direct download (if signed-in producer is the creator)
				// 2. Site-distribution download via any connected Showrunner
				// 3. Public creator_showcase stream via RIC Gateway
				const candidates: string[] = [];
				const isOwner =
					Boolean(storedSession?.email) &&
					Boolean(job.creatorEmail) &&
					storedSession!.email.trim().toLowerCase() === job.creatorEmail.trim().toLowerCase();
				if (isOwner) {
					candidates.push(
						`${job.showrunnerBaseUrl}/api/content/${encodeURIComponent(job.contentDid)}/media/${encodeURIComponent(job.mediaDid)}/download`
					);
				}
				if (storedSession) {
					const srSources = resolveConfiguredSources(storedSession).filter(
						(s) => s.type === 'showrunner' && s.enabled
					);
					for (const sr of srSources) {
						candidates.push(`${sr.baseUrl}/api/download/${encodeURIComponent(job.contentDid)}`);
					}
					const gatewayOrigin = PLANE_HOSTS[storedSession.plane].gateway;
					candidates.push(
						`${gatewayOrigin}/api/public/content/${encodeURIComponent(job.contentDid)}/stream`
					);
				}

				let resolvedResponse: Response | null = null;
				for (const candidateUrl of candidates) {
					const res = await fetchWithAuthRetry(candidateUrl);
					if (res.ok && res.body) {
						resolvedResponse = res;
						break;
					}
					try {
						await res.body?.cancel();
					} catch {
						// ignore cancel
					}
				}
				if (!resolvedResponse) {
					throw Object.assign(
						new Error(
							`"${job.title}" is tagged on ocmeco.org but has not yet been shared to a connected Showrunner or public showcase. Share/assign it to a Showrunner on ocmeco.org to authorize broadcast download.`
						),
						{ code: 'ocmeco_showrunner_grant_required' }
					);
				}
				response = resolvedResponse;
			} else {
				const downloadUrl =
					job.kind === 'branded'
						? `${session.baseUrl}/api/showrunner/branded/stream?mediaDid=${encodeURIComponent(job.mediaDid)}&download=1`
						: `${session.baseUrl}/api/download/${encodeURIComponent(job.contentDid)}`;
				response = await fetchWithAuthRetry(downloadUrl);
			}

			if (!response.ok) {
				throw Object.assign(
					new Error(`Showrunner returned HTTP ${response.status} for ${job.title}.`),
					{ code: response.status === 401 || response.status === 403 ? 'showrunner_auth_required' : `http_${response.status}` }
				);
			}
			if (!response.body) {
				throw Object.assign(new Error('Showrunner returned an empty download stream.'), {
					code: 'empty_stream'
				});
			}

			const contentLengthHeader = response.headers.get('content-length');
			const declaredLength =
				contentLengthHeader && /^\d+$/u.test(contentLengthHeader)
					? Number(contentLengthHeader)
					: null;
			job.totalBytes = declaredLength;

			const dispositionName = parseContentDispositionFilename(
				response.headers.get('content-disposition')
			);
			const ext = inferExtension(dispositionName, response.headers.get('content-type'));
			const baseTitle = sanitizeSegment(
				dispositionName ? dispositionName.replace(/\.[^.]+$/u, '') : job.title,
				'video'
			);
			const fileName = `${didSlug(job.contentDid)}__${baseTitle}${ext}`;
			const targetDir = join(this.intakeRoot, hostSlug(session.baseUrl), todayFolder());
			mkdirSync(targetDir, { recursive: true });
			const finalPath = join(targetDir, fileName);
			job.fileName = fileName;
			job.localPath = finalPath;

			// If an identical verified file already exists on disk, verify SHA-256 without re-transferring.
			if (existsSync(finalPath)) {
				const existingStat = statSync(finalPath);
				if (
					existingStat.size > 0 &&
					(declaredLength === null || existingStat.size === declaredLength)
				) {
					try {
						await response.body.cancel();
					} catch {
						// Ignore cancel error on fast skip.
					}
					job.status = 'verifying';
					job.bytesDownloaded = existingStat.size;
					job.totalBytes = existingStat.size;
					job.percent = 100;
					job.updatedAt = new Date().toISOString();
					this.persistJournal(true);

					const sha256 = await hashFileSha256(finalPath);
					job.sha256 = sha256;
					job.status = 'completed';
					job.speedBytesPerSec = 0;
					job.etaSeconds = 0;
					job.completedAt = new Date().toISOString();
					job.updatedAt = job.completedAt;
					this.writeMetaSidecar(finalPath, job);
					this.persistJournal(true);
					return;
				}
			}

			partPath = `${finalPath}.${job.id}.part`;
			const writer = createWriteStream(partPath);
			let writerError: Error | null = null;
			writer.on('error', (err) => {
				writerError = err instanceof Error ? err : new Error(String(err));
				controller.abort();
			});
			const hash = createHash('sha256');
			const reader = response.body.getReader();

			let sampleBytes = 0;
			let sampleStartMs = Date.now();
			let ewmaSpeed = 0;

			try {
				while (true) {
					if (writerError) throw writerError;
					const { done, value } = await reader.read();
					if (done) break;
					if (!value || value.byteLength === 0) continue;

					hash.update(value);
					if (!writer.write(value)) {
						await new Promise<void>((resolveDrain, rejectDrain) => {
							if (writerError) {
								rejectDrain(writerError);
								return;
							}
							const onDrain = () => {
								writer.off('error', onErr);
								resolveDrain();
							};
							const onErr = (err: Error) => {
								writer.off('drain', onDrain);
								rejectDrain(err);
							};
							writer.once('drain', onDrain);
							writer.once('error', onErr);
						});
					}

					job.bytesDownloaded += value.byteLength;
					sampleBytes += value.byteLength;
					const nowMs = Date.now();
					const elapsedMs = nowMs - sampleStartMs;
					if (elapsedMs >= 500) {
						const instant = (sampleBytes * 1000) / elapsedMs;
						ewmaSpeed = ewmaSpeed > 0 ? ewmaSpeed * 0.65 + instant * 0.35 : instant;
						job.speedBytesPerSec = Math.round(ewmaSpeed);
						if (job.totalBytes && job.totalBytes > 0) {
							job.percent = Math.min(
								99.9,
								Math.round((job.bytesDownloaded / job.totalBytes) * 1000) / 10
							);
							const remaining = Math.max(0, job.totalBytes - job.bytesDownloaded);
							job.etaSeconds = ewmaSpeed > 0 ? Math.ceil(remaining / ewmaSpeed) : null;
						}
						job.updatedAt = new Date().toISOString();
						sampleBytes = 0;
						sampleStartMs = nowMs;
						this.persistJournal(false);
					}
				}
			} finally {
				try {
					reader.releaseLock();
				} catch {
					// Already released.
				}
			}

			if (writerError) throw writerError;
			await new Promise<void>((resolveClose, rejectClose) => {
				writer.once('finish', resolveClose);
				writer.once('error', rejectClose);
				writer.end();
			});

			if ((job.status as DownloadJobStatus) === 'cancelled') {
				rmSync(partPath, { force: true });
				this.persistJournal(true);
				return;
			}

			if (
				job.bytesDownloaded <= 0 ||
				(declaredLength !== null && declaredLength > 0 && job.bytesDownloaded < declaredLength)
			) {
				throw Object.assign(
					new Error(
						`Download truncated (${job.bytesDownloaded} of ${declaredLength ?? '?'} bytes received).`
					),
					{ code: 'download_truncated' }
				);
			}

			job.status = 'verifying';
			job.updatedAt = new Date().toISOString();
			this.persistJournal(true);

			renameSync(partPath, finalPath);
			partPath = null;

			job.sha256 = hash.digest('hex');
			job.totalBytes = job.totalBytes ?? job.bytesDownloaded;
			job.percent = 100;
			job.speedBytesPerSec = 0;
			job.etaSeconds = 0;
			job.status = 'completed';
			job.completedAt = new Date().toISOString();
			job.updatedAt = job.completedAt;
			this.writeMetaSidecar(finalPath, job);
			this.persistJournal(true);
			this.notifyCompleted(job);
		} catch (error) {
			if (partPath && existsSync(partPath)) {
				rmSync(partPath, { force: true });
			}
			if (
				(job.status as DownloadJobStatus) === 'cancelled' ||
				(error instanceof Error && error.name === 'AbortError')
			) {
				job.status = 'cancelled';
				job.speedBytesPerSec = 0;
				job.etaSeconds = null;
				job.errorCode = null;
				job.errorMessage = null;
				job.updatedAt = new Date().toISOString();
				this.persistJournal(true);
				return;
			}
			const err = error as Error & { code?: string };
			job.status = 'failed';
			job.speedBytesPerSec = 0;
			job.etaSeconds = null;
			job.errorCode = err.code ?? 'download_failed';
			job.errorMessage = err.message || 'Download failed.';
			job.updatedAt = new Date().toISOString();
			this.persistJournal(true);
		}
	}

	private writeMetaSidecar(finalPath: string, job: ShowrunnerDownloadJob): void {
		try {
			const metaPath = `${finalPath}.meta.json`;
			const tmpPath = `${metaPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
			const extracted = job.description ? extractSocialHandles(job.description) : [];
			writeFileSync(
				tmpPath,
				`${JSON.stringify(
					{
						schemaVersion: 1,
						contentDid: job.contentDid,
						mediaDid: job.mediaDid,
						title: job.title,
						creatorName: job.creatorName,
						creatorEmail: job.creatorEmail,
						creatorDid: job.creatorDid || '',
						description: job.description || '',
						handle: extracted[0]?.handle || '',
						platform: extracted[0]?.platform || 'X',
						genre: job.genre,
						showrunnerBaseUrl: job.showrunnerBaseUrl,
						showrunnerName: job.showrunnerName,
						kind: job.kind,
						bytes: job.bytesDownloaded,
						sha256: job.sha256,
						downloadedAt: job.completedAt
					},
					null,
					2
				)}\n`
			);
			renameSync(tmpPath, metaPath);
		} catch {
			// Sidecar metadata is best-effort; video file custody is already complete.
		}
	}
}

let singletonManager: ShowrunnerDownloadManager | null = null;

export function getShowrunnerDownloadManager(): ShowrunnerDownloadManager {
	if (!singletonManager) {
		singletonManager = new ShowrunnerDownloadManager();
	}
	return singletonManager;
}
