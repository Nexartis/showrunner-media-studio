// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { distributionClaim } from '../../scripts/desktop-installer.mjs';

describe('distributionClaim', () => {
	it('does not call a local Mac bundle notarized', () => {
		expect(distributionClaim('darwin', {})).toMatchObject({
			status: 'unsigned_local_bundle',
			signed: false,
			notarized: false
		});
	});

	it('refuses a signed claim without a Developer ID', () => {
		expect(distributionClaim('darwin', { AIMVS_CLAIM_SIGNED: '1' })).toMatchObject({
			status: 'refused',
			code: 'notarize_identity_missing',
			notarized: false
		});
	});

	it('keeps Linux script-only', () => {
		expect(distributionClaim('linux', { AIMVS_CLAIM_SIGNED: '1' })).toMatchObject({
			status: 'script_only',
			code: 'linux_package_unshipped',
			signed: false
		});
	});
});
