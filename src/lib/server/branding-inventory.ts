// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	readdirSync,
	renameSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { extractSocialHandles } from '../../../packages/signal-core/src/index';
import { lookupCreatorAttribution } from './creator-attributions';
import { classifyContentTemplateAndTags } from './branding-classification';
import type { BrandingContentTag } from './branding-reviews';
import { classifyFfmpegError } from './resilience';

export interface BrandingInventoryLabel {
	title: string;
	artist: string;
	handle: string;
	platform: string;
	template: string;
}

export interface BrandingAnalysisSummary {
	safetyStatus: 'clear' | 'needs_review' | 'blocked' | 'unavailable';
	safetyConfidence: number | null;
	safetyReasons: string[];
	audioCodec: string | null;
	audioChannels: number | null;
	fps: number | null;
	analyzedAt: string;
}

export interface BrandingInventoryItem {
	registryHold?: boolean;
	creditNameReview?: boolean;
	creditRevision?: number;
	rightsSide?: string;
	sourceSha256: string;
	fileName: string;
	filePath: string;
	byteLength: number;
	durationSeconds: number | null;
	width: number | null;
	height: number | null;
	codec: string | null;
	audioCodec?: string | null;
	genre?: string | null;
	sourceDescription?: string | null;
	description?: string | null;
	keywords?: string[];
	suggestedContentTags?: BrandingContentTag[];
	contentDid?: string | null;
	creatorDid?: string | null;
	splitSheetId?: string;
	creditStatus?: 'declared';
	showrunnerName?: string | null;
	showrunnerBaseUrl?: string | null;
	contextFlags?: string[];
	analysis?: BrandingAnalysisSummary | null;
	modifiedAt: string;
	isTest: boolean;
	probeError: string | null;
	brandedPath: string | null;
	label: BrandingInventoryLabel;
}

interface HashCacheEntry {
	size: number;
	mtimeMs: number;
	sha256: string;
}

interface ManifestEntry {
	source?: string;
	title?: string;
	creator?: string;
	artist?: string;
	handles?: string;
	handle?: string;
	platform?: string;
	template?: string;
}

function hashCachePath(): string {
	return (
		process.env.MEDIA_STUDIO_BRANDING_HASH_CACHE ??
		resolve(process.cwd(), '.media-studio/branding-hashes.json')
	);
}

function loadHashCache(): Record<string, HashCacheEntry> {
	const path = hashCachePath();
	try {
		const parsed = JSON.parse(readFileSync(path, 'utf8'));
		return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
	} catch {
		// The hash cache is derived state; a missing or corrupt cache costs a
		// re-hash and must never block the label inventory.
		return {};
	}
}

function saveHashCache(cache: Record<string, HashCacheEntry>): void {
	const path = hashCachePath();
	mkdirSync(dirname(path), { recursive: true });
	const temp = `${path}.${process.pid}.tmp`;
	writeFileSync(temp, `${JSON.stringify(cache, null, 2)}\n`, { mode: 0o600 });
	renameSync(temp, path);
}

export function sha256FileSync(filePath: string): string {
	const hash = createHash('sha256');
	const fd = openSync(filePath, 'r');
	const buffer = Buffer.allocUnsafe(1024 * 1024);
	try {
		for (;;) {
			const bytesRead = readSync(fd, buffer, 0, buffer.length, null);
			if (bytesRead === 0) break;
			hash.update(bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead));
		}
	} finally {
		closeSync(fd);
	}
	return hash.digest('hex');
}

function contentSha(
	filePath: string,
	size: number,
	mtimeMs: number,
	cache: Record<string, HashCacheEntry>
): string {
	const cached = cache[filePath];
	if (
		cached &&
		cached.size === size &&
		cached.mtimeMs === mtimeMs &&
		/^[a-f0-9]{64}$/.test(cached.sha256)
	) {
		return cached.sha256;
	}
	const sha256 = sha256FileSync(filePath);
	cache[filePath] = { size, mtimeMs, sha256 };
	return sha256;
}

function labelManifestPath(root: string): string | null {
	const candidates = [
		process.env.MEDIA_STUDIO_LABEL_MANIFEST,
		join(root, '_label-manifest.json'),
		join(root, 'label-manifest.json'),
		join(process.cwd(), '.media-studio', 'label-manifest.json')
	].filter((value): value is string => Boolean(value));
	return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function loadManifest(root: string): {
	path: string | null;
	byName: Map<string, ManifestEntry>;
	byPath: Map<string, ManifestEntry>;
} {
	const path = labelManifestPath(root);
	const byName = new Map<string, ManifestEntry>();
	const byPath = new Map<string, ManifestEntry>();
	if (!path) return { path, byName, byPath };
	try {
		const parsed = JSON.parse(readFileSync(path, 'utf8'));
		const entries = Array.isArray(parsed)
			? parsed
			: Array.isArray(parsed?.entries)
				? parsed.entries
				: [];
		for (const entry of entries as ManifestEntry[]) {
			if (!entry || typeof entry.source !== 'string') continue;
			byPath.set(entry.source, entry);
			byName.set(basename(entry.source), entry);
		}
	} catch {
		// A malformed manifest must not block the curator; the filename proposal remains visible.
	}
	return { path, byName, byPath };
}

function inferLabel(fileName: string): BrandingInventoryLabel {
	const stem = fileName
		.replace(/\.(mp4|mov|m4v)$/i, '')
		.replace(/__upload-[A-Za-z0-9]+$/i, '')
		.replace(/___?upload-[A-Za-z0-9]+$/i, '')
		.replace(/[_-]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	const byMatch = stem.match(/^(.*?)\s+by\s+(.+)$/i);
	if (byMatch) {
		return {
			title: byMatch[1].trim(),
			artist: byMatch[2].trim(),
			handle: '',
			platform: 'X',
			template: 'collection-standard'
		};
	}
	const splitMatch = stem.match(/^(.+?)\s+[—–-]\s+(.+)$/);
	if (splitMatch) {
		return {
			title: splitMatch[2].trim(),
			artist: splitMatch[1].trim(),
			handle: '',
			platform: 'X',
			template: 'collection-standard'
		};
	}
	return {
		title: stem || fileName,
		artist: 'Unknown Creator',
		handle: '',
		platform: 'X',
		template: 'collection-standard'
	};
}

interface SidecarMeta {
	registryContentStatus?: string;
	registryCredit?: {
		contentStatus?: string;
		sourceSha256?: string;
		nameReview?: boolean;
		version?: number;
		rightsSide?: string;
	};
	splitSheetId?: string;
	creditStatus?: string;
	sourceSha256?: string;
	title?: string;
	description?: string;
	creatorName?: string;
	creatorEmail?: string;
	creatorDid?: string;
	contentDid?: string;
	showrunnerName?: string;
	showrunnerBaseUrl?: string;
	genre?: string;
	keywords?: string[] | string;
	handles?: string;
	handle?: string;
	platform?: string;
}

function creditHeld(meta: SidecarMeta | null, hash?: string): boolean {
	// Local reconciliation may restrict an asset but never grants rights.
	const credit = meta?.registryCredit;
	return Boolean(
		(meta?.registryContentStatus && meta.registryContentStatus !== 'active') ||
		(credit && (credit.contentStatus !== 'active' || (hash && credit.sourceSha256 !== hash)))
	);
}

export function sourceOnRegistryHold(filePath: string, hash: string): boolean {
	return creditHeld(readSidecarMeta(filePath), hash);
}

function readSidecarMeta(filePath: string): SidecarMeta | null {
	const sidecarPath = `${filePath}.meta.json`;
	if (!existsSync(sidecarPath)) return null;
	try {
		const parsed = JSON.parse(readFileSync(sidecarPath, 'utf8'));
		return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
			? (parsed as SidecarMeta)
			: null;
	} catch {
		return null;
	}
}

export function readCachedAnalysis(
	artifactRoot: string | undefined,
	sha256: string
): BrandingAnalysisSummary | null {
	if (!artifactRoot) return null;
	const recordPath = join(artifactRoot, 'analysis', `${sha256}.json`);
	if (!existsSync(recordPath)) return null;
	try {
		const parsed = JSON.parse(readFileSync(recordPath, 'utf8')) as {
			technical?: { audioCodec?: string; audioChannels?: number; fps?: number };
			safety?: { status?: string; confidence?: number; reasons?: string[] };
			analyzedAt?: string;
		};
		const status = parsed.safety?.status;
		if (status !== 'clear' && status !== 'needs_review' && status !== 'blocked') return null;
		return {
			safetyStatus: status,
			safetyConfidence: typeof parsed.safety?.confidence === 'number' ? parsed.safety.confidence : null,
			safetyReasons: Array.isArray(parsed.safety?.reasons)
				? parsed.safety.reasons.filter((r): r is string => typeof r === 'string')
				: [],
			audioCodec: parsed.technical?.audioCodec ?? null,
			audioChannels: parsed.technical?.audioChannels ?? null,
			fps: parsed.technical?.fps ?? null,
			analyzedAt: typeof parsed.analyzedAt === 'string' ? parsed.analyzedAt : ''
		};
	} catch {
		return null;
	}
}

const EXPLICIT_TITLE_RE = /\b(fuck|fucking|shit|bitch|bitches|cunt|nigg|whore|slut|porn|xxx)\b/iu;

export interface VideoStreamProbeLike {
	width?: number;
	height?: number;
	tags?: { rotate?: string | number };
	side_data_list?: Array<{ rotation?: string | number }>;
}

/**
 * Resolve true display dimensions after accounting for container rotation
 * metadata (QuickTime / MP4 Display Matrix `side_data_list[].rotation` or
 * legacy `tags.rotate`). Quarter-turn rotations (90° / 270°) swap coded width
 * and height so a rotated 1080×1920 landscape `.mov` reports 1920×1080 (16:9).
 */
export function resolveDisplayDimensions(stream: VideoStreamProbeLike | undefined): {
	width: number | null;
	height: number | null;
} {
	const rawWidth = typeof stream?.width === 'number' && stream.width > 0 ? stream.width : null;
	const rawHeight = typeof stream?.height === 'number' && stream.height > 0 ? stream.height : null;
	if (rawWidth === null || rawHeight === null) {
		return { width: rawWidth, height: rawHeight };
	}
	let rotationDegrees = 0;
	if (Array.isArray(stream?.side_data_list)) {
		for (const sideData of stream.side_data_list) {
			const parsed = Number(sideData?.rotation);
			if (Number.isFinite(parsed) && parsed !== 0) {
				rotationDegrees = parsed;
				break;
			}
		}
	}
	if (rotationDegrees === 0 && stream?.tags?.rotate !== undefined) {
		const parsed = Number(stream.tags.rotate);
		if (Number.isFinite(parsed)) rotationDegrees = parsed;
	}
	const normalized = ((Math.round(rotationDegrees) % 360) + 360) % 360;
	if (normalized === 90 || normalized === 270) {
		return { width: rawHeight, height: rawWidth };
	}
	return { width: rawWidth, height: rawHeight };
}

export function computeContextFlags(input: {
	title: string;
	durationSeconds: number | null;
	width: number | null;
	height: number | null;
	audioCodec: string | null;
	probeError: string | null;
}): string[] {
	const flags: string[] = [];
	if (input.probeError) flags.push('probe_error');
	if (EXPLICIT_TITLE_RE.test(input.title)) flags.push('explicit_title_review');
	if (input.durationSeconds !== null && input.durationSeconds > 600) {
		flags.push('duration_over_10m');
	}
	if (input.durationSeconds !== null && input.durationSeconds < 30) {
		flags.push('duration_under_30s');
	}
	if (!input.probeError && !input.audioCodec) {
		flags.push('missing_audio_stream');
	}
	if (input.width !== null && input.height !== null) {
		const shortSide = Math.min(input.width, input.height);
		const longSide = Math.max(input.width, input.height);
		if (shortSide < 720 || longSide < 1280) flags.push('below_720p');
		if (input.height > input.width) flags.push('vertical_aspect');
	}
	return flags;
}

function labelFor(
	filePath: string,
	fileName: string,
	manifest: { byName: Map<string, ManifestEntry>; byPath: Map<string, ManifestEntry> },
	sidecar: SidecarMeta | null
): BrandingInventoryLabel {
	const entry = manifest.byPath.get(filePath) ?? manifest.byName.get(fileName);
	if (entry) {
		return {
			title: String(entry.title ?? '').trim() || inferLabel(fileName).title,
			artist: String(entry.creator ?? entry.artist ?? '').trim() || 'Unknown Creator',
			handle: (() => {
				const raw = String(entry.handles ?? entry.handle ?? '').trim();
				if (raw) {
					if (/^(X|IG|YT|TikTok|Suno|Udio):\s*@/.test(raw)) return raw;
					return `X: ${raw.startsWith('@') ? raw : `@${raw}`}`;
				}
				const attr = lookupCreatorAttribution({
					artist: String(entry.creator ?? entry.artist ?? ''),
					creatorDid: sidecar?.creatorDid,
					creatorEmail: sidecar?.creatorEmail
				});
				return attr?.primaryHandle ?? '';
			})(),
			platform: String(entry.platform ?? 'X').trim() || 'X',
			template:
				String(entry.template ?? 'collection-standard').trim() || 'collection-standard'
		};
	}
	if (sidecar && (sidecar.title || sidecar.creatorName)) {
		const fallback = inferLabel(fileName);
		const fromDesc = sidecar.description ? extractSocialHandles(sidecar.description) : [];
		const fromRegistry = lookupCreatorAttribution({
			artist: sidecar.creatorName ?? fallback.artist,
			creatorDid: sidecar.creatorDid,
			creatorEmail: sidecar.creatorEmail
		});
		const rawHandle =
			[
				sidecar.handles,
				sidecar.handle,
				fromDesc[0]?.handle,
				fromRegistry?.primaryHandle
			].find((value): value is string => typeof value === 'string' && value.trim().length > 0)?.trim() ??
			'';
		const handlePrefixPlatform = rawHandle.match(/^(X|IG|YT|TikTok|Suno|Udio):/u)?.[1];
		const platform =
			handlePrefixPlatform ||
			[fromDesc[0]?.platform, fromRegistry?.primaryPlatform, sidecar.platform]
				.find((value): value is string => typeof value === 'string' && value.trim().length > 0)
				?.trim() ||
			'X';
		const normalizedHandle = rawHandle
			? /^(X|IG|YT|TikTok|Suno|Udio):\s*@/.test(rawHandle)
				? rawHandle
				: `${platform}: ${rawHandle.startsWith('@') ? rawHandle : `@${rawHandle}`}`
			: '';
		return {
			title: String(sidecar.title ?? '').trim() || fallback.title,
			artist: String(sidecar.creatorName ?? '').trim() || fallback.artist,
			handle: normalizedHandle,
			platform,
			template: 'collection-standard'
		};
	}
	const inferred = inferLabel(fileName);
	const fromRegistry = lookupCreatorAttribution({ artist: inferred.artist });
	if (fromRegistry?.primaryHandle) {
		return {
			...inferred,
			handle: fromRegistry.primaryHandle,
			platform: fromRegistry.primaryPlatform || 'X'
		};
	}
	return inferred;
}

interface ProbeResult {
	durationSeconds: number | null;
	width: number | null;
	height: number | null;
	codec: string | null;
	audioCodec: string | null;
	error: string | null;
}

interface ProbeCacheEntry extends ProbeResult {
	size: number;
	mtimeMs: number;
}

const MAX_PROBE_CACHE_ENTRIES = 500;
const probeCache = new Map<string, ProbeCacheEntry>();

export function clearBrandingProbeCache(): void {
	probeCache.clear();
}

/** Reuse inventory metadata for manual and batch render admission. */
export function missingVideoStream(filePath: string): boolean {
	const stat = statSync(filePath);
	return probe(filePath, stat.size, stat.mtimeMs).error === 'missing_video_stream';
}

function probe(filePath: string, size: number, mtimeMs: number): ProbeResult {
	const cached = probeCache.get(filePath);
	if (cached && cached.size === size && cached.mtimeMs === mtimeMs) {
		probeCache.delete(filePath);
		probeCache.set(filePath, cached);
		return {
			durationSeconds: cached.durationSeconds,
			width: cached.width,
			height: cached.height,
			codec: cached.codec,
			audioCodec: cached.audioCodec,
			error: cached.error
		};
	}
	const ffprobeBin = process.env.MEDIA_STUDIO_FFPROBE_PATH?.trim() || 'ffprobe';
	const runProbeOnce = () =>
		spawnSync(
			ffprobeBin,
			[
				'-v',
				'error',
				'-show_entries',
				'format=duration:stream=codec_type,codec_name,width,height:stream_tags=rotate:stream_side_data=rotation:stream_disposition=attached_pic',
				'-of',
				'json',
				filePath
			],
			{ encoding: 'utf8', timeout: 20_000 }
		);

	let result = runProbeOnce();
	let timedOut =
		(result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ||
		result.signal === 'SIGTERM' ||
		result.signal === 'SIGKILL';
	let transientFailure =
		result.status !== 0 &&
		(timedOut ||
			classifyFfmpegError(result.stderr ?? '', result.status, timedOut).disposition ===
				'transient');

	if (transientFailure) {
		result = runProbeOnce();
		timedOut =
			(result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ||
			result.signal === 'SIGTERM' ||
			result.signal === 'SIGKILL';
		transientFailure =
			result.status !== 0 &&
			(timedOut ||
				classifyFfmpegError(result.stderr ?? '', result.status, timedOut).disposition ===
					'transient');
	}

	let probeResult: ProbeResult;
	if (result.status !== 0) {
		probeResult = {
			durationSeconds: null,
			width: null,
			height: null,
			codec: null,
			audioCodec: null,
			error: timedOut
				? 'probe_timeout'
				: result.stderr?.trim().slice(0, 400) || 'probe_failed'
		};
	} else {
		try {
			const parsed = JSON.parse(result.stdout) as {
				format?: { duration?: string };
				streams?: Array<
					VideoStreamProbeLike & {
						codec_type?: string;
						codec_name?: string;
						disposition?: { attached_pic?: number };
					}
				>;
			};
			const video = parsed.streams?.find(
				(stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic
			);
			const audio = parsed.streams?.find((stream) => stream.codec_type === 'audio');
			const duration = Number(parsed.format?.duration);
			const display = resolveDisplayDimensions(video);
			probeResult = {
				durationSeconds: Number.isFinite(duration) && duration > 0 ? duration : null,
				width: display.width,
				height: display.height,
				codec: video?.codec_name ?? null,
				audioCodec: audio?.codec_name ?? null,
				error: video ? null : 'missing_video_stream'
			};
		} catch {
			probeResult = {
				durationSeconds: null,
				width: null,
				height: null,
				codec: null,
				audioCodec: null,
				error: 'probe_json_invalid'
			};
		}
	}
	if (!transientFailure) {
		probeCache.delete(filePath);
		while (probeCache.size >= MAX_PROBE_CACHE_ENTRIES) {
			const oldest = probeCache.keys().next();
			if (oldest.done) break;
			probeCache.delete(oldest.value);
		}
		probeCache.set(filePath, { ...probeResult, size, mtimeMs });
	}
	return probeResult;
}

/** Clips shorter than 45 seconds default to the handle-only bumper label treatment. */
export const BUMPER_MAX_DURATION_SECONDS = 30;

export function findBrandedPath(root: string, fileName: string): string | null {
	const stem = fileName.replace(/(\.mp4|\.mov|\.m4v)$/i, '');
	let entries: Array<{ name: string; isDirectory: () => boolean }>;
	try {
		entries = readdirSync(root, { withFileTypes: true });
	} catch {
		// An unreadable intake root yields no prior branded output; the review row
		// still renders from the source file and the curator sees `branded: false`.
		return null;
	}
	const brandedDirs = entries
		.filter((entry) => entry.isDirectory() && entry.name.startsWith('_branded'))
		.sort((a, b) => b.name.localeCompare(a.name));
	for (const entry of brandedDirs) {
		for (const suffix of [
			'__short-episodic.mp4',
			'__bumper.mp4',
			'__collection-standard.mp4',
			'__music-video.mp4'
		]) {
			const candidate = join(root, entry.name, `${stem}${suffix}`);
			if (!existsSync(candidate)) continue;
			try {
				if (statSync(candidate).size > 0) return candidate;
			} catch {
				// Skip unreadable or vanished output
			}
		}
	}
	return null;
}

function collectVideoFiles(root: string, maxDepth = 4): Array<{ name: string; filePath: string }> {
	const collected: Array<{ name: string; filePath: string }> = [];
	const walk = (dir: string, depth: number) => {
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (entry.name.startsWith('.')) continue;
			const fullPath = join(dir, entry.name);
			if (entry.isDirectory()) {
				if (
					depth >= maxDepth ||
					entry.name.startsWith('_branded') ||
					entry.name.startsWith('_duplicates') ||
					entry.name.startsWith('_quarantine') ||
					entry.name === 'node_modules'
				) {
					continue;
				}
				walk(fullPath, depth + 1);
			} else if (entry.isFile() && /\.(mp4|mov|m4v)$/i.test(entry.name)) {
				collected.push({ name: entry.name, filePath: fullPath });
			}
		}
	};
	walk(root, 0);
	collected.sort((a, b) => a.filePath.localeCompare(b.filePath));
	return collected;
}

export function scanIncomingVideos(
	root: string,
	options: { artifactRoot?: string; onlyPath?: string } = {}
): {
	root: string;
	manifestPath: string | null;
	items: BrandingInventoryItem[];
} {
	const manifest = loadManifest(root);
	const hashCache = loadHashCache();
	let hashCacheDirty = false;
	const entries = collectVideoFiles(root);

	const items: BrandingInventoryItem[] = [];
	for (const entry of entries) {
		const filePath = entry.filePath;
		if (options.onlyPath && filePath !== options.onlyPath) continue;
		let stat: ReturnType<typeof statSync>;
		try {
			stat = statSync(filePath);
		} catch {
			// File vanished or was archived mid-scan; skip cleanly without aborting the batch.
			continue;
		}
		let sidecar = readSidecarMeta(filePath);
		const probeResult =
			stat.size > 0
				? probe(filePath, stat.size, stat.mtimeMs)
				: {
						durationSeconds: null,
						width: null,
						height: null,
						codec: null,
						audioCodec: null,
						error: 'zero_byte_source'
					};
		const before = hashCache[filePath];
		let hash: string;
		try {
			hash = contentSha(filePath, stat.size, stat.mtimeMs, hashCache);
		} catch {
			continue;
		}
		if (!before || before.sha256 !== hash) hashCacheDirty = true;
		if (sidecar?.creditStatus === 'declared') {
			// Do not treat an operator-entered DID/email as verified lookup evidence.
			sidecar =
				sidecar.sourceSha256 === hash
					? {
							title: sidecar.title,
							creatorName: sidecar.creatorName,
							genre: sidecar.genre,
							creditStatus: 'declared'
						}
					: null;
		}
		const label = labelFor(filePath, entry.name, manifest, sidecar);
		const classified = classifyContentTemplateAndTags({
			title: label.title,
			fileName: entry.name,
			durationSeconds: probeResult.durationSeconds,
			genre: typeof sidecar?.genre === 'string' ? sidecar.genre : null,
			description: typeof sidecar?.description === 'string' ? sidecar.description : null,
			keywords: sidecar?.keywords ?? null,
			existingTemplate: label.template
		});
		if (label.template === 'collection-standard' && classified.template !== 'collection-standard') {
			label.template = classified.template;
		}
		const analysis = readCachedAnalysis(options.artifactRoot, hash);
		const contextFlags = computeContextFlags({
			title: label.title,
			durationSeconds: probeResult.durationSeconds,
			width: probeResult.width,
			height: probeResult.height,
			audioCodec: probeResult.audioCodec,
			probeError: probeResult.error
		});
		items.push({
			...(creditHeld(sidecar, hash) ? { registryHold: true } : {}),
			...(typeof sidecar?.registryCredit?.version === 'number'
				? { creditRevision: sidecar.registryCredit.version }
				: {}),
			...(typeof sidecar?.registryCredit?.rightsSide === 'string'
				? { rightsSide: sidecar.registryCredit.rightsSide }
				: {}),
			...(sidecar?.registryCredit?.nameReview === true ? { creditNameReview: true } : {}),
			sourceSha256: hash,
			fileName: entry.name,
			filePath,
			byteLength: stat.size,
			durationSeconds: probeResult.durationSeconds,
			width: probeResult.width,
			height: probeResult.height,
			codec: probeResult.codec,
			audioCodec: probeResult.audioCodec,
			genre: typeof sidecar?.genre === 'string' ? sidecar.genre : null,
			sourceDescription:
				typeof sidecar?.description === 'string' && sidecar.description.trim()
					? sidecar.description.trim()
					: null,
			description: typeof sidecar?.description === 'string' ? sidecar.description : null,
			keywords: Array.isArray(sidecar?.keywords)
				? sidecar.keywords
						.map((kw) => (typeof kw === 'string' ? kw.trim() : ''))
						.filter(Boolean)
				: typeof sidecar?.keywords === 'string' && sidecar.keywords.trim()
					? sidecar.keywords
							.split(',')
							.map((kw) => kw.trim())
							.filter(Boolean)
					: undefined,
			suggestedContentTags: classified.contentTags,
			contentDid: typeof sidecar?.contentDid === 'string' ? sidecar.contentDid : null,
			...(sidecar?.creditStatus === 'declared' ? { creditStatus: 'declared' as const } : {}),
			...(typeof sidecar?.splitSheetId === 'string' && sidecar.splitSheetId.startsWith('did:')
				? { splitSheetId: sidecar.splitSheetId }
				: {}),
			creatorDid: typeof sidecar?.creatorDid === 'string' ? sidecar.creatorDid : null,
			showrunnerName: typeof sidecar?.showrunnerName === 'string' ? sidecar.showrunnerName : null,
			showrunnerBaseUrl:
				typeof sidecar?.showrunnerBaseUrl === 'string' ? sidecar.showrunnerBaseUrl : null,
			contextFlags,
			analysis,
			modifiedAt: stat.mtime.toISOString(),
			isTest: /(^invite[_-]|^temp[_-]|^test[_-]|dev[_-]test)/i.test(entry.name),
			probeError: probeResult.error,
			brandedPath: findBrandedPath(root, entry.name),
			label
		});
	}
	if (hashCacheDirty) saveHashCache(hashCache);
	// Deduplicate byte-identical source files (same sourceSha256) so duplicate uploads
	// under multiple contentDids never double up in Review, Show Compiler, or Cloud Sync.
	const bySha = new Map<string, BrandingInventoryItem>();
	for (const item of items) {
		const prev = bySha.get(item.sourceSha256);
		if (!prev) {
			bySha.set(item.sourceSha256, item);
			continue;
		}
		const score = (entry: BrandingInventoryItem) =>
			(entry.brandedPath ? 4 : 0) + (entry.contentDid ? 2 : 0);
		if (score(item) > score(prev) || (score(item) === score(prev) && item.modifiedAt > prev.modifiedAt)) {
			bySha.set(item.sourceSha256, item);
		}
	}
	return { root, manifestPath: manifest.path, items: [...bySha.values()] };
}
