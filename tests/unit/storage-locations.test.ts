// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { existsSync, linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	addOrUpdateStorageLocation,
	getEnabledStorageLocationsForRole,
	getPrimaryStoragePathForRole,
	readStorageLocations,
	removeStorageLocationById,
	updateStorageLocationById
} from '$lib/server/storage-locations';
import { prunePublishedWheelArtifacts } from '$lib/server/disk-hygiene';

const tempDirs: string[] = [];
const prevEnv = process.env.MEDIA_STUDIO_STORAGE_CONFIG_PATH;

afterEach(() => {
	if (prevEnv === undefined) delete process.env.MEDIA_STUDIO_STORAGE_CONFIG_PATH;
	else process.env.MEDIA_STUDIO_STORAGE_CONFIG_PATH = prevEnv;
	while (tempDirs.length) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

describe('user-configured storage locations and role wiring', () => {
	it('persists added NAS/external storage, updates roles, and rejects forbidden system paths', () => {
		const root = mkdtempSync(join(tmpdir(), 'aimvs-storage-cfg-'));
		tempDirs.push(root);
		process.env.MEDIA_STUDIO_STORAGE_CONFIG_PATH = join(root, 'storage-locations.json');

		const nasDir = join(root, 'nas-share');
		mkdirSync(nasDir, { recursive: true });

		const forbidden = addOrUpdateStorageLocation({ path: '/etc', label: 'Bad' });
		expect(forbidden.ok).toBe(false);

		const added = addOrUpdateStorageLocation({
			label: 'Synology DS923+',
			path: nasDir,
			kind: 'nas',
			smbUrl: 'smb://tony@DS923plus.local/_AIMVS-UPLOADS-r5',
			roles: ['media_library', 'published_archive']
		});
		expect(added.ok).toBe(true);
		if (!added.ok) return;
		expect(added.location.online).toBe(true);
		expect(added.location.roles).toEqual(['media_library', 'published_archive']);
		expect(getPrimaryStoragePathForRole('published_archive')).toBe(nasDir);
		expect(getEnabledStorageLocationsForRole('media_library')).toHaveLength(1);

		const updated = updateStorageLocationById(added.location.id, {
			roles: ['media_library', 'render_scratch']
		});
		expect(updated.ok).toBe(true);
		expect(getPrimaryStoragePathForRole('published_archive')).toBeNull();
		expect(getPrimaryStoragePathForRole('render_scratch')).toBe(nasDir);

		const removed = removeStorageLocationById(added.location.id);
		expect(removed.removed).toBe(true);
		expect(readStorageLocations()).toHaveLength(0);
	});

	it('automatically archives published broadcast masters to published_archive storage before pruning local SSD copies', () => {
		const root = mkdtempSync(join(tmpdir(), 'aimvs-storage-archive-'));
		tempDirs.push(root);
		process.env.MEDIA_STUDIO_STORAGE_CONFIG_PATH = join(root, 'storage-locations.json');

		const archiveDir = join(root, 'synology-archive');
		const outDir = join(root, 'dj-sets-drafts-v2');
		const compDir = join(outDir, 'comp-09');
		const delDir = join(outDir, 'delivery-versions', 'comp-09', 'rev1');
		mkdirSync(archiveDir, { recursive: true });
		mkdirSync(compDir, { recursive: true });
		mkdirSync(delDir, { recursive: true });

		addOrUpdateStorageLocation({
			label: 'Synology Archive',
			path: archiveDir,
			kind: 'nas',
			roles: ['published_archive']
		});

		const master = join(compDir, 'dj-sets-comp-09-mastered-broadcast.mp4');
		const delMaster = join(delDir, 'dj-sets-comp-09-rev1-broadcast.mp4');
		writeFileSync(master, Buffer.alloc(4096, 0x42));
		linkSync(master, delMaster);
		writeFileSync(join(compDir, 'compilation.json'), '{"id":"comp-09"}\n');
		writeFileSync(join(compDir, 'render-plan.json'), '{"digest":"abc"}\n');

		const res = prunePublishedWheelArtifacts(outDir, 'comp-09');
		expect(res.archivedTo).toBeTruthy();
		expect(existsSync(master)).toBe(false);
		expect(existsSync(delMaster)).toBe(false);
		expect(existsSync(join(res.archivedTo!, 'dj-sets-comp-09-mastered-broadcast.mp4'))).toBe(true);
		expect(existsSync(join(res.archivedTo!, 'compilation.json'))).toBe(true);
	});
});
