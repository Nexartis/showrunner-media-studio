// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';
import {
	buildAssDocument,
	buildCaptionExtractArgs,
	buildCaptionTranscriptionArgs,
	dropEmptySrtCues,
	escapeAssText,
	formatAssTime,
	parseSrt
} from '$lib/server/quality/captions';

describe('finishing captions adapter', () => {
	it('builds shell-free extraction and whisper.cpp argument vectors', () => {
		expect(buildCaptionExtractArgs('/media/raw clip.mp4', '/work/captions.wav')).toEqual([
			'-y',
			'-hide_banner',
			'-nostats',
			'-loglevel',
			'error',
			'-i',
			'/media/raw clip.mp4',
			'-ar',
			'16000',
			'-ac',
			'1',
			'-vn',
			'/work/captions.wav'
		]);
		expect(
			buildCaptionTranscriptionArgs({
				modelFile: '/models/ggml-base.en.bin',
				wavFile: '/work/captions.wav',
				outputPrefix: '/work/captions'
			})
		).toEqual([
			'-m',
			'/models/ggml-base.en.bin',
			'-f',
			'/work/captions.wav',
			'-osrt',
			'-ml',
			'1',
			'-sow',
			'-of',
			'/work/captions'
		]);
	});

	it('drops empty whisper cues and emits deterministic karaoke ASS', () => {
		const normalized = dropEmptySrtCues(
			'1\n00:00:00,000 --> 00:00:00,050\n\n2\n00:00:00,500 --> 00:00:02,000\nAIMVS {signal}\\path'
		);
		expect(normalized.dropped).toBe(1);
		const cues = parseSrt(normalized.srt);
		expect(cues).toEqual([{ startMs: 500, endMs: 2_000, text: 'AIMVS {signal}\\path' }]);
		expect(formatAssTime(3_723_450)).toBe('1:02:03.45');
		expect(escapeAssText('A{B}\\C\nD')).toBe('A\\{B\\}\\\\C\\ND');
		const document = buildAssDocument({
			cues,
			width: 1920,
			height: 1080,
			fontFamily: 'Inter'
		});
		expect(document).toContain('PlayResX: 1920');
		expect(document).toContain('Style: Default,Inter,64');
		expect(document).toContain('{\\k150}AIMVS \\{signal\\}\\\\path');
	});

	it('refuses invalid or contentless transcripts', () => {
		expect(() => parseSrt('not captions')).toThrow(/captions_srt_empty/);
		expect(() => parseSrt('1\n00:00:02,000 --> 00:00:01,000\nbackwards')).toThrow(
			/captions_srt_duration_invalid/
		);
		expect(() =>
			buildCaptionTranscriptionArgs({ modelFile: '', wavFile: 'audio.wav', outputPrefix: 'out' })
		).toThrow(/captions_modelFile_invalid/);
	});
});
