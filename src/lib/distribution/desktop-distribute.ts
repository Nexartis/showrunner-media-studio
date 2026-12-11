// SPDX-License-Identifier: MIT
/**
 * Desktop distribution plan.
 *
 * This plans a signed install. It never reports a notarized or signed artifact
 * unless a later measured staple/sign step produced one. Linux stays script-only
 * until a package exists.
 */

import { distributionClaim } from './distribution-claim.mjs';

export type DesktopPlatform = 'darwin' | 'win32' | 'linux';

export type DistributionCode =
	| 'notarize_identity_missing'
	| 'windows_signer_missing'
	| 'linux_package_unshipped'
	| 'ready_to_sign';

export interface DistributionPlanInput {
	platform: DesktopPlatform;
	developerId?: string;
	windowsSigner?: string;
	claimSigned?: boolean;
}

export interface DistributionPlan {
	platform: DesktopPlatform;
	status: 'refused' | 'ready_to_sign' | 'script_only' | 'unsigned_local_bundle';
	code: DistributionCode;
	signed: false;
	notarized: false;
	packageClaim: 'refused' | 'unsigned_local_bundle';
	autoUpdate: 'named_gap' | 'unsupported';
	steps: string[];
}

export function planDesktopDistribution(input: DistributionPlanInput): DistributionPlan {
	const claim = distributionClaim(input.platform, {
		AIMVS_CLAIM_SIGNED: input.claimSigned ? '1' : undefined,
		APPLE_DEVELOPER_ID: input.developerId,
		WINDOWS_SIGNER: input.windowsSigner
	}) as {
		status: DistributionPlan['status'];
		code: DistributionCode | 'unsupported_platform';
		signed: false;
		notarized: false;
	};
	const code: DistributionCode =
		claim.code === 'unsupported_platform' ? 'notarize_identity_missing' : claim.code;
	return {
		platform: input.platform,
		status: claim.status,
		code,
		signed: false,
		notarized: false,
		packageClaim: claim.status === 'script_only' ? 'refused' : 'unsigned_local_bundle',
		autoUpdate: input.platform === 'win32' ? 'unsupported' : 'named_gap',
		steps: stepsFor(input.platform, claim.status)
	};
}

function stepsFor(platform: DesktopPlatform, status: DistributionPlan['status']): string[] {
	if (status !== 'ready_to_sign') {
		return platform === 'linux' ? ['build local binary', 'install script and desktop entry'] : [];
	}
	if (platform === 'darwin') {
		return ['codesign Developer ID', 'notarytool submit', 'stapler staple'];
	}
	return ['sign installer', 'do not claim SmartScreen reputation'];
}
