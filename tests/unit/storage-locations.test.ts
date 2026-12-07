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
	sanitizeSmbUrl,
	updateStorageLocationById
} from '$lib/server/storage-locations';
import {
	archiveAndPrunePublishedWheelAsync,
	prunePublishedWheelArtifacts
} from '$lib/server/disk-hygiene';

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
	it('persists added NAS/external storage, strips SMB passwords, updates roles, and rejects forbidden paths', () => {
		const root = mkdtempSync(join(tmpdir(), 'aimvs-storage-cfg-'));
		tempDirs.push(root);
		process.env.MEDIA_STUDIO_STORAGE_CONFIG_PATH = join(root, 'storage-locations.json');

		const nasDir = join(root, 'nas-share');
		mkdirSync(nasDir, { recursive: true });

		expect(addOrUpdateStorageLocation({ path: '/etc', label: 'Bad' }).ok).toBe(false);
		expect(addOrUpdateStorageLocation({ path: '/System/Library', label: 'Bad2' }).ok).toBe(false);
		expect(addOrUpdateStorageLocation({ path: '/Volumes', label: 'Bad3' }).ok).toBe(false);

		// Embedded passwords in SMB URLs must be stripped before persistence
		expect(sanitizeSmbUrl('smb://tony:supersecret@nas.local/media')).toBe('smb://tony@nas.local/media');

		const added = addOrUpdateStorageLocation({
			label: 'Synology DS923+',
			path: nasDir,
			kind: 'nas',
			smbUrl: 'smb://tony:secret123@DS923plus.local/_AIMVS-UPLOADS-r5',
			roles: ['media_library', 'published_archive']
		});
		expect(added.ok).toBe(true);
		if (!added.ok) return;
		expect(added.location.enabled).toBe(true);
		expect(added.location.smbUrl).toBe('smb://tony@DS923plus.local/_AIMVS-UPLOADS-r5');
		expect(added.location.roles).toEqual(['media_library', 'published_archive']);
		expect(getPrimaryStoragePathForRole('published_archive')).toBe(nasDir);
		expect(getEnabledStorageLocationsForRole('media_library')).toHaveLength(1);

		const updated = updateStorageLocationById(added.location.id, {
			roles: ['media_library']
		});
		expect(updated.ok).toBe(true);
		expect(getPrimaryStoragePathForRole('published_archive')).toBeNull();
		expect(getPrimaryStoragePathForRole('media_library')).toBe(nasDir);

		const removed = removeStorageLocationById(added.location.id);
		expect(removed.removed).toBe(true);
		expect(readStorageLocations()).toHaveLength(0);
	});

	it('fails CLOSED when published_archive is offline, then archives & prunes once online', async () => {
		const root = mkdtempSync(join(tmpdir(), 'aimvs-storage-archive-'));
		tempDirs.push(root);
		process.env.MEDIA_STUDIO_STORAGE_CONFIG_PATH = join(root, 'storage-locations.json');

		const archiveDir = join(root, 'synology-archive');
		const outDir = join(root, 'dj-sets-drafts-v2');
		const compDir = join(outDir, 'comp-09');
		const delDir = join(outDir, 'delivery-versions', 'comp-09', 'rev1');
		mkdirSync(compDir, { recursive: true });
		mkdirSync(delDir, { recursive: true });

		// Configure archive volume BEFORE it exists (simulating offline NAS)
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

		// Sync prune must refuse to delete local SSD master while published_archive is configured
		const syncAttempt = prunePublishedWheelArtifacts(outDir, 'comp-09');
		expect(syncAttempt.skippedAwaitingArchive).toBe(true);
		expect(existsSync(master)).toBe(true);

		// Async archive + prune must ALSO fail closed while NAS path is offline!
		const offlineAttempt = await archiveAndPrunePublishedWheelAsync(outDir, 'comp-09');
		expect(offlineAttempt.archiveFailed).toBe(true);
		expect(existsSync(master)).toBe(true);
		expect(existsSync(delMaster)).toBe(true);

		// Bring archive volume online -> copies, verifies bytes, then unlinks local SSD copies
		mkdirSync(archiveDir, { recursive: true });
		const res = await archiveAndPrunePublishedWheelAsync(outDir, 'comp-09');
		expect(res.archivedTo).toBeTruthy();
		expect(existsSync(master)).toBe(false);
		expect(existsSync(delMaster)).toBe(false);
		expect(existsSync(join(res.archivedTo!, 'dj-sets-comp-09-mastered-broadcast.mp4'))).toBe(true);
		expect(existsSync(join(res.archivedTo!, 'compilation.json'))).toBe(true);
	});
});
