// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Embedded SIGNAL 2.0 SQLite runtime for Showrunner Media Studio desktop.
// Lazily loads @nexartis/signal-core/sqlite (better-sqlite3) so Cloudflare
// Workers builds never bundle native SQLite while the packaged desktop app
// runs SIGNAL Research Monster & Editorial Magazine natively in-process.

import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { ensureSignalSchema, type SignalDatabase } from '../../../packages/signal-core/src/index';
import { resolveDesktopIntakeRoot } from './local-showrunner-session';

export interface EmbeddedSignalRuntime {
	db: SignalDatabase;
	workspaceRoot: string;
	dbPath: string;
}

export function resolveSignalWorkspaceRoot(): string {
	const explicit = process.env.MEDIA_STUDIO_SIGNAL_ROOT?.trim();
	if (explicit) return resolve(explicit);
	return join(dirname(resolveDesktopIntakeRoot()), 'signal');
}

export function resolveSignalDbPath(): string {
	const explicit = process.env.MEDIA_STUDIO_SIGNAL_DB_PATH?.trim();
	if (explicit) return resolve(explicit);
	return join(resolveSignalWorkspaceRoot(), 'signal.sqlite');
}

let cachedRuntimePromise: Promise<EmbeddedSignalRuntime> | null = null;
let cachedDbPath = '';

export async function getEmbeddedSignalRuntime(): Promise<EmbeddedSignalRuntime> {
	const dbPath = resolveSignalDbPath();
	if (cachedRuntimePromise && cachedDbPath === dbPath) {
		return cachedRuntimePromise;
	}
	cachedDbPath = dbPath;
	cachedRuntimePromise = (async () => {
		try {
			const workspaceRoot = resolveSignalWorkspaceRoot();
			if (!existsSync(workspaceRoot)) {
				mkdirSync(workspaceRoot, { recursive: true });
			}
			const { createBetterSqliteD1 } = await import('../../../packages/signal-core/src/d1-sqlite');
			const db = createBetterSqliteD1(dbPath);
			await ensureSignalSchema(db);
			return { db, workspaceRoot, dbPath };
		} catch (cause) {
			cachedRuntimePromise = null;
			cachedDbPath = '';
			throw cause;
		}
	})();
	return cachedRuntimePromise;
}

export function resetEmbeddedSignalRuntimeForTest(): void {
	cachedRuntimePromise = null;
	cachedDbPath = '';
}
