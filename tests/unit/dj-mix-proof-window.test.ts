// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { expect, it } from 'vitest';
import { djMixDraftSchema } from '../../src/lib/dj-mix/contracts.ts';
import { compileDjMixRenderPlan } from '../../src/lib/dj-mix/render-plan.ts';
import { proofVisualWindow } from '../../mcp/native-dj-mix-render.ts';

function fixture(align: 'start' | 'midpoint' | 'end' = 'end') {
	const sha256 = 'a'.repeat(64);
	const media = {
		filePath: '/fixture/video.mp4',
		sha256,
		byteLength: 100,
		sourceDurationSeconds: 2,
		kind: 'video',
		clock: 'program'
	};
	return compileDjMixRenderPlan(
		djMixDraftSchema.parse({
			schemaVersion: 1,
			state: 'draft',
			title: 'Proof window',
			artist: 'QA',
			audio: {
				sources: [
					{
						id: 'master',
						filePath: '/fixture/master.wav',
						sha256,
						byteLength: 100,
						durationSeconds: 30,
						sampleRate: 48000,
						channels: 2,
						bitDepth: 16,
						codec: 'pcm_s16le',
						startOffsetSeconds: 0
					}
				]
			},
			tracks: [
				{ id: 'track', index: 1, startSeconds: 0, endSeconds: 30, title: 'Fixture', artist: 'QA' }
			],
			visual: {
				regions: [
					{
						id: 'first',
						kind: 'color',
						startSeconds: 0,
						endSeconds: 10,
						transitionToNext: { type: 'fade', durationSeconds: 2, align }
					},
					{ id: 'second', kind: 'color', startSeconds: 10, endSeconds: 20 },
					{ id: 'third', kind: 'color', startSeconds: 20, endSeconds: 30 }
				]
			},
			production: {
				sourceSha256: sha256,
				program: { prerollSeconds: 4, postrollSeconds: 1 },
				videoLayers: [
					{
						id: 'layer',
						name: 'Picture',
						clips: [
							{ ...media, id: 'early-program', startSeconds: 1, endSeconds: 2 },
							{
								...media,
								id: 'recording-layer',
								clock: 'recording',
								startSeconds: 9,
								endSeconds: 10
							},
							{ ...media, id: 'future', startSeconds: 25, endSeconds: 26 }
						]
					}
				]
			},
			branding: {},
			output: { fps: 30 }
		})
	);
}

it('retains incoming images before end- and midpoint-aligned boundaries', () => {
	const end = fixture('end');
	expect(proofVisualWindow(end, 12.5).regions.map((region) => region.id)).toEqual([
		'first',
		'second'
	]);
	expect(proofVisualWindow(end, 12).regions.map((region) => region.id)).toEqual(['first']);
	expect(proofVisualWindow(fixture('midpoint'), 13.5).regions.map((region) => region.id)).toEqual([
		'first',
		'second'
	]);
	expect(proofVisualWindow(fixture('start'), 13.5).regions.map((region) => region.id)).toEqual([
		'first'
	]);
});

it('converts layer clocks once and keeps the padded base during a preroll proof', () => {
	const plan = fixture();
	const window = proofVisualWindow(plan, 13);
	expect(window.clips.map((clip) => clip.id)).toEqual(['early-program']);
	expect(proofVisualWindow(plan, 13.1).clips.map((clip) => clip.id)).toEqual([
		'early-program',
		'recording-layer'
	]);
	expect(proofVisualWindow(plan, 2).regions.map((region) => region.id)).toEqual(['first']);
	expect(plan.video.visualRegions).toHaveLength(3);
	expect(plan.production!.videoLayers[0].clips).toHaveLength(3);
});

it('preserves complete full-render input arrays and order', () => {
	const plan = fixture();
	const selected = proofVisualWindow(plan, plan.durationSeconds);
	expect(selected.regions).toBe(plan.video.visualRegions);
	expect(selected.clips.map((clip) => clip.id)).toEqual([
		'early-program',
		'recording-layer',
		'future'
	]);
});
