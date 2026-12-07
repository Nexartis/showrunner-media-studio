// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Pure FFmpeg filter-graph construction for the audio bus.
 *
 * Nothing here spawns a process or touches the filesystem: callers compose the
 * returned filter strings into `-filter_complex`. Keeping it pure is what makes
 * the graph testable without FFmpeg.
 */

export const AUDIO_BUS_SAMPLE_RATE = 48_000;

const SOURCE_RESAMPLE = `aresample=${AUDIO_BUS_SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo`;

export interface AudioBusSource {
	inputIndex: number;
	durationSeconds: number;
}

export interface AudioBusInput {
	sources: readonly AudioBusSource[];
	joinMode: 'concat' | 'acrossfade';
	crossfadeSeconds?: number;
	/** Optional per-boundary crossfade durations; index k joins source k and k+1. */
	crossfades?: readonly number[];
	loudnessTargetLufs?: number;
	targetStandard?: 'streaming' | 'broadcast-tv';
}

export interface AudioBusGraph {
	filters: string[];
	outLabel: string;
}

export interface LoudnessInput {
	loudnessTargetLufs?: number;
	targetStandard?: 'streaming' | 'broadcast-tv';
}

/**
 * Loudness target resolution: a broadcast deliverable always targets EBU R128
 * (-23 LUFS), overriding the supplied streaming target.
 */
export function resolveLoudnessTarget(input: LoudnessInput): number | null {
	if (input.loudnessTargetLufs === undefined) return null;
	return input.targetStandard === 'broadcast-tv' ? -23 : input.loudnessTargetLufs;
}

/**
 * Append the loudness stage to an existing bus label. The post-loudnorm
 * resample is deliberate: `loudnorm` upsamples to 192 kHz internally and
 * without this stage the encoder inherits a 96 kHz stream instead of 48 kHz.
 */
export function buildLoudnessStage(
	inputLabel: string,
	input: LoudnessInput
): { filter: string; outLabel: string } | null {
	const target = resolveLoudnessTarget(input);
	if (target === null) return null;
	return {
		filter: `[${inputLabel}]loudnorm=I=${String(target)}:TP=-2:LRA=7,${SOURCE_RESAMPLE}[bus_loud]`,
		outLabel: 'bus_loud'
	};
}

export function buildAudioBus(input: AudioBusInput): AudioBusGraph {
	if (input.sources.length === 0) throw new Error('audio_bus_sources_required');

	const filters: string[] = [];
	const sourceLabels: string[] = [];
	input.sources.forEach((source, position) => {
		const label = `bus_src_${String(position)}`;
		sourceLabels.push(label);
		filters.push(
			`[${String(source.inputIndex)}:a]atrim=duration=${String(source.durationSeconds)},asetpts=PTS-STARTPTS,${SOURCE_RESAMPLE}[${label}]`
		);
	});

	let outLabel = sourceLabels[0];

	if (input.sources.length > 1) {
		if (input.joinMode === 'concat') {
			outLabel = 'bus_join';
			filters.push(
				`${sourceLabels.map((label) => `[${label}]`).join('')}concat=n=${String(
					input.sources.length
				)}:v=0:a=1[${outLabel}]`
			);
		} else {
			let previous = sourceLabels[0];
			for (let boundary = 1; boundary < sourceLabels.length; boundary += 1) {
				const duration = input.crossfades?.[boundary - 1] ?? input.crossfadeSeconds;
				if (duration === undefined) throw new Error('audio_bus_crossfade_seconds_required');
				const next = `bus_cf_${String(boundary)}`;
				filters.push(
					`[${previous}][${sourceLabels[boundary]}]acrossfade=d=${String(
						duration
					)}:c1=tri:c2=tri[${next}]`
				);
				previous = next;
			}
			outLabel = previous;
		}
	}

	const loudness = buildLoudnessStage(outLabel, input);
	if (loudness !== null) {
		filters.push(loudness.filter);
		outLabel = loudness.outLabel;
	}

	return { filters, outLabel };
}

export function audioEncoderArgs(sampleRate = AUDIO_BUS_SAMPLE_RATE): string[] {
	return ['-ar', String(sampleRate)];
}
