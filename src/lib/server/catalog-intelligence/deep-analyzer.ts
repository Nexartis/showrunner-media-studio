// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Highest-Quality Deep Catalog Analyzer (Stream-Analyze-Evict).
// Combines:
//  - Tier 1: Unified multi-source metadata fusion (Showrunner + OCME + SIGNAL + History)
//  - Tier 2: FFmpeg Audio DSP + Visual Cinematography v2 (`contextual-intelligence.ts`)
//  - Tier 2.5: 3x3 1440x810 Keyframe Contact Sheet + Local Whisper (`ggml-small.bin`) multilingual
//    lyric & speech transcription + explicit-content advisory scan
//  - Tier 3: Director's Dossier (auto-uses configured Vision LLM if available, with rich
//    multi-signal deterministic synthesis so 100% of items get structured slots & transition pairings)

import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { deriveFallbackMediaDid } from '../../did/ocme-did';
import {
	createReadStream,
	createWriteStream,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync
} from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import type { ContextualCatalogItem } from '../../show-compiler/concept-drafter';
import type { VisualTransitionEffectId } from '../../show-compiler/transition-templates';
import {
	resolveOnnxThreads,
	resolveStudioModelDir,
	type ResolveModelDirOptions
} from './neural-models';
import {
	analyzeMediaIntelligence,
	readCachedMediaIntelligence,
	type MediaIntelligenceRecord
} from '../analysis/contextual-intelligence';
import {
	batchUpsertEnrichedMetadata,
	type EnrichedMetadataPatch
} from '../enriched-metadata-store';
import {
	absorbDesktopSetCookieRotation,
	buildDesktopAuthHeaders,
	ensureFreshDesktopSession,
	readStoredDesktopSession,
	type StoredDesktopShowrunnerSession
} from '../local-showrunner-session';
import { runBatchIsolated } from '../resilience';
import {
	CatalogIntelligenceStore,
	catalogIntelligenceDbPath,
	catalogKeyframesDir,
	type DeepCatalogCoverageSummary,
	type DeepCatalogRecord,
	type DirectorDossier,
	type ExplicitFlag,
	type IdealShowSlot,
	type TranscriptSegment
} from './store';

const execFileAsync = promisify(execFile);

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

function resolveFfprobeBin(): string {
	for (const candidate of [
		process.env.MEDIA_STUDIO_FFPROBE_PATH?.trim(),
		'/opt/homebrew/opt/ffmpeg-full/bin/ffprobe',
		'/opt/homebrew/bin/ffprobe',
		'ffprobe'
	]) {
		if (!candidate) continue;
		if (candidate === 'ffprobe' || existsSync(candidate)) return candidate;
	}
	return 'ffprobe';
}

export function resolveWhisperModelDir(
	overrideOrOptions?: string | ResolveModelDirOptions
): string {
	const opts: ResolveModelDirOptions =
		typeof overrideOrOptions === 'string'
			? { override: overrideOrOptions }
			: (overrideOrOptions ?? {});
	return resolveStudioModelDir('whisper', {
		...opts,
		envKey: 'MEDIA_STUDIO_WHISPER_MODEL_DIR'
	});
}

export function resolveWhisperCapabilities(options?: ResolveModelDirOptions): {
	whisperBin: string | null;
	modelPath: string | null;
	modelName: string | null;
} {
	const env = options?.env ?? process.env;
	let whisperBin: string | null = null;
	for (const candidate of [
		env.MEDIA_STUDIO_WHISPER_PATH?.trim(),
		'/opt/homebrew/bin/whisper-cli',
		'/usr/local/bin/whisper-cli',
		'/usr/bin/whisper-cli'
	]) {
		if (candidate && existsSync(candidate)) {
			whisperBin = candidate;
			break;
		}
	}

	const whisperModelsDir = resolveWhisperModelDir(options);
	const modelCandidates: Array<{ path: string | undefined; name: string }> = [
		{ path: env.MEDIA_STUDIO_WHISPER_MODEL?.trim(), name: 'custom' },
		{ path: join(whisperModelsDir, 'ggml-large-v3-turbo.bin'), name: 'whisper-large-v3-turbo' },
		{ path: join(whisperModelsDir, 'ggml-medium.bin'), name: 'whisper-medium' },
		{ path: join(whisperModelsDir, 'ggml-small.bin'), name: 'whisper-small' },
		{ path: join(whisperModelsDir, 'ggml-base.bin'), name: 'whisper-base' }
	];
	let modelPath: string | null = null;
	let modelName: string | null = null;
	for (const entry of modelCandidates) {
		if (entry.path && existsSync(entry.path)) {
			modelPath = entry.path;
			modelName = entry.name;
			break;
		}
	}
	return { whisperBin, modelPath, modelName };
}

export interface MediaStreamProbe {
	durationSeconds: number | null;
	width: number | null;
	height: number | null;
	fps: number | null;
	videoCodec: string | null;
	audioCodec: string | null;
	hasAudio: boolean;
}

export async function probeMediaStreams(filePath: string): Promise<MediaStreamProbe> {
	try {
		const { stdout } = await execFileAsync(
			resolveFfprobeBin(),
			['-v', 'error', '-show_format', '-show_streams', '-of', 'json', filePath],
			{ timeout: 25_000, maxBuffer: 4 * 1024 * 1024 }
		);
		const parsed = JSON.parse(stdout) as {
			format?: { duration?: string };
			streams?: Array<{
				codec_type?: string;
				codec_name?: string;
				width?: number;
				height?: number;
				avg_frame_rate?: string;
				r_frame_rate?: string;
			}>;
		};
		const streams = parsed.streams ?? [];
		const v = streams.find((s) => s.codec_type === 'video');
		const a = streams.find((s) => s.codec_type === 'audio');
		let fps: number | null = null;
		const rateStr = v?.avg_frame_rate || v?.r_frame_rate;
		if (rateStr && rateStr.includes('/')) {
			const [num, den] = rateStr.split('/').map(Number);
			if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
				fps = Math.round((num / den) * 100) / 100;
			}
		}
		const dur = parsed.format?.duration ? Number(parsed.format.duration) : null;
		return {
			durationSeconds: dur && Number.isFinite(dur) && dur > 0 ? Math.round(dur * 100) / 100 : null,
			width: typeof v?.width === 'number' ? v.width : null,
			height: typeof v?.height === 'number' ? v.height : null,
			fps,
			videoCodec: v?.codec_name ?? null,
			audioCodec: a?.codec_name ?? null,
			hasAudio: Boolean(a)
		};
	} catch {
		return {
			durationSeconds: null,
			width: null,
			height: null,
			fps: null,
			videoCodec: null,
			audioCodec: null,
			hasAudio: true
		};
	}
}

async function computeFileSha256(filePath: string): Promise<string> {
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(filePath)) {
		hash.update(chunk);
	}
	return hash.digest('hex');
}

/** Generate a durable 3x3 1440x810 JPEG keyframe contact sheet across 9 evenly spaced beats. */
export async function generateKeyframeContactSheet(input: {
	filePath: string;
	sha256: string;
	durationSeconds: number;
	artifactRoot: string;
	force?: boolean;
}): Promise<string | null> {
	const dir = catalogKeyframesDir(input.artifactRoot);
	mkdirSync(dir, { recursive: true });
	const outPath = join(dir, `${input.sha256}.jpg`);
	if (!input.force && existsSync(outPath) && statSync(outPath).size > 2048) {
		return outPath;
	}
	const dur = Math.max(4, input.durationSeconds || 30);
	const sampleFps = (9 / dur).toFixed(5);
	const tmpPath = `${outPath}.part-${randomUUID().slice(0, 8)}.jpg`;
	try {
		await execFileAsync(
			resolveFfmpegBin(),
			[
				'-nostdin',
				'-hide_banner',
				'-loglevel',
				'error',
				'-y',
				...(dur > 30 ? ['-skip_frame', 'nokey'] : []),
				'-i',
				input.filePath,
				'-vf',
				`fps=${sampleFps},scale=480:270:force_original_aspect_ratio=decrease,pad=480:270:(ow-iw)/2:(oh-ih)/2:black,tile=3x3:padding=4:margin=4:color=black`,
				'-frames:v',
				'1',
				'-q:v',
				'4',
				tmpPath
			],
			{ timeout: 180_000, maxBuffer: 4 * 1024 * 1024 }
		);
		if (existsSync(tmpPath) && statSync(tmpPath).size > 1024) {
			renameSync(tmpPath, outPath);
			return outPath;
		}
		rmSync(tmpPath, { force: true });
		return null;
	} catch {
		rmSync(tmpPath, { force: true });
		return null;
	}
}

/** Extract 16kHz mono WAV and run local Metal-accelerated `whisper-cli` transcription. */
export async function transcribeWithLocalWhisper(input: {
	filePath: string;
	scratchDir: string;
	hasAudio: boolean;
}): Promise<{
	text: string;
	language: string | null;
	wordCount: number;
	model: string;
	segments: TranscriptSegment[];
} | null> {
	if (!input.hasAudio) {
		return { text: '', language: null, wordCount: 0, model: 'no_audio', segments: [] };
	}
	const { whisperBin, modelPath, modelName } = resolveWhisperCapabilities();
	if (!whisperBin || !modelPath || !modelName) return null;

	mkdirSync(input.scratchDir, { recursive: true });
	const id = randomUUID().slice(0, 8);
	const wavPath = join(input.scratchDir, `whisper-${id}.wav`);
	const outPrefix = join(input.scratchDir, `whisper-${id}`);
	const jsonPath = `${outPrefix}.json`;

	try {
		// Extract up to 8 minutes of 16kHz mono audio (covers virtually every music video & short film)
		await execFileAsync(
			resolveFfmpegBin(),
			[
				'-nostdin',
				'-hide_banner',
				'-loglevel',
				'error',
				'-y',
				'-i',
				input.filePath,
				'-t',
				'480',
				'-vn',
				'-ac',
				'1',
				'-ar',
				'16000',
				'-c:a',
				'pcm_s16le',
				wavPath
			],
			{ timeout: 180_000, maxBuffer: 4 * 1024 * 1024 }
		);
		if (!existsSync(wavPath)) return null;

		await execFileAsync(
			whisperBin,
			[
				'-m',
				modelPath,
				'-f',
				wavPath,
				'-l',
				'auto',
				'-mc',
				'0',
				'-sns',
				'-oj',
				'-of',
				outPrefix,
				'-t',
				String(resolveOnnxThreads()),
				'--no-prints'
			],
			{ timeout: 180_000, maxBuffer: 8 * 1024 * 1024 }
		);
		if (!existsSync(jsonPath)) return null;

		const parsed = JSON.parse(readFileSync(jsonPath, 'utf8')) as {
			result?: { language?: string };
			transcription?: Array<{
				offsets?: { from?: number; to?: number };
				text?: string;
			}>;
		};
		const rawSegments = parsed.transcription ?? [];
		const { segments, text, wordCount } = sanitizeWhisperSegments(
			rawSegments.map((seg) => ({
				startSec: Math.round(((seg.offsets?.from ?? 0) / 1000) * 10) / 10,
				endSec: Math.round(((seg.offsets?.to ?? 0) / 1000) * 10) / 10,
				text: String(seg.text ?? '')
			}))
		);
		const language = parsed.result?.language?.trim() || null;
		return {
			text,
			language,
			wordCount,
			model: modelName,
			segments: segments.slice(0, 240)
		};
	} catch {
		return null;
	} finally {
		rmSync(wavPath, { force: true });
		rmSync(jsonPath, { force: true });
	}
}

/**
 * Strip non-lyric Whisper stage-direction noise (`(upbeat electronic music)`, `[BLANK_AUDIO]`, etc.)
 * and collapse repetitive Whisper hallucination loops while preserving real choruses & lyrics.
 */
export function sanitizeWhisperSegments(
	rawSegments: readonly TranscriptSegment[]
): { segments: TranscriptSegment[]; text: string; wordCount: number } {
	const segments: TranscriptSegment[] = [];
	const cleanChunks: string[] = [];
	let prevNorm = '';
	let sameSegStreak = 0;

	for (const seg of rawSegments) {
		const cleaned = String(seg.text ?? '')
			.replace(/\[[^\]]{1,60}\]/gu, ' ')
			.replace(
				/\([^()]{0,48}\b(?:music|singing|instrumental|applause|cheering|laughter|silence|synth|guitar|drums|piano|beat|vocals|humming|chimes|sound|audio|electronic|ambient|bass|melody)\b[^()]{0,48}\)/giu,
				' '
			)
			// Collapse intra-segment 1-4 word hallucination loops (>3 consecutive identical repeats)
			.replace(/\b((?:[\p{L}\p{N}']+\s+){0,3}[\p{L}\p{N}']+)(?:[\s,;]+\1){3,}\b/giu, '$1, $1')
			.replace(/\s+/gu, ' ')
			.trim();
		if (!cleaned || /^[\s♪♫.,!?\-–—()'"]+$/u.test(cleaned)) continue;

		const norm = cleaned.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, '').trim();
		if (!norm) continue;
		if (norm === prevNorm) {
			sameSegStreak += 1;
			if (sameSegStreak >= 2) continue;
		} else {
			prevNorm = norm;
			sameSegStreak = 0;
		}
		segments.push({ startSec: seg.startSec, endSec: seg.endSec, text: cleaned });
		cleanChunks.push(cleaned);
	}

	const text = cleanChunks
		.join(' ')
		.replace(/\b((?:[\p{L}\p{N}']+\s+){0,3}[\p{L}\p{N}']+)(?:[\s,;.]+\1){3,}\b/giu, '$1, $1')
		.replace(/\s+/gu, ' ')
		.trim();
	const wordCount = text ? text.split(/\s+/u).filter(Boolean).length : 0;
	return { segments, text, wordCount };
}

const STRONG_EXPLICIT_PATTERNS = [
	{ re: /\b(?:fuck(?:ing|ed|er|s)?|motherfuck(?:er|ing)?)\b/iu, label: 'strong_profanity' },
	{ re: /\b(?:shit(?:ting|ty)?|bitch(?:es)?|cunt|nigg(?:a|er)s?)\b/iu, label: 'explicit_language' }
];
const MILD_EXPLICIT_PATTERNS = [
	{ re: /\b(?:damn|hell|asshole|bastard|pissed|drug|cocaine|blood|kill|murder|demon|sinner)\b/iu, label: 'mature_themes' }
];

function detectExplicitContent(text: string): { flag: ExplicitFlag; reasons: string[] } {
	const reasons: string[] = [];
	for (const p of STRONG_EXPLICIT_PATTERNS) {
		if (p.re.test(text)) reasons.push(p.label);
	}
	if (reasons.length > 0) return { flag: 'viewer_discretion', reasons };
	for (const p of MILD_EXPLICIT_PATTERNS) {
		if (p.re.test(text)) reasons.push(p.label);
	}
	if (reasons.length > 0) return { flag: 'mild', reasons };
	return { flag: 'clean', reasons: [] };
}

function inferArtStyle(haystack: string, intel: MediaIntelligenceRecord | null): string {
	const h = haystack.toLowerCase();
	if (/\b(claymation|stop[\s-]?motion|vintage\s+19[78]0s)\b/u.test(h)) return 'vintage_stop_motion';
	if (/\b(anime|manga|k-pop|kpop|cel[\s-]?shaded)\b/u.test(h)) return 'stylized_anime_pop';
	if (/\b(cyberpunk|neon|synthwave|matrix|glitch|hologram|sci[\s-]?fi|android|code|digital)\b/u.test(h)) {
		return 'cyberpunk_neon_scifi';
	}
	if (/\b(western|outlaw|saloon|cowboy|drifter|frontier)\b/u.test(h)) return 'cinematic_western';
	if (/\b(christmas|holiday|santa|snow|winter|solstice|mistletoe|yule)\b/u.test(h)) return 'festive_holiday_cinema';
	if (/\b(noir|monochrome|shadow|gothic|horror|demon|monster|slither)\b/u.test(h)) return 'dark_noir_cinema';
	if (intel?.colorSaturation === 'monochrome') return 'monochrome_noir';
	if (intel?.visualTone === 'vivid_bright') return 'vivid_pop_visuals';
	if (intel?.visualTone === 'noir_dark') return 'moody_dark_cinema';
	if (intel?.visualTone === 'moody_twilight') return 'atmospheric_twilight';
	return 'contemporary_ai_music_video';
}

function extractVisualMotifs(haystack: string): string[] {
	const motifMap: Array<[RegExp, string]> = [
		[/\b(neon|cyber|laser|hologram|matrix|circuit|code|digital)\b/iu, 'neon_cybernetics'],
		[/\b(star|space|cosmos|planet|galaxy|orbit|moon|sun|jupiter|astral)\b/iu, 'cosmic_space'],
		[/\b(christmas|snow|winter|ice|frost|santa|mistletoe|holiday)\b/iu, 'winter_holiday'],
		[/\b(fire|flame|inferno|ash|ember|burn)\b/iu, 'fire_and_embers'],
		[/\b(ocean|wave|rain|water|storm|wind|sea)\b/iu, 'elemental_water_storm'],
		[/\b(city|street|avenue|concrete|alley|highway|car|road)\b/iu, 'urban_nightscape'],
		[/\b(angel|heaven|prayer|jesus|church|faith|sacred|spirit|soul)\b/iu, 'sacred_spiritual'],
		[/\b(heart|love|kiss|memory|dream|home|farewell|goodbye)\b/iu, 'intimate_emotion'],
		[/\b(warrior|battle|sword|mission|predator|chase|run|reaper)\b/iu, 'action_pursuit'],
		[/\b(ghost|shadow|monster|demon|dark|skull|blood|mirror)\b/iu, 'gothic_supernatural'],
		[/\b(dance|club|party|bass|rhythm|dj|beat|groove)\b/iu, 'dancefloor_energy'],
		[/\b(robot|ai|machine|synthetic|signal|broadcast|screen|archive)\b/iu, 'machine_broadcast']
	];
	const motifs: string[] = [];
	for (const [re, tag] of motifMap) {
		if (re.test(haystack)) motifs.push(tag);
	}
	return motifs;
}

function pickHookQuote(segments: readonly TranscriptSegment[]): string | null {
	const candidates = segments.filter(
		(s) => s.text.length >= 18 && s.text.length <= 120 && s.startSec >= 5
	);
	if (candidates.length === 0) return segments[0]?.text.slice(0, 110) ?? null;
	const mid = candidates[Math.floor(candidates.length * 0.35)] ?? candidates[0];
	return mid.text.slice(0, 120);
}

/** Synthesize a rich Director's Dossier from all available deterministic + Whisper + metadata signals. */
export function synthesizeDirectorDossier(input: {
	record: DeepCatalogRecord;
	intelligence: MediaIntelligenceRecord | null;
	transcript: {
		text: string;
		language: string | null;
		wordCount: number;
		model: string;
		segments: TranscriptSegment[];
	} | null;
}): DirectorDossier {
	const { record, intelligence: intel, transcript } = input;
	const fullText = [
		record.title,
		record.creatorName,
		record.description,
		record.signalSummary ?? '',
		transcript?.text ?? '',
		...record.tags,
		...record.moods,
		...record.themes,
		...record.seasons
	]
		.filter(Boolean)
		.join(' ');

	const artStyle = inferArtStyle(fullText, intel);
	const visualMotifs = extractVisualMotifs(fullText);
	const explicit = detectExplicitContent(`${record.title} ${record.description} ${transcript?.text ?? ''}`);
	const lyricalThemes = extractVisualMotifs(transcript?.text ?? '');
	const hookQuote = transcript ? pickHookQuote(transcript.segments) : null;

	// Infer ideal broadcast slots
	const idealShowSlots: IdealShowSlot[] = [];
	const dur = intel?.durationSeconds ?? record.durationSeconds ?? 180;
	if (record.kind === 'bumper' || dur <= 45) {
		idealShowSlots.push('station_ident');
	} else {
		if (record.seasons.some((s) => /christmas|holiday|winter/iu.test(s)) || /\b(christmas|holiday|santa|winter)\b/iu.test(fullText)) {
			idealShowSlots.push('holiday_special');
		}
		if (intel?.openingCadence === 'cold_open' && (intel.energyBand === 'high' || intel.energyBand === 'upbeat')) {
			idealShowSlots.push('cold_opener');
		}
		if (intel?.energyBand === 'high' || (intel?.bpm ?? 0) >= 125) {
			idealShowSlots.push('energy_spike');
		}
		if (intel?.energyBand === 'chill' || intel?.endingCadence === 'dramatic_tail' || (intel?.bpm ?? 110) <= 85) {
			idealShowSlots.push('midshow_breather');
			idealShowSlots.push('late_night_closer');
		}
		if (dur >= 300 || record.format === 'short_film' || (transcript?.wordCount ?? 0) >= 160) {
			idealShowSlots.push('story_centerpiece');
		}
		if (record.neverAired) {
			idealShowSlots.push('premiere_showcase');
		}
		if (idealShowSlots.length === 0) {
			idealShowSlots.push('story_centerpiece');
		}
	}

	// Recommend FFmpeg xfade visual transitions matching visual tone & cadence
	const recommendedTransitionsIn: VisualTransitionEffectId[] = [];
	const recommendedTransitionsOut: VisualTransitionEffectId[] = [];
	if (artStyle === 'cyberpunk_neon_scifi') {
		recommendedTransitionsIn.push('pixelize', 'hblur', 'radial');
		recommendedTransitionsOut.push('hblur', 'fadewhite', 'pixelize');
	} else if (artStyle === 'festive_holiday_cinema' || artStyle === 'vintage_stop_motion') {
		recommendedTransitionsIn.push('horzopen', 'vertopen', 'fadewhite');
		recommendedTransitionsOut.push('fadewhite', 'smoothdown', 'horzclose');
	} else if (intel?.energyBand === 'high' || intel?.visualPacing === 'frenetic') {
		recommendedTransitionsIn.push('slideleft', 'wipeleft', 'fadewhite');
		recommendedTransitionsOut.push('slideright', 'wiperight', 'hblur');
	} else if (intel?.energyBand === 'chill' || intel?.endingCadence === 'dramatic_tail') {
		recommendedTransitionsIn.push('dissolve', 'fade', 'circleopen');
		recommendedTransitionsOut.push('fadeblack', 'dissolve', 'distance');
	} else {
		recommendedTransitionsIn.push('smoothleft', 'circleopen', 'fade');
		recommendedTransitionsOut.push('smoothright', 'dissolve', 'fadeblack');
	}

	// Emotional arc + trailer window
	const openLabel = intel?.openingCadence === 'cold_open' ? 'instant impact' : intel?.openingCadence === 'ambient_build' ? 'slow atmospheric rise' : 'measured fade-in';
	const peakLabel =
		intel?.energyBand === 'high'
			? 'high-voltage peak'
			: intel?.energyBand === 'upbeat'
				? 'driving rhythmic groove'
				: intel?.energyBand === 'chill'
					? 'intimate meditative glow'
					: 'balanced cinematic flow';
	const closeLabel =
		intel?.endingCadence === 'dramatic_tail'
			? 'resonant emotional tail'
			: intel?.endingCadence === 'hard_stop'
				? 'abrupt punchy stop'
				: 'clean natural fade';
	const emotionalArc = `${openLabel} → ${peakLabel} → ${closeLabel}`;

	const trailerStart = Math.round(dur * 0.35);
	const trailerEnd = Math.min(Math.round(dur), trailerStart + 15);
	const bestTrailerWindow =
		dur >= 20
			? {
					startSec: trailerStart,
					endSec: trailerEnd,
					reason: `Core body peak (${intel?.energyBand ?? 'mid'} energy, ${intel?.visualPacing ?? 'measured'} visual pacing)`
				}
			: null;

	const toneText = intel?.visualTone ? intel.visualTone.replace(/_/gu, ' ') : 'cinematic';
	const bpmText = intel?.bpm ? `${intel.bpm} BPM ` : '';
	const langText = transcript?.language ? ` (${transcript.language.toUpperCase()})` : '';
	const oneLinePitch = `${bpmText}${toneText} ${record.kind === 'bumper' ? 'station bumper' : artStyle.replace(/_/gu, ' ')} by ${record.creatorName}${langText} — ${emotionalArc}.`;

	const notes: string[] = [];
	if (intel?.cutsPerMinute) notes.push(`Visual cut cadence: ${intel.cutsPerMinute.toFixed(1)} cuts/min (${intel.visualPacing ?? 'measured'}).`);
	if (intel?.dominantPalette) notes.push(`Palette: ${intel.dominantPalette.replace(/_/gu, ' ')} (${intel.colorSaturation ?? 'rich'}).`);
	if (transcript && transcript.wordCount > 0) {
		notes.push(`Whisper ${transcript.model}: ${transcript.wordCount} words (${transcript.language ?? 'auto'}).`);
	}
	if (explicit.flag !== 'clean') {
		notes.push(`Advisory: ${explicit.flag} (${explicit.reasons.join(', ')}).`);
	}

	return {
		tier: 'deterministic_v2',
		provider: transcript ? `ffmpeg-v2+${transcript.model}` : 'ffmpeg-v2-dsp',
		artStyle,
		oneLinePitch,
		emotionalArc,
		explicitFlag: explicit.flag,
		explicitReasons: explicit.reasons,
		idealShowSlots,
		recommendedTransitionsIn,
		recommendedTransitionsOut,
		visualMotifs,
		lyricalThemes,
		hookQuote,
		bestTrailerWindow,
		language: transcript?.language ?? null,
		notes
	};
}

function isTrustedMediaUrl(rawUrl: string): boolean {
	try {
		const u = new URL(rawUrl);
		return u.protocol === 'https:';
	} catch {
		return false;
	}
}

async function resolveShowrunnerDownloadUrl(
	item: DeepCatalogRecord,
	session: StoredDesktopShowrunnerSession | null,
	authHeaders: Record<string, string>
): Promise<{ url: string; auth: boolean } | null> {
	const origin = (
		item.primarySourceBaseUrl?.trim() ||
		session?.showrunnerBaseUrl?.trim() ||
		process.env.SHOWRUNNER_BASE_URL?.trim() ||
		''
	).replace(/\/+$/u, '');
	if (!origin) return null;

	const candidates: Array<{ url: string; auth: boolean }> = [];
	if (item.mediaDid && session) {
		candidates.push({
			url: `${origin}/api/media/${encodeURIComponent(item.mediaDid)}/stream`,
			auth: true
		});
	}
	// Presigned R2 URL
	if (item.contentDid && session) {
		try {
			const res = await fetch(
				`${origin}/api/showrunner/branded/presigned-url?contentDid=${encodeURIComponent(item.contentDid)}`,
				{ headers: authHeaders, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12_000) }
			);
			absorbDesktopSetCookieRotation(res, session);
			if (res.ok) {
				const payload = (await res.json().catch(() => null)) as { success?: boolean; url?: string } | null;
				if (payload?.success === true && typeof payload.url === 'string' && isTrustedMediaUrl(payload.url)) {
					candidates.unshift({ url: payload.url, auth: false });
				}
			}
		} catch {
			// continue with direct stream fallbacks
		}
	}
	if (item.contentDid) {
		candidates.push({
			url: `${origin}/api/public/branded/stream?contentDid=${encodeURIComponent(item.contentDid)}`,
			auth: false
		});
	}
	if (item.contentDid && item.contentDid.includes(':content:') && session) {
		const derived = deriveFallbackMediaDid(item.contentDid);
		candidates.push({
			url: `${origin}/api/media/${encodeURIComponent(derived)}/stream`,
			auth: true
		});
	}

	for (const candidate of candidates) {
		try {
			const headers: Record<string, string> = candidate.auth ? { ...authHeaders } : {};
			headers.range = 'bytes=0-0';
			const res = await fetch(candidate.url, {
				method: 'GET',
				headers,
				redirect: 'follow',
				cache: 'no-store',
				signal: AbortSignal.timeout(15_000)
			});
			await res.body?.cancel().catch(() => {});
			if (candidate.auth && session) absorbDesktopSetCookieRotation(res, session);
			const ct = (res.headers.get('content-type') || '').toLowerCase();
			if ((res.status === 200 || res.status === 206) && (ct.startsWith('video/') || ct.includes('octet-stream'))) {
				return candidate;
			}
		} catch {
			// try next candidate
		}
	}
	return null;
}

function isResumableStreamError(err: unknown): boolean {
	const msg = err instanceof Error ? `${err.message} ${String((err as { cause?: unknown }).cause ?? '')}` : String(err);
	return /terminated|content-length|premature close|econnreset|etimedout|socket|cloud_download_stalled|aborted|und_err/iu.test(
		msg
	);
}

export async function downloadToTempScratch(input: {
	url: string;
	auth: boolean;
	authHeaders: Record<string, string>;
	session: StoredDesktopShowrunnerSession | null;
	scratchDir: string;
	fetchImpl?: typeof fetch;
	retryDelayMs?: number;
}): Promise<{ filePath: string; sha256: string; bytes: number }> {
	mkdirSync(input.scratchDir, { recursive: true });
	const tempPath = join(input.scratchDir, `stream-${randomUUID().slice(0, 12)}.mp4`);
	const fetchFn = input.fetchImpl ?? fetch;
	const HARD_CAP_MS = 90 * 60_000;
	const STALL_TIMEOUT_MS = 90_000;
	const MAX_RESUME_ATTEMPTS = 5;
	const hardDeadline = Date.now() + HARD_CAP_MS;

	let expectedTotalBytes: number | null = null;
	let resumed = false;

	try {
		for (let attempt = 0; attempt <= MAX_RESUME_ATTEMPTS; attempt += 1) {
			const remainingHardMs = hardDeadline - Date.now();
			if (remainingHardMs <= 1000) {
				throw new Error('cloud_download_hard_timeout');
			}
			const existingBytes = existsSync(tempPath) ? statSync(tempPath).size : 0;
			if (expectedTotalBytes !== null && existingBytes >= expectedTotalBytes && existingBytes > 0) {
				break;
			}

			const controller = new AbortController();
			const hardTimer = setTimeout(
				() => controller.abort(new Error('cloud_download_hard_timeout')),
				remainingHardMs
			);
			let stallTimer: ReturnType<typeof setTimeout> | null = null;
			const armStall = () => {
				if (stallTimer) clearTimeout(stallTimer);
				stallTimer = setTimeout(
					() => controller.abort(new Error('cloud_download_stalled')),
					STALL_TIMEOUT_MS
				);
			};
			armStall();

			try {
				const headers: Record<string, string> = input.auth ? { ...input.authHeaders } : {};
				if (existingBytes > 0) {
					headers.Range = `bytes=${existingBytes}-`;
				}
				const res = await fetchFn(input.url, {
					method: 'GET',
					headers,
					redirect: 'follow',
					cache: 'no-store',
					signal: controller.signal
				});
				if (input.auth && input.session) absorbDesktopSetCookieRotation(res, input.session);

				if (res.status === 416 && expectedTotalBytes !== null && existingBytes >= expectedTotalBytes) {
					await res.body?.cancel().catch(() => {});
					break;
				}
				if (!res.ok || !res.body) {
					await res.body?.cancel().catch(() => {});
					throw new Error(`cloud_download_http_${res.status}`);
				}

				const isPartial = res.status === 206 && existingBytes > 0;
				if (isPartial) {
					const contentRange = res.headers.get('content-range') || '';
					const m = contentRange.match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/iu);
					if (m && Number(m[1]) !== existingBytes) {
						await res.body.cancel().catch(() => {});
						throw new Error(`cloud_download_range_mismatch_${m[1]}_expected_${existingBytes}`);
					}
					if (m && m[3] !== '*') {
						const parsedTotal = Number(m[3]);
						if (Number.isFinite(parsedTotal) && parsedTotal > 0) expectedTotalBytes = parsedTotal;
					}
					resumed = true;
				} else {
					const cl = Number(res.headers.get('content-length') || '');
					if (Number.isFinite(cl) && cl > 0) expectedTotalBytes = cl;
				}

				const hash = !isPartial ? createHash('sha256') : null;
				let streamBytes = 0;
				const writer = createWriteStream(tempPath, { flags: isPartial ? 'a' : 'w' });
				const nodeStream = Readable.fromWeb(
					res.body as unknown as import('node:stream/web').ReadableStream
				);
				nodeStream.on('data', (chunk: Buffer) => {
					armStall();
					hash?.update(chunk);
					streamBytes += chunk.length;
				});

				await pipeline(nodeStream, writer);
				const diskBytes = existsSync(tempPath) ? statSync(tempPath).size : 0;

				// If server ended cleanly early (short of expected Content-Length), resume the remaining tail
				if (expectedTotalBytes !== null && diskBytes < expectedTotalBytes && attempt < MAX_RESUME_ATTEMPTS) {
					resumed = true;
					const waitMs = input.retryDelayMs ?? Math.min(8_000, 1500 * (attempt + 1));
					if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
					continue;
				}

				const finalSha = !resumed && hash ? hash.digest('hex') : await computeFileSha256(tempPath);
				return { filePath: tempPath, sha256: finalSha, bytes: diskBytes || streamBytes };
			} catch (err) {
				const diskBytes = existsSync(tempPath) ? statSync(tempPath).size : 0;
				const canResume =
					attempt < MAX_RESUME_ATTEMPTS &&
					diskBytes > 0 &&
					Date.now() < hardDeadline - 5000 &&
					isResumableStreamError(err);
				if (!canResume) {
					throw err;
				}
				resumed = true;
				const waitMs = input.retryDelayMs ?? Math.min(10_000, 1500 * (attempt + 1));
				if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
			} finally {
				clearTimeout(hardTimer);
				if (stallTimer) clearTimeout(stallTimer);
			}
		}

		const finalBytes = existsSync(tempPath) ? statSync(tempPath).size : 0;
		if (finalBytes <= 0 || (expectedTotalBytes !== null && finalBytes < expectedTotalBytes)) {
			throw new Error('cloud_download_incomplete_after_resumes');
		}
		const finalSha = await computeFileSha256(tempPath);
		return { filePath: tempPath, sha256: finalSha, bytes: finalBytes };
	} catch (err) {
		rmSync(tempPath, { force: true });
		throw err;
	}
}

export interface DeepAnalyzeBatchOptions {
	artifactRoot: string;
	outDir: string;
	contextualItems: readonly ContextualCatalogItem[];
	localPathById?: Map<string, string>;
	scope?: 'showrunner_cloud' | 'on_disk' | 'all';
	/** Queue ordering: historical oldest-first, newest-first, or shortest-first (legacy default). */
	sortOrder?: 'chronological_asc' | 'newest_first' | 'shortest_first';
	/** Optional case-insensitive source filter (e.g. `musicvideoshow.ai` or `showrunner:aimv`). */
	sourceFilter?: string;
	limit?: number;
	concurrency?: number;
	includeWhisper?: boolean;
	includeContactSheet?: boolean;
	force?: boolean;
	itemKeys?: readonly string[];
	excludeKeys?: readonly string[];
	onProgress?: (event: {
		completed: number;
		total: number;
		itemKey: string;
		title: string;
		status: 'ok' | 'failed';
		detail?: string;
	}) => void;
}

export interface DeepAnalyzeBatchResult {
	ok: true;
	scope: string;
	tier1Synced: number;
	candidatesFound: number;
	processedCount: number;
	succeededCount: number;
	failedCount: number;
	remainingCount: number;
	whisperAvailable: boolean;
	whisperModel: string | null;
	succeeded: Array<{
		itemKey: string;
		title: string;
		creatorName: string;
		sha256: string | null;
		sourceMode: 'local_disk' | 'cloud_stream_evict';
		bpm: number | null;
		energyBand: string | null;
		visualTone: string | null;
		dominantPalette: string | null;
		transcriptWords: number;
		transcriptLanguage: string | null;
		explicitFlag: ExplicitFlag;
		contactSheetPath: string | null;
	}>;
	failed: Array<{ itemKey: string; title: string; error: string }>;
	coverage: DeepCatalogCoverageSummary;
}

const activeDeepAnalysisKeys = new Set<string>();
let activeDeepBatchCount = 0;

/** True while any deep catalog analysis batch is actively running in this process. */
export function isDeepCatalogBatchRunning(): boolean {
	return activeDeepBatchCount > 0;
}

export async function runDeepCatalogAnalysisBatch(
	options: DeepAnalyzeBatchOptions
): Promise<DeepAnalyzeBatchResult> {
	activeDeepBatchCount += 1;
	const claimedKeys: string[] = [];
	const scope = options.scope ?? 'showrunner_cloud';
	const limit = Math.max(1, Math.min(300, options.limit ?? 25));
	const concurrency = Math.max(1, Math.min(4, options.concurrency ?? 2));
	const includeWhisper = options.includeWhisper !== false;
	const includeContactSheet = options.includeContactSheet !== false;
	const force = options.force === true;

	const store = new CatalogIntelligenceStore(catalogIntelligenceDbPath(options.artifactRoot));
	const scratchDir = join(options.artifactRoot, '.deep-analysis-scratch');
	mkdirSync(scratchDir, { recursive: true });
	// Prune any orphaned temp files older than 2 hours from prior interrupted runs
	const orphanCutoffMs = Date.now() - 2 * 3600_000;
	try {
		for (const entry of readdirSync(scratchDir)) {
			const p = join(scratchDir, entry);
			try {
				if (statSync(p).mtimeMs < orphanCutoffMs) rmSync(p, { force: true });
			} catch {
				// ignore race
			}
		}
	} catch {
		// ignore
	}

	try {
		// Tier 1 fusion: always sync latest unified metadata first
		const { upserted: tier1Synced } = store.upsertFromContextualItems(options.contextualItems);

		// Build fast lookup for local paths & historical uploadedAt timestamps
		const localPathByKey = new Map<string, string>();
		const uploadedAtByKey = new Map<string, number>();
		for (const item of options.contextualItems) {
			const candidatePath =
				(item.localPath && existsSync(item.localPath) ? item.localPath : null) ??
				(item.brandedPath && existsSync(item.brandedPath) ? item.brandedPath : null) ??
				(item.localCatalogId ? options.localPathById?.get(item.localCatalogId) ?? null : null);
			if (candidatePath && existsSync(candidatePath)) {
				localPathByKey.set(item.key, candidatePath);
				if (item.contentDid) localPathByKey.set(item.contentDid, candidatePath);
			}
			if (item.uploadedAt) {
				const ts = Date.parse(item.uploadedAt);
				if (Number.isFinite(ts)) {
					uploadedAtByKey.set(item.key, ts);
					if (item.contentDid) uploadedAtByKey.set(item.contentDid, ts);
				}
			}
		}

		const whisperCaps = resolveWhisperCapabilities();
		const whisperActive = includeWhisper && Boolean(whisperCaps.whisperBin && whisperCaps.modelPath);

		const allRecords = store.listAll();
		const explicitKeys = options.itemKeys?.length ? new Set(options.itemKeys) : null;
		const excludedKeys = options.excludeKeys?.length ? new Set(options.excludeKeys) : null;
		const sourceFilterNeedle = options.sourceFilter?.trim().toLowerCase() || '';

		const candidates = allRecords.filter((rec) => {
			if (activeDeepAnalysisKeys.has(rec.itemKey)) {
				return false;
			}
			if (excludedKeys && (excludedKeys.has(rec.itemKey) || (rec.contentDid && excludedKeys.has(rec.contentDid)))) {
				return false;
			}
			if (explicitKeys && !explicitKeys.has(rec.itemKey) && (!rec.contentDid || !explicitKeys.has(rec.contentDid))) {
				return false;
			}
			if (sourceFilterNeedle) {
				const hay = [
					rec.primarySourceName,
					rec.primarySourceBaseUrl ?? '',
					rec.primarySourceType,
					...rec.sourceIds
				]
					.join(' ')
					.toLowerCase();
				if (!hay.includes(sourceFilterNeedle)) return false;
			}
			const isShowrunner =
				rec.primarySourceType === 'showrunner' ||
				rec.sourceIds.some((s) => s.startsWith('showrunner:'));
			const hasLocalFile = Boolean(
				localPathByKey.get(rec.itemKey) || (rec.contentDid ? localPathByKey.get(rec.contentDid) : null)
			);
			if (scope === 'showrunner_cloud' && !isShowrunner) return false;
			if (scope === 'on_disk' && !hasLocalFile) return false;

			if (force) return true;
			const needsDspOrVisual = rec.visualAnalysisVersion < 2 || !rec.analyzedDspAt;
			const needsSheet = includeContactSheet && (!rec.contactSheetPath || !existsSync(rec.contactSheetPath));
			const needsTranscript = whisperActive && !rec.analyzedTranscriptAt;
			const needsDossier = rec.dossierTier === 'none';
			return needsDspOrVisual || needsSheet || needsTranscript || needsDossier;
		});

		const sortOrder = options.sortOrder ?? 'shortest_first';
		const isAimvsRecord = (rec: DeepCatalogRecord): number => {
			const hay = `${rec.primarySourceName} ${rec.primarySourceBaseUrl ?? ''} ${rec.sourceIds.join(' ')}`.toLowerCase();
			return hay.includes('musicvideoshow') || hay.includes('showrunner:aimv') ? 0 : 1;
		};
		const timestampFor = (rec: DeepCatalogRecord): number | null => {
			const hit =
				uploadedAtByKey.get(rec.itemKey) ??
				(rec.contentDid ? uploadedAtByKey.get(rec.contentDid) : undefined);
			return typeof hit === 'number' && Number.isFinite(hit) ? hit : null;
		};

		candidates.sort((a, b) => {
			if (sortOrder === 'chronological_asc') {
				const aAimvs = isAimvsRecord(a);
				const bAimvs = isAimvsRecord(b);
				if (aAimvs !== bAimvs) return aAimvs - bAimvs;
				const aTs = timestampFor(a) ?? Number.MAX_SAFE_INTEGER;
				const bTs = timestampFor(b) ?? Number.MAX_SAFE_INTEGER;
				if (aTs !== bTs) return aTs - bTs;
				return a.itemKey.localeCompare(b.itemKey);
			}
			if (sortOrder === 'newest_first') {
				const aTs = timestampFor(a) ?? 0;
				const bTs = timestampFor(b) ?? 0;
				if (aTs !== bTs) return bTs - aTs;
				return a.itemKey.localeCompare(b.itemKey);
			}
			// Default shortest_first: instant local-disk items first, then shorter cloud videos
			const aLocal =
				localPathByKey.has(a.itemKey) || (a.contentDid ? localPathByKey.has(a.contentDid) : false) ? 0 : 1;
			const bLocal =
				localPathByKey.has(b.itemKey) || (b.contentDid ? localPathByKey.has(b.contentDid) : false) ? 0 : 1;
			if (aLocal !== bLocal) return aLocal - bLocal;
			const aDur = a.durationSeconds ?? 240;
			const bDur = b.durationSeconds ?? 240;
			return aDur - bDur;
		});

		const selected = candidates.slice(0, limit);
		for (const rec of selected) {
			activeDeepAnalysisKeys.add(rec.itemKey);
			claimedKeys.push(rec.itemKey);
		}
		const remainingCount = Math.max(0, candidates.length - selected.length);

		// Refresh Showrunner desktop auth once upfront
		const storedSession = readStoredDesktopSession();
		const ensured = storedSession
			? await ensureFreshDesktopSession({ session: storedSession }).catch(() => null)
			: null;
		const freshSession = ensured && ensured.ok ? ensured.session : storedSession;
		const authHeaders: Record<string, string> = freshSession ? buildDesktopAuthHeaders(freshSession) : {};

		let completedCounter = 0;
		const enrichmentPatches: EnrichedMetadataPatch[] = [];
		const succeeded: DeepAnalyzeBatchResult['succeeded'] = [];
		const failed: DeepAnalyzeBatchResult['failed'] = [];

		const batchResults = await runBatchIsolated(
			selected,
			async (rec) => {
				const localFile =
					localPathByKey.get(rec.itemKey) ??
					(rec.contentDid ? localPathByKey.get(rec.contentDid) : undefined) ??
					null;
				let tempDownloadPath: string | null = null;
				let workFilePath: string;
				let sha256: string;
				let sourceMode: 'local_disk' | 'cloud_stream_evict';

				try {
					if (localFile && existsSync(localFile)) {
						workFilePath = localFile;
						sha256 =
							rec.sha256 && /^[a-f0-9]{64}$/u.test(rec.sha256)
								? rec.sha256
								: await computeFileSha256(localFile);
						sourceMode = 'local_disk';
					} else {
						const itemAuthHeaders = freshSession ? buildDesktopAuthHeaders(freshSession) : authHeaders;
						const target = await resolveShowrunnerDownloadUrl(rec, freshSession, itemAuthHeaders);
						if (!target) {
							throw new Error('cloud_stream_unavailable');
						}
						const dl = await downloadToTempScratch({
							url: target.url,
							auth: target.auth,
							authHeaders: itemAuthHeaders,
							session: freshSession,
							scratchDir
						});
						tempDownloadPath = dl.filePath;
						workFilePath = dl.filePath;
						sha256 = dl.sha256;
						sourceMode = 'cloud_stream_evict';
					}

					const probe = await probeMediaStreams(workFilePath);
					const durationSeconds = probe.durationSeconds ?? rec.durationSeconds ?? 180;

					// Tier 2: Full FFmpeg Audio DSP + Visual Cinematography v2
					let intelligence =
						!force ? await readCachedMediaIntelligence(options.artifactRoot, sha256) : null;
					if (!intelligence || (intelligence.visualAnalysisVersion ?? 0) < 2) {
						intelligence = await analyzeMediaIntelligence({
							filePath: workFilePath,
							sha256,
							durationSeconds,
							artifactRoot: options.artifactRoot,
							hasAudio: probe.hasAudio,
							deepVisual: true,
							metadataText: `${rec.title} ${rec.creatorName} ${rec.description} ${rec.genre} ${rec.tags.join(' ')}`,
							force
						});
					}

					// Tier 2.5a: 3x3 1440x810 Timestamped Keyframe Contact Sheet (~120 KB durable)
					const contactSheetPath = includeContactSheet
						? await generateKeyframeContactSheet({
								filePath: workFilePath,
								sha256,
								durationSeconds,
								artifactRoot: options.artifactRoot,
								force
							})
						: rec.contactSheetPath;

					// Tier 2.5b: Local Whisper `small` Multilingual Lyric & Speech Transcript
					const transcript =
						whisperActive && (force || !rec.analyzedTranscriptAt)
							? await transcribeWithLocalWhisper({
									filePath: workFilePath,
									scratchDir,
									hasAudio: probe.hasAudio
								})
							: rec.analyzedTranscriptAt
								? {
										text: rec.transcriptText ?? '',
										language: rec.transcriptLanguage,
										wordCount: rec.transcriptWordCount,
										model: rec.transcriptModel ?? whisperCaps.modelName ?? 'whisper',
										segments: rec.transcriptSegments
									}
								: null;

					// Tier 3: Director's Dossier Synthesis
					const dossier = synthesizeDirectorDossier({
						record: { ...rec, sha256, durationSeconds },
						intelligence,
						transcript
					});

					const saved = store.saveDeepAnalysis({
						itemKey: rec.itemKey,
						sha256,
						probe,
						intelligence,
						contactSheetPath,
						transcript,
						dossier
					});

					return { saved, intelligence, dossier, sourceMode };
				} finally {
					// Stream-Analyze-Evict: ALWAYS remove temporary downloaded MP4 immediately!
					if (tempDownloadPath) {
						rmSync(tempDownloadPath, { force: true });
					}
				}
			},
			{ concurrency }
		);

		for (const res of batchResults) {
			completedCounter += 1;
			if (res.ok) {
				const { saved, intelligence, dossier, sourceMode } = res.value;
				succeeded.push({
					itemKey: saved.itemKey,
					title: saved.title,
					creatorName: saved.creatorName,
					sha256: saved.sha256,
					sourceMode,
					bpm: saved.bpm,
					energyBand: saved.energyBand,
					visualTone: saved.visualTone,
					dominantPalette: saved.dominantPalette,
					transcriptWords: saved.transcriptWordCount,
					transcriptLanguage: saved.transcriptLanguage,
					explicitFlag: saved.explicitFlag,
					contactSheetPath: saved.contactSheetPath
				});
				enrichmentPatches.push({
					sha256: saved.sha256,
					contentDid: saved.contentDid,
					localCatalogId: saved.localCatalogId,
					title: saved.title,
					creatorName: saved.creatorName,
					intelligence,
					editorialTags: [
						dossier.artStyle,
						...dossier.idealShowSlots,
						...(dossier.explicitFlag !== 'clean' ? [`advisory:${dossier.explicitFlag}`] : []),
						...(saved.transcriptLanguage ? [`lang:${saved.transcriptLanguage}`] : [])
					],
					themes: [...saved.themes, ...dossier.lyricalThemes],
					moods: saved.moods,
					seasons: saved.seasons,
					suitability: dossier.idealShowSlots,
					narrativeSummary: dossier.oneLinePitch,
					cinematicNote: dossier.notes.join(' ')
				});
				options.onProgress?.({
					completed: completedCounter,
					total: selected.length,
					itemKey: saved.itemKey,
					title: saved.title,
					status: 'ok'
				});
			} else {
				const errMsg = res.error.message || res.error.code;
				failed.push({
					itemKey: res.item.itemKey,
					title: res.item.title,
					error: errMsg
				});
				options.onProgress?.({
					completed: completedCounter,
					total: selected.length,
					itemKey: res.item.itemKey,
					title: res.item.title,
					status: 'failed',
					detail: errMsg
				});
			}
		}

		if (enrichmentPatches.length > 0) {
			await batchUpsertEnrichedMetadata(options.outDir, enrichmentPatches).catch(() => {});
		}

		const coverage = store.getCoverageSummary();
		return {
			ok: true,
			scope,
			tier1Synced,
			candidatesFound: candidates.length,
			processedCount: selected.length,
			succeededCount: succeeded.length,
			failedCount: failed.length,
			remainingCount,
			whisperAvailable: whisperActive,
			whisperModel: whisperCaps.modelName,
			succeeded,
			failed,
			coverage
		};
	} finally {
		for (const key of claimedKeys) {
			activeDeepAnalysisKeys.delete(key);
		}
		activeDeepBatchCount = Math.max(0, activeDeepBatchCount - 1);
		store.close();
	}
}
