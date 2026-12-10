// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import type { BrandingReviewItem } from '../../src/lib/server/branding-service';
import {
	buildBrandedDescription,
	buildBrandedPublishMetadata,
	isRemoteUpToDate,
	resolveOriginalContentDid
} from '../../src/lib/server/showrunner-branded-upload';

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
			'did:webvh:prod.ocmeregistry.com:content:upload-XYZ987'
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
