// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { spawnSync } from 'node:child_process';
import { djMixProvenanceDigest } from '../../src/lib/server/dj-mix-provenance';
import type { AssetProvenanceRecord, AssetProvenanceRef } from '../../src/lib/dj-mix/provenance';
import { createHash } from 'node:crypto';
import {
	existsSync,
	chmodSync,
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, basename, join } from 'node:path';
import { analyzeLocalAudio } from '../../src/lib/server/audio-analysis/service.ts';
import { reactiveOpacityAt } from '../../src/lib/dj-mix/audio-features.ts';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { djMixDraftSchema, type DjMixDraft } from '../../src/lib/dj-mix/contracts.ts';
import { compileDjMixRenderPlan } from '../../src/lib/dj-mix/render-plan.ts';
import { renderNativeDjMix } from '../../mcp/native-dj-mix-render.ts';

const ffmpegAvailable = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const ffprobeAvailable = spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;
const fontFile = join(process.cwd(), 'static/fonts/inter-700-normal.ttf');
const deliveryEncoders: Array<'software-h264' | 'mac-hardware-h264'> = ['software-h264'];
if (
	process.platform === 'darwin' &&
	spawnSync(
		'ffmpeg',
		[
			'-v',
			'error',
			'-f',
			'lavfi',
			'-i',
			'color=s=64x64:d=0.1',
			'-c:v',
			'h264_videotoolbox',
			'-f',
			'null',
			'-'
		],
		{ stdio: 'ignore', timeout: 10_000 }
	).status === 0
)
	deliveryEncoders.push('mac-hardware-h264');

const roots: string[] = [];

describe('render provenance traceability', () => {
	it('retains the parsed audio-locked script even before generated assets exist', () => {
		const draft = makeDraft();
		draft.audio.sources = [{ ...draft.audio.sources[0], durationSeconds: 2 }];
		draft.storyPlan = {
			sourceSha256: draft.audio.sources[0].sha256,
			direction: 'Dreamy sailboat voyage',
			continuity: 'Luna and Squircle keep their wardrobe',
			beats: [
				{
					id: 'sail',
					title: 'Departure',
					trackId: 'track-1',
					startSeconds: 0,
					endSeconds: 2,
					prompt: 'The sail emerges from sea foam',
					startState: 'At harbor',
					endState: 'At sea',
					camera: 'Gentle drift',
					continuityMode: 'independent',
					review: 'candidate'
				}
			]
		};
		const plan = compileDjMixRenderPlan(draft);
		expect(plan.storyPlan).toEqual(draft.storyPlan);
		expect(plan.video.visualRegions).toEqual([]);
		draft.visual = {
			regions: [
				{
					id: 'seed',
					storyBeatId: 'sail',
					startSeconds: 0,
					endSeconds: 2,
					kind: 'image',
					filePath: '/admitted/seed.png',
					sha256: 'e'.repeat(64),
					byteLength: 100,
					sourceDurationSeconds: 2,
					inSeconds: 0,
					fit: 'cover',
					loop: true,
					card: 'none'
				}
			]
		};
		expect(compileDjMixRenderPlan(draft).video.visualRegions[0].storyBeatId).toBe('sail');
	});

	it('carries exact source provenance into the export plan without changing audio', () => {
		const draft = makeDraft(),
			baseline = compileDjMixRenderPlan(draft);
		const ref = {
			id: 'prov-' + 'd'.repeat(64),
			sha256: 'd'.repeat(64),
			outputSha256: 'e'.repeat(64),
			kind: 'generation' as const
		};
		draft.visual = {
			regions: [
				{
					id: 'source',
					startSeconds: 0,
					endSeconds: 2,
					kind: 'image',
					filePath: '/admitted/seed.png',
					byteLength: 100,
					sourceDurationSeconds: 2,
					sha256: 'e'.repeat(64),
					inSeconds: 0,
					fit: 'cover',
					loop: true,
					card: 'none',
					provenanceRefs: [ref]
				}
			]
		};
		const plan = compileDjMixRenderPlan(draft);
		expect(plan.video.visualRegions[0].provenanceRefs).toEqual([ref]);
		expect(plan.audio).toEqual(baseline.audio);
		draft.visual.regions![0].sha256 = 'f'.repeat(64);
		expect(() => compileDjMixRenderPlan(draft)).toThrow();
	});
});

let fixtureRoot = '';
let sourceRoot = '';
let outsideRoot = '';

function renderWav(path: string, frequency: number): void {
	const result = spawnSync(
		'ffmpeg',
		[
			'-nostdin',
			'-hide_banner',
			'-loglevel',
			'error',
			'-f',
			'lavfi',
			'-i',
			`sine=frequency=${frequency}:sample_rate=44100:duration=1`,
			'-ac',
			'2',
			'-c:a',
			'pcm_s16le',
			'-y',
			path
		],
		{ encoding: 'utf8', timeout: 30_000 }
	);
	if (result.status !== 0) throw new Error(`fixture_generation_failed:${result.stderr}`);
}

function sha256Hex(path: string): string {
	return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function audioSource(id: string, filePath: string, startOffsetSeconds: number) {
	const real = existsSync(filePath);
	return {
		id,
		filePath,
		sha256: real ? sha256Hex(filePath) : 'a'.repeat(64),
		byteLength: real ? statSync(filePath).size : 44_132,
		durationSeconds: 1,
		sampleRate: 44_100,
		channels: 2,
		bitDepth: 16,
		codec: 'pcm_s16le',
		startOffsetSeconds
	};
}

function makeDraft(): DjMixDraft {
	const directory = sourceRoot || '/audio';
	return djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Midnight Transmission',
		artist: 'DJ Nova',
		genre: 'deep house',
		audio: {
			joinMode: 'concat',
			crossfadeSeconds: 0,
			loudnessTargetLufs: -14,
			targetStandard: 'streaming',
			sources: [
				audioSource('source-1', join(directory, 'part-one.wav'), 0),
				audioSource('source-2', join(directory, 'part-two.wav'), 1)
			]
		},
		tracks: [
			{
				id: 'track-1',
				index: 1,
				startSeconds: 0,
				endSeconds: 1,
				title: 'First Light',
				artist: 'Alice',
				label: 'Nightside Records'
			},
			{
				id: 'track-2',
				index: 2,
				startSeconds: 1,
				endSeconds: 2,
				title: 'Second Wind',
				artist: 'Alice',
				label: 'Nightside Records'
			}
		],
		branding: {
			labelName: 'Nightside Records',
			catalogNumber: 'AIMVS-0007',
			stationName: 'The AI Music Video Show',
			stationTagline: 'Human DJs Meet AI VJs',
			primaryColor: '#0f172a',
			accentColor: '#ff6b81',
			lowerThirdStyle: 'panel',
			creditsLine: 'Mixed live in one take.',
			watermark: true,
			explicit: true
		},
		output: {
			preset: 'landscape',
			width: 320,
			height: 180,
			fps: 10,
			encoder: 'software-h264',
			videoBitrate: '400k',
			chapters: true,
			variants: ['full']
		}
	});
}

beforeAll(() => {
	if (!ffmpegAvailable) return;
	fixtureRoot = mkdtempSync(join(tmpdir(), 'aimvs-dj-mix-render-'));
	roots.push(fixtureRoot);
	sourceRoot = join(fixtureRoot, 'sources');
	outsideRoot = join(fixtureRoot, 'outside');
	mkdirSync(sourceRoot, { recursive: true });
	mkdirSync(outsideRoot, { recursive: true });
	renderWav(join(sourceRoot, 'part-one.wav'), 440);
	renderWav(join(sourceRoot, 'part-two.wav'), 660);
});

afterAll(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('compileDjMixRenderPlan', () => {
	it('preserves recorded levels by default and retains explicit normalization choices', () => {
		const draft = makeDraft();
		expect(draft.audio.normalize).toBe(false);
		expect(compileDjMixRenderPlan(draft).audio.normalize).toBe(false);
		const explicitlyNormalized = djMixDraftSchema.parse({
			...draft,
			audio: { ...draft.audio, normalize: true }
		});
		expect(compileDjMixRenderPlan(explicitlyNormalized).audio.normalize).toBe(true);
	});

	it('is deterministic and maps branding, overlays, chapters and output', () => {
		const draft = makeDraft();
		const first = compileDjMixRenderPlan(draft);
		const second = compileDjMixRenderPlan(draft);

		expect(second).toEqual(first);
		expect(first.schema).toBe('aimvs-dj-mix-render-plan/v1');
		expect(first.mixId).toMatch(/^aimvs-dj-mix-[a-f0-9]{32}$/u);
		expect(first.durationSeconds).toBe(2);
		expect(first.audio).toMatchObject({
			joinMode: 'concat',
			crossfadeSeconds: 0,
			loudnessTargetLufs: -14,
			targetStandard: 'streaming'
		});
		expect(first.audio.sources.map((source) => source.id)).toEqual(['source-1', 'source-2']);
		expect(first.audio.sources[1]).toMatchObject({
			durationSeconds: 1,
			startOffsetSeconds: 1
		});
		expect(first.video).toEqual(
			expect.objectContaining({
				width: 320,
				height: 180,
				fps: 10,
				background: { kind: 'color', color: '#0f172a' },
				watermark: {
					text: 'The AI Music Video Show · Human DJs Meet AI VJs',
					position: 'top-right',
					primaryColor: '#0f172a',
					accentColor: '#ff6b81'
				},
				visualRegions: [],
				stationBug: null
			})
		);
		expect(first.video.finishing.profile.schema).toBe('aimvs-media-finishing/v1');
		expect(first.video.finishing.overlays.length).toBeGreaterThanOrEqual(2);
		expect(first.overlays).toHaveLength(2);
		expect(first.overlays.map((overlay) => overlay.trackIndex)).toEqual([1, 2]);
		expect(first.overlays[0]).toMatchObject({
			startSeconds: 0,
			endSeconds: 1,
			lines: ['Alice', 'First Light', 'Nightside Records'],
			style: 'panel',
			position: 'bottom-left',
			primaryColor: '#0f172a',
			accentColor: '#ff6b81'
		});
		expect(first.chapters).toEqual([
			{
				index: 1,
				startSeconds: 0,
				endSeconds: 1,
				title: '1. Alice — First Light'
			},
			{
				index: 2,
				startSeconds: 1,
				endSeconds: 2,
				title: '2. Alice — Second Wind'
			}
		]);
		expect(first.output).toEqual({
			encoder: 'software-h264',
			videoBitrate: '400k',
			preset: 'landscape'
		});
	});

	it('validates a supplied mix id', () => {
		const draft = makeDraft();

		expect(compileDjMixRenderPlan(draft, { mixId: 'midnight-mix-01' }).mixId).toBe(
			'midnight-mix-01'
		);
		for (const mixId of ['Bad-Mix', 'ab', '..', '-leading', 'has_underscore']) {
			expect(() => compileDjMixRenderPlan(draft, { mixId })).toThrowError(
				/dj_mix_render_mix_id_invalid/u
			);
		}
	});
});

describe.skipIf(!ffmpegAvailable || !ffprobeAvailable)('renderNativeDjMix', () => {
	it('applies loudness processing only for an explicit true render choice', async () => {
		for (const normalize of [undefined, true]) {
			const plan = compileDjMixRenderPlan(makeDraft(), {
				mixId: `normalize-${normalize === true ? 'enabled' : 'unspecified'}`
			});
			if (normalize === undefined) delete plan.audio.normalize;
			else plan.audio.normalize = normalize;
			const before = plan.audio.sources.map((source) => sha256Hex(source.filePath));
			const artifact = await renderNativeDjMix(plan, {
				artifactRoot: join(fixtureRoot, 'normalization-choice'),
				sourceRoots: [sourceRoot],
				fontFile,
				durationLimitSeconds: 0.5,
				timeoutMs: 60000
			});
			const filters = readFileSync(join(dirname(artifact.outputPath), 'filters.txt'), 'utf8');
			expect(filters.includes('loudnorm=')).toBe(normalize === true);
			expect(plan.audio.sources.map((source) => sha256Hex(source.filePath))).toEqual(before);
		}
	}, 60000);

	it('renders long-form output as resumable chunks with identity cleaned on success', async () => {
		const plan = compileDjMixRenderPlan(makeDraft(), { mixId: 'chunked-resume' });
		const root = join(fixtureRoot, 'chunked-render');
		const artifact = await renderNativeDjMix(plan, {
			artifactRoot: root,
			sourceRoots: [sourceRoot],
			fontFile,
			chunkSeconds: 1,
			timeoutMs: 120000
		});
		expect(existsSync(artifact.outputPath)).toBe(true);
		const measured = Number(
			spawnSync('ffprobe', [
				'-v',
				'error',
				'-show_entries',
				'format=duration',
				'-of',
				'default=nw=1:nk=1',
				artifact.outputPath
			]).stdout.toString().trim()
		);
		expect(measured).toBeGreaterThan(1.5);
		const chunks = readdirSync(join(root, 'dj-mixes'));
		expect(chunks.some((name) => name.includes('.render-chunks-'))).toBe(false);
	}, 120000);

	it('refuses a film whose audio stream ends before the declared recording clock', async () => {
		const draft = makeDraft();
		draft.audio.sources = draft.audio.sources.map((source, i) => ({
			...source,
			durationSeconds: 2,
			startOffsetSeconds: i * 2
		}));
		draft.tracks = draft.tracks.map((track, i) => ({
			...track,
			startSeconds: i * 2,
			endSeconds: (i + 1) * 2
		}));
		const plan = compileDjMixRenderPlan(draft, { mixId: 'short-audio-regression' });
		await expect(
			renderNativeDjMix(plan, {
				artifactRoot: join(fixtureRoot, 'short-audio-regression'),
				sourceRoots: [sourceRoot],
				fontFile,
				timeoutMs: 60000
			})
		).rejects.toMatchObject({ code: 'dj_mix_render_output_mismatch' });
	}, 60000);

	for (const resource of ['font', 'station-bug'] as const) {
		it(`refuses promotion when the ${resource} changes during a real render`, async () => {
			const privateFont = join(sourceRoot, `drift-${resource}.ttf`);
			copyFileSync(fontFile, privateFont);
			const image = join(sourceRoot, `drift-${resource}.png`);
			const made = spawnSync('ffmpeg', [
				'-v',
				'error',
				'-f',
				'lavfi',
				'-i',
				'color=c=blue:s=64x64',
				'-frames:v',
				'1',
				'-threads',
				'1',
				'-y',
				image
			]);
			if (made.status !== 0) throw Error(made.stderr.toString());
			const plan = compileDjMixRenderPlan(makeDraft(), { mixId: `resource-${resource}-drift` });
			plan.video.stationBug = { filePath: image, position: 'top-right', height: 24, opacity: 1 };
			const target = resource === 'font' ? privateFont : image;
			const wrapper = join(sourceRoot, `mutate-${resource}.mjs`);
			const nativeFfmpeg = spawnSync('which', ['ffmpeg'], { encoding: 'utf8' }).stdout.trim();
			writeFileSync(
				wrapper,
				`#!${process.execPath}\nimport {spawnSync} from 'node:child_process';\nimport {readFileSync,writeFileSync} from 'node:fs';\nconst args=process.argv.slice(2), result=spawnSync(${JSON.stringify(nativeFfmpeg)},args,{stdio:'inherit'});\nif(result.status===0 && !args.includes('-version'))writeFileSync(${JSON.stringify(target)},Buffer.concat([readFileSync(${JSON.stringify(target)}),Buffer.from([0])]));\nprocess.exit(result.status??1);\n`
			);
			chmodSync(wrapper, 0o755);
			const artifactRoot = join(fixtureRoot, `resource-${resource}-drift`);
			await expect(
				renderNativeDjMix(plan, {
					artifactRoot,
					sourceRoots: [sourceRoot],
					fontFile: privateFont,
					ffmpegPath: wrapper,
					timeoutMs: 60000,
					durationLimitSeconds: 0.5
				})
			).rejects.toMatchObject({ code: 'dj_mix_render_source_hash_mismatch' });
			expect(readdirSync(join(artifactRoot, 'dj-mixes'))).toEqual([]);
		}, 60000);
	}

	it('exports verified generation context and refuses missing or tampered cached sidecars', async () => {
		const image = join(sourceRoot, 'provenance-seed.png');
		const made = spawnSync('ffmpeg', [
			'-v',
			'error',
			'-f',
			'lavfi',
			'-i',
			'color=c=blue:s=32x18',
			'-frames:v',
			'1',
			'-threads',
			'1',
			'-y',
			image
		]);
		if (made.status !== 0) throw Error(made.stderr.toString());
		const sha = sha256Hex(image);
		const record: AssetProvenanceRecord = {
			schema: 'aimvs-dj-mix-provenance/v1',
			kind: 'generation',
			output: { assetId: 'asset-' + sha, sha256: sha, byteLength: statSync(image).size },
			generation: {
				jobId: 'fixture-job',
				provider: 'comfy',
				projectId: 'fixture',
				revision: 1,
				trackId: 'one',
				compiledDigest: 'a'.repeat(64),
				workflowId: 'fixture',
				workflowVersion: '1',
				workflowSha256: 'b'.repeat(64),
				context: { musicPrompt: 'Exact source direction', lyrics: 'Lúna on the sea' },
				redactedPaths: []
			}
		};
		const digest = djMixProvenanceDigest(record);
		const ref: AssetProvenanceRef = {
			id: 'prov-' + digest,
			sha256: digest,
			outputSha256: sha,
			kind: 'generation'
		};
		const draft = makeDraft();
		draft.visual = {
			regions: [
				{
					id: 'generated-seed',
					startSeconds: 0,
					endSeconds: 2,
					kind: 'image',
					filePath: image,
					sha256: sha,
					byteLength: statSync(image).size,
					sourceDurationSeconds: 2,
					inSeconds: 0,
					fit: 'cover',
					loop: true,
					card: 'none',
					provenanceRefs: [ref]
				}
			]
		};
		const plan = compileDjMixRenderPlan(draft, { mixId: 'provenance-export-fixture' });
		const options = {
			artifactRoot: join(fixtureRoot, 'provenance-export'),
			sourceRoots: [sourceRoot],
			fontFile,
			durationLimitSeconds: 0.4,
			timeoutMs: 60000
		};
		await expect(renderNativeDjMix(plan, options)).rejects.toMatchObject({
			code: 'dj_mix_render_provenance_reader_required'
		});
		let reads = 0;
		const readProvenance = async () => {
			reads++;
			return { ref, record };
		};
		const artifact = await renderNativeDjMix(plan, { ...options, readProvenance });
		expect(artifact.provenancePath).toBe(
			join(dirname(artifact.outputPath), 'generation-provenance.json')
		);
		const original = readFileSync(artifact.provenancePath!, 'utf8');
		const sidecar = JSON.parse(original);
		expect(sidecar.records[0].record.generation.context.lyrics).toBe('Lúna on the sea');
		expect(sidecar.regions[0].outputSha256).toBe(sha);
		const replay = await renderNativeDjMix(plan, { ...options, readProvenance });
		expect(replay.sha256).toBe(artifact.sha256);
		expect(reads).toBe(2);
		const evidence = JSON.parse(
			readFileSync(join(dirname(artifact.outputPath), 'artifact-evidence.json'), 'utf8')
		);
		expect(evidence.provenanceSha256).toBe(createHash('sha256').update(original).digest('hex'));
		writeFileSync(
			artifact.provenancePath!,
			original.replace('Exact source direction', 'Changed source direction')
		);
		await expect(renderNativeDjMix(plan, { ...options, readProvenance })).rejects.toMatchObject({
			code: 'dj_mix_render_provenance_changed'
		});
		rmSync(artifact.provenancePath!);
		await expect(renderNativeDjMix(plan, { ...options, readProvenance })).rejects.toMatchObject({
			code: 'dj_mix_render_provenance_changed'
		});
	}, 60000);

	it.each(deliveryEncoders)(
		'renders explicit delivery color, chapters, overlay and watermark with %s',
		async (encoder) => {
			const draft = makeDraft();
			draft.output.encoder = encoder;
			const plan = compileDjMixRenderPlan(draft);
			const artifactRoot = join(fixtureRoot, `artifacts-render-${encoder}`);
			const artifact = await renderNativeDjMix(plan, {
				artifactRoot,
				sourceRoots: [sourceRoot],
				fontFile,
				durationLimitSeconds: 2,
				timeoutMs: 60_000
			});

			const destination = dirname(artifact.outputPath);
			const outputPath = join(destination, 'output.mp4');
			const planPath = join(destination, 'render-plan.json');
			const evidencePath = join(destination, 'artifact-evidence.json');

			expect(artifact.artifactUri).toBe(
				`media-studio://dj-mixes/${basename(destination)}/output.mp4`
			);
			expect(artifact.outputPath).toBe(outputPath);
			expect(artifact.planPath).toBe(planPath);
			expect(artifact.durationSeconds).toBe(2);
			expect(existsSync(outputPath)).toBe(true);
			expect(statSync(outputPath).size).toBeGreaterThan(0);
			expect(artifact.byteLength).toBe(statSync(outputPath).size);
			expect(artifact.sha256).toBe(sha256Hex(outputPath));
			expect(artifact.sha256).toMatch(/^[a-f0-9]{64}$/u);

			expect(existsSync(planPath)).toBe(true);
			expect(existsSync(evidencePath)).toBe(true);
			expect(JSON.parse(readFileSync(planPath, 'utf8'))).toEqual(plan);
			expect(JSON.parse(readFileSync(evidencePath, 'utf8'))).toMatchObject({
				byteLength: artifact.byteLength,
				sha256: artifact.sha256
			});
			// The plan file is canonical JSON: compact, deterministic bytes.
			expect(readFileSync(planPath, 'utf8')).toContain('"schema":"aimvs-dj-mix-render-plan/v1"');

			const probe = spawnSync(
				'ffprobe',
				[
					'-v',
					'error',
					'-show_entries',
					'stream=codec_type,sample_rate,pix_fmt,color_range,color_space,color_transfer,color_primaries:format=duration',
					'-show_chapters',
					'-of',
					'json',
					outputPath
				],
				{ encoding: 'utf8', timeout: 30_000 }
			);
			expect(probe.status).toBe(0);
			const probed = JSON.parse(probe.stdout) as {
				streams: Array<{
					codec_type: string;
					sample_rate?: string;
					pix_fmt?: string;
					color_range?: string;
					color_space?: string;
					color_transfer?: string;
					color_primaries?: string;
				}>;
				format: { duration: string };
				chapters?: unknown[];
			};
			expect(probed.streams.filter((stream) => stream.codec_type === 'video')).toHaveLength(1);
			const audioStreams = probed.streams.filter((stream) => stream.codec_type === 'audio');
			expect(audioStreams).toHaveLength(1);
			expect(audioStreams[0]?.sample_rate).toBe('48000');
			expect(Number(probed.format.duration)).toBeGreaterThan(1.5);
			expect(Number(probed.format.duration)).toBeLessThan(2.3);
			expect(probed.chapters).toHaveLength(2);
			expect(probed.streams.find((stream) => stream.codec_type === 'video')).toMatchObject({
				pix_fmt: 'yuv420p',
				color_range: 'tv',
				color_space: 'bt709',
				color_transfer: 'bt709',
				color_primaries: 'bt709'
			});
		},
		60_000
	);

	it('exports only compiled chapters when an admitted source contains unrelated chapters', async () => {
		const sourceMetadata = join(sourceRoot, 'source-chapters.txt');
		const chapteredAudio = join(sourceRoot, 'source-chapters.m4a');
		writeFileSync(
			sourceMetadata,
			';FFMETADATA1\ntitle=Unrelated original\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=Foreign source chapter\n'
		);
		const prepared = spawnSync(
			'ffmpeg',
			[
				'-v',
				'error',
				'-i',
				join(sourceRoot, 'part-one.wav'),
				'-i',
				sourceMetadata,
				'-map',
				'0:a:0',
				'-map_metadata',
				'1',
				'-map_chapters',
				'1',
				'-c:a',
				'aac',
				'-y',
				chapteredAudio
			],
			{ encoding: 'utf8', timeout: 30_000 }
		);
		expect(prepared.status, prepared.stderr).toBe(0);
		const inputProbe = spawnSync(
			'ffprobe',
			['-v', 'error', '-show_chapters', '-of', 'json', chapteredAudio],
			{ encoding: 'utf8', timeout: 30_000 }
		);
		expect(JSON.parse(inputProbe.stdout).chapters).toHaveLength(1);
		const draft = makeDraft();
		draft.audio.sources[0] = {
			...audioSource('chaptered-audio', chapteredAudio, 0),
			codec: 'aac',
			bitDepth: 0
		};
		draft.output.chapters = false;
		const plan = compileDjMixRenderPlan(draft, { mixId: 'chapter-authority' });
		const artifact = await renderNativeDjMix(plan, {
			artifactRoot: join(fixtureRoot, 'chapter-authority'),
			sourceRoots: [sourceRoot],
			fontFile,
			timeoutMs: 60_000
		});
		const outputProbe = spawnSync(
			'ffprobe',
			['-v', 'error', '-show_chapters', '-show_format', '-of', 'json', artifact.outputPath],
			{ encoding: 'utf8', timeout: 30_000 }
		);
		expect(outputProbe.status).toBe(0);
		const outputMetadata = JSON.parse(outputProbe.stdout);
		expect(outputMetadata.chapters).toEqual([]);
		expect(outputMetadata.format.tags.title).toBeUndefined();
		expect(sha256Hex(chapteredAudio)).toBe(plan.audio.sources[0].sha256);
		expect(
			JSON.parse(readFileSync(join(dirname(artifact.outputPath), 'render-request.json'), 'utf8'))
		).toHaveProperty('deliveryProfileVersion', 1);
	}, 60_000);

	it('replays the exact spec and gives changed creative state a distinct artifact', async () => {
		const plan = compileDjMixRenderPlan(makeDraft(), {
			mixId: 'idempotent-mix'
		});
		const artifactRoot = join(fixtureRoot, 'artifacts-idempotent');
		const options = {
			artifactRoot,
			sourceRoots: [sourceRoot],
			fontFile,
			durationLimitSeconds: 2,
			timeoutMs: 60_000
		};

		const first = await renderNativeDjMix(plan, options);
		const replay = await renderNativeDjMix(plan, options);

		expect(replay).toEqual(first);
		expect(replay.sha256).toBe(first.sha256);

		const changed = await renderNativeDjMix({ ...plan, title: 'Changed' }, options);
		expect(changed.outputPath).not.toBe(first.outputPath);
		expect(existsSync(first.outputPath)).toBe(true);
	}, 60_000);

	it('keeps limited proofs separate from full exports and refuses a stale input hash', async () => {
		const plan = compileDjMixRenderPlan(makeDraft(), {
			mixId: 'proof-full-regression'
		});
		const options = {
			artifactRoot: join(fixtureRoot, 'proof-full'),
			sourceRoots: [sourceRoot],
			fontFile,
			timeoutMs: 60000
		};
		const proof = await renderNativeDjMix(plan, {
			...options,
			durationLimitSeconds: 0.5
		});
		const full = await renderNativeDjMix(plan, options);
		expect(proof.outputPath).not.toBe(full.outputPath);
		expect(proof.durationSeconds).toBeCloseTo(0.5, 1);
		expect(full.durationSeconds).toBeCloseTo(2, 1);
		expect(await renderNativeDjMix(plan, options)).toEqual(full);
		const stale = {
			...plan,
			audio: {
				...plan.audio,
				sources: plan.audio.sources.map((source, i) =>
					i === 0 ? { ...source, sha256: 'f'.repeat(64) } : source
				)
			}
		};
		await expect(renderNativeDjMix(stale, options)).rejects.toMatchObject({
			code: 'dj_mix_render_source_hash_mismatch'
		});
	}, 60000);

	it('converts full-range SDR samples to limited range before tagging the delivery', async () => {
		const fullRange = join(sourceRoot, 'full-range.mkv');
		const generated = spawnSync(
			'ffmpeg',
			[
				'-v',
				'error',
				'-f',
				'lavfi',
				'-i',
				"nullsrc=s=320x180:r=10:d=1,format=yuv444p,geq=lum='if(lt(X,W/2),0,255)':cb=128:cr=128",
				'-c:v',
				'ffv1',
				'-color_range',
				'pc',
				'-colorspace',
				'bt709',
				'-color_primaries',
				'bt709',
				'-color_trc',
				'bt709',
				'-y',
				fullRange
			],
			{ encoding: 'utf8', timeout: 30_000 }
		);
		expect(generated.status, generated.stderr).toBe(0);
		const draft = makeDraft();
		draft.audio.sources = [draft.audio.sources[0]];
		draft.tracks = [draft.tracks[0]];
		draft.branding.watermark = false;
		draft.visual = {
			regions: [
				{
					id: 'full-range-sdr',
					kind: 'video',
					filePath: fullRange,
					sha256: sha256Hex(fullRange),
					byteLength: statSync(fullRange).size,
					sourceDurationSeconds: 1,
					startSeconds: 0,
					endSeconds: 1,
					inSeconds: 0,
					fit: 'cover',
					loop: false,
					card: 'none'
				}
			]
		};
		const plan = compileDjMixRenderPlan(draft, { mixId: 'full-range-delivery' });
		plan.video.finishing.overlays = [];
		const artifact = await renderNativeDjMix(plan, {
			artifactRoot: join(fixtureRoot, 'full-range-delivery'),
			sourceRoots: [sourceRoot],
			fontFile,
			timeoutMs: 60_000
		});
		const samples = spawnSync('ffmpeg', [
			'-v',
			'error',
			'-ss',
			'0.5',
			'-i',
			artifact.outputPath,
			'-map',
			'0:v:0',
			'-frames:v',
			'1',
			'-pix_fmt',
			'yuv420p',
			'-f',
			'rawvideo',
			'-'
		]);
		expect(samples.status).toBe(0);
		const black = samples.stdout[90 * 320 + 40];
		const white = samples.stdout[90 * 320 + 280];
		expect(black).toBeGreaterThanOrEqual(14);
		expect(black).toBeLessThanOrEqual(18);
		expect(white).toBeGreaterThanOrEqual(233);
		expect(white).toBeLessThanOrEqual(237);
	}, 60_000);

	it('renders the same measured amber envelope used in preview', async () => {
		const draft = makeDraft();
		draft.audio.sources = [draft.audio.sources[0]];
		draft.tracks = [draft.tracks[0]];
		draft.branding.watermark = false;
		draft.visual = {
			background: { kind: 'color', color: '#000000' },
			regions: [
				{
					id: 'base',
					kind: 'color',
					startSeconds: 0,
					endSeconds: 1,
					inSeconds: 0,
					fit: 'cover',
					loop: true,
					card: 'none'
				}
			]
		};
		const artifactRoot = join(fixtureRoot, 'reactive');
		const source = draft.audio.sources[0];
		const analysis = await analyzeLocalAudio({
			sourcePath: source.filePath,
			sourceSha256: source.sha256,
			sourceRoots: [sourceRoot],
			artifactRoot
		});
		draft.visual.reactivity = {
			analysisId: analysis.id,
			analysisSha256: analysis.sha256,
			preset: 'amber-glow',
			intensity: 1
		};
		const artifact = await renderNativeDjMix(compileDjMixRenderPlan(draft), {
			artifactRoot,
			sourceRoots: [sourceRoot],
			fontFile,
			timeoutMs: 60000
		});
		const pixel = spawnSync('ffmpeg', [
			'-v',
			'error',
			'-ss',
			'0.5',
			'-i',
			artifact.outputPath,
			'-vf',
			'crop=2:2:160:90,format=rgb24',
			'-frames:v',
			'1',
			'-f',
			'rawvideo',
			'pipe:1'
		]);
		expect(pixel.status).toBe(0);
		const opacity = reactiveOpacityAt(analysis, 0.5, 'amber-glow', 1);
		expect(Math.abs(pixel.stdout[0] - Math.round(255 * opacity))).toBeLessThan(7);
		expect(pixel.stdout[0]).toBeGreaterThan(pixel.stdout[2]);
	}, 60000);

	it('refuses sources outside the configured roots, missing sources and a missing font', async () => {
		const artifactRoot = join(fixtureRoot, 'artifacts-refusals');
		const roguePath = join(outsideRoot, 'rogue.wav');
		renderWav(roguePath, 550);

		const outsidePlan = compileDjMixRenderPlan(makeDraft(), {
			mixId: 'outside-source-mix'
		});
		const rogue = {
			...outsidePlan,
			audio: {
				...outsidePlan.audio,
				sources: outsidePlan.audio.sources.map((source, index) =>
					index === 0 ? { ...source, filePath: roguePath } : source
				)
			}
		};
		await expect(
			renderNativeDjMix(rogue, {
				artifactRoot,
				sourceRoots: [sourceRoot],
				fontFile,
				durationLimitSeconds: 2,
				timeoutMs: 60_000
			})
		).rejects.toMatchObject({ code: 'dj_mix_render_source_outside_roots' });

		const missingPlan = compileDjMixRenderPlan(makeDraft(), {
			mixId: 'missing-source-mix'
		});
		const missing = {
			...missingPlan,
			audio: {
				...missingPlan.audio,
				sources: missingPlan.audio.sources.map((source, index) =>
					index === 0 ? { ...source, filePath: join(sourceRoot, 'missing.wav') } : source
				)
			}
		};
		await expect(
			renderNativeDjMix(missing, {
				artifactRoot,
				sourceRoots: [sourceRoot],
				fontFile,
				durationLimitSeconds: 2,
				timeoutMs: 60_000
			})
		).rejects.toMatchObject({ code: 'dj_mix_render_source_missing' });

		const fontPlan = compileDjMixRenderPlan(makeDraft(), {
			mixId: 'font-missing-mix'
		});
		await expect(
			renderNativeDjMix(fontPlan, {
				artifactRoot,
				sourceRoots: [sourceRoot],
				durationLimitSeconds: 2,
				timeoutMs: 60_000
			})
		).rejects.toMatchObject({ code: 'dj_mix_render_font_required' });
	}, 60_000);
});
