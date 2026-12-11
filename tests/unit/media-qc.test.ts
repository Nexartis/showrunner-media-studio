// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';
import {
	CHANNEL_BUMPER_PROFILE_V1,
	type CustodiedArtifact,
	type MediaProbe
} from '../../src/lib/media/contracts';
import {
	buildDerivativeManifest,
	buildFinishingManifest,
	inspectDeliveryBumper,
	inspectRawSeedanceBumper
} from '../../src/lib/media/qc';

const rawProbe: MediaProbe = {
	container: 'mp4',
	videoCodec: 'hevc',
	pixelFormat: 'yuv420p10le',
	bitDepth: 10,
	width: 1920,
	height: 1080,
	framesPerSecond: 24,
	durationSeconds: 10,
	audioCodec: 'aac'
};

const delivery: CustodiedArtifact = {
	custodyId: 'delivery-1',
	sha256: 'a'.repeat(64),
	byteLength: 24_000_000,
	privateLocator: 'media://sha256/' + 'a'.repeat(64),
	probe: {
		container: 'mp4',
		videoCodec: 'h264',
		pixelFormat: 'yuv420p',
		bitDepth: 8,
		width: 1920,
		height: 1080,
		framesPerSecond: 24,
		durationSeconds: 10,
		audioCodec: 'aac',
		loudnessLufs: -24,
		truePeakDbtp: -2.4,
		fastStart: true
	}
};

describe('bumper media quality', () => {
	it('accepts the expected immutable 1080p Seedance raw profile', () => {
		expect(inspectRawSeedanceBumper(rawProbe)).toEqual([]);
	});

	it('rejects a browser-friendly proxy when presented as the immutable raw', () => {
		const findings = inspectRawSeedanceBumper({
			...rawProbe,
			videoCodec: 'h264',
			bitDepth: 8
		});
		expect(findings.map((item) => item.code)).toEqual(['raw_codec', 'raw_bit_depth']);
	});

	it('builds a deterministic H.264 finishing manifest without changing source custody', () => {
		const source: CustodiedArtifact = {
			...delivery,
			custodyId: 'raw-1',
			sha256: 'b'.repeat(64),
			probe: rawProbe
		};
		const manifest = buildFinishingManifest({
			source,
			createdAt: '2026-08-31T00:00:00.000Z'
		});

		expect(manifest.sourceSha256).toBe(source.sha256);
		expect(manifest.outputVideoCodec).toBe('h264');
		expect(manifest.command).toContain('+faststart');
		expect(manifest.command).toContain('-shortest');
		expect(
			manifest.command.slice(manifest.command.indexOf('-t'), manifest.command.indexOf('-t') + 2)
		).toEqual(['-t', '10']);
		expect(manifest.command.join(' ')).toContain('loudnorm=I=-24:TP=-2:LRA=7');
		expect(manifest.command.join(' ')).toContain('atrim=duration=10,asetpts=PTS-STARTPTS');
	});

	it('binds exact ingredient and successor hashes without inventing a signed C2PA claim', () => {
		const ingredient: CustodiedArtifact = {
			...delivery,
			custodyId: 'raw-1',
			sha256: 'b'.repeat(64),
			probe: rawProbe
		};
		const manifest = buildDerivativeManifest({
			ingredient,
			successor: delivery,
			finishingManifestSha256: 'c'.repeat(64),
			createdAt: '2026-08-31T00:00:00.000Z'
		});

		expect(manifest).toMatchObject({
			schema: 'media-studio-derivative-manifest/v1',
			claimFormat: 'unsigned-local-derivative-evidence',
			signedC2paClaim: false,
			relationship: 'derived-from',
			ingredient: { custodyId: 'raw-1', sha256: 'b'.repeat(64) },
			successor: { custodyId: 'delivery-1', sha256: 'a'.repeat(64) },
			finishingManifestSha256: 'c'.repeat(64)
		});
		expect(() =>
			buildDerivativeManifest({
				ingredient,
				successor: { ...delivery, sha256: ingredient.sha256 },
				finishingManifestSha256: 'c'.repeat(64),
				createdAt: '2026-08-31T00:00:00.000Z'
			})
		).toThrow('derivative_bytes_unchanged');
	});

	it('does not attach a passing receipt when delivery QC failed', () => {
		const report = inspectDeliveryBumper({
			artifact: { ...delivery, probe: { ...delivery.probe, fastStart: false } }
		});
		expect(report.passed).toBe(false);
		expect(report.broadcastReceipt?.status).toBe('fail');
		expect(report.broadcastReceipt?.approval).toBeNull();
		expect(report.broadcastReceipt?.measurementSource).toBe('probed');
	});

	it('does not label a custom loudness profile as ATSC A/85', () => {
		const report = inspectDeliveryBumper({
			artifact: delivery,
			profile: {
				...CHANNEL_BUMPER_PROFILE_V1,
				id: 'custom-20',
				targetLoudnessLufs: -20,
				loudnessToleranceLu: 1,
				maxTruePeakDbtp: -1
			}
		});
		expect(report.broadcastReceipt?.target).toBe('custom');
		expect(report.broadcastReceipt?.limits.integratedLufs).toBe(-20);
	});

	it('passes a channel-profile delivery artifact', () => {
		const report = inspectDeliveryBumper({ artifact: delivery });
		expect(report.profileId).toBe(CHANNEL_BUMPER_PROFILE_V1.id);
		expect(report.passed).toBe(true);
		expect(report.findings).toEqual([]);
		expect(report.broadcastReceipt?.status).toBe('pass');
		expect(report.broadcastReceipt?.artifactSha256).toBe(delivery.sha256);
		expect(report.broadcastReceipt?.refusedClaims).toContain('published');
		// The values come from a genuine ffprobe, so the receipt must report
		// probed provenance, never caller-declared.
		expect(report.broadcastReceipt?.measurementSource).toBe('probed');
		expect(report.broadcastReceipt?.probedValues).toEqual({
			integratedLufs: -24,
			truePeakDbtp: -2.4
		});
		// Probed provenance carries an in-process witness bound to the exact
		// delivery digest and a real measurement instant.
		expect(report.broadcastReceipt?.probeEvidence).toMatchObject({
			artifactSha256: delivery.sha256
		});
		expect(
			Number.isFinite(Date.parse(report.broadcastReceipt?.probeEvidence?.measuredAt ?? ''))
		).toBe(true);
	});

	it('accepts exactly 30 seconds and blocks an over-limit container', () => {
		expect(
			inspectDeliveryBumper({
				artifact: { ...delivery, probe: { ...delivery.probe, durationSeconds: 30 } }
			}).passed
		).toBe(true);
		expect(
			inspectDeliveryBumper({
				artifact: { ...delivery, probe: { ...delivery.probe, durationSeconds: 30.001 } }
			}).findings
		).toContainEqual(expect.objectContaining({ code: 'delivery_duration' }));
	});

	it('blocks missing audio evidence and non-fast-start packaging', () => {
		const report = inspectDeliveryBumper({
			artifact: {
				...delivery,
				probe: {
					...delivery.probe,
					loudnessLufs: undefined,
					truePeakDbtp: undefined,
					fastStart: false
				}
			}
		});

		expect(report.passed).toBe(false);
		expect(report.findings.map((item) => item.code)).toEqual([
			'audio_loudness_missing',
			'audio_true_peak_missing',
			'fast_start'
		]);
	});
});
