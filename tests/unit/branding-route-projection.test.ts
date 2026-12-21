// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import {
	projectBrandingReviewList,
	projectRebrandJob
} from '../../src/lib/server/branding-service';
import type { BrandingReviewList, RebrandJob } from '../../src/lib/server/branding-service';
import { POST as validateBranding } from '../../src/routes/api/branding/validate/+server';

function localEvent(request: Request) {
	return {
		request,
		url: new URL(request.url),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local', ENVIRONMENT: 'local' } },
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
			tenantRef: 'local-musicvideoshow',
			platformServices: { localControlPlane: {} }
		}
	} as never;
}

const ABSOLUTE_ROOT = '/Users/operator/Media/intake';

function reviewList(): BrandingReviewList {
	return {
		root: ABSOLUTE_ROOT,
		manifestPath: `${ABSOLUTE_ROOT}/_label-manifest.json`,
		items: [
			{
				sourceSha256: 'a'.repeat(64),
				fileName: 'clip.mp4',
				filePath: `${ABSOLUTE_ROOT}/clip.mp4`,
				byteLength: 10,
				durationSeconds: 2,
				width: 1920,
				height: 1080,
				codec: 'h264',
				modifiedAt: '2026-11-12T00:00:00.000Z',
				isTest: false,
				probeError: null,
				brandedPath: `${ABSOLUTE_ROOT}/_branded/clip__music-video.mp4`,
				label: {
					title: 'Gold Hour',
					artist: 'Blake Brody',
					handle: 'X: @blakebrody',
					platform: 'X',
					template: 'aimvs-music-video-v1'
				},
				saved: false,
				decision: 'pending',
				researchStatus: 'pending',
				research: null,
				note: '',
				reviewerName: '',
				isPremiere: false,
				contentTags: [],
				dismissedFlags: [],
				updatedAt: null
			}
		],
		summary: {
			total: 1,
			approved: 0,
			pending: 1,
			needsCorrection: 0,
			held: 0,
			premiere: 0,
			shortFilm: 0,
			episodicShort: 0,
			verified: 0,
			needsReview: 0,
			unverified: 0,
			unavailable: 0,
			test: 0
		}
	};
}

describe('branding route projections', () => {
	it('never puts an absolute path on the review wire', () => {
		const projected = projectBrandingReviewList({ ...reviewList(), excludedStems: ['hidden'] });
		expect(projected).not.toHaveProperty('excludedStems');
		expect(projected.root).toBe('intake');
		expect(projected.manifestPath).toBe('_label-manifest.json');
		expect(projected.items[0].filePath).toBe('clip.mp4');
		expect(projected.items[0].brandedPath).toBe('_branded/clip__music-video.mp4');
		expect(JSON.stringify(projected)).not.toContain('/Users/operator');
	});

	it('projects re-brand job paths to names only', () => {
		const job: RebrandJob = {
			id: 'brand-20261112120000-abc123',
			status: 'running',
			itemCount: 1,
			manifestPath: '/repo/.media-studio/branding-jobs/job/manifest.json',
			outDir: '/Users/operator/Media/intake/_branded_curated_20261112120000',
			resultsPath: '/repo/.media-studio/branding-jobs/job/results.json',
			logPath: '/repo/.media-studio/branding-jobs/job/brand.log',
			startedAt: '2026-11-12T12:00:00.000Z'
		};
		const projected = projectRebrandJob(job);
		expect(projected.outDir).toBe('_branded_curated_20261112120000');
		expect(projected.manifestPath).toBe('manifest.json');
		expect(projected.resultsPath).toBe('results.json');
		expect(projected.logPath).toBe('brand.log');
		expect(JSON.stringify(projected)).not.toContain('/Users/operator');
		expect(JSON.stringify(projected)).not.toContain('/repo/');
	});
});

describe('branding validate request validation', () => {
	it('refuses malformed JSON with a classified 400', async () => {
		const request = new Request('http://localhost/api/branding/validate', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: '{not json'
		});
		const response = await validateBranding(localEvent(request));
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'branding_validate_invalid'
		});
	});

	it('refuses a non-digest sourceShas value', async () => {
		const request = new Request('http://localhost/api/branding/validate', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ sourceShas: ['not-a-digest'] })
		});
		const response = await validateBranding(localEvent(request));
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'branding_validate_invalid'
		});
	});
});
