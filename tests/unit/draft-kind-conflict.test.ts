// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { COMPILATION_DRAFT_SCHEMA } from '../../src/lib/compilation/draft';
import { DJ_MIX_DRAFT_SCHEMA } from '../../src/lib/dj-mix/contracts';
import {
	createLocalSqliteControlPlaneStore,
	type LocalSqliteControlPlaneStore
} from '../../src/lib/server/local-sqlite/node';
import {
	createCompilationDraftService,
	CompilationDraftError
} from '../../src/lib/server/compilation-drafts';
import { createDjMixDraftService, DjMixDraftError } from '../../src/lib/server/dj-mix-drafts';
import { PUT as putDraft } from '../../src/routes/api/local/drafts/+server';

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

const SHA = 'a'.repeat(64);

function compilationDraft(mp4Path: string) {
	return {
		schemaVersion: 1 as const,
		state: 'draft' as const,
		title: 'Weekly compilation',
		clips: [
			{
				id: 'clip-one',
				contentDid: 'did:content:clip-one',
				title: 'Give Me Tonight',
				artist: 'Stardust11M31',
				creatorDid: 'did:creator:one',
				handle: '',
				handleColor: '#ffffff',
				color: '#1e293b',
				durationSeconds: 240,
				sourceDurationSeconds: 240,
				filePath: mp4Path,
				sourceSha256: SHA,
				originalFilePath: mp4Path,
				originalSha256: SHA,
				sourceKind: 'original' as const,
				overlayPolicy: 'preserve-source' as const,
				reviewStatus: 'hold' as const,
				holdReasons: ['Creator and finishing review required'],
				metadataEvidence: { submittedTitle: 'Give Me Tonight', clearance: 'unverified' }
			}
		],
		audioTracks: [],
		encoder: 'software-h264' as const,
		loudnessNormalize: false,
		brandingPolicy: 'preserve-source' as const,
		note: 'Not broadcast cleared'
	};
}

function djMixDraft(wavPath: string) {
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
					filePath: wavPath,
					sha256: SHA,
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
	const root = mkdtempSync(join(tmpdir(), 'aimvs-draft-kind-'));
	tempDirs.push(root);
	const wav = join(root, 'mix.wav');
	writeFileSync(wav, '');
	const mp4 = join(root, 'clip.mp4');
	writeFileSync(mp4, '');
	const store = createLocalSqliteControlPlaneStore({ path: join(root, 'control-plane.db') });
	stores.push(store);
	function event(path: string, init?: RequestInit) {
		return {
			url: new URL(path, 'http://127.0.0.1:5176'),
			params: {},
			request: new Request(new URL(path, 'http://127.0.0.1:5176'), init),
			platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
			locals: {
				user: {
					isAuthenticated: true,
					id: 'local-sidecar-operator',
					email: 'local-operator@localhost.invalid',
					roles: ['owner']
				},
				tenantRef: 'local',
				platformServices: { localControlPlane: store }
			}
		} as never;
	}
	return {
		root,
		wav,
		mp4,
		store,
		event,
		djMix: createDjMixDraftService(store, 'local', [root]),
		compilation: createCompilationDraftService(store, 'local', [root])
	};
}

function capture(run: () => unknown): unknown {
	try {
		run();
	} catch (error) {
		return error;
	}
	return undefined;
}

describe('project draft-kind containment', () => {
	it('compilation project refuses DJ mix saves while staying readable as a compilation', () => {
		const { store, compilation, djMix, mp4, wav } = setup();
		store.createProject({ id: 'p-compilation', tenantRef: 'local', name: 'Compilation project' });
		store.appendImmutableSpec({
			projectId: 'p-compilation',
			schema: COMPILATION_DRAFT_SCHEMA,
			spec: compilationDraft(mp4)
		});

		const error = capture(() =>
			djMix.save({ projectId: 'p-compilation', expectedRevision: 1, draft: djMixDraft(wav) })
		);
		expect(error).toBeInstanceOf(DjMixDraftError);
		const conflict = error as DjMixDraftError;
		expect(conflict.code).toBe('project_draft_kind_conflict');
		expect(conflict.status).toBe(409);
		expect(conflict.message).toContain('p-compilation');
		expect(conflict.message).toContain(COMPILATION_DRAFT_SCHEMA);
		expect(conflict.message).toContain(DJ_MIX_DRAFT_SCHEMA);

		expect(compilation.get('p-compilation').record.revision).toBe(1);
		expect(store.getLatestSpec('p-compilation')?.schema).toBe(COMPILATION_DRAFT_SCHEMA);
	});

	it('DJ mix project refuses compilation saves while staying readable as a DJ mix', () => {
		const { store, compilation, djMix, mp4, wav } = setup();
		djMix.save({ projectId: 'q-mix', expectedRevision: 0, draft: djMixDraft(wav) });

		const error = capture(() =>
			compilation.save({
				projectId: 'q-mix',
				expectedRevision: 1,
				draft: compilationDraft(mp4)
			})
		);
		expect(error).toBeInstanceOf(CompilationDraftError);
		const conflict = error as CompilationDraftError;
		expect(conflict.code).toBe('project_draft_kind_conflict');
		expect(conflict.status).toBe(409);
		expect(conflict.message).toContain('q-mix');
		expect(conflict.message).toContain(DJ_MIX_DRAFT_SCHEMA);
		expect(conflict.message).toContain(COMPILATION_DRAFT_SCHEMA);

		expect(djMix.get('q-mix').record.revision).toBe(1);
		expect(store.getLatestSpec('q-mix')?.schema).toBe(DJ_MIX_DRAFT_SCHEMA);
	});

	it('generic drafts route refuses to clobber a bound compilation or DJ mix project', async () => {
		const { store, event, compilation, djMix, mp4, wav } = setup();
		store.createProject({ id: 'route-compilation', tenantRef: 'local', name: 'Route compilation' });
		store.appendImmutableSpec({
			projectId: 'route-compilation',
			schema: COMPILATION_DRAFT_SCHEMA,
			spec: compilationDraft(mp4)
		});
		djMix.save({ projectId: 'route-mix', expectedRevision: 0, draft: djMixDraft(wav) });

		for (const projectId of ['route-compilation', 'route-mix']) {
			const response = await putDraft(
				event('/api/local/drafts', {
					method: 'PUT',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						projectId,
						name: 'Clobber attempt',
						schema: 'media-studio-generation-spec/v1',
						spec: { prompt: 'different kind' }
					})
				})
			);
			expect(response.status).toBe(409);
			expect(await response.json()).toMatchObject({
				ok: false,
				error_class: 'project_draft_kind_conflict'
			});
		}

		const sameCompilation = await putDraft(
			event('/api/local/drafts', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					projectId: 'route-compilation',
					name: 'Route compilation',
					schema: COMPILATION_DRAFT_SCHEMA,
					spec: compilationDraft(mp4)
				})
			})
		);
		expect(sameCompilation.status).toBe(409);
		expect(await sameCompilation.json()).toMatchObject({
			error_class: 'compilation_draft_revision_required'
		});

		expect(store.getLatestSpec('route-compilation')?.schema).toBe(COMPILATION_DRAFT_SCHEMA);
		expect(store.getLatestSpec('route-mix')?.schema).toBe(DJ_MIX_DRAFT_SCHEMA);
		expect(compilation.get('route-compilation').record.revision).toBe(1);
		expect(djMix.get('route-mix').record.revision).toBe(1);
	});

	it('refuses a revision-zero compilation create against an existing DJ mix', () => {
		const { store, djMix, compilation, mp4, wav } = setup();
		djMix.save({ projectId: 'typed-mix', expectedRevision: 0, draft: djMixDraft(wav) });
		const error = capture(() =>
			compilation.save({
				projectId: 'typed-mix',
				expectedRevision: 0,
				draft: compilationDraft(mp4)
			})
		);
		expect(error).toMatchObject({ code: 'project_draft_kind_conflict', status: 409 });
		expect(store.getLatestSpec('typed-mix')?.schema).toBe(DJ_MIX_DRAFT_SCHEMA);
		expect(store.getLatestSpec('typed-mix')?.revision).toBe(1);
	});

	it('refuses generic DJ writes and normalized schema aliases before creating a project', async () => {
		const { store, event, djMix, wav } = setup();
		djMix.save({ projectId: 'guarded-mix', expectedRevision: 0, draft: djMixDraft(wav) });
		for (const projectId of ['guarded-mix', 'uncreated-mix']) {
			for (const schema of [
				DJ_MIX_DRAFT_SCHEMA,
				DJ_MIX_DRAFT_SCHEMA.toUpperCase(),
				DJ_MIX_DRAFT_SCHEMA + '\u200b'
			]) {
				const response = await putDraft(
					event('/api/local/drafts', {
						method: 'PUT',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({
							projectId,
							name: 'Bypass attempt',
							schema,
							spec: djMixDraft(wav),
							expectedRevision: 1
						})
					})
				);
				expect(response.status).toBe(409);
				expect(await response.json()).toMatchObject({
					error_class: 'dj_mix_draft_revision_required'
				});
			}
		}
		expect(store.getProject('uncreated-mix')).toBeUndefined();
		expect(djMix.get('guarded-mix').record.revision).toBe(1);
	});

	it('auto-creates a DJ mix project once under concurrent first saves', async () => {
		const { store, djMix, wav } = setup();
		const draft = djMixDraft(wav);
		type SavedDjMix = ReturnType<typeof djMix.save>;
		const attempt = (): Promise<SavedDjMix | Error> =>
			Promise.resolve()
				.then(() => djMix.save({ projectId: 'race-mix', expectedRevision: 0, draft }))
				.catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));

		const results = await Promise.all([attempt(), attempt()]);

		for (const result of results) {
			if (result instanceof Error) {
				expect(result).toBeInstanceOf(DjMixDraftError);
				expect((result as DjMixDraftError).code).toBe('expected_project_revision_mismatch');
				expect((result as DjMixDraftError).status).toBe(409);
				expect(result.message).not.toMatch(/sqlite|constraint|unique/i);
				continue;
			}
			expect(result).toMatchObject({ project: { id: 'race-mix' }, record: { revision: 1 } });
			expect(result.draft.audio.sources).toHaveLength(1);
		}

		const fulfilled = results.filter((result): result is SavedDjMix => !(result instanceof Error));
		expect(fulfilled.length).toBeGreaterThanOrEqual(1);
		expect(fulfilled.some((saved) => saved.replayed)).toBe(true);

		expect(store.getProject('race-mix')).toMatchObject({ tenantRef: 'local' });
		expect(
			store.database.prepare("SELECT COUNT(*) AS count FROM projects WHERE id = 'race-mix'").get()
		).toEqual({ count: 1 });
		expect(
			store.database
				.prepare("SELECT COUNT(*) AS count FROM project_specs WHERE project_id = 'race-mix'")
				.get()
		).toEqual({ count: 1 });
		expect(store.getLatestSpec('race-mix')?.schema).toBe(DJ_MIX_DRAFT_SCHEMA);
	});
});
