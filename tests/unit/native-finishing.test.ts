// SPDX-License-Identifier: MIT
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileFinishingRenderPlan, createDefaultFinishingProfile } from '$lib/finishing';
import { compileNativeFinishingCommand } from '$lib/server/quality/native-finishing';

const ffmpegAvailable = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

const runtime = {
	inputFile: '/media/raw.mp4',
	outputFile: '/media/delivery.mp4',
	mainDimensions: { width: 1920, height: 1080 }
};

describe('native finishing adapter', () => {
	it('compiles the same approved plan to the same shell-free argument vector', () => {
		const plan = compileFinishingRenderPlan({
			profile: createDefaultFinishingProfile(),
			durationSeconds: 8,
			engine: 'native-ffmpeg'
		});

		const first = compileNativeFinishingCommand(plan, runtime);
		const second = compileNativeFinishingCommand(plan, runtime);

		expect(first).toEqual(second);
		expect(first.args).toContain('/media/raw.mp4');
		expect(first.args).toContain('/media/delivery.mp4');
		expect(first.args).toContain('libx264');
		expect(first.args).toContain('pipe:1');
		expect(first.filterComplex).toContain('eq=brightness=0:contrast=1:saturation=1');
		expect(first.args.slice(first.args.indexOf('-map'), first.args.indexOf('-map') + 4)).toEqual([
			'-map',
			'[vout]',
			'-map',
			'0:a?'
		]);
	});

	it('harvests donor geometry, timing, fades, and keyframe interpolation', () => {
		const profile = createDefaultFinishingProfile();
		profile.output = { ...profile.output!, preset: 'vertical', fit: 'blur' };
		profile.overlays = [
			{
				kind: 'logo',
				id: 'channel-mark',
				assetId: 'asset-channel-mark',
				width: 0.2,
				anchor: 'top-right',
				margin: 0.05,
				opacity: 0.8,
				rotationDegrees: 5,
				timing: { startSeconds: 1, endSeconds: 7, fadeInSeconds: 0.25, fadeOutSeconds: 0.5 },
				keyframes: [
					{ timeSeconds: 1, x: 0.25, y: 0.25 },
					{ timeSeconds: 6, x: 0.75, y: 0.75 }
				]
			},
			{
				kind: 'text',
				id: 'title',
				content: 'AIMVS: 100%',
				fontFamily: 'Inter',
				fontWeight: 700,
				fontSizePixels: 72,
				color: '#ffffff',
				align: 'center',
				stylePreset: 'black-panel',
				anchor: 'bottom-left',
				margin: 0.08,
				opacity: 1,
				timing: { startSeconds: 0, endSeconds: 8, fadeInSeconds: 0, fadeOutSeconds: 0 }
			}
		];
		const plan = compileFinishingRenderPlan({
			profile,
			durationSeconds: 8,
			engine: 'native-ffmpeg'
		});
		const command = compileNativeFinishingCommand(plan, {
			...runtime,
			logoFiles: { 'asset-channel-mark': '/media/channel-mark.png' },
			fontFiles: { 'Inter:700': 'inter-700.ttf' }
		});

		expect(command.logoInputs).toEqual([
			{ assetId: 'asset-channel-mark', file: '/media/channel-mark.png' }
		]);
		expect(command.filterComplex).toContain('crop=1080:1920,boxblur=25');
		expect(command.filterComplex).toContain('rotate=5*PI/180');
		expect(command.filterComplex).toContain('if(lt(t\\,6)');
		expect(command.filterComplex).toContain('drawtext=fontfile=inter-700.ttf');
		expect(command.filterComplex).toContain('text=AIMVS\\\\: 100%%');
		expect(command.filterComplex).toContain('box=1:boxcolor=black@0.78:boxborderw=18');
		expect(command.filterComplex).toContain('movie=filename=/media/channel-mark.png:');
		expect(command.args.filter((arg) => arg === '-i')).toHaveLength(1);
	});

	it('resolves an italic drawtext face by its italic key and never falls back to roman', () => {
		const profile = createDefaultFinishingProfile();
		profile.overlays = [
			{
				kind: 'text',
				id: 'italic-title',
				content: 'Italic',
				fontFamily: 'Roboto',
				fontWeight: 700,
				italic: true,
				fontSizePixels: 72,
				color: '#ffffff',
				align: 'center',
				stylePreset: 'black-panel',
				anchor: 'bottom-left',
				margin: 0.08,
				opacity: 1,
				timing: { startSeconds: 0, endSeconds: 8, fadeInSeconds: 0, fadeOutSeconds: 0 }
			}
		];
		const plan = compileFinishingRenderPlan({
			profile,
			durationSeconds: 8,
			engine: 'native-ffmpeg'
		});

		const italic = compileNativeFinishingCommand(plan, {
			...runtime,
			fontFiles: { 'Roboto:700:italic': 'roboto-700-italic.ttf' }
		});
		expect(italic.filterComplex).toContain('drawtext=fontfile=roboto-700-italic.ttf');

		expect(() =>
			compileNativeFinishingCommand(plan, {
				...runtime,
				fontFiles: { 'Roboto:700': 'roboto-700-normal.ttf' }
			})
		).toThrow(/finishing_font_asset_missing:Roboto:700:italic/);
	});

	it('escapes Windows drive letters and path separators through both FFmpeg parsers', () => {
		const profile = createDefaultFinishingProfile();
		profile.output = { ...profile.output!, autoCaptions: true };
		const plan = compileFinishingRenderPlan({
			profile,
			durationSeconds: 8,
			engine: 'native-ffmpeg'
		});
		const command = compileNativeFinishingCommand(plan, {
			...runtime,
			captionsAssFile: 'C:\\Studio 100%\\words.ass',
			captionsFontsDirectory: 'D:\\Studio Fonts'
		});
		expect(command.filterComplex).toContain(
			'ass=filename=C\\\\:\\\\\\\\Studio 100%\\\\\\\\words.ass:fontsdir=D\\\\:\\\\\\\\Studio Fonts'
		);
	});

	it('refuses missing sidecar capabilities instead of degrading output', () => {
		const captions = createDefaultFinishingProfile();
		captions.output = { ...captions.output!, autoCaptions: true };
		const captionsPlan = compileFinishingRenderPlan({
			profile: captions,
			durationSeconds: 8,
			engine: 'native-ffmpeg'
		});
		expect(() => compileNativeFinishingCommand(captionsPlan, runtime)).toThrow(
			/finishing_captions_artifact_required/
		);

		const normalized = createDefaultFinishingProfile();
		normalized.output = { ...normalized.output!, normalizeAudio: true };
		const normalizedPlan = compileFinishingRenderPlan({
			profile: normalized,
			durationSeconds: 8,
			engine: 'native-ffmpeg'
		});
		expect(() => compileNativeFinishingCommand(normalizedPlan, runtime)).toThrow(
			/finishing_loudness_probe_required/
		);

		const hardware = createDefaultFinishingProfile();
		hardware.output = { ...hardware.output!, encoder: 'mac-hardware-h264' };
		const hardwarePlan = compileFinishingRenderPlan({
			profile: hardware,
			durationSeconds: 8,
			engine: 'native-ffmpeg'
		});
		expect(() => compileNativeFinishingCommand(hardwarePlan, runtime)).toThrow(
			/finishing_hardware_encoder_unavailable/
		);
	});

	it('strips control characters and masks emails in originAttribution finishing overlays without filtergraph injection', () => {
		const profile = createDefaultFinishingProfile();
		profile.overlays = [
			{
				kind: 'text',
				id: 'origin-credit',
				role: 'attribution',
				content: '',
				attribution: {
					title: '',
					creator: '',
					platform: '',
					handles: '',
					custodianName: 'editor@musicvideoshow.ai',
					originAttribution: {
						originSource: 'nasa_av',
						originAgencyOrAuthor: 'NASA: MSFC',
						originTitle: "Apollo 11; 100% [Archive] 'Reel'",
						originUrl: 'https://images.nasa.gov/details/apollo-11',
						originYear: 1969,
						licenseCode: 'US-GOV-PD',
						licenseUrl: 'https://www.usa.gov/government-copyright',
						archiveIdentifier: 'NARA-255'
					}
				},
				attributionLayout: 'stacked',
				stylePreset: 'black-panel',
				fontFamily: 'Inter',
				fontWeight: 700,
				fontSizePixels: 36,
				color: '#ffffff',
				align: 'left',
				anchor: 'bottom-left',
				margin: 0.1,
				opacity: 1,
				timing: { startSeconds: 1.2, endSeconds: 8.2, fadeInSeconds: 0.25, fadeOutSeconds: 0.25 }
			}
		];
		const plan = compileFinishingRenderPlan({
			profile,
			durationSeconds: 16,
			engine: 'native-ffmpeg'
		});
		const command = compileNativeFinishingCommand(plan, {
			...runtime,
			fontFiles: { 'Inter:700': 'inter-700.ttf' }
		});
		expect(command.filterComplex).toContain('CUSTODIAN editor');
		expect(command.filterComplex).not.toContain('@musicvideoshow.ai');
		expect(command.filterComplex).toContain('100%%');
		expect(command.filterComplex).toContain('\\[Archive\\]');
		expect(command.filterComplex).toContain('\\;');
		expect(command.filterComplex).toContain('expansion=none');
	});

	it.skipIf(!ffmpegAvailable)(
		'escapes textfile= paths containing colons and apostrophes for FFmpeg',
		() => {
			const dir = mkdtempSync(join(tmpdir(), 'nf-path-'));
			try {
				const textFile = join(dir, "credit:a'b,c;d[1].txt");
				writeFileSync(textFile, 'Apollo 11\nNASA · nasa_av (1969)\nUS-GOV-PD · NARA-255', 'utf8');
				const profile = createDefaultFinishingProfile();
				profile.overlays = [
					{
						kind: 'text',
						id: 'origin-credit',
						content: 'placeholder',
						fontFamily: 'Inter',
						fontWeight: 700,
						fontSizePixels: 24,
						color: '#ffffff',
						align: 'left',
						anchor: 'bottom-left',
						margin: 0.1,
						opacity: 1,
						timing: { startSeconds: 0, endSeconds: 0.2, fadeInSeconds: 0, fadeOutSeconds: 0 }
					}
				];
				const plan = compileFinishingRenderPlan({
					profile,
					durationSeconds: 0.2,
					engine: 'native-ffmpeg'
				});
				const fontFile = resolve(process.cwd(), 'static/fonts/inter-700-normal.ttf');
				const command = compileNativeFinishingCommand(plan, {
					inputFile: 'lavfi-placeholder',
					outputFile: join(dir, 'out.mp4'),
					mainDimensions: { width: 320, height: 180 },
					fontFiles: { 'Inter:700': fontFile },
					textFiles: { 'origin-credit': textFile }
				});
				expect(command.filterComplex).toContain('textfile=');
				expect(command.filterComplex).not.toContain('text=placeholder');
				const res = spawnSync(
					'ffmpeg',
					[
						'-nostdin',
						'-hide_banner',
						'-loglevel',
						'error',
						'-f',
						'lavfi',
						'-i',
						'color=c=black:s=320x180:d=0.2',
						'-filter_complex',
						command.filterComplex!,
						'-map',
						'[vout]',
						'-f',
						'null',
						'-'
					],
					{ encoding: 'utf8' }
				);
				expect(res.status).toBe(0);
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		}
	);
});
