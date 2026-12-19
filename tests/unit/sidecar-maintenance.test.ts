// SPDX-License-Identifier: MIT
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const roots: string[] = [];
const script = resolve('scripts/sidecar-maintenance.mjs');

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('sidecar maintenance', () => {
	it('preserves version-bound WIP through idempotent data rollback and runtime retirement', () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-maintenance-'));
		roots.push(root);
		const dataDir = join(root, 'data');
		const snapshotDir = join(root, 'snapshots');
		const recoveryDir = join(root, 'recovery');
		const statePath = join(root, 'sidecar-state.json');
		mkdirSync(dataDir, { recursive: true });
		const artifactPath = join(dataDir, 'artifact.mp4');
		const draftPath = join(dataDir, 'draft.txt');
		const artifactBytes = Buffer.from('original-media');
		writeFileSync(artifactPath, artifactBytes);
		writeFileSync(draftPath, 'draft-one');
		const database = new Database(join(dataDir, 'control-plane.db'));
		database.exec(
			"CREATE TABLE wip(value TEXT NOT NULL); INSERT INTO wip VALUES ('draft-one'); CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL); INSERT INTO schema_migrations VALUES (7, 'test-v7', '2026-09-01T00:00:00.000Z'); CREATE TABLE fixture_media_artifacts(id TEXT PRIMARY KEY, private_locator TEXT NOT NULL, sha256 TEXT NOT NULL, byte_length INTEGER NOT NULL);"
		);
		database
			.prepare(
				'INSERT INTO fixture_media_artifacts(id, private_locator, sha256, byte_length) VALUES (?, ?, ?, ?)'
			)
			.run(
				'artifact-one',
				artifactPath,
				createHash('sha256').update(artifactBytes).digest('hex'),
				artifactBytes.byteLength
			);
		database.close();
		const env = {
			...process.env,
			MEDIA_STUDIO_DATA_DIR: dataDir,
			MEDIA_STUDIO_SNAPSHOT_DIR: snapshotDir,
			MEDIA_STUDIO_RECOVERY_DIR: recoveryDir,
			MEDIA_STUDIO_SIDECAR_STATE_PATH: statePath,
			MEDIA_STUDIO_MAINTENANCE_OFFLINE: '1',
			MEDIA_STUDIO_PORT: '65534',
			MEDIA_STUDIO_BUILD_ID: 'test-build-a',
			MEDIA_STUDIO_SOURCE_TREE_SHA256: 'a'.repeat(64)
		};
		const run = (...args: string[]) =>
			JSON.parse(execFileSync(process.execPath, [script, ...args], { env, encoding: 'utf8' }));

		const upgrade = run('prepare-upgrade');
		expect(upgrade.manifest.schema).toBe('media-studio-wip-snapshot/v2');
		expect(upgrade.manifest.application).toMatchObject({
			packageVersion: JSON.parse(readFileSync(resolve('package.json'), 'utf8')).version,
			buildId: 'test-build-a'
		});
		expect(upgrade.manifest.application.packageJsonSha256).toMatch(/^[a-f0-9]{64}$/);
		expect(upgrade.manifest.application.lockfileSha256).toMatch(/^[a-f0-9]{64}$/);
		expect(upgrade.manifest.database).toMatchObject({
			integrity: 'ok',
			maxMigration: 7,
			custody: [{ id: 'artifact-one', path: 'artifact.mp4' }]
		});
		expect(run('verify', upgrade.snapshotId).ok).toBe(true);
		expect(run('prepare-upgrade')).toMatchObject({
			snapshotId: upgrade.snapshotId,
			idempotentReplay: true
		});
		rmSync(join(snapshotDir, '.operations', `${upgrade.operationId}.json`));
		expect(run('prepare-upgrade')).toMatchObject({
			snapshotId: upgrade.snapshotId,
			idempotentReplay: true,
			recoveredInterruptedOperation: true
		});

		writeFileSync(draftPath, 'draft-two');
		const changedUpgrade = run('prepare-upgrade');
		expect(changedUpgrade.snapshotId).not.toBe(upgrade.snapshotId);
		const dryRun = run('rollback-data', upgrade.snapshotId);
		expect(dryRun.dryRun).toBe(true);
		expect(dryRun.requiredApplication.buildId).toBe('test-build-a');
		expect(readFileSync(draftPath, 'utf8')).toBe('draft-two');
		expect(() =>
			execFileSync(process.execPath, [script, 'rollback-data', upgrade.snapshotId, '--apply'], {
				env: { ...env, MEDIA_STUDIO_SOURCE_TREE_SHA256: 'b'.repeat(64) },
				stdio: 'pipe'
			})
		).toThrow();
		expect(readFileSync(draftPath, 'utf8')).toBe('draft-two');

		const applied = JSON.parse(
			execFileSync(process.execPath, [script, 'rollback-data', upgrade.snapshotId, '--apply'], {
				env,
				encoding: 'utf8'
			})
		);
		expect(applied.dryRun).toBe(false);
		expect(readFileSync(draftPath, 'utf8')).toBe('draft-one');
		expect(readFileSync(join(applied.previousDataPath, 'draft.txt'), 'utf8')).toBe('draft-two');
		expect(run('rollback-data', upgrade.snapshotId, '--apply')).toMatchObject({
			operationId: applied.operationId,
			idempotentReplay: true
		});
		const rollbackReceiptPath = join(snapshotDir, '.operations', `${applied.operationId}.json`);
		rmSync(rollbackReceiptPath);
		writeFileSync(
			join(snapshotDir, '.operations', `.journal-${applied.operationId}.json`),
			JSON.stringify({
				schema: 'media-studio-maintenance-journal/v1',
				operationId: applied.operationId,
				operation: 'rollback-data',
				phase: 'promoted',
				snapshotId: upgrade.snapshotId,
				previousDataPath: applied.previousDataPath
			})
		);
		expect(run('rollback-data', upgrade.snapshotId, '--apply')).toMatchObject({
			operationId: applied.operationId,
			recoveredInterruptedOperation: true
		});

		const uninstall = run('prepare-package-uninstall', '--operation-id', 'remove-one');
		expect(uninstall.operation).toBe('prepare-package-uninstall');
		expect(uninstall.durableSnapshotPath.startsWith(recoveryDir)).toBe(true);
		expect(readFileSync(draftPath, 'utf8')).toBe('draft-one');
		writeFileSync(draftPath, 'late-uninstall-wip');
		expect(() => run('prepare-package-uninstall', '--operation-id', 'remove-one')).toThrow(
			/maintenance_operation_replay_state_mismatch/
		);
		writeFileSync(draftPath, 'draft-one');
		const retired = run('retire-runtime', '--apply', '--operation-id', 'remove-one');
		expect(retired.operation).toBe('retire-runtime');
		expect(readFileSync(join(retired.preservedDataPath, 'draft.txt'), 'utf8')).toBe('draft-one');
		expect(run('retire-runtime', '--apply', '--operation-id', 'remove-one')).toMatchObject({
			preservedDataPath: retired.preservedDataPath,
			idempotentReplay: true
		});
		mkdirSync(dataDir, { recursive: true });
		writeFileSync(join(dataDir, 'new-wip.txt'), 'new-active-work');
		expect(() => run('retire-runtime', '--apply', '--operation-id', 'remove-one')).toThrow(
			/maintenance_operation_replay_state_mismatch/
		);
		expect(readFileSync(join(dataDir, 'new-wip.txt'), 'utf8')).toBe('new-active-work');
		expect(readFileSync(join(retired.preservedDataPath, 'draft.txt'), 'utf8')).toBe('draft-one');
		rmSync(dataDir, { recursive: true, force: true });
		const retirementReceiptPath = join(
			recoveryDir,
			'.operations',
			`${retired.operationId}-applied.json`
		);
		rmSync(retirementReceiptPath);
		writeFileSync(
			join(recoveryDir, '.operations', `.journal-${retired.operationId}-applied.json`),
			JSON.stringify({
				schema: 'media-studio-maintenance-journal/v1',
				operationId: `${retired.operationId}-applied`,
				operation: 'retire-runtime',
				phase: 'retired',
				preservedDataPath: retired.preservedDataPath
			})
		);
		expect(run('retire-runtime', '--apply', '--operation-id', 'remove-one')).toMatchObject({
			recoveredInterruptedOperation: true,
			preservedDataPath: retired.preservedDataPath
		});
		writeFileSync(join(retired.preservedDataPath, 'draft.txt'), 'corrupt-retired-data');
		expect(() => run('retire-runtime', '--apply', '--operation-id', 'remove-one')).toThrow(
			/maintenance_operation_replay_state_mismatch/
		);
	}, 60_000);

	it('refuses runtime retirement before creating any snapshot while a sidecar pid is live', () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-maintenance-live-'));
		roots.push(root);
		const dataDir = join(root, 'data');
		const snapshotDir = join(root, 'snapshots');
		mkdirSync(dataDir, { recursive: true });
		writeFileSync(join(dataDir, 'draft.txt'), 'live');
		const statePath = join(root, 'state.json');
		writeFileSync(statePath, JSON.stringify({ pid: process.pid }));
		const env = {
			...process.env,
			MEDIA_STUDIO_DATA_DIR: dataDir,
			MEDIA_STUDIO_SNAPSHOT_DIR: snapshotDir,
			MEDIA_STUDIO_RECOVERY_DIR: join(root, 'recovery'),
			MEDIA_STUDIO_SIDECAR_STATE_PATH: statePath,
			MEDIA_STUDIO_MAINTENANCE_OFFLINE: '1',
			MEDIA_STUDIO_PORT: '65532',
			MEDIA_STUDIO_BUILD_ID: 'test-build-live',
			MEDIA_STUDIO_SOURCE_TREE_SHA256: 'c'.repeat(64)
		};

		expect(() =>
			execFileSync(
				process.execPath,
				[script, 'retire-runtime', '--apply', '--operation-id', 'live-one'],
				{ env, stdio: 'pipe' }
			)
		).toThrow(/sidecar_must_be_stopped/);
		expect(existsSync(snapshotDir)).toBe(false);
		expect(readFileSync(join(dataDir, 'draft.txt'), 'utf8')).toBe('live');
	});

	it('restores the prior active data when post-promotion verification fails', () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-maintenance-restore-failure-'));
		roots.push(root);
		const dataDir = join(root, 'data');
		const snapshotDir = join(root, 'snapshots');
		mkdirSync(dataDir, { recursive: true });
		const draftPath = join(dataDir, 'draft.txt');
		writeFileSync(draftPath, 'before');
		const env = {
			...process.env,
			MEDIA_STUDIO_DATA_DIR: dataDir,
			MEDIA_STUDIO_SNAPSHOT_DIR: snapshotDir,
			MEDIA_STUDIO_RECOVERY_DIR: join(root, 'recovery'),
			MEDIA_STUDIO_SIDECAR_STATE_PATH: join(root, 'state.json'),
			MEDIA_STUDIO_MAINTENANCE_OFFLINE: '1',
			MEDIA_STUDIO_PORT: '65531',
			MEDIA_STUDIO_BUILD_ID: 'test-build-restore',
			MEDIA_STUDIO_SOURCE_TREE_SHA256: 'd'.repeat(64)
		};
		const run = (...args: string[]) =>
			JSON.parse(execFileSync(process.execPath, [script, ...args], { env, encoding: 'utf8' }));
		const snapshot = run('prepare-upgrade');
		writeFileSync(draftPath, 'current-unsaved-work');

		expect(() =>
			execFileSync(process.execPath, [script, 'rollback-data', snapshot.snapshotId, '--apply'], {
				env: { ...env, MEDIA_STUDIO_TEST_FAIL_RESTORE_VERIFY: '1' },
				stdio: 'pipe'
			})
		).toThrow(/rollback_restored_data_mismatch/);
		expect(readFileSync(draftPath, 'utf8')).toBe('current-unsaved-work');
	});
});
