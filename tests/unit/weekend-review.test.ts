// SPDX-License-Identifier: MIT
import { afterEach, it, expect, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { missingVideoStream, scanIncomingVideos } from '../../src/lib/server/branding-inventory';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { approvalBlocker, queryReviews } from '../../src/lib/review-queue/branding';
import { cueBlocker } from '../../src/lib/show-compiler/cue-eligibility';
import { parseDeclaration, saveDeclaration } from '../../src/lib/server/intake/creator-declaration';
import { previewVerifier, type BrandingReviewItem } from '../../src/lib/server/branding-service';
import type { BrandingReviewRecord } from '../../src/lib/server/branding-reviews';

const dirs: string[] = [];
function fixtureRoot() {
	const dir = mkdtempSync(join(tmpdir(), 'weekend-review-'));
	dirs.push(dir);
	return dir;
}
afterEach(() => {
	vi.unstubAllEnvs();
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function clip(sha: string, patch: Partial<BrandingReviewItem> = {}): BrandingReviewItem {
	return {
		sourceSha256: sha,
		label: { title: 'Song ' + sha, artist: 'A', handle: 'X: @a' },
		decision: 'pending',
		brandedPath: 'preview.mp4',
		durationSeconds: 60,
		analysis: { safetyStatus: 'clear' },
		researchStatus: 'verified',
		...patch
	} as BrandingReviewItem;
}

it('separates actionable QC flags, archive decisions, tests, and missing evidence', () => {
	const ready = clip('1');
	const flagged = clip('2', { contextFlags: ['duration_over_10m'], reviewerName: 'Curator' });
	const rejected = clip('3', { decision: 'rejected', contextFlags: ['duration_over_10m'] });
	const blocked = clip('4', { probeError: 'bad stream' });
	const unknown = clip('5', { analysis: null });
	const items = [ready, flagged, rejected, blocked, unknown, clip('6', { isTest: true })];
	expect(queryReviews(items, { filter: 'ready' })).toEqual([ready]);
	expect(queryReviews(items, { filter: 'flagged', sort: 'priority' })).toEqual([blocked, flagged]);
	expect(
		queryReviews(items, { filter: 'review', signal: 'duration_over_10m', query: 'CURATOR' })
	).toEqual([flagged]);
	expect(queryReviews(items, { filter: 'rejected' })).toEqual([rejected]);
	expect(queryReviews(items, { signal: 'unanalyzed' })).toEqual([unknown]);
	expect(approvalBlocker(blocked)).toMatch(/probe/i);
	expect(approvalBlocker(clip('7', { brandedPath: null }))).toMatch(/preview/i);
	expect(approvalBlocker(clip('8', { researchStatus: 'pending' }))).toMatch(/validate/i);
	expect(approvalBlocker(ready)).toBeNull();
	expect(cueBlocker(ready, true)).toMatch(/correction/i);
	expect(cueBlocker({ durationSeconds: 90, safety: 'blocked' })).toMatch(/QC/);
	expect(cueBlocker({ durationSeconds: 0 })).toMatch(/duration/);
});

it('keeps operator declarations isolated and never overwrites conflicting credit evidence', () => {
	const file = join(fixtureRoot(), 'clip.mp4');
	const data = {
		title: 'Night',
		creatorName: 'Guest',
		creatorEmail: 'GUEST@example.test',
		creatorDid: 'did:web:guest.test',
		genre: 'Pop'
	};
	const draft = parseDeclaration(encodeURIComponent(JSON.stringify(data)))!;
	expect(draft.creatorEmail).toBe('guest@example.test');
	expect(() => parseDeclaration(JSON.stringify({ ...data, creditStatus: 'verified' }))).toThrow();
	expect(saveDeclaration(file, 'a'.repeat(64), draft)).toBe('declared');
	expect(saveDeclaration(file, 'a'.repeat(64), draft)).toBe('declared');
	expect(saveDeclaration(file, 'b'.repeat(64), draft)).toBe('conflict');
	expect(JSON.parse(readFileSync(file + '.meta.json', 'utf8'))).toMatchObject({
		creditStatus: 'declared',
		sourceSha256: 'a'.repeat(64)
	});
});

it('matches managed previews to completed renders and refuses changed labels, files and sources', () => {
	const root = fixtureRoot();
	vi.stubEnv('MEDIA_STUDIO_BRANDING_JOBS_ROOT', root);
	const suffix = '20250101000000-aaaaaa';
	const job = join(root, 'brand-' + suffix);
	const dir = join(root, '_branded_curated_' + suffix);
	mkdirSync(job);
	mkdirSync(dir);
	const outputFile = join(dir, 'clip__collection-standard.mp4');
	writeFileSync(outputFile, 'different bytes');
	const sourceSha256 = 'a'.repeat(64);
	const saved = {
		sourceSha256,
		title: 'Night',
		artist: 'Artist',
		handle: 'X: @artist',
		template: 'collection-standard'
	} as BrandingReviewRecord;
	expect(previewVerifier()(outputFile, saved)).toBe(false);
	writeFileSync(
		join(job, 'results.json'),
		JSON.stringify({
			results: [
				{
					sourceSha256,
					title: saved.title,
					creator: saved.artist,
					handles: saved.handle,
					preset: saved.template,
					outputFile,
					status: 'branded',
					sha256: 'b'.repeat(64)
				}
			]
		})
	);
	const verify = previewVerifier();
	expect(verify(outputFile, saved)).toBe(true);
	expect(verify(outputFile, { ...saved, title: 'Day' })).toBe(false);
	expect(verify(outputFile, { ...saved, sourceSha256: 'c'.repeat(64) })).toBe(false);
	expect(verify(outputFile, { ...saved, contentTags: ['bumper'] })).toBe(false);
	expect(verify(outputFile, saved, true)).toBe(false);

	// Older reviews store a relative path, while batch receipts use the full path.
	const source = join(root, 'clip.mp4');
	writeFileSync(
		join(job, 'results.json'),
		JSON.stringify({
			results: [
				{
					source,
					title: saved.title,
					creator: saved.artist,
					handles: saved.handle,
					preset: saved.template,
					outputFile,
					status: 'branded'
				}
			]
		})
	);
	const legacy = previewVerifier();
	const previous = { ...saved, sourcePath: 'clip.mp4' };
	expect(legacy(outputFile, previous, false, source)).toBe(true);
	expect(legacy(outputFile, previous, false, join(root, 'other', 'clip.mp4'))).toBe(false);
});

it('keeps PCM audio named .mp4 visible for correction and out of video approval', () => {
	const dir = fixtureRoot();
	vi.stubEnv('MEDIA_STUDIO_BRANDING_HASH_CACHE', join(dir, 'hashes.json'));
	const path = join(dir, 'audio.mp4');
	execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=d=0.2', '-f', 'wav', path]);
	const [source] = scanIncomingVideos(dir).items;
	expect(source.probeError).toBe('missing_video_stream');
	expect(source.audioCodec).toBe('pcm_s16le');
	expect(missingVideoStream(path)).toBe(true);
	const row = clip(source.sourceSha256, { ...source, contextFlags: [] });
	expect(queryReviews([row], { filter: 'flagged', signal: 'missing_video_stream' })).toEqual([row]);
	expect(approvalBlocker(row)).toMatch(/No video stream/);
	expect(queryReviews([row], { filter: 'ready' })).toEqual([]);
});

it('keeps a Registry hold visible across QC and a previously good preview', () => {
	const row = clip('x', { registryHold: true });
	expect(approvalBlocker(row)).toMatch(/Registry hold/);
	expect(queryReviews([row], { filter: 'flagged', signal: 'registry_hold' })).toEqual([row]);
	expect(queryReviews([row], { filter: 'ready' })).toEqual([]);
});

import { createHash } from 'node:crypto';
import {
	pinBatch,
	annotateBatch,
	readBatch,
	weekendCandidates
} from '../../src/lib/server/weekend-review';
import { estimateWorkBytes, renderCapacity } from '../../src/lib/server/show-compiler/capacity';
it('pins the exact previews across reorder, new intake, departure, correction and a changed credit', () => {
	const root = fixtureRoot();
	const make = (n: string) => {
		const filePath = join(root, n + '.mp4'),
			brandedPath = filePath + '.branded.mp4';
		writeFileSync(filePath, n);
		writeFileSync(brandedPath, 'preview' + n);
		const sha = (v: string) => createHash('sha256').update(v).digest('hex');
		return clip(sha(n), {
			filePath,
			brandedPath,
			previewSha256: sha('preview' + n),
			creditNameReview: n === '3',
			splitSheetId: 'sheet' + n
		});
	};
	const [a, b, c, d] = ['1', '2', '3', '4'].map(make);
	const correction = { ...b, decision: 'needs_correction' as const };
	expect(weekendCandidates([a, correction, c, a])).toEqual([c, a]);
	const batch = pinBatch(root, root, [a, correction, c], null);
	expect(readBatch(root, root)).toEqual(batch);
	expect(readBatch(join(root, 'other'), root)).toBeNull();
	expect(() => pinBatch(root, root, [a, c], null)).toThrow(/reviewer/);
	const current = [d, a, { ...c, splitSheetId: 'changed' }];
	expect(annotateBatch(current, batch).missing).toEqual([]);
	const pending = queryReviews(current, { filter: 'weekend' });
	expect(pending.map((i) => i.sourceSha256)).toEqual([c.sourceSha256, a.sourceSha256]);
	expect(pending.map((i) => i.weekendChanged)).toEqual([true, false]);
	expect(annotateBatch([a], batch).missing).toEqual([1]);
	a.decision = 'approved';
	expect(queryReviews([a], { filter: 'weekend' })).toEqual([]);
	writeFileSync(c.brandedPath!, 'replaced');
	expect(() => pinBatch(root, root, [c], batch.id)).toThrow(/changed/);
	expect(readBatch(root, root)).toEqual(batch);
});
it('preflights scratch, audio, retry and concurrent render reservations on the output filesystem', () => {
	const dir = fixtureRoot();
	expect(estimateWorkBytes(60, '18M')).toBe(estimateWorkBytes(60, '18000k'));
	expect(estimateWorkBytes(60, '18M')).toBe(Math.ceil(60 * (2282000 + 48000 * 2 * 4) * 2 * 1.1));
	expect(estimateWorkBytes(60, '26M')).toBeGreaterThan(estimateWorkBytes(60));
	expect(() => estimateWorkBytes(NaN)).toThrow();
	const capacity = renderCapacity(dir, estimateWorkBytes(1));
	expect(capacity.freeBytes).toBeGreaterThan(0);
	expect(renderCapacity(dir, 1, capacity.freeBytes).ok).toBe(false);
});
import { rundownCredits } from '../../src/lib/show-compiler/rundown-check';
import type { CompilationPlan, CatalogItem } from '../../src/lib/show-compiler/client';
import type { ShowrunnerContentItem } from '../../src/lib/showrunner/contracts';
it('uses the saved clip frames and repeats, excluding bumpers and refusing incomplete source matches', () => {
	const cue = { id: 'selected', kind: 'clip', frameCount: 150, startFrame: 0 };
	const plan = {
		fps: 30,
		segments: [cue, { ...cue, kind: 'bumper', id: 'station' }, { ...cue, frameCount: 300 }]
	} as CompilationPlan;
	const work = { creatorDid: 'id', contentDid: 'work', splitSheetId: 'sheet' };
	const catalog = new Map([['selected', work as CatalogItem]]);
	const row = {
		...work,
		durationSeconds: 300,
		status: 'approved',
		splitSheet: { allocations: [{ percentage: 100 }] }
	} as ShowrunnerContentItem;
	expect(rundownCredits(plan, catalog, [row]).map((s) => s.durationSeconds)).toEqual([5, 10]);
	for (const live of [
		[row, row],
		[{ ...row, splitSheetId: 'other' }],
		[{ ...row, creatorDid: 'changed' }],
		[{ ...row, splitSheet: undefined }]
	]) {
		expect(() => rundownCredits(plan, catalog, live)).toThrow(/clip 1/);
	}
});
