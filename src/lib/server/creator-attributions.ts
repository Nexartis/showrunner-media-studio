// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Persistent Creator Attribution Registry.
// Stores canonical social handles per creator (keyed by normalized artist name,
// creatorDid, and creatorEmail) inside the local branding SQLite database so a
// verified handle discovered by SIGNAL or entered by a curator cascades across
// every current and future video by that creator.

import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Database from 'better-sqlite3';
import {
	areWebvhDidsEquivalent,
	didLookupCandidates,
	parseOcmeWebvhDid
} from '../did/ocme-did';
import { extractSocialHandles, listSignalDocs } from '../../../packages/signal-core/src/index';
import { getEmbeddedSignalRuntime } from './signal-runtime';

export const ATTRIBUTION_PLATFORMS = ['X', 'YT', 'IG', 'TikTok', 'Suno', 'Udio'] as const;
export type AttributionPlatform = (typeof ATTRIBUTION_PLATFORMS)[number];

const PLATFORM_PRIORITY: Record<string, number> = {
	X: 0,
	YT: 1,
	IG: 2,
	TikTok: 3,
	Suno: 4,
	Udio: 5
};

export const ATTRIBUTION_HANDLE_RE = /^(X|IG|YT|TikTok|Suno|Udio): @[A-Za-z0-9_.-]{1,36}$/u;

export interface CreatorHandleCandidate {
	handle: string;
	platform: string;
	sourceUrl?: string;
}

export type AttributionVerificationSource = 'curator' | 'did' | 'submission' | 'signal' | 'seed';

export function isTrustedAttributionSource(source: string | null | undefined): boolean {
	return source === 'curator' || source === 'did';
}

export interface CreatorAttributionRecord {
	creatorKey: string;
	displayName: string;
	creatorDid: string;
	creatorEmail: string;
	primaryHandle: string;
	primaryPlatform: string;
	allHandles: CreatorHandleCandidate[];
	sourceUrl: string;
	verificationSource: AttributionVerificationSource;
	updatedAt: string;
}

const CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS creator_attributions (
  creator_key TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  creator_did TEXT NOT NULL DEFAULT '',
  creator_email TEXT NOT NULL DEFAULT '',
  primary_handle TEXT NOT NULL DEFAULT '',
  primary_platform TEXT NOT NULL DEFAULT 'X',
  all_handles_json TEXT NOT NULL DEFAULT '[]',
  source_url TEXT NOT NULL DEFAULT '',
  verification_source TEXT NOT NULL DEFAULT 'curator',
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_creator_attributions_did ON creator_attributions(creator_did);
CREATE INDEX IF NOT EXISTS idx_creator_attributions_email ON creator_attributions(creator_email);
CREATE INDEX IF NOT EXISTS idx_creator_attributions_email_lower ON creator_attributions(lower(creator_email));
`;

export function normalizeCreatorKey(name: string): string {
	return String(name || '')
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/gu, '')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim()
		.toLowerCase();
}

export function normalizeAttributionHandle(
	rawHandle: string,
	fallbackPlatform = 'X'
): { handle: string; platform: string } | null {
	const trimmed = String(rawHandle || '').trim();
	if (!trimmed) return null;

	// Accept full social URLs pasted directly into the Handle field
	const fromUrl = extractSocialHandles(trimmed);
	if (fromUrl.length > 0) {
		const ranked = rankSocialHandles(fromUrl);
		return { handle: ranked[0].handle, platform: ranked[0].platform };
	}

	const prefixed = trimmed.match(
		/^(X|Twitter|IG|Instagram|YT|YouTube|TikTok|Suno|Udio):\s*@?([A-Za-z0-9_.-]{1,36})$/iu
	);
	if (prefixed) {
		const rawPlat = prefixed[1].toLowerCase();
		const platform =
			rawPlat === 'twitter' || rawPlat === 'x'
				? 'X'
				: rawPlat === 'instagram' || rawPlat === 'ig'
					? 'IG'
					: rawPlat === 'youtube' || rawPlat === 'yt'
						? 'YT'
						: rawPlat === 'tiktok'
							? 'TikTok'
							: rawPlat === 'suno'
								? 'Suno'
								: 'Udio';
		const clean = prefixed[2].replace(/^@+/u, '').replace(/[.,;:!?)]+$/u, '');
		if (!clean) return null;
		return { handle: `${platform}: @${clean}`, platform };
	}

	const bare = trimmed.replace(/^@+/u, '').replace(/[.,;:!?)]+$/u, '');
	if (!/^[A-Za-z0-9_.-]{1,36}$/u.test(bare)) return null;
	const plat = (ATTRIBUTION_PLATFORMS as readonly string[]).includes(fallbackPlatform)
		? fallbackPlatform
		: 'X';
	return { handle: `${plat}: @${bare}`, platform: plat };
}

export function rankSocialHandles<T extends { handle: string; platform: string }>(
	handles: T[]
): T[] {
	const seen = new Set<string>();
	const deduped: T[] = [];
	for (const item of handles) {
		const key = item.handle.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		deduped.push(item);
	}
	return deduped.sort((a, b) => {
		const pa = PLATFORM_PRIORITY[a.platform] ?? 99;
		const pb = PLATFORM_PRIORITY[b.platform] ?? 99;
		return pa - pb;
	});
}

function brandingDbPath(explicitPath?: string): string {
	return (
		explicitPath ??
		process.env.MEDIA_STUDIO_BRANDING_DB_PATH ??
		resolve(process.cwd(), '.media-studio/branding-reviews.db')
	);
}

interface RawRow {
	creator_key: string;
	display_name: string;
	creator_did: string;
	creator_email: string;
	primary_handle: string;
	primary_platform: string;
	all_handles_json: string;
	source_url: string;
	verification_source: string;
	updated_at: string;
}

function mapRow(row: RawRow): CreatorAttributionRecord {
	let allHandles: CreatorHandleCandidate[] = [];
	try {
		const parsed = JSON.parse(row.all_handles_json || '[]');
		if (Array.isArray(parsed)) {
			allHandles = parsed.filter(
				(x): x is CreatorHandleCandidate =>
					Boolean(x) && typeof x.handle === 'string' && typeof x.platform === 'string'
			);
		}
	} catch {
		allHandles = [];
	}
	const verificationSource: AttributionVerificationSource =
		row.verification_source === 'curator' ||
		row.verification_source === 'did' ||
		row.verification_source === 'signal' ||
		row.verification_source === 'submission' ||
		row.verification_source === 'seed'
			? row.verification_source
			: 'curator';
	return {
		creatorKey: row.creator_key,
		displayName: row.display_name,
		creatorDid: row.creator_did,
		creatorEmail: row.creator_email,
		primaryHandle: row.primary_handle,
		primaryPlatform: row.primary_platform,
		allHandles,
		sourceUrl: row.source_url,
		verificationSource,
		updatedAt: row.updated_at
	};
}

const initializedAttributionDbs = new Set<string>();
const pooledReadOnlyAttributionDbs = new Map<string, Database.Database>();

function openAttributionDb(explicitPath?: string, readOnly = false): Database.Database {
	const dbPath = brandingDbPath(explicitPath);
	const alreadyInit = initializedAttributionDbs.has(dbPath);
	if (!alreadyInit) {
		mkdirSync(dirname(dbPath), { recursive: true });
		const initDb = new Database(dbPath);
		try {
			initDb.pragma('foreign_keys = ON');
			initDb.pragma('journal_mode = WAL');
			initDb.pragma('synchronous = NORMAL');
			initDb.pragma('busy_timeout = 10000');
			initDb.exec(CREATE_TABLE);
			initializedAttributionDbs.add(dbPath);
		} finally {
			initDb.close();
		}
	}
	if (readOnly) {
		let pooled = pooledReadOnlyAttributionDbs.get(dbPath);
		if (pooled && !pooled.open) {
			pooledReadOnlyAttributionDbs.delete(dbPath);
			pooled = undefined;
		}
		if (!pooled) {
			pooled = new Database(dbPath, { readonly: true });
			pooled.pragma('foreign_keys = ON');
			pooled.pragma('busy_timeout = 10000');
			pooled.pragma('temp_store = MEMORY');
			pooled.pragma('cache_size = -16000');
			pooledReadOnlyAttributionDbs.set(dbPath, pooled);
		}
		return pooled;
	}
	const db = new Database(dbPath);
	db.pragma('foreign_keys = ON');
	db.pragma('busy_timeout = 10000');
	db.pragma('synchronous = NORMAL');
	db.pragma('temp_store = MEMORY');
	return db;
}

export function isAttributionDatabaseForeignKeysEnabled(dbPath?: string): {
	readOnly: boolean;
	readWrite: boolean;
} {
	const ro = openAttributionDb(dbPath, true);
	const rw = openAttributionDb(dbPath, false);
	try {
		return {
			readOnly: ro.pragma('foreign_keys', { simple: true }) === 1,
			readWrite: rw.pragma('foreign_keys', { simple: true }) === 1
		};
	} finally {
		rw.close();
	}
}

export function listCreatorAttributions(dbPath?: string): CreatorAttributionRecord[] {
	const db = openAttributionDb(dbPath, true);
	const rows = db
		.prepare('SELECT * FROM creator_attributions ORDER BY display_name COLLATE NOCASE ASC')
		.all() as RawRow[];
	return rows.map(mapRow);
}

export function lookupCreatorAttribution(
	query: { artist?: string; creatorDid?: string; creatorEmail?: string },
	dbPath?: string,
	options: { trustedOnly?: boolean } = {}
): CreatorAttributionRecord | null {
	const trustedOnly = options.trustedOnly === true;
	const accepts = (row: RawRow | undefined): CreatorAttributionRecord | null => {
		if (!row || !row.primary_handle) return null;
		const mapped = mapRow(row);
		if (trustedOnly && !isTrustedAttributionSource(mapped.verificationSource)) return null;
		return mapped;
	};
	const db = openAttributionDb(dbPath, true);
	const did = query.creatorDid?.trim();
	if (did) {
		const stmt = db.prepare('SELECT * FROM creator_attributions WHERE creator_did = ? LIMIT 1');
		for (const candidate of didLookupCandidates(did)) {
			const byDid = accepts(stmt.get(candidate) as RawRow | undefined);
			if (byDid) return byDid;
		}
		const parsed = parseOcmeWebvhDid(did);
		if (parsed && !parsed.isSiteDid) {
			const suffixRows = db
				.prepare('SELECT * FROM creator_attributions WHERE creator_did LIKE ?')
				.all(`%:${parsed.entityType}:${parsed.entityId}`) as RawRow[];
			for (const row of suffixRows) {
				if (areWebvhDidsEquivalent(row.creator_did, did)) {
					const mapped = accepts(row);
					if (mapped) return mapped;
				}
			}
		}
	}
	const email = query.creatorEmail?.trim().toLowerCase();
	if (email) {
		const byEmail = accepts(
			db
				.prepare('SELECT * FROM creator_attributions WHERE lower(creator_email) = ? LIMIT 1')
				.get(email) as RawRow | undefined
		);
		if (byEmail) return byEmail;
	}
	const key = normalizeCreatorKey(query.artist ?? '');
	if (key) {
		const byKey = accepts(
			db
				.prepare('SELECT * FROM creator_attributions WHERE creator_key = ? LIMIT 1')
				.get(key) as RawRow | undefined
		);
		if (byKey) return byKey;
	}
	return null;
}

export interface UpsertCreatorAttributionInput {
	displayName: string;
	creatorDid?: string;
	creatorEmail?: string;
	handle?: string;
	platform?: string;
	allHandles?: CreatorHandleCandidate[];
	sourceUrl?: string;
	verificationSource?: AttributionVerificationSource;
	/** When false, never overwrite an existing curator-verified handle. */
	overwriteCurator?: boolean;
	/**
	 * When true and `verificationSource === 'did'` with no handles in the DID,
	 * clears any previously stored untrusted (`signal`/`submission`/`seed`) handle
	 * while preserving curator-entered handles.
	 */
	clearUntrustedWhenEmpty?: boolean;
}

const GENERIC_CREATOR_KEYS = new Set([
	'aimvs creator',
	'unknown creator',
	'unknown',
	'creator',
	'artist',
	'anonymous'
]);

export function upsertCreatorAttribution(
	input: UpsertCreatorAttributionInput,
	dbPath?: string
): CreatorAttributionRecord | null {
	const displayName = String(input.displayName || '').trim();
	const creatorKey = normalizeCreatorKey(displayName);
	if (!creatorKey || GENERIC_CREATOR_KEYS.has(creatorKey)) return null;

	const normalized = input.handle
		? normalizeAttributionHandle(input.handle, input.platform || 'X')
		: null;
	const verificationSource = input.verificationSource ?? 'curator';
	const now = new Date().toISOString();

	const db = openAttributionDb(dbPath);
	try {
		const existingRow = db
			.prepare('SELECT * FROM creator_attributions WHERE creator_key = ?')
			.get(creatorKey) as RawRow | undefined;
		const existing = existingRow ? mapRow(existingRow) : null;

		const preserveCuratorHandle =
			existing &&
			existing.verificationSource === 'curator' &&
			Boolean(existing.primaryHandle) &&
			verificationSource !== 'curator' &&
			!input.overwriteCurator;

		// Authoritative DID handles cannot be overwritten by lower-tier SIGNAL / submission / seed writes.
		const preserveDidHandle =
			existing &&
			existing.verificationSource === 'did' &&
			Boolean(existing.primaryHandle) &&
			verificationSource !== 'curator' &&
			verificationSource !== 'did';

		const preserveHigherTier = Boolean(preserveCuratorHandle || preserveDidHandle);

		// When a DID resolves cleanly with handles (or authoritatively empty), do not blend
		// stale lower-tier SIGNAL guesses into the authoritative handle set.
		const didReplacesUntrusted =
			verificationSource === 'did' &&
			!preserveCuratorHandle &&
			(!existing || existing.verificationSource !== 'curator');

		const clearEmptyDid =
			didReplacesUntrusted &&
			input.clearUntrustedWhenEmpty === true &&
			!normalized &&
			(input.allHandles?.length ?? 0) === 0;

		const mergedHandles = clearEmptyDid
			? []
			: rankSocialHandles([
					...(normalized
						? [{ handle: normalized.handle, platform: normalized.platform, sourceUrl: input.sourceUrl }]
						: []),
					...(input.allHandles ?? []),
					...(didReplacesUntrusted ? [] : (existing?.allHandles ?? []))
				]);

		// X is always the first-choice broadcast attribution platform:
		// - Explicit curator saves set the exact chosen handle.
		// - Authoritative DID writes replace untrusted SIGNAL/submission guesses cleanly.
		// - Lower-tier writes never clobber curator or DID handles.
		const topRanked = mergedHandles[0];
		const nextHandle = clearEmptyDid
			? ''
			: preserveHigherTier
				? existing!.primaryHandle
				: verificationSource === 'curator'
					? (normalized?.handle ?? topRanked?.handle ?? existing?.primaryHandle ?? '')
					: (topRanked?.handle ?? normalized?.handle ?? (didReplacesUntrusted ? '' : existing?.primaryHandle ?? ''));
		const nextPlatform = clearEmptyDid
			? 'X'
			: preserveHigherTier
				? existing!.primaryPlatform
				: verificationSource === 'curator'
					? (normalized?.platform ?? topRanked?.platform ?? existing?.primaryPlatform ?? 'X')
					: (topRanked?.platform ?? normalized?.platform ?? (didReplacesUntrusted ? 'X' : existing?.primaryPlatform ?? 'X'));
		const nextSource = clearEmptyDid
			? 'did'
			: preserveHigherTier
				? existing!.verificationSource
				: nextHandle
					? verificationSource
					: (existing?.verificationSource ?? verificationSource);

		db.prepare(
			`INSERT INTO creator_attributions (
				creator_key, display_name, creator_did, creator_email,
				primary_handle, primary_platform, all_handles_json,
				source_url, verification_source, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(creator_key) DO UPDATE SET
				display_name = excluded.display_name,
				creator_did = CASE WHEN excluded.creator_did != '' THEN excluded.creator_did ELSE creator_attributions.creator_did END,
				creator_email = CASE WHEN excluded.creator_email != '' THEN excluded.creator_email ELSE creator_attributions.creator_email END,
				primary_handle = excluded.primary_handle,
				primary_platform = excluded.primary_platform,
				all_handles_json = excluded.all_handles_json,
				source_url = CASE WHEN excluded.source_url != '' THEN excluded.source_url ELSE creator_attributions.source_url END,
				verification_source = excluded.verification_source,
				updated_at = excluded.updated_at`
		).run(
			creatorKey,
			displayName,
			input.creatorDid?.trim() || existing?.creatorDid || '',
			input.creatorEmail?.trim().toLowerCase() || existing?.creatorEmail || '',
			nextHandle,
			nextPlatform,
			JSON.stringify(mergedHandles.slice(0, 12)),
			input.sourceUrl?.trim() || existing?.sourceUrl || '',
			nextSource,
			now
		);

		const saved = db
			.prepare('SELECT * FROM creator_attributions WHERE creator_key = ?')
			.get(creatorKey) as RawRow | undefined;
		return saved ? mapRow(saved) : null;
	} finally {
		db.close();
	}
}

/**
 * Harvest verified handles from all compiled embedded SIGNAL dossiers and
 * register them into `creator_attributions` without clobbering curator edits.
 */
export async function syncAttributionsFromSignalDb(dbPath?: string): Promise<{
	scannedDocs: number;
	syncedCreators: string[];
}> {
	const runtime = await getEmbeddedSignalRuntime();
	const docs = await listSignalDocs(runtime.db, { limit: 300 });
	const syncedCreators: string[] = [];

	for (const doc of docs) {
		const handles = rankSocialHandles(extractSocialHandles(doc.body));
		if (handles.length === 0) continue;
		const saved = upsertCreatorAttribution(
			{
				displayName: doc.title,
				handle: handles[0].handle,
				platform: handles[0].platform,
				allHandles: handles,
				verificationSource: 'signal',
				overwriteCurator: false
			},
			dbPath
		);
		if (saved?.primaryHandle) {
			syncedCreators.push(`${saved.displayName} (${saved.primaryHandle})`);
		}
	}

	return { scannedDocs: docs.length, syncedCreators };
}
