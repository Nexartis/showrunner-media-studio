// SPDX-License-Identifier: MIT
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	isBroadcastRecordCurrent,
	type CompilationBroadcastRecord
} from '../../src/lib/show-compiler/client';
import { getShowrunnerWheelPublishManager } from '../../src/lib/server/showrunner-wheel-publish';

function makeRecord(overrides: Partial<CompilationBroadcastRecord> = {}): CompilationBroadcastRecord {
	const now = '2026-12-18T23:00:00.000Z';
	return {
		compId: 'comp-26',
		title: 'Tuesday Short-Form Spotlight | I',
		planDigest: '1b8cbc7e551d',
		masterSha256: 'abc123',
		masterPath: '/tmp/master.mp4',
		phase: 'failed',
		percent: 8,
		message: 'Broadcast publish failed',
		error: 'Playlist create requires Registry playlistDid',
		playlistId: null,
		playlistDid: null,
		wheelContentDid: null,
		wheelMediaDid: null,
		wheelStorageKey: null,
		hlsStatus: null,
		hlsPercent: null,
		hlsStageLabel: null,
		hlsEtaLabel: null,
		channelId: null,
		channelName: null,
		channelAttachStatus: 'none',
		showrunnerBaseUrl: null,
		startedAt: now,
		updatedAt: now,
		completedAt: null,
		...overrides
	};
}

describe('isBroadcastRecordCurrent', () => {
	it('rejects missing records and records whose planDigest differs from the current plan', () => {
		expect(isBroadcastRecordCurrent(null, 'e3d5cd2eba89')).toBe(false);
		expect(isBroadcastRecordCurrent(undefined, 'e3d5cd2eba89')).toBe(false);
		expect(isBroadcastRecordCurrent(makeRecord(), 'e3d5cd2eba89')).toBe(false);
	});

	it.each([null, undefined, '', ' '])('hides a prior broadcast when the current plan digest is %j', (digest) => {
		const prior = makeRecord({ phase: 'published_to_broadcaster' });
		expect(isBroadcastRecordCurrent(prior, digest, { matchesRender: false })).toBe(false);
	});

	it.each(['ready_for_broadcast', 'published_to_broadcaster'] as const)(
		'hides a legacy %s record with no plan evidence even when a render exists',
		(phase) => {
			const prior = makeRecord({ phase, planDigest: '' });
			expect(isBroadcastRecordCurrent(prior, '87bea0c4c62d', { matchesRender: true })).toBe(false);
		}
	);

	it('accepts records matching the current planDigest', () => {
		expect(isBroadcastRecordCurrent(makeRecord({ planDigest: 'e3d5cd2eba89' }), 'e3d5cd2eba89')).toBe(
			true
		);
	});

	it('keeps legacy empty-digest failure on a rendered wheel, hides it on an unrendered draft', () => {
		const legacyFail = makeRecord({ compId: 'comp-24', title: 'comp-24', planDigest: '' });
		expect(isBroadcastRecordCurrent(legacyFail, '87bea0c4c62d', { matchesRender: true })).toBe(true);
		expect(isBroadcastRecordCurrent(legacyFail, '87bea0c4c62d', { matchesRender: false })).toBe(false);
		expect(isBroadcastRecordCurrent(legacyFail, '87bea0c4c62d')).toBe(false);
	});
});

describe('ShowrunnerWheelPublishManager.recordExternalFailure', () => {
	const dirs: string[] = [];
	afterEach(() => {
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	it('records planDigest, title, and channel without inheriting a stale reused-slot record', async () => {
		const outDir = mkdtempSync(join(tmpdir(), 'broadcast-scope-'));
		dirs.push(outDir);
		const mgr = getShowrunnerWheelPublishManager();

		await mgr.recordExternalFailure(outDir, 'comp-26', 'Old failure', {
			planDigest: 'old-digest',
			title: 'Tuesday Short-Form Spotlight | I'
		});
		await mgr.recordExternalFailure(outDir, 'comp-26', 'SMB stat drift', {
			planDigest: 'new-digest',
			title: 'Naughty & Nice | ST^TIC II',
			channelId: 'ch-1',
			channelName: 'The AI Music and Video Channel'
		});

		const status = await mgr.getStatus(outDir, 'comp-26');
		const rec = status['comp-26'];
		expect(rec).toBeDefined();
		expect(rec.planDigest).toBe('new-digest');
		expect(rec.title).toBe('Naughty & Nice | ST^TIC II');
		expect(rec.channelId).toBe('ch-1');
		expect(rec.channelName).toBe('The AI Music and Video Channel');
		expect(rec.message).toBe('Auto-publish failed: SMB stat drift');
	});
});
