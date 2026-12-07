// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const validateLabelsMock = vi.hoisted(() => vi.fn());

vi.mock('../../src/lib/server/research-validation', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../src/lib/server/research-validation')>();
	return { ...actual, validateLabels: validateLabelsMock };
});

import {
	brandingStore,
	closeBrandingStore,
	saveBrandingReview,
	validateBrandingReviews
} from '../../src/lib/server/branding-service';

type LabelInput = { title: string; artist: string; handle?: string };

const roots: string[] = [];
let root = '';
let sourcePath = '';
let sourceSha256 = '';

function echoValidation(items: LabelInput[]) {
	return items.map((item) => ({
		status: 'verified' as const,
		researchStatus: 'verified',
		dossier: null,
		sources: [],
		conflictNotes: [],
		excerpt: item.title,
		checkedAt: '2026-01-01T00:00:00.000Z'
	}));
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'branding-validate-guards-'));
	roots.push(root);
	process.env.MEDIA_STUDIO_BRANDING_DB_PATH = join(root, 'branding.db');
	process.env.MEDIA_STUDIO_BRANDING_HASH_CACHE = join(root, 'branding-hashes.json');
	process.env.MEDIA_STUDIO_INCOMING_ROOT = root;
	sourcePath = join(root, 'Gold Hour by Blake Brody.mp4');
	writeFileSync(sourcePath, '');
	sourceSha256 = createHash('sha256').update('').digest('hex');
	validateLabelsMock.mockReset();
	validateLabelsMock.mockImplementation(async (items: LabelInput[]) => echoValidation(items));
});

afterEach(() => {
	closeBrandingStore();
	delete process.env.MEDIA_STUDIO_BRANDING_DB_PATH;
	delete process.env.MEDIA_STUDIO_BRANDING_HASH_CACHE;
	delete process.env.MEDIA_STUDIO_INCOMING_ROOT;
	for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function runtime() {
	return { MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify([root]) };
}

function seedCorrectedLabel() {
	brandingStore().upsert({
		sourceSha256,
		sourcePath,
		title: 'Gold Hour (Live)',
		artist: 'Blake Brody',
		handle: '',
		decision: 'pending',
		researchStatus: 'pending'
	});
}

describe('validateBrandingReviews validates the label it writes', () => {
	it('researches the saved corrected label, not the manifest proposal', async () => {
		seedCorrectedLabel();

		await validateBrandingReviews(runtime(), [sourceSha256]);

		const queried = validateLabelsMock.mock.calls[0]?.[0] as LabelInput[];
		expect(queried).toHaveLength(1);
		expect(queried[0]).toMatchObject({ title: 'Gold Hour (Live)', artist: 'Blake Brody' });

		const saved = brandingStore().get(sourceSha256);
		expect(saved?.title).toBe('Gold Hour (Live)');
		expect(saved?.researchStatus).toBe('verified');
		expect(saved?.research).toMatchObject({ excerpt: 'Gold Hour (Live)' });
	});

	it('never overwrites a newer user save with advisory research', async () => {
		seedCorrectedLabel();
		const before = brandingStore().get(sourceSha256);
		expect(before).not.toBeNull();

		validateLabelsMock.mockImplementationOnce(async (items: LabelInput[]) => {
			// A curator saves while validation is in flight.
			saveBrandingReview(runtime(), {
				sourceSha256,
				sourcePath,
				title: 'User Renamed',
				artist: 'Blake Brody',
				expectedUpdatedAt: before!.updatedAt
			});
			return echoValidation(items);
		});

		await validateBrandingReviews(runtime(), [sourceSha256]);

		const saved = brandingStore().get(sourceSha256);
		expect(saved?.title).toBe('User Renamed');
		expect(saved?.researchStatus).toBe('pending');
		expect(Date.parse(saved!.updatedAt)).toBeGreaterThan(Date.parse(before!.updatedAt));
	});
});
