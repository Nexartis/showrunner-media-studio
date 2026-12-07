// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
	spawnMock.mockClear();
});

afterEach(() => {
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
});
