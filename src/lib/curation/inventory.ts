// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';

import {
	CURATION_SAFETY_STATES,
	curationItemSchema,
	type CurationItem,
	type CurationSafety
} from './contracts';

/**
 * Curation inventory.
 *
 * Walks the operator-configured media roots and produces `CurationItem[]`.
 * Probing (ffprobe) and hashing are injected so the scanner is testable without
 * spawning a process and never depends on ffprobe being installed.
 *
 * Failure policy: a single unreadable file, failed probe or failed hash is a
 * warning on the result, never a thrown error. Configuration errors (malformed
 * root list) are thrown as `CurationInventoryError` because the scan cannot be
 * meaningfully performed.
 */

export const CURATION_ROOTS_ENV = 'MEDIA_STUDIO_CURATION_ROOTS_JSON';

export const DEFAULT_CURATION_MEDIA_EXTENSIONS = [
	'.mp4',
	'.m4v',
	'.mov',
	'.mkv',
	'.webm',
	'.avi',
	'.mts',
	'.m2ts',
	'.mxf',
	'.ogv'
] as const;

export type CurationInventoryWarningCode =
	| 'curation_roots_invalid'
	| 'curation_root_unreadable'
	| 'curation_directory_unreadable'
	| 'curation_file_stat_failed'
	| 'curation_probe_failed'
	| 'curation_hash_failed'
	| 'curation_hash_invalid'
	| 'curation_analysis_failed'
	| 'curation_item_invalid'
	| 'curation_file_limit_reached';

export interface CurationInventoryWarning {
	path: string;
	code: CurationInventoryWarningCode;
	message: string;
}

export class CurationInventoryError extends Error {
	readonly code = 'curation_roots_invalid';
	readonly status = 400;

	constructor(message: string) {
		super(message);
		this.name = 'CurationInventoryError';
	}
}

export interface CurationProbeResult {
	durationSeconds: number;
	width: number;
	height: number;
	fps: number;
	title?: string;
	artist?: string;
	label?: string;
	platform?: string;
	genre?: string;
	safety?: CurationSafety;
	branding?: string;
	tags?: string[];
}

export type CurationProbe = (filePath: string) => Promise<CurationProbeResult>;

export interface CurationAnalysisResult {
	safety?: CurationSafety;
}
/** Runs after the content digest is known, so verdicts are keyed by bytes. */
export type CurationAnalysis = (input: {
	path: string;
	sha256?: string;
}) => Promise<CurationAnalysisResult | undefined>;
export type CurationHasher = (filePath: string) => Promise<string>;

export interface CurationDirectoryEntry {
	name: string;
	isDirectory: boolean;
	isFile: boolean;
	isSymbolicLink: boolean;
}

export interface CurationFileStat {
	mtimeMs: number;
	size: number;
	isFile: boolean;
}

export type CurationListDir = (directory: string) => Promise<CurationDirectoryEntry[]>;
export type CurationStatFile = (filePath: string) => Promise<CurationFileStat>;

export interface CurationInventoryCacheEntry {
	size: number;
	mtimeMs: number;
	probe: CurationProbeResult;
	sha256?: string;
}

export interface CurationInventoryCache {
	load(): Promise<Record<string, CurationInventoryCacheEntry>>;
	save(entries: Record<string, CurationInventoryCacheEntry>): Promise<void>;
}

export interface CurationInventoryOptions {
	roots: readonly string[];
	probe: CurationProbe;
	hash?: CurationHasher;
	analysis?: CurationAnalysis;
	cache?: CurationInventoryCache;
	extensions?: readonly string[];
	maxDepth?: number;
	maxFiles?: number;
	listDir?: CurationListDir;
	statFile?: CurationStatFile;
}

export interface CurationInventoryResult {
	items: CurationItem[];
	warnings: CurationInventoryWarning[];
	roots: string[];
}

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;

const defaultListDir: CurationListDir = async (directory) => {
	const entries = await readdir(directory, { withFileTypes: true });
	return entries.map((entry) => ({
		name: entry.name,
		isDirectory: entry.isDirectory(),
		isFile: entry.isFile(),
		isSymbolicLink: entry.isSymbolicLink()
	}));
};

const defaultStatFile: CurationStatFile = async (filePath) => {
	const fileStat = await stat(filePath);
	return { mtimeMs: fileStat.mtimeMs, size: fileStat.size, isFile: fileStat.isFile() };
};

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function text(value: unknown, max: number): string | undefined {
	if (typeof value !== 'string') return undefined;
	const trimmed = value.trim();
	if (!trimmed) return undefined;
	return trimmed.slice(0, max);
}

function normalizeTags(tags: readonly string[] | undefined): string[] {
	if (!tags) return [];
	const seen = new Set<string>();
	const normalized: string[] = [];
	for (const tag of tags) {
		const value = tag.trim();
		if (!value) continue;
		const key = value.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		normalized.push(value);
	}
	return normalized;
}

function safeSafety(value: unknown): CurationSafety {
	return typeof value === 'string' && (CURATION_SAFETY_STATES as readonly string[]).includes(value)
		? (value as CurationSafety)
		: 'unknown';
}

function isoFromMtime(mtimeMs: number): string {
	const time = Number.isFinite(mtimeMs) ? mtimeMs : 0;
	return new Date(time).toISOString();
}

/** Stable id for a file path. Content hash lives in `sha256`, not in the id. */
export function curationItemIdForPath(filePath: string): string {
	return `cur-${createHash('sha256').update(resolve(filePath)).digest('hex').slice(0, 32)}`;
}

function normalizeExtension(extension: string): string {
	const trimmed = extension.trim().toLowerCase();
	if (!trimmed) return '';
	return trimmed.startsWith('.') ? trimmed : `.${trimmed}`;
}

/**
 * Parse `MEDIA_STUDIO_CURATION_ROOTS_JSON` (a JSON array of absolute paths).
 * Invalid configuration refuses loudly; a syntactically valid but missing root
 * is a scan warning instead.
 */
export function resolveCurationRoots(runtime: Record<string, unknown> = process.env): string[] {
	const raw = runtime[CURATION_ROOTS_ENV];
	if (raw === undefined || raw === null) return [];
	let values: unknown;
	if (Array.isArray(raw)) {
		values = raw;
	} else if (typeof raw === 'string') {
		if (!raw.trim()) return [];
		try {
			values = JSON.parse(raw);
		} catch {
			throw new CurationInventoryError(`${CURATION_ROOTS_ENV} is not valid JSON`);
		}
	} else {
		throw new CurationInventoryError(
			`${CURATION_ROOTS_ENV} must be a JSON array of absolute paths`
		);
	}
	if (!Array.isArray(values)) {
		throw new CurationInventoryError(`${CURATION_ROOTS_ENV} must be a JSON array`);
	}
	const roots: string[] = [];
	const seen = new Set<string>();
	for (const value of values) {
		if (typeof value !== 'string' || !value.trim()) {
			throw new CurationInventoryError(
				`${CURATION_ROOTS_ENV} entries must be non-empty absolute paths`
			);
		}
		const candidate = value.trim();
		if (!isAbsolute(candidate)) {
			throw new CurationInventoryError(
				`${CURATION_ROOTS_ENV} entries must be absolute paths: ${candidate}`
			);
		}
		const resolved = resolve(candidate);
		if (seen.has(resolved)) continue;
		seen.add(resolved);
		roots.push(resolved);
	}
	return roots;
}

/**
 * Persist probed metadata + content digests keyed by absolute path, so a
 * curation load does not re-probe and re-hash every multi-hundred-MB video.
 * A record is reused only when the file's size AND mtime are unchanged.
 */
export function createFileInventoryCache(
	path: string,
	fileSystem: {
		readFile?: typeof readFile;
		writeFile?: typeof writeFile;
		rename?: typeof rename;
		mkdir?: typeof mkdir;
	} = {}
): CurationInventoryCache {
	const read = fileSystem.readFile ?? readFile;
	const write = fileSystem.writeFile ?? writeFile;
	const move = fileSystem.rename ?? rename;
	const makeDir = fileSystem.mkdir ?? mkdir;
	return {
		async load() {
			try {
				const raw = await read(path, 'utf8');
				const parsed = JSON.parse(raw) as { schemaVersion?: number; entries?: unknown };
				if (parsed?.schemaVersion === 1 && record(parsed.entries)) {
					return parsed.entries as Record<string, CurationInventoryCacheEntry>;
				}
			} catch {
				// A missing or corrupt cache is a cold scan, never an error.
			}
			return {};
		},
		async save(entries) {
			await makeDir(dirname(path), { recursive: true });
			const temporary = `${path}.${process.pid}.tmp`;
			await write(temporary, `${JSON.stringify({ schemaVersion: 1, entries }, null, 2)}\n`);
			await move(temporary, path);
		}
	};
}

export async function scanCurationInventory(
	options: CurationInventoryOptions
): Promise<CurationInventoryResult> {
	const listDir = options.listDir ?? defaultListDir;
	const statFile = options.statFile ?? defaultStatFile;
	const extensions = new Set(
		(options.extensions ?? DEFAULT_CURATION_MEDIA_EXTENSIONS)
			.map(normalizeExtension)
			.filter((value) => value.length > 0)
	);
	const maxDepth = Math.max(0, options.maxDepth ?? 8);
	const maxFiles = Math.max(0, options.maxFiles ?? 20_000);
	const roots = options.roots.map((root) => resolve(root));

	const warnings: CurationInventoryWarning[] = [];
	const items: CurationItem[] = [];
	const seenPaths = new Set<string>();
	const cacheEntries = options.cache ? await options.cache.load() : {};
	let limitWarned = false;

	async function walk(directory: string, depth: number, isRoot = false): Promise<void> {
		let entries: CurationDirectoryEntry[];
		try {
			entries = await listDir(directory);
		} catch (error) {
			warnings.push({
				path: directory,
				code: isRoot ? 'curation_root_unreadable' : 'curation_directory_unreadable',
				message: messageOf(error)
			});
			return;
		}
		for (const entry of entries) {
			if (items.length >= maxFiles) {
				if (!limitWarned) {
					limitWarned = true;
					warnings.push({
						path: directory,
						code: 'curation_file_limit_reached',
						message: `Inventory stopped after ${maxFiles} media files`
					});
				}
				return;
			}
			if (entry.isSymbolicLink) continue;
			const fullPath = resolve(join(directory, entry.name));
			if (entry.isDirectory) {
				if (depth < maxDepth) await walk(fullPath, depth + 1);
				continue;
			}
			if (!entry.isFile) continue;
			if (!extensions.has(extname(entry.name).toLowerCase())) continue;
			if (seenPaths.has(fullPath)) continue;
			seenPaths.add(fullPath);

			let fileStat: CurationFileStat;
			try {
				fileStat = await statFile(fullPath);
			} catch (error) {
				warnings.push({
					path: fullPath,
					code: 'curation_file_stat_failed',
					message: messageOf(error)
				});
				continue;
			}
			if (!fileStat.isFile) continue;

			const cached = cacheEntries[fullPath];
			let probe: CurationProbeResult;
			let sha256: string | undefined;
			if (cached && cached.size === fileStat.size && cached.mtimeMs === fileStat.mtimeMs) {
				probe = cached.probe;
				sha256 = cached.sha256;
			} else {
				try {
					probe = await options.probe(fullPath);
				} catch (error) {
					warnings.push({
						path: fullPath,
						code: 'curation_probe_failed',
						message: messageOf(error)
					});
					continue;
				}
				if (options.hash) {
					try {
						const digest = (await options.hash(fullPath)).trim().toLowerCase();
						if (SHA256_PATTERN.test(digest)) {
							sha256 = digest;
						} else {
							warnings.push({
								path: fullPath,
								code: 'curation_hash_invalid',
								message: 'Hasher did not return a lowercase hex sha256 digest'
							});
						}
					} catch (error) {
						warnings.push({
							path: fullPath,
							code: 'curation_hash_failed',
							message: messageOf(error)
						});
					}
				}
				if (options.cache) {
					cacheEntries[fullPath] = {
						size: fileStat.size,
						mtimeMs: fileStat.mtimeMs,
						probe,
						...(sha256 ? { sha256 } : {})
					};
				}
			}

			const tags = normalizeTags(probe.tags);
			let analyzedSafety: CurationSafety | undefined;
			if (options.analysis) {
				try {
					const analysis = await options.analysis({
						path: fullPath,
						...(sha256 === undefined ? {} : { sha256 })
					});
					if (analysis?.safety) analyzedSafety = analysis.safety;
				} catch (error) {
					warnings.push({
						path: fullPath,
						code: 'curation_analysis_failed',
						message: messageOf(error)
					});
				}
			}
			const label = text(probe.label, 300);
			const platform = text(probe.platform, 120);
			const genre = text(probe.genre, 120);
			const branding = text(probe.branding, 300);
			const candidate = {
				id: curationItemIdForPath(fullPath),
				path: fullPath,
				title: text(probe.title, 500) ?? basename(fullPath, extname(fullPath)),
				artist: text(probe.artist, 300) ?? 'Unknown',
				...(label ? { label } : {}),
				...(platform ? { platform } : {}),
				...(genre ? { genre } : {}),
				durationSeconds: Number.isFinite(probe.durationSeconds)
					? Math.max(0, probe.durationSeconds)
					: 0,
				width: Number.isFinite(probe.width) ? Math.max(0, Math.trunc(probe.width)) : 0,
				height: Number.isFinite(probe.height) ? Math.max(0, Math.trunc(probe.height)) : 0,
				fps: Number.isFinite(probe.fps) ? Math.max(0, probe.fps) : 0,
				...(sha256 ? { sha256 } : {}),
				safety: analyzedSafety ?? safeSafety(probe.safety),
				...(branding ? { branding } : {}),
				createdAt: isoFromMtime(fileStat.mtimeMs),
				...(tags.length > 0 ? { tags } : {})
			};
			const parsed = curationItemSchema.safeParse(candidate);
			if (!parsed.success) {
				warnings.push({
					path: fullPath,
					code: 'curation_item_invalid',
					message: parsed.error.message
				});
				continue;
			}
			items.push(parsed.data);
		}
	}

	for (const root of roots) {
		await walk(root, 0, true);
	}

	if (options.cache) {
		const pruned: Record<string, CurationInventoryCacheEntry> = {};
		for (const [cachedPath, entry] of Object.entries(cacheEntries)) {
			if (seenPaths.has(cachedPath)) pruned[cachedPath] = entry;
		}
		try {
			await options.cache.save(pruned);
		} catch {
			// Cache persistence is an optimisation; a write failure must not fail the scan.
		}
	}

	items.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));

	return { items, warnings, roots };
}

function record(value: unknown): Record<string, unknown> | undefined {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

function finiteNumber(value: unknown): number {
	const parsed =
		typeof value === 'number'
			? value
			: typeof value === 'string' && value.trim()
				? Number(value)
				: Number.NaN;
	return Number.isFinite(parsed) ? parsed : 0;
}

function frameRate(value: unknown): number {
	if (typeof value !== 'string') return 0;
	const [numerator, denominator] = value.split('/');
	const top = Number(numerator);
	const bottom = Number(denominator ?? '1');
	if (!Number.isFinite(top) || !Number.isFinite(bottom) || bottom <= 0) return 0;
	return top / bottom;
}

function tagValue(tags: unknown, key: string): string | undefined {
	const recordTags = record(tags);
	if (!recordTags) return undefined;
	const wanted = key.toLowerCase();
	for (const [candidate, value] of Object.entries(recordTags)) {
		if (candidate.toLowerCase() !== wanted) continue;
		if (typeof value !== 'string') continue;
		const trimmed = value.trim();
		if (trimmed) return trimmed;
	}
	return undefined;
}

/** Pure parser for the ffprobe JSON document; exported for focused tests. */
export function parseFfprobeOutput(data: unknown): CurationProbeResult {
	const root = record(data) ?? {};
	const streams = Array.isArray(root.streams) ? root.streams : [];
	const video = streams.map(record).find((stream) => stream?.codec_type === 'video');
	if (!video) throw new Error('curation_probe_no_video_stream');
	const format = record(root.format) ?? {};
	const formatTags = format.tags;
	const streamTags = video.tags;
	const duration = finiteNumber(format.duration) || finiteNumber(video.duration);
	const fps = frameRate(video.avg_frame_rate) || frameRate(video.r_frame_rate);
	return {
		durationSeconds: duration > 0 ? duration : 0,
		width: Math.max(0, Math.trunc(finiteNumber(video.width))),
		height: Math.max(0, Math.trunc(finiteNumber(video.height))),
		fps: Math.round(fps * 1000) / 1000,
		title: tagValue(formatTags, 'title') ?? tagValue(streamTags, 'title'),
		artist: tagValue(formatTags, 'artist') ?? tagValue(streamTags, 'artist'),
		label:
			tagValue(formatTags, 'label') ??
			tagValue(formatTags, 'publisher') ??
			tagValue(streamTags, 'label'),
		genre: tagValue(formatTags, 'genre') ?? tagValue(streamTags, 'genre')
	};
}

/** Default ffprobe-backed probe. `MEDIA_STUDIO_FFPROBE_PATH` overrides the binary. */
export function createFfprobeProbe(command = process.env.MEDIA_STUDIO_FFPROBE_PATH || 'ffprobe'): CurationProbe {
	const run = promisify(execFile);
	return async (filePath) => {
		let stdout: string;
		try {
			const result = await run(
				command,
				['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
				{ maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }
			);
			stdout = String(result.stdout);
		} catch (error) {
			throw new Error(`ffprobe failed: ${messageOf(error)}`, { cause: error });
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(stdout);
		} catch {
			throw new Error('ffprobe returned invalid JSON');
		}
		return parseFfprobeOutput(parsed);
	};
}

/** Default streaming sha256 hasher. */
export function createFileSha256Hasher(): CurationHasher {
	return async (filePath) => {
		const hash = createHash('sha256');
		for await (const chunk of createReadStream(filePath)) {
			hash.update(chunk as Buffer);
		}
		return hash.digest('hex');
	};
}
