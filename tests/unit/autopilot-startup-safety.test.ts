// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { polishTitle, ShowrunnerAutopilot } from '../../src/lib/server/showrunner-autopilot';

const fixture = vi.hoisted(() => ({
	catalog: vi.fn(),
	reviews: vi.fn(() => ({ items: [] as unknown[] })),
	validate: vi.fn(async () => ({ items: [] as unknown[] })),
	completion: vi.fn(),
	save: vi.fn(),
	render: vi.fn(() => ({ id: 'preview' })),
	sweep: vi.fn(() => ({ dryRun: false, freedBytes: 0 })),
	protected: vi.fn<() => string[]>(() => []),
	upload: vi.fn()
}));
vi.mock('../../src/lib/server/local-showrunner-session', () => ({
	readStoredDesktopSession: () => ({}),
	resolveConfiguredSources: () => [{ id: 'test', enabled: true }],
	resolveDesktopIntakeRoot: () => process.env.MEDIA_STUDIO_INTAKE_ROOT
}));
vi.mock('../../src/lib/server/multi-source-catalog', () => ({
	fetchUnifiedMultiSourceCatalog: fixture.catalog
}));
vi.mock('../../src/lib/server/branding-service', () => ({
	getActiveRebrandProtectedPaths: fixture.protected,
	listBrandingReviews: fixture.reviews,
	saveBrandingReview: fixture.save,
	listRebrandJobs: () => [],
	reapStalledRebrandJobs: () => [],
	onRebrandJobCompleted: fixture.completion,
	startRebrandJob: fixture.render,
	validateBrandingReviews: fixture.validate,
	resolveEffectiveBrandingPreset: () => 'collection-standard'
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
	const healthy = { source: 'live', sourcesSummary: [{ ok: true }], items: [] };

	beforeEach(() => {
		vi.useFakeTimers();
		vi.clearAllMocks();
		fixture.reviews.mockReturnValue({ items: [] });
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

	it('only re-enters intake immediately for a fully successful branding batch', async () => {
		pilot.start();
		pilot.updateConfig({ autoUploadBranded: true });
		const intake = vi.spyOn(pilot, 'processIntakeOnly');
		const schedule = vi.spyOn(pilot, 'scheduleBrandedUploadSync').mockImplementation(() => {});
		const completed = fixture.completion.mock.calls[0][0];
		completed({ status: 'completed_with_errors', completed: 1, failed: 1 });
		await vi.advanceTimersByTimeAsync(5_000);
		expect(intake).not.toHaveBeenCalled();
		expect(schedule).not.toHaveBeenCalled();
		completed({ status: 'completed', completed: 1 });
		await vi.advanceTimersByTimeAsync(2_000);
		expect(intake).toHaveBeenCalledTimes(1);
		expect(schedule).toHaveBeenCalledTimes(1);
	});

	it('renders a pending human label once and waits for review of the preview', async () => {
		pilot.updateConfig({
			autoBrand: true, autoAnalyzeQc: false, autoDeepCatalog: false,
			autoResearch: false, autoKnowledgeGraphSync: false
		});
		const internal = pilot as unknown as { processPendingIntake(): Promise<void> };
		vi.mocked(internal.processPendingIntake).mockRestore();
		const label = {
			sourceSha256: 'a'.repeat(64), saved: true, reviewerName: 'Operator',
			decision: 'pending', researchStatus: 'verified', codec: 'h264', byteLength: 100,
			label: { handle: 'X: @fixture', template: 'collection-standard' }
		};
		fixture.reviews.mockReturnValue({ items: [{ ...label, brandedPath: null }] });
		await internal.processPendingIntake();
		expect(fixture.render).toHaveBeenCalledWith(expect.anything(), [label.sourceSha256],
			expect.objectContaining({ includePending: true }));
		fixture.reviews.mockReturnValue({ items: [{ ...label, brandedPath: 'clip__collection-standard.mp4' }] });
		await internal.processPendingIntake();
		expect(fixture.render).toHaveBeenCalledTimes(1);
		expect(fixture.save).not.toHaveBeenCalled();
	});

	it('never downgrades a stored approved or held review even if reviewerName is Auto-Pilot', async () => {
		pilot.updateConfig({
			autoBrand: true, autoAnalyzeQc: false, autoDeepCatalog: false,
			autoResearch: false, autoKnowledgeGraphSync: false
		});
		const internal = pilot as unknown as { processPendingIntake(): Promise<void> };
		vi.mocked(internal.processPendingIntake).mockRestore();
		const approvedRow = {
			sourceSha256: 'b'.repeat(64), saved: true, reviewerName: 'Auto-Pilot',
			decision: 'pending', storedDecision: 'approved', researchStatus: 'verified',
			codec: 'h264', byteLength: 100, brandedPath: null, filePath: 'musicvideoshow.ai/clip.mp4',
			label: { title: 'Keep Me', artist: 'Creator', handle: 'X: @creator', template: 'collection-standard' }
		};
		const heldRow = {
			sourceSha256: 'c'.repeat(64), saved: true, reviewerName: 'Auto-Pilot',
			decision: 'pending', storedDecision: 'held', researchStatus: 'verified',
			codec: 'h264', byteLength: 100, brandedPath: null, filePath: 'musicvideoshow.ai/held.mp4',
			label: { title: 'Stay Held', artist: 'Creator', handle: 'X: @creator', template: 'collection-standard' }
		};
		fixture.reviews.mockReturnValue({ items: [approvedRow, heldRow] });
		await internal.processPendingIntake();
		expect(fixture.save).not.toHaveBeenCalled();
		expect(fixture.render).toHaveBeenCalledWith(expect.anything(), [approvedRow.sourceSha256],
			expect.objectContaining({ includePending: true }));
	});

	it('does not re-validate unchanged unverified items without a curator handle and strips Title: prefixes', async () => {
		expect(polishTitle("Title: Bet You're Gonna Tell Me | Official Music Video", 'Pamela Noir')).toBe(
			"Bet You're Gonna Tell Me"
		);
		pilot.updateConfig({
			autoBrand: true, autoAnalyzeQc: false, autoDeepCatalog: false,
			autoResearch: false, autoKnowledgeGraphSync: false
		});
		const internal = pilot as unknown as { processPendingIntake(): Promise<void> };
		vi.mocked(internal.processPendingIntake).mockRestore();
		const unverifiedNoHandle = {
			sourceSha256: 'd'.repeat(64), saved: true, reviewerName: '',
			decision: 'pending', storedDecision: 'pending', researchStatus: 'unverified',
			codec: 'h264', byteLength: 100, brandedPath: null, filePath: 'musicvideoshow.ai/new.mp4',
			label: { title: 'Obstinate', artist: '@GODSempress007', handle: '', template: 'collection-standard' }
		};
		fixture.reviews.mockReturnValue({ items: [unverifiedNoHandle] });
		await internal.processPendingIntake();
		expect(fixture.validate).not.toHaveBeenCalled();

		const curatorAddedHandle = {
			...unverifiedNoHandle,
			reviewerName: 'Curator',
			label: { ...unverifiedNoHandle.label, handle: 'X: @GODSempress007' }
		};
		fixture.reviews.mockReturnValue({ items: [curatorAddedHandle] });
		await internal.processPendingIntake();
		expect(fixture.validate).toHaveBeenCalledWith(expect.anything(), [curatorAddedHandle.sourceSha256]);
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

	it('aborts before sweeping when a branding manifest cannot be verified', async () => {
		fixture.protected.mockImplementationOnce(() => { throw new Error('unverified'); });
		const result = await pilot.pollNow('scheduled');
		expect(result.recentEvents[0].message).toContain('deferred');
		expect(fixture.sweep).not.toHaveBeenCalled();
	});
});
