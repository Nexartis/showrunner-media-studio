// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { canonicalJson, runFfmpeg, safeInputPath, sha256File } from '../../../mcp/render-core.ts';
import {
	editorialMotionSettingsSchema,
	type AssetProvenanceRecord,
	type EditorialMotionProvenanceInput
} from '../dj-mix/provenance.ts';
import {
	DjMixImportError,
	type DjMixImportedAsset,
	type DjMixImportSource
} from './dj-mix-import.ts';
const exec = promisify(execFile);
export const djMixStillMotionRequestSchema = editorialMotionSettingsSchema
	.extend({
		assetId: z.string().regex(/^asset-[a-f0-9]{64}$/),
		operationId: z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/)
	})
	.strict()
	.refine((value) => value.frames / value.fps <= 120, 'Motion is limited to 120 seconds');
export type DjMixStillMotionRequest = z.infer<typeof djMixStillMotionRequestSchema>;
interface Options {
	tenantRef: string;
	getProvenance(id: string): Promise<{ record: AssetProvenanceRecord }>;
	verifyAsset(id: string): Promise<DjMixImportedAsset>;
	importAsset(source: DjMixImportSource): Promise<DjMixImportedAsset>;
	recordEditorialMotionProvenance(
		input: EditorialMotionProvenanceInput
	): Promise<DjMixImportedAsset>;
	artifactRoot: string;
	ffmpegPath?: string;
	ffprobePath?: string;
	timeoutMs?: number;
}
const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');
const fail = (code: string, message: string) => new DjMixImportError(code, message, 409);
export function stillMotionFilter(input: DjMixStillMotionRequest): string {
	const movement = input.movement;
	const progress = `on/${input.frames - 1}`;
	const travel = (start: number, end: number) => `(${start}+(${end - start})*${progress})`;
	return [
		`scale=${input.width}:${input.height}:force_original_aspect_ratio=increase`,
		`crop=${input.width}:${input.height}`,
		`scale=${input.width * 2}:${input.height * 2}`,
		`zoompan=z='${travel(movement.startZoom, movement.endZoom)}':x='(iw-iw/zoom)*${travel(movement.startX, movement.endX)}':y='(ih-ih/zoom)*${travel(movement.startY, movement.endY)}':d=${input.frames}:s=${input.width}x${input.height}:fps=${input.fps}`,
		'format=yuv420p',
		'setsar=1'
	].join(',');
}
function canonicalMotionResult(
	asset: DjMixImportedAsset,
	parent: DjMixImportedAsset,
	input: DjMixStillMotionRequest,
	operationDigest: string
) {
	return {
		ok: true as const,
		asset,
		method: 'editorial-still-motion' as const,
		parentAssetId: parent.id,
		parentSha256: parent.sha256,
		frames: input.frames,
		fps: input.fps,
		durationSeconds: input.frames / input.fps,
		width: input.width,
		height: input.height,
		operationDigest
	};
}
/** Creates an editorial camera move over one admitted still using local FFmpeg. */
export function createDjMixStillMotionService(options: Options) {
	const timeout = options.timeoutMs ?? 300000;
	if (!Number.isFinite(timeout) || timeout < 1 || timeout > 900000)
		throw fail('still_motion_timeout_invalid', 'Choose a processing timeout up to 15 minutes.');
	if (!options.tenantRef.trim())
		throw fail('still_motion_tenant_required', 'A process-bound tenant is required.');
	const root = join(options.artifactRoot, 'dj-mix-still-motion', digest(options.tenantRef));
	return {
		async create(value: unknown) {
			const parsed = djMixStillMotionRequestSchema.safeParse(value);
			if (!parsed.success)
				throw fail(
					'still_motion_request_invalid',
					'Choose an admitted image, exact frame count, supported raster and source attribution.'
				);
			const input = parsed.data;
			const parent = await options.verifyAsset(input.assetId);
			if (parent.kind !== 'image')
				throw fail('still_motion_source_invalid', 'Choose an admitted still image.');
			const sourcePath = safeInputPath(
				parent.filePath,
				[await realpath(options.artifactRoot)],
				fail,
				{ missing: 'still_motion_source_missing', outside: 'still_motion_source_outside' }
			);
			if ((await sha256File(sourcePath)) !== parent.sha256)
				throw fail('still_motion_source_changed', 'The admitted image bytes changed.');
			const requestDigest = digest({
				...input,
				operationId: undefined,
				parentSha256: parent.sha256
			});
			await mkdir(root, { recursive: true, mode: 0o700 });
			const receiptPath = join(root, digest(input.operationId) + '.json');
			const lockPath = receiptPath + '.lock';
			let lock;
			try {
				lock = await open(lockPath, 'wx', 0o600);
			} catch {
				throw fail(
					'still_motion_operation_busy',
					'This operation is active or requires crash reconciliation.'
				);
			}
			let temporary: string | undefined;
			let pendingReceipt: string | undefined;
			try {
				let saved;
				try {
					saved = JSON.parse(await readFile(receiptPath, 'utf8'));
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
				}
				if (saved) {
					if (saved.requestDigest !== requestDigest)
						throw fail(
							'still_motion_operation_conflict',
							'This operation ID belongs to another request.'
						);
					if (!saved.result || saved.resultSha256 !== digest(saved.result))
						throw fail('still_motion_receipt_changed', 'The saved motion receipt changed.');
					const asset = await options.verifyAsset(saved.result.asset.id);
					if (
						asset.sha256 !== saved.result.asset.sha256 ||
						asset.kind !== 'video' ||
						asset.width !== input.width ||
						asset.height !== input.height ||
						!Number.isFinite(asset.sourceDurationSeconds) ||
						Math.abs(Number(asset.sourceDurationSeconds) - input.frames / input.fps) >
							1 / input.fps ||
						(await sha256File(asset.filePath)) !== asset.sha256
					)
						throw fail('still_motion_output_changed', 'The saved motion bytes changed.');
					const expectedMotion = {
						frames: input.frames,
						fps: input.fps,
						width: input.width,
						height: input.height,
						movement: input.movement,
						sourceAttribution: input.sourceAttribution,
						parentAssetId: parent.id,
						parentSha256: parent.sha256
					};
					const proofs = await Promise.all(
						(asset.provenanceRefs ?? [])
							.filter((ref) => ref.kind === 'editorial-motion')
							.map((ref) => options.getProvenance(ref.id))
					);
					const matches = proofs.find(({ record }) => {
						if (record.kind !== 'editorial-motion') return false;
						const { operationDigest, toolVersion } = record.motion;
						const motion = {
							...record.motion,
							parentProvenanceRefs: undefined,
							operationDigest: undefined,
							toolVersion: undefined
						};
						const expectedOperationDigest = digest({
							engine: 'aimvs-editorial-still-motion/v1',
							requestDigest,
							filter: stillMotionFilter(input),
							toolVersion,
							codec: 'libx264',
							crf: 18,
							pixelFormat: 'yuv420p'
						});
						return (
							digest(motion) === digest(expectedMotion) &&
							operationDigest === expectedOperationDigest &&
							operationDigest === saved.result.operationDigest
						);
					});
					if (!matches || matches.record.kind !== 'editorial-motion')
						throw fail(
							'still_motion_receipt_changed',
							'The motion receipt does not match its immutable provenance.'
						);
					const canonical = canonicalMotionResult(
						asset,
						parent,
						input,
						matches.record.motion.operationDigest
					);
					if (
						digest({ ...saved.result, asset: undefined }) !==
						digest({ ...canonical, asset: undefined })
					)
						throw fail(
							'still_motion_receipt_changed',
							'The cached return metadata differs from its immutable motion context.'
						);
					return canonical;
				}
				const { stdout } = await exec(options.ffmpegPath ?? 'ffmpeg', ['-version'], {
					timeout,
					maxBuffer: 65536
				});
				const toolVersion = stdout.split('\n')[0];
				const filter = stillMotionFilter(input);
				const operationDigest = digest({
					engine: 'aimvs-editorial-still-motion/v1',
					requestDigest,
					filter,
					toolVersion,
					codec: 'libx264',
					crf: 18,
					pixelFormat: 'yuv420p'
				});
				temporary = join(root, '.' + randomUUID() + '.mp4');
				await runFfmpeg(
					options.ffmpegPath ?? 'ffmpeg',
					[
						'-hide_banner',
						'-nostdin',
						'-y',
						'-i',
						sourcePath,
						'-vf',
						filter,
						'-frames:v',
						String(input.frames),
						'-an',
						'-map_metadata',
						'-1',
						'-c:v',
						'libx264',
						'-preset',
						'medium',
						'-crf',
						'18',
						'-pix_fmt',
						'yuv420p',
						'-movflags',
						'+faststart',
						temporary
					],
					timeout,
					{
						makeError: fail,
						rendererName: 'Editorial still motion',
						startCode: 'still_motion_process_unavailable',
						failureCode: 'still_motion_process_failed',
						timeoutCode: 'still_motion_process_timeout'
					}
				);
				const probe = JSON.parse(
					(
						await exec(
							options.ffprobePath ?? 'ffprobe',
							[
								'-v',
								'error',
								'-count_frames',
								'-show_streams',
								'-show_format',
								'-of',
								'json',
								temporary
							],
							{ timeout, maxBuffer: 65536 }
						)
					).stdout
				);
				const video = probe.streams?.find(
					(stream: { codec_type: string }) => stream.codec_type === 'video'
				);
				const [numerator, denominator] = String(video?.avg_frame_rate).split('/').map(Number);
				const duration = Number(video?.duration);
				if (
					!video ||
					Number(video.nb_read_frames) !== input.frames ||
					video.width !== input.width ||
					video.height !== input.height ||
					numerator / denominator !== input.fps ||
					probe.streams.some((stream: { codec_type: string }) => stream.codec_type === 'audio') ||
					!Number.isFinite(duration) ||
					duration <= 0 ||
					Math.abs(duration - input.frames / input.fps) > 1 / input.fps
				)
					throw fail(
						'still_motion_output_invalid',
						'Rendered frame count, duration or format differs from the request.'
					);
				if ((await sha256File(sourcePath)) !== parent.sha256)
					throw fail('still_motion_source_changed', 'Image bytes changed during rendering.');
				const admitted = await options.importAsset({
					fileName: 'editorial-motion-' + operationDigest + '.mp4',
					chunks: createReadStream(temporary)
				});
				const asset = await options.recordEditorialMotionProvenance({
					assetId: admitted.id,
					parentAssetId: parent.id,
					parentSha256: parent.sha256,
					frames: input.frames,
					fps: input.fps,
					width: input.width,
					height: input.height,
					movement: input.movement,
					sourceAttribution: input.sourceAttribution,
					operationDigest,
					toolVersion
				});
				const result = canonicalMotionResult(asset, parent, input, operationDigest);
				pendingReceipt = receiptPath + '.' + randomUUID() + '.tmp';
				await writeFile(
					pendingReceipt,
					JSON.stringify({ requestDigest, result, resultSha256: digest(result) }),
					{ mode: 0o600 }
				);
				await rename(pendingReceipt, receiptPath);
				return result;
			} finally {
				if (temporary) await unlink(temporary).catch(() => {});
				if (pendingReceipt) await unlink(pendingReceipt).catch(() => {});
				await lock.close();
				await unlink(lockPath);
			}
		}
	};
}
