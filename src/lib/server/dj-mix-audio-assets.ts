// SPDX-License-Identifier: MIT
import { assertMediaSpace, validMediaSize } from './intake/media-size.ts';
import { linkOrCopyExclusive } from './atomic-file.ts';
import { classifiedFilesystemRefusal } from './local-request-guard.ts';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, unlink, lstat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { custodyLocalAudioSource, audioMediaTypeForFileName } from './intake/audio-source-node.ts';
import { DjMixImportError, type DjMixImportSource } from './dj-mix-import.ts';

export interface DjMixAudioAsset {
	id: string;
	label: string;
	kind: 'audio';
	filePath: string;
	sha256: string;
	byteLength: number;
	sourceDurationSeconds: number;
	sampleRate: number;
	channels: number;
}
export interface DjMixAudioAssetOptions {
	tenantRef: string;
	artifactRoot: string;
	sourceRoots: readonly string[];
	ffmpegPath?: string;
	ffprobePath?: string;
	maxBytes?: number;
	timeoutMs?: number;
}
/** Additional sounds have their own bin. Admission never creates or replaces a recording. */
export function createDjMixAudioAssetService(options: DjMixAudioAssetOptions) {
	const root = resolve(options.artifactRoot);
	const bin = join(
		root,
		'dj-mix-audio-assets',
		createHash('sha256').update(options.tenantRef).digest('hex')
	);
	const { maxBytes } = options;
	async function verify(asset: DjMixAudioAsset) {
		if (!/^audio-[a-f0-9]{64}$/.test(asset.id) || asset.id !== `audio-${asset.sha256}`)
			throw new DjMixImportError('dj_mix_audio_asset_invalid', 'Audio asset manifest is invalid.');
		const { checkContainment } = await import('./media-boundary.ts');
		const containment = checkContainment(asset.filePath, [root]);
		if (!containment.allowed || (await lstat(asset.filePath)).isSymbolicLink())
			throw new DjMixImportError(
				'dj_mix_audio_asset_refused',
				'Audio asset escaped its custody root.'
			);
		const { createReadStream } = await import('node:fs');
		const digest = createHash('sha256');
		let bytes = 0;
		for await (const chunk of createReadStream(asset.filePath)) {
			digest.update(chunk);
			bytes += chunk.length;
		}
		if (bytes !== asset.byteLength || digest.digest('hex') !== asset.sha256)
			throw new DjMixImportError('dj_mix_audio_asset_changed', 'Audio asset bytes changed.');
		return asset;
	}
	return {
		async listAssets(): Promise<DjMixAudioAsset[]> {
			await mkdir(bin, { recursive: true, mode: 0o700 });
			const assets: DjMixAudioAsset[] = [];
			for (const file of (await readdir(bin)).sort())
				if (/^audio-[a-f0-9]{64}\.json$/.test(file))
					assets.push(await verify(JSON.parse(await readFile(join(bin, file), 'utf8'))));
			return assets;
		},
		async importAsset(source: DjMixImportSource): Promise<DjMixAudioAsset> {
			const name = basename('sourcePath' in source ? source.sourcePath : source.fileName);
			if (
				!name ||
				name !== ('sourcePath' in source ? basename(source.sourcePath) : source.fileName) ||
				/[\\/\0]/.test(name)
			)
				throw new DjMixImportError(
					'dj_mix_import_file_name_invalid',
					'Choose a regular audio filename.'
				);
			try {
				audioMediaTypeForFileName(name);
			} catch {
				throw new DjMixImportError(
					'dj_mix_audio_asset_type_unsupported',
					'Use WAV, AIFF, FLAC, MP3 or M4A audio.'
				);
			}
			await mkdir(bin, { recursive: true, mode: 0o700 });
			let staged: string | undefined;
			try {
				let path: string;
				if ('sourcePath' in source) path = source.sourcePath;
				else {
					if (
						source.advertisedByteLength !== undefined &&
						!validMediaSize(source.advertisedByteLength, maxBytes)
					)
						throw new DjMixImportError(
							'dj_mix_import_size_invalid',
							'Audio upload exceeds the limit.'
						);
					const temp = join(bin, '.tmp');
					await mkdir(temp, { recursive: true, mode: 0o700 });
					assertMediaSpace(temp, source.advertisedByteLength);
					staged = path = join(temp, `${randomUUID()}-${name}`);
					const handle = await open(path, 'wx', 0o600);
					let bytes = 0;
					try {
						for await (const chunk of source.chunks) {
							if (chunk.byteLength === 0) continue;
							bytes += chunk.byteLength;
							if (!validMediaSize(bytes, source.advertisedByteLength ?? maxBytes))
								throw new DjMixImportError(
									'dj_mix_import_size_invalid',
									'Audio upload exceeds the limit.'
								);
							await handle.writeFile(chunk);
						}
						await handle.sync();
					} finally {
						await handle.close();
					}
					if (
						!bytes ||
						(source.advertisedByteLength !== undefined && bytes !== source.advertisedByteLength)
					)
						throw new DjMixImportError(
							'dj_mix_import_size_invalid',
							'Audio upload was empty or interrupted.'
						);
				}
				const custody = await custodyLocalAudioSource({
					sourcePath: path,
					sourceRoots: [...options.sourceRoots, root],
					artifactRoot: root,
					ffmpegPath: options.ffmpegPath ?? 'ffmpeg',
					ffprobePath: options.ffprobePath ?? 'ffprobe',
					maxBytes,
					timeoutMs: options.timeoutMs ?? 120_000
				});
				const asset: DjMixAudioAsset = {
					id: `audio-${custody.sourceSha256}`,
					label: name,
					kind: 'audio',
					filePath: custody.privateLocator,
					sha256: custody.sourceSha256,
					byteLength: custody.sourceByteLength,
					sourceDurationSeconds: custody.probe.durationSeconds,
					sampleRate: custody.probe.sampleRate,
					channels: custody.probe.channels
				};
				const manifest = join(bin, `${asset.id}.json`);
				const pending = join(bin, `.${randomUUID()}.pending`);
				try {
					const handle = await open(pending, 'wx', 0o400);
					try {
						await handle.writeFile(JSON.stringify(asset));
						await handle.sync();
					} finally {
						await handle.close();
					}
					await linkOrCopyExclusive(pending, manifest);
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
					return verify(JSON.parse(await readFile(manifest, 'utf8')));
				} finally {
					await unlink(pending).catch(() => {});
				}
				return verify(asset);
			} catch (error) {
				if (error instanceof DjMixImportError) throw error;
				if (classifiedFilesystemRefusal(error)?.status === 507) throw error;
				const code =
					error instanceof Error ? /^(source_[a-z_]+)(?::|$)/.exec(error.message)?.[1] : undefined;
				throw new DjMixImportError(
					code ?? 'dj_mix_audio_asset_import_failed',
					error instanceof Error ? error.message : 'Audio asset admission failed.'
				);
			} finally {
				if (staged) await unlink(staged).catch(() => {});
			}
		}
	};
}
