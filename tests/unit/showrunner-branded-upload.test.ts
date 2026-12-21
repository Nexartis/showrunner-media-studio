// SPDX-License-Identifier: MIT
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrandingReviewItem } from '../../src/lib/server/branding-service';
import { sha256FileSync } from '../../src/lib/server/branding-inventory';
import {
	ShowrunnerBrandedUploadManager,
	type BrandedUploadJobSnapshot,
	brandedVariantAction,
	buildBrandedDescription,
	buildBrandedPublishMetadata,
	confirmedPendingVariant,
	isRemoteUpToDate,
	matchesVariantReceipt,
	resolveOriginalContentDid
} from '../../src/lib/server/showrunner-branded-upload';

const fixture = vi.hoisted(() => ({
	items: [] as BrandingReviewItem[],
	cloud: vi.fn()
}));
vi.mock('../../src/lib/server/disk-hygiene', async (original) => ({
	...(await original<typeof import('../../src/lib/server/disk-hygiene')>()),
	recordCloudVerifiedBranded: fixture.cloud
}));
vi.mock('../../src/lib/server/local-showrunner-session', () => ({
	readStoredDesktopSession: () => ({
		plane: 'dev', showrunnerBaseUrl: 'https://test.invalid',
		showrunnerDid: 'did:webvh:dev.ocmeregistry.com:showrunner:fixture',
		siteDid: 'did:webvh:dev.ocmeregistry.com:showrunner:fixture:site:fixture'
	}),
	hydrateLegacyDesktopSessionDid: async () => null,
	buildDesktopAuthHeaders: () => ({}),
	absorbDesktopSetCookieRotation: (_res: Response, session: unknown) => session,
	resolveDesktopIntakeRoot: () => '/unused',
	ensureFreshDesktopSession: async ({ session }: { session: unknown }) => ({ ok: true, session })
}));
vi.mock('../../src/lib/server/branding-service', () => ({
	listBrandingReviews: () => ({ items: fixture.items })
}));

function makeReviewItem(overrides: Partial<BrandingReviewItem> = {}): BrandingReviewItem {
	return {
		sourceSha256: 'a'.repeat(64),
		fileName: 'example-video-upload-ABC123.mp4',
		sourcePath: '/tmp/source.mp4',
		brandedPath: '/tmp/branded.mp4',
		contentDid: 'did:webvh:prod.ocmeregistry.com:content:upload-ABC123',
		genre: 'Synthwave',
		durationSeconds: 185,
		state: 'approved',
		hasBrandedRender: true,
		renderStale: false,
		label: {
			title: 'Neon Horizon',
			artist: 'Wylde Chylde',
			handle: 'X: @WyldeChyldeRecs | @LyLLegacy',
			template: 'standard'
		},
		...overrides
	} as BrandingReviewItem;
}

describe('showrunner-branded-upload helpers', () => {
	it('resolves original contentDid directly or falls back to upload-<id> filename pattern', () => {
		const direct = makeReviewItem();
		expect(resolveOriginalContentDid(direct)).toBe(
			'did:webvh:prod.ocmeregistry.com:content:upload-ABC123'
		);

		const fromFile = makeReviewItem({
			contentDid: null,
			fileName: 'My Track [upload-XYZ987].mp4'
		});
		expect(resolveOriginalContentDid(fromFile)).toBe(
			'did:webvh:did.ocmeregistry.com:content:upload-XYZ987'
		);

		const missing = makeReviewItem({
			contentDid: null,
			fileName: 'unregistered-local-file.mp4'
		});
		expect(resolveOriginalContentDid(missing)).toBeNull();
	});

	it('builds branded description preserving multi-attribution handles, bumper flag, and genre', () => {
		const standard = makeReviewItem();
		expect(buildBrandedDescription(standard)).toBe(
			'X: @WyldeChyldeRecs | @LyLLegacy · Synthwave'
		);

		const bumper = makeReviewItem({
			genre: 'Rock',
			label: {
				title: 'Glam Rocker',
				artist: 'higginswerx',
				platform: 'X',
				handle: 'X: @higginswerx',
				template: 'bumper'
			}
		});
		expect(buildBrandedDescription(bumper)).toBe('X: @higginswerx · Bumper · Rock');
	});

	it('preserves sourceDescription attribution and forwards description, genre, and keywords on publish', () => {
		const item = makeReviewItem({
			genre: 'Action Sports',
			sourceDescription:
				'Aerial surf barrels.\n\nAttribution: Video by Joel Holland (Dareful) — CC BY 4.0',
			keywords: ['Surf', 'action-sports', 'surf', 'CC-BY-4.0']
		});
		expect(buildBrandedDescription(item)).toBe(
			'X: @WyldeChyldeRecs | @LyLLegacy · Action Sports\n\nAerial surf barrels.\n\nAttribution: Video by Joel Holland (Dareful) — CC BY 4.0'
		);
		expect(
			buildBrandedPublishMetadata(
				item,
				'Neon Horizon — Wylde Chylde',
				'did:webvh:prod.ocmeregistry.com:content:upload-ABC123'
			)
		).toEqual({
			title: 'Neon Horizon — Wylde Chylde',
			surfaceClass: 'branded_variant',
			derivedFrom: 'did:webvh:prod.ocmeregistry.com:content:upload-ABC123',
			description:
				'X: @WyldeChyldeRecs | @LyLLegacy · Action Sports\n\nAerial surf barrels.\n\nAttribution: Video by Joel Holland (Dareful) — CC BY 4.0',
			genre: 'Action Sports',
			keywords: ['Surf', 'action-sports', 'CC-BY-4.0']
		});
	});

	it('treats remote branded_approved row with matching SHA-256 and metadata as up to date', () => {
		const item = makeReviewItem();
		const localSha = 'b'.repeat(64);
		expect(
			isRemoteUpToDate(
				{
					status: 'branded_approved',
					brandedMediaDid: 'did:webvh:prod.ocmeregistry.com:media:abc',
					brandedFileHash: localSha.toUpperCase(),
					brandedTitle: 'Neon Horizon',
					brandedCreatorName: 'Wylde Chylde'
				},
				localSha,
				item
			)
		).toBe(true);
	});

	it('detects stale hash, pending status, or changed metadata so clip is re-synced', () => {
		const item = makeReviewItem();
		const localSha = 'b'.repeat(64);

		// Not yet approved
		expect(
			isRemoteUpToDate(
				{
					status: 'branded_pending_approval',
					brandedMediaDid: 'did:webvh:prod.ocmeregistry.com:media:abc',
					brandedFileHash: localSha,
					brandedTitle: 'Neon Horizon',
					brandedCreatorName: 'Wylde Chylde'
				},
				localSha,
				item
			)
		).toBe(false);

		// Different hash (e.g. re-rendered with new multi-attribution label)
		expect(
			isRemoteUpToDate(
				{
					status: 'branded_approved',
					brandedMediaDid: 'did:webvh:prod.ocmeregistry.com:media:abc',
					brandedFileHash: 'c'.repeat(64),
					brandedTitle: 'Neon Horizon',
					brandedCreatorName: 'Wylde Chylde'
				},
				localSha,
				item
			)
		).toBe(false);

		// Updated curator title
		expect(
			isRemoteUpToDate(
				{
					status: 'branded_approved',
					brandedMediaDid: 'did:webvh:prod.ocmeregistry.com:media:abc',
					brandedFileHash: localSha,
					brandedTitle: 'Old Title',
					brandedCreatorName: 'Wylde Chylde'
				},
				localSha,
				item
			)
		).toBe(false);
	});
});

it('accepts only an exact registered or approved variant receipt', () => {
	const hash = 'a'.repeat(64);
	const receipt = { contentDid: 'did:content:clip', status: 'branded_approved',
		brandedMediaDid: 'did:webvh:prod.ocmeregistry.com:media:brand', brandedFileHash: hash.toUpperCase() };
	const matches = (row: typeof receipt) => matchesVariantReceipt(row, receipt.contentDid, hash,
		'branded_approved', receipt.brandedMediaDid);
	expect(matches(receipt)).toBe(true);
	for (const invalid of ['did:media:wrong', 'did:webvh:prod.ocmeregistry.com:content:upload-abc']) {
		expect(matchesVariantReceipt({ ...receipt, brandedMediaDid: invalid }, receipt.contentDid,
			hash, 'branded_approved', invalid)).toBe(false);
	}
	for (const changed of [{ contentDid: 'did:content:other' }, { status: 'branded_pending_approval' },
		{ brandedMediaDid: 'did:webvh:prod.ocmeregistry.com:media:other' }, { brandedFileHash: 'b'.repeat(64) }]) {
		expect(matches({ ...receipt, ...changed })).toBe(false);
	}
});

describe('pending branded variants require review in Showrunner', () => {
	const item = makeReviewItem();
	const contentDid = item.contentDid!;
	const mediaDid = 'did:webvh:prod.ocmeregistry.com:media:published';
	const hash = 'a'.repeat(64);
	const pending = {
		contentDid,
		status: 'branded_pending_approval',
		brandedMediaDid: mediaDid,
		brandedFileHash: hash.toUpperCase(),
		brandedTitle: item.label.title,
		brandedCreatorName: item.label.artist
	};

	it('requires the publisher DID and preserves both identifiers on a mismatch', () => {
		expect(confirmedPendingVariant(pending, contentDid, hash, mediaDid)).toEqual({ mediaDid, fileHash: hash });
		const swapped = { ...pending, brandedMediaDid: 'did:webvh:prod.ocmeregistry.com:media:substituted' };
		expect(() => confirmedPendingVariant(swapped, contentDid, hash, mediaDid))
			.toThrow(/media:published.*media:substituted/);
		expect(brandedVariantAction(swapped, contentDid, hash, item)).toBe('hold');
		for (const changed of [
			{ status: 'branded_approved' }, { status: 'branded_rejected' }, { brandedMediaDid: '' },
			{ contentDid: 'did:content:other' }, { brandedFileHash: 'b'.repeat(64) }
		]) {
			expect(() => confirmedPendingVariant({ ...pending, ...changed }, contentDid, hash, mediaDid))
				.toThrow('Pending variant unconfirmed');
		}
	});

	it('holds even byte-identical variants unless already approved', () => {
		for (const status of [
			'branded_pending_approval', 'branded_rejected', 'source_withdrawn', 'archived',
			'completed', 'assigned', 'in-progress', 'unknown', undefined
		]) {
			expect(brandedVariantAction({ ...pending, status }, contentDid, hash, item)).toBe('hold');
		}
		const approved = { ...pending, status: 'branded_approved' };
		expect(brandedVariantAction(approved, contentDid, hash, item)).toBe('already_synced');
		expect(brandedVariantAction(approved, contentDid, 'b'.repeat(64), item)).toBe('hold');
		expect(brandedVariantAction({ contentDid, status: 'assigned' }, contentDid, hash, item)).toBe('upload');
		expect(brandedVariantAction(undefined, contentDid, hash, item)).toBe('upload');
	});

	it('does not allow any upload trigger to enable remote approval', async () => {
		const fetchFn = vi.fn(async () => { throw new Error('unexpected request'); });
		for (const trigger of ['autopilot', 'broadcast-delivery', 'manual'] as const) {
			const manager = new ShowrunnerBrandedUploadManager();
			const job = await manager.startUpload({ trigger, autoApprove: true, fetchFn });
			expect(job.autoApprove).toBe(false);
		}
		expect(fetchFn).not.toHaveBeenCalled();
	});
});

describe('branded uploads with an injected Showrunner and Registry', () => {
	let root: string;
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'branded-registration-'));
		vi.stubEnv('MEDIA_STUDIO_LOCAL_STATE_ROOT', root);
		vi.stubEnv('MEDIA_STUDIO_BRANDING_HASH_CACHE', join(root, 'hashes.json'));
	});
	afterEach(() => {
		rmSync(root, { force: true, recursive: true });
		fixture.items.length = 0;
		fixture.cloud.mockClear();
		vi.unstubAllEnvs();
	});

	it('reports the same held, pending and synced assignments that execution sees', async () => {
		const brandedPath = fileURLToPath(import.meta.url);
		const brandedFileHash = sha256FileSync(brandedPath);
		const item = makeReviewItem({ decision: 'approved', brandedPath, brandedSha256: brandedFileHash });
		const pending = {
			status: 'branded_pending_approval',
			brandedMediaDid: 'did:webvh:dev.ocmeregistry.com:media:branded',
			brandedFileHash,
			brandedTitle: item.label.title,
			brandedCreatorName: item.label.artist
		};
		const approved = { ...pending, status: 'branded_approved' };
		const data = [
			pending, approved, { ...pending, brandedFileHash: '0'.repeat(64) },
			{ ...approved, brandedTitle: 'Superseded' }, { ...pending, flagged: true },
			{ ...approved, sourceWithdrawnAt: '2026-01-01' }, { status: 'available' },
			{ status: 'branded_rejected' }, { ...pending, brandedCreatorName: null }
		].map((row, index) => {
			const contentDid = `did:webvh:dev.ocmeregistry.com:content:upload-fixture-${index}`;
			fixture.items.push({ ...item, contentDid, sourceSha256: String(index).repeat(64) });
			return { ...row, contentDid };
		});
		const fetchFn = vi.fn(async () => Response.json({ success: true, data }));
		const manager = new ShowrunnerBrandedUploadManager();
		expect(await manager.inspectSyncSummary({}, fetchFn)).toMatchObject({
			totalApprovedBranded: 9, syncedCount: 1, pendingApprovalCount: 1,
			blockedCount: 7, pendingUploadCount: 0, pendingRegistrationCount: 0
		});
		const done = new Promise<BrandedUploadJobSnapshot>((resolve) => manager.onJobCompleted(resolve));
		await manager.startUpload({ fetchFn });
		const job = await done;
		expect(job.status).toBe('completed_with_pending');
		expect(job.counts).toMatchObject({ skipped: 8, alreadySynced: 1, uploaded: 0 });
		expect(job.items[0].message).toContain('Already registered');
		expect(fixture.cloud).toHaveBeenCalledTimes(1);
		expect(fetchFn).toHaveBeenCalledTimes(2);
	});

	it('verifies only current matches even if another assignment is now eligible for upload', async () => {
		const brandedPath = fileURLToPath(import.meta.url);
		const brandedFileHash = sha256FileSync(brandedPath);
		const item = makeReviewItem({ decision: 'approved', brandedPath, brandedSha256: brandedFileHash });
		fixture.items.push(item, { ...item, contentDid: item.contentDid + '-new', sourceSha256: 'b'.repeat(64) });
		const fetchFn = vi.fn(async () => Response.json({ success: true, data: [{
			contentDid: item.contentDid, status: 'branded_approved', brandedFileHash,
			brandedMediaDid: 'did:webvh:dev.ocmeregistry.com:media:branded',
			brandedTitle: item.label.title, brandedCreatorName: item.label.artist
		}] }));
		const manager = new ShowrunnerBrandedUploadManager();
		const done = new Promise<BrandedUploadJobSnapshot>((resolve) => manager.onJobCompleted(resolve));
		await manager.startUpload({ trigger: 'verify', fetchFn });
		expect((await done).counts).toMatchObject({ skipped: 1, alreadySynced: 1, uploaded: 0 });
		expect(fixture.cloud).toHaveBeenCalledTimes(1);
		expect(fetchFn).toHaveBeenCalledTimes(1);
	});

	it('does not offer automatic upload on an incomplete assignment response', async () => {
		fixture.items.push(makeReviewItem({ decision: 'approved', brandedPath: fileURLToPath(import.meta.url) }));
		const summary = await new ShowrunnerBrandedUploadManager().inspectSyncSummary(
			{}, async () => Response.json({ success: false })
		);
		expect(summary.error).toContain('Incomplete assignment page');
		expect(summary.pendingUploadCount).toBe(0);
	});

	it.each([
		'confirmed', 'pending', 'wrong media', 'wrong digest', 'wrong type', '503', '401', 'assign 503',
		'modern', 'unconfirmed', 'wrong variant', 'queued', 'wrong pending site',
		'partial receipt', 'wrong status', 'changed bytes'
	])(
		'never auto-approves, replays a write or records a pending cloud receipt (%s)',
		async (scenario) => {
			const brandedPath = fileURLToPath(import.meta.url);
			vi.stubEnv('MEDIA_STUDIO_FFMPEG_PATH', brandedPath + '/no-ffmpeg');
			const item = makeReviewItem({ decision: 'approved', brandedPath });
			if (scenario === 'changed bytes') item.brandedSha256 = 'f'.repeat(64);
			fixture.items.push(item);
			const contentDid = 'did:webvh:dev.ocmeregistry.com:content:upload-branded';
			const mediaDid = 'did:webvh:dev.ocmeregistry.com:media:branded';
			const writes: string[] = [];
			let hash = '';
			let registration: Record<string, unknown> | null = null;
			let retry = false;
			let assignment = true;
			let flagged = false;
			const fetchFn: typeof fetch = async (input, init) => {
				const path = new URL(String(input)).pathname;
				if (init?.method === 'POST') writes.push(path);
				if (path === '/api/showrunner/assignments') {
					const status = scenario === 'pending' ? 'branded_pending_approval' : 'assigned';
					const data = scenario === 'assign 503' || !assignment ? [] : [{ contentDid: item.contentDid, status, flagged }];
					return Response.json({ success: true, data });
				}
				if (path === '/api/upload/check-duplicate') {
					hash = JSON.parse(String(init?.body)).fileHash;
					return Response.json({ success: true, data: {
						isDuplicate: true, isPartialUpload: false, existingContentDid: contentDid, existingStorageKey: 'fixture'
					} });
				}
				if (path === '/api/content/' + encodeURIComponent(contentDid)) {
					return Response.json({ success: true, data: {
						isOwner: true, status: 'active', did: contentDid,
						mediaIds: [scenario === 'wrong type' ? contentDid : mediaDid]
					} });
				}
				if (path === '/api/showrunner/branded/register' && !['503', '401'].includes(scenario)) {
					registration = JSON.parse(String(init?.body));
					const receipt = {
						originalContentDid: item.contentDid, brandedMediaDid: mediaDid,
						siteDid: scenario === 'wrong pending site'
							? 'did:webvh:dev.ocmeregistry.com:showrunner:other:site:other'
							: 'did:webvh:dev.ocmeregistry.com:showrunner:fixture:site:fixture',
						requestId: 'req_1'
					};
					if ((scenario === 'queued' && !retry) || scenario === 'wrong pending site') {
						return Response.json({ ...receipt, success: false, confirmed: false, pending: true }, {status: 202});
					}
					const modern = retry || ['modern', 'unconfirmed', 'wrong variant', 'wrong status'].includes(scenario)
						? {
							...receipt,
							confirmed: scenario !== 'unconfirmed',
							pending: false,
							registeredMediaDid: mediaDid,
							variantContentDid: scenario === 'wrong variant' ? contentDid + '-swap' : contentDid,
							brandedFileHash: hash
						}
						: scenario === 'partial receipt' ? { ...receipt, siteDid: 'wrong' } : {};
					return Response.json({ success: true, ...modern, assignment: {
						contentDid: item.contentDid, status: 'branded_pending_approval',
						brandedMediaDid: scenario === 'wrong media' ? mediaDid + '-swapped' : mediaDid,
						brandedFileHash: scenario === 'wrong digest' ? 'd'.repeat(64) : hash
					} }, { status: scenario === 'wrong status' ? 201 : 200 });
				}
				return new Response(null, { status: scenario === '401' ? 401 : 503 });
			};
			const manager = new ShowrunnerBrandedUploadManager();
			const finished = new Promise<BrandedUploadJobSnapshot>((resolve) => manager.onJobCompleted(resolve));
			await manager.startUpload({ autoApprove: true, trigger: 'autopilot', fetchFn });
			const job = await finished;
			expect(job.autoApprove).toBe(false);
			const confirmed = scenario === 'confirmed' || scenario === 'modern';
			const queued = scenario === 'queued';
			expect(job.items[0]?.phase).toBe(
				confirmed ? 'completed' : queued ? 'registration_pending' : scenario === 'pending' ? 'skipped' : 'failed'
			);
			if (queued || confirmed) {
				expect(registration).toMatchObject({
					originalContentDid: item.contentDid,
					variantContentDid: contentDid,
					brandedMediaDid: mediaDid,
					brandedFileHash: hash
				});
			}
			expect(job.counts.uploaded).toBe(confirmed ? 1 : 0);
			expect(job.counts.registrationPending).toBe(queued ? 1 : 0);
			if (queued) {
				expect(job.status).toBe('completed_with_pending');
				expect(job.items[0]?.message).toContain('req_1');
				expect(job.counts.failed).toBe(0);
			}
			expect(fixture.cloud).not.toHaveBeenCalled();
			if (scenario === 'pending' || scenario === 'changed bytes') expect(writes).toEqual([]);
			else if (scenario === 'assign 503') expect(writes).toEqual(['/api/showrunner/content/assign']);
			else if (scenario === 'wrong type') expect(writes).toEqual(['/api/upload/check-duplicate']);
			else expect(writes).toEqual(['/api/upload/check-duplicate', '/api/showrunner/branded/register']);

			if (queued || scenario === '503') {
				// A restarted desktop and the next automatic poll must not replay an
				// upload, publish, assignment or registration, even after a lost reply.
				const firstBody = registration;
				writes.length = 0;
				const restart = async (trigger: BrandedUploadJobSnapshot['trigger']) => {
					const next = new ShowrunnerBrandedUploadManager();
					const done = new Promise<BrandedUploadJobSnapshot>((resolve) => next.onJobCompleted(resolve));
					await next.startUpload({ trigger, fetchFn });
					return done;
				};
				const summary = await new ShowrunnerBrandedUploadManager().inspectSyncSummary({}, fetchFn);
				expect(summary).toMatchObject({ pendingRegistrationCount: 1, pendingUploadCount: 0 });
				for (const trigger of ['autopilot', 'broadcast-delivery'] as const) {
					const next = await restart(trigger);
					expect(next.status).toBe('completed_with_pending');
					if (queued) expect(next.items[0]?.message).toContain('req_1');
				}
				assignment = false;
				expect(await manager.inspectSyncSummary({}, fetchFn)).toMatchObject({
					blockedCount: 1, pendingRegistrationCount: 0, pendingUploadCount: 0
				});
				expect((await restart('manual')).status).toBe('completed_with_pending');
				assignment = true;
				flagged = true;
				expect(await manager.inspectSyncSummary({}, fetchFn)).toMatchObject({
					blockedCount: 1, pendingRegistrationCount: 0, pendingUploadCount: 0
				});
				expect((await restart('manual')).status).toBe('completed_with_pending');
				flagged = false;
				const title = item.label.title;
				item.label.title += ' edited';
				expect(await manager.inspectSyncSummary({}, fetchFn)).toMatchObject({
					blockedCount: 1, pendingRegistrationCount: 0, pendingUploadCount: 0
				});
				expect((await restart('manual')).items[0]?.phase).toBe('failed');
				item.label.title = title;
				expect(writes).toEqual([]);
				if (queued) {
					retry = true;
					expect((await restart('manual')).items[0]?.phase).toBe('completed');
					expect(writes).toEqual(['/api/showrunner/branded/register']);
					expect(registration).toEqual(firstBody);
					expect(fixture.cloud).not.toHaveBeenCalled();
				}
			}
		}
	);
});
