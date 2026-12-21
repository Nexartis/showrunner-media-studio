// SPDX-License-Identifier: MIT
import { assertMediaSpace, validMediaSize } from './intake/media-size.ts';
import { linkOrCopyExclusive } from './atomic-file.ts';
import { createHash, randomUUID } from 'node:crypto';
import { createDjMixProvenanceService } from './dj-mix-provenance';
import type {
	AssetProvenanceRef,
	GenerationProvenanceInput,
	FrameExtractionProvenanceInput,
	EditorialMotionProvenanceInput
} from '../dj-mix/provenance';
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { djMixDraftSchema, DJ_MIX_DRAFT_SCHEMA } from '../dj-mix/contracts.ts';
import { custodyLocalAudioSource, audioMediaTypeForFileName } from './intake/audio-source-node.ts';
import { createDjMixDraftService } from './dj-mix-drafts.ts';
import { checkContainment } from './media-boundary.ts';
import type { ControlPlaneStore } from './local-sqlite/contracts.ts';

export class DjMixImportError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly status = 400
	) {
		super(message);
		this.name = 'DjMixImportError';
	}
}

export interface DjMixImportedAsset {
	id: string;
	label: string;
	kind: 'image' | 'video';
	filePath: string;
	sha256: string;
	byteLength: number;
	width: number;
	height: number;
	sourceDurationSeconds?: number;
	provenanceRefs?: AssetProvenanceRef[];
}

export interface DjMixImportOptions {
	store: ControlPlaneStore;
	tenantRef: string;
	artifactRoot: string;
	sourceRoots: readonly string[];
	ffmpegPath?: string;
	ffprobePath?: string;
	maxBytes?: number;
	timeoutMs?: number;
}

export type DjMixImportSource =
	| { sourcePath: string }
	| { fileName: string; chunks: AsyncIterable<Uint8Array>; advertisedByteLength?: number };

const PROJECT_ID = /^[a-z0-9](?:[a-z0-9_-]{0,126}[a-z0-9])?$/;
const HASH = /^[a-f0-9]{64}$/;
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.m4v', '.mov', '.webm']);

function safeFileName(name: string): string {
	if (!name.trim() || name.length > 255 || name !== basename(name) || /[\\/\0]/u.test(name))
		throw new DjMixImportError(
			'dj_mix_import_file_name_invalid',
			'Choose a regular media filename.'
		);
	return name;
}

async function hashFile(path: string): Promise<string> {
	const digest = createHash('sha256');
	for await (const chunk of createReadStream(path)) digest.update(chunk);
	return digest.digest('hex');
}

async function probeVisual(path: string, command: string, timeoutMs: number) {
	const parsed = await new Promise<Record<string, unknown>>((accept, reject) => {
		const child = spawn(
			command,
			['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path],
			{
				stdio: ['ignore', 'pipe', 'pipe']
			}
		);
		let output = '',
			diagnostic = '',
			failed = false;
		const fail = (error: Error) => {
			if (!failed) {
				failed = true;
				reject(error);
			}
		};
		const timer = setTimeout(() => {
			child.kill('SIGKILL');
			fail(new Error('dj_mix_asset_probe_timeout'));
		}, timeoutMs);
		child.stdout.on('data', (data: Buffer) => {
			output += data.toString();
			if (output.length > 2 * 1024 * 1024) {
				child.kill('SIGKILL');
				fail(new Error('dj_mix_asset_probe_too_large'));
			}
		});
		child.stderr.on('data', (data: Buffer) => {
			diagnostic = (diagnostic + data.toString()).slice(-4096);
		});
		child.once('error', (error) => {
			clearTimeout(timer);
			fail(error);
		});
		child.once('close', (code) => {
			clearTimeout(timer);
			if (failed) return;
			if (code !== 0) {
				fail(new Error(`dj_mix_asset_probe_failed: ${diagnostic}`));
				return;
			}
			try {
				accept(JSON.parse(output));
			} catch {
				fail(new Error('dj_mix_asset_probe_invalid'));
			}
		});
	});
	const data = parsed as {
		streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number }>;
		format?: { duration?: string };
	};
	const video = data.streams?.find((stream) => stream.codec_type === 'video');
	if (
		!video ||
		!Number.isInteger(video.width) ||
		!Number.isInteger(video.height) ||
		video.width! <= 0 ||
		video.height! <= 0
	)
		throw new DjMixImportError(
			'dj_mix_asset_video_missing',
			'The selected file has no readable image or video.'
		);
	const duration = Number(data.format?.duration);
	return { width: video.width!, height: video.height!, codec: video.codec_name, duration };
}

export function createDjMixImportService(options: DjMixImportOptions) {
	if (!options.tenantRef.trim()) throw new Error('tenant_context_required');
	const artifactRoot = resolve(options.artifactRoot);
	const { maxBytes } = options;
	const timeoutMs = options.timeoutMs ?? 120_000;
	const scope = createHash('sha256').update(options.tenantRef).digest('hex');
	const binRoot = join(artifactRoot, 'dj-mix-assets', scope);
	const drafts = createDjMixDraftService(options.store, options.tenantRef, [
		...options.sourceRoots,
		artifactRoot
	]);

	const provenance = createDjMixProvenanceService({
		artifactRoot,
		tenantRef: options.tenantRef,
		verifyAsset: getAsset
	});

	async function stage(source: DjMixImportSource, kind: 'audio' | 'visual') {
		const name = safeFileName(
			'sourcePath' in source ? basename(source.sourcePath) : source.fileName
		);
		const extension = extname(name).toLowerCase();
		if (kind === 'audio') audioMediaTypeForFileName(name);
		else if (!IMAGE_EXTENSIONS.has(extension) && !VIDEO_EXTENSIONS.has(extension))
			throw new DjMixImportError(
				'dj_mix_asset_type_unsupported',
				'Use PNG, JPEG, WebP, MP4, MOV or WebM.'
			);
		if ('sourcePath' in source) {
			if (!isAbsolute(source.sourcePath) || source.sourcePath.includes('\0'))
				throw new DjMixImportError(
					'dj_mix_import_source_refused',
					'Use an absolute path inside a configured media folder.'
				);
			const verdict = checkContainment(source.sourcePath, [...options.sourceRoots, artifactRoot]);
			if (!verdict.allowed)
				throw new DjMixImportError(
					'dj_mix_import_source_refused',
					'Source is outside the configured media folders or unavailable.'
				);
			const info = await stat(verdict.canonical);
			if (!info.isFile() || !validMediaSize(info.size, maxBytes))
				throw new DjMixImportError(
					'dj_mix_import_size_invalid',
					'Source is empty or exceeds the import limit.'
				);
			return { path: verdict.canonical, name, temporary: false };
		}
		if (
			source.advertisedByteLength !== undefined &&
			!validMediaSize(source.advertisedByteLength, maxBytes)
		)
			throw new DjMixImportError(
				'dj_mix_import_size_invalid',
				'Upload is empty or exceeds the import limit.'
			);
		const tempRoot = join(artifactRoot, 'dj-mix-imports', '.tmp');
		await mkdir(tempRoot, { recursive: true, mode: 0o700 });
		assertMediaSpace(tempRoot, source.advertisedByteLength);
		const path = join(tempRoot, `${randomUUID()}${extension}`);
		let received = 0;
		const guard = new Transform({
			transform(chunk: Buffer, _encoding, done) {
				received += chunk.byteLength;
				done(
					!validMediaSize(received, source.advertisedByteLength ?? maxBytes)
						? new DjMixImportError('dj_mix_import_size_invalid', 'Upload exceeds the import limit.')
						: null,
					chunk
				);
			}
		});
		try {
			await pipeline(source.chunks, guard, createWriteStream(path, { flags: 'wx', mode: 0o600 }));
			if (
				received === 0 ||
				(source.advertisedByteLength !== undefined && received !== source.advertisedByteLength)
			)
				throw new DjMixImportError(
					'dj_mix_import_size_invalid',
					'Upload was empty or interrupted.'
				);
			return { path, name, temporary: true };
		} catch (error) {
			await unlink(path).catch(() => {});
			throw error;
		}
	}

	async function getAsset(id: string): Promise<DjMixImportedAsset> {
		if (!/^asset-[a-f0-9]{64}$/u.test(id))
			throw new DjMixImportError('dj_mix_asset_not_found', 'Asset not found.', 404);
		let value: DjMixImportedAsset;
		try {
			value = JSON.parse(await readFile(join(binRoot, `${id}.json`), 'utf8'));
		} catch {
			throw new DjMixImportError('dj_mix_asset_not_found', 'Asset not found.', 404);
		}
		const contained = checkContainment(value.filePath, [binRoot]);
		if (
			!HASH.test(value.sha256) ||
			value.id !== id ||
			!contained.allowed ||
			(await stat(contained.canonical)).size !== value.byteLength
		)
			throw new DjMixImportError(
				'dj_mix_asset_integrity_failed',
				'Imported asset is missing or changed.',
				409
			);
		const refs = await provenance.refsForAsset(value);
		return { ...value, ...(refs.length ? { provenanceRefs: refs } : {}) };
	}

	return {
		getProvenance: provenance.get,
		async recordGenerationProvenance(input: GenerationProvenanceInput) {
			await provenance.recordGeneration(input);
			return getAsset(input.assetId);
		},
		async recordEditorialMotionProvenance(input: EditorialMotionProvenanceInput) {
			await provenance.recordEditorialMotion(input);
			return getAsset(input.assetId);
		},
		async recordFrameExtractionProvenance(input: FrameExtractionProvenanceInput) {
			await provenance.recordFrameExtraction(input);
			return getAsset(input.assetId);
		},
		async importAudio(input: {
			projectId: string;
			title: string;
			artist: string;
			expectedRevision?: number;
			source: DjMixImportSource;
		}) {
			if (
				!PROJECT_ID.test(input.projectId) ||
				!input.title.trim() ||
				input.title.length > 200 ||
				!input.artist.trim() ||
				input.artist.length > 300 ||
				(input.expectedRevision !== undefined && input.expectedRevision !== 0)
			)
				throw new DjMixImportError(
					'dj_mix_import_request_invalid',
					'A new project id, title, artist and initial revision 0 are required.'
				);
			const previous = options.store.getProject(input.projectId);
			if (previous && previous.tenantRef !== options.tenantRef)
				throw new DjMixImportError(
					'dj_mix_import_project_conflict',
					'Project id is already in use.',
					409
				);
			const latest = previous ? options.store.getLatestSpec(input.projectId) : undefined;
			if (latest && latest.schema !== DJ_MIX_DRAFT_SCHEMA)
				throw new DjMixImportError(
					'project_draft_kind_conflict',
					'Choose a new DJ project id.',
					409
				);
			const staged = await stage(input.source, 'audio');
			try {
				const custody = await custodyLocalAudioSource({
					sourcePath: staged.path,
					sourceRoots: [...options.sourceRoots, artifactRoot],
					artifactRoot,
					ffmpegPath: options.ffmpegPath ?? 'ffmpeg',
					ffprobePath: options.ffprobePath ?? 'ffprobe',
					timeoutMs,
					maxBytes
				});
				const source = {
					id: 'source-1',
					filePath: custody.privateLocator,
					sha256: custody.sourceSha256,
					byteLength: custody.sourceByteLength,
					...custody.probe,
					startOffsetSeconds: 0
				};
				const draft = djMixDraftSchema.parse({
					schemaVersion: 1,
					state: 'draft',
					title: input.title.trim(),
					artist: input.artist.trim(),
					genre: 'DJ Mix',
					audio: { normalize: false, sources: [source] },
					tracks: [
						{
							id: 'track-1',
							index: 1,
							startSeconds: 0,
							endSeconds: source.durationSeconds,
							title: input.title.trim(),
							artist: input.artist.trim(),
							splits: []
						}
					],
					branding: { watermark: false },
					output: {},
					note: 'Imported recording. One placeholder section spans the source; replace it with reviewed track boundaries and declared credits/splits. No audio approval or mastering is implied.'
				});
				return {
					...drafts.save({ projectId: input.projectId, expectedRevision: 0, draft }),
					warnings: ['Tracklist and royalty splits are not yet declared.']
				};
			} finally {
				if (staged.temporary) await unlink(staged.path).catch(() => {});
			}
		},
		async importAsset(source: DjMixImportSource): Promise<DjMixImportedAsset> {
			const staged = await stage(source, 'visual');
			try {
				const extension = extname(staged.name).toLowerCase();
				const kind = IMAGE_EXTENSIONS.has(extension) ? 'image' : 'video';
				const probe = await probeVisual(staged.path, options.ffprobePath ?? 'ffprobe', timeoutMs);
				if (kind === 'image' && !['png', 'mjpeg', 'webp'].includes(probe.codec ?? ''))
					throw new DjMixImportError(
						'dj_mix_asset_type_mismatch',
						'Image contents do not match a supported image format.'
					);
				if (kind === 'video' && !(Number.isFinite(probe.duration) && probe.duration > 0))
					throw new DjMixImportError(
						'dj_mix_asset_duration_invalid',
						'Video duration is unavailable.'
					);
				const sha256 = await hashFile(staged.path);
				const byteLength = (await stat(staged.path)).size;
				await mkdir(binRoot, { recursive: true, mode: 0o700 });
				assertMediaSpace(binRoot, byteLength);
				const id = `asset-${sha256}`;
				const filePath = join(binRoot, `${sha256}${extension}`);
				const temp = join(binRoot, `${randomUUID()}.part`);
				try {
					await pipeline(
						createReadStream(staged.path),
						createWriteStream(temp, { flags: 'wx', mode: 0o600 })
					);
					if ((await hashFile(temp)) !== sha256 || (await stat(temp)).size !== byteLength)
						throw new DjMixImportError(
							'dj_mix_asset_integrity_failed',
							'Source changed during import.',
							409
						);
					try {
						await linkOrCopyExclusive(temp, filePath);
					} catch (error) {
						if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
					}
					if ((await hashFile(filePath)) !== sha256 || (await stat(filePath)).size !== byteLength)
						throw new DjMixImportError(
							'dj_mix_asset_integrity_failed',
							'Asset custody conflicts with existing bytes.',
							409
						);
					await chmod(filePath, 0o400);
					const asset: DjMixImportedAsset = {
						id,
						label: staged.name,
						kind,
						filePath,
						sha256,
						byteLength,
						width: probe.width,
						height: probe.height,
						...(kind === 'video' ? { sourceDurationSeconds: probe.duration } : {})
					};
					const manifest = join(binRoot, `${id}.json`);
					try {
						await writeFile(manifest, JSON.stringify(asset), { flag: 'wx', mode: 0o600 });
					} catch (error) {
						if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
					}
					return await getAsset(id);
				} finally {
					await unlink(temp).catch(() => {});
				}
			} finally {
				if (staged.temporary) await unlink(staged.path).catch(() => {});
			}
		},
		getAsset,
		async verifyAsset(id: string) {
			const asset = await getAsset(id);
			if ((await hashFile(asset.filePath)) !== asset.sha256)
				throw new DjMixImportError(
					'dj_mix_asset_integrity_failed',
					'Imported asset bytes changed.',
					409
				);
			return asset;
		},
		async listAssets() {
			const { readdir } = await import('node:fs/promises');
			let files: string[];
			try {
				files = await readdir(binRoot);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
				throw error;
			}
			return await Promise.all(
				files
					.filter((file) => /^asset-[a-f0-9]{64}\.json$/u.test(file))
					.sort()
					.map((file) => getAsset(file.slice(0, -5)))
			);
		}
	};
}
