// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { planDesktopDistribution } from '../../src/lib/distribution/desktop-distribute';

describe('planDesktopDistribution', () => {
	it('allows an unsigned local Mac bundle and does not claim notarization', () => {
		const plan = planDesktopDistribution({ platform: 'darwin' });
		expect(plan).toMatchObject({
			status: 'unsigned_local_bundle',
			code: 'notarize_identity_missing',
			signed: false,
			notarized: false
		});
	});

	it('refuses a signed Mac claim without a Developer ID', () => {
		const plan = planDesktopDistribution({ platform: 'darwin', claimSigned: true });
		expect(plan).toMatchObject({
			status: 'refused',
			code: 'notarize_identity_missing',
			signed: false,
			notarized: false
		});
	});

	it('plans mac signing steps without reporting the artifact signed', () => {
		const plan = planDesktopDistribution({
			platform: 'darwin',
			developerId: 'Developer ID Application: Nexartis, LLC'
		});
		expect(plan.status).toBe('ready_to_sign');
		expect(plan.signed).toBe(false);
		expect(plan.notarized).toBe(false);
		expect(plan.steps).toEqual(['codesign Developer ID', 'notarytool submit', 'stapler staple']);
	});

	it('allows an unsigned Windows bundle and marks auto-update unsupported', () => {
		const plan = planDesktopDistribution({ platform: 'win32' });
		expect(plan.status).toBe('unsigned_local_bundle');
		expect(plan.code).toBe('windows_signer_missing');
		expect(plan.autoUpdate).toBe('unsupported');
		expect(plan.signed).toBe(false);
	});

	it('keeps Linux script-only and refuses a package claim', () => {
		const plan = planDesktopDistribution({ platform: 'linux' });
		expect(plan).toMatchObject({
			status: 'script_only',
			code: 'linux_package_unshipped',
			packageClaim: 'refused',
			signed: false
		});
	});
});
