// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
	brandingStore,
	closeBrandingStore,
	startRebrandJob
} from '../../src/lib/server/branding-service';
import { BrandingReviewError } from '../../src/lib/server/branding-reviews';

const roots: string[] = [];
let root = '';

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'branding-approval-gate-'));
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

describe('re-brand approval re-asserts SIGNAL research', () => {
	it('refuses an approved row whose research was later invalidated', () => {
		const sha = 'a'.repeat(64);
		writeFileSync(join(root, 'clip.mp4'), '');
		const store = brandingStore();
		store.upsert({
			sourceSha256: sha,
			sourcePath: join(root, 'clip.mp4'),
			title: 'Gold Hour',
			artist: 'Blake Brody',
			handle: 'X: @blakebrody',
			decision: 'approved',
			researchStatus: 'verified'
		});
		closeBrandingStore();

		// Simulate a later SIGNAL re-validation: the record keeps its approval
		// but the research status is no longer eligible.
		const db = new Database(join(root, 'branding.db'));
		db.prepare("UPDATE branding_reviews SET research_status = 'unverified'").run();
		db.close();

		let thrown: unknown;
		try {
			startRebrandJob({ MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify([root]) });
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(BrandingReviewError);
		expect((thrown as BrandingReviewError).code).toBe('branding_research_validation_required');
	});
});
