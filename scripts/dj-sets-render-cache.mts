// SPDX-License-Identifier: MIT
/** Verified derived segments, bounded to each programme's latest successful plan. */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
	link,
	lstat,
	mkdir,
	mkdtemp,
	open,
	readFile,
	readdir,
	rename,
	rm,
	rmdir,
	unlink,
	writeFile
} from 'node:fs/promises';
import { join } from 'node:path';
import { hostname } from 'node:os';

export function segmentRenderKey(settings: unknown): string {
	return createHash('sha256').update(JSON.stringify(settings)).digest('hex');
}

async function fileEvidence(path: string): Promise<{ bytes: number; sha256: string }> {
	const info = await lstat(path);
	if (!info.isFile() || info.isSymbolicLink()) throw new Error('render_cache_file_invalid');
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(path)) hash.update(chunk);
	return { bytes: info.size, sha256: hash.digest('hex') };
}

type SegmentReceipt = {
	schema: 'aimvs-segment-cache/v1';
	key: string;
	video: { bytes: number; sha256: string };
	audio: { bytes: number; sha256: string };
};

function entryPath(root: string, key: string): string {
	if (!/^[a-f0-9]{64}$/u.test(key)) throw new Error('render_cache_key_invalid');
	return join(root, key);
}

/** Missing entries are misses. Existing corrupt entries refuse visibly. */
export async function reuseSegment(
	root: string,
	key: string,
	video: string,
	audio: string
): Promise<boolean> {
	const entry = entryPath(root, key);
	let receipt: SegmentReceipt;
	try {
		const info = await lstat(entry);
		if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('render_cache_entry_invalid');
		receipt = JSON.parse(await readFile(join(entry, 'receipt.json'), 'utf8')) as SegmentReceipt;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			// A missing receipt inside an existing entry is incomplete, not a miss.
			try {
				await lstat(entry);
			} catch (missing) {
				if ((missing as NodeJS.ErrnoException).code === 'ENOENT') return false;
				throw missing;
			}
		}
		throw error;
	}
	if (receipt.schema !== 'aimvs-segment-cache/v1' || receipt.key !== key)
		throw new Error('render_cache_receipt_invalid');
	for (const [name, target] of [
		['video', video],
		['audio', audio]
	] as const) {
		const source = join(entry, name === 'video' ? 'video.mp4' : 'audio.wav');
		const actual = await fileEvidence(source);
		if (actual.bytes !== receipt[name]?.bytes || actual.sha256 !== receipt[name]?.sha256) {
			throw new Error('render_cache_digest_mismatch');
		}
		await link(source, target);
	}
	return true;
}

export async function saveSegment(
	root: string,
	key: string,
	video: string,
	audio: string
): Promise<void> {
	await mkdir(root, { recursive: true });
	const scratch = await mkdtemp(join(root, '.entry-'));
	try {
		const receipt: SegmentReceipt = {
			schema: 'aimvs-segment-cache/v1',
			key,
			video: await fileEvidence(video),
			audio: await fileEvidence(audio)
		};
		await link(video, join(scratch, 'video.mp4'));
		await link(audio, join(scratch, 'audio.wav'));
		await writeFile(join(scratch, 'receipt.json'), JSON.stringify(receipt) + '\n');
		await rename(scratch, entryPath(root, key));
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}
}

/** Called only after successful programme verification under its production lock.
 * Removes only known derived cache files, never original media or arbitrary folders. */
export async function pruneSegments(root: string, retained: ReadonlySet<string>): Promise<void> {
	let entries;
	try {
		entries = await readdir(root, { withFileTypes: true });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
		throw error;
	}
	for (const entry of entries) {
		if (!entry.isDirectory() || !/^[a-f0-9]{64}$/u.test(entry.name) || retained.has(entry.name))
			continue;
		const directory = join(root, entry.name);
		for (const file of ['receipt.json', 'video.mp4', 'audio.wav'])
			await unlink(join(directory, file));
		await rmdir(directory);
	}
}

// Serialize recovery across competing restarts. Age alone never proves a worker exited.
async function recoverLocalOwner(path: string): Promise<boolean> {
	const guard = path + '.recovery';
	try {
		await mkdir(guard);
	} catch {
		return false;
	}
	try {
		const st = await lstat(path);
		if (!st.isFile() || st.size > 1024) return false;
		const original = await readFile(path, 'utf8');
		const owner = JSON.parse(original);
		if (
			!owner.host ||
			owner.host !== hostname() ||
			!Number.isSafeInteger(owner.pid) ||
			owner.pid <= 1 ||
			typeof owner.token !== 'string' ||
			!/^[0-9a-f-]{36}$/.test(owner.token) ||
			!Number.isFinite(Date.parse(owner.at))
		)
			return false;
		try {
			process.kill(owner.pid, 0);
			return false;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return false;
		}
		if ((await readFile(path, 'utf8')) !== original) return false;
		await rename(path, path + '.interrupted-' + randomUUID());
		return true;
	} catch {
		return false;
	} finally {
		await rmdir(guard);
	}
}

/** Render and master use the same exclusive lock so one cannot replace another's input. */
export async function acquireProductionLock(directory: string): Promise<() => Promise<void>> {
	await mkdir(directory, { recursive: true });
	const path = join(directory, '.production.lock');
	const witness = JSON.stringify({
		host: hostname(),
		pid: process.pid,
		token: randomUUID(),
		at: new Date().toISOString()
	});
	let handle;
	try {
		handle = await open(path, 'wx');
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
			if (await recoverLocalOwner(path)) {
				console.warn('Recovered interrupted local render. Checking cached segments before reuse.');
				return acquireProductionLock(directory);
			}
			throw new Error(
				'production_busy: render or mastering already owns this programme; inspect .production.lock before retrying',
				{ cause: error }
			);
		}
		throw error;
	}
	try {
		await handle.writeFile(witness);
	} finally {
		await handle.close();
	}
	return async () => {
		if ((await readFile(path, 'utf8')) !== witness)
			throw new Error('production_lock_ownership_changed');
		await unlink(path);
	};
}
