// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMediaStudioMcpApplication } from '../../mcp/media-studio';
import { createMediaStudioMcpServer } from '../../mcp/protocol';
import { createDjMixContinuityService } from '../../src/lib/server/dj-mix-continuity';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../../mcp/render-core';
import { DjMixDeliverableError } from '../../src/lib/dj-mix/deliverables';
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, writeFile, rm, readdir, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import { createDjMixImportService } from '../../src/lib/server/dj-mix-import';
import {
	createDjMixStillMotionService,
	djMixStillMotionRequestSchema
} from '../../src/lib/server/dj-mix-still-motion';
import { resolveDjMixProvenanceForExport } from '../../src/lib/server/dj-mix-provenance';
import type { ControlPlaneStore } from '../../src/lib/server/local-sqlite/contracts';
const ffmpeg = process.env.MEDIA_STUDIO_FFMPEG_PATH ?? 'ffmpeg';
const ffprobe = process.env.MEDIA_STUDIO_FFPROBE_PATH ?? 'ffprobe';
const available =
	spawnSync(ffmpeg, ['-version']).status === 0 && spawnSync(ffprobe, ['-version']).status === 0;
const roots: string[] = [];
afterEach(async () => {
	await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function fixture() {
	const root = await mkdtemp(join(tmpdir(), 'aimvs-still-motion-'));
	roots.push(root);
	const sourcePath = join(root, 'landscape.png');
	const pixels = Buffer.alloc(320 * 180 * 3);
	for (let y = 0; y < 180; y++)
		for (let x = 0; x < 320; x++) {
			const i = (y * 320 + x) * 3;
			pixels[i] = x % 256;
			pixels[i + 1] = y;
			pixels[i + 2] = 80;
		}
	await sharp(pixels, { raw: { width: 320, height: 180, channels: 3 } })
		.png()
		.toFile(sourcePath);
	const imports = createDjMixImportService({
		store: {} as ControlPlaneStore,
		tenantRef: 'test-motion',
		artifactRoot: root,
		sourceRoots: [root],
		ffmpegPath: ffmpeg,
		ffprobePath: ffprobe
	});
	const parent = await imports.importAsset({ sourcePath });
	const options = {
		tenantRef: 'test-motion',
		artifactRoot: root,
		sourceRoots: [root],
		ffmpegPath: ffmpeg,
		ffprobePath: ffprobe,
		verifyAsset: imports.verifyAsset,
		importAsset: imports.importAsset,
		recordEditorialMotionProvenance: imports.recordEditorialMotionProvenance,
		getProvenance: imports.getProvenance
	};
	const request = {
		assetId: parent.id,
		operationId: 'landscape-v1',
		frames: 48,
		fps: 24 as const,
		width: 160,
		height: 90,
		sourceAttribution: 'Original fixture image. Local editorial camera move.'
	};
	return {
		root,
		imports,
		parent,
		options,
		request,
		service: createDjMixStillMotionService(options)
	};
}
describe.skipIf(!available)('local editorial still motion', () => {
	it('creates a provenance-bound motion clip through the registered MCP tool', async () => {
		const f = await fixture();
		const sourceSha = 'a'.repeat(40);
		const application = createMediaStudioMcpApplication({
			store: {} as ControlPlaneStore,
			sourceSha,
			tenantRef: 'test-motion',
			artifactRoot: f.root,
			sourceRoots: [f.root],
			environment: { MEDIA_STUDIO_FFMPEG_PATH: ffmpeg, MEDIA_STUDIO_FFPROBE_PATH: ffprobe }
		});
		const server = createMediaStudioMcpServer({ application, sourceSha });
		const client = new Client({ name: 'still-motion-test', version: '1' });
		const [a, b] = InMemoryTransport.createLinkedPair();
		await Promise.all([server.connect(b), client.connect(a)]);
		try {
			const tools = await client.listTools();
			expect(tools.tools.map((tool) => tool.name)).toContain('media_dj_mix_still_motion_create');
			const result = await client.callTool({
				name: 'media_dj_mix_still_motion_create',
				arguments: f.request
			});
			expect(result.isError).not.toBe(true);
			const data = JSON.parse((result.content as Array<{ text: string }>)[0].text);
			expect(data).toMatchObject({
				ok: true,
				sourceSha,
				method: 'editorial-still-motion',
				frames: 48
			});
			expect(data.asset.provenanceRefs[0].kind).toBe('editorial-motion');
		} finally {
			await client.close();
			await server.close();
		}
	});
	it('exports motion, extracted-frame and motion lineage without dropping the parent', async () => {
		const f = await fixture();
		const first = await f.service.create(f.request);
		const extraction = await createDjMixContinuityService({
			verifyAsset: f.imports.verifyAsset,
			importAsset: f.imports.importAsset,
			recordFrameExtractionProvenance: f.imports.recordFrameExtractionProvenance,
			artifactRoot: f.root,
			sourceRoots: [f.root],
			ffmpegPath: ffmpeg,
			ffprobePath: ffprobe
		}).extract({ assetId: first.asset.id, frame: 'last', operationId: 'last-frame' });
		const second = await f.service.create({
			...f.request,
			assetId: extraction.asset.id,
			operationId: 'second-move'
		});
		const sidecar = await resolveDjMixProvenanceForExport(
			[{ id: 'region', sha256: second.asset.sha256, provenanceRefs: second.asset.provenanceRefs }],
			f.imports.getProvenance
		);
		expect(sidecar.records.map(({ record }) => record.kind).sort()).toEqual([
			'editorial-motion',
			'editorial-motion',
			'frame-extraction'
		]);
	});
	it('refuses a rewritten cache receipt that diverges from immutable motion provenance', async () => {
		const f = await fixture();
		await f.service.create(f.request);
		const receiptPath = join(
			f.root,
			'dj-mix-still-motion',
			createHash('sha256').update(canonicalJson('test-motion')).digest('hex'),
			(
				await readdir(
					join(
						f.root,
						'dj-mix-still-motion',
						createHash('sha256').update(canonicalJson('test-motion')).digest('hex')
					)
				)
			).find((file) => file.endsWith('.json'))!
		);
		const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
		receipt.result.frames = 72;
		receipt.resultSha256 = createHash('sha256').update(canonicalJson(receipt.result)).digest('hex');
		await writeFile(receiptPath, JSON.stringify(receipt));
		await expect(f.service.create(f.request)).rejects.toMatchObject({
			code: 'still_motion_receipt_changed'
		});
	});

	it('refuses recomputed-checksum replay metadata not bound to the immutable motion result', async () => {
		const f = await fixture(),
			first = await f.service.create(f.request);
		const folder = join(
			f.root,
			'dj-mix-still-motion',
			createHash('sha256').update(canonicalJson('test-motion')).digest('hex')
		);
		const receiptPath = join(
			folder,
			(await readdir(folder)).find((file) => file.endsWith('.json'))!
		);
		const original = await readFile(receiptPath, 'utf8');
		for (const patch of [
			{ width: 9999 },
			{ height: 1 },
			{ durationSeconds: 999 },
			{ method: 'generation' },
			{ parentAssetId: 'asset-' + 'f'.repeat(64) },
			{ ok: false },
			{ unexpected: 'untrusted return field' }
		]) {
			const receipt = JSON.parse(original);
			Object.assign(receipt.result, patch);
			receipt.resultSha256 = createHash('sha256')
				.update(canonicalJson(receipt.result))
				.digest('hex');
			await writeFile(receiptPath, JSON.stringify(receipt));
			await expect(f.service.create(f.request)).rejects.toMatchObject({
				code: 'still_motion_receipt_changed'
			});
		}
		await writeFile(receiptPath, original);
		expect(await f.service.create(f.request)).toEqual(first);
	});
	it('refuses missing, nonfinite or zero output duration before admission and releases the operation lock', async () => {
		const f = await fixture();
		for (const [index, duration] of [undefined, 'NaN', 'Infinity', '0'].entries()) {
			const probe = {
				streams: [
					{
						codec_type: 'video',
						nb_read_frames: '24',
						width: 160,
						height: 90,
						avg_frame_rate: '24/1',
						...(duration === undefined ? {} : { duration })
					}
				]
			};
			const probePath = join(f.root, 'probe-duration-' + index);
			await writeFile(probePath, "#!/bin/sh\nprintf '%s' '" + JSON.stringify(probe) + "'\n", {
				mode: 0o755
			});
			const service = createDjMixStillMotionService({ ...f.options, ffprobePath: probePath });
			await expect(
				service.create({ ...f.request, frames: 24, operationId: 'bad-duration-' + index })
			).rejects.toMatchObject({ code: 'still_motion_output_invalid' });
		}
		expect(await f.imports.listAssets()).toHaveLength(1);
		const folder = join(
			f.root,
			'dj-mix-still-motion',
			createHash('sha256').update(canonicalJson('test-motion')).digest('hex')
		);
		expect(
			(await readdir(folder)).filter((file) => file.endsWith('.lock') || file.endsWith('.json'))
		).toEqual([]);
	});

	it('renders exact silent frames, retains source attribution and exports parent-bound provenance', async () => {
		const f = await fixture();
		const result = await f.service.create(f.request);
		expect(result).toMatchObject({
			method: 'editorial-still-motion',
			frames: 48,
			fps: 24,
			durationSeconds: 2,
			parentSha256: f.parent.sha256
		});
		const probe = JSON.parse(
			spawnSync(
				ffprobe,
				['-v', 'error', '-count_frames', '-show_streams', '-of', 'json', result.asset.filePath],
				{ encoding: 'utf8' }
			).stdout
		);
		expect(probe.streams).toHaveLength(1);
		expect(probe.streams[0]).toMatchObject({
			nb_read_frames: '48',
			width: 160,
			height: 90,
			codec_name: 'h264'
		});
		const ref = result.asset.provenanceRefs![0];
		expect(ref.kind).toBe('editorial-motion');
		const { record } = await f.imports.getProvenance(ref.id);
		expect(record).toMatchObject({
			kind: 'editorial-motion',
			motion: {
				frames: 48,
				fps: 24,
				parentSha256: f.parent.sha256,
				sourceAttribution: f.request.sourceAttribution
			}
		});
		const sidecar = await resolveDjMixProvenanceForExport(
			[{ id: 'region', sha256: result.asset.sha256, provenanceRefs: result.asset.provenanceRefs }],
			f.imports.getProvenance
		);
		expect(sidecar.records).toHaveLength(1);
		const first = spawnSync(
			ffmpeg,
			[
				'-v',
				'error',
				'-i',
				result.asset.filePath,
				'-vf',
				'select=eq(n\\,0)',
				'-frames:v',
				'1',
				'-f',
				'rawvideo',
				'-pix_fmt',
				'rgb24',
				'-'
			],
			{ maxBuffer: 100000 }
		).stdout;
		const last = spawnSync(
			ffmpeg,
			[
				'-v',
				'error',
				'-i',
				result.asset.filePath,
				'-vf',
				'select=eq(n\\,47)',
				'-frames:v',
				'1',
				'-f',
				'rawvideo',
				'-pix_fmt',
				'rgb24',
				'-'
			],
			{ maxBuffer: 100000 }
		).stdout;
		expect(first.length).toBe(160 * 90 * 3);
		expect(first.equals(last)).toBe(false);
	});
	it('replays one operation and refuses changed settings', async () => {
		const f = await fixture();
		const first = await f.service.create(f.request);
		const second = await f.service.create(f.request);
		expect(second.asset.sha256).toBe(first.asset.sha256);
		await expect(f.service.create({ ...f.request, frames: 72 })).rejects.toMatchObject({
			code: 'still_motion_operation_conflict'
		});
	});
	it('fences concurrent submissions and clears its lock after completion', async () => {
		const f = await fixture();
		const results = await Promise.allSettled([
			f.service.create(f.request),
			f.service.create(f.request)
		]);
		expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
		expect(results.find((result) => result.status === 'rejected')).toMatchObject({
			reason: { code: 'still_motion_operation_busy' }
		});
		expect(
			(
				await readdir(
					join(
						f.root,
						'dj-mix-still-motion',
						createHash('sha256').update(canonicalJson('test-motion')).digest('hex')
					)
				)
			).some((file) => file.endsWith('.lock'))
		).toBe(false);
	});
	it('refuses source mutation and damaged output before cache reuse', async () => {
		const f = await fixture();
		const result = await f.service.create(f.request);
		await chmod(result.asset.filePath, 0o600);
		await writeFile(result.asset.filePath, Buffer.alloc(result.asset.byteLength));
		await expect(f.service.create(f.request)).rejects.toBeDefined();
		await chmod(f.parent.filePath, 0o600);
		await writeFile(f.parent.filePath, Buffer.alloc(f.parent.byteLength));
		await expect(
			f.service.create({ ...f.request, operationId: 'changed-source' })
		).rejects.toBeDefined();
	});
	it('cleans up after process failure and allows the same operation to be retried', async () => {
		const f = await fixture();
		const broken = createDjMixStillMotionService({ ...f.options, ffmpegPath: '/missing/ffmpeg' });
		await expect(broken.create(f.request)).rejects.toBeDefined();
		expect(
			(
				await readdir(
					join(
						f.root,
						'dj-mix-still-motion',
						createHash('sha256').update(canonicalJson('test-motion')).digest('hex')
					)
				)
			).some((file) => file.endsWith('.lock'))
		).toBe(false);
		const result = await f.service.create(f.request);
		expect(result.asset.kind).toBe('video');
	});
});

it('preserves named delivery idempotency conflicts across the MCP operation boundary', async () => {
	const store = {
		getProject() {
			throw new DjMixDeliverableError('Delivery immutable identity conflict.');
		}
	} as unknown as ControlPlaneStore;
	const app = createMediaStudioMcpApplication({
		store,
		sourceSha: 'a'.repeat(40),
		tenantRef: 'fixture-delivery',
		environment: {}
	});
	await expect(app.mediaDjMixDraftGet({ projectId: 'fixture-project' })).rejects.toMatchObject({
		code: 'dj_mix_delivery_idempotency_conflict'
	});
});

it('validates movement, raster and frame bounds before executing', () => {
	const request = {
		assetId: 'asset-' + 'a'.repeat(64),
		operationId: 'test',
		frames: 48,
		fps: 24,
		width: 160,
		height: 90,
		sourceAttribution: 'Original owned image'
	};
	expect(djMixStillMotionRequestSchema.safeParse(request).success).toBe(true);
	for (const extra of [
		{ width: 161 },
		{ frames: 3600, fps: 24 },
		{ movement: { endZoom: 2 } },
		{ sourceAttribution: '' },
		{ fps: 60 },
		{ movement: { startX: -1 } }
	])
		expect(djMixStillMotionRequestSchema.safeParse({ ...request, ...extra }).success).toBe(false);
});
