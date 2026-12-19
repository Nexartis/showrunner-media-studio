// SPDX-License-Identifier: MIT
import { test, expect } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readDirectorIntake, updateDirectorIntake } from '../../src/lib/server/director-intake';
test('Only a linked desktop can change intake. Pausing and branding persist separately.', () => {
	const dir = mkdtempSync(join(tmpdir(), 'director-check-'));
	try {
		const file = join(dir, 'director-intake.json');
		const enabled = { enabled: true, brandAimv: true };
		expect(readDirectorIntake(dir).linked).toBe(false);
		expect(() => updateDirectorIntake(dir, enabled)).toThrow();
		writeFileSync(file, JSON.stringify(enabled));
		expect(updateDirectorIntake(dir, { ...enabled, enabled: false }).settings.enabled).toBe(false);
		expect(readDirectorIntake(dir).settings.brandAimv).toBe(true);
		expect(() => updateDirectorIntake(dir, { ...enabled, brandOcme: true })).toThrow();
		expect(() => updateDirectorIntake(dir, { enabled: 'true', brandAimv: true })).toThrow();
		expect(updateDirectorIntake(dir, { ...enabled, brandAimv: false }).settings).toEqual({
			enabled: true,
			brandAimv: false
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
