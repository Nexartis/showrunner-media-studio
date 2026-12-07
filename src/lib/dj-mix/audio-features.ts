// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/** Measured PCM features; energy-rise onsets are not a beat grid or lyric evidence. */
export const AUDIO_FEATURE_ENGINE = 'aimvs-pcm-bands/v1';
export const REACTIVE_OVERLAY_COLOR = '#ffb366';
export const ANALYSIS_SAMPLE_RATE = 8000;
export const ANALYSIS_HOP_SECONDS = 0.1;
export type ReactivePreset = 'amber-glow' | 'pulse';
export interface AudioFeatureFrame {
	timeSeconds: number;
	rms: number;
	peak: number;
	low: number;
	mid: number;
	high: number;
	onset: number;
}
export interface AudioAnalysis {
	id: string;
	sha256: string;
	engine: typeof AUDIO_FEATURE_ENGINE;
	sourceSha256: string;
	durationSeconds: number;
	sampleRate: number;
	hopSeconds: number;
	waveform: Array<[number, number]>;
	frames: AudioFeatureFrame[];
}

export type AudioFeatureArtifact = AudioAnalysis;

/** Streaming accumulator keeps only 10 measured windows/second, not an hour of PCM. */
export function createAudioFeatureAccumulator(sampleRate = ANALYSIS_SAMPLE_RATE) {
	const hop = Math.round(sampleRate * ANALYSIS_HOP_SECONDS);
	const lowAlpha = 1 - Math.exp((-2 * Math.PI * 180) / sampleRate);
	const highAlpha = 1 - Math.exp((-2 * Math.PI * 2000) / sampleRate);
	let lowState = 0;
	let highState = 0;
	let count = 0;
	let total = 0;
	let square = 0;
	let lowSquare = 0;
	let midSquare = 0;
	let highSquare = 0;
	let minimum = 0;
	let maximum = 0;
	let priorRms = 0;
	const frames: AudioFeatureFrame[] = [];
	const waveform: Array<[number, number]> = [];
	const flush = () => {
		if (count === 0) return;
		const rms = Math.sqrt(square / count);
		frames.push({
			timeSeconds: (total - count) / sampleRate,
			rms,
			peak: Math.max(-minimum, maximum),
			low: Math.sqrt(lowSquare / count),
			mid: Math.sqrt(midSquare / count),
			high: Math.sqrt(highSquare / count),
			onset: Math.max(0, rms - priorRms)
		});
		waveform.push([minimum, maximum]);
		priorRms = rms;
		count = square = lowSquare = midSquare = highSquare = minimum = maximum = 0;
	};
	return {
		push(samples: Iterable<number>) {
			for (const raw of samples) {
				const x = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
				lowState += lowAlpha * (x - lowState);
				highState += highAlpha * (x - highState);
				const mid = highState - lowState;
				const high = x - highState;
				square += x * x;
				lowSquare += lowState * lowState;
				midSquare += mid * mid;
				highSquare += high * high;
				minimum = Math.min(minimum, x);
				maximum = Math.max(maximum, x);
				count += 1;
				total += 1;
				if (count === hop) flush();
			}
		},
		finish() {
			flush();
			return {
				durationSeconds: total / sampleRate,
				sampleRate,
				hopSeconds: ANALYSIS_HOP_SECONDS,
				waveform,
				frames
			};
		}
	};
}

export function validateAudioAnalysis(value: unknown): asserts value is AudioAnalysis {
	const x = value as AudioAnalysis;
	if (
		!x ||
		x.engine !== AUDIO_FEATURE_ENGINE ||
		!/^[a-f0-9]{64}$/.test(x.id) ||
		!/^[a-f0-9]{64}$/.test(x.sha256) ||
		!/^[a-f0-9]{64}$/.test(x.sourceSha256) ||
		x.sampleRate !== ANALYSIS_SAMPLE_RATE ||
		x.hopSeconds !== ANALYSIS_HOP_SECONDS ||
		!Number.isFinite(x.durationSeconds) ||
		x.durationSeconds <= 0 ||
		x.durationSeconds > 86400 ||
		!Array.isArray(x.frames) ||
		x.frames.length === 0 ||
		x.frames.length > 864001 ||
		!Array.isArray(x.waveform) ||
		x.waveform.length !== x.frames.length
	) {
		throw new Error('audio_analysis_invalid');
	}
	for (let i = 0; i < x.frames.length; i += 1) {
		const f = x.frames[i];
		if (
			Math.abs(f.timeSeconds - i * x.hopSeconds) > 0.00001 ||
			!['rms', 'peak', 'low', 'mid', 'high', 'onset'].every(
				(k) =>
					Number.isFinite(f[k as keyof AudioFeatureFrame]) &&
					f[k as keyof AudioFeatureFrame] >= 0 &&
					f[k as keyof AudioFeatureFrame] <= 2
			) ||
			!Array.isArray(x.waveform[i]) ||
			x.waveform[i].length !== 2 ||
			!x.waveform[i].every(Number.isFinite)
		) {
			throw new Error('audio_analysis_invalid');
		}
	}
}

/** One deterministic held envelope, evaluated identically by browser and FFmpeg. */
export function reactiveOpacityEnvelope(
	analysis: AudioAnalysis,
	preset: ReactivePreset,
	intensity: number
): number[] {
	const safeIntensity = Math.max(0, Math.min(1, intensity));
	const values = analysis.frames.map((f) =>
		preset === 'amber-glow' ? f.low : Math.max(f.rms, f.onset * 3)
	);
	const ceiling = values.reduce((maximum, value) => Math.max(maximum, value), 0.0001);
	let smoothed = 0;
	return values.map((v) => {
		const target = v / ceiling;
		const coefficient = target > smoothed ? 0.45 : 0.12;
		smoothed += coefficient * (target - smoothed);
		return Math.round(Math.min(0.12, smoothed * 0.12 * safeIntensity) * 1e6) / 1e6;
	});
}

const envelopes = new WeakMap<AudioAnalysis, Map<string, number[]>>();
export function reactiveOpacityAt(
	analysis: AudioAnalysis,
	timeSeconds: number,
	preset: ReactivePreset,
	intensity: number
): number {
	if (!Number.isFinite(timeSeconds) || timeSeconds < 0 || timeSeconds >= analysis.durationSeconds)
		return 0;
	let cache = envelopes.get(analysis);
	if (!cache) {
		cache = new Map();
		envelopes.set(analysis, cache);
	}
	const key = `${preset}:${intensity}`;
	let values = cache.get(key);
	if (!values) {
		values = reactiveOpacityEnvelope(analysis, preset, intensity);
		cache.set(key, values);
	}
	return (
		values[Math.min(values.length - 1, Math.floor((timeSeconds + 1e-8) / analysis.hopSeconds))] ?? 0
	);
}
