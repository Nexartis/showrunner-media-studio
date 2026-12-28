// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Portable Showrunner Studio Configuration & Data Bundle (`showrunner-studio-profile/v1`).
// Enables any Showrunner in the ecosystem to export their workstation presets,
// sources, autopilot settings, storage topology, Show Compiler compilations &
// transition configurations, creator attributions, branding reviews, SIGNAL
// research metadata, and Catalog Intelligence dossiers — with ZERO secrets,
// bearer tokens, cookies, API keys, or multi-GB media files — and restore them
// cleanly onto a brand-new machine.

import { workstationStateDir } from './working-storage-plan.ts';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { writeJsonAtomicSync } from './atomic-file';
import { applySqlitePragmas } from './sqlite-pragmas';
import { resolveArtifactRoot } from './media-boundary';
import {
	readStoredDesktopSession,
	resolveConfiguredSources,
	resolveDesktopIntakeRoot,
	upsertDesktopContentSource,
	type ConfiguredContentSource
} from './local-showrunner-session';
import {
	addOrUpdateStorageLocation,
	readStorageLocations,
	removeStorageLocationById,
	type StorageLocation
} from './storage-locations';
import {
	getShowrunnerAutopilot,
	type AutopilotConfig
} from './showrunner-autopilot';
import {
	readStoredAgentBackendConfig,
	saveAgentBackendConfig,
	type AgentBackendPatch,
	type AgentBackendProvider
} from './agent-os/agent-backend';
import {
	listCreatorAttributions,
	upsertCreatorAttribution,
	type CreatorAttributionRecord
} from './creator-attributions';
import {
	openBrandingReviewStore,
	type BrandingReviewRecord
} from './branding-reviews';
import {
	CatalogIntelligenceStore,
	EMPTY_INVENTORY_COLUMNS,
	catalogIntelligenceDbPath
} from './catalog-intelligence/store';
import { resolveSignalDbPath } from './signal-runtime';
import { invalidateShowCompilerCaches } from './show-compiler/engine';

export const STUDIO_PROFILE_BUNDLE_SCHEMA = 'showrunner-studio-profile/v1' as const;

export interface StudioProfileExportOptions {
	includeBranding?: boolean;
	includeCatalogIntelligence?: boolean;
	includeSignal?: boolean;
	uiPreferences?: Record<string, unknown>;
	runtimeEnv?: Record<string, unknown>;
}

export interface StudioProfileImportOptions {
	mode?: 'merge' | 'replace';
	dryRun?: boolean;
	includeBranding?: boolean;
	includeCatalogIntelligence?: boolean;
	includeSignal?: boolean;
	runtimeEnv?: Record<string, unknown>;
}

export interface PortableAgentBackendPreset {
	provider: AgentBackendProvider;
	geminiModel?: string;
	openrouterModel?: string;
	anthropicModel?: string;
	openaiModel?: string;
	fireworksModel?: string;
	xaiModel?: string;
	groqModel?: string;
	mistralModel?: string;
	deepseekModel?: string;
	ollamaBaseUrl?: string;
	ollamaModel?: string;
}

export interface StudioProfileBundlePayload {
	identity: {
		showrunnerName: string | null;
		showrunnerSlug: string | null;
		showrunnerBaseUrl: string | null;
		plane: 'prod' | 'dev' | null;
		siteSlug: string | null;
		siteLabel: string | null;
	};
	sources: ConfiguredContentSource[];
	autopilot: AutopilotConfig | null;
	storageLocations: StorageLocation[];
	agentBackend: PortableAgentBackendPreset | null;
	showCompiler: {
		state: Record<string, unknown> | null;
		enrichedMetadata: Record<string, unknown> | null;
		corrections: Record<string, unknown> | null;
		broadcastHistory: Record<string, unknown> | null;
		evictedLedger: Record<string, unknown> | null;
	};
	branding: {
		creatorAttributions: CreatorAttributionRecord[];
		reviews: BrandingReviewRecord[];
		watermarkPngBase64?: string | null;
	};
	catalogIntelligence: {
		items: Array<Record<string, unknown>>;
	};
	signal: {
		tables: Record<string, Array<Record<string, unknown>>>;
	};
	uiPreferences: Record<string, unknown>;
}

export interface StudioProfileBundle {
	schema: typeof STUDIO_PROFILE_BUNDLE_SCHEMA;
	exportedAt: string;
	studioVersion: string;
	secretsIncluded: false;
	sha256: string;
	counts: {
		sources: number;
		storageLocations: number;
		compilations: number;
		creatorAttributions: number;
		brandingReviews: number;
		catalogIntelligenceItems: number;
		signalRows: number;
	};
	payload: StudioProfileBundlePayload;
}

export interface StudioProfileImportReport {
	ok: true;
	dryRun: boolean;
	mode: 'merge' | 'replace';
	backupPath: string | null;
	restored: {
		sources: number;
		autopilot: boolean;
		storageLocations: number;
		storagePathsMissingOnHost: string[];
		agentBackend: boolean;
		compilations: number;
		showCompilerSupportFiles: string[];
		creatorAttributions: number;
		brandingReviews: number;
		catalogIntelligenceItems: number;
		signalRows: number;
		uiPreferencesKeys: string[];
	};
	uiPreferences: Record<string, unknown>;
	nextSteps: string[];
}

export class StudioProfileBundleError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly status = 400
	) {
		super(message);
		this.name = 'StudioProfileBundleError';
	}
}

const SECRET_KEY_RE = /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|cookie|bearer|private[_-]?key)/iu;

function stripSecretsDeep<T>(value: T): T {
	if (Array.isArray(value)) {
		return value.map((entry) => stripSecretsDeep(entry)) as unknown as T;
	}
	if (value && typeof value === 'object') {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			if (SECRET_KEY_RE.test(k)) continue;
			out[k] = stripSecretsDeep(v);
		}
		return out as T;
	}
	return value;
}

function readJsonSafe(filePath: string): Record<string, unknown> | null {
	try {
		if (!existsSync(filePath)) return null;
		const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
		return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

function computePayloadDigest(payload: StudioProfileBundlePayload): string {
	return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function resolveStudioVersion(): string {
	try {
		const pkgPath = join(process.cwd(), 'package.json');
		if (existsSync(pkgPath)) {
			const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
			if (typeof pkg.version === 'string' && pkg.version.trim()) return pkg.version.trim();
		}
	} catch {
		// ignore
	}
	return '1.1.0';
}

function resolveShowCompilerDir(runtimeEnv: Record<string, unknown>): string {
	const explicit = typeof runtimeEnv.DJ_SETS_OUT === 'string' ? runtimeEnv.DJ_SETS_OUT.trim() : '';
	if (explicit) return resolve(explicit);
	return join(resolveArtifactRoot(runtimeEnv), 'dj-sets-drafts-v2');
}

function resolveBrandingDbPath(runtimeEnv: Record<string, unknown>): string {
	const explicit =
		typeof runtimeEnv.MEDIA_STUDIO_BRANDING_DB_PATH === 'string'
			? runtimeEnv.MEDIA_STUDIO_BRANDING_DB_PATH.trim()
			: '';
	if (explicit) return resolve(explicit);
	const intakeRoot = resolveDesktopIntakeRoot();
	return join(workstationStateDir(intakeRoot), 'branding-reviews.db');
}

const PORTABLE_SIGNAL_TABLES = [
	'research_topics',
	'entities',
	'entity_aliases',
	'entity_relationships',
	'articles',
	'magazine_issues'
] as const;

function exportSignalTables(dbPath: string): Record<string, Array<Record<string, unknown>>> {
	const tables: Record<string, Array<Record<string, unknown>>> = {};
	if (!existsSync(dbPath)) return tables;
	let db: Database.Database | null = null;
	try {
		db = new Database(dbPath, { readonly: true, timeout: 8000 });
		applySqlitePragmas(db, { readonly: true });
		for (const table of PORTABLE_SIGNAL_TABLES) {
			const exists = db
				.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
				.get(table);
			if (!exists) continue;
			const rows = db.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>;
			tables[table] = rows.map((row) => stripSecretsDeep(row));
		}
	} catch {
		// SIGNAL DB absent or uninitialized on this host
	} finally {
		db?.close();
	}
	return tables;
}

function importSignalTables(
	dbPath: string,
	tables: Record<string, Array<Record<string, unknown>>>,
	mode: 'merge' | 'replace'
): number {
	if (!tables || typeof tables !== 'object' || Object.keys(tables).length === 0) return 0;
	if (!existsSync(dbPath)) return 0;
	let imported = 0;
	let db: Database.Database | null = null;
	try {
		db = new Database(dbPath, { timeout: 8000 });
		applySqlitePragmas(db);
		const tx = db.transaction(() => {
			for (const table of PORTABLE_SIGNAL_TABLES) {
				const rows = tables[table];
				if (!Array.isArray(rows) || rows.length === 0) continue;
				const colsMeta = db!.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
				if (colsMeta.length === 0) continue;
				const validCols = new Set(colsMeta.map((c) => c.name));
				if (mode === 'replace') {
					db!.prepare(`DELETE FROM ${table}`).run();
				}
				for (const rawRow of rows) {
					if (!rawRow || typeof rawRow !== 'object') continue;
					const keys = Object.keys(rawRow).filter((k) => validCols.has(k));
					if (keys.length === 0) continue;
					const placeholders = keys.map(() => '?').join(', ');
					const sql = `INSERT OR REPLACE INTO ${table} (${keys.join(', ')}) VALUES (${placeholders})`;
					const values = keys.map((k) => {
						const v = rawRow[k];
						if (v === undefined) return null;
						if (v !== null && typeof v === 'object') return JSON.stringify(v);
						return v;
					});
					db!.prepare(sql).run(...values);
					imported += 1;
				}
			}
		});
		tx.immediate();
	} catch (err) {
		const code = (err as { code?: string } | null)?.code ?? '';
		const msg = err instanceof Error ? err.message : String(err);
		if (
			code.startsWith('SQLITE_BUSY') ||
			code.startsWith('SQLITE_LOCKED') ||
			/SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked/iu.test(msg)
		) {
			throw err;
		}
		if (!/no such table/iu.test(msg)) {
			throw err;
		}
		// Ignore missing optional SIGNAL tables on fresh or partial schemas
	} finally {
		db?.close();
	}
	return imported;
}

function exportCatalogIntelligenceItems(dbPath: string): Array<Record<string, unknown>> {
	if (!existsSync(dbPath)) return [];
	let db: Database.Database | null = null;
	try {
		db = new Database(dbPath, { readonly: true, timeout: 8000 });
		applySqlitePragmas(db, { readonly: true });
		const exists = db
			.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'catalog_items'`)
			.get();
		if (!exists) return [];
		const rows = db.prepare(`SELECT * FROM catalog_items`).all() as Array<Record<string, unknown>>;
		return rows.map((row) => stripSecretsDeep({ ...row, ...EMPTY_INVENTORY_COLUMNS }));
	} catch {
		return [];
	} finally {
		db?.close();
	}
}

function importCatalogIntelligenceItems(
	dbPath: string,
	items: Array<Record<string, unknown>>,
	mode: 'merge' | 'replace'
): number {
	if (!Array.isArray(items) || items.length === 0) return 0;
	// Ensure schema is initialized first via CatalogIntelligenceStore
	const store = new CatalogIntelligenceStore(dbPath);
	store.close();
	let imported = 0;
	const db = new Database(dbPath, { timeout: 8000 });
	try {
		applySqlitePragmas(db);
		const colsMeta = db.prepare(`PRAGMA table_info(catalog_items)`).all() as Array<{ name: string }>;
		const validCols = new Set(colsMeta.map((c) => c.name));
		const tx = db.transaction(() => {
			if (mode === 'replace') {
				db.prepare(`DELETE FROM catalog_items`).run();
			}
			for (const rawRow of items) {
				if (!rawRow || typeof rawRow !== 'object') continue;
				const portable: Record<string, unknown> = { ...rawRow, ...EMPTY_INVENTORY_COLUMNS };
				const keys = Object.keys(portable).filter((k) => validCols.has(k));
				if (keys.length === 0) continue;
				const placeholders = keys.map(() => '?').join(', ');
				const sql = `INSERT OR REPLACE INTO catalog_items (${keys.join(', ')}) VALUES (${placeholders})`;
				const values = keys.map((k) => {
					const v = portable[k];
					if (v === undefined) return null;
					if (v !== null && typeof v === 'object') return JSON.stringify(v);
					return v;
				});
				db.prepare(sql).run(...values);
				imported += 1;
			}
		});
		tx.immediate();
	} finally {
		db.close();
	}
	return imported;
}

export function exportStudioProfileBundle(
	options: StudioProfileExportOptions = {}
): StudioProfileBundle {
	const runtimeEnv = options.runtimeEnv ?? { ...process.env };
	const includeBranding = options.includeBranding !== false;
	const includeCatalogIntelligence = options.includeCatalogIntelligence !== false;
	const includeSignal = options.includeSignal !== false;

	const storedSession = readStoredDesktopSession();
	const sources = storedSession ? resolveConfiguredSources(storedSession) : [];
	const storageLocations = readStorageLocations();

	let autopilot: AutopilotConfig | null;
	try {
		autopilot = getShowrunnerAutopilot().getSnapshot().config;
	} catch {
		autopilot = null;
	}

	let agentBackend: PortableAgentBackendPreset | null = null;
	try {
		const agentDir =
			typeof runtimeEnv.MEDIA_STUDIO_AGENT_OS_DIR === 'string' && runtimeEnv.MEDIA_STUDIO_AGENT_OS_DIR.trim()
				? resolve(runtimeEnv.MEDIA_STUDIO_AGENT_OS_DIR.trim())
				: undefined;
		const rawCfg = readStoredAgentBackendConfig(agentDir);
		if (rawCfg) {
			agentBackend = {
				provider: rawCfg.provider,
				...(rawCfg.geminiModel ? { geminiModel: rawCfg.geminiModel } : {}),
				...(rawCfg.openrouterModel ? { openrouterModel: rawCfg.openrouterModel } : {}),
				...(rawCfg.anthropicModel ? { anthropicModel: rawCfg.anthropicModel } : {}),
				...(rawCfg.openaiModel ? { openaiModel: rawCfg.openaiModel } : {}),
				...(rawCfg.fireworksModel ? { fireworksModel: rawCfg.fireworksModel } : {}),
				...(rawCfg.xaiModel ? { xaiModel: rawCfg.xaiModel } : {}),
				...(rawCfg.groqModel ? { groqModel: rawCfg.groqModel } : {}),
				...(rawCfg.mistralModel ? { mistralModel: rawCfg.mistralModel } : {}),
				...(rawCfg.deepseekModel ? { deepseekModel: rawCfg.deepseekModel } : {}),
				...(rawCfg.ollamaBaseUrl ? { ollamaBaseUrl: rawCfg.ollamaBaseUrl } : {}),
				...(rawCfg.ollamaModel ? { ollamaModel: rawCfg.ollamaModel } : {})
			};
		}
	} catch {
		agentBackend = null;
	}

	const compilerDir = resolveShowCompilerDir(runtimeEnv);
	const intakeRoot = resolveDesktopIntakeRoot();
	const showCompiler = {
		state: readJsonSafe(join(compilerDir, 'state-v2.json')),
		enrichedMetadata: readJsonSafe(join(compilerDir, 'enriched-metadata-library-v1.json')),
		corrections: readJsonSafe(join(compilerDir, 'corrections-v1.json')),
		// Playlist inventory is only valid in its originating site session.
		broadcastHistory: null,
		evictedLedger: readJsonSafe(join(intakeRoot, 'evicted-intake-ledger.json'))
	};

	const brandingDbPath = resolveBrandingDbPath(runtimeEnv);
	let creatorAttributions: CreatorAttributionRecord[] = [];
	let reviews: BrandingReviewRecord[] = [];
	if (includeBranding && existsSync(brandingDbPath)) {
		try {
			creatorAttributions = listCreatorAttributions(brandingDbPath);
		} catch {
			creatorAttributions = [];
		}
		try {
			const store = openBrandingReviewStore(brandingDbPath);
			try {
				reviews = store.list();
			} finally {
				store.close();
			}
		} catch {
			reviews = [];
		}
	}

	const catalogItems = includeCatalogIntelligence
		? exportCatalogIntelligenceItems(catalogIntelligenceDbPath(resolveArtifactRoot(runtimeEnv)))
		: [];
	const signalTables = includeSignal ? exportSignalTables(resolveSignalDbPath()) : {};

	let watermarkPngBase64: string | null = null;
	try {
		const watermarkPath = join(workstationStateDir(intakeRoot), 'brand-watermark.png');
		if (existsSync(watermarkPath)) {
			const buf = readFileSync(watermarkPath);
			if (buf.length > 0 && buf.length <= 4 * 1024 * 1024) {
				watermarkPngBase64 = buf.toString('base64');
			}
		}
	} catch {
		watermarkPngBase64 = null;
	}

	const payload: StudioProfileBundlePayload = stripSecretsDeep({
		identity: {
			showrunnerName: storedSession?.showrunnerName ?? null,
			showrunnerSlug: storedSession?.showrunnerSlug ?? null,
			showrunnerBaseUrl: storedSession?.showrunnerBaseUrl ?? null,
			plane: storedSession?.plane ?? null,
			siteSlug: storedSession?.siteSlug ?? null,
			siteLabel: storedSession?.siteLabel ?? null
		},
		sources,
		autopilot,
		storageLocations,
		agentBackend,
		showCompiler,
		branding: {
			creatorAttributions,
			reviews,
			...(watermarkPngBase64 ? { watermarkPngBase64 } : {})
		},
		catalogIntelligence: {
			items: catalogItems
		},
		signal: {
			tables: signalTables
		},
		uiPreferences: options.uiPreferences && typeof options.uiPreferences === 'object' ? options.uiPreferences : {}
	});

	const compsCount = Array.isArray(payload.showCompiler.state?.comps)
		? payload.showCompiler.state.comps.length
		: 0;
	const signalRows = Object.values(payload.signal.tables).reduce(
		(sum, list) => sum + (Array.isArray(list) ? list.length : 0),
		0
	);

	return {
		schema: STUDIO_PROFILE_BUNDLE_SCHEMA,
		exportedAt: new Date().toISOString(),
		studioVersion: resolveStudioVersion(),
		secretsIncluded: false,
		sha256: computePayloadDigest(payload),
		counts: {
			sources: payload.sources.length,
			storageLocations: payload.storageLocations.length,
			compilations: compsCount,
			creatorAttributions: payload.branding.creatorAttributions.length,
			brandingReviews: payload.branding.reviews.length,
			catalogIntelligenceItems: payload.catalogIntelligence.items.length,
			signalRows
		},
		payload
	};
}

export function validateStudioProfileBundle(raw: unknown): StudioProfileBundle {
	if (!raw || typeof raw !== 'object') {
		throw new StudioProfileBundleError('invalid_bundle', 'Profile bundle must be a JSON object.');
	}
	const obj = raw as Record<string, unknown>;
	if (obj.schema !== STUDIO_PROFILE_BUNDLE_SCHEMA) {
		throw new StudioProfileBundleError(
			'unsupported_bundle_schema',
			`Unsupported studio profile schema "${String(obj.schema ?? 'missing')}". Expected "${STUDIO_PROFILE_BUNDLE_SCHEMA}".`
		);
	}
	if (!obj.payload || typeof obj.payload !== 'object') {
		throw new StudioProfileBundleError('missing_bundle_payload', 'Profile bundle is missing payload.');
	}
	const payload = obj.payload as StudioProfileBundlePayload;
	const expectedDigest = computePayloadDigest(payload);
	if (typeof obj.sha256 !== 'string' || obj.sha256 !== expectedDigest) {
		throw new StudioProfileBundleError(
			'profile_bundle_checksum_mismatch',
			'Profile bundle integrity checksum does not match payload. The file may be corrupted or modified.'
		);
	}
	return obj as unknown as StudioProfileBundle;
}

export function importStudioProfileBundle(
	rawBundle: unknown,
	options: StudioProfileImportOptions = {}
): StudioProfileImportReport {
	const bundle = validateStudioProfileBundle(rawBundle);
	const mode: 'merge' | 'replace' = options.mode === 'replace' ? 'replace' : 'merge';
	const dryRun = options.dryRun === true;
	const includeBranding = options.includeBranding !== false;
	const includeCatalogIntelligence = options.includeCatalogIntelligence !== false;
	const includeSignal = options.includeSignal !== false;
	const runtimeEnv = options.runtimeEnv ?? { ...process.env };
	const { payload } = bundle;

	const storagePathsMissingOnHost = (payload.storageLocations ?? [])
		.filter((loc) => typeof loc?.path === 'string' && !existsSync(loc.path))
		.map((loc) => `${loc.label || loc.roles?.[0] || 'storage'}: ${loc.path}`);

	const uiPreferences =
		payload.uiPreferences && typeof payload.uiPreferences === 'object' ? payload.uiPreferences : {};

	const nextSteps: string[] = [];
	if (payload.identity?.showrunnerBaseUrl) {
		nextSteps.push(
			`Sign in to your Showrunner (${payload.identity.showrunnerName || payload.identity.showrunnerBaseUrl}) via Connect Showrunner to restore live cloud access.`
		);
	} else {
		nextSteps.push('Connect your Showrunner instance in Settings or the top header.');
	}
	if (storagePathsMissingOnHost.length > 0) {
		nextSteps.push(
			`Reconnect or remap ${storagePathsMissingOnHost.length} external/NAS storage path(s) in Settings → Storage.`
		);
	}
	if (payload.agentBackend?.provider && payload.agentBackend.provider !== 'local' && payload.agentBackend.provider !== 'external') {
		nextSteps.push(
			`Re-enter your ${payload.agentBackend.provider} API key in Settings → Agent OS (API keys are never exported in portable bundles).`
		);
	}

	if (dryRun) {
		const supportFiles = (
			['enrichedMetadata', 'corrections', 'evictedLedger'] as const
		).filter((k) => Boolean(payload.showCompiler?.[k]));
		return {
			ok: true,
			dryRun: true,
			mode,
			backupPath: null,
			restored: {
				sources: payload.sources?.length ?? 0,
				autopilot: Boolean(payload.autopilot),
				storageLocations: payload.storageLocations?.length ?? 0,
				storagePathsMissingOnHost,
				agentBackend: Boolean(payload.agentBackend),
				compilations: Array.isArray(payload.showCompiler?.state?.comps)
					? payload.showCompiler.state.comps.length
					: 0,
				showCompilerSupportFiles: supportFiles,
				creatorAttributions: includeBranding ? (payload.branding?.creatorAttributions?.length ?? 0) : 0,
				brandingReviews: includeBranding ? (payload.branding?.reviews?.length ?? 0) : 0,
				catalogIntelligenceItems: includeCatalogIntelligence
					? (payload.catalogIntelligence?.items?.length ?? 0)
					: 0,
				signalRows: includeSignal
					? Object.values(payload.signal?.tables ?? {}).reduce(
							(s, l) => s + (Array.isArray(l) ? l.length : 0),
							0
						)
					: 0,
				uiPreferencesKeys: Object.keys(uiPreferences)
			},
			uiPreferences,
			nextSteps
		};
	}

	// Automatic pre-import safety backup before mutating local workstation state
	let backupPath: string | null;
	try {
		const intakeRoot = resolveDesktopIntakeRoot();
		const backupDir = join(workstationStateDir(intakeRoot), 'profile-backups');
		mkdirSync(backupDir, { recursive: true });
		const stamp = new Date().toISOString().replaceAll(/[:.]/gu, '-');
		backupPath = join(backupDir, `pre-import-${stamp}.json`);
		const currentSnapshot = exportStudioProfileBundle({ runtimeEnv });
		writeJsonAtomicSync(backupPath, currentSnapshot, 0o600);
	} catch {
		backupPath = null;
	}

	// 1. Restore configured content sources (only when desktop session exists or via session store)
	let restoredSources = 0;
	const activeSession = readStoredDesktopSession();
	if (activeSession && Array.isArray(payload.sources)) {
		for (const src of payload.sources) {
			if (!src || typeof src.baseUrl !== 'string') continue;
			try {
				upsertDesktopContentSource({
					id: src.id,
					type: src.type,
					name: src.name,
					baseUrl: src.baseUrl,
					enabled: src.enabled,
					autoDownload: src.autoDownload,
					tags: src.tags,
					showrunnerDid: src.showrunnerDid,
					slug: src.slug
				});
				restoredSources += 1;
			} catch {
				// Ignore invalid source URL
			}
		}
	}

	// 2. Restore Autopilot config (never auto-arm enabled or autoUploadBranded from imported bundles)
	let restoredAutopilot = false;
	if (payload.autopilot && typeof payload.autopilot === 'object' && !Array.isArray(payload.autopilot)) {
		try {
			getShowrunnerAutopilot().updateConfig({
				...payload.autopilot,
				enabled: false,
				autoUploadBranded: false
			});
			restoredAutopilot = true;
		} catch {
			restoredAutopilot = false;
		}
	}

	// 3. Restore Storage Locations topology
	let restoredStorage = 0;
	if (Array.isArray(payload.storageLocations)) {
		if (mode === 'replace') {
			for (const existing of readStorageLocations()) {
				try {
					removeStorageLocationById(existing.id);
				} catch {
					// ignore
				}
			}
		}
		for (const loc of payload.storageLocations) {
			if (!loc || typeof loc.path !== 'string') continue;
			try {
				addOrUpdateStorageLocation({
					id: loc.id,
					label: loc.label || loc.roles?.[0] || 'Storage',
					roles: Array.isArray(loc.roles) && loc.roles.length > 0 ? loc.roles : ['media_library'],
					kind: loc.kind || 'local',
					path: loc.path,
					smbUrl: loc.smbUrl ?? undefined,
					enabled: loc.enabled !== false,
					maxScanDepth: typeof loc.maxScanDepth === 'number' ? loc.maxScanDepth : undefined
				});
				restoredStorage += 1;
			} catch {
				// Skip paths blocked by host policy
			}
		}
	}

	// 4. Restore secret-free Agent OS LLM backend presets
	let restoredAgentBackend = false;
	if (payload.agentBackend && typeof payload.agentBackend === 'object') {
		try {
			const patch: AgentBackendPatch = {
				provider: payload.agentBackend.provider,
				...(payload.agentBackend.geminiModel ? { geminiModel: payload.agentBackend.geminiModel } : {}),
				...(payload.agentBackend.openrouterModel
					? { openrouterModel: payload.agentBackend.openrouterModel }
					: {}),
				...(payload.agentBackend.anthropicModel ? { anthropicModel: payload.agentBackend.anthropicModel } : {}),
				...(payload.agentBackend.openaiModel ? { openaiModel: payload.agentBackend.openaiModel } : {}),
				...(payload.agentBackend.fireworksModel ? { fireworksModel: payload.agentBackend.fireworksModel } : {}),
				...(payload.agentBackend.xaiModel ? { xaiModel: payload.agentBackend.xaiModel } : {}),
				...(payload.agentBackend.groqModel ? { groqModel: payload.agentBackend.groqModel } : {}),
				...(payload.agentBackend.mistralModel ? { mistralModel: payload.agentBackend.mistralModel } : {}),
				...(payload.agentBackend.deepseekModel ? { deepseekModel: payload.agentBackend.deepseekModel } : {}),
				...(payload.agentBackend.ollamaBaseUrl ? { ollamaBaseUrl: payload.agentBackend.ollamaBaseUrl } : {}),
				...(payload.agentBackend.ollamaModel ? { ollamaModel: payload.agentBackend.ollamaModel } : {})
			};
			const agentDir =
				typeof runtimeEnv.MEDIA_STUDIO_AGENT_OS_DIR === 'string' && runtimeEnv.MEDIA_STUDIO_AGENT_OS_DIR.trim()
					? resolve(runtimeEnv.MEDIA_STUDIO_AGENT_OS_DIR.trim())
					: undefined;
			saveAgentBackendConfig(patch, agentDir);
			restoredAgentBackend = true;
		} catch {
			restoredAgentBackend = false;
		}
	}

	// 5. Restore Show Compiler compilations, running orders, transitions & support ledgers
	const compilerDir = resolveShowCompilerDir(runtimeEnv);
	const intakeRoot = resolveDesktopIntakeRoot();
	mkdirSync(compilerDir, { recursive: true });
	mkdirSync(intakeRoot, { recursive: true });

	let restoredCompilations = 0;
	const incomingState = payload.showCompiler?.state;
	if (incomingState && Array.isArray(incomingState.comps)) {
		const statePath = join(compilerDir, 'state-v2.json');
		if (mode === 'replace' || !existsSync(statePath)) {
			writeJsonAtomicSync(statePath, incomingState, 0o600);
			restoredCompilations = incomingState.comps.length;
		} else {
			const existingState = readJsonSafe(statePath) ?? {
				schema: 'aimvs-dj-sets-state/v2',
				revision: 0,
				comps: []
			};
			const existingComps = Array.isArray(existingState.comps)
				? (existingState.comps as Array<Record<string, unknown>>)
				: [];
			const byId = new Map<string, Record<string, unknown>>(
				existingComps.map((c) => [String(c.id ?? ''), c])
			);
			for (const comp of incomingState.comps as Array<Record<string, unknown>>) {
				const id = String(comp?.id ?? '');
				if (!id) continue;
				byId.set(id, comp);
				restoredCompilations += 1;
			}
			const nextRev = Math.max(Number(existingState.revision ?? 0), Number(incomingState.revision ?? 0)) + 1;
			writeJsonAtomicSync(
				statePath,
				{
					...existingState,
					revision: nextRev,
					updatedAt: new Date().toISOString(),
					comps: [...byId.values()]
				},
				0o600
			);
		}
	}

	const supportFilesRestored: string[] = [];
	const supportMap: Array<[keyof StudioProfileBundlePayload['showCompiler'], string]> = [
		['enrichedMetadata', join(compilerDir, 'enriched-metadata-library-v1.json')],
		['corrections', join(compilerDir, 'corrections-v1.json')],
		['evictedLedger', join(intakeRoot, 'evicted-intake-ledger.json')]
	];
	for (const [key, dest] of supportMap) {
		const data = payload.showCompiler?.[key];
		if (!data) continue;
		writeJsonAtomicSync(dest, data, 0o600);
		supportFilesRestored.push(key);
	}
	invalidateShowCompilerCaches(compilerDir);

	// 6. Restore Branding Attributions & Reviews
	const brandingDbPath = resolveBrandingDbPath(runtimeEnv);
	let restoredAttributions = 0;
	let restoredReviews = 0;
	if (includeBranding) {
		mkdirSync(dirname(brandingDbPath), { recursive: true });
		for (const attr of payload.branding?.creatorAttributions ?? []) {
			if (!attr?.displayName) continue;
			try {
				upsertCreatorAttribution(
					{
						displayName: attr.displayName,
						creatorDid: attr.creatorDid,
						creatorEmail: attr.creatorEmail,
						handle: attr.primaryHandle,
						platform: attr.primaryPlatform,
						allHandles: attr.allHandles,
						sourceUrl: attr.sourceUrl,
						verificationSource: attr.verificationSource
					},
					brandingDbPath
				);
				restoredAttributions += 1;
			} catch {
				// Skip malformed attribution row
			}
		}
		if ((payload.branding?.reviews ?? []).length > 0) {
			const store = openBrandingReviewStore(brandingDbPath);
			try {
				for (const rev of payload.branding.reviews) {
					if (!rev?.sourceSha256 || !rev?.title) continue;
					try {
						store.upsert({
							sourceSha256: rev.sourceSha256,
							sourcePath: rev.sourcePath || `portable://${rev.sourceSha256}`,
							title: rev.title,
							artist: rev.artist,
							handle: rev.handle,
							platform: rev.platform,
							template: rev.template,
							decision: rev.decision,
							note: rev.note,
							reviewerName: rev.reviewerName,
							researchStatus: rev.researchStatus,
							research: rev.research,
							isPremiere: rev.isPremiere
						});
						restoredReviews += 1;
					} catch {
						// Skip invalid review row
					}
				}
			} finally {
				store.close();
			}
		}
		if (typeof payload.branding?.watermarkPngBase64 === 'string' && payload.branding.watermarkPngBase64.length > 0) {
			try {
				const buf = Buffer.from(payload.branding.watermarkPngBase64, 'base64');
				if (buf.length > 0 && buf.length <= 4 * 1024 * 1024) {
					const dest = join(workstationStateDir(intakeRoot), 'brand-watermark.png');
					mkdirSync(dirname(dest), { recursive: true });
					writeFileSync(dest, buf, { mode: 0o600 });
				}
			} catch {
				// Ignore malformed watermark payload
			}
		}
	}

	// 7. Restore Catalog Intelligence Dossiers & Metadata
	const restoredCatalogItems = includeCatalogIntelligence
		? importCatalogIntelligenceItems(
				catalogIntelligenceDbPath(resolveArtifactRoot(runtimeEnv)),
				payload.catalogIntelligence?.items ?? [],
				mode
			)
		: 0;

	// 8. Restore SIGNAL Research Corpus
	const restoredSignalRows = includeSignal
		? importSignalTables(resolveSignalDbPath(), payload.signal?.tables ?? {}, mode)
		: 0;

	return {
		ok: true,
		dryRun: false,
		mode,
		backupPath,
		restored: {
			sources: restoredSources,
			autopilot: restoredAutopilot,
			storageLocations: restoredStorage,
			storagePathsMissingOnHost,
			agentBackend: restoredAgentBackend,
			compilations: restoredCompilations,
			showCompilerSupportFiles: supportFilesRestored,
			creatorAttributions: restoredAttributions,
			brandingReviews: restoredReviews,
			catalogIntelligenceItems: restoredCatalogItems,
			signalRows: restoredSignalRows,
			uiPreferencesKeys: Object.keys(uiPreferences)
		},
		uiPreferences,
		nextSteps
	};
}
