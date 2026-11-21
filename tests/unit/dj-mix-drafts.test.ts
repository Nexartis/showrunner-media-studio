// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	createLocalSqliteControlPlaneStore,
	type LocalSqliteControlPlaneStore
} from '../../src/lib/server/local-sqlite/node';
import {
	createDjMixDraftService,
	DjMixDraftError
} from '../../src/lib/server/dj-mix-drafts';

const tempDirs: string[] = [];
const stores: LocalSqliteControlPlaneStore[] = [];

afterEach(() => {
	for (const store of stores.splice(0)) {
		try {
			store.close();
		} catch {
			// already closed by the test body
		}
	}
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const PROJECT_ID = 'sunset-mix';
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

function sampleDraft(filePath: string) {
	return {
		schemaVersion: 1 as const,
		state: 'draft' as const,
		title: 'Sunset Mix',
		artist: 'DJ Test',
		genre: '',
		description: '',
		audio: {
			joinMode: 'concat' as const,
			crossfadeSeconds: 0,
			sources: [
				{
					id: 'source-1',
					filePath,
					sha256: SHA_A,
					byteLength: 4096,
					durationSeconds: 120,
					sampleRate: 44100,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 0
				}
			],
			loudnessTargetLufs: -14,
			targetStandard: 'streaming' as const
		},
		tracks: [
			{
				id: 'track-1',
				index: 1,
				startSeconds: 0,
				endSeconds: 60,
				title: 'First Track',
				artist: 'Artist One',
				label: '',
				links: [],
				splits: []
			}
		],
		branding: {},
		output: {},
		note: ''
	};
}

function setup() {
	const root = mkdtempSync(join(tmpdir(), 'aimvs-dj-mix-'));
	tempDirs.push(root);
	const wavA = join(root, 'mix-a.wav');
	const wavB = join(root, 'mix-b.wav');
	writeFileSync(wavA, '');
	writeFileSync(wavB, '');
	const store = createLocalSqliteControlPlaneStore({ path: join(root, 'dj-mix.db') });
	stores.push(store);
	return {
		root,
		wavA,
		wavB,
		store,
		draft: sampleDraft(wavA),
		service: createDjMixDraftService(store, 'local', [root])
	};
}

function expectDjMixError(run: () => unknown, code: string, status?: number) {
	let caught: unknown;
	try {
		run();
	} catch (error) {
		caught = error;
	}
	expect(caught).toBeInstanceOf(DjMixDraftError);
	const error = caught as DjMixDraftError;
	expect(error.code).toBe(code);
	if (status !== undefined) expect(error.status).toBe(status);
}

describe('DJ mix draft lifecycle', () => {
	it('creates the project on first save and lists it with track count and duration', () => {
		const { service, draft } = setup();
		const saved = service.save({ projectId: PROJECT_ID, expectedRevision: 0, draft });
		expect(saved.record.revision).toBe(1);
		expect(saved.replayed).toBe(false);
		expect(saved.project).toMatchObject({ id: PROJECT_ID, tenantRef: 'local', name: 'Sunset Mix' });
		expect(saved.draft.audio.sources).toHaveLength(1);

		const fetched = service.get(PROJECT_ID);
		expect(fetched.draft.title).toBe('Sunset Mix');
		expect(fetched.record).toEqual({
			projectId: PROJECT_ID,
			revision: 1,
			sha256: saved.record.sha256
		});

		expect(service.list()).toEqual([
			{
				projectId: PROJECT_ID,
				title: 'Sunset Mix',
				artist: 'DJ Test',
				revision: 1,
				sha256: saved.record.sha256,
				trackCount: 1,
				durationSeconds: 120
			}
		]);

		expectDjMixError(() => service.get('missing-mix'), 'dj_mix_draft_not_found', 404);
		expectDjMixError(
			() => service.get('Bad_ID'),
			'dj_mix_draft_project_invalid',
			400
		);
	});

	it('advances the revision and refuses a stale expected revision', () => {
		const { service, draft } = setup();
		service.save({ projectId: PROJECT_ID, expectedRevision: 0, draft });
		const second = service.save({
			projectId: PROJECT_ID,
			expectedRevision: 1,
			draft: { ...draft, title: 'Sunset Mix v2' }
		});
		expect(second.record.revision).toBe(2);
		expect(second.replayed).toBe(false);
		expect(service.get(PROJECT_ID).record.revision).toBe(2);

		expectDjMixError(
			() =>
				service.save({
					projectId: PROJECT_ID,
					expectedRevision: 1,
					draft: { ...draft, title: 'Stale Writer' }
				}),
			'expected_project_revision_mismatch',
			409
		);
		expect(service.get(PROJECT_ID).record.revision).toBe(2);
	});

	it('refuses any change to audio source custody', () => {
		const { service, draft, wavB } = setup();
		service.save({ projectId: PROJECT_ID, expectedRevision: 0, draft });

		expectDjMixError(
			() =>
				service.save({
					projectId: PROJECT_ID,
					expectedRevision: 1,
					draft: {
						...draft,
						audio: {
							...draft.audio,
							sources: [{ ...draft.audio.sources[0], sha256: SHA_B }]
						}
					}
				}),
			'dj_mix_draft_audio_immutable'
		);

		expectDjMixError(
			() =>
				service.save({
					projectId: PROJECT_ID,
					expectedRevision: 1,
					draft: {
						...draft,
						audio: {
							...draft.audio,
							sources: [{ ...draft.audio.sources[0], filePath: wavB }]
						}
					}
				}),
			'dj_mix_draft_audio_immutable'
		);

		expect(service.get(PROJECT_ID).record.revision).toBe(1);
	});

	it('refuses sources outside the roots and unsupported extensions', () => {
		const { service, draft, root } = setup();
		service.save({ projectId: PROJECT_ID, expectedRevision: 0, draft });

		const outsideDir = mkdtempSync(join(tmpdir(), 'aimvs-dj-mix-outside-'));
		tempDirs.push(outsideDir);
		const outsideWav = join(outsideDir, 'outside.wav');
		writeFileSync(outsideWav, '');

		const notesDir = join(root, 'notes');
		mkdirSync(notesDir, { recursive: true });
		const notesTxt = join(notesDir, 'notes.txt');
		writeFileSync(notesTxt, 'not audio');

		for (const filePath of [outsideWav, notesTxt]) {
			expectDjMixError(
				() =>
					service.save({
						projectId: PROJECT_ID,
						expectedRevision: 1,
						draft: {
							...draft,
							audio: { ...draft.audio, sources: [{ ...draft.audio.sources[0], filePath }] }
						}
					}),
				'dj_mix_draft_source_refused'
			);
		}

		expect(service.get(PROJECT_ID).record.revision).toBe(1);
	});

	it('rejects a draft whose tracks overlap', () => {
		const { service, draft } = setup();
		service.save({ projectId: PROJECT_ID, expectedRevision: 0, draft });

		expectDjMixError(
			() =>
				service.save({
					projectId: PROJECT_ID,
					expectedRevision: 1,
					draft: {
						...draft,
						tracks: [
							draft.tracks[0],
							{
								id: 'track-2',
								index: 2,
								startSeconds: 50,
								endSeconds: 90,
								title: 'Second Track',
								artist: 'Artist Two',
								label: '',
								links: [],
								splits: []
							}
						]
					}
				}),
			'dj_mix_draft_invalid',
			400
		);

		expect(service.get(PROJECT_ID).record.revision).toBe(1);
	});
});
