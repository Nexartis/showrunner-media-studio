// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import type { CurationSafety } from './contracts';

/**
 * Catalog metadata enrichment.
 *
 * The DJ Sets editor catalog starts as the filesystem inventory
 * (`id/path/name/kind/durationSeconds`). This module merges the three
 * metadata planes that already exist on disk — analysis records, the
 * curation inventory cache and Showrunner/DID bundles — into one read model
 * the editor can display and search.
 *
 * Precedence is fixed and field-by-field: `analysis > inventory > showrunner >
 * filename`. Nothing is fabricated: a field with no source stays undefined
 * rather than receiving a default (`artist: 'Unknown'` is deliberately not
 * produced here). The filename tier is a documented reconstruction for
 * branded clips, not a guess: only the artist prefix is derived, and only for
 * `kind: 'clip'` items.
 */

export const CATALOG_METADATA_FIELDS = [
	'sha256',
	'width',
	'height',
	'fps',
	'hasAudio',
	'loudnessLufs',
	'safety',
	'reasons',
	'artist',
	'label',
	'genre',
	'tags',
	'branding',
	'contentDid',
	'creatorDid',
	'creatorName',
	'title',
	'uploadedAt'
] as const;

export type CatalogMetadataField = (typeof CATALOG_METADATA_FIELDS)[number];

/** The optional metadata plane of a catalog item. */
export interface CatalogMetadata {
	sha256?: string;
	width?: number;
	height?: number;
	fps?: number;
	hasAudio?: boolean;
	loudnessLufs?: number;
	safety?: CurationSafety;
	reasons?: string[];
	artist?: string;
	label?: string;
	genre?: string;
	tags?: string[];
	branding?: string;
	contentDid?: string;
	creatorDid?: string;
	creatorName?: string;
	title?: string;
	uploadedAt?: string;
	/** Inventory byte size, when a cache record proves it. */
	sizeBytes?: number;
	/** Inventory mtime (ms), when a cache record proves it. */
	mtimeMs?: number;
}

/** The fields every catalog item already carries from the filesystem scan. */
export interface CatalogBaseItem {
	id: string;
	path: string;
	name: string;
	kind: string;
	durationSeconds: number;
}

export type EnrichedCatalogItem = CatalogBaseItem & CatalogMetadata;

export interface AnalysisMetadataSource {
	sha256?: unknown;
	technical?: {
		width?: unknown;
		height?: unknown;
		fps?: unknown;
		audioCodec?: unknown;
		audioChannels?: unknown;
		loudnessLufs?: unknown;
		hasAudio?: unknown;
	} | null;
	safety?: {
		status?: unknown;
		reasons?: unknown;
	} | null;
}

export interface InventoryMetadataSource {
	sha256?: unknown;
	size?: unknown;
	mtimeMs?: unknown;
	probe?: {
		width?: unknown;
		height?: unknown;
		fps?: unknown;
		hasAudio?: unknown;
		loudnessLufs?: unknown;
		artist?: unknown;
		label?: unknown;
		genre?: unknown;
		tags?: unknown;
		branding?: unknown;
		safety?: unknown;
	} | null;
}

/** Normalised Showrunner/DID record. Every field is optional evidence. */
export interface ShowrunnerMetadataRecord extends CatalogMetadata {
	fileName?: string;
}

export interface FilenameMetadataSource {
	fileName: string;
	kind?: string;
}

export interface CatalogMetadataSources {
	analysis?: AnalysisMetadataSource;
	inventory?: InventoryMetadataSource;
	showrunner?: ShowrunnerMetadataRecord;
	filename?: FilenameMetadataSource;
}

const SAFETY_STATES: readonly CurationSafety[] = ['clear', 'needs_review', 'blocked', 'unknown'];
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const MAX_TEXT = 2_000;
const MAX_TAGS = 64;

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

function asText(value: unknown, max = MAX_TEXT): string | undefined {
	if (typeof value !== 'string') return undefined;
	const trimmed = value.trim();
	if (!trimmed) return undefined;
	return trimmed.slice(0, max);
}

function asNumber(value: unknown): number | undefined {
	const parsed =
		typeof value === 'number'
			? value
			: typeof value === 'string' && value.trim()
				? Number(value)
				: Number.NaN;
	return Number.isFinite(parsed) ? parsed : undefined;
}

function asNonNegativeNumber(value: unknown): number | undefined {
	const parsed = asNumber(value);
	return parsed !== undefined && parsed >= 0 ? parsed : undefined;
}

function asInteger(value: unknown): number | undefined {
	const parsed = asNonNegativeNumber(value);
	return parsed !== undefined && Number.isInteger(parsed) ? parsed : undefined;
}

function asPositiveNumber(value: unknown): number | undefined {
	const parsed = asNumber(value);
	return parsed !== undefined && parsed > 0 ? parsed : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
	return typeof value === 'boolean' ? value : undefined;
}

function asSha256(value: unknown): string | undefined {
	const text = asText(value, 128)?.toLowerCase();
	return text !== undefined && SHA256_PATTERN.test(text) ? text : undefined;
}

function asDid(value: unknown): string | undefined {
	const text = asText(value, 500);
	return text !== undefined && /^did:[a-z0-9]+:/iu.test(text) ? text : undefined;
}

function asSafety(value: unknown): CurationSafety | undefined {
	return typeof value === 'string' && (SAFETY_STATES as readonly string[]).includes(value)
		? (value as CurationSafety)
		: undefined;
}

function asStringList(value: unknown, maxItems = MAX_TAGS): string[] | undefined {
	let values: unknown[];
	if (Array.isArray(value)) {
		values = value;
	} else if (typeof value === 'string') {
		values = value.split(',');
	} else {
		return undefined;
	}
	const seen = new Set<string>();
	const normalized: string[] = [];
	for (const entry of values) {
		const text = asText(entry, 120);
		if (!text) continue;
		const key = text.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		normalized.push(text);
		if (normalized.length >= maxItems) break;
	}
	return normalized.length > 0 ? normalized : undefined;
}

function hasValue(value: unknown): boolean {
	if (Array.isArray(value)) return value.length > 0;
	return value !== undefined && value !== null;
}

/**
 * `true`/`false` audio presence from an analysis technical report.
 *
 * Absent evidence stays undefined — never `false` — so a cache with no audio
 * probe does not label a clip silent.
 */
function analysisHasAudio(technical: Record<string, unknown>): boolean | undefined {
	const explicit = asBoolean(technical.hasAudio);
	if (explicit !== undefined) return explicit;
	const codec = asText(technical.audioCodec, 80);
	if (codec) return codec.toLowerCase() !== 'none';
	const channels = asInteger(technical.audioChannels);
	if (channels !== undefined) return channels > 0;
	return undefined;
}

function analysisMetadata(source: AnalysisMetadataSource | undefined): CatalogMetadata {
	if (!source) return {};
	const technical = asRecord(source.technical) ?? {};
	const safety = asRecord(source.safety) ?? {};
	const metadata: CatalogMetadata = {};
	const sha256 = asSha256(source.sha256);
	if (sha256) metadata.sha256 = sha256;
	const width = asInteger(technical.width);
	if (width !== undefined) metadata.width = width;
	const height = asInteger(technical.height);
	if (height !== undefined) metadata.height = height;
	const fps = asPositiveNumber(technical.fps);
	if (fps !== undefined) metadata.fps = fps;
	const hasAudio = analysisHasAudio(technical);
	if (hasAudio !== undefined) metadata.hasAudio = hasAudio;
	const loudness = asNumber(technical.loudnessLufs);
	if (loudness !== undefined) metadata.loudnessLufs = loudness;
	const status = asSafety(safety.status);
	if (status) metadata.safety = status;
	const reasons = asStringList(safety.reasons, 32);
	if (reasons) metadata.reasons = reasons;
	return metadata;
}

function inventoryMetadata(source: InventoryMetadataSource | undefined): CatalogMetadata {
	if (!source) return {};
	const probe = asRecord(source.probe) ?? {};
	const metadata: CatalogMetadata = {};
	const sha256 = asSha256(source.sha256);
	if (sha256) metadata.sha256 = sha256;
	const size = asInteger(source.size);
	if (size !== undefined) metadata.sizeBytes = size;
	const mtimeMs = asNonNegativeNumber(source.mtimeMs);
	if (mtimeMs !== undefined) metadata.mtimeMs = mtimeMs;
	const width = asInteger(probe.width);
	if (width !== undefined) metadata.width = width;
	const height = asInteger(probe.height);
	if (height !== undefined) metadata.height = height;
	const fps = asPositiveNumber(probe.fps);
	if (fps !== undefined) metadata.fps = fps;
	const hasAudio = asBoolean(probe.hasAudio);
	if (hasAudio !== undefined) metadata.hasAudio = hasAudio;
	const loudness = asNumber(probe.loudnessLufs);
	if (loudness !== undefined) metadata.loudnessLufs = loudness;
	const safety = asSafety(probe.safety);
	if (safety) metadata.safety = safety;
	const artist = asText(probe.artist, 300);
	if (artist) metadata.artist = artist;
	const label = asText(probe.label, 300);
	if (label) metadata.label = label;
	const genre = asText(probe.genre, 120);
	if (genre) metadata.genre = genre;
	const tags = asStringList(probe.tags);
	if (tags) metadata.tags = tags;
	const branding = asText(probe.branding, 300);
	if (branding) metadata.branding = branding;
	return metadata;
}

function showrunnerMetadata(source: ShowrunnerMetadataRecord | undefined): CatalogMetadata {
	if (!source) return {};
	const metadata: CatalogMetadata = {};
	for (const key of CATALOG_METADATA_FIELDS) {
		const value = source[key];
		if (!hasValue(value)) continue;
		// Records are normalised on parse, but a caller may hand-build one.
		switch (key) {
			case 'sha256': {
				const sha256 = asSha256(value);
				if (sha256) metadata.sha256 = sha256;
				break;
			}
			case 'width':
			case 'height': {
				const number = asInteger(value);
				if (number !== undefined) metadata[key] = number;
				break;
			}
			case 'fps': {
				const number = asPositiveNumber(value);
				if (number !== undefined) metadata.fps = number;
				break;
			}
			case 'loudnessLufs': {
				const number = asNumber(value);
				if (number !== undefined) metadata.loudnessLufs = number;
				break;
			}
			case 'hasAudio': {
				const boolean = asBoolean(value);
				if (boolean !== undefined) metadata.hasAudio = boolean;
				break;
			}
			case 'safety': {
				const safety = asSafety(value);
				if (safety) metadata.safety = safety;
				break;
			}
			case 'contentDid':
			case 'creatorDid': {
				const did = asDid(value);
				if (did) metadata[key] = did;
				break;
			}
			case 'tags':
			case 'reasons': {
				const list = asStringList(value, key === 'reasons' ? 32 : MAX_TAGS);
				if (list) metadata[key] = list;
				break;
			}
			default: {
				const text = asText(value, 500);
				if (text) metadata[key] = text;
			}
		}
	}
	const size = asInteger(source.sizeBytes);
	if (size !== undefined) metadata.sizeBytes = size;
	const mtimeMs = asNonNegativeNumber(source.mtimeMs);
	if (mtimeMs !== undefined) metadata.mtimeMs = mtimeMs;
	return metadata;
}

/**
 * Reconstruct the only filename-derivable field: the artist prefix of a
 * branded clip (`Artist_Title.mp4`). Bumpers and unstructured names yield no
 * metadata. This is the lowest-precedence tier and never overrides evidence.
 */
export function metadataFromFilename(fileName: string, kind?: string): CatalogMetadata {
	if (kind !== 'clip') return {};
	const stem = fileName.replace(/\.[^./\\]+$/u, '');
	const parts = stem.split('_').map((part) => part.trim());
	if (parts.length < 2) return {};
	const artist = parts[0] ?? '';
	if (!/^[A-Za-z0-9][A-Za-z0-9 .'&+()_-]{0,59}$/u.test(artist)) return {};
	if (/^\d+$/u.test(artist)) return {};
	if (/^(clip|video|bumper|test|master|final)$/iu.test(artist)) return {};
	return { artist };
}

/**
 * Merge metadata tiers with fixed precedence:
 * `analysis > inventory > showrunner > filename`.
 *
 * The first tier that defines a field wins; empty arrays do not count as a
 * definition, so a later tier can still supply tags/reasons.
 */
export function mergeCatalogMetadata(sources: CatalogMetadataSources): CatalogMetadata {
	const tiers: CatalogMetadata[] = [
		analysisMetadata(sources.analysis),
		inventoryMetadata(sources.inventory),
		showrunnerMetadata(sources.showrunner),
		sources.filename ? metadataFromFilename(sources.filename.fileName, sources.filename.kind) : {}
	];
	const merged: CatalogMetadata = {};
	for (const field of CATALOG_METADATA_FIELDS) {
		const value = pickField(field, tiers);
		if (value === undefined) continue;
		(merged as Record<string, unknown>)[field] = Array.isArray(value) ? [...value] : value;
	}
	const size = pickScalar('sizeBytes', tiers);
	if (size !== undefined) merged.sizeBytes = size;
	const mtimeMs = pickScalar('mtimeMs', tiers);
	if (mtimeMs !== undefined) merged.mtimeMs = mtimeMs;
	return merged;
}

function pickField(
	field: CatalogMetadataField,
	tiers: readonly CatalogMetadata[]
): CatalogMetadata[CatalogMetadataField] | undefined {
	for (const tier of tiers) {
		const value = tier[field];
		if (hasValue(value)) return value;
	}
	return undefined;
}

function pickScalar<K extends 'sizeBytes' | 'mtimeMs'>(
	field: K,
	tiers: readonly CatalogMetadata[]
): CatalogMetadata[K] | undefined {
	for (const tier of tiers) {
		const value = tier[field];
		if (value !== undefined) return value;
	}
	return undefined;
}

/** Attach merged metadata to an inventory item, keeping every base field. */
export function enrichCatalogItem<T extends CatalogBaseItem>(
	base: T,
	sources: CatalogMetadataSources = {}
): T & CatalogMetadata {
	const metadata = mergeCatalogMetadata({
		...sources,
		filename: sources.filename ?? { fileName: base.name, kind: base.kind }
	});
	return { ...base, ...metadata };
}

function recordText(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
	for (const key of keys) {
		const text = asText(record[key], 500);
		if (text) return text;
	}
	return undefined;
}

function recordSha(record: Record<string, unknown>): string | undefined {
	for (const key of ['sha256', 'contentHash', 'digest', 'contentDigest'] as const) {
		const sha = asSha256(record[key]);
		if (sha) return sha;
	}
	return undefined;
}

/**
 * Normalise one Showrunner content item, download-queue entry, metadata
 * bundle or DID document. Unknown documents yield `undefined` rather than an
 * empty record so the index never claims a file matched.
 */
export function normalizeShowrunnerRecord(value: unknown): ShowrunnerMetadataRecord | undefined {
	const record = asRecord(value);
	if (!record) return undefined;

	const path = recordText(record, ['path', 'localPath', 'sourceFilePath', 'filePath', 'mediaPath']);
	const name =
		recordText(record, ['fileName', 'filename', 'name']) ?? (path ? baseName(path) : undefined);
	const id = asText(record.id, 500);
	const controller = asText(record.controller, 500);
	const contentDid =
		asDid(recordText(record, ['contentDid', 'content_did', 'contentDID', 'videoDid'])) ??
		(id?.startsWith('did:') ? asDid(id) : undefined);
	const creatorDid =
		asDid(recordText(record, ['creatorDid', 'creator_did', 'creatorDID', 'creatorId'])) ??
		(controller?.startsWith('did:') ? asDid(controller) : undefined);

	const normalized: ShowrunnerMetadataRecord = {};
	const sha256 = recordSha(record);
	if (sha256) normalized.sha256 = sha256;
	if (name) normalized.fileName = name;
	const artist = recordText(record, ['artist']);
	if (artist) normalized.artist = artist;
	const label = recordText(record, ['label', 'recordLabel', 'record_label']);
	if (label) normalized.label = label;
	const genre = recordText(record, ['genre']);
	if (genre) normalized.genre = genre;
	const tags = asStringList(record.tags);
	if (tags) normalized.tags = tags;
	const branding = recordText(record, ['branding', 'brand', 'brandName']);
	if (branding) normalized.branding = branding;
	if (contentDid) normalized.contentDid = contentDid;
	if (creatorDid) normalized.creatorDid = creatorDid;
	const creatorName = recordText(record, ['creatorName', 'creator_name', 'creatorDisplayName']);
	if (creatorName) normalized.creatorName = creatorName;
	const title = recordText(record, ['title']);
	if (title) normalized.title = title;
	const uploadedAt = recordText(record, ['uploadedAt', 'uploaded_at']);
	if (uploadedAt && Number.isFinite(Date.parse(uploadedAt))) normalized.uploadedAt = uploadedAt;

	// The resolved path stays on the record for indexing; it is not emitted as
	// catalog metadata because `path` is already a base field.
	if (path) {
		(normalized as ShowrunnerMetadataRecord & { filePath?: string }).filePath = path;
	}
	return Object.keys(normalized).some((key) => key !== 'fileName' && key !== 'filePath')
		? normalized
		: undefined;
}

const CONTAINER_KEYS = [
	'items',
	'contents',
	'records',
	'entries',
	'downloads',
	'uploads',
	'queue',
	'assets',
	'data'
] as const;

/** Parse a Showrunner/DID JSON document in any of its observed shapes. */
export function parseShowrunnerMetadataDocument(value: unknown): ShowrunnerMetadataRecord[] {
	const records: ShowrunnerMetadataRecord[] = [];
	const visit = (node: unknown, depth: number): void => {
		if (depth > 3 || node === null || node === undefined) return;
		if (Array.isArray(node)) {
			for (const entry of node) visit(entry, depth + 1);
			return;
		}
		const record = asRecord(node);
		if (!record) return;
		if (record.schema === 'aimvc-showrunner-metadata/v1') {
			for (const [path, entry] of Object.entries(asRecord(record.items) ?? {})) {
				const item = asRecord(entry);
				if (item?.matched !== true || (Array.isArray(item.issues) && item.issues.length > 0)) continue;
				const normalized = normalizeShowrunnerRecord({ ...item, path });
				if (normalized) records.push(normalized);
			}
			return;
		}
		let nested = false;
		for (const key of CONTAINER_KEYS) {
			const child = record[key];
			if (Array.isArray(child)) {
				nested = true;
				for (const entry of child) visit(entry, depth + 1);
			}
		}
		if (nested) return;
		const normalized = normalizeShowrunnerRecord(record);
		if (normalized) records.push(normalized);
	};
	visit(value, 0);
	return records;
}

function baseName(value: string): string {
	const parts = value.replace(/\\/gu, '/').split('/');
	return parts[parts.length - 1] ?? value;
}

function pathKey(value: string): string {
	return value.trim().replace(/\\/gu, '/').replace(/\/+/gu, '/').toLowerCase();
}

export interface ShowrunnerMetadataIndex {
	records: ShowrunnerMetadataRecord[];
	byPath: Map<string, ShowrunnerMetadataRecord>;
	byName: Map<string, ShowrunnerMetadataRecord>;
	bySha256: Map<string, ShowrunnerMetadataRecord>;
	byContentDid: Map<string, ShowrunnerMetadataRecord>;
}

/** Index parsed records by every key an inventory item can present. */
export function indexShowrunnerMetadata(
	records: readonly ShowrunnerMetadataRecord[]
): ShowrunnerMetadataIndex {
	const byPath = new Map<string, ShowrunnerMetadataRecord>();
	const byName = new Map<string, ShowrunnerMetadataRecord>();
	const bySha256 = new Map<string, ShowrunnerMetadataRecord>();
	const byContentDid = new Map<string, ShowrunnerMetadataRecord>();
	for (const record of records) {
		const filePath = (record as ShowrunnerMetadataRecord & { filePath?: string }).filePath;
		if (filePath) {
			const key = pathKey(filePath);
			if (!byPath.has(key)) byPath.set(key, record);
		}
		const name = record.fileName ?? (filePath ? baseName(filePath) : undefined);
		if (name) {
			const key = baseName(name).toLowerCase();
			if (!byName.has(key)) byName.set(key, record);
		}
		if (record.sha256 && !bySha256.has(record.sha256)) bySha256.set(record.sha256, record);
		if (record.contentDid && !byContentDid.has(record.contentDid)) {
			byContentDid.set(record.contentDid, record);
		}
	}
	return { records: [...records], byPath, byName, bySha256, byContentDid };
}

export interface ShowrunnerLookup {
	path?: string;
	name?: string;
	sha256?: string;
}

/** Resolve a record for an item by path, then digest, then filename. */
export function lookupShowrunnerMetadata(
	index: ShowrunnerMetadataIndex,
	lookup: ShowrunnerLookup
): ShowrunnerMetadataRecord | undefined {
	if (lookup.path) {
		const match = index.byPath.get(pathKey(lookup.path));
		if (match) return match;
	}
	if (lookup.sha256) {
		const match = index.bySha256.get(lookup.sha256.toLowerCase());
		if (match) return match;
	}
	if (lookup.name) {
		const match = index.byName.get(baseName(lookup.name).toLowerCase());
		if (match) return match;
	}
	return undefined;
}

export interface CatalogFilterQuery {
	q?: string;
	artist?: string;
	label?: string;
	genre?: string;
	branding?: string;
	safety?: CurationSafety;
	kind?: string;
	hasAudio?: boolean;
	tags?: readonly string[];
	contentDid?: string;
	creatorDid?: string;
	creatorName?: string;
	minDurationSeconds?: number;
	maxDurationSeconds?: number;
}

export function normalizeCatalogText(value: string | undefined): string {
	if (!value) return '';
	return value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

function searchableText(item: CatalogBaseItem & CatalogMetadata): string {
	return normalizeCatalogText(
		[
			item.name,
			item.path,
			item.artist,
			item.label,
			item.genre,
			item.branding,
			item.creatorName,
			item.contentDid,
			item.creatorDid,
			item.safety,
			item.sha256,
			...(item.tags ?? []),
			...(item.reasons ?? [])
		]
			.filter((value): value is string => typeof value === 'string' && value.length > 0)
			.join(' ')
	);
}

function matchesExact(value: string | undefined, expected: string | undefined): boolean {
	if (expected === undefined) return true;
	return normalizeCatalogText(value) === normalizeCatalogText(expected);
}

function matchesTags(item: CatalogMetadata, expected: readonly string[] | undefined): boolean {
	if (!expected || expected.length === 0) return true;
	const values = new Set((item.tags ?? []).map((tag) => normalizeCatalogText(tag)));
	return expected.every((tag) => values.has(normalizeCatalogText(tag)));
}

/** Pure filter over the catalog read model; every text match is case-folded. */
export function filterCatalogItems<T extends CatalogBaseItem & CatalogMetadata>(
	items: readonly T[],
	query: CatalogFilterQuery = {}
): T[] {
	const terms = normalizeCatalogText(query.q).split(' ').filter(Boolean);
	return items.filter((item) => {
		if (terms.length > 0) {
			const haystack = searchableText(item);
			if (!terms.every((term) => haystack.includes(term))) return false;
		}
		if (query.safety && (item.safety ?? 'unknown') !== query.safety) return false;
		if (query.kind && normalizeCatalogText(item.kind) !== normalizeCatalogText(query.kind)) {
			return false;
		}
		if (query.hasAudio !== undefined && item.hasAudio !== query.hasAudio) return false;
		if (!matchesExact(item.artist, query.artist)) return false;
		if (!matchesExact(item.label, query.label)) return false;
		if (!matchesExact(item.genre, query.genre)) return false;
		if (!matchesExact(item.branding, query.branding)) return false;
		if (!matchesExact(item.contentDid, query.contentDid)) return false;
		if (!matchesExact(item.creatorDid, query.creatorDid)) return false;
		if (!matchesExact(item.creatorName, query.creatorName)) return false;
		if (!matchesTags(item, query.tags)) return false;
		if (query.minDurationSeconds !== undefined && item.durationSeconds < query.minDurationSeconds) {
			return false;
		}
		if (query.maxDurationSeconds !== undefined && item.durationSeconds > query.maxDurationSeconds) {
			return false;
		}
		return true;
	});
}

export function hasCatalogMetadataValue(
	item: CatalogMetadata,
	field: CatalogMetadataField
): boolean {
	return hasValue(item[field]);
}

/** Per-field populated counts, for the init card and QA assertions. */
export function countCatalogMetadataFields(
	items: readonly CatalogMetadata[]
): Record<CatalogMetadataField, number> {
	const counts = Object.fromEntries(CATALOG_METADATA_FIELDS.map((field) => [field, 0])) as Record<
		CatalogMetadataField,
		number
	>;
	for (const item of items) {
		for (const field of CATALOG_METADATA_FIELDS) {
			if (hasValue(item[field])) counts[field] += 1;
		}
	}
	return counts;
}
