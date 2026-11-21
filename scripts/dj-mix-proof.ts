// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { djMixDraftSchema } from '../src/lib/dj-mix/contracts.ts';
import { compileDjMixDeliverables, writeDjMixDeliverableSidecars } from '../src/lib/dj-mix/deliverables.ts';
import { compileDjMixRenderPlan } from '../src/lib/dj-mix/render-plan.ts';
import { custodyLocalAudioSource } from '../src/lib/server/intake/audio-source-node.ts';
import { renderNativeDjMix } from '../mcp/native-dj-mix-render.ts';

function argument(name: string): string | undefined {
	const index = process.argv.indexOf(`--${name}`);
	if (index < 0) return undefined;
	const value = process.argv[index + 1];
	if (!value || value.startsWith('--')) throw new Error(`--${name} requires a value`);
	return value;
}

function numberArgument(name: string, fallback: number): number {
	const raw = argument(name);
	if (raw === undefined) return fallback;
	const value = Number(raw);
	if (!Number.isFinite(value) || value <= 0) throw new Error(`--${name} must be positive`);
	return value;
}

const source = argument('source');
if (!source) {
	console.error(
		'usage: pnpm exec tsx scripts/dj-mix-proof.ts --source <path> [--source-root <dir>] [--mix-id <id>] [--limit <seconds>]'
	);
	process.exit(2);
}

const cwd = process.cwd();
const sourcePath = resolve(source);
const sourceRoot = resolve(argument('source-root') ?? dirname(sourcePath));
const artifactRoot = resolve(argument('artifact-root') ?? resolve(cwd, '.media-studio/artifacts'));
const mixId = argument('mix-id') ?? 'aimvs-dj-mix-rec003-proof';
const limit = argument('limit') === undefined ? undefined : numberArgument('limit', 0);
const artist = argument('artist') ?? 'DJ Squircle';
const title = argument('title') ?? 'REC003 — USB Recording Test 2026-11-20 (DJ Mix Proof)';
const label = argument('label') ?? 'AIMVS Recordings';
const catalog = argument('catalog') ?? 'AIMVS-DJ-001';

const custody = await custodyLocalAudioSource({
	sourcePath,
	sourceRoots: [sourceRoot, artifactRoot],
	artifactRoot,
	ffmpegPath: 'ffmpeg',
	ffprobePath: 'ffprobe',
	timeoutMs: 600_000
});

const durationSeconds = Number(custody.probe.durationSeconds.toFixed(6));
const draft = djMixDraftSchema.parse({
	schemaVersion: 1,
	state: 'draft',
	title,
	artist,
	genre: 'DJ Mix',
	description: 'Proof render for the AIMVS DJ mix extension.',
	recordedAt: '2026-11-20',
	audio: {
		joinMode: 'concat',
		crossfadeSeconds: 0,
		sources: [
			{
				id: 'source-1',
				filePath: custody.privateLocator,
				sha256: custody.sourceSha256,
				byteLength: custody.sourceByteLength,
				durationSeconds,
				sampleRate: custody.probe.sampleRate,
				channels: custody.probe.channels,
				bitDepth: custody.probe.bitDepth,
				codec: custody.probe.codec,
				startOffsetSeconds: 0
			}
		],
		loudnessTargetLufs: -14,
		targetStandard: 'streaming'
	},
	tracks: [
		{
			id: 'track-1',
			index: 1,
			startSeconds: 0,
			endSeconds: durationSeconds,
			title: 'REC003 Recording Test',
			artist,
			label,
			links: [],
			splits: [{ creatorName: artist, role: 'artist', sharePercent: 100 }]
		}
	],
	branding: {
		labelName: label,
		catalogNumber: catalog,
		stationName: 'The AI Music Video Show',
		stationTagline: 'Human DJs Meet AI VJs',
		primaryColor: '#0f172a',
		accentColor: '#ff6b81',
		lowerThirdStyle: 'panel',
		creditsLine: `Mixed by ${artist} · Recorded from Pioneer USB`,
		watermark: true,
		explicit: false
	},
	output: {
		preset: 'landscape',
		width: numberArgument('width', 1280),
		height: numberArgument('height', 720),
		fps: numberArgument('fps', 30),
		encoder: 'mac-hardware-h264',
		videoBitrate: argument('bitrate') ?? '4M',
		chapters: true,
		variants: ['full']
	},
	note: 'One placeholder track covers the whole recording; the real tracklist is supplied by the operator.'
});

const bundle = compileDjMixDeliverables(draft);
const plan = compileDjMixRenderPlan(draft, { mixId });
const artifact = await renderNativeDjMix(plan, {
	artifactRoot,
	sourceRoots: [sourceRoot, artifactRoot],
	fontFile: resolve(cwd, 'static/fonts/inter-700-normal.ttf'),
	durationLimitSeconds: limit,
	timeoutMs: 3_600_000
});
const sidecars = writeDjMixDeliverableSidecars(bundle, dirname(artifact.outputPath));

const probeResult = spawnSync(
	'ffprobe',
	[
		'-v',
		'error',
		'-show_streams',
		'-show_format',
		'-show_chapters',
		'-of',
		'json',
		artifact.outputPath
	],
	{ encoding: 'utf8' }
);
if (probeResult.status !== 0) throw new Error(`ffprobe failed: ${probeResult.stderr}`);
const probe = JSON.parse(probeResult.stdout) as {
	streams?: Array<{ codec_type: string; codec_name: string; width?: number; height?: number }>;
	format?: { duration?: string };
	chapters?: Array<{ start_time: string; end_time: string; tags?: { title?: string } }>;
};

const proof = {
	schema: 'aimvs-dj-mix-proof/v1',
	generatedAt: new Date().toISOString(),
	source: {
		filePath: sourcePath,
		sourceRoot,
		custodyLocator: custody.privateLocator,
		sha256: custody.sourceSha256,
		byteLength: custody.sourceByteLength,
		probe: custody.probe
	},
	draft,
	splitSheet: bundle.splitSheet,
	branding: bundle.branding,
	artifact,
	sidecars,
	probe: {
		durationSeconds: probe.format?.duration ? Number(probe.format.duration) : null,
		streams: probe.streams ?? [],
		chapters: probe.chapters ?? []
	}
};
const proofPath = resolve(dirname(artifact.outputPath), 'proof.json');
writeFileSync(proofPath, `${JSON.stringify(proof, null, 2)}\n`);
console.log(
	JSON.stringify(
		{
			ok: true,
			proofPath,
			outputPath: artifact.outputPath,
			sha256: artifact.sha256,
			byteLength: artifact.byteLength,
			durationSeconds: artifact.durationSeconds,
			chapters: proof.probe.chapters.length,
			splitSheetTotal: bundle.splitSheet.totalPercent,
			brandingFileStem: bundle.branding.fileStem,
			sidecars
		},
		null,
		2
	)
);
