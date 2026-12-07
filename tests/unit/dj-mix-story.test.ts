// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';
import { createDjMixDraftService } from '../../src/lib/server/dj-mix-drafts.ts';
import type { ComfyJob } from '../../src/lib/dj-mix/comfy.ts';
import { describe, it, expect } from 'vitest';
import { djMixDraftSchema, type DjMixDraft } from '../../src/lib/dj-mix/contracts.ts';
import { compileDjMixStory } from '../../src/lib/dj-mix/story.ts';
import {
	compileSavedDjMixStory,
	createDjMixStoryPlacementService,
	placeStoryRegion,
	resolveStoryGenerationBinding
} from '../../src/lib/server/dj-mix-story.ts';
import { librarySnapshotSha256 } from '../../src/lib/server/library-connector.ts';
const sha = 'a'.repeat(64),
	sourceSha = 'b'.repeat(64);
function fixture(): DjMixDraft {
	const snapshot = {
		title: 'Source title',
		artist: 'Solunaria',
		genre: 'Latin deep tech',
		prompt: 'Warm congas and nylon guitar',
		lyrics: 'Wheels borrow tiny stars',
		generationProvenance: { model: 'original-model', sourceGenerationId: 'original-id' },
		redactedMetadataPaths: [],
		metadataSources: { prompt: 'generation' },
		selectedVersionId: 'original',
		versions: [{ id: 'original', sha256: sourceSha, audioAvailable: false }]
	};
	const reference = {
		libraryId: 'solunaria-local',
		trackId: 'SOL-X010',
		versionId: 'original',
		sourceSha256: sourceSha,
		sourceRevision: 6,
		snapshotSha256: librarySnapshotSha256(snapshot),
		snapshot
	};
	return djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Sailboat review',
		artist: 'Solunaria',
		audio: {
			sources: [
				{
					id: 'recording',
					filePath: '/audio/rec.wav',
					sha256: sha,
					byteLength: 4000,
					durationSeconds: 20,
					sampleRate: 48000,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [
			{
				id: 'track1',
				index: 1,
				startSeconds: 0,
				endSeconds: 20,
				title: 'El Guiro Vuelve',
				artist: 'DJ Squircle',
				libraryTrackRef: reference
			}
		],
		branding: {},
		output: { fps: 30 },
		musicalTiming: {
			sourceSha256: sha,
			segments: [],
			markers: [
				{
					id: 'cue',
					timeSeconds: 10.017,
					kind: 'section',
					label: 'Reviewed section',
					review: 'confirmed'
				}
			]
		},
		storyPlan: {
			sourceSha256: sha,
			direction: 'A patient coastal voyage',
			continuity: 'Same cream sail and red hull',
			beats: [
				{
					id: 'opening',
					title: 'Paper to sail',
					trackId: 'track1',
					startSeconds: 0,
					endSeconds: 10.017,
					endCueId: 'cue',
					prompt: 'Paper fibers slowly become sailcloth. {{track.title}}',
					startState: 'Chart on table',
					endState: 'Raised cream sail',
					camera: 'Stationary',
					continuityMode: 'independent',
					review: 'confirmed'
				},
				{
					id: 'water',
					title: 'Water becomes weave',
					trackId: 'track1',
					startSeconds: 10.017,
					endSeconds: 20,
					startCueId: 'cue',
					prompt: 'Wake becomes woven ribbons',
					startState: 'Raised cream sail',
					endState: 'Woven sea',
					camera: 'Lateral drift',
					continuityMode: 'continue',
					review: 'confirmed'
				}
			]
		}
	});
}
function saved(draft = fixture(), revision = 2) {
	return {
		record: { projectId: 'test', revision, sha256: 'c'.repeat(64) },
		draft,
		project: {} as never
	};
}
describe('audio-bound story compiler', () => {
	it('shares source context, exact cue time and export-frame rounding without touching audio', () => {
		const d = fixture(),
			before = JSON.stringify(d);
		const result = compileDjMixStory(d);
		expect(result.ready).toBe(true);
		expect(result.beats[0].endSeconds).toBe(10.017);
		expect(result.beats[0].endFrame).toBe(301);
		expect(result.beats[0].endErrorSeconds).toBeCloseTo(301 / 30 - 10.017, 10);
		expect(result.beats[0].prompt).toContain('El Guiro Vuelve');
		expect(result.beats[0].context?.snapshot.prompt).toBe('Warm congas and nylon guitar');
		expect(result.beats[0].context?.snapshot.versions[0].audioAvailable).toBe(false);
		expect(JSON.stringify(d)).toBe(before);
	});
	it('never promotes candidate or moved cues into locked timing', () => {
		const d = fixture();
		d.musicalTiming!.markers[0].review = 'candidate';
		expect(compileDjMixStory(d).beats.every((b) => !b.ready)).toBe(true);
		d.musicalTiming!.markers[0].review = 'confirmed';
		d.musicalTiming!.markers[0].timeSeconds += 0.01;
		expect(compileDjMixStory(d).issues.some((i) => i.code === 'story_cue_moved')).toBe(true);
	});
	it('refuses missing recording bindings, overlap, out-of-range and too-short beats', () => {
		const d = fixture();
		d.storyPlan!.sourceSha256 = 'd'.repeat(64);
		expect(compileDjMixStory(d).issues.some((i) => i.code === 'story_source_changed')).toBe(true);
		d.storyPlan!.sourceSha256 = sha;
		d.storyPlan!.beats[1].startSeconds = 9;
		expect(compileDjMixStory(d).issues.some((i) => i.code === 'story_overlap')).toBe(true);
		d.storyPlan!.beats[1].endSeconds = 21;
		expect(
			compileDjMixStory(d).issues.some((i) => i.code === 'story_range_outside_recording')
		).toBe(true);
		d.storyPlan!.beats[0].endSeconds = 0.001;
		expect(compileDjMixStory(d).issues.some((i) => i.code === 'story_range_below_frame')).toBe(
			true
		);
	});
	it('requires both exact saved lyrics and a confirmed in-range vocal cue', () => {
		const d = fixture();
		const b = d.storyPlan!.beats[0];
		b.lyricExcerpt = 'imaginary words';
		b.lyricCueId = 'cue';
		const bad = compileDjMixStory(d);
		expect(bad.issues.some((i) => i.code === 'story_lyric_not_in_source')).toBe(true);
		expect(bad.issues.some((i) => i.code === 'story_lyric_cue_required')).toBe(true);
		b.lyricExcerpt = 'Wheels borrow tiny stars';
		d.musicalTiming!.markers.unshift({
			id: 'vocal',
			timeSeconds: 5,
			kind: 'section',
			label: 'Vocal reviewed',
			review: 'confirmed'
		});
		b.lyricCueId = 'vocal';
		expect(compileDjMixStory(d).ready).toBe(true);
	});
	it('refuses unknown prompt bindings and reports incomplete candidates', () => {
		const d = fixture();
		d.storyPlan!.beats[0].prompt = '{{track.nonexistent}}';
		d.storyPlan!.beats[0].review = 'candidate';
		const codes = compileDjMixStory(d).issues.map((i) => i.code);
		expect(codes).toContain('story_binding_invalid');
		expect(codes).toContain('story_review_required');
	});
	it('freezes revision, context, story and output fps in deterministic compile identity', () => {
		const d = fixture(),
			first = compileSavedDjMixStory(saved(d));
		expect(compileSavedDjMixStory(saved(d)).compiledSha256).toBe(first.compiledSha256);
		expect(compileSavedDjMixStory(saved(d, 3)).compiledSha256).not.toBe(first.compiledSha256);
		d.output.fps = 24;
		expect(compileSavedDjMixStory(saved(d)).compiledSha256).not.toBe(first.compiledSha256);
		d.tracks[0].libraryTrackRef!.snapshot.prompt = 'tampered';
		expect(() => compileSavedDjMixStory(saved(d))).toThrow(/pinned track context/);
	});
	it('binds a generation segment to its exact audio span and trims only excess video', () => {
		const s = saved();
		const c = compileSavedDjMixStory(s);
		const b = resolveStoryGenerationBinding(s, {
			storyBeatId: 'opening',
			storyCompiledSha256: c.compiledSha256,
			trackId: 'track1',
			frames: 233,
			fps: 24,
			storyOffsetSeconds: 9
		});
		expect(b.audioStartSeconds).toBe(9);
		expect(b.audioEndSeconds).toBe(10.017);
		expect(b.trimDurationSeconds).toBeCloseTo(1.017);
		expect(b.generatedDurationSeconds).toBeCloseTo(233 / 24);
		expect(b.sourceSha256).toBe(sha);
		s.draft.storyPlan!.direction += ' changed';
		expect(() =>
			resolveStoryGenerationBinding(s, {
				storyBeatId: 'opening',
				storyCompiledSha256: c.compiledSha256,
				trackId: 'track1',
				frames: 233,
				fps: 24
			})
		).toThrow(/changed/);
	});
	it('rejects unrelated region provenance and missing story references at draft validation', () => {
		const d = fixture();
		d.visual = {
			regions: [
				{
					id: 'r',
					kind: 'color',
					startSeconds: 0,
					endSeconds: 20,
					inSeconds: 0,
					fit: 'cover',
					loop: true,
					card: 'none',
					sha256: 'e'.repeat(64),
					provenanceRefs: [
						{ id: 'prov-' + sha, sha256: sha, outputSha256: sourceSha, kind: 'generation' }
					]
				}
			]
		};
		expect(djMixDraftSchema.safeParse(d).success).toBe(false);
		d.visual.regions![0].provenanceRefs = undefined;
		d.visual.regions![0].storyBeatId = 'missing';
		expect(djMixDraftSchema.safeParse(d).success).toBe(false);
	});
});

describe('story candidate placement', () => {
	it('uses mixed BPM/key overrides consistently and warns about uncovered opening and closing', () => {
		const draft = fixture();
		draft.tracks[0].bpm = 123;
		draft.tracks[0].key = 'A minor';
		draft.storyPlan!.beats = [
			{
				...draft.storyPlan!.beats[0],
				startSeconds: 1,
				endSeconds: 10.017,
				prompt: '{{track.bpm}} {{track.key}}'
			}
		];
		const c = compileDjMixStory(draft);
		expect(c.beats[0].prompt).toContain('123 A minor');
		expect(c.issues.map((i) => i.code)).toEqual(
			expect.arrayContaining(['story_leading_gap', 'story_trailing_gap'])
		);
	});
	it('keeps story content identity stable across visual edits and JSON persistence but not script edits', () => {
		const draft = fixture(),
			first = compileSavedDjMixStory(saved(draft));
		draft.visual = {
			regions: [
				{
					id: 'bg',
					startSeconds: 0,
					endSeconds: 20,
					kind: 'color',
					inSeconds: 0,
					fit: 'cover',
					loop: false,
					card: 'none'
				}
			]
		};
		const next = compileSavedDjMixStory(saved(JSON.parse(JSON.stringify(draft)), 3));
		expect(next.planContentSha256).toBe(first.planContentSha256);
		expect(next.compiledSha256).not.toBe(first.compiledSha256);
		draft.storyPlan!.continuity += ' New boat';
		expect(compileSavedDjMixStory(saved(draft)).planContentSha256).not.toBe(
			first.planContentSha256
		);
	});
	it('splices a candidate without shifting audio, neighboring media time, or overlays', () => {
		const draft = fixture();
		draft.visual = {
			regions: [
				{
					id: 'old',
					startSeconds: 0,
					endSeconds: 20,
					kind: 'video',
					filePath: '/video.mp4',
					sha256: 'e'.repeat(64),
					byteLength: 20,
					sourceDurationSeconds: 30,
					inSeconds: 2,
					fit: 'cover',
					loop: false,
					card: 'none'
				}
			]
		};
		const before = JSON.stringify(draft),
			candidate = {
				id: 'new',
				trackId: 'track1',
				storyBeatId: 'opening',
				startSeconds: 4,
				endSeconds: 8,
				kind: 'video' as const,
				filePath: '/new.mp4',
				sha256: 'd'.repeat(64),
				byteLength: 10,
				sourceDurationSeconds: 4,
				inSeconds: 0,
				fit: 'cover' as const,
				loop: false,
				card: 'none' as const
			};
		const result = placeStoryRegion(draft, candidate);
		expect(result.audio).toEqual(draft.audio);
		expect(JSON.stringify(draft)).toBe(before);
		expect(result.visual!.regions!.map((r) => [r.startSeconds, r.endSeconds, r.inSeconds])).toEqual(
			[
				[0, 4, 2],
				[4, 8, 0],
				[8, 20, 10]
			]
		);
		expect(result.visual!.regions![1].loop).toBe(false);
	});
	it('fences saved placements, validates source provenance, supports repeat placement and rejects changed stories', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'story-placement-')),
			path = join(dir, 'recording.wav');
		writeFileSync(path, Buffer.alloc(4000));
		const store = createLocalSqliteControlPlaneStore({ path: join(dir, 'db.sqlite') });
		try {
			const draft = fixture();
			draft.audio.sources[0].filePath = path;
			const drafts = createDjMixDraftService(store, 'tenant', [dir]);
			let current: ReturnType<typeof drafts.get> = drafts.save({
				projectId: 'fixture',
				expectedRevision: 0,
				draft
			});
			const frozen = resolveStoryGenerationBinding(current, {
				storyBeatId: 'opening',
				storyCompiledSha256: compileSavedDjMixStory(current).compiledSha256,
				trackId: 'track1',
				frames: 96,
				fps: 24,
				storyOffsetSeconds: 4
			});
			const ref = {
				id: 'prov-' + 'f'.repeat(64),
				sha256: 'f'.repeat(64),
				outputSha256: 'e'.repeat(64),
				kind: 'generation' as const
			};
			const asset = {
				id: 'asset-' + 'e'.repeat(64),
				label: 'Generated fixture',
				width: 960,
				height: 544,
				kind: 'video' as const,
				filePath: join(dir, 'video.mp4'),
				sha256: 'e'.repeat(64),
				byteLength: 99,
				sourceDurationSeconds: 4,
				provenanceRefs: [ref]
			};
			const job: ComfyJob = {
				id: 'fixture-job',
				operationId: 'fixture-op',
				projectId: 'fixture',
				revision: 1,
				trackId: 'track1',
				compiledDigest: 'd'.repeat(64),
				status: 'ready_for_review',
				asset,
				cost: { kind: 'unquoted_compute', currency: 'USD', message: 'Fixture' }
			};
			const evidence = {
				ref,
				record: {
					schema: 'aimvs-dj-mix-provenance/v1' as const,
					kind: 'generation' as const,
					output: { assetId: asset.id, sha256: asset.sha256, byteLength: asset.byteLength },
					generation: {
						jobId: job.id,
						provider: 'comfy' as const,
						projectId: 'fixture',
						revision: 1,
						trackId: 'track1',
						compiledDigest: job.compiledDigest,
						workflowId: 'fixture',
						workflowVersion: 'v1',
						workflowSha256: 'c'.repeat(64),
						context: { input: { context: { storyBinding: frozen } } },
						redactedPaths: []
					}
				}
			};
			const service = createDjMixStoryPlacementService({
				store,
				tenantRef: 'tenant',
				sourceRoots: [dir],
				imports: { verifyAsset: async () => asset, getProvenance: async () => evidence },
				listJobs: async () => [job]
			});
			await expect(
				service.place({ projectId: 'fixture', expectedRevision: 2, jobId: job.id })
			).rejects.toMatchObject({ code: 'expected_project_revision_mismatch' });
			current = await service.place({ projectId: 'fixture', expectedRevision: 1, jobId: job.id });
			expect(current.record.revision).toBe(2);
			expect(current.draft.audio).toEqual(draft.audio);
			expect(current.draft.visual!.regions!.map((r) => [r.startSeconds, r.endSeconds])).toEqual([
				[0, 4],
				[4, 8],
				[8, 20]
			]);
			expect(
				(await service.place({ projectId: 'fixture', expectedRevision: 2, jobId: job.id })).record
					.revision
			).toBe(2);
			evidence.record.generation.projectId = 'foreign';
			await expect(
				service.place({ projectId: 'fixture', expectedRevision: 2, jobId: job.id })
			).rejects.toMatchObject({ code: 'story_candidate_provenance_mismatch' });
			evidence.record.generation.projectId = 'fixture';
			current.draft.storyPlan!.beats[0].prompt = 'A changed script';
			current = drafts.save({ projectId: 'fixture', expectedRevision: 2, draft: current.draft });
			await expect(
				service.place({ projectId: 'fixture', expectedRevision: 3, jobId: job.id })
			).rejects.toMatchObject({ code: 'story_candidate_stale' });
		} finally {
			store.close();
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

it.each(['midpoint', 'end'] as const)(
	'preserves source time after splitting a clip with an incoming %s fade',
	(align) => {
		const d = fixture();
		d.visual = {
			regions: [
				{
					id: 'intro',
					kind: 'color',
					startSeconds: 0,
					endSeconds: 5,
					inSeconds: 0,
					fit: 'cover',
					loop: false,
					card: 'none',
					transitionToNext: { type: 'fade', durationSeconds: 2, align }
				},
				{
					id: 'prior',
					kind: 'video',
					startSeconds: 5,
					endSeconds: 20,
					filePath: '/prior.mp4',
					sha256: 'e'.repeat(64),
					byteLength: 40,
					sourceDurationSeconds: 30,
					inSeconds: 2,
					fit: 'cover',
					loop: false,
					card: 'none'
				}
			]
		};
		const insert = {
			id: 'insert',
			kind: 'color' as const,
			startSeconds: 8,
			endSeconds: 10,
			inSeconds: 0,
			fit: 'cover' as const,
			loop: false,
			card: 'none' as const
		};
		const pre = align === 'midpoint' ? 1 : 2;
		const result = placeStoryRegion(d, insert);
		expect(result.visual!.regions!.at(-1)!.inSeconds).toBe(7 + pre);
		d.visual.regions![1].loop = true;
		d.visual.regions![1].sourceDurationSeconds = 4;
		expect(placeStoryRegion(d, insert).visual!.regions!.at(-1)!.inSeconds).toBe((7 + pre) % 4);
		const replaceOpening = { ...insert, startSeconds: 0, endSeconds: 5 };
		expect(placeStoryRegion(d, replaceOpening).visual!.regions!.at(-1)!.inSeconds).toBe(
			(2 + pre) % 4
		);
	}
);
