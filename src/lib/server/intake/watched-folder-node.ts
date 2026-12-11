// SPDX-License-Identifier: MIT
import { readdir, stat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

import type { WatchedFileSample } from '../../intake/contracts.ts';
import {
	diffWatchedFolderScans,
	isWatchedVideoFileName,
	watchedFileKey
} from '../../intake/watched-folder.ts';

export interface WatchedFolderCycle {
	at: string;
	baseline: boolean;
	discovered: number;
	stable: number;
	enqueued: number;
	duplicate: number;
}

export interface WatchedFolderSupervisor {
	start(): Promise<void>;
	stop(): Promise<void>;
	scanOnce(): Promise<WatchedFolderCycle>;
}

export async function scanWatchedFolder(path: string): Promise<WatchedFileSample[]> {
	if (!isAbsolute(path) || path.includes('\0')) throw new Error('watched_folder_path_invalid');
	const directory = resolve(path);
	let entries;
	try {
		entries = await readdir(directory, { withFileTypes: true });
	} catch {
		throw new Error('watched_folder_unreadable');
	}
	const samples: WatchedFileSample[] = [];
	for (const entry of entries) {
		if (!entry.isFile() || !isWatchedVideoFileName(entry.name)) continue;
		const info = await stat(join(directory, entry.name));
		if (info.size > 0) samples.push({ name: entry.name, size: info.size, mtimeMs: info.mtimeMs });
	}
	return samples.sort((left, right) => left.name.localeCompare(right.name));
}

export function createWatchedFolderSupervisor(input: {
	bindingId: string;
	path: string;
	pollIntervalMs?: number;
	clock?: () => Date;
	onStable(samples: readonly WatchedFileSample[]): Promise<{ created: number; duplicate: number }>;
	log?: (message: string) => void;
}): WatchedFolderSupervisor {
	const pollIntervalMs = input.pollIntervalMs ?? 5_000;
	if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 50)
		throw new Error('watched_poll_interval_invalid');
	const handled = new Set<string>();
	let previous: WatchedFileSample[] | undefined;
	let stopping = false;
	let wake: (() => void) | undefined;
	let running: Promise<void> | undefined;

	async function scanOnce(): Promise<WatchedFolderCycle> {
		const current = await scanWatchedFolder(input.path);
		const at = (input.clock ?? (() => new Date()))().toISOString();
		if (!previous) {
			previous = current;
			return {
				at,
				baseline: true,
				discovered: current.length,
				stable: 0,
				enqueued: 0,
				duplicate: 0
			};
		}
		const diff = diffWatchedFolderScans(previous, current);
		previous = current;
		const stable = diff.stable.filter(
			(sample) => !handled.has(watchedFileKey(input.bindingId, sample))
		);
		if (stable.length === 0) {
			return {
				at,
				baseline: false,
				discovered: current.length,
				stable: 0,
				enqueued: 0,
				duplicate: 0
			};
		}
		const outcome = await input.onStable(stable);
		for (const sample of stable) handled.add(watchedFileKey(input.bindingId, sample));
		return {
			at,
			baseline: false,
			discovered: current.length,
			stable: stable.length,
			enqueued: outcome.created,
			duplicate: outcome.duplicate
		};
	}

	function sleep(): Promise<void> {
		return new Promise((resolveSleep) => {
			const timer = setTimeout(() => {
				wake = undefined;
				resolveSleep();
			}, pollIntervalMs);
			wake = () => {
				clearTimeout(timer);
				wake = undefined;
				resolveSleep();
			};
		});
	}

	async function run(): Promise<void> {
		input.log?.(`watched-folder-ready:${input.bindingId}`);
		while (!stopping) {
			try {
				const cycle = await scanOnce();
				input.log?.(`watched-folder-cycle:${JSON.stringify(cycle)}`);
			} catch (error) {
				input.log?.(
					`watched-folder-failed:${error instanceof Error ? error.message : String(error)}`
				);
			}
			await sleep();
		}
		input.log?.(`watched-folder-stopped:${input.bindingId}`);
	}

	function start(): Promise<void> {
		running ??= run();
		return running;
	}

	return {
		start,
		async stop() {
			stopping = true;
			wake?.();
			await running;
		},
		scanOnce
	};
}
