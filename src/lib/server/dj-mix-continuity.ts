// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile, stat, rename, unlink, open } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { checkContainment } from './media-boundary.ts';
import {
	DjMixImportError,
	type DjMixImportedAsset,
	type DjMixImportSource
} from './dj-mix-import.ts';
import type { FrameExtractionProvenanceInput } from '../dj-mix/provenance.ts';
import { comfyHash } from './dj-mix-comfy-registry.ts';
export const djMixContinuityRequestSchema = z
	.object({
		assetId: z.string().regex(/^asset-[a-f0-9]{64}$/),
		frame: z.union([z.literal('last'), z.number().int().min(0).max(14400)]),
		operationId: z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/)
	})
	.strict();
export type DjMixContinuityRequest = z.infer<typeof djMixContinuityRequestSchema>;
interface Options {
	verifyAsset(id: string): Promise<DjMixImportedAsset>;
	importAsset(source: DjMixImportSource): Promise<DjMixImportedAsset>;
	recordFrameExtractionProvenance(
		input: FrameExtractionProvenanceInput
	): Promise<DjMixImportedAsset>;
	sourceRoots: readonly string[];
	artifactRoot: string;
	ffmpegPath?: string;
	ffprobePath?: string;
	timeoutMs?: number;
}
export interface DjMixContinuityResult {
	ok: true;
	asset: DjMixImportedAsset;
	parentAssetId: string;
	parentSha256: string;
	frameIndex: number;
	timeSeconds: number;
	fps?: number;
	operationDigest: string;
}
function fail(code: string, message: string, status = 400): never {
	throw new DjMixImportError(code, message, status);
}
async function hashFile(path: string) {
	const hash = createHash('sha256');
	for await (const bytes of createReadStream(path)) hash.update(bytes);
	return hash.digest('hex');
}
function execute(
	command: string,
	args: string[],
	maxBytes: number,
	timeoutMs: number
): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
		const parts: Buffer[] = [];
		let total = 0,
			done = false;
		const finish = (error?: Error) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			if (error) {
				child.kill('SIGKILL');
				reject(error);
			} else resolve(Buffer.concat(parts));
		};
		const timer = setTimeout(() => finish(new Error('continuity_process_timeout')), timeoutMs);
		child.stdout.on('data', (bytes: Buffer) => {
			total += bytes.length;
			if (total > maxBytes) finish(new Error('continuity_process_output_limit'));
			else parts.push(bytes);
		});
		child.stderr.resume();
		child.on('error', () => finish(new Error('continuity_process_unavailable')));
		child.on('close', (code) =>
			finish(code === 0 ? undefined : new Error('continuity_process_failed'))
		);
	});
}
export function createDjMixContinuityService(options: Options) {
	const timeout = options.timeoutMs ?? 60000;
	if (!Number.isFinite(timeout) || timeout < 1 || timeout > 120000)
		fail('continuity_timeout_invalid', 'Choose a bounded extraction timeout.');
	const root = join(options.artifactRoot, 'dj-mix-continuity');
	return {
		async extract(value: unknown): Promise<DjMixContinuityResult> {
			const parsed = djMixContinuityRequestSchema.safeParse(value);
			if (!parsed.success)
				fail(
					'continuity_request_invalid',
					'Choose an admitted video, decoded frame and stable operation ID.'
				);
			const input = parsed.data,
				parent = await options.verifyAsset(input.assetId);
			if (parent.kind !== 'video')
				fail('continuity_source_invalid', 'A clean admitted video is required.');
			const custody = checkContainment(parent.filePath, [
				...options.sourceRoots,
				options.artifactRoot
			]);
			if (!custody.allowed || (await hashFile(custody.canonical)) !== parent.sha256)
				fail('continuity_source_changed', 'Video custody or source bytes changed.', 409);
			await mkdir(root, { recursive: true, mode: 0o700 });
			const id = createHash('sha256').update(input.operationId).digest('hex'),
				dest = join(root, id + '.json'),
				lockPath = dest + '.lock';
			let lock;
			try {
				lock = await open(lockPath, 'wx', 0o600);
			} catch {
				fail(
					'continuity_operation_busy',
					'This extraction is active or requires crash reconciliation.',
					409
				);
			}
			let temp: string | undefined;
			try {
				const requestDigest = comfyHash({
					assetId: input.assetId,
					parentSha256: parent.sha256,
					frame: input.frame
				});
				try {
					const saved = JSON.parse(await readFile(dest, 'utf8'));
					if (saved.requestDigest !== requestDigest)
						fail(
							'continuity_operation_conflict',
							'Operation ID belongs to another source or frame.',
							409
						);
					if (
						!saved.result ||
						comfyHash(saved.result) !== saved.resultSha256 ||
						saved.result.parentAssetId !== parent.id ||
						saved.result.parentSha256 !== parent.sha256 ||
						!Number.isSafeInteger(saved.result.frameIndex) ||
						!Number.isFinite(saved.result.timeSeconds) ||
						(input.frame !== 'last' && saved.result.frameIndex !== input.frame)
					)
						fail('continuity_receipt_changed', 'The extraction receipt changed.', 409);
					const asset = await options.verifyAsset(saved.result.asset.id);
					if (asset.sha256 !== saved.result.asset.sha256)
						fail('continuity_output_changed', 'Extracted frame bytes changed.', 409);
					return { ...saved.result, asset };
				} catch (error) {
					if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT'))
						throw error;
				}
				const probe = JSON.parse(
					(
						await execute(
							options.ffprobePath ?? 'ffprobe',
							[
								'-v',
								'error',
								'-select_streams',
								'v:0',
								'-show_frames',
								'-show_entries',
								'frame=best_effort_timestamp_time:stream=duration,avg_frame_rate,width,height:format=duration',
								'-of',
								'json',
								custody.canonical
							],
							8 * 1024 * 1024,
							timeout
						)
					).toString()
				);
				const stream = probe.streams?.[0],
					duration = Number(stream?.duration ?? probe.format?.duration);
				const times = (probe.frames ?? []).map((f: { best_effort_timestamp_time?: string }) =>
					Number(f.best_effort_timestamp_time)
				);
				if (
					!Number.isFinite(duration) ||
					duration <= 0 ||
					duration > 120 ||
					!stream ||
					stream.width > 4096 ||
					stream.height > 4096 ||
					!times.length ||
					times.length > 14401 ||
					times.some(
						(t: number, i: number) =>
							!Number.isFinite(t) || t < 0 || t > duration + 0.1 || (i > 0 && t < times[i - 1])
					)
				)
					fail(
						'continuity_probe_invalid',
						'Use a finite video up to 120 seconds and 4096 pixels per side.'
					);
				const [a, b] = String(stream.avg_frame_rate).split('/').map(Number);
				const fps = a / b;
				if (!Number.isFinite(fps) || fps <= 0 || fps > 120)
					fail('continuity_probe_invalid', 'Video frame rate is unsupported.');
				const frameIndex = input.frame === 'last' ? times.length - 1 : input.frame;
				if (frameIndex >= times.length)
					fail('continuity_frame_out_of_range', 'The decoded frame does not exist.');
				const timeSeconds = times[frameIndex];
				const toolVersion = (
					await execute(options.ffmpegPath ?? 'ffmpeg', ['-version'], 65536, timeout)
				)
					.toString()
					.split('\n')[0];
				const operationDigest = comfyHash({
					engine: 'aimvs-clean-frame/v1',
					parentAssetId: parent.id,
					parentSha256: parent.sha256,
					frameIndex,
					timeSeconds,
					toolVersion
				});
				temp = join(root, '.' + id + '.' + randomUUID() + '.png');
				await execute(
					options.ffmpegPath ?? 'ffmpeg',
					[
						'-y',
						'-v',
						'error',
						'-i',
						custody.canonical,
						'-vf',
						`select=eq(n\\,${frameIndex})`,
						'-frames:v',
						'1',
						'-an',
						'-map_metadata',
						'-1',
						temp
					],
					1024,
					timeout
				);
				const size = (await stat(temp)).size;
				if (size < 1 || size > 20 * 1024 * 1024)
					fail('continuity_output_invalid', 'Extracted frame exceeds the supported size.');
				if ((await hashFile(custody.canonical)) !== parent.sha256)
					fail('continuity_source_changed', 'Video bytes changed during extraction.', 409);
				// Stream the owned temporary PNG into normal custody; never expose an arbitrary filesystem input API.
				const admitted = await options.importAsset({
					fileName: 'clean-frame-' + operationDigest + '.png',
					chunks: createReadStream(temp)
				});
				const asset = await options.recordFrameExtractionProvenance({
					assetId: admitted.id,
					parentAssetId: parent.id,
					parentSha256: parent.sha256,
					frameIndex,
					timeSeconds,
					fps,
					operationDigest,
					toolVersion
				});
				const result: DjMixContinuityResult = {
					ok: true,
					asset,
					parentAssetId: parent.id,
					parentSha256: parent.sha256,
					frameIndex,
					timeSeconds,
					fps,
					operationDigest
				};
				const receipt = dest + '.' + randomUUID() + '.tmp';
				await writeFile(
					receipt,
					JSON.stringify({ requestDigest, result, resultSha256: comfyHash(result) }),
					{
						mode: 0o600
					}
				);
				await rename(receipt, dest);
				return result;
			} finally {
				if (temp) await unlink(temp).catch(() => {});
				await lock.close();
				await unlink(lockPath);
			}
		}
	};
}
