// SPDX-License-Identifier: MIT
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
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { workingStorageAvailable, STORAGE_OFFLINE } from './working-storage.ts';
import { existingMediaFilename } from './media-boundary.ts';
import {
	areWebvhDidsEquivalent,
	deriveFallbackMediaDid,
	didEquivalenceKey,
	encodeContentDidForFileName
} from '../did/ocme-did';
import {
	absorbDesktopSetCookieRotation,
	ensureFreshDesktopSession,
	refreshDesktopShowrunnerTokens,
	resolveConfiguredSources,
	resolveDesktopIntakeRoot,
	type ContentSourceType,
	type StoredDesktopShowrunnerSession
} from './local-showrunner-session';
import { resolveLocalShowrunnerSession } from './showrunner-live';
import { PLANE_HOSTS } from './studio-env';
import {
	ClassifiedError,
	SingleFlight,
	classifyDownloadErrorCode,
	classifyHttpStatus,
	classifyNetworkError,
	createStreamWatchdog,
	isClassifiedError,
	isTransientDownloadErrorCode,
	withRetry,
	type ErrorDisposition
} from './resilience';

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
	keywords?: string[];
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
	errorDisposition?: ErrorDisposition | null;
	attempts?: number;
	maxAttempts?: number;
	partPath?: string | null;
	etag?: string | null;
	lastAttemptAt?: string | null;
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
	keywords?: string[];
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
	autoResumeOnStartup?: boolean;
	maxAttempts?: number;
	retryBaseDelayMs?: number;
	stallTimeoutMs?: number;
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
		.trim();
	return Array.from(cleaned).slice(0, 120).join('') || fallback;
}

// Leave space within a 255-byte component for the download and metadata
// temporary suffixes and the branding variant, preset and temporary suffixes.
const MAX_DOWNLOAD_FILENAME_BYTES = 255 - 64;

function buildDownloadFilename(contentDid: string, title: string, ext: string): string {
	const prefix = `${encodeContentDidForFileName(contentDid)}__`;
	let remaining = MAX_DOWNLOAD_FILENAME_BYTES - Buffer.byteLength(prefix + ext);
	let fittedTitle = '';
	const diskTitle =
		process.platform === 'darwin' && process.env.MEDIA_STUDIO_WORKING_STORAGE
			? title.normalize('NFD')
			: title;
	for (const character of diskTitle) {
		remaining -= Buffer.byteLength(character);
		if (remaining < 0) break;
		fittedTitle += character;
	}
	return `${prefix}${fittedTitle.trimEnd()}${ext}`;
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

function isDisallowedIpv4(ip: string): boolean {
	return (
		/^127\./.test(ip) ||
		/^10\./.test(ip) ||
		/^169\.254\./.test(ip) ||
		/^0\./.test(ip) ||
		/^192\.168\./.test(ip) ||
		/^172\.(1[6-9]|2\d|3[01])\./.test(ip) ||
		/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)
	);
}

export function isDisallowedRedirectHost(hostname: string): boolean {
	const h = hostname.trim().toLowerCase().replace(/^\[|\]$/gu, '').replace(/\.+$/u, '');
	if (
		!h ||
		h.includes('%') ||
		h === 'localhost' ||
		h.endsWith('.localhost') ||
		h.endsWith('.local')
	) {
		return true;
	}
	if (h === '::' || h === '::1') return true;
	// IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1, ::ffff:7f00:1, 0:0:0:0:0:ffff:...)
	if (/^(?:0{1,4}:){0,5}:?ffff:/iu.test(h) || /^::ffff:/iu.test(h)) return true;
	// Deprecated IPv4-compatible IPv6 with dotted-quad suffix (e.g. ::127.0.0.1, ::0.0.0.0, 0:0:0:0:0:0:127.0.0.1)
	if (/^(?:::|(?:0{1,4}:){1,5}:|(?:0{1,4}:){6})(\d{1,3}(?:\.\d{1,3}){3})$/u.test(h)) {
		return true;
	}
	if (h.includes(':') && /^[0-9a-f:]+$/iu.test(h)) {
		const groups = h.split(':');
		const nonEmpty = groups.filter((g) => g.length > 0);
		if (nonEmpty.length === 0) return true;
		if (nonEmpty.every((g) => /^0+$/u.test(g))) return true;
		const last = groups[groups.length - 1] ?? '';
		const leadingAllZero = groups.slice(0, -1).every((g) => g === '' || /^0+$/u.test(g));
		if (leadingAllZero && /^0*1$/u.test(last)) return true;
		// Deprecated IPv4-compatible IPv6 with 96 leading zero bits (e.g. ::7f00:1, ::a00:1, 0:0:0:0:0:0:c0a8:1)
		const v4CompatHex = /^(?:::|(?:0{1,4}:){1,5}:|(?:0{1,4}:){6})([0-9a-f]{1,4}):([0-9a-f]{1,4})$/iu.exec(h);
		if (v4CompatHex) {
			const hi = Number.parseInt(v4CompatHex[1]!, 16);
			const lo = Number.parseInt(v4CompatHex[2]!, 16);
			const mappedIpv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
			if (isDisallowedIpv4(mappedIpv4)) return true;
		}
	}
	if (isDisallowedIpv4(h)) return true;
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

// Older journals can contain absolute paths from a different working drive.
// Accept a compatibility alias only when it resolves into this intake folder.
function currentIntakePath(root: string, path?: string | null): string | null {
	if (!path || !isAbsolute(path)) return null;
	try {
		const target = existingMediaFilename(join(realpathSync(dirname(path)), basename(path)));
		const rel = relative(realpathSync(root), target);
		if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) return null;
		const file = lstatSync(target, { throwIfNoEntry: false });
		return !file || file.isFile() ? target : null;
	} catch {
		return null;
	}
}

export class ShowrunnerDownloadManager {
	private checkingStorage = false;
	private readonly intakeRoot: string;
	private readonly journalPath: string;
	private readonly maxConcurrent: number;
	private readonly sessionPath?: string;
	private readonly fetchFn: typeof fetch;
	private readonly autoResumeOnStartup: boolean;
	private readonly maxAttempts: number;
	private readonly retryBaseDelayMs: number;
	private readonly stallTimeoutMs: number;
	private readonly refreshFlight = new SingleFlight<
		| { ok: true; session: StoredDesktopShowrunnerSession }
		| { ok: false; code: string; message: string }
	>();
	private jobs: ShowrunnerDownloadJob[] = [];
	private journalDegraded = false;
	private readonly activeControllers = new Map<string, AbortController>();
	private readonly runningIds = new Set<string>();
	private readonly completionListeners = new Set<(job: ShowrunnerDownloadJob) => void>();
	private lastJournalWriteMs = 0;
	private foregroundDeferred = false;

	setForegroundDeferred(deferred: boolean): void {
		const changed = this.foregroundDeferred !== deferred;
		this.foregroundDeferred = deferred;
		if (changed && !deferred) {
			this.pumpQueue();
		}
	}

	isForegroundDeferred(): boolean {
		return this.foregroundDeferred;
	}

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
		this.autoResumeOnStartup = options.autoResumeOnStartup ?? true;
		this.maxAttempts = Math.max(1, Math.min(8, options.maxAttempts ?? 4));
		this.retryBaseDelayMs = Math.max(25, options.retryBaseDelayMs ?? 1_500);
		this.stallTimeoutMs = Math.max(1_000, options.stallTimeoutMs ?? 45_000);
		this.loadJournal();
	}

	private loadJournal(): void {
		let raw: string;
		try {
			raw = readFileSync(this.journalPath, 'utf8');
		} catch (error) {
			if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return;
			this.journalDegraded = true;
			this.jobs = [];
			return;
		}
		try {
			const parsed = JSON.parse(raw) as Partial<JournalFile>;
			if (!Array.isArray(parsed.jobs)) {
				this.journalDegraded = true;
				this.jobs = [];
				return;
			}
			const now = new Date().toISOString();
			let changed = false;
			let hasAutoResumable = false;
			this.jobs = parsed.jobs.map((job) => {
				if (process.env.MEDIA_STUDIO_WORKING_STORAGE) {
					const localPath = currentIntakePath(this.intakeRoot, job.localPath);
					const partPath = localPath ? currentIntakePath(this.intakeRoot, job.partPath) : null;
					// Keep the original receipt for offline or previously archived files.
					if (job.status !== 'completed' || (localPath && existsSync(localPath))) {
						if (localPath !== job.localPath || partPath !== (job.partPath ?? null)) changed = true;
						job = { ...job, localPath, partPath, fileName: localPath ? basename(localPath) : job.fileName };
					}
				}
				if (job.status === 'downloading' || job.status === 'verifying' || job.status === 'queued') {
					changed = true;
					hasAutoResumable = true;
					const hasPart = Boolean(job.partPath && existsSync(job.partPath));
					const resumedBytes = hasPart
						? (() => {
								try {
									return statSync(job.partPath!).size;
								} catch {
									return 0;
								}
							})()
						: 0;
					return {
						...job,
						status: 'queued' as DownloadJobStatus,
						bytesDownloaded: resumedBytes,
						percent:
							job.totalBytes && job.totalBytes > 0 && resumedBytes > 0
								? Math.min(99.9, Math.round((resumedBytes / job.totalBytes) * 1000) / 10)
								: 0,
						speedBytesPerSec: 0,
						etaSeconds: null,
						errorCode: null,
						errorMessage: hasPart
							? 'Resuming interrupted download from saved partial file…'
							: 'Resuming queued download after restart…',
						errorDisposition: null,
						updatedAt: now
					};
				}
				if (job.status === 'failed' && isTransientDownloadErrorCode(job.errorCode)) {
					changed = true;
					hasAutoResumable = true;
					return {
						...job,
						status: 'queued' as DownloadJobStatus,
						speedBytesPerSec: 0,
						etaSeconds: null,
						attempts: 0,
						errorCode: null,
						errorMessage: `Auto-retrying previous transient error (${job.errorCode})…`,
						errorDisposition: 'transient' as ErrorDisposition,
						completedAt: null,
						updatedAt: now
					};
				}
				if (job.status === 'failed' && !job.errorDisposition) {
					changed = true;
					return {
						...job,
						errorDisposition: classifyDownloadErrorCode(job.errorCode)
					};
				}
				return job;
			});
			if (this.deduplicateJobs()) changed = true;
			if (changed) this.persistJournal(true);
			if (hasAutoResumable && this.autoResumeOnStartup) {
				const timer = setTimeout(() => {
					this.pumpQueue();
				}, 1_500);
				timer.unref?.();
			}
		} catch {
			this.journalDegraded = true;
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
			const key = `${didEquivalenceKey(job.contentDid)}::${job.kind}`;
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
			const key = `${didEquivalenceKey(job.contentDid)}::${job.kind}`;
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
		if (this.journalDegraded) return;
		const now = Date.now();
		if (!force && now - this.lastJournalWriteMs < 1500) return;
		this.lastJournalWriteMs = now;
		let tmp: string | null = null;
		try {
			// Configured workspaces are created by Storage Settings only.
			if (!process.env.MEDIA_STUDIO_WORKING_STORAGE) {
				mkdirSync(this.intakeRoot, { recursive: true, mode: 0o700 });
			}
			tmp = `${this.journalPath}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`;
			const payload: JournalFile = {
				schemaVersion: 1,
				jobs: this.jobs.slice(0, 250)
			};
			writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
			renameSync(tmp, this.journalPath);
			tmp = null;
		} catch {
			if (tmp) {
				try {
					rmSync(tmp, { force: true });
				} catch {
					// Best-effort temp cleanup
				}
			}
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
					areWebvhDidsEquivalent(job.contentDid, contentDid) &&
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
				mediaDid: item.mediaDid?.trim() || deriveFallbackMediaDid(contentDid),
				title: item.title?.trim() || contentDid,
				creatorName: item.creatorName?.trim() || 'Unknown creator',
				creatorEmail: item.creatorEmail?.trim() || '',
				creatorDid: item.creatorDid?.trim() || '',
				description: item.description?.trim().slice(0, 4000) || '',
				genre: item.genre?.trim() || '',
				...(Array.isArray(item.keywords) && item.keywords.length > 0
					? {
							keywords: item.keywords
								.map((k) => (typeof k === 'string' ? k.trim() : ''))
								.filter(Boolean)
						}
					: {}),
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
				errorDisposition: null,
				attempts: 0,
				maxAttempts: this.maxAttempts,
				partPath: null,
				etag: null,
				lastAttemptAt: null,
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
				const hasPart = Boolean(job.partPath && existsSync(job.partPath));
				job.status = 'queued';
				if (!hasPart) {
					job.bytesDownloaded = 0;
					job.percent = 0;
				}
				job.speedBytesPerSec = 0;
				job.etaSeconds = null;
				job.attempts = 0;
				job.maxAttempts = this.maxAttempts;
				job.errorCode = null;
				job.errorMessage = null;
				job.errorDisposition = null;
				job.completedAt = null;
				job.updatedAt = now;
			}
		}
		this.persistJournal(true);
		this.pumpQueue();
		return this.getSnapshot();
	}

	retryTransientFailed(): number {
		this.deduplicateJobs();
		const now = new Date().toISOString();
		let retried = 0;
		for (const job of this.jobs) {
			if (
				job.status === 'failed' &&
				(job.errorDisposition === 'transient' || isTransientDownloadErrorCode(job.errorCode))
			) {
				const hasPart = Boolean(job.partPath && existsSync(job.partPath));
				job.status = 'queued';
				if (!hasPart) {
					job.bytesDownloaded = 0;
					job.percent = 0;
				}
				job.speedBytesPerSec = 0;
				job.etaSeconds = null;
				job.attempts = 0;
				job.maxAttempts = this.maxAttempts;
				job.errorCode = null;
				job.errorMessage = null;
				job.errorDisposition = null;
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

	retryAuthFailed(): number {
		this.deduplicateJobs();
		const now = new Date().toISOString();
		let retried = 0;
		for (const job of this.jobs) {
			const isAuthFailure =
				job.errorCode === 'showrunner_auth_required' ||
				job.errorCode === 'http_401' ||
				job.errorDisposition === 'auth';
			const isRetryableTransient =
				(job.errorDisposition === 'transient' || isTransientDownloadErrorCode(job.errorCode)) &&
				(job.attempts ?? 0) < this.maxAttempts;
			if (job.status === 'failed' && (isAuthFailure || isRetryableTransient)) {
				const hasPart = Boolean(job.partPath && existsSync(job.partPath));
				job.status = 'queued';
				if (!hasPart) {
					job.bytesDownloaded = 0;
					job.percent = 0;
				}
				job.speedBytesPerSec = 0;
				job.etaSeconds = null;
				job.attempts = 0;
				job.maxAttempts = this.maxAttempts;
				job.errorCode = null;
				job.errorMessage = null;
				job.errorDisposition = null;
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

	clearFinished(options?: { onlyErrorCodes?: string[] }): DownloadSnapshot {
		const onlyCodes =
			Array.isArray(options?.onlyErrorCodes) && options.onlyErrorCodes.length > 0
				? new Set(options.onlyErrorCodes.filter((c): c is string => typeof c === 'string' && c.trim().length > 0))
				: null;
		this.jobs = this.jobs.filter((job) => {
			if (job.status === 'queued' || job.status === 'downloading' || job.status === 'verifying') {
				return true;
			}
			if (onlyCodes) {
				return !(job.status === 'failed' && job.errorCode && onlyCodes.has(job.errorCode));
			}
			return false;
		});
		this.persistJournal(true);
		return this.getSnapshot();
	}

	openFolder(targetPath?: string | null): { ok: boolean; path: string; message?: string } {
		if (!process.env.MEDIA_STUDIO_WORKING_STORAGE) mkdirSync(this.intakeRoot, { recursive: true });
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
			child.on('error', () => {});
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
		if (this.foregroundDeferred) return;
		if (this.runningIds.size >= this.maxConcurrent || !this.jobs.some((j) => j.status === 'queued'))
			return;
		if (!process.env.MEDIA_STUDIO_WORKING_STORAGE) return this.startQueuedJobs();
		if (this.checkingStorage) return;
		this.checkingStorage = true;
		void workingStorageAvailable()
			.catch(() => false)
			.then((online) => {
				this.checkingStorage = false;
				if (online) return this.startQueuedJobs();
				// Leave queued jobs untouched and try the same workspace after reconnection.
				const timer = setTimeout(() => this.pumpQueue(), 10_000);
				timer.unref?.();
			});
	}

	private startQueuedJobs(): void {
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
		job.startedAt = job.startedAt ?? new Date().toISOString();
		job.updatedAt = new Date().toISOString();
		job.errorCode = null;
		job.errorMessage = null;
		job.errorDisposition = null;
		job.maxAttempts = this.maxAttempts;
		this.persistJournal(true);

		const pinnedDateFolder = todayFolder();
		let activePartPath: string | null =
			job.partPath && existsSync(job.partPath) ? job.partPath : null;

		const parseContentRange = (
			header: string | null
		): { start: number; end: number; total: number | null } | null => {
			if (!header) return null;
			const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/iu.exec(header.trim());
			if (!match) return null;
			const start = Number(match[1]);
			const end = Number(match[2]);
			const total = match[3] === '*' ? null : Number(match[3]);
			if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
			return { start, end, total: total !== null && Number.isFinite(total) ? total : null };
		};

		try {
			const session = resolveLocalShowrunnerSession(job.showrunnerBaseUrl, this.sessionPath);
			if (!session.ok) {
				throw new ClassifiedError({
					disposition: 'auth',
					code: session.code,
					message: session.message
				});
			}

			let storedSession =
				'storedSession' in session && session.storedSession ? session.storedSession : null;
			if (storedSession) {
				const fresh = await this.refreshFlight.run(
					`ensure:${this.sessionPath ?? 'default'}`,
					() =>
						ensureFreshDesktopSession({
							session: storedSession!,
							sessionPath: this.sessionPath,
							fetchFn: this.fetchFn
						})
				);
				if (fresh.ok && fresh.session) storedSession = fresh.session;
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
				try {
					allowedOrigins.add(new URL(PLANE_HOSTS[storedSession.plane].ocmeco).origin);
				} catch {
					// ignore
				}
				if (job.showrunnerBaseUrl) {
					let requestedOrigin = '';
					try {
						requestedOrigin = new URL(job.showrunnerBaseUrl).origin;
					} catch {
						requestedOrigin = '';
					}
					if (!requestedOrigin || !allowedOrigins.has(requestedOrigin)) {
						throw new ClassifiedError({
							disposition: 'permanent',
							code: 'untrusted_download_source',
							message: 'Download source origin is not in configured Showrunner sources.'
						});
					}
				}
			}

			const refreshSessionOnce = async (): Promise<boolean> => {
				if (!storedSession) return false;
				const refreshed = await this.refreshFlight.run(
					`refresh:${this.sessionPath ?? 'default'}`,
					() =>
						refreshDesktopShowrunnerTokens({
							session: storedSession!,
							sessionPath: this.sessionPath,
							fetchFn: this.fetchFn
						})
				);
				if (refreshed.ok && refreshed.session) {
					storedSession = refreshed.session;
					return true;
				}
				return false;
			};

			// F-03: Never send long-lived refresh_token on media downloads; use Bearer + access_token only
			const buildDownloadHeaders = (rangeOffset: number): Record<string, string> => {
				const headers: Record<string, string> = storedSession
					? {
							authorization: `Bearer ${storedSession.accessToken}`,
							cookie: `access_token=${storedSession.accessToken}`
						}
					: { cookie: session.cookie };
				if (rangeOffset > 0) {
					headers.range = `bytes=${rangeOffset}-`;
					if (job.etag) {
						headers['if-range'] = job.etag;
					}
				}
				return headers;
			};

			await withRetry(
				async (attempt) => {
					job.attempts = attempt;
					job.maxAttempts = this.maxAttempts;
					job.lastAttemptAt = new Date().toISOString();
					job.status = 'downloading';
					job.updatedAt = job.lastAttemptAt;
					this.persistJournal(false);

					const watchdog = createStreamWatchdog(this.stallTimeoutMs, controller.signal);
					let rangeOffset = 0;
					if (activePartPath && existsSync(activePartPath)) {
						try {
							const partSize = statSync(activePartPath).size;
							if (partSize > 0) rangeOffset = partSize;
						} catch {
							rangeOffset = 0;
						}
					}

					const fetchFollowingSafeRedirects = async (
						initialUrl: string,
						initialHeaders: Record<string, string>
					): Promise<Response> => {
						let currentUrl = initialUrl;
						const initialOrigin = new URL(initialUrl).origin;
						let headers: Record<string, string> = { ...initialHeaders };
						for (let hop = 0; hop < 6; hop++) {
							watchdog.touch();
							const res = await this.fetchFn(currentUrl, {
								headers,
								redirect: 'manual',
								signal: watchdog.signal
							});
							watchdog.touch();
							const isSameOrigin = new URL(currentUrl).origin === initialOrigin;
							if (storedSession && isSameOrigin) {
								storedSession = absorbDesktopSetCookieRotation(res, storedSession, this.sessionPath);
							}
							if (res.status >= 300 && res.status < 400) {
								const loc = res.headers.get('location');
								if (!loc) return res;
								await res.body?.cancel().catch(() => undefined);
								const currentParsed = new URL(currentUrl);
								const nextUrl = new URL(loc, currentUrl);
								const crossesOrigin = nextUrl.origin !== initialOrigin;
								if (crossesOrigin) {
									const downgradedFromHttps =
										currentParsed.protocol === 'https:' && nextUrl.protocol !== 'https:';
									if (
										downgradedFromHttps ||
										(nextUrl.protocol !== 'https:' && nextUrl.protocol !== 'http:') ||
										isDisallowedRedirectHost(nextUrl.hostname)
									) {
										throw new ClassifiedError({
											disposition: 'permanent',
											code: 'unsafe_download_redirect',
											message: `Blocked unsafe cross-origin download redirect to ${nextUrl.hostname}.`
										});
									}
									// Strip credentials before following any cross-origin CDN/R2/S3 presigned URL,
									// but preserve Range / If-Range headers so CDN resume works.
									const preserved: Record<string, string> = {};
									if (headers.range) preserved.range = headers.range;
									if (headers['if-range']) preserved['if-range'] = headers['if-range'];
									headers = preserved;
								}
								currentUrl = nextUrl.toString();
								continue;
							}
							return res;
						}
						throw new ClassifiedError({
							disposition: 'permanent',
							code: 'download_too_many_redirects',
							message: 'Too many redirects during video download.'
						});
					};

					const fetchWithAuthRetry = async (targetUrl: string): Promise<Response> => {
						let res = await fetchFollowingSafeRedirects(
							targetUrl,
							buildDownloadHeaders(rangeOffset)
						);
						// Only refresh on HTTP 401 (expired access token). A 403 is a permission denial
						// (e.g. probing a Showrunner without an ocmeco share grant) and must not burn
						// the single-use Sentinel refresh token.
						if (res.status === 401 && storedSession) {
							if (await refreshSessionOnce()) {
								try {
									await res.body?.cancel();
								} catch {
									// ignore
								}
								res = await fetchFollowingSafeRedirects(
									targetUrl,
									buildDownloadHeaders(rangeOffset)
								);
							}
						}
						return res;
					};

					try {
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
								storedSession!.email.trim().toLowerCase() ===
									job.creatorEmail.trim().toLowerCase();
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
									candidates.push(
										`${sr.baseUrl}/api/download/${encodeURIComponent(job.contentDid)}`
									);
								}
								const gatewayOrigin = PLANE_HOSTS[storedSession.plane].gateway;
								candidates.push(
									`${gatewayOrigin}/api/public/content/${encodeURIComponent(job.contentDid)}/stream`
								);
							}

							let resolvedResponse: Response | null = null;
							let transientError: ClassifiedError | null = null;
							for (const candidateUrl of candidates) {
								try {
									const res = await fetchWithAuthRetry(candidateUrl);
									if ((res.ok || res.status === 206) && res.body) {
										resolvedResponse = res;
										break;
									}
									if (res.status === 416 && rangeOffset > 0 && activePartPath) {
										rmSync(activePartPath, { force: true });
										activePartPath = null;
										job.partPath = null;
										rangeOffset = 0;
										transientError = new ClassifiedError({
											disposition: 'transient',
											code: 'range_reset',
											message: 'Partial file out of range; retrying full download.'
										});
									} else {
										const info = classifyHttpStatus(
											res.status,
											res.headers.get('retry-after'),
											job.title
										);
										if (info.disposition === 'transient' && !transientError) {
											transientError = new ClassifiedError(info);
										}
									}
									try {
										await res.body?.cancel();
									} catch {
										// ignore cancel
									}
								} catch (candidateErr) {
									if (watchdog.isCancelled()) throw candidateErr;
									const info = watchdog.isStalled()
										? {
												disposition: 'transient' as const,
												code: 'stream_stalled',
												message: `Stream stalled connecting to download source for ${job.title}.`
											}
										: classifyNetworkError(candidateErr, controller.signal);
									if (info.disposition === 'transient' && !transientError) {
										transientError = new ClassifiedError(info, candidateErr);
									}
								}
							}
							if (!resolvedResponse) {
								if (transientError) {
									throw transientError;
								}
								throw new ClassifiedError({
									disposition: 'permanent',
									code: 'ocmeco_showrunner_grant_required',
									message: `"${job.title}" is tagged on ocmeco.org but has not yet been shared to a connected Showrunner or public showcase. Share/assign it to a Showrunner on ocmeco.org to authorize broadcast download.`
								});
							}
							response = resolvedResponse;
						} else {
							const downloadUrl =
								job.kind === 'branded'
									? `${session.baseUrl}/api/showrunner/branded/stream?contentDid=${encodeURIComponent(job.contentDid)}&download=1`
									: `${session.baseUrl}/api/download/${encodeURIComponent(job.contentDid)}`;
							response = await fetchWithAuthRetry(downloadUrl);
						}

						if (response.status === 416 && rangeOffset > 0) {
							if (activePartPath) {
								rmSync(activePartPath, { force: true });
								activePartPath = null;
								job.partPath = null;
							}
							try {
								await response.body?.cancel();
							} catch {
								// ignore
							}
							throw new ClassifiedError({
								disposition: 'transient',
								code: 'range_reset',
								message: 'Saved partial file did not match remote byte range; restarting transfer.'
							});
						}

						if (!response.ok) {
							try {
								await response.body?.cancel();
							} catch {
								// ignore
							}
							if (response.status === 401) {
								throw new ClassifiedError({
									disposition: 'auth',
									code: 'showrunner_auth_required',
									httpStatus: 401,
									message: `Showrunner returned HTTP 401 for ${job.title}. Sign in again to resume.`
								});
							}
							if (response.status === 403) {
								throw new ClassifiedError({
									disposition: 'permanent',
									code: 'showrunner_forbidden',
									httpStatus: 403,
									message: `Showrunner denied access (HTTP 403) for ${job.title}. Check channel permissions or share grant.`
								});
							}
							const statusInfo = classifyHttpStatus(
								response.status,
								response.headers.get('retry-after'),
								job.title
							);
							throw new ClassifiedError({
								...statusInfo,
								message: `Showrunner returned HTTP ${response.status} for ${job.title}.`
							});
						}

						if (job.kind === 'branded' && response.headers.has('x-branded-media-fallback')) {
							await response.body?.cancel().catch(() => undefined);
							throw new ClassifiedError({
								disposition: 'permanent',
								code: 'showrunner_exact_branded_file_unavailable',
								message: 'Showrunner returned the original media instead of the approved branded file.'
							});
						}
						if (!response.body) {
							throw new ClassifiedError({
								disposition: 'transient',
								code: 'empty_stream',
								message: 'Showrunner returned an empty download stream.'
							});
						}

						const etag = response.headers.get('etag');
						if (etag) job.etag = etag;

						const contentRange =
							response.status === 206
								? parseContentRange(response.headers.get('content-range'))
								: null;
						const contentLengthHeader = response.headers.get('content-length');
						const headerLength =
							contentLengthHeader && /^\d+$/u.test(contentLengthHeader)
								? Number(contentLengthHeader)
								: null;

						const resumedFromPart =
							response.status === 206 &&
							rangeOffset > 0 &&
							Boolean(activePartPath && existsSync(activePartPath)) &&
							(contentRange === null || contentRange.start === rangeOffset);

						const expectedTotalBytes = resumedFromPart
							? (contentRange?.total ??
								(headerLength !== null ? rangeOffset + headerLength : job.totalBytes))
							: headerLength;
						job.totalBytes = expectedTotalBytes;

						// A slow response can arrive after the volume was disconnected.
						if (process.env.MEDIA_STUDIO_WORKING_STORAGE && !(await workingStorageAvailable())) {
							await response.body.cancel().catch(() => undefined);
							throw new ClassifiedError({
								disposition: 'transient',
								code: 'working_storage_offline',
								message: STORAGE_OFFLINE
							});
						}
						let finalPath = job.localPath;
						// Old failures may have journaled an oversized name before opening
						// the file. Rebudget it on retry while preserving existing files and parts.
						const retryNeedsShorterName =
							finalPath && job.fileName &&
							Buffer.byteLength(job.fileName) > MAX_DOWNLOAD_FILENAME_BYTES &&
							!activePartPath && !existsSync(finalPath);
						if (!finalPath || !job.fileName || retryNeedsShorterName) {
							const dispositionName = parseContentDispositionFilename(
								response.headers.get('content-disposition')
							);
							const ext = inferExtension(dispositionName, response.headers.get('content-type'));
							const baseTitle = sanitizeSegment(
								dispositionName ? dispositionName.replace(/\.[^.]+$/u, '') : job.title,
								'video'
							);
							const fileName = buildDownloadFilename(job.contentDid, baseTitle, ext);
							const targetDir = join(
								this.intakeRoot,
								hostSlug(session.baseUrl),
								pinnedDateFolder
							);
							mkdirSync(targetDir, { recursive: true });
							finalPath = join(targetDir, fileName);
							job.fileName = fileName;
							job.localPath = finalPath;
						} else {
							mkdirSync(dirname(finalPath), { recursive: true });
						}

						// If an identical verified file already exists on disk, verify SHA-256 without re-transferring.
						if (existsSync(finalPath)) {
							const existingStat = statSync(finalPath);
							if (
								existingStat.size > 0 &&
								(expectedTotalBytes === null || existingStat.size === expectedTotalBytes)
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
								if (activePartPath && existsSync(activePartPath)) {
									rmSync(activePartPath, { force: true });
								}
								activePartPath = null;
								job.partPath = null;
								job.sha256 = sha256;
								job.status = 'completed';
								job.speedBytesPerSec = 0;
								job.etaSeconds = 0;
								job.errorCode = null;
								job.errorMessage = null;
								job.errorDisposition = null;
								job.completedAt = new Date().toISOString();
								job.updatedAt = job.completedAt;
								this.writeMetaSidecar(finalPath, job);
								this.persistJournal(true);
								this.notifyCompleted(job);
								return;
							}
						}

						if (!activePartPath) {
							activePartPath = `${finalPath}.${job.id}.part`;
						}
						job.partPath = activePartPath;

						if (resumedFromPart) {
							job.bytesDownloaded = rangeOffset;
						} else {
							job.bytesDownloaded = 0;
						}

						const writer = createWriteStream(activePartPath, {
							flags: resumedFromPart ? 'a' : 'w'
						});
						let writerError: Error | null = null;
						const reader = response.body.getReader();
						writer.on('error', (err) => {
							writerError = err instanceof Error ? err : new Error(String(err));
							void reader.cancel(writerError).catch(() => undefined);
						});
						const hash = resumedFromPart ? null : createHash('sha256');

						let sampleBytes = 0;
						let sampleStartMs = Date.now();
						let ewmaSpeed = 0;

						try {
							while (true) {
								if (writerError) throw writerError;
								const { done, value } = await reader.read();
								if (done) break;
								if (!value || value.byteLength === 0) continue;
								watchdog.touch();

								hash?.update(value);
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
						} catch (streamErr) {
							if (writerError) {
								const fsInfo = classifyNetworkError(writerError);
								throw new ClassifiedError(fsInfo, writerError);
							}
							if (watchdog.isCancelled() || (job.status as DownloadJobStatus) === 'cancelled') {
								throw new ClassifiedError({
									disposition: 'cancelled',
									code: 'aborted',
									message: 'Download cancelled'
								});
							}
							if (watchdog.isStalled()) {
								throw new ClassifiedError({
									disposition: 'transient',
									code: 'stream_stalled',
									message: `Download stream stalled after ${Math.round(this.stallTimeoutMs / 1000)}s of inactivity.`
								});
							}
							throw streamErr;
						} finally {
							try {
								reader.releaseLock();
							} catch {
								// Already released.
							}
						}

						if (writerError) {
							const fsInfo = classifyNetworkError(writerError);
							throw new ClassifiedError(fsInfo, writerError);
						}
						await new Promise<void>((resolveClose, rejectClose) => {
							writer.once('finish', resolveClose);
							writer.once('error', rejectClose);
							writer.end();
						});

						if ((job.status as DownloadJobStatus) === 'cancelled' || watchdog.isCancelled()) {
							throw new ClassifiedError({
								disposition: 'cancelled',
								code: 'aborted',
								message: 'Download cancelled'
							});
						}

						if (
							job.bytesDownloaded <= 0 ||
							(expectedTotalBytes !== null &&
								expectedTotalBytes > 0 &&
								job.bytesDownloaded < expectedTotalBytes)
						) {
							throw new ClassifiedError({
								disposition: 'transient',
								code: 'download_truncated',
								message: `Download truncated (${job.bytesDownloaded} of ${expectedTotalBytes ?? '?'} bytes received).`
							});
						}

						job.status = 'verifying';
						job.updatedAt = new Date().toISOString();
						this.persistJournal(true);

						renameSync(activePartPath, finalPath);
						activePartPath = null;
						job.partPath = null;

						job.sha256 = hash ? hash.digest('hex') : await hashFileSha256(finalPath);
						job.totalBytes = job.totalBytes ?? job.bytesDownloaded;
						job.percent = 100;
						job.speedBytesPerSec = 0;
						job.etaSeconds = 0;
						job.errorCode = null;
						job.errorMessage = null;
						job.errorDisposition = null;
						job.status = 'completed';
						job.completedAt = new Date().toISOString();
						job.updatedAt = job.completedAt;
						this.writeMetaSidecar(finalPath, job);
						this.persistJournal(true);
						this.notifyCompleted(job);
					} finally {
						watchdog.stop();
					}
				},
				{
					maxAttempts: this.maxAttempts,
					baseDelayMs: this.retryBaseDelayMs,
					maxDelayMs: 20_000,
					signal: controller.signal,
					onRetry: ({ attempt, maxAttempts, delayMs, error }) => {
						const waitSec = Math.max(1, Math.round(delayMs / 1000));
						job.errorCode = error.code;
						job.errorDisposition = 'transient';
						job.errorMessage = `Transient error (${error.code}) — retrying (${attempt + 1}/${maxAttempts}) in ${waitSec}s…`;
						job.speedBytesPerSec = 0;
						job.etaSeconds = null;
						job.updatedAt = new Date().toISOString();
						this.persistJournal(true);
					}
				}
			);
		} catch (error) {
			const classified = isClassifiedError(error)
				? error.toInfo()
				: classifyNetworkError(error, controller.signal);

			if (
				(job.status as DownloadJobStatus) === 'cancelled' ||
				controller.signal.aborted ||
				classified.disposition === 'cancelled'
			) {
				if (activePartPath && existsSync(activePartPath)) {
					rmSync(activePartPath, { force: true });
				}
				job.partPath = null;
				job.status = 'cancelled';
				job.speedBytesPerSec = 0;
				job.etaSeconds = null;
				job.errorCode = null;
				job.errorMessage = null;
				job.errorDisposition = 'cancelled';
				job.updatedAt = new Date().toISOString();
				this.persistJournal(true);
				return;
			}

			// Preserve `.part` file on disk for transient errors so the next auto-retry
			// or manual Retry resumes via HTTP Range instead of discarding downloaded bytes.
			if (classified.disposition !== 'transient' && activePartPath && existsSync(activePartPath)) {
				rmSync(activePartPath, { force: true });
				job.partPath = null;
			}

			const err = error as Error & { code?: string };
			const resolvedCode =
				classified.code !== 'unclassified_error'
					? classified.code
					: (err.code ?? 'download_failed');
			job.status = 'failed';
			job.speedBytesPerSec = 0;
			job.etaSeconds = null;
			job.errorCode = resolvedCode;
			job.errorMessage = classified.message || err.message || 'Download failed.';
			job.errorDisposition =
				classified.disposition !== 'permanent'
					? classified.disposition
					: classifyDownloadErrorCode(resolvedCode);
			job.updatedAt = new Date().toISOString();
			this.persistJournal(true);
		}
	}

	private writeMetaSidecar(finalPath: string, job: ShowrunnerDownloadJob): void {
		try {
			const metaPath = `${finalPath}.meta.json`;
			const tmpPath = `${metaPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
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
						handle: '',
						platform: 'X',
						genre: job.genre,
						...(job.keywords?.length ? { keywords: job.keywords } : {}),
						showrunnerBaseUrl: job.showrunnerBaseUrl,
						showrunnerName: job.showrunnerName,
						sourceType: job.sourceType,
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
