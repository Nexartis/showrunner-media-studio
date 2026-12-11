// SPDX-License-Identifier: MIT
/** Protocol-neutral caption preparation harvested from the labeler prototype. */
export type CaptionModelTier = 'base' | 'small';

export interface CaptionCue {
	startMs: number;
	endMs: number;
	text: string;
}

export function buildCaptionExtractArgs(inputFile: string, wavFile: string): string[] {
	if (!inputFile.trim() || !wavFile.trim() || inputFile.includes('\0') || wavFile.includes('\0'))
		throw new Error('captions_extract_path_invalid');
	return [
		'-y',
		'-hide_banner',
		'-nostats',
		'-loglevel',
		'error',
		'-i',
		inputFile,
		'-ar',
		'16000',
		'-ac',
		'1',
		'-vn',
		wavFile
	];
}

export function buildCaptionTranscriptionArgs(input: {
	modelFile: string;
	wavFile: string;
	outputPrefix: string;
}): string[] {
	for (const [name, value] of Object.entries(input)) {
		if (!value.trim() || value.includes('\0')) throw new Error(`captions_${name}_invalid`);
	}
	return [
		'-m',
		input.modelFile,
		'-f',
		input.wavFile,
		'-osrt',
		'-ml',
		'1',
		'-sow',
		'-of',
		input.outputPrefix
	];
}

function timestampMs(parts: readonly string[]): number {
	const [hours, minutes, seconds, milliseconds] = parts.map(Number);
	return ((hours * 60 + minutes) * 60 + seconds) * 1000 + milliseconds;
}

export function dropEmptySrtCues(srt: string): { srt: string; dropped: number } {
	const blocks = srt
		.replace(/^\uFEFF/u, '')
		.trim()
		.split(/\r?\n\r?\n/u);
	const kept: string[] = [];
	let dropped = 0;
	for (const block of blocks) {
		const lines = block.split(/\r?\n/u).filter(Boolean);
		if (lines.length === 0) continue;
		const timingIndex = /^\d+$/u.test(lines[0] ?? '') ? 1 : 0;
		const hasTiming = /\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[,.]\d{3}/u.test(
			lines[timingIndex] ?? ''
		);
		if (
			hasTiming &&
			!lines
				.slice(timingIndex + 1)
				.join('\n')
				.trim()
		) {
			dropped += 1;
			continue;
		}
		kept.push(block);
	}
	return { srt: kept.join('\n\n'), dropped };
}

export function parseSrt(srt: string): CaptionCue[] {
	const blocks = srt
		.replace(/^\uFEFF/u, '')
		.trim()
		.split(/\r?\n\r?\n/u);
	const cues: CaptionCue[] = [];
	for (const block of blocks) {
		const lines = block.split(/\r?\n/u).filter(Boolean);
		if (lines.length < 2) continue;
		const timingIndex = /^\d+$/u.test(lines[0] ?? '') ? 1 : 0;
		const match = lines[timingIndex]?.match(
			/(\d{2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/u
		);
		if (!match) throw new Error('captions_srt_timing_invalid');
		const startMs = timestampMs(match.slice(1, 5));
		const endMs = timestampMs(match.slice(5, 9));
		if (endMs <= startMs) throw new Error('captions_srt_duration_invalid');
		const text = lines
			.slice(timingIndex + 1)
			.join('\n')
			.trim();
		if (!text) throw new Error('captions_srt_cue_empty');
		cues.push({ startMs, endMs, text });
	}
	if (cues.length === 0) throw new Error('captions_srt_empty');
	return cues;
}

export function formatAssTime(milliseconds: number): string {
	if (!Number.isFinite(milliseconds) || milliseconds < 0)
		throw new Error('captions_ass_time_invalid');
	const centiseconds = Math.round(milliseconds / 10);
	const hours = Math.floor(centiseconds / 360_000);
	const minutes = Math.floor(centiseconds / 6_000) % 60;
	const seconds = Math.floor(centiseconds / 100) % 60;
	const remainder = centiseconds % 100;
	return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(remainder).padStart(2, '0')}`;
}

export function escapeAssText(value: string): string {
	return value
		.replaceAll('\\', '\\\\')
		.replaceAll('{', '\\{')
		.replaceAll('}', '\\}')
		.replace(/\r?\n/gu, '\\N');
}

export function buildAssDocument(input: {
	cues: readonly CaptionCue[];
	width: number;
	height: number;
	fontFamily: string;
}): string {
	if (input.cues.length === 0) throw new Error('captions_ass_cues_empty');
	if (
		!Number.isSafeInteger(input.width) ||
		!Number.isSafeInteger(input.height) ||
		input.width <= 0 ||
		input.height <= 0
	)
		throw new Error('captions_ass_dimensions_invalid');
	if (!/^[A-Za-z0-9 _-]+$/u.test(input.fontFamily)) throw new Error('captions_ass_font_invalid');
	const events = input.cues
		.map((cue) => {
			const duration = Math.max(1, Math.round((cue.endMs - cue.startMs) / 10));
			return `Dialogue: 0,${formatAssTime(cue.startMs)},${formatAssTime(cue.endMs)},Default,,0,0,0,,{\\k${duration}}${escapeAssText(cue.text)}`;
		})
		.join('\n');
	return `[Script Info]\nScriptType: v4.00+\nPlayResX: ${input.width}\nPlayResY: ${input.height}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,${input.fontFamily},64,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,3,0,2,40,40,80,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${events}\n`;
}
