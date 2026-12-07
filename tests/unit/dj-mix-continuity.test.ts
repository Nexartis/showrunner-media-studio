// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { describe, it, expect } from 'vitest';
import { createDjMixContinuityService } from '../../src/lib/server/dj-mix-continuity.ts';
import type { DjMixImportedAsset, DjMixImportSource } from '../../src/lib/server/dj-mix-import.ts';
import type { FrameExtractionProvenanceInput } from '../../src/lib/dj-mix/provenance.ts';
const ffmpeg = process.env.MEDIA_STUDIO_FFMPEG_PATH ?? 'ffmpeg',
	ffprobe = process.env.MEDIA_STUDIO_FFPROBE_PATH ?? 'ffprobe';
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
async function fixture() {
	const root = await mkdtemp(join(tmpdir(), 'aimvs-continuity-'));
	const source = join(root, 'source.mp4');
	const p = spawnSync(ffmpeg, [
		'-y',
		'-v',
		'error',
		'-f',
		'lavfi',
		'-i',
		'testsrc2=size=160x96:rate=24:duration=1',
		'-c:v',
		'libx264',
		'-pix_fmt',
		'yuv420p',
		source
	]);
	if (p.status !== 0) throw Error(p.stderr.toString());
	const bytes = await readFile(source),
		sha256 = hash(bytes);
	const parent: DjMixImportedAsset = {
		id: 'asset-' + sha256,
		kind: 'video',
		filePath: source,
		sha256,
		byteLength: bytes.length,
		label: 'source',
		width: 160,
		height: 96,
		sourceDurationSeconds: 1
	};
	const assets = new Map([[parent.id, parent]]),
		records: FrameExtractionProvenanceInput[] = [];
	const options = {
		artifactRoot: root,
		sourceRoots: [root],
		ffmpegPath: ffmpeg,
		ffprobePath: ffprobe,
		verifyAsset: async (id: string) => {
			const a = assets.get(id);
			if (!a) throw Error('missing');
			if (hash(await readFile(a.filePath)) !== a.sha256) throw Error('changed');
			return a;
		},
		importAsset: async (input: DjMixImportSource) => {
			if (!('chunks' in input)) throw Error('must stream');
			const bs: Buffer[] = [];
			for await (const b of input.chunks) bs.push(Buffer.from(b));
			const data = Buffer.concat(bs),
				sha256 = hash(data),
				filePath = join(root, sha256 + '.png');
			await writeFile(filePath, data);
			const asset: DjMixImportedAsset = {
				id: 'asset-' + sha256,
				filePath,
				sha256,
				byteLength: data.length,
				kind: 'image',
				label: 'frame',
				width: 160,
				height: 96
			};
			assets.set(asset.id, asset);
			return asset;
		},
		recordFrameExtractionProvenance: async (input: FrameExtractionProvenanceInput) => {
			records.push(input);
			return assets.get(input.assetId)!;
		}
	};
	return { root, parent, options, records };
}
describe('clean continuity frame custody', () => {
	it('extracts actual last decoded frame and PTS, persists provenance and replays exactly once', async () => {
		const f = await fixture();
		try {
			const svc = createDjMixContinuityService(f.options),
				input = { assetId: f.parent.id, frame: 'last', operationId: 'last-v1' };
			const a = await svc.extract(input),
				b = await svc.extract(input);
			expect(a).toEqual(b);
			expect(a.frameIndex).toBe(23);
			expect(a.timeSeconds).toBeCloseTo(23 / 24, 5);
			expect(a.fps).toBe(24);
			expect(a.asset.kind).toBe('image');
			expect(f.records).toHaveLength(1);
			expect(f.records[0]).toMatchObject({
				parentSha256: f.parent.sha256,
				frameIndex: 23,
				timeSeconds: a.timeSeconds
			});
			const raw = spawnSync(ffmpeg, [
				'-v',
				'error',
				'-i',
				f.parent.filePath,
				'-vf',
				'select=eq(n\\,23)',
				'-frames:v',
				'1',
				'-f',
				'image2pipe',
				'-vcodec',
				'png',
				'-'
			]);
			expect(hash(raw.stdout)).toBe(a.asset.sha256);
			await expect(svc.extract({ ...input, frame: 0 })).rejects.toThrow('Operation ID');
		} finally {
			await rm(f.root, { recursive: true, force: true });
		}
	});
	it('rejects wrong kind, out-of-range/invalid/nonfinite frame and source escapes', async () => {
		const f = await fixture();
		try {
			const svc = createDjMixContinuityService(f.options);
			for (const frame of [-1, NaN, Infinity, 1.2, 24])
				await expect(
					svc.extract({
						assetId: f.parent.id,
						frame,
						operationId: 'invalid-' + String(frame)
					})
				).rejects.toThrow();
			await expect(
				createDjMixContinuityService({
					...f.options,
					verifyAsset: async () => ({ ...f.parent, kind: 'image' })
				}).extract({ assetId: f.parent.id, frame: 0, operationId: 'kind' })
			).rejects.toThrow('admitted video');
			await expect(
				createDjMixContinuityService({
					...f.options,
					sourceRoots: [],
					artifactRoot: join(f.root, 'other')
				}).extract({ assetId: f.parent.id, frame: 0, operationId: 'escape' })
			).rejects.toThrow('custody');
		} finally {
			await rm(f.root, { recursive: true, force: true });
		}
	});
	it('fails a changed source instead of silently returning cached frame', async () => {
		const f = await fixture();
		try {
			const svc = createDjMixContinuityService(f.options),
				input = { assetId: f.parent.id, frame: 0, operationId: 'first' };
			await svc.extract(input);
			await writeFile(f.parent.filePath, 'changed');
			await expect(svc.extract(input)).rejects.toThrow('changed');
		} finally {
			await rm(f.root, { recursive: true, force: true });
		}
	});
});
