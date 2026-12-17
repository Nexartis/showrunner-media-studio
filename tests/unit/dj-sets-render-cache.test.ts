// SPDX-License-Identifier: MIT
import { hostname } from 'node:os';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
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

	it('recovers one dead local worker exactly once but keeps uncertain and remote locks', async () => {
		const file = join(root, '.production.lock');
		const ended = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
		const proof = {
			host: hostname(),
			pid: ended.pid,
			token: randomUUID(),
			at: new Date().toISOString()
		};
		for (const ambiguous of [
			'{',
			JSON.stringify({ ...proof, host: undefined }),
			JSON.stringify({ ...proof, host: 'another-machine' })
		]) {
			await writeFile(file, ambiguous);
			await expect(acquireProductionLock(root)).rejects.toThrow('production_busy');
			expect(await readFile(file, 'utf8')).toBe(ambiguous);
		}
		await writeFile(file, JSON.stringify(proof));
		const results = await Promise.allSettled([
			acquireProductionLock(root),
			acquireProductionLock(root)
		]);
		expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
		for (const r of results) if (r.status === 'fulfilled') await r.value();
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
});
