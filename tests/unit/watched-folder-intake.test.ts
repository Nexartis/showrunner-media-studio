import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
	createWatchedFolderSupervisor,
	scanWatchedFolder
} from '../../src/lib/server/intake/watched-folder-node.ts';

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('watched-folder intake', () => {
	it('admits only top-level stable video files once and never mutates source bytes', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-watch-'));
		roots.push(root);
		writeFileSync(join(root, 'ready.mp4'), 'immutable-video');
		writeFileSync(join(root, '.hidden.mov'), 'hidden');
		writeFileSync(join(root, 'notes.txt'), 'not-video');
		mkdirSync(join(root, 'nested'));
		writeFileSync(join(root, 'nested', 'nested.mp4'), 'nested-video');
		const admitted: string[][] = [];
		const supervisor = createWatchedFolderSupervisor({
			bindingId: 'showrunner-inbox',
			path: root,
			onStable: async (samples) => {
				admitted.push(samples.map((sample) => sample.name));
				return { created: samples.length, duplicate: 0 };
			}
		});

		expect(await scanWatchedFolder(root)).toHaveLength(1);
		expect(await supervisor.scanOnce()).toMatchObject({ baseline: true, stable: 0 });
		expect(await supervisor.scanOnce()).toMatchObject({ baseline: false, stable: 1, enqueued: 1 });
		expect(await supervisor.scanOnce()).toMatchObject({ baseline: false, stable: 0, enqueued: 0 });
		expect(admitted).toEqual([['ready.mp4']]);
		expect(readFileSync(join(root, 'ready.mp4'), 'utf8')).toBe('immutable-video');
	});

	it('waits for a growing file to settle across two consecutive scans', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-watch-growing-'));
		roots.push(root);
		writeFileSync(join(root, 'growing.mov'), 'one');
		let admitted = 0;
		const supervisor = createWatchedFolderSupervisor({
			bindingId: 'growing-inbox',
			path: root,
			onStable: async (samples) => {
				admitted += samples.length;
				return { created: samples.length, duplicate: 0 };
			}
		});

		await supervisor.scanOnce();
		writeFileSync(join(root, 'growing.mov'), 'one-two-three');
		expect(await supervisor.scanOnce()).toMatchObject({ stable: 0 });
		expect(await supervisor.scanOnce()).toMatchObject({ stable: 1, enqueued: 1 });
		expect(admitted).toBe(1);
	});
});
