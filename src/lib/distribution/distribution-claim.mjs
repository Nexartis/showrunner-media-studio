// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

/**
 * @param {string} platform
 * @param {Record<string, string | undefined>} [env]
 */
export function distributionClaim(platform, env = {}) {
	const claimSigned = env.AIMVS_CLAIM_SIGNED === '1';
	/** @param {unknown} value */
	const present = (value) => typeof value === 'string' && value.trim().length > 0;
	if (platform === 'linux') {
		return {
			status: 'script_only',
			code: 'linux_package_unshipped',
			signed: false,
			notarized: false
		};
	}
	if (platform === 'darwin') {
		const ready = present(env.APPLE_DEVELOPER_ID);
		if (claimSigned && !ready) {
			return {
				status: 'refused',
				code: 'notarize_identity_missing',
				signed: false,
				notarized: false
			};
		}
		return {
			status: ready ? 'ready_to_sign' : 'unsigned_local_bundle',
			code: ready ? 'ready_to_sign' : 'notarize_identity_missing',
			signed: false,
			notarized: false
		};
	}
	if (platform === 'win32') {
		const ready = present(env.WINDOWS_SIGNER);
		if (claimSigned && !ready) {
			return { status: 'refused', code: 'windows_signer_missing', signed: false, notarized: false };
		}
		return {
			status: ready ? 'ready_to_sign' : 'unsigned_local_bundle',
			code: ready ? 'ready_to_sign' : 'windows_signer_missing',
			signed: false,
			notarized: false
		};
	}
	return { status: 'refused', code: 'unsupported_platform', signed: false, notarized: false };
}
