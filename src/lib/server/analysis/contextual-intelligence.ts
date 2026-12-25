// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

/**
 * Local Contextual Video Intelligence & Boundary Cadence Analyzer.
 *
 * Extracts broadcast-actionable signal metadata using bundled FFmpeg + pure
 * TypeScript DSP (no Python/Docker dependency), cached durably by SHA-256:
 *   - EBU R128 loudness (`integratedLufs`, `truePeakDbtp`, `loudnessRangeLu`)
 *   - Silence & black-frame boundary windows (`head/tailSilenceSeconds`, `head/tailBlackSeconds`)
 *   - Energy profile (`energy`, `energyBand`, `introRmsDb`, `bodyRmsDb`, `tailRmsDb`, `tailDecayDb`)
 *   - Estimated tempo (`bpm`, `bpmConfidence`) via onset-flux autocorrelation
 *   - Intro/outro cadence classification (`openingCadence`, `endingCadence`)
 *   - Contextual facets (`moods[]`, `themes[]`, `seasons[]`)
 */

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import type {
	BroadcastTransitionTemplateId,
	EndingCadence,
	EnergyBand,
	OpeningCadence
} from '../../show-compiler/transition-templates';
import { extractContextualFacets } from '../showrunner-broadcast-history';
import {
	ClassifiedError,
	classifyFfmpegError,
	isClassifiedError,
	withRetry
} from '../resilience';

export const CONTEXTUAL_INTELLIGENCE_SCHEMA = 'aimvs-media-intelligence/v1' as const;

export interface TimeInterval {
	startSeconds: number;
	endSeconds: number;
	durationSeconds: number;
}

export type VisualPacing = 'contemplative' | 'measured' | 'kinetic' | 'frenetic';
export type VisualTone = 'noir_dark' | 'moody_twilight' | 'balanced_cinema' | 'vivid_bright';
export type ColorSaturation = 'monochrome' | 'muted' | 'rich' | 'neon_vivid';
export type DominantPalette =
	| 'noir_slate'
	| 'warm_amber'
	| 'cool_cyan'
	| 'neon_magenta'
	| 'golden_earth'
	| 'balanced';
export type SpeechVsMusicHint = 'spoken_narrative' | 'balanced_vocal' | 'dense_electronic';

export interface VisualCinematographyProfile {
	sampleCount: number;
	averageLuminance: number;
	averageSaturation: number;
	averageMotionDelta: number;
	sceneCutCount: number;
	cutsPerMinute: number;
	visualPacing: VisualPacing;
	visualTone: VisualTone;
	colorSaturation: ColorSaturation;
	dominantPalette: DominantPalette;
}

export interface MediaIntelligenceRecord {
	schema: typeof CONTEXTUAL_INTELLIGENCE_SCHEMA;
	sha256: string;
	analyzedAt: string;
	durationSeconds: number;
	integratedLufs: number | null;
	truePeakDbtp: number | null;
	loudnessRangeLu: number | null;
	bpm: number | null;
	bpmConfidence: number;
	energy: number;
	energyBand: EnergyBand;
	introRmsDb: number | null;
	bodyRmsDb: number | null;
	tailRmsDb: number | null;
	tailDecayDb: number | null;
	headSilenceSeconds: number;
	tailSilenceSeconds: number;
	headBlackSeconds: number;
	tailBlackSeconds: number;
	blackSegmentCount: number;
	openingCadence: OpeningCadence;
	endingCadence: EndingCadence;
	recommendedExitTemplate: BroadcastTransitionTemplateId;
	moods: string[];
	themes: string[];
	seasons: string[];
	/** Deep visual cinematography fields (populated by v2 visual signalstats pass). */
	visualAnalysisVersion?: number;
	sceneCutCount?: number | null;
	cutsPerMinute?: number | null;
	averageLuminance?: number | null;
	averageSaturation?: number | null;
	averageMotionDelta?: number | null;
	visualPacing?: VisualPacing | null;
	visualTone?: VisualTone | null;
	colorSaturation?: ColorSaturation | null;
	dominantPalette?: DominantPalette | null;
	speechVsMusicHint?: SpeechVsMusicHint | null;
}

function resolveFfmpegBin(): string {
	for (const candidate of [
		process.env.MEDIA_STUDIO_FFMPEG_PATH?.trim(),
		'/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg',
		'/opt/homebrew/bin/ffmpeg',
		'ffmpeg'
	]) {
		if (!candidate) continue;
		if (candidate === 'ffmpeg' || existsSync(candidate)) return candidate;
	}
	return 'ffmpeg';
}

function extractExecStderr(error: unknown): {
	stderr: string;
	exitCode: number | null;
	timedOut: boolean;
} {
	const rec = error as {
		stderr?: string | Buffer;
		code?: number | string;
		killed?: boolean;
		signal?: string | null;
		message?: string;
	};
	const rawStderr =
		typeof rec?.stderr === 'string'
			? rec.stderr
			: Buffer.isBuffer(rec?.stderr)
				? rec.stderr.toString('utf8')
				: '';
	const isMaxBuffer = rec?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
	const stderr = isMaxBuffer
		? `${rawStderr.trim()} ${rec?.message ?? 'stdout/stderr maxBuffer exceeded'}`.trim()
		: rawStderr.trim() || (rec?.message ?? '');
	const timedOut =
		Boolean(rec?.killed && rec?.signal === 'SIGTERM') ||
		rec?.code === 'ETIMEDOUT' ||
		/timed?\s*out/i.test(rec?.message ?? '');
	const exitCode =
		typeof rec?.code === 'number'
			? rec.code
			: rec?.signal === 'SIGKILL'
				? 137
				: rec?.signal === 'SIGTERM' && !timedOut
					? 143
					: null;
	return { stderr, exitCode, timedOut };
}

function runFfmpegText(args: readonly string[], timeoutMs = 360_000): Promise<{ stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		execFile(
			resolveFfmpegBin(),
			[...args],
			{ maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs },
			(error, stdout, stderr) => {
				if (error) {
					const detail = extractExecStderr(error);
					const combinedStderr = String(stderr || detail.stderr || '');
					const info = classifyFfmpegError(combinedStderr, detail.exitCode, detail.timedOut);
					reject(new ClassifiedError(info, error));
				} else {
					resolve({ stdout: String(stdout), stderr: String(stderr) });
				}
			}
		);
	});
}

function runFfmpegBuffer(args: readonly string[], timeoutMs = 360_000): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		execFile(
			resolveFfmpegBin(),
			[...args],
			{ encoding: 'buffer', maxBuffer: 128 * 1024 * 1024, timeout: timeoutMs },
			(error, stdout, stderr) => {
				if (error) {
					const detail = extractExecStderr(error);
					const stderrText = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr || '');
					const combinedStderr = stderrText.trim() || detail.stderr || '';
					const info = classifyFfmpegError(combinedStderr, detail.exitCode, detail.timedOut);
					reject(new ClassifiedError(info, error));
				} else {
					resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
				}
			}
		);
	});
}

const SILENCE_START_RE = /silence_start:\s*([0-9]+(?:\.[0-9]+)?)/g;
const SILENCE_END_RE = /silence_end:\s*([0-9]+(?:\.[0-9]+)?)\s*\|\s*silence_duration:\s*([0-9]+(?:\.[0-9]+)?)/g;
const BLACK_RE =
	/black_start:\s*([0-9]+(?:\.[0-9]+)?)\s+black_end:\s*([0-9]+(?:\.[0-9]+)?)\s+black_duration:\s*([0-9]+(?:\.[0-9]+)?)/g;

export function parseSilenceIntervals(stderr: string, durationSeconds: number): TimeInterval[] {
	const starts = [...stderr.matchAll(SILENCE_START_RE)].map((m) => Number(m[1]));
	const ends = [...stderr.matchAll(SILENCE_END_RE)].map((m) => ({
		end: Number(m[1]),
		dur: Number(m[2])
	}));
	const intervals: TimeInterval[] = [];
	for (const { end, dur } of ends) {
		if (!Number.isFinite(end) || !Number.isFinite(dur)) continue;
		const start = Math.max(0, Math.round((end - dur) * 1000) / 1000);
		intervals.push({ startSeconds: start, endSeconds: end, durationSeconds: dur });
	}
	// Handle trailing open silence_start without a closing silence_end
	if (starts.length > ends.length) {
		const lastStart = starts[starts.length - 1];
		if (Number.isFinite(lastStart) && lastStart < durationSeconds) {
			intervals.push({
				startSeconds: lastStart,
				endSeconds: durationSeconds,
				durationSeconds: Math.max(0, Math.round((durationSeconds - lastStart) * 1000) / 1000)
			});
		}
	}
	return intervals.sort((a, b) => a.startSeconds - b.startSeconds);
}

export function parseBlackIntervals(stderr: string): TimeInterval[] {
	const intervals: TimeInterval[] = [];
	for (const match of stderr.matchAll(BLACK_RE)) {
		const start = Number(match[1]);
		const end = Number(match[2]);
		const dur = Number(match[3]);
		if (Number.isFinite(start) && Number.isFinite(end) && Number.isFinite(dur)) {
			intervals.push({ startSeconds: start, endSeconds: end, durationSeconds: dur });
		}
	}
	return intervals.sort((a, b) => a.startSeconds - b.startSeconds);
}

export function parseLoudnormJson(stderr: string): {
	integratedLufs: number | null;
	truePeakDbtp: number | null;
	loudnessRangeLu: number | null;
} {
	const start = stderr.lastIndexOf('{');
	const end = stderr.lastIndexOf('}');
	if (start < 0 || end <= start) {
		return { integratedLufs: null, truePeakDbtp: null, loudnessRangeLu: null };
	}
	try {
		const parsed = JSON.parse(stderr.slice(start, end + 1)) as Record<string, string>;
		const i = Number(parsed.input_i);
		const tp = Number(parsed.input_tp);
		const lra = Number(parsed.input_lra);
		return {
			integratedLufs: Number.isFinite(i) && i > -70 && i < 5 ? Math.round(i * 100) / 100 : null,
			truePeakDbtp: Number.isFinite(tp) && tp > -70 && tp < 12 ? Math.round(tp * 100) / 100 : null,
			loudnessRangeLu: Number.isFinite(lra) && lra >= 0 && lra < 60 ? Math.round(lra * 100) / 100 : null
		};
	} catch {
		return { integratedLufs: null, truePeakDbtp: null, loudnessRangeLu: null };
	}
}

export function boundaryEdgeSeconds(
	intervals: readonly TimeInterval[],
	durationSeconds: number
): { headSeconds: number; tailSeconds: number } {
	let headSeconds = 0;
	let tailSeconds = 0;
	for (const interval of intervals) {
		if (interval.startSeconds <= 0.35) {
			headSeconds = Math.max(headSeconds, interval.endSeconds);
		}
		if (durationSeconds - interval.endSeconds <= 0.4) {
			tailSeconds = Math.max(tailSeconds, durationSeconds - interval.startSeconds);
		}
	}
	return {
		headSeconds: Math.round(headSeconds * 100) / 100,
		tailSeconds: Math.round(tailSeconds * 100) / 100
	};
}

/**
 * Compute RMS energy windows, tail decay, and onset-flux autocorrelation BPM
 * from a mono float32 PCM buffer sampled at `sampleRate` (default 8000 Hz).
 */
export function analyzeMonoPcmEnergyAndBpm(
	pcmBuffer: Buffer,
	sampleRate = 8000
): {
	bpm: number | null;
	bpmConfidence: number;
	energy: number;
	energyBand: EnergyBand;
	introRmsDb: number | null;
	bodyRmsDb: number | null;
	tailRmsDb: number | null;
	tailDecayDb: number | null;
} {
	const sampleCount = Math.floor(pcmBuffer.byteLength / 4);
	if (sampleCount < sampleRate) {
		return {
			bpm: null,
			bpmConfidence: 0,
			energy: 0.5,
			energyBand: 'mid',
			introRmsDb: null,
			bodyRmsDb: null,
			tailRmsDb: null,
			tailDecayDb: null
		};
	}

	// 25ms frames (40 Hz envelope) gives 1.5 BPM resolution at 120 BPM
	const hopSamples = Math.max(1, Math.round(sampleRate * 0.025));
	const frameCount = Math.floor(sampleCount / hopSamples);
	const rms = new Float32Array(frameCount);
	const flux = new Float32Array(frameCount);

	let prevRms = 0;
	let sumRms = 0;
	for (let f = 0; f < frameCount; f += 1) {
		let sumSq = 0;
		const base = f * hopSamples;
		for (let i = 0; i < hopSamples; i += 1) {
			const s = pcmBuffer.readFloatLE((base + i) * 4);
			sumSq += s * s;
		}
		const val = Math.sqrt(sumSq / hopSamples);
		rms[f] = val;
		sumRms += val;
		const diff = val - prevRms;
		flux[f] = diff > 0 ? diff : 0;
		prevRms = val;
	}

	const toDb = (val: number): number =>
		val > 1e-6 ? Math.round(20 * Math.log10(val) * 10) / 10 : -72;

	const sliceAvgRms = (startIdx: number, endIdx: number): number => {
		const lo = Math.max(0, Math.min(frameCount, startIdx));
		const hi = Math.max(lo + 1, Math.min(frameCount, endIdx));
		let acc = 0;
		for (let i = lo; i < hi; i += 1) acc += rms[i];
		return acc / (hi - lo);
	};

	const framesPerSec = sampleRate / hopSamples; // 40 fps
	const introFrames = Math.min(Math.floor(frameCount * 0.2), Math.round(6 * framesPerSec));
	const tailFrames = Math.min(Math.floor(frameCount * 0.2), Math.round(6 * framesPerSec));
	const bodyStart = Math.min(frameCount - 1, introFrames);
	const bodyEnd = Math.max(bodyStart + 1, frameCount - tailFrames);

	const introRmsDb = toDb(sliceAvgRms(0, Math.max(1, introFrames)));
	const bodyRmsDb = toDb(sliceAvgRms(bodyStart, bodyEnd));
	const tailRmsDb = toDb(sliceAvgRms(Math.max(0, frameCount - Math.max(1, tailFrames)), frameCount));
	const tailDecayDb = Math.round((bodyRmsDb - tailRmsDb) * 10) / 10;

	const meanRms = sumRms / Math.max(1, frameCount);
	const meanDb = toDb(meanRms);
	// Map typical mastered music RMS (-26 dBFS chill → -7 dBFS wall-of-sound) into [0, 1]
	const energy = Math.max(0, Math.min(1, Math.round(((meanDb + 28) / 22) * 100) / 100));
	const energyBand: EnergyBand =
		energy >= 0.76 ? 'high' : energy >= 0.56 ? 'upbeat' : energy >= 0.35 ? 'mid' : 'chill';

	// Estimate tempo via normalized autocorrelation of onset flux in [70..175] BPM
	let bpm: number | null = null;
	let bpmConfidence = 0;
	if (frameCount >= Math.round(8 * framesPerSec)) {
		const minLag = Math.max(2, Math.floor((60 * framesPerSec) / 175));
		const maxLag = Math.min(Math.floor(frameCount / 3), Math.ceil((60 * framesPerSec) / 70));
		let fluxMean = 0;
		for (let i = 0; i < frameCount; i += 1) fluxMean += flux[i];
		fluxMean /= frameCount;
		let zeroLag = 0;
		for (let i = 0; i < frameCount; i += 1) {
			const d = flux[i] - fluxMean;
			zeroLag += d * d;
		}
		if (zeroLag > 1e-8) {
			let bestLag = -1;
			let bestCorr = 0;
			for (let lag = minLag; lag <= maxLag; lag += 1) {
				let acc = 0;
				const n = frameCount - lag;
				for (let i = 0; i < n; i += 1) {
					acc += (flux[i] - fluxMean) * (flux[i + lag] - fluxMean);
				}
				const corr = acc / zeroLag;
				// Slight perceptual weighting toward 90–145 BPM sweet spot
				const rawBpm = (60 * framesPerSec) / lag;
				const weight = rawBpm >= 90 && rawBpm <= 145 ? 1.08 : 1.0;
				if (corr * weight > bestCorr) {
					bestCorr = corr * weight;
					bestLag = lag;
				}
			}
			if (bestLag > 0 && bestCorr >= 0.08) {
				bpm = Math.round((60 * framesPerSec) / bestLag);
				bpmConfidence = Math.min(1, Math.round(bestCorr * 2.2 * 100) / 100);
			}
		}
	}

	return {
		bpm,
		bpmConfidence,
		energy,
		energyBand,
		introRmsDb,
		bodyRmsDb,
		tailRmsDb,
		tailDecayDb
	};
}

export function classifyBoundaryCadences(params: {
	headSilenceSeconds: number;
	tailSilenceSeconds: number;
	headBlackSeconds: number;
	tailBlackSeconds: number;
	introRmsDb: number | null;
	bodyRmsDb: number | null;
	tailDecayDb: number | null;
	energyBand: EnergyBand;
	moods: readonly string[];
}): {
	openingCadence: OpeningCadence;
	endingCadence: EndingCadence;
	recommendedExitTemplate: BroadcastTransitionTemplateId;
} {
	const openingCadence: OpeningCadence =
		params.headBlackSeconds >= 0.5 || params.headSilenceSeconds >= 0.8
			? 'fade_in'
			: params.introRmsDb !== null && params.bodyRmsDb !== null && params.bodyRmsDb - params.introRmsDb >= 7
				? 'ambient_build'
				: 'cold_open';

	const decay = params.tailDecayDb ?? 0;
	let endingCadence: EndingCadence;
	if (params.tailSilenceSeconds >= 2.4 && params.tailBlackSeconds < 0.8) {
		endingCadence = 'ambient_hold';
	} else if (
		(params.moods.includes('dramatic') && decay >= 4) ||
		(decay >= 9 && params.tailSilenceSeconds >= 0.6)
	) {
		endingCadence = 'dramatic_tail';
	} else if (params.tailBlackSeconds >= 0.6 || params.tailSilenceSeconds >= 1.1 || decay >= 6.5) {
		endingCadence = 'soft_fade';
	} else {
		endingCadence = 'hard_stop';
	}

	const recommendedExitTemplate: BroadcastTransitionTemplateId =
		endingCadence === 'dramatic_tail'
			? 'dramatic_breath'
			: endingCadence === 'soft_fade'
				? 'natural_tail'
				: endingCadence === 'hard_stop' && params.energyBand === 'high'
					? 'tight_bumper'
					: 'standard_broadcast';

	return { openingCadence, endingCadence, recommendedExitTemplate };
}

export function intelligenceCachePath(artifactRoot: string, sha256: string): string {
	return join(artifactRoot, 'analysis', 'intelligence', `${sha256}.json`);
}

const INTELLIGENCE_MEM_CACHE_MAX = 2000;
const INTELLIGENCE_MISS_TTL_MS = 30_000;
const intelligenceMemCache = new Map<
	string,
	{ record: MediaIntelligenceRecord | null; cachedAt: number }
>();

export function setCachedMediaIntelligenceMemory(
	artifactRoot: string,
	sha256: string,
	record: MediaIntelligenceRecord
): void {
	if (!/^[a-f0-9]{64}$/u.test(sha256)) return;
	const key = `${artifactRoot}:${sha256}`;
	if (!intelligenceMemCache.has(key) && intelligenceMemCache.size >= INTELLIGENCE_MEM_CACHE_MAX) {
		const firstKey = intelligenceMemCache.keys().next().value;
		if (firstKey) intelligenceMemCache.delete(firstKey);
	}
	intelligenceMemCache.set(key, { record, cachedAt: Date.now() });
}

export async function readCachedMediaIntelligence(
	artifactRoot: string,
	sha256: string
): Promise<MediaIntelligenceRecord | null> {
	if (!/^[a-f0-9]{64}$/u.test(sha256)) return null;
	const key = `${artifactRoot}:${sha256}`;
	const hit = intelligenceMemCache.get(key);
	if (hit) {
		if (hit.record !== null || Date.now() - hit.cachedAt < INTELLIGENCE_MISS_TTL_MS) {
			return hit.record;
		}
	}
	const file = intelligenceCachePath(artifactRoot, sha256);
	try {
		const parsed = JSON.parse(await readFile(file, 'utf8')) as MediaIntelligenceRecord;
		if (parsed?.schema !== CONTEXTUAL_INTELLIGENCE_SCHEMA) return null;
		setCachedMediaIntelligenceMemory(artifactRoot, sha256, parsed);
		return parsed;
	} catch {
		if (!intelligenceMemCache.has(key) && intelligenceMemCache.size >= INTELLIGENCE_MEM_CACHE_MAX) {
			const firstKey = intelligenceMemCache.keys().next().value;
			if (firstKey) intelligenceMemCache.delete(firstKey);
		}
		intelligenceMemCache.set(key, { record: null, cachedAt: Date.now() });
		return null;
	}
}

export function parseSignalStatsOutput(
	stdout: string,
	durationSeconds: number
): VisualCinematographyProfile | null {
	const yVals: number[] = [];
	const uVals: number[] = [];
	const vVals: number[] = [];
	const satVals: number[] = [];
	const ydifVals: number[] = [];

	for (const line of stdout.split('\n')) {
		const trimmed = line.trim();
		if (!trimmed.startsWith('lavfi.signalstats.')) continue;
		const eq = trimmed.indexOf('=');
		if (eq < 0) continue;
		const key = trimmed.slice('lavfi.signalstats.'.length, eq);
		const num = Number(trimmed.slice(eq + 1));
		if (!Number.isFinite(num)) continue;
		if (key === 'YAVG') yVals.push(num);
		else if (key === 'UAVG') uVals.push(num);
		else if (key === 'VAVG') vVals.push(num);
		else if (key === 'SATAVG') satVals.push(num);
		else if (key === 'YDIF') ydifVals.push(num);
	}

	if (yVals.length === 0) return null;

	const avg = (arr: number[], fallback: number) =>
		arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : fallback;

	const meanY = avg(yVals, 120);
	const meanU = avg(uVals, 128);
	const meanV = avg(vVals, 128);
	const meanSat = avg(satVals, 35);
	const meanYdif = avg(ydifVals, 8);

	const averageLuminance = Math.round(Math.max(0, Math.min(1, (meanY - 16) / 219)) * 1000) / 1000;
	const averageSaturation = Math.round(Math.max(0, Math.min(1, meanSat / 110)) * 1000) / 1000;
	const averageMotionDelta = Math.round(meanYdif * 100) / 100;

	// Scene cuts detected as significant frame-to-frame luminance discontinuities at 1fps
	const sceneCutCount = ydifVals.filter((d) => d >= 22).length;
	const minutes = Math.max(0.25, durationSeconds / 60);
	const cutsPerMinute = Math.round((sceneCutCount / minutes) * 10) / 10;

	const visualPacing: VisualPacing =
		cutsPerMinute < 4
			? 'contemplative'
			: cutsPerMinute < 10
				? 'measured'
				: cutsPerMinute < 18
					? 'kinetic'
					: 'frenetic';

	const visualTone: VisualTone =
		averageLuminance < 0.28
			? 'noir_dark'
			: averageLuminance < 0.44
				? 'moody_twilight'
				: averageLuminance < 0.66
					? 'balanced_cinema'
					: 'vivid_bright';

	const colorSaturation: ColorSaturation =
		averageSaturation < 0.14
			? 'monochrome'
			: averageSaturation < 0.34
				? 'muted'
				: averageSaturation < 0.62
					? 'rich'
					: 'neon_vivid';

	let dominantPalette: DominantPalette = 'balanced';
	if (averageSaturation < 0.16) {
		dominantPalette = 'noir_slate';
	} else if (meanU > 131 && meanV > 131) {
		dominantPalette = 'neon_magenta';
	} else if (meanV > 133 && meanU < 127) {
		dominantPalette = 'warm_amber';
	} else if (meanU > 133 && meanV < 127) {
		dominantPalette = 'cool_cyan';
	} else if (meanV > 129 && meanU <= 130) {
		dominantPalette = 'golden_earth';
	}

	return {
		sampleCount: yVals.length,
		averageLuminance,
		averageSaturation,
		averageMotionDelta,
		sceneCutCount,
		cutsPerMinute,
		visualPacing,
		visualTone,
		colorSaturation,
		dominantPalette
	};
}

export interface AnalyzeMediaIntelligenceOptions {
	filePath: string;
	sha256: string;
	durationSeconds: number;
	artifactRoot: string;
	hasAudio?: boolean;
	metadataText?: string;
	force?: boolean;
	/** When true (default), runs the fast 1fps 160px visual cinematography pass (luminance, palette, cut rate). */
	deepVisual?: boolean;
	runText?: (args: readonly string[], timeoutMs?: number) => Promise<{ stdout: string; stderr: string }>;
	runBuffer?: (args: readonly string[], timeoutMs?: number) => Promise<Buffer>;
}

function isMissingAudioStreamError(err: unknown): boolean {
	const msg = err instanceof Error ? err.message : String(err);
	return /does not contain any stream|matches no streams/i.test(msg);
}

/**
 * Run fast FFmpeg loudness, silence/black boundary detection, and PCM BPM/energy
 * analysis on a local video file and cache the result by SHA-256.
 *
 * Resilient contract: transient FFmpeg timeouts/IO errors auto-retry once with
 * backoff; if real signal passes fail, this throws instead of writing fabricated
 * defaults into the durable SHA-256 cache.
 */
export async function analyzeMediaIntelligence(
	options: AnalyzeMediaIntelligenceOptions
): Promise<MediaIntelligenceRecord> {
	const wantDeepVisual = options.deepVisual !== false;
	if (!options.force) {
		const cached = await readCachedMediaIntelligence(options.artifactRoot, options.sha256);
		if (cached && (!wantDeepVisual || (cached.visualAnalysisVersion ?? 0) >= 2)) {
			return cached;
		}
	}

	const duration = Math.max(0.1, options.durationSeconds);
	const hasAudio = options.hasAudio !== false;
	const execText = options.runText ?? runFfmpegText;
	const execBuffer = options.runBuffer ?? runFfmpegBuffer;

	const runTextWithRetry = (args: readonly string[]) =>
		withRetry(() => execText(args), {
			maxAttempts: 2,
			baseDelayMs: 600,
			maxDelayMs: 3_000,
			classify: (err) =>
				isClassifiedError(err) ? err.toInfo() : classifyFfmpegError(String(err), null, false)
		});

	const runBufferWithRetry = (args: readonly string[]) =>
		withRetry(() => execBuffer(args), {
			maxAttempts: 2,
			baseDelayMs: 600,
			maxDelayMs: 3_000,
			classify: (err) =>
				isClassifiedError(err) ? err.toInfo() : classifyFfmpegError(String(err), null, false)
		});

	// Keyframe-only decode (`-skip_frame nokey`) cuts 1080p/4K visual cinematography
	// analysis CPU by 3–5x while capturing every encoder scene cut and palette shift.

	const isLongForm = duration > 600;
	const [audioResult, videoResult, pcmResult, visualResult] = await Promise.allSettled([
		hasAudio
			? runTextWithRetry([
					'-nostdin',
					'-hide_banner',
					'-nostats',
					'-i',
					options.filePath,
					'-vn',
					'-af',
					'silencedetect=noise=-42dB:d=0.25,loudnorm=I=-23:TP=-2:LRA=9:print_format=json',
					'-f',
					'null',
					'-'
				])
			: Promise.resolve({ stdout: '', stderr: '' }),
		runTextWithRetry([
			'-nostdin',
			'-hide_banner',
			'-nostats',
			'-loglevel',
			'info',
			...(isLongForm ? ['-skip_frame', 'nokey'] : []),
			'-i',
			options.filePath,
			'-an',
			'-vf',
			'scale=160:-2,blackdetect=d=0.15:pix_th=0.10',
			'-f',
			'null',
			'-'
		]),
		hasAudio
			? runBufferWithRetry([
					'-nostdin',
					'-hide_banner',
					'-loglevel',
					'error',
					'-i',
					options.filePath,
					// Cap raw 8kHz f32le PCM extraction at 15 min (~28.8 MB) to eliminate the 69.9-min 128 MB maxBuffer wall on feature-length episodes
					'-t',
					'900',
					'-vn',
					'-ac',
					'1',
					'-ar',
					'8000',
					'-f',
					'f32le',
					'pipe:1'
				])
			: Promise.resolve(Buffer.alloc(0)),
		wantDeepVisual
			? runTextWithRetry([
					'-nostdin',
					'-hide_banner',
					'-nostats',
					'-loglevel',
					'error',
					'-skip_frame',
					'nokey',
					'-i',
					options.filePath,
					'-an',
					'-vf',
					"select='isnan(prev_selected_t)+gte(t-prev_selected_t,1)',scale=160:-2,signalstats,metadata=print:file=-",
					'-f',
					'null',
					'-'
				])
			: Promise.resolve({ stdout: '', stderr: '' })
	]);

	if (videoResult.status === 'rejected') {
		throw videoResult.reason;
	}
	const audioSilentTrack =
		audioResult.status === 'rejected' && isMissingAudioStreamError(audioResult.reason);
	const pcmSilentTrack =
		pcmResult.status === 'rejected' && isMissingAudioStreamError(pcmResult.reason);

	if (hasAudio && audioResult.status === 'rejected' && !audioSilentTrack) {
		throw audioResult.reason;
	}
	if (hasAudio && pcmResult.status === 'rejected' && !pcmSilentTrack) {
		throw pcmResult.reason;
	}

	const audioDiag =
		audioResult.status === 'fulfilled' ? audioResult.value : { stdout: '', stderr: '' };
	const videoDiag = videoResult.value;
	const pcmBuf = pcmResult.status === 'fulfilled' ? pcmResult.value : Buffer.alloc(0);
	const visualProfile =
		visualResult.status === 'fulfilled' && visualResult.value.stdout
			? parseSignalStatsOutput(visualResult.value.stdout, duration)
			: null;

	const loudness = parseLoudnormJson(audioDiag.stderr);
	const silenceIntervals = parseSilenceIntervals(audioDiag.stderr, duration);
	const blackIntervals = parseBlackIntervals(videoDiag.stderr);
	const silenceEdges = boundaryEdgeSeconds(silenceIntervals, duration);
	const blackEdges = boundaryEdgeSeconds(blackIntervals, duration);
	const dsp = analyzeMonoPcmEnergyAndBpm(pcmBuf, 8000);
	const facets = extractContextualFacets(options.metadataText ?? '');

	// Enrich moods with real audio + pixel-level cinematography signals
	const moods = new Set(facets.moods);
	if (dsp.energyBand === 'high') moods.add('energetic');
	if (dsp.energyBand === 'chill') moods.add('chill');
	if (visualProfile?.visualTone === 'noir_dark') moods.add('dark');
	if (visualProfile?.visualPacing === 'contemplative' && dsp.energy < 0.55) moods.add('chill');
	if (visualProfile?.visualPacing === 'frenetic' && dsp.energy > 0.6) moods.add('energetic');

	const speechVsMusicHint: SpeechVsMusicHint =
		(loudness.loudnessRangeLu ?? 0) >= 11 && dsp.bpmConfidence < 0.25
			? 'spoken_narrative'
			: dsp.bpmConfidence >= 0.4 && dsp.energy >= 0.55
				? 'dense_electronic'
				: 'balanced_vocal';

	const cadence = classifyBoundaryCadences({
		headSilenceSeconds: silenceEdges.headSeconds,
		tailSilenceSeconds: silenceEdges.tailSeconds,
		headBlackSeconds: blackEdges.headSeconds,
		tailBlackSeconds: blackEdges.tailSeconds,
		introRmsDb: dsp.introRmsDb,
		bodyRmsDb: dsp.bodyRmsDb,
		tailDecayDb: dsp.tailDecayDb,
		energyBand: dsp.energyBand,
		moods: [...moods]
	});

	const record: MediaIntelligenceRecord = {
		schema: CONTEXTUAL_INTELLIGENCE_SCHEMA,
		sha256: options.sha256,
		analyzedAt: new Date().toISOString(),
		durationSeconds: duration,
		integratedLufs: loudness.integratedLufs,
		truePeakDbtp: loudness.truePeakDbtp,
		loudnessRangeLu: loudness.loudnessRangeLu,
		bpm: dsp.bpm,
		bpmConfidence: dsp.bpmConfidence,
		energy: dsp.energy,
		energyBand: dsp.energyBand,
		introRmsDb: dsp.introRmsDb,
		bodyRmsDb: dsp.bodyRmsDb,
		tailRmsDb: dsp.tailRmsDb,
		tailDecayDb: dsp.tailDecayDb,
		headSilenceSeconds: silenceEdges.headSeconds,
		tailSilenceSeconds: silenceEdges.tailSeconds,
		headBlackSeconds: blackEdges.headSeconds,
		tailBlackSeconds: blackEdges.tailSeconds,
		blackSegmentCount: blackIntervals.length,
		openingCadence: cadence.openingCadence,
		endingCadence: cadence.endingCadence,
		recommendedExitTemplate: cadence.recommendedExitTemplate,
		moods: [...moods].sort(),
		themes: facets.themes,
		seasons: facets.seasons,
		visualAnalysisVersion: visualProfile ? 2 : 1,
		sceneCutCount: visualProfile?.sceneCutCount ?? null,
		cutsPerMinute: visualProfile?.cutsPerMinute ?? null,
		averageLuminance: visualProfile?.averageLuminance ?? null,
		averageSaturation: visualProfile?.averageSaturation ?? null,
		averageMotionDelta: visualProfile?.averageMotionDelta ?? null,
		visualPacing: visualProfile?.visualPacing ?? null,
		visualTone: visualProfile?.visualTone ?? null,
		colorSaturation: visualProfile?.colorSaturation ?? null,
		dominantPalette: visualProfile?.dominantPalette ?? null,
		speechVsMusicHint
	};

	if (/^[a-f0-9]{64}$/u.test(options.sha256)) {
		const target = intelligenceCachePath(options.artifactRoot, options.sha256);
		await mkdir(dirname(target), { recursive: true });
		const tmp = `${target}.${randomUUID()}.tmp`;
		await writeFile(tmp, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
		await rename(tmp, target);
		setCachedMediaIntelligenceMemory(options.artifactRoot, options.sha256, record);
	}

	return record;
}
