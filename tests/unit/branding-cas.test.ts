// SPDX-License-Identifier: MIT
import { reviewVideo } from '../fixtures/review-video';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
	brandingStore,
	closeBrandingStore,
	saveBrandingReview
} from '../../src/lib/server/branding-service';
import { BrandingReviewError } from '../../src/lib/server/branding-reviews';

const roots: string[] = [];
let root = '';

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'branding-cas-'));
	roots.push(root);
	process.env.MEDIA_STUDIO_BRANDING_DB_PATH = join(root, 'branding.db');
	process.env.MEDIA_STUDIO_INCOMING_ROOT = root;
});

afterEach(() => {
	closeBrandingStore();
	delete process.env.MEDIA_STUDIO_BRANDING_DB_PATH;
	delete process.env.MEDIA_STUDIO_INCOMING_ROOT;
	for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fields() {
	const sourcePath = join(root, 'clip.mp4');
	reviewVideo(sourcePath);
	const sourceSha256 = createHash('sha256').update(readFileSync(sourcePath)).digest('hex');
	return {
		runtime: { MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify([root]) },
		input: { sourceSha256, sourcePath, title: 'Gold Hour', artist: 'Blake Brody' }
	};
}

describe('branding review compare-and-set', () => {
	it('refuses a stale revision and leaves the newer write intact', () => {
		const { runtime, input } = fields();
		const first = saveBrandingReview(runtime, { ...input, expectedUpdatedAt: null });
		const second = saveBrandingReview(runtime, {
			...input,
			title: 'Gold Hour (revised)',
			expectedUpdatedAt: first.updatedAt
		});
		expect(second.title).toBe('Gold Hour (revised)');

		let thrown: unknown;
		try {
			saveBrandingReview(runtime, {
				...input,
				title: 'Stale overwrite',
				expectedUpdatedAt: first.updatedAt
			});
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(BrandingReviewError);
		expect((thrown as BrandingReviewError).code).toBe('branding_review_stale');
		expect((thrown as BrandingReviewError).status).toBe(409);
		expect(brandingStore().get(input.sourceSha256)?.title).toBe('Gold Hour (revised)');
	});

	it('re-asserts SIGNAL research inside the transaction', () => {
		const { runtime, input } = fields();
		const pending = saveBrandingReview(runtime, { ...input, expectedUpdatedAt: null });

		expect(() =>
			saveBrandingReview(runtime, {
				...input,
				handle: 'X: @blakebrody',
				decision: 'approved',
				expectedUpdatedAt: pending.updatedAt
			})
		).toThrow(/Validate the label with SIGNAL/u);

		const verified = brandingStore().upsert({
			...input,
			handle: 'X: @blakebrody',
			researchStatus: 'verified',
			research: { status: 'verified' }
		});
		// Legacy review fixture is a byte-for-byte copy of its source.
		const expectedPreviewSha256 = input.sourceSha256;
		const approved = saveBrandingReview(runtime, {
			expectedPreviewSha256,
			...input,
			handle: 'X: @blakebrody',
			decision: 'approved',
			isPremiere: true,
			expectedUpdatedAt: verified.updatedAt
		});
		expect(approved.decision).toBe('approved');
		expect(approved.researchStatus).toBe('verified');
		expect(approved.isPremiere).toBe(true);
		const preserved = saveBrandingReview(runtime, {
			expectedPreviewSha256,
			...input,
			handle: 'X: @blakebrody',
			decision: 'approved',
			expectedUpdatedAt: approved.updatedAt
		});
		expect(preserved.isPremiere).toBe(true);
	});
});

it.each(['rejected', 'held', 'needs_correction'] as const)(
	'blocks a %s decision against a stale Weekend collection',
	(decision) => {
		const { runtime, input } = fields();
		const first = brandingStore().upsert({
			...input,
			decision: 'pending',
			researchStatus: 'verified',
			handle: 'X: @blakebrody'
		});
		expect(() =>
			saveBrandingReview(
				{ ...runtime, MEDIA_STUDIO_ARTIFACT_ROOT: root },
				{
					...input,
					decision,
					expectedBatchId: '00000000-0000-4000-8000-000000000002',
					expectedUpdatedAt: first.updatedAt
				}
			)
		).toThrow(/collection/);
		expect(brandingStore().get(input.sourceSha256)?.decision).toBe('pending');
	}
);
