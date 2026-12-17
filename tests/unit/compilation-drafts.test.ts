// SPDX-License-Identifier: MIT
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node';
import { createCompilationDraftService } from '../../src/lib/server/compilation-drafts';
import { COMPILATION_DRAFT_SCHEMA, compilationDraftSchema } from '../../src/lib/compilation/draft';
import { createMediaStudioMcpApplication } from '../../mcp/media-studio';

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture(options: { seed?: boolean } = {}) {
	const root = mkdtempSync(join(tmpdir(), 'aimvs-draft-'));
	roots.push(root);
	const path = join(root, 'source.mp4');
	writeFileSync(path, 'test source');
	const database = join(root, 'drafts.db');
	const store = createLocalSqliteControlPlaneStore({ path: database });
	const draft = {
		schemaVersion: 1,
		state: 'draft',
		title: 'Weekly draft',
		clips: [
			{
				id: 'one',
				contentDid: 'did:content:one',
				title: 'Give Me Tonight',
				artist: 'Stardust11M31',
				creatorDid: 'did:creator:one',
				handle: '',
				handleColor: '#ffffff',
				color: '#1e293b',
				durationSeconds: 240,
				sourceDurationSeconds: 240,
				filePath: path,
				sourceSha256: 'a'.repeat(64),
				originalFilePath: path,
				originalSha256: 'a'.repeat(64),
				sourceKind: 'original',
				overlayPolicy: 'preserve-source',
				reviewStatus: 'hold',
				holdReasons: ['Creator and finishing review required'],
				metadataEvidence: { submittedTitle: 'Give Me Tonight', clearance: 'unverified' }
			}
		],
		audioTracks: [],
		encoder: 'software-h264',
		loudnessNormalize: false,
		brandingPolicy: 'preserve-source',
		note: 'Not broadcast cleared'
	};
	if (options.seed !== false) {
		store.createProject({ id: 'weekly', name: 'Weekly', tenantRef: 'local' });
		store.appendImmutableSpec({
			projectId: 'weekly',
			schema: COMPILATION_DRAFT_SCHEMA,
			spec: draft
		});
	}
	return {
		root,
		database,
		store,
		draft,
		service: createCompilationDraftService(store, 'local', [root])
	};
}
describe('canonical compilation draft lifecycle', () => {
	it('lists only tenant-owned latest compilation revisions and preserves full video lengths', () => {
		const { store, service } = fixture();
		expect(service.list()).toMatchObject([
			{ projectId: 'weekly', clipCount: 1, durationSeconds: 240, holdCount: 1 }
		]);
		expect(createCompilationDraftService(store, 'other', []).list()).toEqual([]);
		expect(() => createCompilationDraftService(store, 'other', []).get('weekly')).toThrow(
			'another tenant'
		);
		store.close();
	});
	it('saves, replays unchanged input across restart, and refuses a concurrent stale writer', () => {
		const { store, draft, service, database, root } = fixture();
		const peer = createLocalSqliteControlPlaneStore({ path: database });
		const changed = { ...draft, title: 'Edited weekly draft' };
		expect(
			service.save({ projectId: 'weekly', expectedRevision: 1, draft: changed }).record.revision
		).toBe(2);
		expect(() =>
			createCompilationDraftService(peer, 'local', [root]).save({
				projectId: 'weekly',
				expectedRevision: 1,
				draft: { ...draft, title: 'Peer overwrite' }
			})
		).toThrow('changed elsewhere');
		store.close();
		peer.close();
		const reopened = createLocalSqliteControlPlaneStore({ path: database });
		const app = createMediaStudioMcpApplication({
			store: reopened,
			sourceSha: 'b'.repeat(40),
			tenantRef: 'local',
			sourceRoots: [root]
		});
		expect(app.mediaCompilationDraftGet({ projectId: 'weekly' }).record.revision).toBe(2);
		expect(
			app.mediaCompilationDraftSave({ projectId: 'weekly', expectedRevision: 1, draft: changed })
		).toMatchObject({ replayed: true, record: { revision: 2 } });
		expect(app.mediaCapabilitiesGet().tools.media_compilation_draft_save).toBe('available');
		reopened.close();
	});
	it('restores an earlier draft as a new immutable revision instead of rejecting an undo', () => {
		const { store, draft, service } = fixture();
		const original = service.get('weekly').record;
		service.save({
			projectId: 'weekly',
			expectedRevision: 1,
			draft: { ...draft, title: 'Edited' }
		});
		const restored = service.save({ projectId: 'weekly', expectedRevision: 2, draft }).record;
		expect(restored.revision).toBe(3);
		expect(restored.sha256).toBe(original.sha256);
		expect(restored.id).not.toBe(original.id);
		expect(service.get('weekly').record.revision).toBe(3);
		expect(store.database.prepare('SELECT COUNT(*) AS count FROM project_specs').get()).toEqual({
			count: 3
		});
		store.close();
	});
	it('rejects custody changes, cleared holds, typo debris, oversized trim and source root escape', () => {
		const { store, draft, service } = fixture();
		for (const clip of [
			{ ...draft.clips[0], filePath: '/etc/passwd' },
			{ ...draft.clips[0], holdReasons: [] },
			{ ...draft.clips[0], reviewStatus: 'approved' },
			{ ...draft.clips[0], title: ' bad\ncredit' },
			{ ...draft.clips[0], durationSeconds: 241 }
		]) {
			expect(() =>
				service.save({
					projectId: 'weekly',
					expectedRevision: 1,
					draft: { ...draft, clips: [clip] }
				})
			).toThrow();
		}
		expect(() =>
			createCompilationDraftService(store, 'local', []).save({
				projectId: 'weekly',
				expectedRevision: 1,
				draft
			})
		).toThrow('configured intake roots');
		expect(store.getLatestSpec('weekly')?.revision).toBe(1);
		store.close();
	});
	it('records audio custody and refuses a path replacement that keeps the old digest', () => {
		const { root, draft, service, store } = fixture({ seed: false });
		const firstAudio = join(root, 'voice-a.mp4');
		const secondAudio = join(root, 'voice-b.mp4');
		writeFileSync(firstAudio, 'voice-a');
		writeFileSync(secondAudio, 'voice-b');
		const withAudio = {
			...draft,
			audioTracks: [{ id: 'a1', role: 'voiceover', filePath: firstAudio, volume: 1 }]
		};
		const saved = service.save({ projectId: 'weekly', expectedRevision: 0, draft: withAudio });
		expect(saved.draft.audioTracks[0].sourceSha256).toMatch(/^[a-f0-9]{64}$/u);
		expect(() =>
			service.save({
				projectId: 'weekly',
				expectedRevision: 1,
				draft: {
					...withAudio,
					audioTracks: [{ ...withAudio.audioTracks[0], filePath: secondAudio }]
				}
			})
		).toThrow('Audio source custody');
		expect(store.getLatestSpec('weekly')?.revision).toBe(1);
		store.close();
	});

	it('never adopts rewritten audio bytes when an edit drops the recorded digest', () => {
		const { root, draft, service, store } = fixture({ seed: false });
		const audioPath = join(root, 'voice-a.mp4');
		writeFileSync(audioPath, 'original voice bytes');
		const withAudio = {
			...draft,
			audioTracks: [{ id: 'a1', role: 'voiceover', filePath: audioPath, volume: 1 }]
		};
		const saved = service.save({ projectId: 'weekly', expectedRevision: 0, draft: withAudio });
		const recorded = saved.draft.audioTracks[0].sourceSha256;
		expect(recorded).toMatch(/^[a-f0-9]{64}$/u);

		writeFileSync(audioPath, 'replaced voice bytes');
		expect(() =>
			service.save({
				projectId: 'weekly',
				expectedRevision: 1,
				draft: {
					...withAudio,
					audioTracks: [{ id: 'a1', role: 'voiceover', filePath: audioPath, volume: 1 }]
				}
			})
		).toThrow('Audio source custody');
		const latest = store.getLatestSpec('weekly');
		expect(latest?.revision).toBe(1);
		expect((latest?.spec as { audioTracks: { sourceSha256: string }[] }).audioTracks[0]).toMatchObject(
			{ sourceSha256: recorded }
		);
		store.close();
	});

	it('refuses audio bytes that do not match a carried or first-save supplied digest', () => {
		const { root, draft, service, store } = fixture({ seed: false });
		const audioPath = join(root, 'voice-a.mp4');
		writeFileSync(audioPath, 'original voice bytes');
		const withAudio = {
			...draft,
			audioTracks: [{ id: 'a1', role: 'voiceover', filePath: audioPath, volume: 1 }]
		};
		let supplied: unknown;
		try {
			service.save({
				projectId: 'weekly',
				expectedRevision: 0,
				draft: {
					...withAudio,
					audioTracks: [{ ...withAudio.audioTracks[0], sourceSha256: 'b'.repeat(64) }]
				}
			});
		} catch (error) {
			supplied = error;
		}
		expect(supplied).toMatchObject({ code: 'audio_source_digest_mismatch', status: 409 });
		expect(store.getLatestSpec('weekly')).toBeUndefined();

		const saved = service.save({ projectId: 'weekly', expectedRevision: 0, draft: withAudio });
		const recorded = saved.draft.audioTracks[0].sourceSha256!;
		writeFileSync(audioPath, 'replaced voice bytes');
		let carried: unknown;
		try {
			service.save({
				projectId: 'weekly',
				expectedRevision: 1,
				draft: {
					...withAudio,
					audioTracks: [{ ...withAudio.audioTracks[0], sourceSha256: recorded }]
				}
			});
		} catch (error) {
			carried = error;
		}
		expect(carried).toMatchObject({ code: 'audio_source_digest_mismatch', status: 409 });
		expect(store.getLatestSpec('weekly')?.revision).toBe(1);
		store.close();
	});

	it('rejects duplicated content and dangling last-clip transitions', () => {
		const { store, draft } = fixture();
		expect(
			compilationDraftSchema.safeParse({ ...draft, clips: [draft.clips[0], draft.clips[0]] })
				.success
		).toBe(false);
		expect(
			compilationDraftSchema.safeParse({
				...draft,
				clips: [
					{ ...draft.clips[0], transitionToNext: { type: 'dissolve', durationSeconds: 0.75 } }
				]
			}).success
		).toBe(false);
		store.close();
	});

	it('creates the project and revision 1 when expectedRevision is 0 on a clean store', () => {
		const { store, draft, service, root } = fixture({ seed: false });
		const saved = service.save({ projectId: 'weekly', expectedRevision: 0, draft });
		expect(saved.record.revision).toBe(1);
		expect(saved.draft.title).toBe('Weekly draft');
		expect(saved.project).toMatchObject({ id: 'weekly', tenantRef: 'local' });
		expect(store.getLatestSpec('weekly')).toMatchObject({ revision: 1 });
		expect(createCompilationDraftService(store, 'local', [root]).get('weekly').record.revision).toBe(
			1
		);
		store.close();
	});

	it('refuses a create when that project already carries a different draft', () => {
		const { store, draft, service } = fixture();
		let caught: unknown;
		try {
			service.save({
				projectId: 'weekly',
				expectedRevision: 0,
				draft: { ...draft, title: 'Replacement draft' }
			});
		} catch (error) {
			caught = error;
		}
		expect(caught).toMatchObject({ code: 'compilation_draft_exists', status: 409 });
		expect(store.getLatestSpec('weekly')?.revision).toBe(1);
		store.close();
	});

	it('replays an identical create instead of conflicting on retry', () => {
		const { store, draft, service } = fixture({ seed: false });
		const first = service.save({ projectId: 'weekly', expectedRevision: 0, draft });
		const second = service.save({ projectId: 'weekly', expectedRevision: 0, draft });
		expect(second.replayed).toBe(true);
		expect(second.record.id).toBe(first.record.id);
		expect(second.record.revision).toBe(1);
		expect(store.getLatestSpec('weekly')?.revision).toBe(1);
		expect(store.database.prepare('SELECT COUNT(*) AS count FROM project_specs').get()).toEqual({
			count: 1
		});
		store.close();
	});

	it('refuses a created draft whose source escapes the configured roots', () => {
		const { store, draft, service } = fixture({ seed: false });
		let caught: unknown;
		try {
			service.save({
				projectId: 'weekly',
				expectedRevision: 0,
				draft: {
					...draft,
					clips: [
						{
							...draft.clips[0],
							filePath: '/etc/passwd',
							originalFilePath: '/etc/passwd'
						}
					]
				}
			});
		} catch (error) {
			caught = error;
		}
		expect(caught).toMatchObject({ code: 'compilation_draft_source_refused' });
		expect(store.getProject('weekly')).toBeUndefined();
		store.close();
	});

	it('accepts archival clips with valid originAttribution and omitted artist/handle while rejecting invalid licenses', () => {
		const { store, draft } = fixture({ seed: false });
		const validArchival = compilationDraftSchema.parse({
			...draft,
			clips: [
				{
					...draft.clips[0],
					artist: '',
					handle: undefined,
					xHandle: '',
					originAttribution: {
						originSource: 'nasa_av',
						originAgencyOrAuthor: 'NASA',
						originTitle: 'Apollo Launch',
						originUrl: 'https://images.nasa.gov/details/apollo',
						originYear: 1969,
						licenseCode: 'US-GOV-PD',
						licenseUrl: 'https://www.usa.gov/government-copyright',
						archiveIdentifier: 'NARA-255'
					}
				}
			]
		});
		expect(validArchival.clips[0].artist).toBe('');
		expect(validArchival.clips[0].handle).toBe('');
		expect(validArchival.clips[0].originAttribution?.custodianRole).toBe('archivist_custodian');

		expect(
			compilationDraftSchema.safeParse({
				...draft,
				clips: [
					{
						...draft.clips[0],
						artist: '',
						handle: ''
					}
				]
			}).success
		).toBe(false);

		expect(
			compilationDraftSchema.safeParse({
				...draft,
				clips: [
					{
						...draft.clips[0],
						originAttribution: {
							originSource: 'nasa_av',
							originAgencyOrAuthor: 'NASA',
							originTitle: 'Apollo Launch',
							originUrl: 'https://images.nasa.gov/details/apollo',
							licenseCode: 'CC-BY-NC-4.0',
							licenseUrl: 'https://creativecommons.org/licenses/by-nc/4.0/',
							archiveIdentifier: 'NARA-255'
						}
					}
				]
			}).success
		).toBe(false);
		store.close();
	});
});
