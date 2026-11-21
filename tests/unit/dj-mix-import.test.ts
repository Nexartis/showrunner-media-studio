// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node';
import { createDjMixImportService } from '../../src/lib/server/dj-mix-import';

const cleanups: Array<() => void> = [];

describe('asset provenance admission integration', () => {
	it('recovers a generated origin after restart without rewriting the media custody manifest', async () => {
		const f = fixture();
		const asset = await f.service.importAsset({ sourcePath: f.image });
		const fields = {
			jobId: 'fixture-job',
			projectId: 'fixture-project',
			revision: 1,
			trackId: 'one',
			compiledDigest: 'a'.repeat(64),
			workflowId: 'fixture',
			workflowVersion: '1',
			workflowSha256: 'b'.repeat(64)
		};
		const admitted = await f.service.recordGenerationProvenance({
			assetId: asset.id,
			...fields,
			context: {
				compiled: { ...fields, digest: fields.compiledDigest },
				input: { recipe: { prompt: 'Fixture only' } },
				workflowGraph: {}
			}
		});
		expect(admitted.provenanceRefs).toHaveLength(1);
		const restarted = createDjMixImportService({
			store: f.store,
			tenantRef: 'test',
			sourceRoots: [f.sources],
			artifactRoot: f.artifacts
		});
		expect((await restarted.getAsset(asset.id)).provenanceRefs).toEqual(admitted.provenanceRefs);
		const ref = admitted.provenanceRefs![0];
		expect((await restarted.getProvenance(ref.id)).record.output.sha256).toBe(asset.sha256);
		expect((await restarted.listAssets())[0].provenanceRefs).toEqual(admitted.provenanceRefs);
	});
});

afterEach(() => {
	for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});
function fixture() {
	const root = mkdtempSync(join(tmpdir(), 'dj-import-'));
	const sources = join(root, 'sources'),
		artifacts = join(root, 'artifacts');
	mkdirSync(sources);
	mkdirSync(artifacts);
	cleanups.push(() => rmSync(root, { recursive: true, force: true }));
	const store = createLocalSqliteControlPlaneStore({ path: join(root, 'state.db') });
	cleanups.push(() => store.close());
	const service = createDjMixImportService({
		store,
		tenantRef: 'test',
		sourceRoots: [sources],
		artifactRoot: artifacts
	});
	const wav = join(sources, 'recording.wav');
	const result = spawnSync('ffmpeg', [
		'-v',
		'error',
		'-f',
		'lavfi',
		'-i',
		'sine=frequency=220:duration=0.5',
		'-ar',
		'44100',
		'-ac',
		'2',
		wav
	]);
	if (result.status !== 0) throw new Error(result.stderr.toString());
	const image = join(sources, 'seed.png');
	const png = spawnSync('ffmpeg', [
		'-v',
		'error',
		'-f',
		'lavfi',
		'-i',
		'color=c=blue:s=32x18',
		'-frames:v',
		'1',
		'-threads',
		'1',
		image
	]);
	if (png.status !== 0) throw new Error(png.stderr.toString());
	return { root, sources, artifacts, store, service, wav, image };
}
async function* pieces(bytes: Buffer) {
	for (let offset = 0; offset < bytes.length; offset += 997)
		yield bytes.subarray(offset, offset + 997);
}
const meta = {
	projectId: 'new-recording',
	title: 'Recording proof',
	artist: 'DJ Test',
	expectedRevision: 0
};

describe('DJ recording and visual admission', () => {
	it('streams audio into immutable custody and creates a separate replayable draft without inventing credits', async () => {
		const f = fixture();
		const bytes = readFileSync(f.wav);
		const imported = await f.service.importAudio({
			...meta,
			source: {
				fileName: 'recording.wav',
				chunks: pieces(bytes),
				advertisedByteLength: bytes.length
			}
		});
		expect(imported.record.revision).toBe(1);
		expect(imported.draft.audio.normalize).toBe(false);
		expect(imported.draft.audio.sources[0]).toMatchObject({
			durationSeconds: 0.5,
			sampleRate: 44100,
			channels: 2,
			bitDepth: 16
		});
		expect(imported.draft.audio.sources[0].filePath).not.toBe(f.wav);
		expect(imported.draft.tracks[0].splits).toEqual([]);
		expect(readFileSync(imported.draft.audio.sources[0].filePath)).toEqual(bytes);
		const replay = await f.service.importAudio({ ...meta, source: { sourcePath: f.wav } });
		expect(replay.record).toEqual(imported.record);
		expect(replay.replayed).toBe(true);
		await expect(
			f.service.importAudio({ ...meta, title: 'different', source: { sourcePath: f.wav } })
		).rejects.toMatchObject({ code: 'expected_project_revision_mismatch' });
		expect(f.store.getLatestSpec(meta.projectId)?.sha256).toBe(imported.record.sha256);
	});
	it('refuses outside-root and interrupted uploads before creating a project', async () => {
		const f = fixture();
		const outside = join(f.root, 'outside.wav');
		writeFileSync(outside, readFileSync(f.wav));
		await expect(
			f.service.importAudio({ ...meta, source: { sourcePath: outside } })
		).rejects.toMatchObject({ code: 'dj_mix_import_source_refused' });
		await expect(
			f.service.importAudio({
				...meta,
				source: {
					fileName: 'recording.wav',
					chunks: pieces(Buffer.from('cut')),
					advertisedByteLength: 999
				}
			})
		).rejects.toMatchObject({ code: 'dj_mix_import_size_invalid' });
		expect(f.store.getProject(meta.projectId)).toBeUndefined();
	});
	it('admits real images into a tenant bin, deduplicates and detects altered bytes', async () => {
		const f = fixture();
		const asset = await f.service.importAsset({ sourcePath: f.image });
		expect(asset).toMatchObject({ kind: 'image', width: 32, height: 18, label: 'seed.png' });
		const replay = await f.service.importAsset({
			fileName: 'seed.png',
			chunks: pieces(readFileSync(f.image))
		});
		expect(replay).toEqual(asset);
		expect(await f.service.listAssets()).toEqual([asset]);
		const other = createDjMixImportService({
			store: f.store,
			tenantRef: 'other',
			sourceRoots: [f.sources],
			artifactRoot: f.artifacts
		});
		expect(await other.listAssets()).toEqual([]);
		await expect(other.getAsset(asset.id)).rejects.toMatchObject({
			code: 'dj_mix_asset_not_found'
		});
		chmodSync(asset.filePath, 0o600);
		writeFileSync(asset.filePath, Buffer.alloc(asset.byteLength));
		await expect(f.service.verifyAsset(asset.id)).rejects.toMatchObject({
			code: 'dj_mix_asset_integrity_failed'
		});
	});
	it('rejects unsupported or disguised images and oversized input', async () => {
		const f = fixture();
		await expect(
			f.service.importAsset({ fileName: '../seed.png', chunks: pieces(readFileSync(f.image)) })
		).rejects.toMatchObject({ code: 'dj_mix_import_file_name_invalid' });
		await expect(
			f.service.importAsset({ fileName: 'seed.svg', chunks: pieces(Buffer.from('<svg/>')) })
		).rejects.toMatchObject({ code: 'dj_mix_asset_type_unsupported' });
		await expect(
			f.service.importAsset({ fileName: 'seed.png', chunks: pieces(Buffer.from('not an image')) })
		).rejects.toThrow();
		const tiny = createDjMixImportService({
			store: f.store,
			tenantRef: 'test',
			sourceRoots: [f.sources],
			artifactRoot: f.artifacts,
			maxBytes: 10
		});
		await expect(
			tiny.importAsset({ fileName: 'seed.png', chunks: pieces(readFileSync(f.image)) })
		).rejects.toMatchObject({ code: 'dj_mix_import_size_invalid' });
	});
});
