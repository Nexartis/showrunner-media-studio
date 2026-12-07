// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import {
	AUDIO_FEATURE_ENGINE,
	createAudioFeatureAccumulator,
	reactiveOpacityAt,
	reactiveOpacityEnvelope,
	type AudioAnalysis
} from '../../src/lib/dj-mix/audio-features.ts';
function features(frequency: number): AudioAnalysis {
	const accumulator = createAudioFeatureAccumulator();
	for (let start = 0; start < 16000; start += 173)
		accumulator.push(
			Array.from(
				{ length: Math.min(173, 16000 - start) },
				(_, i) => 0.6 * Math.sin((2 * Math.PI * frequency * (start + i)) / 8000)
			)
		);
	return {
		id: 'a'.repeat(64),
		sha256: 'b'.repeat(64),
		engine: AUDIO_FEATURE_ENGINE,
		sourceSha256: 'c'.repeat(64),
		...accumulator.finish()
	};
}
describe('measured PCM features and shared envelope', () => {
	it('measures actual min/max and separates low from high frequency energy', () => {
		const bass = features(60),
			high = features(3000);
		expect(bass.durationSeconds).toBe(2);
		expect(bass.frames).toHaveLength(20);
		expect(bass.waveform[0][0]).toBeCloseTo(-0.6, 2);
		expect(bass.waveform[0][1]).toBeCloseTo(0.6, 2);
		expect(bass.frames[10].low).toBeGreaterThan(bass.frames[10].high);
		expect(high.frames[10].high).toBeGreaterThan(high.frames[10].low);
	});
	it('holds the exact same bounded sampled envelope for preview and render', () => {
		const analysis = features(60),
			values = reactiveOpacityEnvelope(analysis, 'amber-glow', 0.8);
		for (let i = 0; i < 20; i++) {
			expect(reactiveOpacityAt(analysis, i * 0.1 + 0.02, 'amber-glow', 0.8)).toBe(values[i]);
			expect(values[i]).toBeLessThanOrEqual(0.12);
		}
		expect(reactiveOpacityAt(analysis, 2, 'amber-glow', 1)).toBe(0);
		expect(reactiveOpacityAt(analysis, 0.5, 'pulse', 0)).toBe(0);
	});
	it('does not invent energy or onsets for silence', () => {
		const a = createAudioFeatureAccumulator();
		a.push(new Float32Array(8000));
		const measured = a.finish();
		expect(measured.frames.every((f) => f.rms === 0 && f.onset === 0)).toBe(true);
	});
});
