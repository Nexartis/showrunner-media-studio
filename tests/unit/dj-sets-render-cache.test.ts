// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	acquireProductionLock,
	pruneSegments,
	reuseSegment,
	saveSegment,
	segmentRenderKey
} from '../../scripts/dj-sets-render-cache.mts';

describe('verified programme segment cache', () => {
	let root: string;
	let cache: string;
	let video: string;
	let audio: string;
	const key = segmentRenderKey({ source: 'a', gainDb: 0 });
	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), 'dj-segment-cache-'));
		cache = join(root, 'cache');
		video = join(root, 'video.mp4');
		audio = join(root, 'audio.wav');
		await writeFile(video, 'fixture picture');
		await writeFile(audio, 'fixture sound');
	});
	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it('reuses only verified picture/audio and keeps active links alive during pruning', async () => {
		const picture = join(root, 'reused.mp4');
		const sound = join(root, 'reused.wav');
		expect(await reuseSegment(cache, key, picture, sound)).toBe(false);
		await saveSegment(cache, key, video, audio);
		expect(await reuseSegment(cache, key, picture, sound)).toBe(true);
		expect((await stat(picture)).ino).toBe((await stat(video)).ino);
		await pruneSegments(cache, new Set());
		expect(await readFile(picture, 'utf8')).toBe('fixture picture');
		expect(await readFile(sound, 'utf8')).toBe('fixture sound');
		expect(
			await reuseSegment(cache, key, join(root, 'missing.mp4'), join(root, 'missing.wav'))
		).toBe(false);
	});

	it('refuses corrupted or incomplete entries instead of presenting cached bytes as valid', async () => {
		await saveSegment(cache, key, video, audio);
		await writeFile(join(cache, key, 'audio.wav'), 'tampered sound');
		await expect(
			reuseSegment(cache, key, join(root, 'bad.mp4'), join(root, 'bad.wav'))
		).rejects.toThrow('render_cache_digest_mismatch');
		const incomplete = segmentRenderKey({ source: 'b' });
		await mkdir(join(cache, incomplete));
		await expect(
			reuseSegment(cache, incomplete, join(root, 'half.mp4'), join(root, 'half.wav'))
		).rejects.toThrow();
	});

	it('preserves retained cache entries and refuses simultaneous production on one programme', async () => {
		await saveSegment(cache, key, video, audio);
		await pruneSegments(cache, new Set([key]));
		expect(await reuseSegment(cache, key, join(root, 'kept.mp4'), join(root, 'kept.wav'))).toBe(
			true
		);
		const release = await acquireProductionLock(root);
		await expect(acquireProductionLock(root)).rejects.toThrow('production_busy');
		await release();
		const releaseAgain = await acquireProductionLock(root);
		await releaseAgain();
	});

	it('reclaims a stale same-host lock owned by a dead PID, but keeps foreign-host and corrupt locks', async () => {
		const lockPath = join(root, '.production.lock');
		// Foreign-host lock must never be reclaimed on a shared NAS even if the PID is dead locally.
		await writeFile(
			lockPath,
			JSON.stringify({ pid: 999_999_999, host: `${hostname()}-other`, token: 'foreign', at: new Date(0).toISOString() })
		);
		await expect(acquireProductionLock(root)).rejects.toThrow('production_busy');

		// Truncated/corrupt lock may still be mid-write by a live owner.
		await writeFile(lockPath, '{');
		await expect(acquireProductionLock(root)).rejects.toThrow('production_busy');

		// Same-host lock with a dead PID is reclaimed cleanly.
		await writeFile(
			lockPath,
			JSON.stringify({ pid: 999_999_999, host: hostname(), token: 'dead', at: new Date(0).toISOString() })
		);
		const release = await acquireProductionLock(root);
		const written = JSON.parse(await readFile(lockPath, 'utf8')) as { pid: number; host: string };
		expect(written.pid).toBe(process.pid);
		expect(written.host).toBe(hostname());
		await release();
	});
});
