import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const roots: string[] = [];
const script = resolve('scripts/sidecar-maintenance.mjs');

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('sidecar maintenance', () => {
	it('preserves WIP across upgrade, dry-run rollback, applied rollback, and uninstall preparation', () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-maintenance-'));
		roots.push(root);
		const dataDir = join(root, 'data');
		const snapshotDir = join(root, 'snapshots');
		const statePath = join(root, 'sidecar-state.json');
		mkdirSync(dataDir, { recursive: true });
		const database = new Database(join(dataDir, 'control-plane.db'));
		database.exec("CREATE TABLE wip(value TEXT NOT NULL); INSERT INTO wip VALUES ('draft-one');");
		database.close();
		writeFileSync(join(dataDir, 'artifact.mp4'), 'original-media');
		const env = {
			...process.env,
			MEDIA_STUDIO_DATA_DIR: dataDir,
			MEDIA_STUDIO_SNAPSHOT_DIR: snapshotDir,
			MEDIA_STUDIO_SIDECAR_STATE_PATH: statePath
		};
		const run = (...args: string[]) =>
			JSON.parse(execFileSync(process.execPath, [script, ...args], { env, encoding: 'utf8' }));

		const upgrade = run('prepare-upgrade');
		expect(upgrade.manifest.schema).toBe('media-studio-wip-snapshot/v1');
		expect(run('verify', upgrade.snapshotId).ok).toBe(true);

		writeFileSync(join(dataDir, 'artifact.mp4'), 'changed-media');
		const dryRun = run('rollback', upgrade.snapshotId);
		expect(dryRun.dryRun).toBe(true);
		expect(readFileSync(join(dataDir, 'artifact.mp4'), 'utf8')).toBe('changed-media');
		expect(() =>
			execFileSync(process.execPath, [script, 'rollback', upgrade.snapshotId, '--apply'], {
				env,
				stdio: 'pipe'
			})
		).toThrow();
		expect(readFileSync(join(dataDir, 'artifact.mp4'), 'utf8')).toBe('changed-media');

		const applied = JSON.parse(
			execFileSync(process.execPath, [script, 'rollback', upgrade.snapshotId, '--apply'], {
				env: { ...env, MEDIA_STUDIO_MAINTENANCE_OFFLINE: '1' },
				encoding: 'utf8'
			})
		);
		expect(applied.dryRun).toBe(false);
		expect(readFileSync(join(dataDir, 'artifact.mp4'), 'utf8')).toBe('original-media');
		expect(readFileSync(join(applied.previousDataPath, 'artifact.mp4'), 'utf8')).toBe(
			'changed-media'
		);

		const uninstall = run('prepare-uninstall');
		expect(uninstall.manifest.label).toBe('pre-uninstall');
		expect(readFileSync(join(dataDir, 'artifact.mp4'), 'utf8')).toBe('original-media');
	});
});
