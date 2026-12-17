// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from 'vitest';
import type { BrandingReviewItem } from '../../src/lib/server/branding-service';
import {
	ShowrunnerBrandedUploadManager,
	brandedVariantAction,
	buildBrandedDescription,
	buildBrandedPublishMetadata,
	confirmedPendingVariant,
	isRemoteUpToDate,
	matchesVariantReceipt,
	resolveOriginalContentDid
} from '../../src/lib/server/showrunner-branded-upload';

vi.mock('../../src/lib/server/local-showrunner-session', () => ({
	readStoredDesktopSession: () => ({ plane: 'dev', showrunnerBaseUrl: 'https://test.invalid' }),
	ensureFreshDesktopSession: async ({ session }: { session: unknown }) => ({ ok: true, session })
}));
vi.mock('../../src/lib/server/branding-service', () => ({
	listBrandingReviews: () => ({ items: [] })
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
					brandedMediaDid: 'did:ric:abc',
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
					brandedMediaDid: 'did:ric:abc',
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
					brandedMediaDid: 'did:ric:abc',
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
					brandedMediaDid: 'did:ric:abc',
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
		brandedMediaDid: 'did:media:brand', brandedFileHash: hash.toUpperCase() };
	const matches = (row: typeof receipt) => matchesVariantReceipt(row, receipt.contentDid, hash,
		'branded_approved', receipt.brandedMediaDid);
	expect(matches(receipt)).toBe(true);
	for (const changed of [{ contentDid: 'did:content:other' }, { status: 'branded_pending_approval' },
		{ brandedMediaDid: 'did:media:other' }, { brandedFileHash: 'b'.repeat(64) }]) {
		expect(matches({ ...receipt, ...changed })).toBe(false);
	}
});

describe('pending branded variants require review in Showrunner', () => {
	const item = makeReviewItem();
	const contentDid = item.contentDid!;
	const mediaDid = 'did:media:published';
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
		const swapped = { ...pending, brandedMediaDid: 'did:media:substituted' };
		expect(() => confirmedPendingVariant(swapped, contentDid, hash, mediaDid))
			.toThrow(/did:media:published.*did:media:substituted/);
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
