// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// D1-compatible better-sqlite3 adapter for packaged desktop & Node runtimes.
// Implements the exact prepare().bind().first()/all()/run(), batch(), and exec()
// contract used by nexartis-research-flipper so shared SIGNAL 2.0 modules run
// identically on local SQLite (zero wrangler/Miniflare) and Cloudflare D1.

import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { SignalDatabase, SignalStatement } from './types.ts';

function normalizeParam(value: unknown): unknown {
	if (value === undefined) return null;
	if (typeof value === 'boolean') return value ? 1 : 0;
	return value;
}

const STMT_CACHE_MAX = 256;

class BetterSqliteStatement implements SignalStatement {
	private boundValues: unknown[] = [];

	constructor(
		private readonly db: Database.Database,
		private readonly stmtCache: Map<string, Database.Statement>,
		private readonly sql: string,
		initialValues: unknown[] = []
	) {
		this.boundValues = initialValues;
	}

	private getStatement(): Database.Statement {
		let stmt = this.stmtCache.get(this.sql);
		if (stmt) {
			this.stmtCache.delete(this.sql);
			this.stmtCache.set(this.sql, stmt);
			return stmt;
		}
		stmt = this.db.prepare(this.sql);
		if (this.stmtCache.size >= STMT_CACHE_MAX) {
			const oldest = this.stmtCache.keys().next().value;
			if (oldest !== undefined) this.stmtCache.delete(oldest);
		}
		this.stmtCache.set(this.sql, stmt);
		return stmt;
	}

	bind(...values: unknown[]): SignalStatement {
		return new BetterSqliteStatement(
			this.db,
			this.stmtCache,
			this.sql,
			values.map((v) => normalizeParam(v))
		);
	}

	async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
		const stmt = this.getStatement();
		const row = stmt.get(...this.boundValues) as Record<string, unknown> | undefined;
		if (!row) return null;
		if (colName) return (row[colName] as T | undefined) ?? null;
		return row as T;
	}

	async all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: boolean }> {
		const stmt = this.getStatement();
		const rows = stmt.all(...this.boundValues) as T[];
		return { results: rows, success: true };
	}

	async run(): Promise<{ success: boolean; meta: { changes: number; last_row_id: number } }> {
		const stmt = this.getStatement();
		const info = stmt.run(...this.boundValues);
		return {
			success: true,
			meta: {
				changes: Number(info.changes ?? 0),
				last_row_id: Number(info.lastInsertRowid ?? 0)
			}
		};
	}

	/** Internal synchronous execution for atomic batch transactions. */
	_runSync(): unknown {
		const stmt = this.getStatement();
		if (stmt.reader) {
			return { results: stmt.all(...this.boundValues), success: true };
		}
		const info = stmt.run(...this.boundValues);
		return {
			success: true,
			meta: {
				changes: Number(info.changes ?? 0),
				last_row_id: Number(info.lastInsertRowid ?? 0)
			}
		};
	}
}

export function createBetterSqliteD1(dbPath: string): SignalDatabase {
	if (dbPath !== ':memory:') {
		mkdirSync(dirname(dbPath), { recursive: true });
	}
	const sqlite = new Database(dbPath);
	sqlite.pragma('journal_mode = WAL');
	sqlite.pragma('synchronous = NORMAL');
	sqlite.pragma('busy_timeout = 10000');
	sqlite.pragma('foreign_keys = ON');
	sqlite.pragma('temp_store = MEMORY');
	sqlite.pragma('cache_size = -16000');
	sqlite.pragma('mmap_size = 67108864');
	const stmtCache = new Map<string, Database.Statement>();

	return {
		prepare(sql: string): SignalStatement {
			return new BetterSqliteStatement(sqlite, stmtCache, sql);
		},
		async batch(statements: SignalStatement[]): Promise<unknown[]> {
			const tx = sqlite.transaction((stmts: SignalStatement[]) =>
				stmts.map((s) => {
					if (s instanceof BetterSqliteStatement) return s._runSync();
					throw new Error('Incompatible statement passed to better-sqlite3 batch');
				})
			);
			return tx(statements);
		},
		async exec(sql: string): Promise<unknown> {
			sqlite.exec(sql);
			return { success: true };
		},
		close(): void {
			sqlite.close();
		}
	};
}
