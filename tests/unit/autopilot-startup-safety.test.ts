// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShowrunnerAutopilot } from '../../src/lib/server/showrunner-autopilot';

const fixture = vi.hoisted(() => ({
	catalog: vi.fn(),
	sweep: vi.fn(() => ({ dryRun: false, freedBytes: 0 })),
	protected: vi.fn<() => string[]>(() => []),
	upload: vi.fn(),
	inspect: vi.fn(),
	startUpload: vi.fn(async () => ({ id: 'test' }))
}));
vi.mock('../../src/lib/server/local-showrunner-session', () => ({
	readStoredDesktopSession: () => ({ showrunnerBaseUrl: 'https://showrunner.invalid' }),
	resolveConfiguredSources: () => [{ id: 'test', enabled: true }],
	resolveDesktopIntakeRoot: () => process.env.MEDIA_STUDIO_INTAKE_ROOT
}));
vi.mock('../../src/lib/server/multi-source-catalog', () => ({
	fetchUnifiedMultiSourceCatalog: fixture.catalog
}));
vi.mock('../../src/lib/server/branding-service', () => ({
	getActiveRebrandProtectedPaths: fixture.protected,
	listBrandingReviews: () => ({ items: [] }),
	onRebrandJobCompleted: () => () => {}
}));
vi.mock('../../src/lib/server/showrunner-downloads', () => ({
	getShowrunnerDownloadManager: () => ({
		getSnapshot: () => ({ jobs: [] }),
		onJobCompleted: () => () => {}
	})
}));
vi.mock('../../src/lib/server/showrunner-branded-upload', () => ({
	getShowrunnerBrandedUploadManager: () => ({
		getActiveUploadPaths: () => ['upload.mp4'],
		getActiveJob: () => null,
		inspectSyncSummary: fixture.inspect,
		startUpload: fixture.startUpload,
		onJobCompleted: fixture.upload
	})
}));
vi.mock('../../src/lib/server/disk-hygiene', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/lib/server/disk-hygiene')>()),
	runDiskHygieneSweep: fixture.sweep
}));

describe('desktop startup and automatic disk maintenance', () => {
	let dir: string;
	let pilot: ShowrunnerAutopilot;
	const healthy = { source: 'live', sourcesSummary: [{ sourceId: 'test', ok: true }], items: [] };

	beforeEach(() => {
		vi.useFakeTimers();
		vi.clearAllMocks();
		fixture.catalog.mockResolvedValue(healthy);
		dir = mkdtempSync(join(tmpdir(), 'startup-safety-'));
		const config = join(dir, 'config.json');
		vi.stubEnv('MEDIA_STUDIO_AUTOPILOT_CONFIG_PATH', config);
		vi.stubEnv('MEDIA_STUDIO_DISABLE_AUTOPILOT', '0');
		vi.stubEnv('MEDIA_STUDIO_INTAKE_ROOT', dir);
		vi.stubEnv('DJ_SETS_OUT', dir);
		writeFileSync(config, JSON.stringify({
			enabled: true, intervalMinutes: 5, autoDownload: false, autoUploadBranded: false
		}));
		pilot = new ShowrunnerAutopilot();
		// Keep the actual timer, trigger, source checks and protected-path assembly.
		// No operator inventory, external services or compiler are used by this fixture.
		const isolated = pilot as unknown as {
			computeHealthSummary(): object;
			processPendingIntake(): Promise<void>;
			syncApprovedToShowCompiler(): Promise<void>;
			readCachedBrandedLibraryIndex(): object;
		};
		vi.spyOn(isolated, 'computeHealthSummary').mockReturnValue({});
		vi.spyOn(isolated, 'processPendingIntake').mockResolvedValue();
		vi.spyOn(isolated, 'syncApprovedToShowCompiler').mockResolvedValue();
		vi.spyOn(isolated, 'readCachedBrandedLibraryIndex').mockReturnValue({});
	});
	afterEach(() => {
		pilot.stop();
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
		rmSync(dir, { recursive: true, force: true });
	});

	it('waits for the configured interval, schedules once and cancels on stop', async () => {
		pilot.start();
		pilot.start();
		await vi.advanceTimersByTimeAsync(299_999);
		expect(fixture.catalog).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(fixture.catalog).toHaveBeenCalledTimes(1);
		expect(fixture.sweep).toHaveBeenCalledTimes(1);
		pilot.stop();
		await vi.advanceTimersByTimeAsync(300_000);
		expect(fixture.catalog).toHaveBeenCalledTimes(1);
	});

	it('cannot resume or poll in a disabled desktop process', async () => {
		vi.stubEnv('MEDIA_STUDIO_DISABLE_AUTOPILOT', '1');
		pilot.start();
		expect(pilot.updateConfig({ enabled: true }).nextPollAt).toBeNull();
		await pilot.pollNow('boot');
		await pilot.pollNow('manual');
		await pilot.processIntakeOnly();
		await vi.advanceTimersByTimeAsync(600_000);
		expect(fixture.catalog).not.toHaveBeenCalled();
		expect(fixture.upload).not.toHaveBeenCalled();
		expect(fixture.sweep).not.toHaveBeenCalled();
	});

	it('keeps connection, manual polls, failed polls, partial outages and uploads free of sweeps', async () => {
		pilot.start();
		await pilot.pollNow('boot');
		await pilot.pollNow('manual');
		fixture.catalog.mockResolvedValueOnce({ source: 'offline', message: 'offline' });
		expect((await pilot.pollNow('scheduled')).lastError).toBe('offline');
		fixture.catalog.mockResolvedValueOnce({ ...healthy, sourcesSummary: [{ ok: true }, { ok: false }] });
		await pilot.pollNow('scheduled');
		for (const status of ['completed', 'cancelled', 'failed']) {
			fixture.upload.mock.calls[0][0]({ status, counts: { uploaded: 1, failed: 0 } });
		}
		expect(fixture.catalog).toHaveBeenCalledTimes(4);
		expect(fixture.sweep).not.toHaveBeenCalled();
		fixture.protected.mockReturnValueOnce(['active-batch']);
		await pilot.pollNow('scheduled');
		expect(fixture.sweep).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ protectedPaths: ['upload.mp4', 'active-batch'], dryRun: false })
		);
	});

	it('defers cleanup until existing render receipts have been recovered', async () => {
		mkdirSync(join(dir, 'render-jobs'));
		expect(() => pilot.runDiskSweep()).toThrow('compiler_cleanup_deferred');
		await pilot.pollNow('scheduled');
		expect(fixture.sweep).not.toHaveBeenCalled();
	});

	it.each([
		{ assignmentsUnavailable: true },
		{ sourcesSummary: [{ sourceId: 'test', ok: true, assignmentsUnavailable: true }] },
		{ sourcesSummary: [...healthy.sourcesSummary, { sourceId: 'other', ok: false }] }
	])('defers cleanup and uploads while assignment status is unknown', async (degraded) => {
		pilot.updateConfig({ autoUploadBranded: true });
		const upload = vi.spyOn(
			pilot as unknown as { uploadApprovedBrandedLibrary(): Promise<void> },
			'uploadApprovedBrandedLibrary'
		).mockResolvedValue();
		fixture.catalog.mockResolvedValueOnce({ ...healthy, ...degraded });
		await pilot.pollNow('scheduled');
		pilot.scheduleBrandedUploadSync(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(fixture.sweep).not.toHaveBeenCalled();
		expect(upload).not.toHaveBeenCalled();
		const local = pilot as unknown as { processPendingIntake(): void; syncApprovedToShowCompiler(): void };
		expect(local.processPendingIntake).toHaveBeenCalledOnce();
		expect(local.syncApprovedToShowCompiler).toHaveBeenCalledTimes(2);
		await pilot.pollNow('scheduled');
		expect(upload).toHaveBeenCalledOnce();
		expect(fixture.sweep).toHaveBeenCalledOnce();
	});

	it.each([
		{ name: 'partial', result: { ...healthy, sourcesSummary: [...healthy.sourcesSummary, { sourceId: 'other', ok: false }] } },
		{ name: 'missing', result: { ...healthy, sourcesSummary: [] } },
		{ name: 'wrong source', result: { ...healthy, sourcesSummary: [{ sourceId: 'other', ok: true }] } },
		{ name: 'preview', result: { source: 'preview', code: 'catalog_busy' } },
		{ name: 'thrown', result: new Error('catalog unavailable') },
		{ name: 'unavailable', result: { ...healthy, assignmentsUnavailable: true } }
	])('discards queued and in-flight uploads across a $name catalog and recovery', async ({ result }) => {
		pilot.updateConfig({ autoUploadBranded: true });
		const ready = { connected: true, pendingUploadCount: 1, pendingApprovalCount: 0 };
		let release!: () => void;
		const pending = new Promise<void>((resolve) => { release = resolve; });
		fixture.inspect.mockResolvedValue(ready).mockReturnValueOnce(pending.then(() => ready));
		pilot.scheduleBrandedUploadSync(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(fixture.inspect).not.toHaveBeenCalled();
		await pilot.pollNow('manual', { safeCodriveOnly: true });
		pilot.scheduleBrandedUploadSync(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(fixture.inspect).toHaveBeenCalledOnce();

		pilot.scheduleBrandedUploadSync(100);
		if (result instanceof Error) fixture.catalog.mockRejectedValueOnce(result);
		else fixture.catalog.mockResolvedValueOnce(result);
		await pilot.pollNow('scheduled');
		expect(fixture.inspect).toHaveBeenCalledOnce();
		expect(fixture.startUpload).not.toHaveBeenCalled();
		expect(fixture.sweep).not.toHaveBeenCalled();

		await pilot.pollNow('scheduled');
		expect(fixture.startUpload).toHaveBeenCalledOnce();
		expect(fixture.sweep).toHaveBeenCalledOnce();
		release();
		await vi.advanceTimersByTimeAsync(100);
		expect(fixture.inspect).toHaveBeenCalledTimes(2);
		expect(fixture.startUpload).toHaveBeenCalledOnce();
	});

	it('aborts before sweeping when a branding manifest cannot be verified', async () => {
		fixture.protected.mockImplementationOnce(() => { throw new Error('unverified'); });
		const result = await pilot.pollNow('scheduled');
		expect(result.recentEvents[0].message).toContain('deferred');
		expect(fixture.sweep).not.toHaveBeenCalled();
	});
});
