// SPDX-License-Identifier: MIT
import { spawn, spawnSync } from 'node:child_process';
import { resolveDjMixProvenanceForExport } from '../src/lib/server/dj-mix-provenance.ts';
import type { AssetProvenanceRef, AssetProvenanceRecord } from '../src/lib/dj-mix/provenance.ts';
import { createHash, randomUUID } from 'node:crypto';
import {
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
import { dirname, join, resolve } from 'node:path';

import { compileOverlayStages } from '../src/lib/server/quality/native-finishing.ts';
import type { DjMixRenderPlan } from '../src/lib/dj-mix/render-plan.ts';
import { transitionTiming } from '../src/lib/dj-mix/transition-timing.ts';
import { renderDjMixEncodedAssembly } from './dj-mix-encoded-assembly.ts';
import {
	chunkSegmentArgs,
	discardChunkState,
	finalizeChunkedRender,
	prepareChunkedRender
} from './dj-mix-render-chunks.ts';
import { audioEncoderArgs, buildAudioBus } from './filter-graph.ts';
import {
	djMixProductionSchema,
	productionIssues,
	productionProgramSeconds
} from '../src/lib/dj-mix/production.ts';
import {
	productionAudioGraph,
	productionVideoGraph,
	productionTextOverlays,
	productionCaptionsAss
} from './dj-mix-production-graph.ts';
import { canonicalJson, isInside, sha256File, filterPath } from './render-core.ts';
import { readAudioAnalysis } from '../src/lib/server/audio-analysis/service.ts';
import {
	reactiveOpacityEnvelope,
	REACTIVE_OVERLAY_COLOR
} from '../src/lib/dj-mix/audio-features.ts';

export interface NativeDjMixRenderOptions {
	artifactRoot: string;
	sourceRoots: readonly string[];
	ffmpegPath?: string;
	ffprobePath?: string;
	fontFile?: string;
	timeoutMs?: number;
	durationLimitSeconds?: number;
	/** Split the encode into resumable segments of this many seconds. */
	chunkSeconds?: number;
	readProvenance?: (
		id: string
	) => Promise<{ ref: AssetProvenanceRef; record: AssetProvenanceRecord }>;
}

export interface DjMixRenderArtifact {
	artifactUri: string;
	outputPath: string;
	planPath: string;
	provenancePath?: string;
	byteLength: number;
	sha256: string;
	durationSeconds: number;
	width?: number;
	height?: number;
	audioSampleRate?: number;
}

export class DjMixRenderError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly retryable = false
	) {
		super(message);
		this.name = 'DjMixRenderError';
	}
}

const MIX_ID_PATTERN = /^[a-z0-9][a-z0-9-]{2,80}$/u;

interface PersistedArtifactEvidence {
	requestSha256: string;
	provenanceSha256?: string;
	byteLength: number;
	sha256: string;
	durationSeconds: number;
	width: number;
	height: number;
	audioSampleRate: number;
}
function probeRenderedOutput(
	path: string,
	ffprobePath: string,
	plan: DjMixRenderPlan,
	expectedDuration: number
) {
	const result = spawnSync(
		ffprobePath,
		['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path],
		{ encoding: 'utf8', timeout: 30_000, maxBuffer: 2 * 1024 * 1024 }
	);
	if (result.status !== 0)
		throw new DjMixRenderError(
			'dj_mix_render_probe_failed',
			result.stderr || 'Output probe failed'
		);
	const probe = JSON.parse(result.stdout);
	const video = probe.streams?.find(
		(stream: { codec_type: string }) => stream.codec_type === 'video'
	);
	const audio = probe.streams?.find(
		(stream: { codec_type: string }) => stream.codec_type === 'audio'
	);
	const durationSeconds = Number(probe.format?.duration);
	const audioDurationSeconds = Number(audio?.duration);
	const videoDurationSeconds = Number(video?.duration);
	if (
		video?.pix_fmt !== 'yuv420p' ||
		video?.color_range !== 'tv' ||
		video?.color_space !== 'bt709' ||
		video?.color_transfer !== 'bt709' ||
		video?.color_primaries !== 'bt709'
	)
		throw new DjMixRenderError(
			'dj_mix_render_color_mismatch',
			'Output must be limited-range BT.709 SDR with explicit color primaries and transfer'
		);
	if (
		!Number.isFinite(durationSeconds) ||
		durationSeconds <= 0 ||
		Math.abs(durationSeconds - expectedDuration) > Math.max(0.15, 2 / plan.video.fps) ||
		!Number.isFinite(videoDurationSeconds) ||
		Math.abs(videoDurationSeconds - expectedDuration) > 1 / plan.video.fps + 0.000001 ||
		!Number.isFinite(audioDurationSeconds) ||
		Math.abs(audioDurationSeconds - expectedDuration) > 0.05 ||
		video?.width !== plan.video.width ||
		video?.height !== plan.video.height ||
		Number(audio?.sample_rate) !== 48000 ||
		Number(audio?.channels) !== 2
	) {
		throw new DjMixRenderError(
			'dj_mix_render_output_mismatch',
			'Output duration, raster or audio streams differ from the requested render'
		);
	}
	return {
		durationSeconds,
		width: Number(video.width),
		height: Number(video.height),
		audioSampleRate: Number(audio.sample_rate)
	};
}
async function verifyInput(
	path: string,
	expectedSha256: string,
	byteLength?: number
): Promise<void> {
	if (
		(await sha256File(path)) !== expectedSha256 ||
		(byteLength !== undefined && statSync(path).size !== byteLength)
	)
		throw new DjMixRenderError(
			'dj_mix_render_source_hash_mismatch',
			'Source bytes no longer match the admitted media'
		);
}

function safeSourcePath(path: string, sourceRoots: readonly string[], label = 'Source'): string {
	const absolute = resolve(path);
	let stats;
	try {
		stats = lstatSync(absolute);
	} catch {
		throw new DjMixRenderError(
			'dj_mix_render_source_missing',
			`${label} is not a readable file: ${path}`
		);
	}
	if (!stats.isFile() || stats.isSymbolicLink()) {
		throw new DjMixRenderError(
			'dj_mix_render_source_missing',
			`${label} is not a regular non-symlink file: ${path}`
		);
	}
	const canonical = realpathSync(absolute);
	if (!sourceRoots.some((root) => isInside(root, canonical))) {
		throw new DjMixRenderError(
			'dj_mix_render_source_outside_roots',
			`${label} is outside configured intake roots: ${path}`
		);
	}
	return canonical;
}

function resolveFont(fontFile: string | undefined): string {
	if (!fontFile) {
		throw new DjMixRenderError(
			'dj_mix_render_font_required',
			'A configured font file is required for DJ mix overlays'
		);
	}
	const absolute = resolve(fontFile);
	if (!existsSync(absolute) || !statSync(absolute).isFile()) {
		throw new DjMixRenderError(
			'dj_mix_render_font_required',
			`Configured font file does not exist: ${fontFile}`
		);
	}
	return realpathSync(absolute);
}

function isImagePath(path: string): boolean {
	return /\.(png|jpe?g|webp|gif)$/iu.test(path);
}

function formatSeconds(value: number): string {
	const fixed = value.toFixed(3).replace(/0+$/u, '').replace(/\.$/u, '');
	return fixed === '' ? '0' : fixed;
}

function escapeChapterValue(value: string): string {
	return value
		.replaceAll('\\', '\\\\')
		.replaceAll('=', '\\=')
		.replaceAll(';', '\\;')
		.replaceAll('#', '\\#')
		.replaceAll('\r\n', '\\\n')
		.replaceAll('\r', '\\\n')
		.replaceAll('\n', '\\\n');
}

function runFfmpeg(command: string, args: readonly string[], timeoutMs: number): Promise<void> {
	return new Promise((resolvePromise, reject) => {
		let settled = false;
		const settle = (error?: DjMixRenderError) => {
			if (settled) return;
			settled = true;
			if (error) reject(error);
			else resolvePromise();
		};
		const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] });
		let stderr = '';
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill('SIGKILL');
		}, timeoutMs);
		child.stderr.on('data', (chunk: Buffer) => {
			stderr = `${stderr}${chunk.toString()}`.slice(-16_384);
		});
		child.once('error', (error) => {
			clearTimeout(timer);
			settle(
				new DjMixRenderError(
					'dj_mix_render_ffmpeg_failed',
					`Native DJ mix renderer could not start: ${error.message}`,
					true
				)
			);
		});
		child.once('exit', (code, signal) => {
			clearTimeout(timer);
			if (code === 0) {
				settle();
				return;
			}
			const reason = timedOut
				? `timed out after ${String(timeoutMs)}ms`
				: String(signal ?? code ?? 'unknown');
			settle(
				new DjMixRenderError(
					'dj_mix_render_ffmpeg_failed',
					`Native DJ mix renderer failed (${reason}): ${stderr || 'no diagnostic'}`,
					true
				)
			);
		});
	});
}

function renderedDuration(plan: DjMixRenderPlan, durationLimitSeconds?: number): number {
	if (durationLimitSeconds === undefined) return plan.durationSeconds;
	if (!Number.isFinite(durationLimitSeconds) || durationLimitSeconds <= 0) {
		throw new DjMixRenderError(
			'dj_mix_render_duration_limit_invalid',
			`Duration limit must be a positive number (received ${String(durationLimitSeconds)})`
		);
	}
	return Math.min(plan.durationSeconds, durationLimitSeconds);
}

/** Keep sources that can contribute before a bounded proof ends, including incoming overlaps. */
export function proofVisualWindow(
	plan: DjMixRenderPlan,
	duration: number,
	production = plan.production
) {
	if (duration >= plan.durationSeconds)
		return {
			regions: plan.video.visualRegions,
			clips:
				production?.videoLayers.filter((layer) => layer.enabled).flatMap((layer) => layer.clips) ??
				[]
		};
	const recordingEnd = duration - (production?.program.prerollSeconds ?? 0);
	return {
		regions: plan.video.visualRegions.filter((region, index) => {
			// A preroll proof still needs the first recording region to construct the padded base.
			if (index === 0) return true;
			const previous = plan.video.visualRegions[index - 1].transitionToNext;
			const firstVisible =
				previous && previous.type !== 'none'
					? transitionTiming(
							region.startSeconds,
							previous.durationSeconds,
							previous.align,
							plan.video.fps
						).startSeconds
					: region.startSeconds;
			return firstVisible < recordingEnd;
		}),
		clips:
			production?.videoLayers
				.filter((layer) => layer.enabled)
				.flatMap((layer) =>
					layer.clips.filter(
						(clip) => productionProgramSeconds(production, clip.startSeconds, clip.clock) < duration
					)
				) ?? []
	};
}

function parseArtifactEvidence(raw: string): PersistedArtifactEvidence {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new DjMixRenderError(
			'dj_mix_render_idempotency_conflict',
			'Artifact evidence is unreadable'
		);
	}
	if (
		parsed === null ||
		typeof parsed !== 'object' ||
		typeof (parsed as PersistedArtifactEvidence).sha256 !== 'string' ||
		!/^[a-f0-9]{64}$/u.test((parsed as PersistedArtifactEvidence).sha256) ||
		typeof (parsed as PersistedArtifactEvidence).byteLength !== 'number' ||
		!Number.isSafeInteger((parsed as PersistedArtifactEvidence).byteLength) ||
		(parsed as PersistedArtifactEvidence).byteLength <= 0
	) {
		throw new DjMixRenderError(
			'dj_mix_render_idempotency_conflict',
			'Artifact evidence is malformed'
		);
	}
	if (
		!Number.isFinite((parsed as PersistedArtifactEvidence).durationSeconds) ||
		(parsed as PersistedArtifactEvidence).durationSeconds <= 0
	)
		throw new DjMixRenderError(
			'dj_mix_render_idempotency_conflict',
			'Artifact has no measured duration evidence'
		);
	return parsed as PersistedArtifactEvidence;
}

/**
 * Proof-of-promotion read. A replay must return the digest bound to the
 * promoted artifact, never a freshly computed one: recompute the bytes on disk
 * and refuse when they no longer match the persisted evidence.
 */
async function verifyPersistedArtifact(
	destination: string,
	outputPath: string,
	plan: DjMixRenderPlan,
	requestSha256: string,
	provenanceJson?: string
): Promise<DjMixRenderArtifact> {
	const evidencePath = join(destination, 'artifact-evidence.json');
	if (!existsSync(evidencePath)) {
		throw new DjMixRenderError(
			'dj_mix_render_idempotency_conflict',
			`Existing DJ mix has no artifact evidence: ${plan.mixId}`
		);
	}
	const evidence = parseArtifactEvidence(readFileSync(evidencePath, 'utf8'));
	let provenancePath: string | undefined;
	if (provenanceJson !== undefined) {
		provenancePath = join(destination, 'generation-provenance.json');
		if (
			!existsSync(provenancePath) ||
			!lstatSync(provenancePath).isFile() ||
			lstatSync(provenancePath).isSymbolicLink() ||
			readFileSync(provenancePath, 'utf8') !== provenanceJson ||
			evidence.provenanceSha256 !== createHash('sha256').update(provenanceJson).digest('hex')
		)
			throw new DjMixRenderError(
				'dj_mix_render_provenance_changed',
				'Export provenance is missing or differs from its immutable context.'
			);
	}

	const stats = statSync(outputPath);
	if (!stats.isFile() || stats.size === 0) {
		throw new DjMixRenderError(
			'dj_mix_render_artifact_empty',
			`Persisted DJ mix artifact is empty: ${plan.mixId}`
		);
	}
	const sha256 = await sha256File(outputPath);
	if (evidence.requestSha256 !== requestSha256 || sha256 !== evidence.sha256 || stats.size !== evidence.byteLength) {
		throw new DjMixRenderError(
			'dj_mix_render_idempotency_conflict',
			`Persisted DJ mix artifact does not match its digest evidence: ${plan.mixId}`
		);
	}
	return {
		artifactUri: `media-studio://dj-mixes/${destination.split(/[\\/]/).at(-1)}/output.mp4`,
		outputPath,
		planPath: join(destination, 'render-plan.json'),
		...(provenancePath ? { provenancePath } : {}),
		byteLength: evidence.byteLength,
		sha256: evidence.sha256,
		width: evidence.width,
		height: evidence.height,
		audioSampleRate: evidence.audioSampleRate,
		durationSeconds: evidence.durationSeconds
	};
}

export async function renderNativeDjMix(
	plan: DjMixRenderPlan,
	options: NativeDjMixRenderOptions
): Promise<DjMixRenderArtifact> {
	if (typeof plan.mixId !== 'string' || !MIX_ID_PATTERN.test(plan.mixId)) {
		throw new DjMixRenderError(
			'dj_mix_render_mix_id_invalid',
			`Mix id must match ${MIX_ID_PATTERN.source}: ${String(plan.mixId)}`
		);
	}
	if (plan.encodedAssembly)
		return renderDjMixEncodedAssembly(
			plan,
			plan.encodedAssembly,
			options,
			(code, message, retryable) => new DjMixRenderError(code, message, retryable)
		);
	const artifactRoot = resolve(options.artifactRoot);
	const ffmpegPath = options.ffmpegPath ?? 'ffmpeg';
	// Long-form renders are not capped at one hour; a per-run watchdog still
	// protects against a hung ffmpeg.
	const timeoutMs = options.timeoutMs ?? 21_600_000;
	const duration = renderedDuration(plan, options.durationLimitSeconds);
	const production = plan.production ? djMixProductionSchema.parse(plan.production) : undefined;
	if (
		production &&
		(plan.audio.sources.length !== 1 ||
			plan.audio.sources[0].sha256 !== production.sourceSha256 ||
			plan.audio.sources[0].startOffsetSeconds !== 0 ||
			!plan.clock ||
			plan.clock.recordingZeroProgramSeconds !== production.program.prerollSeconds ||
			plan.clock.programDurationSeconds !== plan.durationSeconds ||
			Math.abs(plan.clock.recordingDurationSeconds - plan.audio.sources[0].durationSeconds) >
				0.000001 ||
			Math.abs(
				plan.durationSeconds -
					plan.audio.sources[0].durationSeconds -
					production.program.prerollSeconds -
					production.program.postrollSeconds
			) > 0.000001)
	)
		throw new DjMixRenderError(
			'dj_mix_production_clock_invalid',
			'Production clock must bind the unchanged recording and explicit program padding.'
		);
	if (production) {
		// Exact library snapshot bindings are validated when compiling the source draft.
		const issues = productionIssues(
			production,
			{ audio: plan.audio, tracks: [] },
			{ verifyLyricBindings: false, verifyChapterBindings: false }
		);
		if (issues.length)
			throw new DjMixRenderError(
				'dj_mix_production_invalid',
				issues.map((issue) => issue.message).join('; ')
			);
	}
	if (production?.lyricsEnabled && production.lyrics.some((line) => line.review !== 'confirmed'))
		throw new DjMixRenderError(
			'dj_mix_production_lyrics_review_required',
			'Review both audible timing and authored translation for every lyric line before final rendering.'
		);

	if (plan.audio.joinMode !== 'concat') {
		throw new DjMixRenderError(
			'dj_mix_render_join_mode_unsupported',
			`DJ mix renderer supports concat audio joins only (received ${plan.audio.joinMode})`
		);
	}
	if (plan.audio.sources.length === 0) {
		throw new DjMixRenderError(
			'dj_mix_render_source_missing',
			'DJ mix render plan has no audio sources'
		);
	}
	if (options.sourceRoots.length === 0) {
		throw new DjMixRenderError(
			'dj_mix_render_source_outside_roots',
			'At least one configured source root is required'
		);
	}

	let sourceRoots: string[];
	try {
		sourceRoots = options.sourceRoots
			.map((root) => resolve(root))
			.filter((root) => existsSync(root))
			.map((root) => realpathSync(root));
	} catch (error) {
		throw new DjMixRenderError(
			'dj_mix_render_source_outside_roots',
			`Configured source root is not readable: ${error instanceof Error ? error.message : String(error)}`
		);
	}
	if (sourceRoots.length === 0) {
		throw new DjMixRenderError(
			'dj_mix_render_source_outside_roots',
			'No configured source root exists on disk'
		);
	}

	const audioInputs = plan.audio.sources.map((source) =>
		safeSourcePath(source.filePath, sourceRoots, 'DJ mix audio source')
	);
	const visualInputs: Array<{
		region: DjMixRenderPlan['video']['visualRegions'][number];
		inputIndex: number | null;
		path: string | null;
	}> = [];
	let inputCursor = audioInputs.length;
	for (const region of plan.video.visualRegions) {
		if (region.kind === 'color') {
			visualInputs.push({ region, inputIndex: null, path: null });
			continue;
		}
		if (!region.filePath) {
			throw new DjMixRenderError(
				'dj_mix_render_source_missing',
				`Visual region ${region.id} has no file path`
			);
		}
		visualInputs.push({
			region,
			inputIndex: inputCursor,
			path: safeSourcePath(region.filePath, sourceRoots, `DJ mix visual ${region.id}`)
		});
		inputCursor += 1;
	}
	const stationBugPath = plan.video.stationBug
		? safeSourcePath(plan.video.stationBug.filePath, sourceRoots, 'DJ mix station bug')
		: null;
	let stationBugInputIndex = stationBugPath === null ? null : inputCursor++;
	const needsColorBase = plan.video.visualRegions.length === 0;
	let colorInputIndex = needsColorBase ? inputCursor++ : -1;
	const productionVideoInputs = (
		production?.videoLayers.filter((layer) => layer.enabled).flatMap((layer) => layer.clips) ?? []
	).map((clip) => ({
		clip,
		inputIndex: inputCursor++,
		path: safeSourcePath(clip.filePath, sourceRoots, `Production visual ${clip.id}`)
	}));
	const productionAudioInputs = (
		production?.audioLayers.filter((layer) => layer.enabled).flatMap((layer) => layer.clips) ?? []
	).map((clip) => ({
		clip,
		inputIndex: inputCursor++,
		path: safeSourcePath(clip.filePath, sourceRoots, `Production audio ${clip.id}`)
	}));
	const fontFile = resolveFont(options.fontFile);
	const fontSha256 = await sha256File(fontFile);
	const stationBugSha256 = stationBugPath ? await sha256File(stationBugPath) : null;

	const validateInputs = async () => {
		await verifyInput(fontFile, fontSha256);
		if (stationBugPath && stationBugSha256) await verifyInput(stationBugPath, stationBugSha256);
		for (const input of [...productionVideoInputs, ...productionAudioInputs])
			await verifyInput(input.path, input.clip.sha256, input.clip.byteLength);
		for (let i = 0; i < audioInputs.length; i += 1)
			await verifyInput(
				audioInputs[i],
				plan.audio.sources[i].sha256,
				plan.audio.sources[i].byteLength
			);
		for (const item of visualInputs)
			if (item.path) {
				if (!item.region.sha256)
					throw new DjMixRenderError(
						'dj_mix_render_source_hash_required',
						'Visual source has no admitted digest'
					);
				await verifyInput(item.path, item.region.sha256);
			}
	};

	await validateInputs();
	for (const { clip, path } of [...productionVideoInputs, ...productionAudioInputs]) {
		const probe = spawnSync(
			options.ffprobePath ?? 'ffprobe',
			['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path],
			{ encoding: 'utf8', timeout: 30_000, maxBuffer: 2 * 1024 * 1024 }
		);
		if (probe.status !== 0)
			throw new DjMixRenderError(
				'dj_mix_production_probe_failed',
				'Production media could not be probed.'
			);
		let parsed: {
			streams?: Array<{ codec_type?: string; duration?: string }>;
			format?: { duration?: string };
		};
		try {
			parsed = JSON.parse(probe.stdout);
		} catch {
			throw new DjMixRenderError(
				'dj_mix_production_probe_failed',
				'Production media probe returned invalid JSON.'
			);
		}
		const kind = 'kind' in clip ? 'video' : 'audio';
		const stream = parsed.streams?.find((stream) => stream.codec_type === kind);
		if (!stream)
			throw new DjMixRenderError(
				'dj_mix_production_stream_missing',
				`Production source has no ${kind} stream.`
			);
		if ('kind' in clip && clip.kind === 'image') continue;
		const measured = Number(parsed.format?.duration ?? stream.duration);
		if (
			!Number.isFinite(measured) ||
			measured <= 0 ||
			clip.sourceDurationSeconds === undefined ||
			Math.abs(measured - clip.sourceDurationSeconds) > 0.1 ||
			clip.inSeconds >= measured ||
			(!('loop' in clip && clip.loop) &&
				clip.inSeconds + clip.endSeconds - clip.startSeconds > measured + 0.025)
		)
			throw new DjMixRenderError(
				'dj_mix_production_source_range_invalid',
				'Production timing exceeds the measured source duration.'
			);
	}
	const provenanceRegions = [
		...plan.video.visualRegions,
		...productionVideoInputs.map(({ clip }) => clip)
	];
	const hasProvenance = provenanceRegions.some((region) => region.provenanceRefs?.length);
	let provenanceJson: string | undefined;
	if (hasProvenance) {
		if (!options.readProvenance)
			throw new DjMixRenderError(
				'dj_mix_render_provenance_reader_required',
				'A custody-bound provenance reader is required for these visual regions.'
			);
		provenanceJson = canonicalJson(
			await resolveDjMixProvenanceForExport(provenanceRegions, options.readProvenance)
		);
	}
	const provenanceSha256 =
		provenanceJson === undefined
			? undefined
			: createHash('sha256').update(provenanceJson).digest('hex');
	const reactive = plan.video.reactivity;
	const analysis = reactive ? readAudioAnalysis(artifactRoot, reactive.analysisId) : null;
	if (
		analysis &&
		(analysis.sha256 !== reactive!.analysisSha256 ||
			plan.audio.sources.length !== 1 ||
			analysis.sourceSha256 !== plan.audio.sources[0].sha256)
	)
		throw new DjMixRenderError(
			'dj_mix_render_analysis_mismatch',
			'Reactive analysis is not bound to this recorded master'
		);
	const version = spawnSync(ffmpegPath, ['-version'], {
		encoding: 'utf8',
		timeout: 10_000,
		maxBuffer: 1024 * 1024
	});
	if (version.status !== 0)
		throw new DjMixRenderError(
			'dj_mix_render_ffmpeg_failed',
			'FFmpeg capability/version probe failed'
		);
	// Custody, probe and provenance checks above still cover the complete submitted plan.
	// The output clock and all soundtrack/ducking inputs stay unchanged for bounded proofs.
	if (duration < plan.durationSeconds) {
		const window = proofVisualWindow(plan, duration, production);
		const regionIds = new Set(window.regions.map((region) => region.id));
		const clipIds = new Set(window.clips.map((clip) => clip.id));
		visualInputs.splice(
			0,
			visualInputs.length,
			...visualInputs.filter(({ region }) => regionIds.has(region.id))
		);
		productionVideoInputs.splice(
			0,
			productionVideoInputs.length,
			...productionVideoInputs.filter(({ clip }) => clipIds.has(clip.id))
		);
		inputCursor = audioInputs.length;
		for (const item of visualInputs) item.inputIndex = item.path === null ? null : inputCursor++;
		stationBugInputIndex = stationBugPath === null ? null : inputCursor++;
		colorInputIndex = needsColorBase ? inputCursor++ : -1;
		for (const input of [...productionVideoInputs, ...productionAudioInputs])
			input.inputIndex = inputCursor++;
	}
	const hasHardCuts = plan.video.visualRegions.slice(0, -1).some((region) => {
		const transition = region.transitionToNext;
		return !transition || transition.type === 'none' || transition.durationSeconds === 0;
	});
	const renderSpec = {
		schema: 'aimvs-dj-mix-render-request/v2',
		// Do not replay artifacts promoted before audio-clock/resource verification.
		verificationVersion: 3,
		// A full-length audition must never replay as a deliverable master.
		purpose: options.durationLimitSeconds === undefined ? 'master' : 'proof',
		// Bind explicit SDR color and chapter authority into native-render replay identity.
		deliveryProfileVersion: 1,
		...(provenanceSha256 ? { provenanceSha256 } : {}),
		rendererVersion: hasHardCuts
			? 4
			: visualInputs.some(({ region }) => {
						const transition = region.transitionToNext;
						return (
							transition &&
							((transition.align !== undefined && transition.align !== 'start') ||
								(transition.type === 'none' && transition.durationSeconds > 0))
						);
				  })
				? 3
				: 2,
		plan,
		durationSeconds: duration,
		platform: process.platform,
		ffmpegVersion: version.stdout.split('\n')[0],
		fontSha256,
		stationBugSha256
	};
	const requestJson = canonicalJson(renderSpec);
	const requestSha256 = createHash('sha256').update(requestJson).digest('hex');
	const renderId = `${plan.mixId}-${requestSha256.slice(0, 16)}`;
	mkdirSync(artifactRoot, { recursive: true, mode: 0o700 });
	const destination = join(artifactRoot, 'dj-mixes', renderId);
	const outputPath = join(destination, 'output.mp4');
	const requestPath = join(destination, 'render-request.json');
	if (existsSync(destination)) {
		if (
			!existsSync(requestPath) ||
			!existsSync(outputPath) ||
			readFileSync(requestPath, 'utf8') !== requestJson
		)
			throw new DjMixRenderError(
				'dj_mix_render_idempotency_conflict',
				'Existing render identity has incomplete or mismatched evidence'
			);
		return await verifyPersistedArtifact(destination, outputPath, plan, requestSha256, provenanceJson);
	}

	const work = `${destination}.work-${process.pid}-${randomUUID()}`;
	mkdirSync(work, { recursive: true, mode: 0o700 });
	const chunkSeconds = options.chunkSeconds;
	const chunkPrep =
		chunkSeconds !== undefined && chunkSeconds > 0 && duration > chunkSeconds
			? await prepareChunkedRender({
					artifactRoot,
					renderId,
					durationSeconds: duration,
					fps: plan.video.fps,
					chunkSeconds,
					ffprobePath: options.ffprobePath ?? 'ffprobe'
				})
			: null;
	try {
		const filters: string[] = [];

		const audioBus = buildAudioBus({
			sources: plan.audio.sources.map((source, index) => ({
				inputIndex: index,
				durationSeconds: source.durationSeconds
			})),
			joinMode: plan.audio.joinMode,
			crossfadeSeconds: plan.audio.crossfadeSeconds,
			loudnessTargetLufs: plan.audio.normalize === true ? plan.audio.loudnessTargetLufs : undefined,
			targetStandard: plan.audio.targetStandard
		});
		filters.push(...audioBus.filters);
		let audioLabel = audioBus.outLabel;
		if (production) {
			const stages = productionAudioGraph(production, productionAudioInputs, audioLabel, duration);
			filters.push(...stages.filters);
			audioLabel = stages.outLabel;
		}
		if (needsColorBase) filters.push(`[${colorInputIndex}:v]format=yuv420p[vbase]`);

		let videoLabel = 'vbase';
		if (visualInputs.length > 0) {
			const labels: string[] = [];
			visualInputs.forEach((item, index) => {
				const { region } = item;
				const prior = visualInputs[index - 1]?.region.transitionToNext;
				const incoming =
					prior && prior.type !== 'none'
						? transitionTiming(
								region.startSeconds,
								prior.durationSeconds,
								prior.align,
								plan.video.fps
							).incomingPre
						: 0;
				const outgoingTransition =
					index < visualInputs.length - 1 ? region.transitionToNext : undefined;
				const outgoing =
					outgoingTransition && outgoingTransition.type !== 'none'
						? transitionTiming(
								region.endSeconds,
								outgoingTransition.durationSeconds,
								outgoingTransition.align,
								plan.video.fps
							).outgoingPost
						: 0;
				const extended = Math.max(
					0.001,
					region.endSeconds - region.startSeconds + incoming + outgoing
				);
				// Frame boundaries partition the master clock without fractional-duration drift.
				const frameCount = Math.max(
					1,
					Math.round((region.endSeconds + outgoing) * plan.video.fps) -
						Math.round((region.startSeconds - incoming) * plan.video.fps)
				);
				const exactFrames = hasHardCuts
					? `,tpad=stop_mode=clone:stop=1,trim=end_frame=${frameCount},setpts=PTS-STARTPTS,settb=AVTB`
					: '';
				const label = `vis${index}`;
				labels.push(label);
				if (region.kind === 'color') {
					filters.push(
						`color=c=${plan.video.background.color}:s=${plan.video.width}x${plan.video.height}:r=${plan.video.fps}:d=${formatSeconds(extended)}${exactFrames}[${label}]`
					);
					return;
				}
				const scale =
					region.fit === 'cover'
						? `scale=${plan.video.width}:${plan.video.height}:force_original_aspect_ratio=increase,crop=${plan.video.width}:${plan.video.height}`
						: `scale=${plan.video.width}:${plan.video.height}:force_original_aspect_ratio=decrease,pad=${plan.video.width}:${plan.video.height}:(ow-iw)/2:(oh-ih)/2:color=black`;
				filters.push(
					`[${item.inputIndex}:v]trim=start=${formatSeconds(region.inSeconds)}:duration=${formatSeconds(extended)},setpts=PTS-STARTPTS,fps=${plan.video.fps},${scale},setsar=1,format=yuv420p${exactFrames}[${label}]`
				);
			});

			let chain = labels[0];
			for (let index = 1; index < labels.length; index += 1) {
				const previous = visualInputs[index - 1].region;
				const transition = previous.transitionToNext;
				const duration = transition?.type === 'none' ? 0 : (transition?.durationSeconds ?? 0);
				if (duration === 0) {
					const output = `vx${index}`;
					filters.push(
						`[${chain}][${labels[index]}]concat=n=2:v=1:a=0,fps=${plan.video.fps},settb=AVTB[${output}]`
					);
					chain = output;
					continue;
				}
				const type = transition && transition.type !== 'none' ? transition.type : 'fade';
				const timing = transitionTiming(
					previous.endSeconds,
					duration,
					transition?.align,
					plan.video.fps
				);
				const output = `vx${index}`;
				filters.push(
					`[${chain}][${labels[index]}]xfade=transition=${type}:duration=${formatSeconds(
						duration
					)}:offset=${formatSeconds(timing.startSeconds)}[${output}]`
				);
				chain = output;
			}
			filters.push(`[${chain}]null[vvisual]`);
			videoLabel = 'vvisual';
		}

		if (production && !needsColorBase) {
			filters.push(
				`[${videoLabel}]tpad=start_mode=add:start_duration=${production.program.prerollSeconds}:stop_mode=add:stop_duration=${production.program.postrollSeconds}:color=${plan.video.background.color}[vprogram]`
			);
			videoLabel = 'vprogram';
		}
		if (production) {
			const stages = productionVideoGraph(
				production,
				productionVideoInputs,
				videoLabel,
				plan.video.width,
				plan.video.height,
				plan.video.fps
			);
			filters.push(...stages.filters);
			videoLabel = stages.outLabel;
		}
		if (plan.video.stationBug && stationBugInputIndex !== null) {
			const bug = plan.video.stationBug;
			const position =
				bug.position === 'top-left'
					? 'x=48:y=48'
					: bug.position === 'top-right'
						? 'x=W-w-48:y=48'
						: bug.position === 'bottom-left'
							? 'x=48:y=H-h-48'
							: 'x=W-w-48:y=H-h-48';
			filters.push(
				`[${stationBugInputIndex}:v]scale=-1:${bug.height},format=rgba,colorchannelmixer=aa=${bug.opacity.toFixed(2)}[bug]`
			);
			filters.push(`[${videoLabel}][bug]overlay=${position}[vbug]`);
			videoLabel = 'vbug';
		}

		if (analysis && reactive) {
			const reactiveColor = REACTIVE_OVERLAY_COLOR.replace('#', '0x');
			const envelope = reactiveOpacityEnvelope(analysis, reactive.preset, reactive.intensity);
			const commands = envelope
				.map(
					(opacity, index) =>
						`${formatSeconds(index * analysis.hopSeconds + (production?.program.prerollSeconds ?? 0))} drawbox@reactive color ${reactiveColor}@${opacity.toFixed(6)};`
				)
				.join('\n');
			const commandPath = join(work, 'reactive-commands.txt');
			writeFileSync(commandPath, commands, { encoding: 'utf8', mode: 0o600 });
			filters.push(
				`[${videoLabel}]format=rgb24,sendcmd=f='${filterPath(commandPath)}',drawbox@reactive=x=0:y=0:w=iw:h=ih:t=fill:color=${reactiveColor}@0[vreactive]`
			);
			videoLabel = 'vreactive';
		}

		const overlayStages = compileOverlayStages(
			[...plan.video.finishing.overlays, ...(production ? productionTextOverlays(production) : [])],
			{ fontFiles: { 'Inter:700': fontFile }, frameWidth: plan.video.width },
			videoLabel
		);
		filters.push(...overlayStages.filters);
		if (production?.lyricsEnabled && production.lyrics.length) {
			const captionsPath = join(work, 'bilingual-lyrics.ass');
			writeFileSync(
				captionsPath,
				productionCaptionsAss(production, plan.video.width, plan.video.height),
				{ encoding: 'utf8', mode: 0o600 }
			);
			filters.push(
				`[${overlayStages.outLabel}]subtitles=filename='${filterPath(captionsPath)}':fontsdir='${filterPath(dirname(fontFile))}'[vout]`
			);
		} else if (overlayStages.outLabel !== 'vout') {
			filters.push(`[${overlayStages.outLabel}]null[vout]`);
		}

		const vaapiDevice = process.env.MEDIA_STUDIO_VAAPI_DEVICE?.trim() || '/dev/dri/renderD128';
		const useMacHardware =
			plan.output.encoder === 'mac-hardware-h264' && process.platform === 'darwin';
		const useLinuxVaapi =
			plan.output.encoder === 'mac-hardware-h264' &&
			process.platform === 'linux' &&
			process.env.MEDIA_STUDIO_ENABLE_LINUX_VAAPI === '1' &&
			existsSync(vaapiDevice);
		const useHardware = useMacHardware || useLinuxVaapi;

		// The compositor's SDR working space is BT.709. Convert the final samples
		// to limited-range delivery before describing that range in the encoder.
		filters.push(
			useLinuxVaapi
				? '[vout]scale=in_range=auto:out_range=tv:out_color_matrix=bt709,format=nv12,setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709,hwupload[vdelivery]'
				: '[vout]scale=in_range=auto:out_range=tv:out_color_matrix=bt709,format=yuv420p,setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709[vdelivery]'
		);

		const renderedChapters = plan.chapters
			.map((chapter) => ({
				title: chapter.title,
				startMs: Math.max(0, Math.round(chapter.startSeconds * 1000)),
				endMs: Math.round(Math.min(chapter.endSeconds, duration) * 1000)
			}))
			.filter((chapter) => chapter.startMs < duration * 1000 && chapter.endMs > chapter.startMs);

		let chapterInputIndex: number | null = null;
		let chaptersPath: string | null = null;
		if (renderedChapters.length > 0) {
			chapterInputIndex = inputCursor;
			chaptersPath = join(work, 'chapters.txt');
			const lines = [';FFMETADATA1'];
			for (const chapter of renderedChapters) {
				lines.push(
					'[CHAPTER]',
					'TIMEBASE=1/1000',
					`START=${String(chapter.startMs)}`,
					`END=${String(chapter.endMs)}`,
					`title=${escapeChapterValue(chapter.title)}`
				);
			}
			writeFileSync(chaptersPath, `${lines.join('\n')}\n`, {
				encoding: 'utf8',
				mode: 0o600
			});
		}

		const args: string[] = ['-nostdin', '-hide_banner', '-loglevel', 'error'];
		if (useLinuxVaapi) args.push('-vaapi_device', vaapiDevice);
		for (const input of audioInputs) args.push('-i', input);
		for (const item of visualInputs) {
			if (item.path === null) continue;
			if (item.region.kind === 'image') {
				args.push('-loop', '1', '-i', item.path);
			} else if (item.region.loop) {
				args.push('-stream_loop', '-1', '-i', item.path);
			} else {
				args.push('-i', item.path);
			}
		}
		if (stationBugPath !== null) {
			if (isImagePath(stationBugPath)) args.push('-loop', '1', '-i', stationBugPath);
			else args.push('-i', stationBugPath);
		}
		if (colorInputIndex >= 0) {
			args.push(
				'-f',
				'lavfi',
				'-i',
				`color=c=${plan.video.background.color}:s=${String(plan.video.width)}x${String(
					plan.video.height
				)}:r=${String(plan.video.fps)}`
			);
		}
		for (const input of productionVideoInputs) {
			if (input.clip.kind === 'image') args.push('-loop', '1', '-i', input.path);
			else if (input.clip.loop) args.push('-stream_loop', '-1', '-i', input.path);
			else args.push('-i', input.path);
		}
		for (const input of productionAudioInputs) args.push('-i', input.path);
		if (chaptersPath !== null) args.push('-i', chaptersPath);

		const videoCodecArgs = useMacHardware
			? ['-c:v', 'h264_videotoolbox', '-b:v', plan.output.videoBitrate, '-threads', '0']
			: useLinuxVaapi
				? ['-c:v', 'h264_vaapi', '-b:v', plan.output.videoBitrate]
				: ['-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-threads', '0'];

		const fullOutput = join(work, 'output.mp4');
		let workOutput = fullOutput;
		const filterScriptPath = join(work, 'filters.txt');
		writeFileSync(filterScriptPath, filters.join(';'), {
			encoding: 'utf8',
			mode: 0o600
		});
		args.push(
			'-/filter_complex',
			filterScriptPath,
			'-map',
			'[vdelivery]',
			'-map',
			`[${audioLabel}]`
		);
		if (chunkPrep && (chunkPrep.resumeSeconds > 0 || chunkPrep.remainingSeconds < duration)) {
			if (chunkPrep.resumeSeconds > 0) args.push('-ss', formatSeconds(chunkPrep.resumeSeconds));
			args.push('-t', formatSeconds(chunkPrep.remainingSeconds));
		} else {
			args.push('-t', formatSeconds(duration));
		}
		// Only the compiled programme owns chapters; source files may carry unrelated ones.
		args.push('-map_metadata', '-1', '-map_chapters', String(chapterInputIndex ?? -1));
		args.push(
			...videoCodecArgs,
			'-color_primaries',
			'bt709',
			'-color_trc',
			'bt709',
			'-colorspace',
			'bt709',
			'-color_range',
			'tv',
			// VideoToolbox can omit the VUI transfer/primaries despite codec options.
			'-bsf:v',
			'h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0',
			...audioEncoderArgs(),
			'-c:a',
			'aac',
			'-b:a',
			'192k',
			'-movflags',
			chunkPrep ? '+write_colr' : '+faststart+write_colr'
		);
		if (chunkPrep && chunkSeconds !== undefined) {
			const gop = Math.max(1, Math.round(chunkSeconds * plan.video.fps));
			args.push('-y', '-g', String(gop));
			if (!useHardware) args.push('-keyint_min', String(gop), '-sc_threshold', '0');
			args.push(...chunkSegmentArgs(chunkPrep, chunkSeconds));
		} else {
			args.push('-y', fullOutput);
		}

		if (!chunkPrep?.complete) await runFfmpeg(ffmpegPath, args, timeoutMs);
		if (chunkPrep) {
			await finalizeChunkedRender({
				dir: chunkPrep.dir,
				ffmpegPath,
				ffprobePath: options.ffprobePath ?? 'ffprobe',
				outputPath: fullOutput,
				timeoutMs
			});
			workOutput = fullOutput;
		}

		const stats = statSync(workOutput);
		if (!stats.isFile() || stats.size === 0) {
			throw new DjMixRenderError(
				'dj_mix_render_artifact_empty',
				'Native DJ mix renderer produced no artifact'
			);
		}
		const measured = probeRenderedOutput(
			workOutput,
			options.ffprobePath ?? 'ffprobe',
			plan,
			duration
		);
		await validateInputs();
		writeFileSync(join(work, 'render-request.json'), requestJson, {
			encoding: 'utf8',
			mode: 0o600
		});
		writeFileSync(join(work, 'render-plan.json'), canonicalJson(plan), {
			encoding: 'utf8',
			mode: 0o600
		});
		if (provenanceJson !== undefined)
			writeFileSync(join(work, 'generation-provenance.json'), provenanceJson, {
				encoding: 'utf8',
				mode: 0o600
			});
		// The digest deliberately never rides render-plan.json: that file is
		// compared byte-for-byte to the request for idempotency.
		writeFileSync(
			join(work, 'artifact-evidence.json'),
			canonicalJson({
				...(provenanceSha256 ? { provenanceSha256 } : {}),
				requestSha256,
				byteLength: stats.size,
				sha256: await sha256File(workOutput),
				...measured
			}),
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
				!existsSync(requestPath) ||
				readFileSync(requestPath, 'utf8') !== requestJson
			) {
				throw new DjMixRenderError(
					'dj_mix_render_idempotency_conflict',
					'A concurrent render bound the mix identity to different evidence'
				);
			}
		}
		if (chunkPrep) discardChunkState(chunkPrep.dir);
		return await verifyPersistedArtifact(destination, outputPath, plan, requestSha256, provenanceJson);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}
