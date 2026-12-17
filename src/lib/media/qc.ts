// SPDX-License-Identifier: MIT
import {
	buildBroadcastReceipt,
	LOUDNESS_LIMITS,
	type BroadcastReceipt,
	type LoudnessLimits,
	type LoudnessTarget,
	type NamedLoudnessTarget
} from '../qc/broadcast-receipt.ts';
import {
	CHANNEL_BUMPER_PROFILE_V1,
	type CustodiedArtifact,
	type DerivativeManifest,
	type FinishingManifest,
	type FinishingProfile,
	type MediaProbe,
	type QualityFinding,
	type QualityReport
} from './contracts.ts';

const SHA256_HEX = /^[a-f0-9]{64}$/;

function finding(
	code: string,
	message: string,
	severity: QualityFinding['severity'] = 'blocker'
): QualityFinding {
	return { code, message, severity };
}

export function validateCustodiedArtifact(artifact: CustodiedArtifact): void {
	if (!artifact.custodyId.trim()) throw new Error('custody_id_required');
	if (!SHA256_HEX.test(artifact.sha256)) throw new Error('invalid_sha256');
	if (!Number.isSafeInteger(artifact.byteLength) || artifact.byteLength <= 0) {
		throw new Error('invalid_byte_length');
	}
	if (!artifact.privateLocator.trim()) throw new Error('private_locator_required');
}

export function inspectRawSeedanceBumper(
	probe: MediaProbe,
	profile: FinishingProfile = CHANNEL_BUMPER_PROFILE_V1
): readonly QualityFinding[] {
	const findings: QualityFinding[] = [];

	if (probe.container !== 'mp4') {
		findings.push(finding('raw_container', 'The 1.0 raw bumper must be MP4.'));
	}
	if (probe.videoCodec !== 'hevc') {
		findings.push(finding('raw_codec', 'The 1080p raw bumper must be HEVC/H.265.'));
	}
	if (probe.bitDepth !== 10) {
		findings.push(finding('raw_bit_depth', 'The 1080p raw bumper must be 10-bit.'));
	}
	if (probe.width !== profile.width || probe.height !== profile.height) {
		findings.push(
			finding(
				'raw_dimensions',
				`Expected ${profile.width}x${profile.height}; received ${probe.width}x${probe.height}.`
			)
		);
	}
	if (probe.framesPerSecond !== profile.framesPerSecond) {
		findings.push(
			finding(
				'raw_frame_rate',
				`Expected ${profile.framesPerSecond} fps; received ${probe.framesPerSecond} fps.`
			)
		);
	}
	if (
		probe.durationSeconds < profile.minDurationSeconds ||
		probe.durationSeconds > profile.maxDurationSeconds
	) {
		findings.push(
			finding(
				'raw_duration',
				`Duration must be ${profile.minDurationSeconds}–${profile.maxDurationSeconds} seconds.`
			)
		);
	}

	return findings;
}

export function inspectImportedSource(
	probe: MediaProbe,
	profile: FinishingProfile = CHANNEL_BUMPER_PROFILE_V1
): readonly QualityFinding[] {
	const findings: QualityFinding[] = [];
	if (probe.container !== 'mp4' && probe.container !== 'mov') {
		findings.push(finding('source_container', 'Imported source must be MP4 or QuickTime MOV.'));
	}
	if (probe.videoCodec !== 'h264' && probe.videoCodec !== 'hevc') {
		findings.push(finding('source_video_codec', 'Imported source must use H.264 or HEVC video.'));
	}
	if (probe.audioCodec !== 'aac' && probe.audioCodec !== 'pcm') {
		findings.push(finding('source_audio_codec', 'Imported source must contain AAC or PCM audio.'));
	}
	if (
		probe.durationSeconds < profile.minDurationSeconds ||
		probe.durationSeconds > profile.maxDurationSeconds
	) {
		findings.push(
			finding(
				'source_duration',
				`Imported source duration must be ${profile.minDurationSeconds}–${profile.maxDurationSeconds} seconds.`
			)
		);
	}
	if (probe.width !== profile.width || probe.height !== profile.height) {
		findings.push(
			finding(
				'source_dimensions_normalized',
				`Imported ${probe.width}x${probe.height} source will be normalized to ${profile.width}x${profile.height}.`,
				'warning'
			)
		);
	}
	if (probe.framesPerSecond !== profile.framesPerSecond) {
		findings.push(
			finding(
				'source_frame_rate_normalized',
				`Imported ${probe.framesPerSecond} fps source will be normalized to ${profile.framesPerSecond} fps.`,
				'warning'
			)
		);
	}
	return findings;
}

export function buildFinishingManifest(options: {
	source: CustodiedArtifact;
	profile?: FinishingProfile;
	createdAt: string;
}): FinishingManifest {
	validateCustodiedArtifact(options.source);
	const profile = options.profile ?? CHANNEL_BUMPER_PROFILE_V1;

	return {
		schema: 'media-studio-finishing-manifest/v1',
		profileId: profile.id,
		profileRevision: profile.revision,
		sourceCustodyId: options.source.custodyId,
		sourceSha256: options.source.sha256,
		outputContainer: 'mp4',
		outputVideoCodec: 'h264',
		outputPixelFormat: 'yuv420p',
		outputAudioCodec: 'aac',
		command: [
			'ffmpeg',
			'-nostdin',
			'-hide_banner',
			'-i',
			'INPUT',
			'-map_metadata',
			'-1',
			'-vf',
			`scale=${profile.width}:${profile.height}:flags=lanczos,format=yuv420p`,
			'-r',
			String(profile.framesPerSecond),
			'-c:v',
			'libx264',
			'-preset',
			'slow',
			'-crf',
			'17',
			'-c:a',
			'aac',
			'-b:a',
			'320k',
			'-af',
			`loudnorm=I=${profile.targetLoudnessLufs}:TP=${profile.maxTruePeakDbtp}:LRA=7,atrim=duration=${options.source.probe.durationSeconds},asetpts=PTS-STARTPTS`,
			'-t',
			String(options.source.probe.durationSeconds),
			'-shortest',
			'-movflags',
			'+faststart',
			'OUTPUT'
		],
		createdAt: options.createdAt
	};
}

export function buildDerivativeManifest(options: {
	ingredient: CustodiedArtifact;
	successor: CustodiedArtifact;
	finishingManifestSha256: string;
	createdAt: string;
}): DerivativeManifest {
	validateCustodiedArtifact(options.ingredient);
	validateCustodiedArtifact(options.successor);
	if (!SHA256_HEX.test(options.finishingManifestSha256)) {
		throw new Error('invalid_finishing_manifest_sha256');
	}
	if (options.ingredient.sha256 === options.successor.sha256) {
		throw new Error('derivative_bytes_unchanged');
	}

	return {
		schema: 'media-studio-derivative-manifest/v1',
		claimFormat: 'unsigned-local-derivative-evidence',
		signedC2paClaim: false,
		relationship: 'derived-from',
		ingredient: {
			custodyId: options.ingredient.custodyId,
			sha256: options.ingredient.sha256
		},
		successor: {
			custodyId: options.successor.custodyId,
			sha256: options.successor.sha256
		},
		finishingManifestSha256: options.finishingManifestSha256,
		createdAt: options.createdAt
	};
}

export function inspectDeliveryBumper(options: {
	artifact: CustodiedArtifact;
	profile?: FinishingProfile;
}): QualityReport & { broadcastReceipt: BroadcastReceipt | null } {
	validateCustodiedArtifact(options.artifact);
	const profile = options.profile ?? CHANNEL_BUMPER_PROFILE_V1;
	const probe = options.artifact.probe;
	const findings: QualityFinding[] = [];

	if (probe.container !== 'mp4') {
		findings.push(finding('delivery_container', 'Delivery master must be MP4.'));
	}
	if (probe.videoCodec !== 'h264' || probe.pixelFormat !== 'yuv420p' || probe.bitDepth !== 8) {
		findings.push(
			finding('delivery_video_profile', 'Delivery master must be H.264, yuv420p, and 8-bit.')
		);
	}
	if (probe.width !== profile.width || probe.height !== profile.height) {
		findings.push(finding('delivery_dimensions', 'Delivery dimensions do not match the profile.'));
	}
	if (probe.framesPerSecond !== profile.framesPerSecond) {
		findings.push(
			finding('delivery_frame_rate', 'Delivery frame rate does not match the profile.')
		);
	}
	if (
		probe.durationSeconds < profile.minDurationSeconds ||
		probe.durationSeconds > profile.maxDurationSeconds
	) {
		findings.push(finding('delivery_duration', 'Delivery duration is outside the bumper profile.'));
	}
	if (probe.audioCodec !== 'aac') {
		findings.push(finding('delivery_audio_codec', 'Delivery audio must be AAC.'));
	}
	if (probe.loudnessLufs === undefined) {
		findings.push(finding('audio_loudness_missing', 'Integrated loudness evidence is required.'));
	} else if (
		Math.abs(probe.loudnessLufs - profile.targetLoudnessLufs) > profile.loudnessToleranceLu
	) {
		findings.push(finding('audio_loudness', 'Integrated loudness is outside the channel profile.'));
	}
	if (probe.truePeakDbtp === undefined) {
		findings.push(finding('audio_true_peak_missing', 'True-peak evidence is required.'));
	} else if (probe.truePeakDbtp > profile.maxTruePeakDbtp) {
		findings.push(finding('audio_true_peak', 'True peak exceeds the channel limit.'));
	}
	if (!probe.fastStart) {
		findings.push(finding('fast_start', 'MP4 fast-start packaging is required.'));
	}

	const passed = findings.every((item) => item.severity !== 'blocker');
	const probedReceipt = deliveryBroadcastReceipt(options.artifact, profile);
	const broadcastReceipt =
		probedReceipt && !passed
			? { ...probedReceipt, status: 'fail' as const, approval: null, allowedClaims: [] as const }
			: probedReceipt;
	return {
		schema: 'media-studio-quality-report/v1',
		profileId: profile.id,
		profileRevision: profile.revision,
		artifactSha256: options.artifact.sha256,
		passed,
		findings,
		broadcastReceipt
	};
}

function deliveryBroadcastReceipt(
	artifact: CustodiedArtifact,
	profile: FinishingProfile
): BroadcastReceipt | null {
	const { loudnessLufs, truePeakDbtp } = artifact.probe;
	if (loudnessLufs === undefined || truePeakDbtp === undefined) return null;
	if (!SHA256_HEX.test(artifact.sha256)) return null;
	const limits: LoudnessLimits = {
		integratedLufs: profile.targetLoudnessLufs,
		toleranceLu: profile.loudnessToleranceLu,
		truePeakDbtp: profile.maxTruePeakDbtp
	};
	return buildBroadcastReceipt({
		artifactSha256: artifact.sha256,
		integratedLufs: loudnessLufs,
		truePeakDbtp,
		target: namedLoudnessTarget(limits),
		signer: 'media-studio-qc',
		policy: profile.id,
		scope: 'delivery-bumper',
		limits,
		// These values come from a real ffprobe of the custodied artifact, so
		// the receipt must report them as probed, never caller-declared. The
		// witness binds that probe to the exact artifact digest and records
		// the instant this in-process QC consumed the probe result.
		measurementSource: 'probed',
		probeEvidence: {
			artifactSha256: artifact.sha256,
			measuredAt: new Date().toISOString()
		}
	});
}

function namedLoudnessTarget(limits: LoudnessLimits): LoudnessTarget {
	const match = (Object.keys(LOUDNESS_LIMITS) as NamedLoudnessTarget[]).find((key) => {
		const row = LOUDNESS_LIMITS[key];
		return (
			row.integratedLufs === limits.integratedLufs &&
			row.toleranceLu === limits.toleranceLu &&
			row.truePeakDbtp === limits.truePeakDbtp
		);
	});
	return match ?? 'custom';
}
