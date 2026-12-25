// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { describe, expect, it, vi } from 'vitest';
import { createDataStoreManager, type DataStoreSnapshot } from '../../src/lib/server/data-store-manager';
import type { MountEntry, StorageLocation } from '../../src/lib/server/storage-locations';
import type { WorkingStorage } from '../../src/lib/server/working-storage-plan';

const NAS_PLAN: WorkingStorage = {
	schema: 'studio-working-storage/v1',
	locationId: 'nas-synology',
	volume: '/Volumes/_AIMVS-UPLOADS-r5',
	identity: 'workspace-uuid-1',
	workspace: 'studio-workspace-1'
};

const NAS_LOCATION: StorageLocation = {
	id: 'nas-synology',
	label: 'Synology DS923+ · _AIMVS-UPLOADS-r5',
	path: '/Volumes/_AIMVS-UPLOADS-r5',
	kind: 'nas',
	smbUrl: 'smb://tony@DS923plus.local/_AIMVS-UPLOADS-r5',
	roles: ['media_library'],
	enabled: true,
	maxScanDepth: 3,
	addedAt: '2026-01-01T00:00:00Z',
	updatedAt: '2026-01-01T00:00:00Z'
};

const MOUNTED_TABLE = new Map<string, MountEntry>([
	[
		'/Volumes/_AIMVS-UPLOADS-r5',
		{ source: '//tony@DS923plus.local/_AIMVS-UPLOADS-r5', fsType: 'smbfs' }
	]
]);

describe('DataStoreManager', () => {
	it('auto-reconnects an unmounted NAS share single-flight and emits online recovery', async () => {
		let mounted = false;
		const reconnectNas = vi.fn(async () => {
			mounted = true;
			return { ok: true, message: 'Mounted Synology' };
		});
		const transitions: DataStoreSnapshot[] = [];

		const mgr = createDataStoreManager({
			platform: () => 'darwin',
			getActivePlan: () => NAS_PLAN,
			readLocations: () => [NAS_LOCATION],
			readMountTable: async () => (mounted ? MOUNTED_TABLE : new Map()),
			verifyWorkingStorage: async () => mounted,
			getDiagnostics: () => ({
				timedOut: false,
				lastErrorCode: mounted ? null : 'ENOENT',
				lastVerifiedAt: mounted ? new Date().toISOString() : null,
				consecutiveFailures: mounted ? 0 : 1
			}),
			reconnectNas,
			invalidateCaches: vi.fn()
		});

		mgr.subscribe((snap) => transitions.push(snap));

		// Concurrent reconnects coalesce to a single osascript mount call
		const [snap1, snap2] = await Promise.all([
			mgr.ensureOnline({ allowAutoMount: true }),
			mgr.ensureOnline({ allowAutoMount: true })
		]);

		expect(snap1.online).toBe(true);
		expect(snap2.online).toBe(true);
		expect(snap1.state).toBe('online');
		expect(reconnectNas).toHaveBeenCalledTimes(1);
		expect(transitions.some((s) => s.online && s.state === 'online')).toBe(true);
	});

	it('trips permission_required circuit breaker on macOS TCC/user-cancel (-128/-1743) and stops dialog spam', async () => {
		let nowMs = 1_000_000;
		const reconnectNas = vi.fn(async () => ({
			ok: false,
			permissionRequired: true,
			message: 'execution error: User canceled. (-128)'
		}));

		const mgr = createDataStoreManager({
			now: () => nowMs,
			platform: () => 'darwin',
			getActivePlan: () => NAS_PLAN,
			readLocations: () => [NAS_LOCATION],
			readMountTable: async () => new Map(),
			verifyWorkingStorage: async () => false,
			getDiagnostics: () => ({
				timedOut: false,
				lastErrorCode: 'ENOENT',
				lastVerifiedAt: null,
				consecutiveFailures: 1
			}),
			reconnectNas,
			invalidateCaches: vi.fn(),
			permissionCooldownMs: 600_000
		});

		const first = await mgr.ensureOnline({ allowAutoMount: true });
		expect(first.state).toBe('permission_required');
		expect(first.online).toBe(false);
		expect(reconnectNas).toHaveBeenCalledTimes(1);

		// Subsequent automatic attempt during cooldown must NOT call osascript again
		nowMs += 30_000;
		const second = await mgr.ensureOnline({ allowAutoMount: true });
		expect(second.state).toBe('permission_required');
		expect(reconnectNas).toHaveBeenCalledTimes(1);

		// Explicit user click bypasses cooldown immediately
		const manual = await mgr.reconnectNow('nas-synology', { userInitiated: true });
		expect(manual.ok).toBe(false);
		expect(reconnectNas).toHaveBeenCalledTimes(2);
	});

	it('classifies mounted transient SMB stalls as warming_up and recovers to online', async () => {
		let healthy = false;
		const mgr = createDataStoreManager({
			platform: () => 'darwin',
			getActivePlan: () => NAS_PLAN,
			readLocations: () => [NAS_LOCATION],
			readMountTable: async () => MOUNTED_TABLE,
			verifyWorkingStorage: async () => healthy,
			getDiagnostics: () => ({
				timedOut: !healthy,
				lastErrorCode: healthy ? null : 'ETIMEDOUT',
				lastVerifiedAt: healthy ? new Date().toISOString() : null,
				consecutiveFailures: healthy ? 0 : 1
			}),
			reconnectNas: vi.fn(async () => ({ ok: false, message: 'should not mount already-mounted share' })),
			invalidateCaches: vi.fn()
		});

		const warming = await mgr.verifyNow();
		expect(warming.state).toBe('warming_up');
		expect(warming.mounted).toBe(true);
		expect(warming.recoverable).toBe(true);

		healthy = true;
		const recovered = await mgr.verifyNow();
		expect(recovered.state).toBe('online');
		expect(recovered.online).toBe(true);
	});

	it('detects macOS sleep/wake wall-clock jumps and automatically re-verifies & reconnects', async () => {
		vi.useFakeTimers();
		try {
			let nowMs = 1_000_000;
			let mounted = true;
			const invalidateCaches = vi.fn();
			const reconnectNas = vi.fn(async () => {
				mounted = true;
				return { ok: true, message: 'Mounted after wake' };
			});

			const mgr = createDataStoreManager({
				now: () => nowMs,
				platform: () => 'darwin',
				getActivePlan: () => NAS_PLAN,
				readLocations: () => [NAS_LOCATION],
				readMountTable: async () => (mounted ? MOUNTED_TABLE : new Map()),
				verifyWorkingStorage: async () => mounted,
				getDiagnostics: () => ({
					timedOut: false,
					lastErrorCode: mounted ? null : 'ENOTCONN',
					lastVerifiedAt: mounted ? new Date(nowMs).toISOString() : null,
					consecutiveFailures: 0
				}),
				reconnectNas,
				invalidateCaches,
				heartbeatMs: 10_000,
				wakeThresholdMs: 25_000
			});

			mgr.start();
			// Simulate Mac sleeping for 2 minutes and dropping the SMB mount
			mounted = false;
			nowMs += 120_000;
			await vi.advanceTimersByTimeAsync(10_000); // triggers heartbeat -> wake detected
			expect(invalidateCaches).toHaveBeenCalled();

			// Advance past 2s network settle delay
			await vi.advanceTimersByTimeAsync(2_500);
			expect(reconnectNas).toHaveBeenCalledTimes(1);
			expect(mgr.getSnapshot().online).toBe(true);
			mgr.stop();
		} finally {
			vi.useRealTimers();
		}
	});

	it('synchronously marks snapshot degraded on requestRecovery() so the first 503 never reports online', async () => {
		let healthy = true;
		const transitions: Array<{ prevOnline: boolean; nextOnline: boolean; state: string }> = [];
		const mgr = createDataStoreManager({
			platform: () => 'darwin',
			getActivePlan: () => NAS_PLAN,
			readLocations: () => [NAS_LOCATION],
			readMountTable: async () => (healthy ? MOUNTED_TABLE : new Map()),
			verifyWorkingStorage: async () => healthy,
			getDiagnostics: () => ({
				timedOut: false,
				lastErrorCode: healthy ? null : 'ETIMEDOUT',
				lastVerifiedAt: healthy ? new Date().toISOString() : null,
				consecutiveFailures: 0
			}),
			reconnectNas: vi.fn(async () => ({ ok: false, message: 'still offline' })),
			invalidateCaches: vi.fn()
		});

		await mgr.verifyNow();
		expect(mgr.getSnapshot().online).toBe(true);
		expect(mgr.getSnapshot().state).toBe('online');

		mgr.subscribe((next, prev) => {
			transitions.push({ prevOnline: prev.online, nextOnline: next.online, state: next.state });
		});

		healthy = false;
		mgr.requestRecovery();
		const degradedSnap = mgr.getSnapshot();
		expect(degradedSnap.online).toBe(false);
		expect(degradedSnap.state).toBe('reconnecting');
		expect(degradedSnap.recoverable).toBe(true);

		healthy = true;
		await mgr.verifyNow();
		expect(mgr.getSnapshot().online).toBe(true);
		expect(transitions.some((t) => !t.prevOnline && t.nextOnline && t.state === 'online')).toBe(
			true
		);
	});
});
