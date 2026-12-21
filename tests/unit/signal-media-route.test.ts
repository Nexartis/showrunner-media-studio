// SPDX-License-Identifier: MIT
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const signalState = vi.hoisted(() => ({
	workspaceRoot: '',
	row: null as { storage_path: string; mime: string } | null
}));

vi.mock('$lib/server/signal-runtime', () => ({
	getEmbeddedSignalRuntime: async () => ({
		workspaceRoot: signalState.workspaceRoot,
		db: {
			prepare: () => ({
				bind: () => ({
					first: async () => signalState.row
				})
			})
		}
	})
}));

import { GET } from '../../src/routes/api/local/signal/media/[id]/+server.ts';

function requestEvent(id: string) {
	return {
		params: { id },
		request: new Request(`http://127.0.0.1/api/local/signal/media/${encodeURIComponent(id)}`),
		url: new URL(`http://127.0.0.1/api/local/signal/media/${encodeURIComponent(id)}`),
		platform: {
			env: {
				MEDIA_STUDIO_RUNTIME: 'local'
			}
		},
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator' },
			tenantRef: 'test',
			platformServices: { localControlPlane: {} }
		}
	} as never;
}

describe('GET /api/local/signal/media/[id]', () => {
	let root = '';
	let outside = '';

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'signal-media-route-'));
		outside = mkdtempSync(join(tmpdir(), 'signal-media-outside-'));
		signalState.workspaceRoot = root;
		signalState.row = null;
	});

	afterEach(() => {
		if (root) rmSync(root, { recursive: true, force: true });
		if (outside) rmSync(outside, { recursive: true, force: true });
	});

	it('streams a workspace media asset with exact bytes and content-length', async () => {
		const relPath = join('content', '.media', 'topic-1', 'ab', 'asset.png');
		const absPath = join(root, relPath);
		mkdirSync(join(root, 'content', '.media', 'topic-1', 'ab'), { recursive: true });
		const payload = Buffer.from('fake-png-stream-payload-0123456789');
		writeFileSync(absPath, payload);
		signalState.row = { storage_path: relPath, mime: 'image/png' };

		const response = await GET(requestEvent('med-1'));
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe('image/png');
		expect(response.headers.get('content-length')).toBe(String(payload.byteLength));
		expect(response.headers.get('cache-control')).toBe('private, max-age=3600');
		expect(response.body).toBeInstanceOf(ReadableStream);
		expect(Buffer.from(await response.arrayBuffer())).toEqual(payload);
	});

	it('returns 404 when the database row or file on disk is missing', async () => {
		const missingRow = await GET(requestEvent('med-missing'));
		expect(missingRow.status).toBe(404);
		await expect(missingRow.json()).resolves.toMatchObject({ error: 'media_not_found' });

		signalState.row = { storage_path: 'content/.media/missing.jpg', mime: 'image/jpeg' };
		const missingFile = await GET(requestEvent('med-file-missing'));
		expect(missingFile.status).toBe(404);
		await expect(missingFile.json()).resolves.toMatchObject({ error: 'media_file_missing' });

		mkdirSync(join(root, 'content', '.media', 'dir-entry'), { recursive: true });
		signalState.row = { storage_path: 'content/.media/dir-entry', mime: 'image/jpeg' };
		const dirEntry = await GET(requestEvent('med-dir'));
		expect(dirEntry.status).toBe(404);
		await expect(dirEntry.json()).resolves.toMatchObject({ error: 'media_file_missing' });
	});

	it('refuses path traversal and symlink escapes outside the SIGNAL workspace', async () => {
		const secretPath = join(outside, 'secret.jpg');
		writeFileSync(secretPath, 'secret-data');

		signalState.row = { storage_path: '../secret.jpg', mime: 'image/jpeg' };
		const traversal = await GET(requestEvent('med-traversal'));
		expect(traversal.status).toBe(403);
		await expect(traversal.json()).resolves.toMatchObject({ error: 'invalid_media_path' });

		mkdirSync(join(root, 'content', '.media'), { recursive: true });
		const linkPath = join(root, 'content', '.media', 'escape.jpg');
		symlinkSync(secretPath, linkPath);
		signalState.row = { storage_path: 'content/.media/escape.jpg', mime: 'image/jpeg' };
		const symlinkEscape = await GET(requestEvent('med-symlink'));
		expect(symlinkEscape.status).toBe(403);
		await expect(symlinkEscape.json()).resolves.toMatchObject({ error: 'invalid_media_path' });
	});
});
