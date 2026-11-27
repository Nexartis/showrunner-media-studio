// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { isAbsolute, join, resolve } from 'node:path';
import {
	mkdir,
	readFile,
	readdir,
	rename,
	unlink,
	writeFile
} from 'node:fs/promises';

import {
	CURATION_SEQUENCE_ID_PATTERN,
	CURATION_SEQUENCE_SCHEMA_VERSION,
	curationSequenceDraftSchema,
	curationSequenceSchema,
	type CurationSequence,
	type CurationSequenceDraft
} from './contracts';

/**
 * Durable curation-sequence store.
 *
 * One JSON document per sequence under `<root>/.media-studio/curation-sequences/`.
 * Writes are atomic (temp file + rename) and revision-fenced: a save must
 * present the revision it last read, and a mismatch is refused with
 * `curation_sequence_revision_conflict`. An in-process per-id lock closes the
 * read-then-write window for this sidecar's own callers.
 */

export const CURATION_STORE_ROOT_ENV = 'MEDIA_STUDIO_CURATION_STORE_ROOT';
export const CURATION_SEQUENCE_DIRECTORY = join('.media-studio', 'curation-sequences');
export const CURATION_SEQUENCE_REVISION_CONFLICT = 'curation_sequence_revision_conflict';

export type CurationSequenceErrorCode =
	| typeof CURATION_SEQUENCE_REVISION_CONFLICT
	| 'curation_sequence_request_invalid'
	| 'curation_sequence_id_invalid'
	| 'curation_sequence_corrupt'
	| 'curation_sequence_read_failed'
	| 'curation_sequence_write_failed'
	| 'curation_sequence_store_root_invalid';

export class CurationSequenceError extends Error {
	constructor(
		readonly code: CurationSequenceErrorCode,
		message: string,
		readonly status = 400,
		options?: { cause?: unknown }
	) {
		super(message, options);
		this.name = 'CurationSequenceError';
	}
}

/** Minimal filesystem seam so tests can run the store in memory. */
export interface CurationSequenceFileSystem {
	readFile(path: string): Promise<string>;
	writeFile(path: string, data: string): Promise<void>;
	rename(from: string, to: string): Promise<void>;
	mkdir(path: string): Promise<void>;
	readdir(path: string): Promise<string[]>;
	unlink?(path: string): Promise<void>;
}

const nodeFileSystem: CurationSequenceFileSystem = {
	async readFile(path) {
		return (await readFile(path, 'utf8')) as string;
	},
	async writeFile(path, data) {
		await writeFile(path, data, 'utf8');
	},
	async rename(from, to) {
		await rename(from, to);
	},
	async mkdir(path) {
		await mkdir(path, { recursive: true });
	},
	async readdir(path) {
		return (await readdir(path)) as string[];
	},
	async unlink(path) {
		await unlink(path);
	}
};

export interface CurationSequenceStoreOptions {
	root: string;
	fs?: CurationSequenceFileSystem;
	now?: () => Date;
}

export interface CurationSequenceStore {
	root: string;
	directory: string;
	loadSequence(id: string): Promise<CurationSequence | null>;
	listSequences(): Promise<CurationSequence[]>;
	saveSequence(draft: CurationSequenceDraft, expectedRevision: number): Promise<CurationSequence>;
}

let temporaryCounter = 0;

function isErrnoException(error: unknown, code: string): boolean {
	return (
		error !== null &&
		typeof error === 'object' &&
		(error as NodeJS.ErrnoException).code === code
	);
}

function assertSequenceId(id: string): void {
	if (!CURATION_SEQUENCE_ID_PATTERN.test(id)) {
		throw new CurationSequenceError(
			'curation_sequence_id_invalid',
			'Sequence id must be a lowercase slug (letters, digits, dash or underscore)',
			400
		);
	}
}

function assertExpectedRevision(expectedRevision: number): void {
	if (
		!Number.isSafeInteger(expectedRevision) ||
		expectedRevision < 0
	) {
		throw new CurationSequenceError(
			'curation_sequence_request_invalid',
			'Expected revision must be a non-negative integer',
			400
		);
	}
}

/**
 * The sequence document root. Set `MEDIA_STUDIO_CURATION_STORE_ROOT` to an
 * absolute path; otherwise the sidecar's working directory is used.
 */
export function resolveCurationStoreRoot(runtime: Record<string, unknown> = process.env): string {
	const configured = runtime[CURATION_STORE_ROOT_ENV];
	if (configured === undefined || configured === null || configured === '') {
		return resolve(process.cwd());
	}
	if (typeof configured !== 'string') {
		throw new CurationSequenceError(
			'curation_sequence_store_root_invalid',
			`${CURATION_STORE_ROOT_ENV} must be an absolute path`,
			500
		);
	}
	const trimmed = configured.trim();
	if (!trimmed) return resolve(process.cwd());
	if (!isAbsolute(trimmed)) {
		throw new CurationSequenceError(
			'curation_sequence_store_root_invalid',
			`${CURATION_STORE_ROOT_ENV} must be an absolute path`,
			500
		);
	}
	return resolve(trimmed);
}

export function createCurationSequenceStore(
	options: CurationSequenceStoreOptions
): CurationSequenceStore {
	const root = resolve(options.root);
	const directory = join(root, CURATION_SEQUENCE_DIRECTORY);
	const fileSystem = options.fs ?? nodeFileSystem;
	const now = options.now ?? (() => new Date());
	const locks = new Map<string, Promise<unknown>>();

	function sequencePath(id: string): string {
		return join(directory, `${id}.json`);
	}

	async function withLock<T>(id: string, task: () => Promise<T>): Promise<T> {
		const previous = locks.get(id) ?? Promise.resolve();
		const current = previous.catch(() => undefined).then(task);
		locks.set(id, current);
		try {
			return await current;
		} finally {
			if (locks.get(id) === current) locks.delete(id);
		}
	}

	async function readSequenceFile(id: string): Promise<CurationSequence | null> {
		const filePath = sequencePath(id);
		let raw: string;
		try {
			raw = await fileSystem.readFile(filePath);
		} catch (error) {
			if (isErrnoException(error, 'ENOENT')) return null;
			throw new CurationSequenceError(
				'curation_sequence_read_failed',
				`Curation sequence ${id} could not be read`,
				500
			);
		}
		let value: unknown;
		try {
			value = JSON.parse(raw);
		} catch {
			throw new CurationSequenceError(
				'curation_sequence_corrupt',
				`Curation sequence ${id} contains invalid JSON`,
				500
			);
		}
		const parsed = curationSequenceSchema.safeParse(value);
		if (!parsed.success || parsed.data.id !== id) {
			throw new CurationSequenceError(
				'curation_sequence_corrupt',
				`Curation sequence ${id} does not match the sequence contract`,
				500
			);
		}
		return parsed.data;
	}

	async function writeSequence(sequence: CurationSequence): Promise<void> {
		await fileSystem.mkdir(directory);
		temporaryCounter += 1;
		const temporaryPath = join(
			directory,
			`.${sequence.id}.${process.pid}.${temporaryCounter}.tmp`
		);
		try {
			await fileSystem.writeFile(temporaryPath, `${JSON.stringify(sequence, null, 2)}\n`);
			await fileSystem.rename(temporaryPath, sequencePath(sequence.id));
		} catch (error) {
			const removeTemporary = fileSystem.unlink;
			if (removeTemporary) {
				await removeTemporary(temporaryPath).catch(() => undefined);
			}
			throw new CurationSequenceError(
				'curation_sequence_write_failed',
				`Curation sequence ${sequence.id} could not be saved`,
				500,
				{ cause: error }
			);
		}
	}

	return {
		root,
		directory,
		async loadSequence(id) {
			assertSequenceId(id);
			return await readSequenceFile(id);
		},
		async listSequences() {
			let names: string[];
			try {
				names = await fileSystem.readdir(directory);
			} catch (error) {
				if (isErrnoException(error, 'ENOENT')) return [];
				throw new CurationSequenceError(
					'curation_sequence_read_failed',
					'Curation sequence directory could not be read',
					500
				);
			}
			const ids = names
				.filter((name) => name.endsWith('.json') && !name.startsWith('.'))
				.map((name) => name.slice(0, -'.json'.length))
				.filter((id) => CURATION_SEQUENCE_ID_PATTERN.test(id));
			const sequences: CurationSequence[] = [];
			for (const id of ids) {
				const sequence = await readSequenceFile(id);
				if (sequence) sequences.push(sequence);
			}
			return sequences.sort((left, right) => {
				const byUpdated = Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
				if (byUpdated !== 0) return byUpdated;
				return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
			});
		},
		async saveSequence(draft, expectedRevision) {
			assertExpectedRevision(expectedRevision);
			if (draft && typeof draft === 'object' && typeof draft.id === 'string') {
				assertSequenceId(draft.id);
			}
			const parsedDraft = curationSequenceDraftSchema.safeParse(draft);
			if (!parsedDraft.success) {
				throw new CurationSequenceError(
					'curation_sequence_request_invalid',
					'Curation sequence payload is invalid',
					400
				);
			}
			const id = parsedDraft.data.id;
			assertSequenceId(id);

			return await withLock(id, async () => {
				const existing = await readSequenceFile(id);
				const currentRevision = existing?.revision ?? 0;
				if (currentRevision !== expectedRevision) {
					throw new CurationSequenceError(
						CURATION_SEQUENCE_REVISION_CONFLICT,
						`Curation sequence ${id} is at revision ${currentRevision}, expected ${expectedRevision}`,
						409
					);
				}
				const next = {
					schemaVersion: CURATION_SEQUENCE_SCHEMA_VERSION,
					id,
					name: parsedDraft.data.name,
					items: [...parsedDraft.data.items],
					revision: expectedRevision + 1,
					updatedAt: now().toISOString()
				};
				const parsed = curationSequenceSchema.safeParse(next);
				if (!parsed.success) {
					throw new CurationSequenceError(
						'curation_sequence_request_invalid',
						'Curation sequence revision could not be materialized',
						400
					);
				}
				await writeSequence(parsed.data);
				return parsed.data;
			});
		}
	};
}
