// SPDX-License-Identifier: MIT
import type Database from 'better-sqlite3';

export interface SqlitePragmaOptions {
	readonly?: boolean;
	busyTimeoutMs?: number;
	cacheSizeKb?: number;
	mmapSizeBytes?: number;
}

export function applySqlitePragmas(
	db: Database.Database,
	opts?: SqlitePragmaOptions
): void {
	const busyTimeoutMs = Math.max(0, Math.trunc(opts?.busyTimeoutMs ?? 8000));
	const cacheSizeKb = Math.abs(Math.trunc(opts?.cacheSizeKb ?? 16000));
	const mmapSizeBytes = Math.max(0, Math.trunc(opts?.mmapSizeBytes ?? 67108864));

	db.pragma(`busy_timeout = ${busyTimeoutMs}`);
	db.pragma('temp_store = MEMORY');
	db.pragma(`cache_size = -${cacheSizeKb}`);

	if (!opts?.readonly) {
		db.pragma('journal_mode = WAL');
		db.pragma('synchronous = NORMAL');
		db.pragma('foreign_keys = ON');
		db.pragma(`mmap_size = ${mmapSizeBytes}`);
	}
}
