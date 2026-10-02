// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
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
function fixture() {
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
	store.createProject({ id: 'weekly', name: 'Weekly', tenantRef: 'local' });
	store.appendImmutableSpec({ projectId: 'weekly', schema: COMPILATION_DRAFT_SCHEMA, spec: draft });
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
});
