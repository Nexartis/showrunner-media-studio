// SPDX-License-Identifier: MIT
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openBrandingReviewStore } from '../../src/lib/server/branding-reviews';

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function base() {
	return {
		sourceSha256: 'a'.repeat(64),
		sourcePath: '/media/incoming.mp4',
		title: 'Gold Hour',
		artist: 'Blake Brody',
		handle: 'X: @blakebrody',
		platform: 'X',
		template: 'aimvs-music-video-v1',
		decision: 'pending' as const,
		note: '',
		reviewerName: 'Curator',
		researchStatus: 'pending' as const,
		research: { status: 'pending' }
	};
}

describe('branding review store', () => {
	it('persists a proposed label and lists it', () => {
		const root = mkdtempSync(join(tmpdir(), 'branding-review-'));
		roots.push(root);
		const store = openBrandingReviewStore(join(root, 'branding.db'));
		const saved = store.upsert(base());
		expect(saved).toMatchObject({
			sourceSha256: base().sourceSha256,
			title: 'Gold Hour',
			artist: 'Blake Brody',
			handle: 'X: @blakebrody',
			decision: 'pending',
			researchStatus: 'pending'
		});
		expect(store.list()).toHaveLength(1);
		expect(store.get(base().sourceSha256)?.updatedAt).toBe(saved.updatedAt);
		store.close();
	});

	it('refuses approval until SIGNAL validation exists', () => {
		const root = mkdtempSync(join(tmpdir(), 'branding-review-'));
		roots.push(root);
		const store = openBrandingReviewStore(join(root, 'branding.db'));
		expect(() => store.upsert({ ...base(), decision: 'approved' })).toThrow(
			'Validate the label with SIGNAL'
		);
		store.close();
	});

	it('allows approval after a needs_review validation and preserves evidence', () => {
		const root = mkdtempSync(join(tmpdir(), 'branding-review-'));
		roots.push(root);
		const store = openBrandingReviewStore(join(root, 'branding.db'));
		const saved = store.upsert({
			...base(),
			decision: 'approved',
			researchStatus: 'needs_review',
			research: {
				status: 'needs_review',
				dossier: { slug: 'blake-brody', href: 'http://127.0.0.1:5175/research/doc/blake-brody' },
				sources: [{ label: 'DistroKid', url: 'https://distrokid.com/example' }]
			}
		});
		expect(saved.decision).toBe('approved');
		expect(saved.researchStatus).toBe('needs_review');
		expect(saved.research).toMatchObject({ dossier: { slug: 'blake-brody' } });
		store.close();
	});

	it('refuses an invalid handle and an invalid source key', () => {
		const root = mkdtempSync(join(tmpdir(), 'branding-review-'));
		roots.push(root);
		const store = openBrandingReviewStore(join(root, 'branding.db'));
		expect(() => store.upsert({ ...base(), handle: '@bad' })).toThrow('X: @handle');
		expect(() => store.upsert({ ...base(), sourceSha256: 'short' })).toThrow('64 hex');
		store.close();
	});

	it('persists multiple attributions verbatim and renders exact operator input in drawtext args', async () => {
		const root = mkdtempSync(join(tmpdir(), 'branding-review-'));
		roots.push(root);
		const store = openBrandingReviewStore(join(root, 'branding.db'));
		const multiCases = [
			'X: @WyldeChyldeRecs · X: @CodyMBrooks',
			'X: @WyldeChyldeRecs, YT: @AVCCII',
			'X: @WyldeChyldeRecs / @CodyMBrooks',
			'X: @WyldeChyldeRecs\nX: @CodyMBrooks'
		];
		for (const handle of multiCases) {
			const saved = store.upsert({ ...base(), handle });
			expect(saved.handle).toBe(handle);
		}
		store.close();

		const scriptSpec = ['..', '..', 'scripts', 'brand-showrunner-video.mjs'].join('/');
		const { buildCollectionStandardArgs } = (await import(scriptSpec)) as {
			buildCollectionStandardArgs: (opts: Record<string, unknown>) => { args: string[] };
		};

		const singleLineBuilt = buildCollectionStandardArgs({
			source: '/tmp/in.mp4',
			outputFile: '/tmp/out.mp4',
			durationSeconds: 180,
			logoPath: '',
			fontPath: '/tmp/poppins.ttf',
			encoder: 'software-h264',
			attribution: {
				title: "Hallelujah, It's Christmas",
				creator: 'Cody M. Brooks',
				handles: 'X: @WyldeChyldeRecs · X: @CodyMBrooks',
				platform: 'X'
			}
		});
		const singleFilter = singleLineBuilt.args[singleLineBuilt.args.indexOf('-filter_complex') + 1];
		expect(singleFilter).toContain("text='X\\: @WyldeChyldeRecs · X\\: @CodyMBrooks'");
		expect(singleFilter).toContain('y=904-ascent');
		expect(singleFilter).toContain('y=968-ascent');
		expect(singleFilter).toContain('y=1032-ascent');

		const multiLineBuilt = buildCollectionStandardArgs({
			source: '/tmp/in.mp4',
			outputFile: '/tmp/out.mp4',
			durationSeconds: 180,
			logoPath: '',
			fontPath: '/tmp/poppins.ttf',
			encoder: 'software-h264',
			attribution: {
				title: "Hallelujah, It's Christmas",
				creator: 'Cody M. Brooks',
				handles: 'X: @WyldeChyldeRecs\nYT: @AVCCII',
				platform: 'X'
			}
		});
		const multiFilter = multiLineBuilt.args[multiLineBuilt.args.indexOf('-filter_complex') + 1];
		expect(multiFilter).toContain("text='X\\: @WyldeChyldeRecs'");
		expect(multiFilter).toContain("text='YT\\: @AVCCII'");
		expect(multiFilter).toContain('y=840-ascent');
		expect(multiFilter).toContain('y=904-ascent');
		expect(multiFilter).toContain('y=968-ascent');
		expect(multiFilter).toContain('y=1032-ascent');
	});

	it('persists isPremiere flag and migrates legacy branding_reviews tables without is_premiere', async () => {
		const root = mkdtempSync(join(tmpdir(), 'branding-review-prem-'));
		roots.push(root);
		const dbPath = join(root, 'legacy.db');

		const { default: Database } = await import('better-sqlite3');
		const legacy = new Database(dbPath);
		legacy.exec(`
			CREATE TABLE branding_reviews (
				source_sha256 TEXT PRIMARY KEY,
				source_path TEXT NOT NULL,
				title TEXT NOT NULL,
				artist TEXT NOT NULL,
				handle TEXT NOT NULL DEFAULT '',
				platform TEXT NOT NULL DEFAULT 'X',
				template TEXT NOT NULL DEFAULT 'collection-standard',
				decision TEXT NOT NULL DEFAULT 'pending',
				note TEXT NOT NULL DEFAULT '',
				reviewer_name TEXT NOT NULL DEFAULT '',
				research_status TEXT NOT NULL DEFAULT 'pending',
				research_json TEXT NOT NULL DEFAULT '{}',
				updated_at TEXT NOT NULL
			) STRICT;
		`);
		legacy.close();

		const store = openBrandingReviewStore(dbPath);
		const initial = store.upsert(base());
		expect(initial.isPremiere).toBe(false);

		const flagged = store.upsert({ ...base(), isPremiere: true });
		expect(flagged.isPremiere).toBe(true);
		expect(store.get(base().sourceSha256)?.isPremiere).toBe(true);

		const cleared = store.upsert({ ...base(), isPremiere: false });
		expect(cleared.isPremiere).toBe(false);
		expect(cleared.contentTags).toEqual([]);

		const tagged = store.upsert({
			...base(),
			contentTags: ['short_film', 'episodic_short', 'short_film']
		});
		expect(tagged.contentTags).toEqual(['short_film', 'episodic_short']);
		expect(store.get(base().sourceSha256)?.contentTags).toEqual(['short_film', 'episodic_short']);

		expect(() => store.upsert({ ...base(), contentTags: ['not_a_real_tag'] })).toThrow(
			'Unknown content tag'
		);

		const dismissed = store.upsert({
			...base(),
			dismissedFlags: ['vertical_aspect', 'below_720p', 'vertical_aspect']
		});
		expect(dismissed.dismissedFlags).toEqual(['vertical_aspect', 'below_720p']);
		expect(store.get(base().sourceSha256)?.dismissedFlags).toEqual(['vertical_aspect', 'below_720p']);

		const restored = store.upsert({
			...base(),
			dismissedFlags: ['below_720p']
		});
		expect(restored.dismissedFlags).toEqual(['below_720p']);

		expect(() => store.upsert({ ...base(), dismissedFlags: ['not_a_real_flag'] })).toThrow(
			'Unknown context flag'
		);
		store.close();
	});
});
