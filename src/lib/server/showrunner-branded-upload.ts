// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Showrunner Branded & Labeled Library Upload Manager.
// Uploads locally approved, v3-branded videos directly to the connected Showrunner's
// Branded & Labeled Library via the canonical @nexartis/ric-sdk UploadPipeline:
//   1. Checks remote assignments (idempotent — skips clips whose exact branded SHA-256
//      and curator title/artist are already `branded_approved`).
//   2. Ensures a Showrunner assignment exists (`POST /api/showrunner/content/assign`).
//   3. Extracts a 640px JPEG poster frame via ffmpeg.
//   4. Uploads bytes via `@nexartis/ric-sdk/core` UploadPipeline (`surfaceClass=branded_variant`,
//      `derivedFrom=<originalContentDid>`).
//   5. Publishes to RIC Registry if new (canonical DID reuse skips publish).
//   6. Registers on the Showrunner (`POST /api/showrunner/branded/register`) with approved
//      title, creator, attribution handle, duration, and thumbnail.
//   7. Leaves registered variants pending for manual review in Showrunner. Remote
//      approval requires an atomic comparison of the expected variant in Core.

import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import {
	areWebvhDidsEquivalent,
	deriveFallbackSiteDid,
	didEquivalenceKey,
	isCanonicalContentDid,
	isCanonicalMediaDid,
	LEGACY_PROD_DID_DOMAIN,
	parseOcmeWebvhDid
} from '../did/ocme-did';
import { writeJsonAtomicSync } from './atomic-file';
import { workstationStateDir } from './working-storage-plan';
import { ricDiskSource } from './ric-disk-source';
import { UploadPipeline } from './ric-upload-pipeline';
import {
	BRANDING_CONTENT_TAG_LABELS,
	type BrandingContentTag
} from './branding-reviews';
import { listBrandingReviews, type BrandingReviewItem } from './branding-service';
import { inventoryFileSha256, sha256FileSync } from './branding-inventory';
import {
	absorbDesktopSetCookieRotation,
	buildDesktopAuthHeaders,
	ensureFreshDesktopSession,
	hydrateLegacyDesktopSessionDid,
	readStoredDesktopSession,
	refreshDesktopShowrunnerTokens,
	resolveDesktopIntakeRoot,
	type StoredDesktopShowrunnerSession
} from './local-showrunner-session';
import {
	extractContentDidFromFileName,
	brandedFileIdentity,
	recordCloudVerifiedBranded
} from './disk-hygiene';
import { logger } from './logger';
import { PLANE_HOSTS } from './studio-env';
import {
	ClassifiedError,
	SingleFlight,
	classifyHttpStatus,
	withRetry
} from './resilience';

const execFileAsync = promisify(execFile);

async function probeDurationSeconds(filePath: string): Promise<number | null> {
	const ffprobeBin = process.env.MEDIA_STUDIO_FFPROBE_PATH?.trim() || 'ffprobe';
	try {
		const { stdout } = await execFileAsync(
			ffprobeBin,
			['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
			{ timeout: 15_000, maxBuffer: 1024 * 1024 }
		);
		const parsed = Number(String(stdout).trim());
		return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 100) / 100 : null;
	} catch {
		return null;
	}
}

export type BrandedUploadItemPhase =
	| 'queued'
	| 'checking'
	| 'uploading'
	| 'publishing'
	| 'registering'
	| 'registration_pending'
	| 'approving'
	| 'completed'
	| 'already_synced'
	| 'skipped'
	| 'failed'
	| 'cancelled';

export interface BrandedUploadItemStatus {
	sourceSha256: string;
	contentDid: string | null;
	title: string;
	artist: string;
	handle: string;
	brandedPath: string;
	brandedSha256: string | null;
	phase: BrandedUploadItemPhase;
	percent: number;
	brandedMediaDid?: string;
	message?: string;
	error?: string;
	updatedAt: string;
}

export interface BrandedUploadJobSnapshot {
	id: string;
	status: 'running' | 'completed' | 'completed_with_pending' | 'completed_with_errors' | 'cancelled' | 'failed';
	showrunnerBaseUrl: string;
	showrunnerDid: string | null;
	siteDid: string | null;
	autoApprove: boolean;
	trigger: 'manual' | 'broadcast-delivery' | 'autopilot' | 'verify';
	compId: string | null;
	startedAt: string;
	completedAt: string | null;
	counts: {
		total: number;
		queued: number;
		active: number;
		uploaded: number;
		registrationPending: number;
		alreadySynced: number;
		skipped: number;
		failed: number;
	};
	items: BrandedUploadItemStatus[];
	error: string | null;
}

export interface BrandedLibrarySyncSummary {
	connected: boolean;
	showrunnerBaseUrl: string | null;
	showrunnerName: string | null;
	totalApprovedBranded: number;
	syncedCount: number;
	pendingUploadCount: number;
	pendingRegistrationCount: number;
	pendingApprovalCount: number;
	blockedCount: number;
	missingContentDidCount: number;
	activeJob: BrandedUploadJobSnapshot | null;
	lastJob: BrandedUploadJobSnapshot | null;
	error?: string;
}

interface RemoteAssignmentRow {
	contentDid?: string;
	showrunnerDid?: string;
	siteDid?: string;
	status?: string;
	flagged?: boolean;
	sourceWithdrawnAt?: string | null;
	brandedMediaDid?: string | null;
	brandedFileHash?: string | null;
	brandedTitle?: string | null;
	brandedCreatorName?: string | null;
	brandedDescription?: string | null;
}

// Keep a published derivative separate from a cloud-verification receipt. It is
// never evidence for cleanup or approval. Only a manual sync may retry the POST.
type PublishedVariant = {
	variantContentDid: string;
	brandedMediaDid: string;
	storageKey: string;
};
type PendingRegistration = PublishedVariant & {
	reviewKey: string;
	requestId?: string;
};

function fingerprint(parts: unknown[]): string {
	return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function registrationFile(base: string, parent: string, site: string, content: string): string {
	const key = fingerprint([base, ...[parent, site, content].map(didEquivalenceKey)]);
	return join(workstationStateDir(resolveDesktopIntakeRoot()), 'branded-registrations', key + '.json');
}

function readRegistration(path: string): PendingRegistration | null {
	let saved: PendingRegistration;
	try {
		saved = JSON.parse(readFileSync(path, 'utf8'));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw new Error('Cannot read the saved registration. Review the published variant in Showrunner.', { cause: error });
	}
	if (!isCanonicalContentDid(saved?.variantContentDid) || !isCanonicalMediaDid(saved.brandedMediaDid) ||
		typeof saved.storageKey !== 'string' || !saved.storageKey.trim() ||
		typeof saved.reviewKey !== 'string' || (saved.requestId !== undefined && typeof saved.requestId !== 'string')) {
		throw new Error('Incomplete saved registration. Check the published variant in Showrunner.');
	}
	return saved;
}

function registrationNote(saved: PendingRegistration): string {
	return 'Registration pending. Refresh Showrunner before retrying.' +
		(saved.requestId ? ' Request ' + saved.requestId + '.' : '');
}

function registrationReviewKey(
	baseUrl: string, showrunnerDid: string, siteDid: string, contentDid: string,
	item: BrandingReviewItem, fileHash: string, variant: PublishedVariant
): string {
	return fingerprint([
		baseUrl, showrunnerDid, siteDid, contentDid, item.sourceSha256,
		fileHash, item.label, buildBrandedDescription(item),
		variant.variantContentDid, variant.brandedMediaDid, variant.storageKey
	]);
}

const MAX_CONCURRENT_UPLOADS = 2;
const BRANDED_VARIANT_SURFACE_CLASS = 'branded_variant';

export function resolveOriginalContentDid(item: BrandingReviewItem): string | null {
	if (item.contentDid && item.contentDid.startsWith('did:')) return item.contentDid.trim();
	return extractContentDidFromFileName(item.fileName);
}

export function buildBrandedDescription(item: BrandingReviewItem): string {
	const parts: string[] = [];
	if (item.label.handle.trim()) parts.push(item.label.handle.trim());
	if (item.label.template === 'bumper') parts.push('Bumper');
	for (const tag of item.contentTags ?? []) {
		const label = BRANDING_CONTENT_TAG_LABELS[tag as BrandingContentTag];
		if (label) parts.push(label);
	}
	if (item.genre?.trim()) parts.push(item.genre.trim());
	const summary = parts.join(' · ');
	const sourceDesc = item.sourceDescription?.trim() ?? '';
	if (!sourceDesc) return summary;
	if (!summary) return sourceDesc.slice(0, 2000);
	if (sourceDesc.toLowerCase().includes(summary.toLowerCase())) {
		return sourceDesc.slice(0, 2000);
	}
	return `${summary}\n\n${sourceDesc}`.slice(0, 2000);
}

export interface BrandedPublishMetadata {
	title: string;
	surfaceClass: string;
	derivedFrom: string;
	description?: string;
	genre?: string;
	keywords?: string[];
}

export function buildBrandedPublishMetadata(
	item: BrandingReviewItem,
	ricTitle: string,
	originalContentDid: string
): BrandedPublishMetadata {
	const description = buildBrandedDescription(item);
	const genre = item.genre?.trim() || '';
	const seen = new Set<string>();
	const keywords: string[] = [];
	for (const raw of item.keywords ?? []) {
		const trimmed = typeof raw === 'string' ? raw.trim() : '';
		if (!trimmed) continue;
		const key = trimmed.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		keywords.push(trimmed);
	}
	return {
		title: ricTitle,
		surfaceClass: BRANDED_VARIANT_SURFACE_CLASS,
		derivedFrom: originalContentDid,
		...(description ? { description } : {}),
		...(genre ? { genre } : {}),
		...(keywords.length > 0 ? { keywords } : {})
	};
}

function isCanonicalDid(value: string | undefined | null): boolean {
	return isCanonicalContentDid(value);
}

async function extractPosterDataUrl(
	videoPath: string,
	durationSeconds: number | null
): Promise<string | null> {
	const ffmpegBin = process.env.MEDIA_STUDIO_FFMPEG_PATH?.trim() || 'ffmpeg';
	const dur = durationSeconds && durationSeconds > 0 ? durationSeconds : 30;
	const seekSeconds =
		dur < 12 ? Math.max(0.5, dur * 0.25) : Math.min(Math.max(dur * 0.1, 4), 25);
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
			{ encoding: 'buffer', maxBuffer: 4 * 1024 * 1024, timeout: 15_000 }
		);
		if (!stdout || stdout.length < 128) return null;
		return `data:image/jpeg;base64,${stdout.toString('base64')}`;
	} catch {
		return null;
	}
}

async function showrunnerApiFetch(params: {
	url: string;
	init?: RequestInit;
	getSession: () => Promise<StoredDesktopShowrunnerSession>;
	forceRefreshSession: () => Promise<StoredDesktopShowrunnerSession | null>;
	updateSession: (session: StoredDesktopShowrunnerSession) => void;
	fetchFn: typeof fetch;
	signal?: AbortSignal;
	timeoutMs?: number;
	maxAttempts?: number;
}): Promise<Response> {
	const {
		url,
		init = {},
		getSession,
		forceRefreshSession,
		updateSession,
		fetchFn,
		signal,
		timeoutMs = 20_000,
		maxAttempts = 3
	} = params;
	const readOnly = (init.method ?? 'GET').toUpperCase() === 'GET';
	let refreshedOn401 = false;

	return withRetry(
		async () => {
			let session = await getSession();
			const headers = new Headers(init.headers);
			for (const [k, v] of Object.entries(buildDesktopAuthHeaders(session))) {
				headers.set(k, v);
			}
			const reqSignal = signal
				? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
				: AbortSignal.timeout(timeoutMs);

			let res = await fetchFn(url, {
				...init,
				headers,
				redirect: 'error',
				cache: 'no-store',
				signal: reqSignal
			});
			session = absorbDesktopSetCookieRotation(res, session);
			updateSession(session);

			if (readOnly && res.status === 401 && !refreshedOn401 && !signal?.aborted) {
				refreshedOn401 = true;
				try {
					await res.body?.cancel();
				} catch {
					// ignore
				}
				const refreshed = await forceRefreshSession();
				if (refreshed) {
					session = refreshed;
					updateSession(session);
					const retryHeaders = new Headers(init.headers);
					for (const [k, v] of Object.entries(buildDesktopAuthHeaders(session))) {
						retryHeaders.set(k, v);
					}
					const retrySignal = signal
						? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
						: AbortSignal.timeout(timeoutMs);
					res = await fetchFn(url, {
						...init,
						headers: retryHeaders,
						redirect: 'error',
						cache: 'no-store',
						signal: retrySignal
					});
					session = absorbDesktopSetCookieRotation(res, session);
					updateSession(session);
				}
			}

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
			maxAttempts: readOnly ? maxAttempts : 1,
			baseDelayMs: 800,
			maxDelayMs: 8_000,
			signal
		}
	);
}

function isCanonicalScidProdDid(did: string | null | undefined): boolean {
	if (!did?.trim()) return false;
	const parsed = parseOcmeWebvhDid(did);
	return Boolean(parsed && parsed.isScidFirst && parsed.domain !== LEGACY_PROD_DID_DOMAIN);
}

function preferCanonicalDid(
	primary: string | null | undefined,
	secondary: string | null | undefined
): string | null {
	const a = primary?.trim() || null;
	const b = secondary?.trim() || null;
	if (a && isCanonicalScidProdDid(a)) return a;
	if (b && isCanonicalScidProdDid(b)) return b;
	return a || b;
}

const MAX_ASSIGNMENT_PAGES = 50;

function assignmentRowPrecedence(row: RemoteAssignmentRow): number {
	if (
		row.flagged ||
		row.sourceWithdrawnAt ||
		row.status === 'source_withdrawn' ||
		row.status === 'branded_rejected'
	) {
		return 5;
	}
	if (row.status === 'branded_pending_approval') return 4;
	if (row.status === 'branded_approved' && row.brandedMediaDid && row.brandedFileHash) return 3;
	if (
		row.brandedMediaDid ||
		row.brandedFileHash ||
		row.status === 'branded_approved' ||
		row.status === 'archived' ||
		row.status === 'completed'
	) {
		return 2;
	}
	if (row.status === 'in-progress') return 1;
	return 0;
}

function mergeEquivalentAssignmentRow(
	existing: RemoteAssignmentRow,
	incoming: RemoteAssignmentRow
): RemoteAssignmentRow {
	const flagged = Boolean(existing.flagged || incoming.flagged);
	const sourceWithdrawnAt = existing.sourceWithdrawnAt || incoming.sourceWithdrawnAt || null;
	const winner =
		assignmentRowPrecedence(incoming) > assignmentRowPrecedence(existing) ? incoming : existing;
	return {
		...winner,
		...(flagged ? { flagged: true } : {}),
		...(sourceWithdrawnAt ? { sourceWithdrawnAt } : {})
	};
}

export async function fetchAllRemoteAssignments(
	baseUrl: string,
	session: StoredDesktopShowrunnerSession,
	fetchFn: typeof fetch
): Promise<{
	session: StoredDesktopShowrunnerSession;
	byContentDid: Map<string, RemoteAssignmentRow>;
	siteDid: string | null;
	showrunnerDid: string | null;
}> {
	let current = session;
	const byContentDid = new Map<string, RemoteAssignmentRow>();
	const seenExactDids = new Set<string>();
	// Prefer the canonical session DID (verified via /api/session-binding) over
	// potentially stale legacy `prod.ocmeregistry.com` values on historical assignments.
	let siteDid: string | null = session.siteDid?.trim() || null;
	let showrunnerDid: string | null = session.showrunnerDid?.trim() || null;
	const pageSize = 200;

	for (let page = 0; page < MAX_ASSIGNMENT_PAGES; page += 1) {
		const offset = page * pageSize;
		const url = `${baseUrl}/api/showrunner/assignments?limit=${pageSize}${offset > 0 ? `&offset=${offset}` : ''}`;
		const res = await showrunnerApiFetch({
			url,
			getSession: async () => current,
			forceRefreshSession: async () => {
				const refreshed = await refreshDesktopShowrunnerTokens({
					session: current,
					fetchFn
				});
				return refreshed.ok ? refreshed.session : null;
			},
			updateSession: (s) => {
				current = s;
			},
			fetchFn,
			timeoutMs: 15_000,
			maxAttempts: 3
		});
		if (!res.ok) {
			throw new Error(`showrunner_assignments_http_${res.status}_page_${page}`);
		}
		const body = (await res.json()) as { success?: boolean; data?: RemoteAssignmentRow[] };
		if (body?.success !== true || !Array.isArray(body.data) || body.data.length > pageSize) {
			throw new Error('Incomplete assignment page.');
		}
		const rows = body.data;
		for (const row of rows) {
			if (typeof row?.contentDid !== 'string' || !row.contentDid.trim()) {
				throw new Error('Incomplete assignment row.');
			}
			if ((row.siteDid && siteDid && !areWebvhDidsEquivalent(row.siteDid, siteDid)) ||
				(row.showrunnerDid && showrunnerDid && !areWebvhDidsEquivalent(row.showrunnerDid, showrunnerDid))) {
				throw new Error('Assignment belongs to another Showrunner or site.');
			}
			if (row.siteDid) siteDid = preferCanonicalDid(siteDid, row.siteDid);
			if (row.showrunnerDid) showrunnerDid = preferCanonicalDid(showrunnerDid, row.showrunnerDid);
			const exactDid = row.contentDid.trim();
			const key = didEquivalenceKey(exactDid);
			if (!key || seenExactDids.has(exactDid)) throw new Error('Incomplete assignment pagination.');
			seenExactDids.add(exactDid);
			const existing = byContentDid.get(key);
			byContentDid.set(key, existing ? mergeEquivalentAssignmentRow(existing, row) : row);
		}
		if (rows.length < pageSize) break;
		if (page === MAX_ASSIGNMENT_PAGES - 1) throw new Error('Incomplete assignment pagination.');
	}

	if (!siteDid && session.siteDid?.trim()) {
		siteDid = session.siteDid.trim();
	}
	if (!siteDid && showrunnerDid) {
		const slug = session.siteSlug || session.showrunnerSlug;
		const derived = deriveFallbackSiteDid(showrunnerDid, slug);
		if (derived) siteDid = derived;
	}

	return { session: current, byContentDid, siteDid, showrunnerDid };
}

export function matchesVariantReceipt(
	row: RemoteAssignmentRow | undefined,
	contentDid: string,
	sha256: string,
	status: 'branded_pending_approval' | 'branded_approved',
	mediaDid: string
): boolean {
	return Boolean(
		row &&
		areWebvhDidsEquivalent(row.contentDid, contentDid) &&
		row.status === status &&
		isCanonicalMediaDid(mediaDid) && mediaDid === mediaDid.trim() &&
		row.brandedMediaDid === mediaDid &&
		/^[a-f0-9]{64}$/u.test(sha256) &&
		typeof row.brandedFileHash === 'string' &&
		row.brandedFileHash.toLowerCase() === sha256
	);
}

export function confirmedPendingVariant(
	row: RemoteAssignmentRow | undefined,
	contentDid: string,
	fileHash: string,
	mediaDid: string
): { mediaDid: string; fileHash: string } {
	if (!matchesVariantReceipt(row, contentDid, fileHash, 'branded_pending_approval', mediaDid)) {
		const received = row?.brandedMediaDid;
		const observed = isCanonicalMediaDid(received)
			? received
			: 'missing or invalid';
		throw new Error(
			`Pending variant unconfirmed. Expected ${mediaDid}, received ${observed}. Check Showrunner before retrying.`
		);
	}
	// Keep the caller's independently established DID, never one substituted by a response.
	return { mediaDid, fileHash };
}

export function brandedVariantAction(
	row: RemoteAssignmentRow | undefined,
	contentDid: string,
	fileHash: string,
	item: BrandingReviewItem
): 'upload' | 'already_synced' | 'hold' {
	if (!row) return 'upload';
	if (row.flagged || row.sourceWithdrawnAt || !areWebvhDidsEquivalent(row.contentDid, contentDid)) return 'hold';
	if (
		row.brandedMediaDid &&
		matchesVariantReceipt(row, contentDid, fileHash, 'branded_approved', row.brandedMediaDid) &&
		isRemoteUpToDate(row, fileHash, item)
	) return 'already_synced';
	// Never adopt an unconfirmed DID from a later poll or re-register over an
	// existing variant. Only an active, empty assignment can accept a new upload.
	if ((row.status === 'assigned' || row.status === 'in-progress') &&
		!row.brandedMediaDid && !row.brandedFileHash) return 'upload';
	return 'hold';
}

export function isRemoteUpToDate(
	remote: RemoteAssignmentRow | undefined,
	localBrandedSha256: string,
	item: BrandingReviewItem
): boolean {
	if (!remote) return false;
	if (remote.status !== 'branded_approved' || !isCanonicalMediaDid(remote.brandedMediaDid)) return false;
	if (!remote.brandedFileHash || remote.brandedFileHash.toLowerCase() !== localBrandedSha256.toLowerCase()) {
		return false;
	}
	return matchesRemoteLabel(remote, item);
}

function matchesRemoteLabel(row: RemoteAssignmentRow, item: BrandingReviewItem): boolean {
	return (row.brandedTitle?.trim() ?? '') === item.label.title.trim() &&
		(row.brandedCreatorName?.trim() ?? '') === item.label.artist.trim();
}

// A matching pending variant is still held for review. Neither a poll nor a
// new upload job can substitute a different media DID for a saved publication.
function syncDisposition(
	row: RemoteAssignmentRow | undefined, contentDid: string, fileHash: string,
	item: BrandingReviewItem, saved: PendingRegistration | null
) {
	const action = brandedVariantAction(row, contentDid, fileHash, item);
	if (action === 'upload' && saved) return row ? 'retry_registration' : 'hold';
	if (saved && row?.brandedMediaDid !== saved.brandedMediaDid) return 'hold';
	if (row?.brandedMediaDid && !row.flagged && !row.sourceWithdrawnAt &&
		matchesVariantReceipt(row, contentDid, fileHash, 'branded_pending_approval', row.brandedMediaDid) &&
		matchesRemoteLabel(row, item)) return 'pending_approval';
	return action;
}

export class ShowrunnerBrandedUploadManager {
	private activeJob: BrandedUploadJobSnapshot | null = null;
	private lastJob: BrandedUploadJobSnapshot | null = null;
	private abortController: AbortController | null = null;
	private starting = false;
	private readonly sessionRefreshFlight = new SingleFlight<StoredDesktopShowrunnerSession>();
	private completionListeners = new Set<(job: BrandedUploadJobSnapshot) => void>();

	onJobCompleted(listener: (job: BrandedUploadJobSnapshot) => void): () => void {
		this.completionListeners.add(listener);
		return () => {
			this.completionListeners.delete(listener);
		};
	}

	private emitJobCompleted(job: BrandedUploadJobSnapshot): void {
		const snapshot = structuredClone(job);
		for (const listener of this.completionListeners) {
			try {
				listener(snapshot);
			} catch {
				// Listener error must never disrupt upload manager state
			}
		}
	}

	getActiveUploadPaths(): string[] {
		if (!this.activeJob || this.activeJob.status !== 'running') return [];
		return this.activeJob.items
			.filter((item) => item.brandedPath)
			.map((item) => item.brandedPath);
	}

	private recomputeCounts(job: BrandedUploadJobSnapshot): void {
		let queued = 0;
		let active = 0;
		let uploaded = 0;
		let registrationPending = 0;
		let alreadySynced = 0;
		let skipped = 0;
		let failed = 0;
		for (const item of job.items) {
			switch (item.phase) {
				case 'queued':
					queued += 1;
					break;
				case 'checking':
				case 'uploading':
				case 'publishing':
				case 'registering':
				case 'approving':
					active += 1;
					break;
				case 'registration_pending':
					registrationPending += 1;
					break;
				case 'completed':
					uploaded += 1;
					break;
				case 'already_synced':
					alreadySynced += 1;
					break;
				case 'skipped':
				case 'cancelled':
					skipped += 1;
					break;
				case 'failed':
					failed += 1;
					break;
			}
		}
		job.counts = {
			total: job.items.length,
			queued,
			active,
			uploaded,
			registrationPending,
			alreadySynced,
			skipped,
			failed
		};
	}

	getActiveJob(): BrandedUploadJobSnapshot | null {
		return this.activeJob ? structuredClone(this.activeJob) : null;
	}

	getLastJob(): BrandedUploadJobSnapshot | null {
		return this.lastJob ? structuredClone(this.lastJob) : null;
	}

	cancel(): boolean {
		if (!this.activeJob || !this.abortController) return false;
		this.abortController.abort();
		for (const item of this.activeJob.items) {
			if (item.phase === 'queued') {
				item.phase = 'cancelled';
				item.message = 'Cancelled by operator.';
				item.updatedAt = new Date().toISOString();
			}
		}
		this.activeJob.status = 'cancelled';
		this.activeJob.completedAt = new Date().toISOString();
		this.recomputeCounts(this.activeJob);
		this.lastJob = structuredClone(this.activeJob);
		return true;
	}

	async inspectSyncSummary(
		runtime: Record<string, unknown> = {},
		fetchFn: typeof fetch = fetch
	): Promise<BrandedLibrarySyncSummary> {
		const rawSession = readStoredDesktopSession();
		const list = listBrandingReviews(runtime);
		const approvedBranded = list.items.filter(
			(item) => !item.isTest && item.decision === 'approved' && Boolean(item.brandedPath && existsSync(item.brandedPath))
		);

		if (!rawSession?.showrunnerBaseUrl) {
			return {
				connected: false,
				showrunnerBaseUrl: null,
				showrunnerName: null,
				totalApprovedBranded: approvedBranded.length,
				syncedCount: 0,
				pendingUploadCount: 0,
				pendingRegistrationCount: 0,
				pendingApprovalCount: 0,
				blockedCount: 0,
				missingContentDidCount: approvedBranded.filter((i) => !resolveOriginalContentDid(i)).length,
				activeJob: this.getActiveJob(),
				lastJob: this.getLastJob()
			};
		}

		const fresh = await ensureFreshDesktopSession({ session: rawSession, fetchFn });
		const session = fresh.ok ? fresh.session : rawSession;
		const baseUrl = session.showrunnerBaseUrl!.replace(/\/+$/u, '');

		let syncedCount = 0;
		let pendingApprovalCount = 0;
		let pendingUploadCount = 0;
		let pendingRegistrationCount = 0;
		let blockedCount = 0;
		let missingContentDidCount = 0;
		let error: string | undefined;

		try {
			const remote = await fetchAllRemoteAssignments(baseUrl, session, fetchFn);
			const { showrunnerDid, siteDid } = remote;
			if (!showrunnerDid || !siteDid) {
				throw new Error('Could not resolve Showrunner DID / Site DID from connected Showrunner.');
			}
			for (const item of approvedBranded) {
				const did = resolveOriginalContentDid(item);
				if (!did) {
					missingContentDidCount += 1;
					continue;
				}
				try {
					if (!item.brandedPath || (item.showrunnerBaseUrl &&
						item.showrunnerBaseUrl.replace(/\/+$/u, '') !== baseUrl)) {
						blockedCount += 1;
						continue;
					}
					const row = remote.byContentDid.get(didEquivalenceKey(did));
					const localSha = await inventoryFileSha256(item.brandedPath);
					const saved = readRegistration(registrationFile(baseUrl, showrunnerDid, siteDid, did));
					if ((item.brandedSha256 && item.brandedSha256 !== localSha) ||
						(saved && saved.reviewKey !== registrationReviewKey(baseUrl, showrunnerDid,
							siteDid, row?.contentDid?.trim() || did, item, localSha, saved))) {
						blockedCount += 1;
						continue;
					}
					switch (syncDisposition(row, did, localSha, item, saved)) {
						case 'already_synced': syncedCount += 1; break;
						case 'pending_approval': pendingApprovalCount += 1; break;
						case 'retry_registration': pendingRegistrationCount += 1; break;
						case 'upload': pendingUploadCount += 1; break;
						case 'hold': blockedCount += 1; break;
					}
				} catch {
					// An unreadable file or registration must never trigger an automatic upload.
					blockedCount += 1;
				}
			}
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		}

		return {
			connected: true,
			showrunnerBaseUrl: baseUrl,
			showrunnerName: session.showrunnerName || session.siteLabel || baseUrl,
			totalApprovedBranded: approvedBranded.length,
			syncedCount,
			pendingUploadCount,
			pendingRegistrationCount,
			pendingApprovalCount,
			blockedCount,
			missingContentDidCount,
			activeJob: this.getActiveJob(),
			lastJob: this.getLastJob(),
			...(error ? { error } : {})
		};
	}

	async startUpload(options: {
		runtime?: Record<string, unknown>;
		sourceShas?: string[];
		autoApprove?: boolean;
		trigger?: BrandedUploadJobSnapshot['trigger'];
		compId?: string | null;
		fetchFn?: typeof fetch;
	} = {}): Promise<BrandedUploadJobSnapshot> {
		if (this.activeJob && this.activeJob.status === 'running') {
			return this.getActiveJob()!;
		}
		if (this.starting) {
			throw new Error('branded_upload_already_starting');
		}
		this.starting = true;
		try {
			const fetchFn = options.fetchFn ?? fetch;
			const rawSession = readStoredDesktopSession();
			if (!rawSession?.showrunnerBaseUrl) {
				throw new Error('showrunner_not_connected');
			}
			const fresh = await ensureFreshDesktopSession({ session: rawSession, fetchFn });
			const session = fresh.ok ? fresh.session : rawSession;
			const baseUrl = session.showrunnerBaseUrl!.replace(/\/+$/u, '');
			const gatewayUrl = PLANE_HOSTS[session.plane].gateway;

			const reviewList = listBrandingReviews(options.runtime ?? {});
			const shaFilter = options.sourceShas?.length ? new Set(options.sourceShas) : null;
			const selected = reviewList.items.filter((item) => {
				if (item.isTest) return false;
				if (item.decision !== 'approved') return false;
				if (!item.brandedPath || !existsSync(item.brandedPath)) return false;
				if (shaFilter && !shaFilter.has(item.sourceSha256)) return false;
				return true;
			});

			const now = new Date().toISOString();
			const job: BrandedUploadJobSnapshot = {
				id: `branded-upload-${randomUUID().slice(0, 8)}`,
				status: 'running',
				showrunnerBaseUrl: baseUrl,
				showrunnerDid: session.showrunnerDid,
				siteDid: null,
				// Remote approval remains a separate Showrunner review for every trigger.
				autoApprove: false,
				trigger: options.trigger ?? 'manual',
				compId: options.compId ?? null,
				startedAt: now,
				completedAt: null,
				counts: {
					total: selected.length,
					queued: selected.length,
					active: 0,
					uploaded: 0,
					registrationPending: 0,
					alreadySynced: 0,
					skipped: 0,
					failed: 0
				},
				items: selected.map((item) => ({
					sourceSha256: item.sourceSha256,
					contentDid: resolveOriginalContentDid(item),
					title: item.label.title,
					artist: item.label.artist,
					handle: item.label.handle,
					brandedPath: item.brandedPath!,
					brandedSha256: null,
					phase: 'queued',
					percent: 0,
					updatedAt: now
				})),
				error: null
			};

			const controller = new AbortController();
			this.activeJob = job;
			this.abortController = controller;

			if (selected.length === 0) {
				job.status = 'completed';
				job.completedAt = new Date().toISOString();
				this.lastJob = structuredClone(job);
				this.activeJob = null;
				this.abortController = null;
				return structuredClone(job);
			}

			// Run asynchronously in the background so API callers get immediate 202 + progress polling
			void this.runJob(job, selected, session, baseUrl, gatewayUrl, fetchFn, controller);
			return this.getActiveJob()!;
		} finally {
			this.starting = false;
		}
	}

	private async runJob(
		job: BrandedUploadJobSnapshot,
		selected: BrandingReviewItem[],
		initialSession: StoredDesktopShowrunnerSession,
		baseUrl: string,
		gatewayUrl: string,
		fetchFn: typeof fetch,
		controller: AbortController
	): Promise<void> {
		const signal = controller.signal;
		try {
			let hydratedSession = initialSession;
			if (
				!isCanonicalScidProdDid(hydratedSession.siteDid) ||
				!isCanonicalScidProdDid(hydratedSession.showrunnerDid)
			) {
				hydratedSession =
					(await hydrateLegacyDesktopSessionDid({ session: hydratedSession, fetchFn })) ??
					hydratedSession;
			}
			const remote = await fetchAllRemoteAssignments(baseUrl, hydratedSession, fetchFn);
			let latestSession = remote.session;
			const showrunnerDid = preferCanonicalDid(remote.showrunnerDid, latestSession.showrunnerDid);
			const siteDid = preferCanonicalDid(remote.siteDid, latestSession.siteDid);
			job.showrunnerDid = showrunnerDid;
			job.siteDid = siteDid;

			if (!showrunnerDid || !siteDid) {
				throw new Error('Could not resolve Showrunner DID / Site DID from connected Showrunner.');
			}

			const itemBySha = new Map(selected.map((i) => [i.sourceSha256, i]));
			let cursor = 0;

			const worker = async () => {
				while (cursor < job.items.length) {
					if (signal.aborted) return;
					const statusRow = job.items[cursor++];
					const reviewItem = itemBySha.get(statusRow.sourceSha256);
					if (!reviewItem) continue;

					await this.processSingleItem({
						job,
						statusRow,
						reviewItem,
						remoteAssignments: remote.byContentDid,
						getSession: () =>
							this.sessionRefreshFlight.run('fresh', async () => {
								const refreshed = await ensureFreshDesktopSession({
									session: latestSession,
									fetchFn
								});
								if (refreshed.ok) latestSession = refreshed.session;
								return latestSession;
							}),
						forceRefreshSession: () =>
							this.sessionRefreshFlight.run('force-refresh', async () => {
								const disk = readStoredDesktopSession();
								const pinnedOrigin = baseUrl.replace(/\/+$/u, '').toLowerCase();
								const diskOrigin = disk?.showrunnerBaseUrl?.replace(/\/+$/u, '').toLowerCase();
								const baseForRefresh =
									disk && diskOrigin === pinnedOrigin ? disk : latestSession;
								const refreshed = await refreshDesktopShowrunnerTokens({
									session: baseForRefresh,
									fetchFn
								});
								if (refreshed.ok) {
									const refreshedOrigin = refreshed.session.showrunnerBaseUrl
										?.replace(/\/+$/u, '')
										.toLowerCase();
									if (refreshedOrigin === pinnedOrigin) {
										latestSession = refreshed.session;
									}
								}
								return latestSession;
							}),
						updateSession: (s) => {
							latestSession = s;
						},
						baseUrl,
						gatewayUrl,
						showrunnerDid,
						siteDid,
						fetchFn,
						signal
					});
					this.recomputeCounts(job);
				}
			};

			await Promise.all(
				Array.from({ length: Math.min(MAX_CONCURRENT_UPLOADS, job.items.length) }, () => worker())
			);

			this.recomputeCounts(job);
			if (signal.aborted) {
				job.status = 'cancelled';
			} else if (job.counts.failed > 0) {
				job.status = 'completed_with_errors';
			} else if (job.counts.registrationPending > 0 || job.counts.skipped > 0) {
				job.status = 'completed_with_pending';
			} else {
				job.status = 'completed';
			}
			job.completedAt = new Date().toISOString();
			logger.info('showrunner_branded_upload_job_finished', {
				jobId: job.id,
				status: job.status,
				total: job.counts.total,
				uploaded: job.counts.uploaded,
				registrationPending: job.counts.registrationPending,
				alreadySynced: job.counts.alreadySynced,
				skipped: job.counts.skipped,
				failed: job.counts.failed
			});
		} catch (cause) {
			job.status = 'failed';
			job.error = cause instanceof Error ? cause.message : String(cause);
			job.completedAt = new Date().toISOString();
			for (const item of job.items) {
				if (item.phase === 'queued') {
					item.phase = 'failed';
					item.error = job.error;
					item.updatedAt = job.completedAt;
				}
			}
			this.recomputeCounts(job);
			logger.error('showrunner_branded_upload_job_failed', {
				jobId: job.id,
				error: job.error
			});
		} finally {
			this.lastJob = structuredClone(job);
			if (this.activeJob?.id === job.id) {
				this.activeJob = null;
			}
			if (this.abortController === controller) {
				this.abortController = null;
			}
			this.emitJobCompleted(job);
		}
	}

	private async processSingleItem(params: {
		job: BrandedUploadJobSnapshot;
		statusRow: BrandedUploadItemStatus;
		reviewItem: BrandingReviewItem;
		remoteAssignments: Map<string, RemoteAssignmentRow>;
		getSession: () => Promise<StoredDesktopShowrunnerSession>;
		forceRefreshSession: () => Promise<StoredDesktopShowrunnerSession>;
		updateSession: (session: StoredDesktopShowrunnerSession) => void;
		baseUrl: string;
		gatewayUrl: string;
		showrunnerDid: string;
		siteDid: string;
		fetchFn: typeof fetch;
		signal: AbortSignal;
	}): Promise<void> {
		const {
			job,
			statusRow,
			reviewItem,
			remoteAssignments,
			getSession,
			forceRefreshSession,
			updateSession,
			baseUrl,
			gatewayUrl,
			showrunnerDid,
			siteDid,
			fetchFn,
			signal
		} = params;

		const touch = (patch: Partial<BrandedUploadItemStatus>) => {
			Object.assign(statusRow, patch, { updatedAt: new Date().toISOString() });
			this.recomputeCounts(job);
		};

		try {
			if (reviewItem.showrunnerBaseUrl &&
				reviewItem.showrunnerBaseUrl.replace(/\/+$/u, '') !== baseUrl) {
				throw new Error('Switch to the Showrunner connection that owns this source.');
			}
			const originalContentDid = statusRow.contentDid;
			if (!originalContentDid) {
				touch({
					phase: 'skipped',
					percent: 100,
					message: 'Local-only clip without Showrunner Content DID.'
				});
				return;
			}

			touch({ phase: 'checking', percent: 2, message: 'Checking Showrunner library state…' });
			const filePath = statusRow.brandedPath;
			const st = statSync(filePath);
			if (!st.isFile() || st.size <= 0) {
				throw new Error('Branded output file is missing or empty.');
			}
			const localBrandedSha256 = sha256FileSync(filePath);
			if (reviewItem.brandedSha256 && reviewItem.brandedSha256 !== localBrandedSha256) {
				throw new Error('Branded output changed after review. Render and review the file again.');
			}
			statusRow.brandedSha256 = localBrandedSha256;

			const existingRemote = remoteAssignments.get(didEquivalenceKey(originalContentDid));
			let remoteAssignmentContentDid = existingRemote?.contentDid?.trim() || originalContentDid;
			const path = registrationFile(baseUrl, showrunnerDid, siteDid, originalContentDid);
			const saved = readRegistration(path);
			const action = syncDisposition(existingRemote, originalContentDid, localBrandedSha256, reviewItem, saved);
			// A fresh read may differ from the summary shown when Verify was clicked.
			// Verification can update the local ledger but must never initiate remote writes.
			if (job.trigger === 'verify' && action !== 'already_synced') {
				touch({ phase: 'skipped', percent: 100, message: 'No matching approved variant in Showrunner.' });
				return;
			}
			const reviewKey = (variant: PublishedVariant) => registrationReviewKey(
				baseUrl, showrunnerDid, siteDid, remoteAssignmentContentDid, reviewItem, localBrandedSha256, variant
			);
			if (saved) {
				if (saved.reviewKey !== reviewKey(saved)) {
					throw new Error('The review or site changed. Resolve the previous registration in Showrunner first.');
				}
				if (action === 'pending_approval' || action === 'already_synced') {
					rmSync(path);
				} else if (action === 'retry_registration' && job.trigger !== 'manual') {
					touch({
						phase: 'registration_pending', percent: 98, brandedMediaDid: saved.brandedMediaDid,
						message: registrationNote(saved)
					});
					return;
				}
			}
			if (action === 'hold' || action === 'pending_approval') {
				touch({
					phase: 'skipped',
					percent: 100,
					message: action === 'pending_approval'
						? 'Already registered. Review and approve the pending variant in Showrunner.'
						: 'Check the assignment and review the exact variant in Showrunner before syncing.'
				});
				return;
			}
			if (action === 'already_synced') {
				touch({
					phase: 'already_synced',
					percent: 100,
					brandedMediaDid: existingRemote?.brandedMediaDid ?? undefined,
					message: 'Already uploaded & approved in Showrunner Branded Library.'
				});
				try {
					recordCloudVerifiedBranded(resolveDesktopIntakeRoot(), {
						sourcePath: reviewItem.filePath,
						brandedPath: filePath,
						brandedIdentity: brandedFileIdentity(st),
						brandedSha256: localBrandedSha256,
						contentDid: originalContentDid,
						title: reviewItem.label.title,
						creatorName: reviewItem.label.artist,
						verifiedAt: new Date().toISOString()
					});
				} catch {
					// Non-fatal
				}
				return;
			}

			let session = await getSession();

			// Ensure an assignment row exists on the Showrunner before registering
			if (!existingRemote) {
				const assignRes = await showrunnerApiFetch({
					url: `${baseUrl}/api/showrunner/content/assign`,
					init: {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({
							contentDids: [originalContentDid],
							assignedTo: session.email,
							notes: 'Auto-assigned by Showrunner Media Studio for branded broadcast upload.'
						})
					},
					getSession,
					forceRefreshSession,
					updateSession,
					fetchFn,
					signal,
					timeoutMs: 15_000,
					maxAttempts: 1
				});
				if (!assignRes.ok || (await assignRes.json().catch(() => null))?.success !== true) {
					throw new Error('Assignment unconfirmed. Check Showrunner before retrying.');
				}
				const check = await fetchAllRemoteAssignments(baseUrl, await getSession(), fetchFn);
				const assigned = check.byContentDid.get(didEquivalenceKey(originalContentDid));
				if (!assigned?.contentDid || brandedVariantAction(assigned, originalContentDid, localBrandedSha256, reviewItem) !== 'upload') {
					throw new Error('No empty active assignment confirmed. Check Showrunner before retrying.');
				}
				remoteAssignmentContentDid = assigned.contentDid;
				updateSession(check.session);
			}

			if (signal.aborted) {
				touch({ phase: 'cancelled', message: 'Cancelled by operator.' });
				return;
			}

			{
				const resolvedDurationSeconds =
					typeof reviewItem.durationSeconds === 'number' &&
					Number.isFinite(reviewItem.durationSeconds) &&
					reviewItem.durationSeconds > 0
						? reviewItem.durationSeconds
						: await probeDurationSeconds(filePath);
				if (
					resolvedDurationSeconds === null ||
					!Number.isFinite(resolvedDurationSeconds) ||
					resolvedDurationSeconds <= 0
				) {
					throw new Error(
						'Could not probe branded video duration (ffprobe returned no valid duration). Aborting before upload because RIC Gateway requires durationSeconds > 0.'
					);
				}
				const thumbnailBase64 = await extractPosterDataUrl(filePath, resolvedDurationSeconds);
				if (saved) {
					await register(saved);
					return;
				}
				session = await getSession();

				const ricTitle = `${reviewItem.label.title.trim()} (Branded)`;
				const fileName = basename(filePath);

				touch({ phase: 'uploading', percent: 5, message: 'Uploading branded video to RIC Gateway…' });

				const gatewayFetch: typeof fetch = async (resource, init = {}) => {
					session = await getSession();
					const urlStr = typeof resource === 'string' ? resource : resource instanceof URL ? resource.href : resource.url;
					const headers = new Headers(resource instanceof Request ? resource.headers : undefined);
					for (const [key, value] of new Headers(init.headers).entries()) {
						headers.set(key, value);
					}
					headers.set('Authorization', `Bearer ${session.accessToken}`);
					headers.set('X-Showrunner-DID', showrunnerDid);
					headers.set('X-Source-Site-DID', siteDid);
					headers.set('X-Upload-Surface-Class', BRANDED_VARIANT_SURFACE_CLASS);
					headers.set('X-Upload-Derived-From', originalContentDid);

					let urlPath = urlStr;
					try {
						urlPath = new URL(urlStr).pathname;
					} catch {
						// keep raw string
					}
					const pipelineHandlesRetries =
						urlPath === '/api/upload/chunk' ||
						urlPath === '/api/upload/check-duplicate' ||
						urlPath === '/api/upload/finalize/status';
					const requestInit = init;
					const perAttemptTimeoutMs = urlPath === '/api/upload/chunk' ? 180_000 : 60_000;
					const buildAttemptSignal = () => {
						const signals: AbortSignal[] = [AbortSignal.timeout(perAttemptTimeoutMs)];
						if (signal) signals.push(signal);
						if (requestInit.signal) signals.push(requestInit.signal);
						return AbortSignal.any(signals);
					};

					// Never replay init, finalize or publish after an ambiguous response.
					// The upload pipeline handles its own chunk and duplicate checks.
					const method = init.method ?? (resource instanceof Request ? resource.method : 'GET');
					if (method.toUpperCase() !== 'GET') {
						return fetchFn(resource, { ...requestInit, headers, redirect: 'error', signal: buildAttemptSignal() });
					}
					const isStreamBody =
						typeof ReadableStream !== 'undefined' && requestInit.body instanceof ReadableStream;
					let refreshedOn401 = false;
					return withRetry(
						async () => {
							let res = await fetchFn(resource, {
								...requestInit,
								headers,
								redirect: 'error',
								signal: buildAttemptSignal()
							});
							if (res.status === 401 && !isStreamBody && !refreshedOn401 && !signal.aborted) {
								refreshedOn401 = true;
								try {
									await res.body?.cancel();
								} catch {
									// ignore
								}
								session = await forceRefreshSession();
								headers.set('Authorization', `Bearer ${session.accessToken}`);
								res = await fetchFn(resource, {
									...requestInit,
									headers,
									redirect: 'error',
									signal: buildAttemptSignal()
								});
							}
							if (!res.ok && !isStreamBody && !pipelineHandlesRetries) {
								const info = classifyHttpStatus(
									res.status,
									res.headers.get('retry-after'),
									urlStr
								);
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
							maxAttempts: isStreamBody || pipelineHandlesRetries ? 1 : 4,
							baseDelayMs: 900,
							maxDelayMs: 12_000,
							signal
						}
					);
				};

				let lastProgressAtMs = Date.now();
				const pipeline = new UploadPipeline({
					gatewayUrl,
					accessToken: session.accessToken,
					fetchFn: gatewayFetch,
					persistence: 'none',
					continuousNetworkRecovery: false,
					maxRetries: 4,
					uploadCorrelationId: `studio-branded-${localBrandedSha256.slice(0, 24)}`,
					onPipelineProgress: (event) => {
						lastProgressAtMs = Date.now();
						const pct = Math.min(95, Math.max(5, Math.round(event.percent * 100)));
						touch({ phase: 'uploading', percent: pct });
					}
				} as ConstructorParameters<typeof UploadPipeline>[0]);

				const file = ricDiskSource(filePath, fileName, 'video/mp4', localBrandedSha256);
				const handle = pipeline.start(file, {
					title: ricTitle,
					filename: fileName,
					mimeType: 'video/mp4',
					fileSize: file.size,
					...(resolvedDurationSeconds && resolvedDurationSeconds > 0
						? { durationSeconds: resolvedDurationSeconds }
						: {}),
					...(thumbnailBase64 ? { thumbnailBase64 } : {})
				});
				let stalledUpload = false;
				const STALL_MS = 240_000;
				const stallCheckTimer = setInterval(() => {
					if (Date.now() - lastProgressAtMs > STALL_MS) {
						stalledUpload = true;
						handle.cancel();
					}
				}, 15_000);
				stallCheckTimer.unref?.();
				const onAbort = () => handle.cancel();
				signal.addEventListener('abort', onAbort, { once: true });
				let uploaded;
				try {
					uploaded = await handle.complete;
				} catch (uploadErr) {
					if (stalledUpload && !signal.aborted) {
						throw new Error(
							`Upload stalled with no progress for ${Math.round(STALL_MS / 1000)}s.`,
							{ cause: uploadErr }
						);
					}
					throw uploadErr;
				} finally {
					clearInterval(stallCheckTimer);
					signal.removeEventListener('abort', onAbort);
				}

				if (signal.aborted) {
					touch({ phase: 'cancelled', message: 'Cancelled during upload.' });
					return;
				}
				if (!uploaded.contentDid || !uploaded.storageKey || !uploaded.fileHash) {
					throw new Error('RIC upload finished without contentDid, storageKey, or fileHash.');
				}

				if (uploaded.fileHash.toLowerCase() !== localBrandedSha256) {
					throw new Error('Uploaded bytes do not match the reviewed file.');
				}
				if (!isCanonicalDid(uploaded.contentDid)) {
					touch({ phase: 'publishing', percent: 97, message: 'Publishing branded variant to Registry…' });
				}
				// Canonical content is read back by the pipeline. A failure never authorizes a fallback POST.
				const published = await pipeline.publish(
					uploaded.contentDid,
					buildBrandedPublishMetadata(reviewItem, ricTitle, originalContentDid) as never
				);
				const brandedMediaDid = published.mediaDid;
				if (published.status !== 'active' || !isCanonicalContentDid(published.contentDid) ||
					!isCanonicalMediaDid(brandedMediaDid) || brandedMediaDid.trim() !== brandedMediaDid ||
					(isCanonicalContentDid(uploaded.contentDid) &&
						!areWebvhDidsEquivalent(uploaded.contentDid, published.contentDid))) {
					throw new Error('Cannot confirm the active content and media DIDs. Check the saved upload before continuing.');
				}

				// Save before dispatch so a lost response or desktop restart cannot publish twice.
				const variant = { variantContentDid: published.contentDid, brandedMediaDid, storageKey: uploaded.storageKey };
				const publication = { ...variant, reviewKey: reviewKey(variant) };
				writeJsonAtomicSync(path, publication, 0o600);
				await register(publication);

				async function register(publication: PendingRegistration) {
					const { variantContentDid, brandedMediaDid, storageKey } = publication;
					touch({ phase: 'registering', percent: 98, message: 'Registering in Showrunner Branded Library…' });
					const registerRes = await showrunnerApiFetch({
						url: `${baseUrl}/api/showrunner/branded/register`,
						init: {
							method: 'POST',
							headers: { 'content-type': 'application/json' },
							body: JSON.stringify({
								originalContentDid: remoteAssignmentContentDid,
								variantContentDid,
								brandedMediaDid,
								brandedFileHash: localBrandedSha256,
								brandedStorageKey: storageKey,
								brandedTitle: reviewItem.label.title.trim(),
								brandedCreatorName: reviewItem.label.artist.trim(),
								brandedDescription: buildBrandedDescription(reviewItem),
								brandedDurationSeconds: resolvedDurationSeconds ?? null,
								...(thumbnailBase64 ? { thumbnailBase64 } : {})
							})
						},
						getSession,
						forceRefreshSession,
						updateSession,
						fetchFn,
						signal,
						timeoutMs: 20_000,
						maxAttempts: 1
					});
					if (!registerRes.ok) {
						const errBody = await registerRes.text().catch(() => '');
						throw new Error(`Showrunner register failed (HTTP ${registerRes.status}): ${errBody.slice(0, 180)}`);
					}
					const receipt = (await registerRes.json().catch(() => null)) as {
						success?: boolean;
						confirmed?: boolean;
						pending?: boolean;
						originalContentDid?: string;
						variantContentDid?: string;
						brandedMediaDid?: string;
						registeredMediaDid?: string;
						brandedFileHash?: string;
						siteDid?: string;
						requestId?: string;
						assignment?: RemoteAssignmentRow;
					} | null;
					const matchesRequest =
						receipt?.originalContentDid === remoteAssignmentContentDid &&
						receipt.brandedMediaDid === brandedMediaDid &&
						receipt.siteDid === siteDid &&
						typeof receipt.requestId === 'string' && receipt.requestId.trim().length > 0;
					if (registerRes.status === 202) {
						// Registry has the media, but Showrunner cannot see the variant yet.
						// A pending response cannot authorize automatic retry or approval.
						if (!matchesRequest || receipt?.pending !== true ||
							receipt.confirmed !== false || receipt.success !== false) {
							throw new Error('Cannot verify pending registration. Check Showrunner before retrying.');
						}
						const awaiting = { ...publication, requestId: receipt.requestId };
						writeJsonAtomicSync(path, awaiting, 0o600);
						touch({
							phase: 'registration_pending',
							percent: 98,
							brandedMediaDid,
							message: registrationNote(awaiting)
						});
						return;
					}
					// Older Showrunners return only success and an assignment. Modern
					// receipts must confirm the published content and the exact media.
					const modern = receipt && [
						'confirmed', 'pending', 'variantContentDid', 'registeredMediaDid',
						'brandedFileHash', 'originalContentDid', 'brandedMediaDid', 'siteDid'
					].some((field) => Object.hasOwn(receipt, field));
					if (registerRes.status !== 200 || receipt?.success !== true ||
						(modern && (!matchesRequest || receipt.confirmed !== true || receipt.pending !== false ||
							receipt.variantContentDid !== variantContentDid ||
							receipt.registeredMediaDid !== brandedMediaDid ||
							receipt.brandedFileHash?.toLowerCase() !== localBrandedSha256)) ||
						(receipt.assignment?.showrunnerDid && !areWebvhDidsEquivalent(receipt.assignment.showrunnerDid, showrunnerDid)) ||
						(receipt.assignment?.siteDid && !areWebvhDidsEquivalent(receipt.assignment.siteDid, siteDid))) {
						throw new Error('Registration did not confirm the pending reviewed variant. Check Showrunner before retrying.');
					}
					const pending = confirmedPendingVariant(
						receipt.assignment,
						remoteAssignmentContentDid,
						localBrandedSha256,
						brandedMediaDid
					);
					rmSync(path);
					touch({
						phase: 'completed',
						percent: 100,
						brandedMediaDid: pending.mediaDid,
						message: 'Uploaded and registered. Review and approve the pending variant in Showrunner.'
					});
				}
			}
		} catch (cause) {
			if (signal.aborted) {
				touch({
					phase: 'cancelled',
					error: undefined,
					message: 'Cancelled by operator.'
				});
				return;
			}
			touch({
				phase: 'failed',
				error: cause instanceof Error ? cause.message : String(cause),
				message: undefined
			});
		}
	}
}

let singleton: ShowrunnerBrandedUploadManager | null = null;

export function getShowrunnerBrandedUploadManager(): ShowrunnerBrandedUploadManager {
	if (!singleton) singleton = new ShowrunnerBrandedUploadManager();
	return singleton;
}
