// SPDX-License-Identifier: MIT
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('$app/env/private', () => ({}));
vi.mock('node:fs', async (importOriginal) => ({
	...(await importOriginal<typeof import('node:fs')>()),
	statfsSync: () => ({ bavail: 32n, bsize: 1024n ** 3n })
}));

import { createDjMixAudioAssetService } from '../../src/lib/server/dj-mix-audio-assets.ts';
import {
	audioMediaTypeForFileName,
	custodyLocalAudioSource,
	parseAudioProbe
} from '../../src/lib/server/intake/audio-source-node.ts';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';
import { POST as postAudioAsset } from '../../src/routes/api/local/dj-mix/audio-assets/+server.ts';

const ffmpegAvailable = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

let root = '';
let sourceRoot = '';
let artifactRoot = '';
let wavPath = '';

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), 'aimvs-audio-ingest-'));
	sourceRoot = join(root, 'sources');
	artifactRoot = join(root, 'artifacts');
	mkdirSync(sourceRoot, { recursive: true });
	wavPath = join(sourceRoot, 'sine-2s.wav');
	const generated = spawnSync(
		'ffmpeg',
		[
			'-hide_banner',
			'-loglevel',
			'error',
			'-f',
			'lavfi',
			'-i',
			'sine=frequency=440:sample_rate=44100',
			'-t',
			'2',
			'-ac',
			'2',
			'-c:a',
			'pcm_s16le',
			wavPath
		],
		{ stdio: 'ignore' }
	);
	if (generated.status !== 0) throw new Error('ffmpeg could not create the test fixture');
});

afterAll(() => {
	if (root) rmSync(root, { recursive: true, force: true });
});

function sha256(path: string): string {
	const result = spawnSync('shasum', ['-a', '256', path], { encoding: 'utf8' });
	return result.stdout.trim().split(/\s+/)[0];
}

describe.skipIf(!ffmpegAvailable)('audio-only custody', () => {
	it('custodies a WAV into the CAS with a verified probe', async () => {
		const first = await custodyLocalAudioSource({
			sourcePath: wavPath,
			sourceRoots: [sourceRoot],
			artifactRoot,
			ffmpegPath: 'ffmpeg',
			ffprobePath: 'ffprobe',
			timeoutMs: 30_000
		});
		expect(first.sourceMediaType).toBe('audio/wav');
		expect(first.sourceFileName).toBe('sine-2s.wav');
		expect(first.sourceByteLength).toBe(statSync(wavPath).size);
		expect(first.sourceSha256).toBe(sha256(wavPath));
		expect(first.privateLocator).toContain('/audio-sources/sha256/');
		expect(first.privateLocator.endsWith(`${first.sourceSha256}.wav`)).toBe(true);
		expect(statSync(first.privateLocator).mode & 0o777).toBe(0o400);
		expect(first.probe.sampleRate).toBe(44_100);
		expect(first.probe.channels).toBe(2);
		expect(first.probe.codec).toBe('pcm_s16le');
		expect(first.probe.bitDepth).toBe(16);
		expect(first.probe.durationSeconds).toBeCloseTo(2, 1);

		const second = await custodyLocalAudioSource({
			sourcePath: wavPath,
			sourceRoots: [sourceRoot],
			artifactRoot,
			ffmpegPath: 'ffmpeg',
			ffprobePath: 'ffprobe',
			timeoutMs: 30_000
		});
		expect(second.privateLocator).toBe(first.privateLocator);
		expect(second.sourceSha256).toBe(first.sourceSha256);
	});
});

describe('audio admission guards', () => {
	it('accepts only supported audio extensions', () => {
		expect(audioMediaTypeForFileName('mix.wav')).toBe('audio/wav');
		expect(audioMediaTypeForFileName('mix.AIF')).toBe('audio/aiff');
		expect(audioMediaTypeForFileName('mix.aiff')).toBe('audio/aiff');
		expect(audioMediaTypeForFileName('mix.flac')).toBe('audio/flac');
		expect(audioMediaTypeForFileName('mix.mp3')).toBe('audio/mpeg');
		expect(audioMediaTypeForFileName('mix.m4a')).toBe('audio/mp4');
		expect(() => audioMediaTypeForFileName('mix.mp4')).toThrow('source_media_type_unsupported');
	});

	it('parses numeric-string ffprobe fields and rejects audio-less JSON', () => {
		const probe = parseAudioProbe({
			streams: [
				{
					codec_type: 'audio',
					codec_name: 'pcm_s16le',
					sample_rate: '44100',
					channels: 2,
					bits_per_raw_sample: '16'
				}
			],
			format: { duration: '123.5' }
		});
		expect(probe).toEqual({
			durationSeconds: 123.5,
			sampleRate: 44_100,
			channels: 2,
			codec: 'pcm_s16le',
			bitDepth: 16
		});
		expect(() => parseAudioProbe({ streams: [], format: {} })).toThrow(
			'audio_source_stream_missing'
		);
	});

	it('refuses files outside configured roots and unsupported types', async () => {
		const outside = join(root, 'outside.wav');
		writeFileSync(outside, 'nope');
		await expect(
			custodyLocalAudioSource({
				sourcePath: outside,
				sourceRoots: [sourceRoot],
				artifactRoot,
				ffmpegPath: 'ffmpeg',
				ffprobePath: 'ffprobe',
				timeoutMs: 10_000
			})
		).rejects.toThrow('source_media_outside_configured_roots');

		const bad = join(sourceRoot, 'notes.txt');
		writeFileSync(bad, 'nope');
		await expect(
			custodyLocalAudioSource({
				sourcePath: bad,
				sourceRoots: [sourceRoot],
				artifactRoot,
				ffmpegPath: 'ffmpeg',
				ffprobePath: 'ffprobe',
				timeoutMs: 10_000
			})
		).rejects.toThrow('source_media_type_unsupported');
	});

	it('honours an explicit caller limit before copying', async () => {
		await expect(
			custodyLocalAudioSource({
				sourcePath: wavPath,
				sourceRoots: [sourceRoot],
				artifactRoot,
				ffmpegPath: 'ffmpeg',
				ffprobePath: 'ffprobe',
				timeoutMs: 10_000,
				maxBytes: statSync(wavPath).size - 1
			})
		).rejects.toThrow('source_media_size_invalid');
	});

	it('preserves ENOSPC through audio-asset admission and returns HTTP 507', async () => {
		mkdirSync(artifactRoot, { recursive: true });
		const { bavail, bsize } = statfsSync(artifactRoot, { bigint: true });
		const freeBytes = bavail * bsize;
		const exceedingBytes =
			freeBytes < BigInt(Number.MAX_SAFE_INTEGER)
				? Number(freeBytes + 1n)
				: Number.MAX_SAFE_INTEGER;

		const readChunk = vi.fn();
		async function* chunks() {
			readChunk();
			yield Buffer.from('RIFF');
		}
		const service = createDjMixAudioAssetService({
			tenantRef: 'test-enospc',
			artifactRoot,
			sourceRoots: [sourceRoot]
		});
		await expect(
			service.importAsset({
				fileName: 'oversized.wav',
				chunks: chunks(),
				advertisedByteLength: exceedingBytes
			})
		).rejects.toMatchObject({ code: 'ENOSPC' });
		expect(readChunk).not.toHaveBeenCalled();

		const store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
		try {
			const request = new Request(
				'http://127.0.0.1/api/local/dj-mix/audio-assets?fileName=oversized.wav',
				{
					method: 'POST',
					headers: {
						'content-type': 'application/octet-stream',
						'content-length': String(exceedingBytes)
					},
					body: 'RIFF'
				}
			);
			const response = await postAudioAsset({
				request,
				url: new URL(request.url),
				platform: {
					env: {
						MEDIA_STUDIO_RUNTIME: 'local',
						MEDIA_STUDIO_ARTIFACT_ROOT: artifactRoot,
						MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify([sourceRoot])
					}
				},
				locals: {
					user: { isAuthenticated: true, id: 'local-sidecar-operator' },
					tenantRef: 'test-enospc',
					platformServices: { localControlPlane: store }
				}
			} as never);
			expect(response.status).toBe(507);
			await expect(response.json()).resolves.toMatchObject({
				ok: false,
				error: 'source_media_storage_full'
			});
		} finally {
			store.close();
		}
	});
});
