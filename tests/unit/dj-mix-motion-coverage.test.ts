// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import assert from 'node:assert/strict';
import { expect, it } from 'vitest';
import { djMixDraftSchema } from '../../src/lib/dj-mix/contracts.ts';
import { compileDjMixMotionCoverage } from '../../src/lib/dj-mix/motion-coverage.ts';

function fixture() {
	return djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Continuous shot check',
		artist: 'QA',
		audio: {
			normalize: false,
			sources: [
				{
					id: 'audio',
					filePath: '/fixture/audio.wav',
					sha256: 'a'.repeat(64),
					byteLength: 960000,
					durationSeconds: 10,
					sampleRate: 48000,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [
			{ id: 'track', index: 1, startSeconds: 0, endSeconds: 10, title: 'Track', artist: 'QA' }
		],
		visual: {
			regions: [
				{
					id: 'art',
					startSeconds: 0,
					endSeconds: 10,
					kind: 'image',
					filePath: '/fixture/still.png',
					sha256: 'b'.repeat(64),
					byteLength: 100,
					sourceDurationSeconds: 10
				}
			]
		},
		production: {
			sourceSha256: 'a'.repeat(64),
			videoLayers: [{ id: 'picture', name: 'Picture', enabled: true, clips: [] }]
		},
		branding: {},
		output: { fps: 30 }
	});
}
function clip(id: string, start: number, end: number, duration: number) {
	return {
		id,
		clock: 'program' as const,
		startSeconds: start,
		endSeconds: end,
		filePath: '/fixture/' + id + '.webm',
		sha256: (id === 'first' ? 'c' : 'd').repeat(64),
		byteLength: 100,
		sourceDurationSeconds: duration,
		inSeconds: 0,
		kind: 'video' as const,
		fit: 'cover' as const,
		loop: false,
		x: 0.5,
		y: 0.5,
		width: 1,
		height: 1,
		opacity: 1,
		fadeInSeconds: 0,
		fadeOutSeconds: 0,
		keyframes: []
	};
}
it('reports conservative native video coverage', () => {
	const reset = fixture();
	reset.production!.videoLayers[0].clips = [clip('first', 0, 3, 3)];
	let audit = compileDjMixMotionCoverage(reset);
	assert.equal(audit.firstPassVideoFrames, 90);
	assert.deepEqual(audit.uncoveredRanges, [{ startFrame: 90, endFrameExclusive: 300 }]);

	const continuous = fixture();
	continuous.production!.videoLayers[0].clips = [clip('first', 0, 3, 3), clip('second', 3, 10, 7)];
	audit = compileDjMixMotionCoverage(continuous);
	assert.equal(audit.completeFirstPassVideoCoverage, true);
	assert.equal(audit.firstPassVideoFrames, 300);
	assert.deepEqual(audit.uncoveredRanges, []);

	const exhausted = fixture();
	exhausted.visual!.regions = [
		{
			id: 'short',
			startSeconds: 0,
			endSeconds: 10,
			kind: 'video',
			filePath: '/fixture/native.webm',
			sha256: 'c'.repeat(64),
			byteLength: 100,
			sourceDurationSeconds: 3,
			inSeconds: 1,
			fit: 'cover',
			loop: true,
			card: 'none'
		}
	];
	audit = compileDjMixMotionCoverage(exhausted);
	assert.equal(audit.firstPassVideoFrames, 60);
	assert.deepEqual(
		audit.risks.map((r) => r.reason),
		['repeated_source_playback', 'range_exceeds_first_source_pass']
	);

	const clock = fixture();
	clock.production!.program.prerollSeconds = 2;
	const shifted = clip('first', 0, 3, 3);
	shifted.clock = 'recording' as 'program';
	clock.production!.videoLayers[0].clips = [shifted];
	audit = compileDjMixMotionCoverage(clock);
	assert.deepEqual(
		audit.spans.map(({ startFrame, endFrameExclusive }) => ({ startFrame, endFrameExclusive })),
		[{ startFrame: 60, endFrameExclusive: 150 }]
	);
	assert.equal(audit.chapters[0].startFrame, 60);
	assert.equal(audit.chapters[0].uncoveredFrames, 210);

	const reused = fixture();
	reused.production!.videoLayers[0].clips = [
		clip('first', 0, 3, 3),
		{ ...clip('second', 3, 6, 3), sha256: 'c'.repeat(64) }
	];
	audit = compileDjMixMotionCoverage(reused);
	assert.deepEqual(audit.repeatedVideoSources, [
		{ sha256: 'c'.repeat(64), ids: ['first', 'second'] }
	]);

	const disabled = fixture();
	disabled.production!.videoLayers[0].enabled = false;
	disabled.production!.videoLayers[0].clips = [clip('first', 0, 10, 10)];
	audit = compileDjMixMotionCoverage(disabled);
	assert.equal(audit.firstPassVideoFrames, 0);

	const unknown = fixture();
	unknown.visual!.regions = [
		{
			id: 'unknown',
			startSeconds: 0,
			endSeconds: 10,
			kind: 'video',
			inSeconds: 0,
			fit: 'cover',
			loop: false,
			card: 'none'
		}
	];
	audit = compileDjMixMotionCoverage(unknown);
	assert.equal(audit.firstPassVideoFrames, 0);
	assert.equal(audit.risks[0].reason, 'native_duration_unknown');

	const cropped = fixture();
	cropped.production!.videoLayers[0].clips = [
		{
			...clip('first', 0, 10, 10),
			width: 1.024,
			height: 1.024,
			keyframes: [
				{ timeSeconds: 0, x: 0.505, y: 0.505 },
				{ timeSeconds: 9, x: 0.496, y: 0.496 }
			]
		}
	];
	audit = compileDjMixMotionCoverage(cropped);
	assert.equal(audit.firstPassVideoFrames, 300);
	cropped.production!.videoLayers[0].clips[0].keyframes[1].x = 0.55;
	expect(compileDjMixMotionCoverage(cropped).firstPassVideoFrames).toBe(0);
	cropped.production!.videoLayers[0].clips[0].keyframes[1].x = 0.496;
	cropped.production!.videoLayers[0].clips[0].opacity = 0.42;
	assert.equal(compileDjMixMotionCoverage(cropped).firstPassVideoFrames, 0);
	expect(JSON.stringify(continuous)).not.toContain('motion-coverage');
});
