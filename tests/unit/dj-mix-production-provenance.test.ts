// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import {
	productionVideoClipSchema,
	djMixProductionSchema
} from '../../src/lib/dj-mix/production.ts';
import { djMixDraftSchema } from '../../src/lib/dj-mix/contracts.ts';
import type { AssetProvenanceRef } from '../../src/lib/dj-mix/provenance.ts';

const sha = 'a'.repeat(64);
const ref = (outputSha256: string, kind: AssetProvenanceRef['kind'] = 'generation') => ({
	id: 'prov-' + 'b'.repeat(64),
	sha256: 'b'.repeat(64),
	outputSha256,
	kind
});
const clip = {
	id: 'v08',
	clock: 'recording',
	startSeconds: 0,
	endSeconds: 2,
	filePath: '/admitted/worm.webm',
	sha256: sha,
	byteLength: 100,
	sourceDurationSeconds: 3,
	kind: 'video'
};

describe('production video provenance output binding', () => {
	it.each(['generation', 'frame-extraction', 'editorial-motion'] as const)(
		'rejects stale %s provenance after replacing the source',
		(kind) => {
			const result = productionVideoClipSchema.safeParse({
				...clip,
				provenanceRefs: [ref('c'.repeat(64), kind)]
			});
			expect(result.success).toBe(false);
			if (!result.success)
				expect(result.error.issues[0].path).toEqual(['provenanceRefs', 0, 'outputSha256']);
		}
	);
	it('checks every reference rather than accepting one matching entry', () => {
		const result = productionVideoClipSchema.safeParse({
			...clip,
			provenanceRefs: [ref(sha), ref('c'.repeat(64))]
		});
		expect(result.success).toBe(false);
		if (!result.success)
			expect(result.error.issues[0].path).toEqual(['provenanceRefs', 1, 'outputSha256']);
	});
	it.each(['video', 'image'] as const)(
		'retains matching references for %s without changing source custody or timing',
		(kind) => {
			const input = { ...clip, kind, provenanceRefs: [ref(sha)] };
			const parsed = productionVideoClipSchema.parse(input);
			expect(parsed).toMatchObject(input);
		}
	);
	it('preserves legacy clips without provenance and clips whose stale provenance was explicitly cleared', () => {
		expect(productionVideoClipSchema.safeParse(clip).success).toBe(true);
		expect(productionVideoClipSchema.safeParse({ ...clip, provenanceRefs: [] }).success).toBe(true);
	});
	it('rejects stale provenance in disabled layers as well as active production drafts', () => {
		const result = djMixProductionSchema.safeParse({
			sourceSha256: 'd'.repeat(64),
			videoLayers: [
				{
					id: 'research',
					name: 'Research',
					enabled: false,
					clips: [{ ...clip, provenanceRefs: [ref('c'.repeat(64))] }]
				}
			]
		});
		expect(result.success).toBe(false);
		if (!result.success)
			expect(result.error.issues[0].path).toEqual([
				'videoLayers',
				0,
				'clips',
				0,
				'provenanceRefs',
				0,
				'outputSha256'
			]);
	});
});

it('refuses the stale binding at the draft-save API schema boundary', () => {
	const draft = {
		schemaVersion: 1,
		state: 'draft',
		title: 'Room for One More',
		artist: 'Luna Vega & DJ Squircle',
		audio: {
			sources: [
				{
					id: 'master',
					filePath: '/admitted/master.wav',
					sha256: 'd'.repeat(64),
					byteLength: 1000,
					durationSeconds: 60,
					sampleRate: 48000,
					channels: 2,
					bitDepth: 24,
					codec: 'pcm_s24le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [
			{
				id: 'voyage',
				index: 1,
				startSeconds: 0,
				endSeconds: 60,
				title: 'Voyage',
				artist: 'DJ Squircle'
			}
		],
		branding: {},
		output: {},
		production: {
			sourceSha256: 'd'.repeat(64),
			videoLayers: [
				{
					id: 'picture',
					name: 'Picture',
					clips: [{ ...clip, provenanceRefs: [ref('c'.repeat(64))] }]
				}
			]
		}
	};
	const rejected = djMixDraftSchema.safeParse(draft);
	expect(rejected.success).toBe(false);
	if (!rejected.success)
		expect(rejected.error.issues[0].path).toEqual([
			'production',
			'videoLayers',
			0,
			'clips',
			0,
			'provenanceRefs',
			0,
			'outputSha256'
		]);
	draft.production.videoLayers[0].clips[0].provenanceRefs = [ref(sha)];
	const accepted = djMixDraftSchema.parse(draft);
	expect(accepted.audio.sources[0]).toEqual(draft.audio.sources[0]);
	expect(accepted.production?.videoLayers[0].clips[0]).toMatchObject(
		draft.production.videoLayers[0].clips[0]
	);
});
