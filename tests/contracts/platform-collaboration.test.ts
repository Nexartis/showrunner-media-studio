// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import {
	buildMediaStudioRoomId,
	captureAuthoritativeRevisionSnapshot,
	initialiseMediaStudioCollaborationDocument,
	MEDIA_STUDIO_YJS_KEYS,
	parseMediaStudioRoomId,
	restoreAuthoritativeRevisionSnapshot
} from '../../src/lib/collaboration';

describe('Kraken room and authoritative Yjs revision boundary', () => {
	it('builds only canonical tenant- and project-bound room identifiers', () => {
		const room = buildMediaStudioRoomId('aimvc', 'bumper-001');
		expect(room).toBe('media-studio:project:aimvc:bumper-001');
		expect(parseMediaStudioRoomId(room)).toEqual({
			tenantRef: 'aimvc',
			projectId: 'bumper-001'
		});
		expect(() => buildMediaStudioRoomId('AIMVC', 'bumper-001')).toThrowError(/canonical/);
		expect(() => buildMediaStudioRoomId('aimvc', 'default:escape')).toThrowError(/canonical/);
	});

	it('converges Yjs peers and restores a digest-bound immutable snapshot', async () => {
		const first = new Y.Doc();
		const second = new Y.Doc();
		const roomId = buildMediaStudioRoomId('aimvc', 'bumper-001');
		initialiseMediaStudioCollaborationDocument({
			doc: first,
			roomId,
			projectId: 'bumper-001',
			tenantRef: 'aimvc',
			createdAt: '2026-08-31T12:00:00.000Z'
		});
		first.getText(MEDIA_STUDIO_YJS_KEYS.brief).insert(0, 'Neon channel ident');
		Y.applyUpdate(second, Y.encodeStateAsUpdate(first));
		expect(second.getText(MEDIA_STUDIO_YJS_KEYS.brief).toString()).toBe('Neon channel ident');

		const snapshot = await captureAuthoritativeRevisionSnapshot({
			doc: first,
			roomId,
			revisionId: 'revision-1',
			projectId: 'bumper-001',
			capturedAt: '2026-08-31T12:01:00.000Z',
			capturedBy: 'user-1',
			promptDigest: 'prompt-sha256',
			referenceDigests: ['reference-sha256']
		});
		const restored = await restoreAuthoritativeRevisionSnapshot(snapshot);
		expect(restored.getText(MEDIA_STUDIO_YJS_KEYS.brief).toString()).toBe('Neon channel ident');
		expect(snapshot.yjsUpdateBase64).not.toContain('Neon channel ident');
		first.destroy();
		second.destroy();
		restored.destroy();
	});

	it('refuses tampered revision bytes before reconstruction', async () => {
		const doc = new Y.Doc();
		const roomId = buildMediaStudioRoomId('aimvc', 'bumper-002');
		initialiseMediaStudioCollaborationDocument({
			doc,
			roomId,
			projectId: 'bumper-002',
			tenantRef: 'aimvc',
			createdAt: '2026-08-31T12:00:00.000Z'
		});
		const snapshot = await captureAuthoritativeRevisionSnapshot({
			doc,
			roomId,
			revisionId: 'revision-2',
			projectId: 'bumper-002',
			capturedAt: '2026-08-31T12:01:00.000Z',
			capturedBy: 'user-1',
			promptDigest: 'prompt-sha256',
			referenceDigests: []
		});
		await expect(
			restoreAuthoritativeRevisionSnapshot({ ...snapshot, updateSha256: '0'.repeat(64) })
		).rejects.toThrowError(/digest/);
		doc.destroy();
	});
});
