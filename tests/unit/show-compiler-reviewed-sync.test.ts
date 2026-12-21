// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createShowCompilerEngine } from '../../src/lib/server/show-compiler/engine';

const reviews = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/server/branding-service', async (original) => ({
	...(await original<typeof import('../../src/lib/server/branding-service')>()),
	listBrandingReviews: reviews
}));
vi.mock('node:child_process', async (original) => ({
	...(await original<typeof import('node:child_process')>()),
	spawnSync: () => ({
		status: 0,
		stdout: JSON.stringify({ format: { duration: '90' }, streams: [{ codec_type: 'video', codec_name: 'h264' }] })
	})
}));

describe('Show Compiler local review sync', () => {
	let root: string;
	let intake: string;
	let catalog: string;
	let rendered: string;
	const sha = 'a'.repeat(64);
	const localId = 'local-' + sha.slice(0, 16);
	const digest = createHash('sha256').update('approved').digest('hex');
	const cloud = { id: 'clip-cloud-1', title: 'Cloud' };
	const approved = {
		sourceSha256: sha, label: { title: 'Clip', artist: 'Creator', template: 'collection-standard' },
		decision: 'approved', renderId: 'b'.repeat(64), brandedSha256: digest, durationSeconds: 90,
		isPremiere: false, contentTags: []
	};
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'compiler-approved-'));
		intake = join(root, 'intake');
		catalog = join(root, 'catalog-v2.json');
		const previews = join(intake, '_branded_curated_current');
		mkdirSync(previews, { recursive: true });
		rendered = join(previews, 'clip__collection-standard.mp4');
		writeFileSync(rendered, 'approved');
		writeFileSync(join(previews, 'orphan__collection-standard.mp4'), 'lost source');
		writeFileSync(join(intake, 'clip.mp4'), 'original');
		writeFileSync(catalog, JSON.stringify({ items: [
			cloud,
			{ id: localId, originalSha256: sha, path: rendered, durationSeconds: 90 },
			{ id: 'branded-stale', path: join(previews, 'orphan__collection-standard.mp4'), durationSeconds: 90 }
		] }));
		vi.stubEnv('MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH', join(root, 'no-session'));
		vi.stubEnv('MEDIA_STUDIO_INCOMING_ROOT', intake);
		vi.stubEnv('MEDIA_STUDIO_BRANDING_HASH_CACHE', join(root, 'hashes.json'));
		vi.stubEnv('MEDIA_STUDIO_LOCAL_STATE_ROOT', root);
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(root, { recursive: true, force: true });
	});
	async function sync(overrides: Record<string, unknown> | null) {
		const items = overrides ? [{
			...approved, filePath: join(intake, 'clip.mp4'), brandedPath: rendered, ...overrides
		}] : [];
		reviews.mockReturnValue({ items, excludedStems: ['excluded'] });
		const fetchFn = vi.fn(async () => { throw new Error('Unexpected network call'); });
		const engine = createShowCompilerEngine({ out: root, repoRoot: root, fetchFn });
		const res = await engine.handle(new Request('http://127.0.0.1/sync-local', { method: 'POST' }), '/sync-local');
		expect(res.status).toBe(200);
		expect(fetchFn).not.toHaveBeenCalled();
		return JSON.parse(readFileSync(catalog, 'utf8')).items;
	}
	it('keeps only the approved digest from the review desk and ignores newer filename matches', async () => {
		const dir = join(intake, '_branded');
		mkdirSync(dir);
		writeFileSync(join(dir, 'clip__collection-standard.mp4'), 'other site');
		writeFileSync(join(dir, 'excluded__collection-standard.mp4'), 'excluded source');
		expect(await sync({})).toEqual([cloud, expect.objectContaining({
			id: localId, path: rendered, sha256: digest, title: 'Clip', creatorName: 'Creator'
		})]);
	});
	it.each([
		['pending review', { decision: 'pending' }],
		['missing preview', { brandedPath: null }],
		['legacy approval', { renderId: null }],
		['changed bytes', { brandedSha256: 'f'.repeat(64) }],
		['missing original', null]
	] as const)('drops stale local entries on %s without importing orphan previews', async (_name, overrides) => {
		expect(await sync(overrides)).toEqual([cloud]);
	});
});
