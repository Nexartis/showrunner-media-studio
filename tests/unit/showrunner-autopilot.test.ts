// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	extractSocialHandleFromBody,
	readSavedSignalDeskUrl,
	ResearchValidationError,
	resolveSignalDeskUrl,
	saveSignalDeskUrl
} from '../../src/lib/server/research-validation';
import {
	polishArtist,
	polishTitle,
	ShowrunnerAutopilot
} from '../../src/lib/server/showrunner-autopilot';

describe('showrunner-autopilot & SIGNAL desk config', () => {
	let tempDir = '';
	const savedEnv: Record<string, string | undefined> = {};

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), 'aimvs-autopilot-test-'));
		for (const key of [
			'MEDIA_STUDIO_AUTOPILOT_CONFIG_PATH',
			'MEDIA_STUDIO_DESKTOP_RUNTIME',
			'MEDIA_STUDIO_DB_PATH',
			'MEDIA_STUDIO_SIGNAL_CONFIG_PATH',
			'SIGNAL_RESEARCH_URL',
			'SIGNAL_OZZYDEV_CONSOLE_URL'
		]) {
			savedEnv[key] = process.env[key];
			delete process.env[key];
		}
		process.env.MEDIA_STUDIO_AUTOPILOT_CONFIG_PATH = join(tempDir, 'showrunner-autopilot.json');
		process.env.MEDIA_STUDIO_SIGNAL_CONFIG_PATH = join(tempDir, 'signal-config.json');
	});

	afterEach(() => {
		for (const [key, val] of Object.entries(savedEnv)) {
			if (val === undefined) delete process.env[key];
			else process.env[key] = val;
		}
		if (tempDir) rmSync(tempDir, { recursive: true, force: true });
	});

	it('extracts social handles from explicit tags and X/Instagram URLs', () => {
		expect(extractSocialHandleFromBody('Creator profile — X: @BinaryBeatsAI')).toEqual({
			handle: 'X: @BinaryBeatsAI',
			platform: 'X'
		});
		expect(
			extractSocialHandleFromBody('Find them at https://x.com/saintsofthesage for releases.')
		).toEqual({
			handle: 'X: @saintsofthesage',
			platform: 'X'
		});
		expect(
			extractSocialHandleFromBody('Visual reels: https://www.instagram.com/nova.synth/')
		).toEqual({
			handle: 'IG: @nova.synth',
			platform: 'IG'
		});
		expect(extractSocialHandleFromBody('https://x.com/home has no creator handle')).toBeNull();
	});

	it('persists and resolves SIGNAL Research Desk URL with validation', () => {
		expect(readSavedSignalDeskUrl()).toBeNull();
		expect(resolveSignalDeskUrl()).toBe('embedded');

		const saved = saveSignalDeskUrl('https://signal.nexartis.com/');
		expect(saved).toBe('https://signal.nexartis.com');
		expect(readSavedSignalDeskUrl()).toBe('https://signal.nexartis.com');
		expect(resolveSignalDeskUrl()).toBe('https://signal.nexartis.com');

		expect(saveSignalDeskUrl('embedded')).toBe('embedded');
		expect(resolveSignalDeskUrl()).toBe('embedded');

		expect(() => saveSignalDeskUrl('')).toThrowError(ResearchValidationError);
		expect(() => saveSignalDeskUrl('ftp://bad-proto.local')).toThrowError(ResearchValidationError);
		expect(() => saveSignalDeskUrl('not a url')).toThrowError(ResearchValidationError);
	});

	it('cleans upload filenames, emojis, apostrophe caps, ALL-CAPS, and redundant artist prefixes', () => {
		expect(
			polishTitle('Saints of the Sage - Desert Moon (1) Full Quality', 'Saints of the Sage')
		).toBe('Desert Moon');
		expect(polishTitle('Midnight Pulse Full Quality', 'Nova')).toBe('Midnight Pulse');
		expect(polishTitle('Saints of the Sage', 'Saints of the Sage')).toBe('Saints of the Sage');
		expect(polishTitle('Mary’S Holy Baby', 'dbarbatti')).toBe("Mary's Holy Baby");
		expect(polishTitle('HIGH THAT I CRAVE', 'BennyJ504')).toBe('High That I Crave');
		expect(polishTitle('Infidelity | Bedroom Lo-Fi [Official Music Video] | Auny', 'Auny 🧡')).toBe(
			'Infidelity'
		);
		expect(polishTitle('Blood Aurora - You Are Programmed - Master', 'Blood Aurora')).toBe(
			'You Are Programmed'
		);
		expect(polishArtist('Auny 🧡')).toBe('Auny');
	});

	it('persists Auto-Pilot config updates and clamps interval/lookback bounds', () => {
		const pilot = new ShowrunnerAutopilot();
		try {
			const updated = pilot.updateConfig({
				enabled: false,
				intervalMinutes: 999,
				lookbackDays: 0,
				autoBrand: true,
				autoResearch: true,
				autoAnalyzeQc: false
			});
			expect(updated.config.enabled).toBe(false);
			expect(updated.config.intervalMinutes).toBe(120);
			expect(updated.config.lookbackDays).toBe(1);
			expect(updated.config.autoResearch).toBe(true);
			expect(updated.config.autoAnalyzeQc).toBe(false);
			expect(updated.state).toBe('paused');

			const disk = JSON.parse(
				readFileSync(process.env.MEDIA_STUDIO_AUTOPILOT_CONFIG_PATH!, 'utf8')
			) as Record<string, unknown>;
			expect(disk.intervalMinutes).toBe(120);
			expect(disk.enabled).toBe(false);

			const resumed = pilot.updateConfig({ enabled: true, intervalMinutes: 5 });
			expect(resumed.config.enabled).toBe(true);
			expect(resumed.state).toBe('idle');
			expect(resumed.config.intervalMinutes).toBe(5);
			expect(resumed.nextPollAt).not.toBeNull();
		} finally {
			pilot.stop();
		}
	});

	it('a linked director desk cannot enable unlimited branding or automatic upload, even while paused', () => {
		process.env.MEDIA_STUDIO_DB_PATH = join(tempDir, 'control-plane.db');
		process.env.MEDIA_STUDIO_DESKTOP_RUNTIME = '1';
		writeFileSync(
			join(tempDir, 'director-intake.json'),
			JSON.stringify({ enabled: false, brandAimv: true })
		);
		const pilot = new ShowrunnerAutopilot();
		try {
			expect(pilot.getSnapshot()).toMatchObject({
				directorManaged: true,
				config: { autoBrand: false, autoUploadBranded: false }
			});
			const saved = pilot.updateConfig({
				enabled: false,
				autoBrand: true,
				autoUploadBranded: true
			});
			expect(saved.config).toMatchObject({ autoBrand: false, autoUploadBranded: false });
		} finally {
			pilot.stop();
		}
	});

	it('a linked director desk hands AIMV auto-branding to Auto-Pilot when enabled and external check is overdue while keeping autoUploadBranded off', () => {
		process.env.MEDIA_STUDIO_DB_PATH = join(tempDir, 'control-plane.db');
		process.env.MEDIA_STUDIO_DESKTOP_RUNTIME = '1';
		writeFileSync(
			join(tempDir, 'director-intake.json'),
			JSON.stringify({ enabled: true, brandAimv: true })
		);
		writeFileSync(
			join(tempDir, 'director-intake-status.json'),
			JSON.stringify({ checkedAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString() })
		);
		const pilot = new ShowrunnerAutopilot();
		try {
			expect(pilot.getSnapshot()).toMatchObject({
				directorManaged: true,
				config: { autoBrand: true, autoUploadBranded: false }
			});
			// Fresh external check-in hands control back immediately
			writeFileSync(
				join(tempDir, 'director-intake-status.json'),
				JSON.stringify({ checkedAt: new Date().toISOString() })
			);
			expect(pilot.getSnapshot()).toMatchObject({
				directorManaged: true,
				config: { autoBrand: false, autoUploadBranded: false }
			});
		} finally {
			pilot.stop();
		}
	});
	it('does not increment totalPolls when disconnected', async () => {
		const pilot = new ShowrunnerAutopilot();
		try {
			const snap = await pilot.pollNow('manual');
			expect(snap.state).toBe('disconnected');
			expect(snap.stats.totalPolls).toBe(0);
		} finally {
			pilot.stop();
		}
	});
});
