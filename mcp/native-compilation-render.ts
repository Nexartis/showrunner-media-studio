import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
	createReadStream,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { finalizeTimeoutMs } from '../src/lib/compilation/render-options.ts';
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

function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== 'object') return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
	return `{${Object.entries(value as Record<string, unknown>)
		.filter(([, child]) => child !== undefined)
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`)
		.join(',')}}`;
}

async function sha256File(path: string): Promise<string> {
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(path)) hash.update(chunk);
	return hash.digest('hex');
}

function isInside(root: string, candidate: string): boolean {
	const child = relative(root, candidate);
	return child === '' || (!child.startsWith('..') && !isAbsolute(child));
}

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

function safeInputPath(path: string, sourceRoots: readonly string[]): string {
	const absolute = resolve(path);
	if (!existsSync(absolute) || !lstatSync(absolute).isFile()) {
		throw new MediaStudioMcpError('compilation_source_missing', `Source is not a file: ${path}`);
	}
	const canonical = realpathSync(absolute);
	if (!sourceRoots.some((root) => isInside(root, canonical))) {
		throw new MediaStudioMcpError(
			'compilation_source_outside_root',
			`Source is outside configured intake roots: ${path}`
		);
	}
	return canonical;
}

function filterPath(path: string): string {
	return path.replaceAll('\\', '\\\\').replaceAll(':', '\\:').replaceAll("'", "\\'");
}

function runFfmpeg(command: string, args: readonly string[], timeoutMs: number): Promise<void> {
	return new Promise((resolvePromise, reject) => {
		const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] });
		let stderr = '';
		const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
		child.stderr.on('data', (chunk: Buffer) => {
			stderr = `${stderr}${chunk.toString()}`.slice(-16_384);
		});
		child.once('error', (error) => {
			clearTimeout(timer);
			reject(
				new MediaStudioMcpError(
					'compilation_renderer_unavailable',
					`Native renderer could not start: ${error.message}`,
					true
				)
			);
		});
		child.once('exit', (code, signal) => {
			clearTimeout(timer);
			if (code === 0) resolvePromise();
			else {
				if (stderr.includes("No such filter: 'drawtext'")) {
					reject(
						new MediaStudioMcpError(
							'compilation_label_filter_unavailable',
							'This FFmpeg runtime does not include the drawtext filter required for labels'
						)
					);
					return;
				}
				reject(
					new MediaStudioMcpError(
						'compilation_render_failed',
						`Native renderer failed (${signal ?? code ?? 'unknown'}): ${stderr || 'no diagnostic'}`,
						true
					)
				);
			}
		});
	});
}

function assertDimension(value: number, name: string): number {
	if (!Number.isSafeInteger(value) || value < 64 || value > 7680 || value % 2 !== 0) {
		throw new Error(`${name}_must_be_an_even_integer_between_64_and_7680`);
	}
	return value;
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

interface PersistedArtifactEvidence {
	sha256: string;
	byteLength: number;
}

function parseArtifactEvidence(
	raw: string,
	compilationId: string
): Partial<PersistedArtifactEvidence> | null {
	try {
		return JSON.parse(raw) as Partial<PersistedArtifactEvidence> | null;
	} catch {
		throw new MediaStudioMcpError(
			'compilation_artifact_incomplete',
			`Artifact evidence is unreadable: ${compilationId}`
		);
	}
}

/**
 * Proof-of-promotion read. A replay must return the digest that was bound to
 * the promoted artifact, never a freshly computed one: recompute the digest of
 * the bytes on disk and refuse when they no longer match the persisted
 * evidence. A missing or malformed evidence file means the artifact set is
 * incomplete; a digest, byteLength, or non-empty mismatch means the bytes were
 * tampered with or truncated.
 */
async function verifyPersistedArtifact(
	destination: string,
	outputPath: string,
	compilationId: string
): Promise<MediaCompilationRenderArtifact> {
	const evidencePath = join(destination, 'artifact-evidence.json');
	if (!existsSync(evidencePath)) {
		throw new MediaStudioMcpError(
			'compilation_artifact_incomplete',
			`Existing compilation has no artifact evidence: ${compilationId}`
		);
	}
	const evidence = parseArtifactEvidence(readFileSync(evidencePath, 'utf8'), compilationId);
	if (
		evidence === null ||
		typeof evidence !== 'object' ||
		typeof evidence.sha256 !== 'string' ||
		!/^[a-f0-9]{64}$/u.test(evidence.sha256) ||
		typeof evidence.byteLength !== 'number' ||
		!Number.isSafeInteger(evidence.byteLength) ||
		evidence.byteLength <= 0
	) {
		throw new MediaStudioMcpError(
			'compilation_artifact_incomplete',
			`Artifact evidence is malformed: ${compilationId}`
		);
	}
	const bytes = statSync(outputPath).size;
	if (bytes === 0) {
		throw new MediaStudioMcpError(
			'compilation_artifact_digest_mismatch',
			`Compilation artifact is empty: ${compilationId}`
		);
	}
	const sha256 = await sha256File(outputPath);
	if (sha256 !== evidence.sha256 || bytes !== evidence.byteLength) {
		throw new MediaStudioMcpError(
			'compilation_artifact_digest_mismatch',
			`Compilation artifact does not match its promoted digest evidence: ${compilationId}`
		);
	}
	return {
		artifactUri: `media-studio://compilations/${compilationId}/output.mp4`,
		byteLength: evidence.byteLength,
		sha256: evidence.sha256
	};
}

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
				return await verifyPersistedArtifact(destination, outputPath, plan.compilationId);
			}

			const inputs = plan.segments.map((segment) => safeInputPath(segment.filePath, sourceRoots));
			let stationBugInputIdx: number | null = null;
			if (plan.stationBug?.filePath) {
				stationBugInputIdx = inputs.length;
				inputs.push(safeInputPath(plan.stationBug.filePath, sourceRoots));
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
					inputs.push(safeInputPath(track.filePath, sourceRoots));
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
					if (segment.label) {
						if (!options.fontFile) {
							throw new MediaStudioMcpError(
								'compilation_label_font_required',
								'A configured font file is required for compilation labels'
							);
						}
						const fontFile = safeInputPath(options.fontFile, [
							realpathSync(dirname(options.fontFile))
						]);
						const labelPath = join(work, `label-${segment.index}.txt`);
						writeFileSync(
							labelPath,
							`${segment.label.headline}${segment.label.byline ? `\n${segment.label.byline}` : ''}`,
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
							`drawtext=fontfile='${filterPath(fontFile)}':textfile='${filterPath(labelPath)}':fontcolor=white:fontsize=52:line_spacing=14:box=1:boxcolor=#0f172a@0.80:boxborderw=24:${posExpr}`
						);
						if (segment.label.isPremiere) {
							const premierePath = join(work, `premiere-${segment.index}.txt`);
							writeFileSync(premierePath, 'WORLD PREMIERE', { encoding: 'utf8', mode: 0o600 });
							base.push(
								`drawtext=fontfile='${filterPath(fontFile)}':textfile='${filterPath(premierePath)}':fontcolor=#fbbf24:fontsize=32:box=1:boxcolor=#0f172a@0.85:boxborderw=16:x=96:y=96`
							);
						}
					}
					filters.push(`${videoInput}${base.join(',')}[${normalizedVideo}]`);
					filters.push(
						`[${segment.index}:a]atrim=duration=${segment.durationSeconds},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a${segment.index}]`
					);
				}

				let video = 'v0';
				let audio = 'a0';
				let compositeDuration = plan.segments[0].durationSeconds;
				for (let index = 1; index < plan.segments.length; index += 1) {
					const transition = plan.segments[index - 1].transitionToNext;
					if (!transition) throw new Error('compilation_transition_plan_missing');
					const nextVideo = `vx${index}`;
					const nextAudio = `ax${index}`;
					const offset = Math.max(0, compositeDuration - transition.durationSeconds);
					filters.push(
						`[${video}][v${index}]xfade=transition=${transition.type}:duration=${transition.durationSeconds}:offset=${offset.toFixed(3)}[${nextVideo}]`
					);
					filters.push(
						`[${audio}][a${index}]acrossfade=d=${transition.durationSeconds}:c1=tri:c2=tri[${nextAudio}]`
					);
					video = nextVideo;
					audio = nextAudio;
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
							filters.push(
								`[${ducked}][${mixIn}]amix=inputs=2:weights=1 1[${mixed}]`
							);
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
					filters.push(`[${audio}]${loudnormFilter(plan)}[aloud]`);
					audio = 'aloud';
				}

				const encoder = plan.encoder ?? 'software-h264';
				let vcodecArgs: string[];
				if (encoder === 'mac-hardware-h264' && process.platform === 'darwin') {
					vcodecArgs = ['-c:v', 'h264_videotoolbox', '-b:v', '14M'];
				} else if (encoder === 'prores') {
					vcodecArgs =
						process.platform === 'darwin'
							? ['-c:v', 'prores_videotoolbox', '-profile:v', '3']
							: ['-c:v', 'prores_aw', '-profile:v', '3'];
				} else {
					vcodecArgs = ['-c:v', 'libx264', '-preset', 'medium', '-crf', '18'];
				}

				const workOutput = join(work, 'output.mp4');
				args.push(
					'-filter_complex',
					filters.join(';'),
					'-map',
					`[${video}]`,
					'-map',
					`[${audio}]`,
					...vcodecArgs,
					'-c:a',
					'aac',
					'-b:a',
					'192k',
					'-movflags',
					'+faststart',
					'-threads',
					'1',
					'-y',
					workOutput
				);
				await runFfmpeg(ffmpegPath, args, renderTimeoutMs(options, plan));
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
				writeFileSync(
					join(work, 'artifact-evidence.json'),
					canonicalJson({ byteLength: stats.size, sha256: await sha256File(workOutput) }),
					{ encoding: 'utf8', mode: 0o600 }
				);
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
				return await verifyPersistedArtifact(destination, outputPath, plan.compilationId);
			} finally {
				rmSync(work, { recursive: true, force: true });
			}
		}
	};
}
