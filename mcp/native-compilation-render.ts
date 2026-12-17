// SPDX-License-Identifier: MIT
import { randomUUID } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { finalizeTimeoutMs } from '../src/lib/compilation/render-options.ts';
import { originOverlaySchema } from '../src/lib/media/compilation.ts';
import { stripOriginControlChars } from '../src/lib/origin-attribution.ts';
import { escapeFilterPath } from '../src/lib/server/quality/native-finishing.ts';
import { buildAudioBus } from './filter-graph.ts';
import {
	assertDimension,
	audioOutputArgs,
	canonicalJson,
	createClassifiedErrorFactory,
	deterministicThreadArgs,
	faststartOutputArgs,
	filterPath,
	runFfmpeg,
	safeInputPath,
	sha256File,
	videoEncoderArgs,
	verifyPersistedArtifact,
	writeArtifactEvidence
} from './render-core.ts';
import {
	MediaStudioMcpError,
	type MediaCompilationRenderArtifact,
	type MediaCompilationRenderPlan,
	type MediaCompilationRenderPort
} from './media-studio.ts';

export interface NativeCompilationRenderOptions {
	artifactRoot: string;
	sourceRoots: readonly string[];
	ffmpegPath?: string;
	fontFile?: string;
	width?: number;
	height?: number;
	frameRate?: number;
	timeoutMs?: number;
}

/**
 * The wall-clock budget for one render. An explicit `timeoutMs` always wins;
 * otherwise the budget tracks the plan so a shared long-lived port (MCP) gets a
 * proportional timeout per plan instead of one fixed ceiling for every render.
 */
export function renderTimeoutMs(
	options: Pick<NativeCompilationRenderOptions, 'timeoutMs'>,
	plan: Pick<MediaCompilationRenderPlan, 'totalDurationSeconds'>
): number {
	return options.timeoutMs ?? finalizeTimeoutMs(plan.totalDurationSeconds);
}

const makeError = createClassifiedErrorFactory(MediaStudioMcpError);

const SOURCE_CODES = {
	missing: 'compilation_source_missing',
	outside: 'compilation_source_outside_root'
} as const;

/**
 * A configured intake root is a boundary, not a promise that the directory
 * exists. `resolveMediaRoots` deliberately keeps an absent default such as
 * `showrunner-uploads` in the list so a later intake lands inside the boundary;
 * canonicalising it must not turn that into a hard ENOENT at construction.
 */
function canonicalizeRoot(root: string): string {
	const absolute = resolve(root);
	try {
		return realpathSync(absolute);
	} catch {
		return absolute;
	}
}

/**
 * The loudness stage is one expression so the tested filter and the rendered
 * filter cannot drift. `targetLufs` keeps precedence; the true peak defaults to
 * -2 dBTP when the plan carries none (the prior broadcast mastering target).
 */
export function loudnormFilter(
	plan: Pick<MediaCompilationRenderPlan, 'targetLufs' | 'truePeakDbtp' | 'targetStandard'>
): string {
	const targetI = plan.targetLufs ?? (plan.targetStandard === 'broadcast-tv' ? -23 : -14);
	const truePeak = plan.truePeakDbtp ?? -2;
	return `loudnorm=I=${targetI}:TP=${truePeak}:LRA=7`;
}

const ARTIFACT_CODES = {
	incomplete: 'compilation_artifact_incomplete',
	digestMismatch: 'compilation_artifact_digest_mismatch'
} as const;

export function createNativeCompilationRenderPort(
	options: NativeCompilationRenderOptions
): MediaCompilationRenderPort {
	const artifactRoot = resolve(options.artifactRoot);
	const sourceRoots = options.sourceRoots.map(canonicalizeRoot);
	if (sourceRoots.length === 0) throw new Error('compilation_source_roots_required');
	const ffmpegPath = options.ffmpegPath ?? 'ffmpeg';
	const width = assertDimension(options.width ?? 1920, 'compilation_width');
	const height = assertDimension(options.height ?? 1080, 'compilation_height');
	const frameRate = options.frameRate ?? 30;
	if (!Number.isSafeInteger(frameRate) || frameRate < 1 || frameRate > 120) {
		throw new Error('compilation_frame_rate_must_be_between_1_and_120');
	}
	mkdirSync(artifactRoot, { recursive: true, mode: 0o700 });

	return {
		async render(plan: MediaCompilationRenderPlan): Promise<MediaCompilationRenderArtifact> {
			if (!/^media-compilation-[a-f0-9]{32}$/u.test(plan.compilationId)) {
				throw new MediaStudioMcpError('invalid_request', 'Invalid compilation identity');
			}
			if (plan.segments.length === 0) {
				throw new MediaStudioMcpError('invalid_request', 'Compilation has no segments');
			}
			if (
				plan.truePeakDbtp !== undefined &&
				(!Number.isFinite(plan.truePeakDbtp) || plan.truePeakDbtp < -6 || plan.truePeakDbtp > 0)
			) {
				throw new MediaStudioMcpError(
					'invalid_request',
					'truePeakDbtp must be between -6 and 0 dBTP'
				);
			}
			// A lone plan dimension is ambiguous: it is neither a full override
			// nor an aspect-ratio derivation, so it silently loses the other axis.
			// Refuse it before any filesystem work rather than guessing.
			const planHasWidth = plan.width !== undefined;
			const planHasHeight = plan.height !== undefined;
			if (planHasWidth !== planHasHeight) {
				throw new MediaStudioMcpError(
					'invalid_request',
					'Compilation width and height must be provided together'
				);
			}
			let renderWidth = width;
			let renderHeight = height;
			if (plan.width !== undefined && plan.height !== undefined) {
				renderWidth = assertDimension(plan.width, 'compilation_width');
				renderHeight = assertDimension(plan.height, 'compilation_height');
			} else if (plan.aspectRatio === '9:16') {
				renderWidth = width < height ? width : 1080;
				renderHeight = height > width ? height : 1920;
			} else if (plan.aspectRatio === '1:1') {
				renderWidth = width === height ? width : 1080;
				renderHeight = renderWidth;
			}
			const requestJson = canonicalJson(plan);
			const destination = join(artifactRoot, 'compilations', plan.compilationId);
			const outputPath = join(destination, 'output.mp4');
			const manifestPath = join(destination, 'render-plan.json');
			if (existsSync(destination)) {
				if (!existsSync(outputPath) || !existsSync(manifestPath)) {
					throw new MediaStudioMcpError(
						'compilation_artifact_incomplete',
						`Existing compilation is incomplete: ${plan.compilationId}`
					);
				}
				if (readFileSync(manifestPath, 'utf8') !== requestJson) {
					throw new MediaStudioMcpError(
						'idempotency_conflict',
						'The compilation identity is already bound to a different render plan'
					);
				}
				return await verifyPersistedArtifact({
					destination,
					outputPath,
					identifier: plan.compilationId,
					artifactUri: `media-studio://compilations/${plan.compilationId}/output.mp4`,
					makeError,
					codes: ARTIFACT_CODES,
					label: 'compilation'
				});
			}

			const inputs = plan.segments.map((segment) =>
				safeInputPath(segment.filePath, sourceRoots, makeError, SOURCE_CODES)
			);
			let stationBugInputIdx: number | null = null;
			if (plan.stationBug?.filePath) {
				stationBugInputIdx = inputs.length;
				inputs.push(safeInputPath(plan.stationBug.filePath, sourceRoots, makeError, SOURCE_CODES));
			}

			interface ResolvedAudioTrackInput {
				id: string;
				inputIdx: number;
				role: string;
				volume?: number;
				duckMusic?: boolean;
			}
			const audioTrackInputs: ResolvedAudioTrackInput[] = [];
			if (plan.audioTracks && plan.audioTracks.length > 0) {
				for (const track of plan.audioTracks) {
					// A muted draft track is custody intent, never a silent mix.
					if ((track as { muted?: boolean }).muted === true) continue;
					const inputIdx = inputs.length;
					inputs.push(safeInputPath(track.filePath, sourceRoots, makeError, SOURCE_CODES));
					audioTrackInputs.push({
						id: track.id,
						inputIdx,
						role: track.role,
						volume: track.volume,
						duckMusic: track.duckMusic
					});
				}
			}

			const work = `${destination}.work-${process.pid}-${randomUUID()}`;
			mkdirSync(work, { recursive: true, mode: 0o700 });
			try {
				const args: string[] = ['-nostdin', '-hide_banner', '-loglevel', 'error'];
				for (const input of inputs) args.push('-i', input);

				const reframeMode =
					plan.reframeMode ??
					(plan.aspectRatio === '9:16' || plan.aspectRatio === '1:1' ? 'center-crop' : 'fit-pad');

				const transitionDurations: number[] = [];
				for (let index = 1; index < plan.segments.length; index += 1) {
					const transition = plan.segments[index - 1].transitionToNext;
					if (!transition) throw new Error('compilation_transition_plan_missing');
					transitionDurations.push(transition.durationSeconds);
				}

				const filters: string[] = [];
				for (const segment of plan.segments) {
					const videoInput = `[${segment.index}:v]`;
					const normalizedVideo = `v${segment.index}`;
					const scaleFilter =
						reframeMode === 'center-crop'
							? `scale=${renderWidth}:${renderHeight}:force_original_aspect_ratio=increase,crop=${renderWidth}:${renderHeight}`
							: `scale=${renderWidth}:${renderHeight}:force_original_aspect_ratio=decrease,pad=${renderWidth}:${renderHeight}:(ow-iw)/2:(oh-ih)/2:black`;

					const base = [
						`trim=duration=${segment.durationSeconds}`,
						'setpts=PTS-STARTPTS',
						`fps=${frameRate}`,
						scaleFilter,
						'setsar=1',
						'format=yuv420p'
					];
					const requireFontFile = () => {
						if (!options.fontFile) {
							throw new MediaStudioMcpError(
								'compilation_label_font_required',
								'A configured font file is required for compilation labels'
							);
						}
						return safeInputPath(
							options.fontFile,
							[realpathSync(dirname(options.fontFile))],
							makeError,
							SOURCE_CODES
						);
					};
					if (segment.label) {
						const fontFile = requireFontFile();
						const labelPath = join(work, `label-${segment.index}.txt`);
						const cleanHeadline = stripOriginControlChars(segment.label.headline);
						const cleanByline = segment.label.byline
							? stripOriginControlChars(segment.label.byline)
							: '';
						writeFileSync(
							labelPath,
							`${cleanHeadline}${cleanByline ? `\n${cleanByline}` : ''}`,
							{ encoding: 'utf8', mode: 0o600 }
						);
						let posExpr = 'x=96:y=h-text_h-96';
						if (segment.label.position === 'center') {
							posExpr = 'x=(w-text_w)/2:y=h-text_h-96';
						} else if (segment.label.position === 'bottom-right') {
							posExpr = 'x=w-text_w-96:y=h-text_h-96';
						} else if (segment.label.position === 'top-left') {
							posExpr = 'x=96:y=96';
						}
						base.push(
							`drawtext=fontfile='${filterPath(fontFile)}':expansion=none:textfile='${filterPath(labelPath)}':fontcolor=white:fontsize=52:line_spacing=14:box=1:boxcolor=#0f172a@0.80:boxborderw=24:${posExpr}`
						);
						if (segment.label.isPremiere) {
							const premierePath = join(work, `premiere-${segment.index}.txt`);
							writeFileSync(premierePath, 'WORLD PREMIERE', { encoding: 'utf8', mode: 0o600 });
							base.push(
								`drawtext=fontfile='${filterPath(fontFile)}':expansion=none:textfile='${filterPath(premierePath)}':fontcolor=#fbbf24:fontsize=32:box=1:boxcolor=#0f172a@0.85:boxborderw=16:x=96:y=96`
							);
						}
					}
					if (segment.originOverlay) {
						const parsedOriginOverlay = originOverlaySchema.safeParse(segment.originOverlay);
						if (!parsedOriginOverlay.success) {
							throw new MediaStudioMcpError(
								'invalid_request',
								`Invalid originOverlay on segment ${segment.index}`
							);
						}
						const fontFile = requireFontFile();
						const originPath = join(work, `origin-credit-${segment.index}.txt`);
						const cleanHeadline = stripOriginControlChars(parsedOriginOverlay.data.headline);
						const cleanByline = stripOriginControlChars(parsedOriginOverlay.data.byline);
						const cleanLicenseLine = stripOriginControlChars(
							parsedOriginOverlay.data.licenseLine
						);
						writeFileSync(
							originPath,
							`${cleanHeadline}\n${cleanByline}\n${cleanLicenseLine}`,
							{ encoding: 'utf8', mode: 0o600 }
						);
						const { box, intervals } = parsedOriginOverlay.data;
						let prevEnd = -1;
						for (const iv of intervals) {
							if (iv.endSeconds > segment.durationSeconds || iv.startSeconds < prevEnd) {
								throw new MediaStudioMcpError(
									'invalid_request',
									`Invalid originOverlay interval bounds on segment ${segment.index}`
								);
							}
							prevEnd = iv.endSeconds;
						}
						const safeLeft = Math.max(0, Math.round(renderWidth * box.x));
						const safeBottom = Math.max(
							0,
							Math.round(renderHeight * (1 - (box.y + box.height)))
						);
						const boxBorder = Math.max(6, Math.round(renderHeight * 0.016));
						const fontSize = Math.max(12, Math.round(renderHeight * 0.03));
						const lineSpacing = Math.max(4, Math.round(renderHeight * 0.008));
						const enableExpr = intervals
							.map((iv) => `between(t,${iv.startSeconds},${iv.endSeconds})`)
							.join('+');
						base.push(
							`drawtext=fontfile=${escapeFilterPath(fontFile)}:expansion=none:textfile=${escapeFilterPath(originPath)}:fontcolor=white:fontsize=${fontSize}:line_spacing=${lineSpacing}:box=1:boxcolor=#0f172a@0.84:boxborderw=${boxBorder}:x=${safeLeft + boxBorder}:y=h-text_h-${safeBottom + boxBorder}:enable='${enableExpr}'`
						);
					}
					filters.push(`${videoInput}${base.join(',')}[${normalizedVideo}]`);
				}

				const audioBus = buildAudioBus({
					sources: plan.segments.map((segment) => ({
						inputIndex: segment.index,
						durationSeconds: segment.durationSeconds
					})),
					joinMode: plan.segments.length > 1 ? 'acrossfade' : 'concat',
					crossfadeSeconds: plan.transitionDurationSeconds,
					crossfades: transitionDurations
				});
				filters.push(...audioBus.filters);

				let video = 'v0';
				let audio = audioBus.outLabel;
				let compositeDuration = plan.segments[0].durationSeconds;
				for (let index = 1; index < plan.segments.length; index += 1) {
					const transition = plan.segments[index - 1].transitionToNext;
					if (!transition) throw new Error('compilation_transition_plan_missing');
					const nextVideo = `vx${index}`;
					const offset = Math.max(0, compositeDuration - transition.durationSeconds);
					filters.push(
						`[${video}][v${index}]xfade=transition=${transition.type}:duration=${transition.durationSeconds}:offset=${offset.toFixed(3)}[${nextVideo}]`
					);
					video = nextVideo;
					compositeDuration += plan.segments[index].durationSeconds - transition.durationSeconds;
				}

				if (stationBugInputIdx !== null && plan.stationBug) {
					const bugPos = plan.stationBug.position ?? 'top-right';
					let overlayExpr = 'x=W-w-64:y=48';
					if (bugPos === 'top-left') overlayExpr = 'x=64:y=48';
					else if (bugPos === 'bottom-right') overlayExpr = 'x=W-w-64:y=H-h-48';
					else if (bugPos === 'bottom-left') overlayExpr = 'x=64:y=H-h-48';
					const bugHeight = plan.stationBug.height ?? 70;
					filters.push(`[${stationBugInputIdx}:v]scale=-1:${bugHeight}[sbug]`);
					filters.push(`[${video}][sbug]overlay=${overlayExpr}[vbug]`);
					video = 'vbug';
				}

				if (audioTrackInputs.length > 0) {
					let currentAudio = audio;
					let trackCounter = 0;
					for (const track of audioTrackInputs) {
						const trackNormalized = `at_${track.id.replace(/[^a-zA-Z0-9_]/g, '_')}`;
						filters.push(
							`[${track.inputIdx}:a]atrim=duration=${compositeDuration.toFixed(3)},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[${trackNormalized}]`
						);
						if (track.duckMusic) {
							const ducked = `aduck_${trackCounter}`;
							const mixed = `amix_${trackCounter}`;
							const sc = `${trackNormalized}_sc`;
							const mixIn = `${trackNormalized}_mix`;
							filters.push(`[${trackNormalized}]asplit=2[${sc}][${mixIn}]`);
							filters.push(
								`[${currentAudio}][${sc}]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=300[${ducked}]`
							);
							filters.push(`[${ducked}][${mixIn}]amix=inputs=2:weights=1 1[${mixed}]`);
							currentAudio = mixed;
							trackCounter += 1;
						} else {
							const mixed = `amix_${trackCounter}`;
							const vol = track.volume ?? 1;
							filters.push(
								`[${currentAudio}][${trackNormalized}]amix=inputs=2:weights=1 ${vol}[${mixed}]`
							);
							currentAudio = mixed;
							trackCounter += 1;
						}
					}
					audio = currentAudio;
				}

				if (plan.loudnessNormalize) {
					filters.push(
						`[${audio}]${loudnormFilter(plan)},aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[aloud]`
					);
					audio = 'aloud';
				}

				const encoder = plan.encoder ?? 'software-h264';
				const workOutput = join(work, 'output.mp4');
				args.push(
					'-filter_complex',
					filters.join(';'),
					'-map',
					`[${video}]`,
					'-map',
					`[${audio}]`,
					...videoEncoderArgs(encoder),
					...audioOutputArgs(),
					'-c:a',
					'aac',
					'-b:a',
					'192k',
					...faststartOutputArgs(),
					...deterministicThreadArgs(),
					'-y',
					workOutput
				);
				await runFfmpeg(ffmpegPath, args, renderTimeoutMs(options, plan), {
					makeError,
					rendererName: 'Native renderer',
					startCode: 'compilation_renderer_unavailable',
					failureCode: 'compilation_render_failed',
					labelFilterCode: 'compilation_label_filter_unavailable',
					labelFilterMessage:
						'This FFmpeg runtime does not include the drawtext filter required for labels'
				});
				const stats = statSync(workOutput);
				if (!stats.isFile() || stats.size === 0) {
					throw new MediaStudioMcpError(
						'compilation_artifact_empty',
						'Native renderer produced no artifact'
					);
				}
				writeFileSync(join(work, 'render-plan.json'), requestJson, {
					encoding: 'utf8',
					mode: 0o600
				});
				// Bind the promoted bytes to their digest in a dedicated evidence
				// file so every replay can prove the artifact is the promoted one.
				// The digest deliberately never rides render-plan.json: that file is
				// compared byte-for-byte to the request for idempotency.
				writeArtifactEvidence(work, {
					byteLength: stats.size,
					sha256: await sha256File(workOutput)
				});
				mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
				try {
					renameSync(work, destination);
				} catch (error) {
					const code = (error as NodeJS.ErrnoException).code;
					if (code !== 'EEXIST' && code !== 'ENOTEMPTY') throw error;
					if (
						!existsSync(outputPath) ||
						!existsSync(manifestPath) ||
						readFileSync(manifestPath, 'utf8') !== requestJson
					) {
						throw new MediaStudioMcpError(
							'idempotency_conflict',
							'A concurrent render bound the compilation identity to different evidence'
						);
					}
				}
				return await verifyPersistedArtifact({
					destination,
					outputPath,
					identifier: plan.compilationId,
					artifactUri: `media-studio://compilations/${plan.compilationId}/output.mp4`,
					makeError,
					codes: ARTIFACT_CODES,
					label: 'compilation'
				});
			} finally {
				rmSync(work, { recursive: true, force: true });
			}
		}
	};
}
