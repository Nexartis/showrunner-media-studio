// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import type { AudioFeatureFrame } from './audio-features.ts';
export const AUDIO_DETAIL_ENGINE = 'aimvs-pcm-detail/v1';
export const AUDIO_DETAIL_SAMPLE_RATE = 8000;
export const AUDIO_DETAIL_HOP_SECONDS = 0.01;
/** Sample indices refer to the declared resampled analysis clock, from source origin. */
export interface AudioDetail {
	schema: 'aimvs-audio-detail/v1';
	id: string;
	sha256: string;
	engine: typeof AUDIO_DETAIL_ENGINE;
	sourceSha256: string;
	sampleRate: number;
	hopSeconds: number;
	startSample: number;
	endSample: number;
	startSeconds: number;
	endSeconds: number;
	durationSeconds: number;
	waveform: Array<[number, number]>;
	frames: AudioFeatureFrame[];
}
export function validateAudioDetail(value: unknown): asserts value is AudioDetail {
	const x = value as AudioDetail;
	if (
		!x ||
		x.schema !== 'aimvs-audio-detail/v1' ||
		x.engine !== AUDIO_DETAIL_ENGINE ||
		![x.id, x.sha256, x.sourceSha256].every(
			(s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
		) ||
		x.sampleRate !== AUDIO_DETAIL_SAMPLE_RATE ||
		x.hopSeconds !== AUDIO_DETAIL_HOP_SECONDS ||
		!Number.isSafeInteger(x.startSample) ||
		!Number.isSafeInteger(x.endSample) ||
		x.startSample < 0 ||
		x.endSample <= x.startSample ||
		x.endSample > 86400 * x.sampleRate ||
		x.endSample - x.startSample > 120 * x.sampleRate ||
		![x.startSeconds, x.endSeconds, x.durationSeconds].every(Number.isFinite) ||
		x.startSeconds !== x.startSample / x.sampleRate ||
		x.endSeconds !== x.endSample / x.sampleRate ||
		x.durationSeconds !== (x.endSample - x.startSample) / x.sampleRate ||
		!Array.isArray(x.frames) ||
		!Array.isArray(x.waveform) ||
		x.frames.length !== Math.ceil((x.endSample - x.startSample) / 80) ||
		x.waveform.length !== x.frames.length
	)
		throw new Error('audio_detail_invalid');
	for (let i = 0; i < x.frames.length; i++) {
		const frame = x.frames[i],
			wave = x.waveform[i];
		if (
			!Number.isFinite(frame.timeSeconds) ||
			Math.abs(frame.timeSeconds - (x.startSample + i * 80) / x.sampleRate) > 1e-9 ||
			!['rms', 'peak', 'low', 'mid', 'high', 'onset'].every((k) => {
				const n = frame[k as keyof AudioFeatureFrame];
				return Number.isFinite(n) && n >= 0 && n <= 2;
			}) ||
			!Array.isArray(wave) ||
			wave.length !== 2 ||
			!wave.every((n) => Number.isFinite(n) && n >= -1 && n <= 1) ||
			wave[0] > wave[1]
		)
			throw new Error('audio_detail_invalid');
	}
}
