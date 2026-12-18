// SPDX-License-Identifier: MIT
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	addOrUpdateStorageLocation,
	readStorageLocations,
	removeStorageLocationById,
	updateStorageLocationById
} from '$lib/server/storage-locations';
import {
	checkMountedLocation,
	selectWorkingStorage,
	workingStorageAvailable,
	workingStorageStatus
} from '$lib/server/working-storage';
import {
	parseWorkingStorage,
	workingStorageEnv,
	workingDirectory,
	WORKING_STORAGE_FILE,
	WORKING_STORAGE_MARKER,
	workstationStateDir
} from '$lib/server/working-storage-plan';
import { catalogIntelligenceDbPath } from '$lib/server/catalog-intelligence/store';
import { resolveDesktopIntakeRoot } from '$lib/server/local-showrunner-session';
import { resolveMediaRoots, checkContainment } from '$lib/server/media-boundary';
import { linkOrCopyExclusive } from '$lib/server/atomic-file';
import { ShowrunnerDownloadManager } from '$lib/server/showrunner-downloads';
import { resolveSignalDbPath, resolveSignalWorkspaceRoot } from '$lib/server/signal-runtime';

let state: string;
let drive: string;
function preference() {
	return parseWorkingStorage(readFileSync(join(state, WORKING_STORAGE_FILE), 'utf8'));
}
function activate() {
	const plan = preference();
	const env = workingStorageEnv(state, plan);
	for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
	return workingDirectory(plan);
}
beforeEach(() => {
	state = mkdtempSync(join(tmpdir(), 'studio-profile-'));
	drive = join(state, 'drive');
	mkdirSync(drive);
	vi.stubEnv('MEDIA_STUDIO_STORAGE_CONFIG_PATH', join(state, 'storage-locations.json'));
	vi.stubEnv('MEDIA_STUDIO_DB_PATH', join(state, 'control-plane.db'));
	vi.stubEnv('MEDIA_STUDIO_DESKTOP_RUNTIME', '1');
	vi.stubEnv('MEDIA_STUDIO_WORKING_STORAGE', undefined);
	addOrUpdateStorageLocation({ id: 'work', kind: 'local', path: drive, roles: ['media_library'] });
});
afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(state, { recursive: true, force: true });
});

describe('workstation working storage', () => {
	it('opens earlier accented filenames through an alias but still refuses an escaping link', async () => {
		await selectWorkingStorage('work');
		const root = join(activate(), 'intake');
		const alias = join(state, 'previous-intake');
		symlinkSync(root, alias, 'dir');
		const title = 'Café.mp4';
		writeFileSync(join(root, title.normalize('NFD')), 'video');
		const localPath = join(alias, title);
		const jobs = [{ id: 'original', status: 'completed', contentDid: 'fixture', localPath }];
		writeFileSync(join(root, 'downloads-journal.json'), JSON.stringify({ jobs }));
		const manager = new ShowrunnerDownloadManager({ intakeRoot: root });
		const restored = manager.getSnapshot().jobs[0]!;
		expect(readFileSync(restored.localPath!, 'utf8')).toBe('video');
		expect(checkContainment(localPath, [root]).allowed).toBe(true);
		const outside = join(state, 'unrelated.mp4');
		writeFileSync(outside, 'private');
		symlinkSync(outside, join(root, 'Hôtel.mp4'.normalize('NFD')));
		expect(checkContainment(join(alias, 'Hôtel.mp4'), [root]).allowed).toBe(false);
	});
	it('resolves earlier intake aliases and drops journal destinations outside working storage', async () => {
		await selectWorkingStorage('work');
		const root = join(activate(), 'intake');
		const alias = join(state, 'old-intake');
		symlinkSync(root, alias, 'dir');
		writeFileSync(join(root, 'clip.mp4.part'), 'partial');
		const jobs = [alias, state].map((folder, i) => ({
			id: 'test-' + i,
			contentDid: 'fixture-' + i,
			status: 'downloading',
			localPath: join(folder, 'clip.mp4'),
			partPath: join(folder, 'clip.mp4.part')
		}));
		writeFileSync(join(root, 'downloads-journal.json'), JSON.stringify({ jobs }));
		const manager = new ShowrunnerDownloadManager({ intakeRoot: root, autoResumeOnStartup: false });
		const snapshot = manager.getSnapshot();
		expect(snapshot.jobs[0]).toMatchObject({
			localPath: join(realpathSync(root), 'clip.mp4'),
			partPath: join(realpathSync(root), 'clip.mp4.part'),
			bytesDownloaded: 7
		});
		expect(snapshot.jobs[1]).toMatchObject({ localPath: null, partPath: null, bytesDownloaded: 0 });
	});

	it('holds a queued retry while the working drive is offline without recreating the drive', async () => {
		await selectWorkingStorage('work');
		const root = join(activate(), 'intake');
		const jobs = [{ id: 'retry', contentDid: 'fixture', status: 'cancelled' }];
		writeFileSync(join(root, 'downloads-journal.json'), JSON.stringify({ jobs }));
		const manager = new ShowrunnerDownloadManager({ intakeRoot: root, autoResumeOnStartup: false });
		renameSync(drive, drive + '-offline');
		manager.retry('retry');
		expect(await workingStorageAvailable()).toBe(false);
		expect(manager.getSnapshot().jobs[0]?.status).toBe('queued');
		expect(existsSync(drive)).toBe(false);
		manager.cancel('retry');
	});
	it('does not change the running media roots when a new preference is saved', async () => {
		expect(await workingStorageAvailable()).toBe(true);
		expect(await workingStorageStatus()).toMatchObject({ activeId: null, restartRequired: false });
		await selectWorkingStorage('work');
		expect(await workingStorageStatus()).toMatchObject({
			activeId: null,
			selectedId: 'work',
			restartRequired: true
		});
		expect(removeStorageLocationById('work').removed).toBe(false);
		expect(updateStorageLocationById('work', { enabled: false }).ok).toBe(false);
		expect(addOrUpdateStorageLocation({ id: 'work', path: state, kind: 'local' }).ok).toBe(false);
		const base = activate();
		expect(await workingStorageStatus()).toMatchObject({
			activeId: 'work',
			online: true,
			restartRequired: false
		});
		expect(readdirSync(join(base, 'intake'))).toEqual([]);
		expect(readdirSync(join(base, 'artifacts'))).toEqual([]);
		expect(resolveDesktopIntakeRoot()).toBe(join(base, 'intake'));
		expect(process.env.MEDIA_STUDIO_INCOMING_ROOT).toBe(resolveDesktopIntakeRoot());
		expect(JSON.parse(process.env.MEDIA_STUDIO_CURATION_ROOTS_JSON!)).toEqual([
			join(base, 'intake')
		]);
		const { artifactRoot, roots } = resolveMediaRoots(process.env);
		expect(artifactRoot).toBe(join(base, 'artifacts'));
		expect(process.env.DJ_SETS_OUT).toBe(join(artifactRoot, 'dj-sets-drafts-v2'));
		expect(workstationStateDir(resolveDesktopIntakeRoot())).toBe(state);
		expect(catalogIntelligenceDbPath(artifactRoot)).toBe(
			join(state, 'artifacts', 'catalog-intelligence.db')
		);
		expect(resolveSignalWorkspaceRoot()).toBe(join(base, 'signal'));
		expect(resolveSignalDbPath()).toBe(join(state, 'signal', 'signal.sqlite'));
		expect(readdirSync(resolveSignalWorkspaceRoot())).toEqual([]);
		expect(process.env.MEDIA_STUDIO_AUTOPILOT_CONFIG_PATH).toBe(
			join(state, 'showrunner-autopilot.json')
		);
		expect(roots).not.toContain(state);
		expect(
			checkContainment(
				join(state, WORKING_STORAGE_FILE),
				JSON.parse(process.env.MEDIA_STUDIO_SOURCE_ROOTS_JSON!)
			).allowed
		).toBe(false);
	});
	it('rechecks a slow offline result without accepting a substituted volume', async () => {
		await selectWorkingStorage('work');
		const base = activate();
		writeFileSync(join(base, WORKING_STORAGE_MARKER), 'substituted');
		const clock = vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValue(5000);
		try {
			expect(await workingStorageAvailable()).toBe(false);
		} finally {
			clock.mockRestore();
		}
	});
	it('blocks offline, redirected and substituted destinations and recovers on reconnect', async () => {
		await selectWorkingStorage('work');
		const base = activate();
		renameSync(drive, drive + '-offline');
		expect(await workingStorageAvailable()).toBe(false);
		expect(existsSync(drive)).toBe(false);
		renameSync(drive + '-offline', drive);
		expect(await workingStorageAvailable()).toBe(true);
		renameSync(join(base, 'intake'), join(base, 'original'));
		symlinkSync(state, join(base, 'intake'), 'dir');
		expect(await workingStorageAvailable()).toBe(false);
		rmSync(join(base, 'intake'));
		renameSync(join(base, 'original'), join(base, 'intake'));
		writeFileSync(join(base, WORKING_STORAGE_MARKER), 'wrong disk');
		expect(await workingStorageAvailable()).toBe(false);
		await expect(selectWorkingStorage('work')).rejects.toThrow();
		expect(readFileSync(join(base, WORKING_STORAGE_MARKER), 'utf8')).toBe('wrong disk');
	});
	it('requires the correct SMB host and share and refuses an unmounted lookalike folder', async () => {
		const nas = {
			...readStorageLocations()[0]!,
			kind: 'nas' as const,
			smbUrl: 'smb://operator@studio.local/library'
		};
		const mounted = (source: string) => new Map([[drive, { fsType: 'smbfs', source }]]);
		expect(checkMountedLocation(nas, mounted('//operator@studio.local/library'))).toBe(true);
		expect(checkMountedLocation(nas, mounted('//operator@other.local/library'))).toBe(false);
		expect(checkMountedLocation(nas, mounted('//operator@studio.local/other'))).toBe(false);
		expect(checkMountedLocation(nas, new Map())).toBe(false);
		updateStorageLocationById('work', { kind: 'nas', smbUrl: nas.smbUrl });
		await expect(selectWorkingStorage('work')).rejects.toThrow();
		expect(readdirSync(drive)).toEqual([]);
		expect(existsSync(join(state, WORKING_STORAGE_FILE))).toBe(false);
	});
	it('rejects redirected workspace parents and invalid settings', async () => {
		symlinkSync(state, join(drive, 'Showrunner-Media-Studio'), 'dir');
		await expect(selectWorkingStorage('work')).rejects.toThrow();
		expect(() => parseWorkingStorage('{"schema":"invalid"}')).toThrow();
		expect(existsSync(join(state, WORKING_STORAGE_FILE))).toBe(false);
	});
	it('does not replace an existing media file during admission', async () => {
		const a = join(drive, 'a'),
			b = join(drive, 'b');
		writeFileSync(a, 'from');
		writeFileSync(b, 'original');
		await expect(linkOrCopyExclusive(a, b)).rejects.toMatchObject({ code: 'EEXIST' });
		expect(readFileSync(b, 'utf8')).toBe('original');
	});
});
