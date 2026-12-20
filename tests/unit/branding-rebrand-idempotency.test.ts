// SPDX-License-Identifier: MIT
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const spawnMock = vi.hoisted(() => vi.fn(() => ({ on: vi.fn(), unref: vi.fn() })));

vi.mock('node:child_process', async (importOriginal) => ({
	...(await importOriginal<typeof import('node:child_process')>()),
	spawn: spawnMock
}));

import {
	brandingStore,
	closeBrandingStore,
	startRebrandJob
} from '../../src/lib/server/branding-service';

const roots: string[] = [];
let root = '';
let jobsRoot = '';

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'branding-replay-in-'));
	jobsRoot = mkdtempSync(join(tmpdir(), 'branding-replay-jobs-'));
	roots.push(root, jobsRoot);
	process.env.MEDIA_STUDIO_BRANDING_DB_PATH = join(root, 'branding.db');
	process.env.MEDIA_STUDIO_BRANDING_JOBS_ROOT = jobsRoot;
	process.env.MEDIA_STUDIO_INCOMING_ROOT = root;
	vi.stubEnv('MEDIA_STUDIO_MIN_FREE_DISK_BYTES', '0');
	vi.stubEnv('MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH', join(root, 'session.json'));
	spawnMock.mockClear();
});

afterEach(() => {
	vi.unstubAllEnvs();
	closeBrandingStore();
	delete process.env.MEDIA_STUDIO_BRANDING_DB_PATH;
	delete process.env.MEDIA_STUDIO_BRANDING_JOBS_ROOT;
	delete process.env.MEDIA_STUDIO_INCOMING_ROOT;
	for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('re-brand request idempotency (NEE-P-IDEMPOTENT)', () => {
	it('replays the running job for an identical approved-label set', () => {
		const sha = 'b'.repeat(64);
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

		const runtime = { MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify([root]) };
		const first = startRebrandJob(runtime);
		const second = startRebrandJob(runtime);

		expect(second.id).toBe(first.id);
		expect(second.requestKey).toBe(first.requestKey);
		expect(spawnMock).toHaveBeenCalledTimes(1);
	});

	it('pins the logo bytes and isolates replay by active Showrunner site', () => {
		const path = join(root, 'logo.png');
		vi.stubEnv('SHOWRUNNER_WATERMARK_LOGO_PATH', path);
		writeFileSync(path, 'original');
		writeFileSync(join(root, 'clip.mp4'), '');
		brandingStore().upsert({
			sourceSha256: 'a'.repeat(64), sourcePath: join(root, 'clip.mp4'),
			title: 'Gold Hour', artist: 'Blake Brody', handle: 'X: @blakebrody',
			decision: 'approved', researchStatus: 'verified'
		});
		closeBrandingStore();
		const runtime = { MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify([root]) };
		const original = startRebrandJob(runtime);
		const workerLogo = join(jobsRoot, original.id, 'brand-watermark.png');
		expect(spawnMock).toHaveBeenCalledWith(expect.anything(), expect.anything(),
			expect.objectContaining({
				env: expect.objectContaining({ SHOWRUNNER_WATERMARK_LOGO_PATH: workerLogo })
			}));
		writeFileSync(path, 'replacement');
		const replaced = startRebrandJob(runtime);
		expect(replaced.id).not.toBe(original.id);
		expect(readFileSync(workerLogo, 'utf8')).toBe('original');
		expect(startRebrandJob(runtime).id).toBe(replaced.id);

		const setSite = (siteDid: string) => writeFileSync(join(root, 'session.json'), JSON.stringify({
			schemaVersion: 1, plane: 'dev', email: 'studio@example.org',
			accessToken: 'fixture', refreshToken: 'fixture', siteDid
		}));
		setSite('did:webvh:example.org:showrunner:fixture:site:first');
		const firstSite = startRebrandJob(runtime);
		setSite('did:webvh:example.org:showrunner:fixture:site:second');
		const secondSite = startRebrandJob(runtime);
		expect(secondSite.id).not.toBe(firstSite.id);
		expect(startRebrandJob(runtime).id).toBe(secondSite.id);
		expect(spawnMock).toHaveBeenCalledTimes(4);
	});
});
