// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Embedded SIGNAL 2.0 SQLite runtime & unified Keychain provider env resolver
// for Showrunner Media Studio desktop.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
	ensureSignalSchema,
	type SignalDatabase,
	type SignalProviderEnv
} from '../../../packages/signal-core/src/index';
import { resolveDesktopIntakeRoot } from './local-showrunner-session';
import { keychainProviderSecrets, readProviderCredential } from './provider-settings';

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

function legacySignalConfigPath(): string {
	const explicit = process.env.MEDIA_STUDIO_SIGNAL_CONFIG_PATH?.trim();
	if (explicit) return resolve(explicit);
	return join(dirname(resolveDesktopIntakeRoot()), 'signal-config.json');
}

let migratedLegacyExaKey = false;

async function migrateLegacyPlaintextExaKey(): Promise<string | undefined> {
	if (migratedLegacyExaKey) return undefined;
	migratedLegacyExaKey = true;
	const cfgPath = legacySignalConfigPath();
	if (!existsSync(cfgPath)) return undefined;
	try {
		const parsed = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
			url?: string;
			exaApiKey?: string;
		};
		const legacyKey = typeof parsed?.exaApiKey === 'string' ? parsed.exaApiKey.trim() : '';
		if (!legacyKey) return undefined;
		try {
			await keychainProviderSecrets.write('exa', legacyKey);
			// Wipe plaintext secret from disk after verified Keychain migration
			const next = { ...(parsed.url ? { url: parsed.url } : {}) };
			writeFileSync(cfgPath, JSON.stringify(next, null, 2), { mode: 0o600 });
		} catch {
			// If OS keychain is unavailable (e.g. headless CI), return key in-memory without wiping
		}
		return legacyKey;
	} catch {
		return undefined;
	}
}

export async function resolveSignalProviderEnv(): Promise<SignalProviderEnv> {
	const [exaKey, jinaKey, openrouterKey, anthropicKey, openaiKey, voyageKey] = await Promise.all([
		readProviderCredential('exa').catch(() => undefined),
		readProviderCredential('jina').catch(() => undefined),
		readProviderCredential('openrouter').catch(() => undefined),
		readProviderCredential('anthropic').catch(() => undefined),
		readProviderCredential('openai').catch(() => undefined),
		readProviderCredential('voyage').catch(() => undefined)
	]);
	const migratedExa = exaKey ? undefined : await migrateLegacyPlaintextExaKey();
	return {
		exaApiKey: exaKey || migratedExa || process.env.EXA_API_KEY?.trim() || undefined,
		jinaApiKey: jinaKey || process.env.JINA_API_KEY?.trim() || undefined,
		openrouterApiKey: openrouterKey || process.env.OPENROUTER_API_KEY?.trim() || undefined,
		anthropicApiKey: anthropicKey || process.env.ANTHROPIC_API_KEY?.trim() || undefined,
		openaiApiKey: openaiKey || process.env.OPENAI_API_KEY?.trim() || undefined,
		voyageApiKey: voyageKey || process.env.VOYAGE_API_KEY?.trim() || undefined,
		openrouterModel: process.env.SIGNAL_OPENROUTER_MODEL?.trim() || 'anthropic/claude-3.5-sonnet'
	};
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
