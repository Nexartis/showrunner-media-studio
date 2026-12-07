// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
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

function listArgument(name: string): string[] {
	const values: string[] = [];
	for (let index = 0; index < process.argv.length; index += 1) {
		if (process.argv[index] !== `--${name}`) continue;
		const value = process.argv[index + 1];
		if (!value || value.startsWith('--')) throw new Error(`--${name} requires a value`);
		values.push(resolve(value));
	}
	return values;
}

const audio = argument('audio');
if (!audio) {
	console.error(
		'usage: pnpm exec tsx scripts/dj-mix-visual-proof.ts --audio <wav> --audio-root <dir> --visual <video> [--visual <video>...] --visual-root <dir> [--mix-id <id>]'
	);
	process.exit(2);
}
const visuals = listArgument('visual');
if (visuals.length === 0) throw new Error('at least one --visual is required');
const visualRoot = resolve(argument('visual-root') ?? dirname(visuals[0]!));
const audioRoot = resolve(argument('audio-root') ?? dirname(resolve(audio)));
const artifactRoot = resolve(argument('artifact-root') ?? resolve(process.cwd(), '.media-studio/artifacts'));
const mixId = argument('mix-id') ?? 'aimvs-dj-mix-rec003-visual-proof-v1';
const artist = argument('artist') ?? 'DJ Squircle';
const title = argument('title') ?? 'REC003 — USB Recording Test 2026-11-20 (Visual DJ Mix Proof)';
const label = argument('label') ?? 'AIMVS Recordings';
const catalog = argument('catalog') ?? 'AIMVS-DJ-001';
const width = Number(argument('width') ?? 1280);
const height = Number(argument('height') ?? 720);
const fps = Number(argument('fps') ?? 30);
const bitrate = argument('bitrate') ?? '4M';
const transitionSeconds = Number(argument('transition') ?? 1);

function sha256(path: string): string {
	return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function probeDuration(path: string): number {
	const result = spawnSync(
		'ffprobe',
		['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', path],
		{ encoding: 'utf8' }
	);
	if (result.status !== 0) throw new Error(`ffprobe failed for ${path}: ${result.stderr}`);
	const value = Number(result.stdout.trim());
	if (!Number.isFinite(value) || value <= 0) throw new Error(`invalid duration for ${path}`);
	return value;
}

const custody = await custodyLocalAudioSource({
	sourcePath: resolve(audio),
	sourceRoots: [audioRoot, artifactRoot],
	artifactRoot,
	ffmpegPath: 'ffmpeg',
	ffprobePath: 'ffprobe',
	timeoutMs: 600_000
});
const durationSeconds = Number(custody.probe.durationSeconds.toFixed(6));
const regionSeconds = durationSeconds / visuals.length;
const regions = visuals.map((path, index) => {
	const startSeconds = index === 0 ? 0 : Number((regionSeconds * index).toFixed(6));
	const endSeconds =
		index === visuals.length - 1 ? durationSeconds : Number((regionSeconds * (index + 1)).toFixed(6));
	const sourceDurationSeconds = probeDuration(path);
	return {
		id: `region-${index + 1}`,
		startSeconds,
		endSeconds,
		kind: 'video' as const,
		filePath: path,
		sha256: sha256(path),
		byteLength: statSync(path).size,
		sourceDurationSeconds,
		inSeconds: 0,
		fit: 'cover' as const,
		loop: true,
		...(index < visuals.length - 1
			? { transitionToNext: { type: 'fade' as const, durationSeconds: transitionSeconds } }
			: {}),
		card: 'none' as const
	};
});

const draft = djMixDraftSchema.parse({
	schemaVersion: 1,
	state: 'draft',
	title,
	artist,
	genre: 'DJ Mix',
	description: 'Visual proof using the weekly branded clips through the video render engine.',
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
	visual: { regions },
	branding: {
		labelName: label,
		catalogNumber: catalog,
		stationName: 'The AI Music Video Show',
		stationTagline: 'Human DJs Meet AI VJs',
		primaryColor: '#0f172a',
		accentColor: '#ff6b81',
		lowerThirdStyle: 'panel',
		creditsLine: `Mixed by ${artist} · Recorded from Pioneer USB`,
		watermark: false,
		explicit: false
	},
	output: {
		preset: 'landscape',
		width,
		height,
		fps,
		encoder: 'mac-hardware-h264',
		videoBitrate: bitrate,
		chapters: true,
		variants: ['full']
	},
	note: 'One placeholder track covers the whole recording; visuals use four existing branded weekly clips.'
});

const bundle = compileDjMixDeliverables(draft);
const plan = compileDjMixRenderPlan(draft, { mixId });
const artifact = await renderNativeDjMix(plan, {
	artifactRoot,
	sourceRoots: [audioRoot, visualRoot, artifactRoot],
	fontFile: resolve(process.cwd(), 'static/fonts/inter-700-normal.ttf'),
	timeoutMs: 3_600_000
});
const sidecars = writeDjMixDeliverableSidecars(bundle, dirname(artifact.outputPath));
const frameHashes = regions.map((region) => {
	const at = (region.startSeconds + region.endSeconds) / 2;
	const result = spawnSync(
		'ffmpeg',
		['-hide_banner', '-loglevel', 'error', '-ss', String(at), '-i', artifact.outputPath, '-frames:v', '1', '-f', 'md5', '-'],
		{ encoding: 'utf8' }
	);
	if (result.status !== 0) throw new Error(result.stderr);
	return { region: region.id, atSeconds: at, md5: result.stdout.trim().split('=')[1] ?? '' };
});

const proof = {
	schema: 'aimvs-dj-mix-visual-proof/v1',
	generatedAt: new Date().toISOString(),
	source: { audio, audioRoot, sha256: custody.sourceSha256, durationSeconds },
	visualRoot,
	regions,
	draft,
	splitSheet: bundle.splitSheet,
	branding: bundle.branding,
	artifact,
	sidecars,
	frameHashes
};
const proofPath = resolve(dirname(artifact.outputPath), 'visual-proof.json');
mkdirSync(dirname(proofPath), { recursive: true });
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
			regions: regions.length,
			transitions: regions.filter((region) => 'transitionToNext' in region).length,
			frameHashes
		},
		null,
		2
	)
);
