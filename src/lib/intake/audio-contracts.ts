// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

export type AudioMediaType = 'audio/wav' | 'audio/aiff' | 'audio/flac' | 'audio/mpeg' | 'audio/mp4';

export interface AudioProbe {
	durationSeconds: number;
	sampleRate: number;
	channels: number;
	codec: string;
	bitDepth: number;
}

export interface CustodiedAudioSource {
	sourceSha256: string;
	sourceByteLength: number;
	sourceMediaType: AudioMediaType;
	sourceFileName: string;
	privateLocator: string;
	probe: AudioProbe;
}
