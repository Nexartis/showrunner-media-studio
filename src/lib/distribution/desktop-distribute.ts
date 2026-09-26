/**
 * Desktop distribution plan.
 *
 * This plans a signed install. It never reports a notarized or signed artifact
 * unless a later measured staple/sign step produced one. Linux stays script-only
 * until a package exists.
 */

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
}

export interface DistributionPlan {
	platform: DesktopPlatform;
	status: 'refused' | 'ready_to_sign' | 'script_only';
	code: DistributionCode;
	signed: false;
	notarized: false;
	packageClaim: 'refused' | 'unsigned_local_bundle';
	autoUpdate: 'named_gap' | 'unsupported';
	steps: string[];
}

function present(value: string | undefined): boolean {
	return typeof value === 'string' && value.trim().length > 0;
}

export function planDesktopDistribution(input: DistributionPlanInput): DistributionPlan {
	if (input.platform === 'linux') {
		return {
			platform: 'linux',
			status: 'script_only',
			code: 'linux_package_unshipped',
			signed: false,
			notarized: false,
			packageClaim: 'refused',
			autoUpdate: 'named_gap',
			steps: ['build local binary', 'install script and desktop entry']
		};
	}

	if (input.platform === 'darwin' && !present(input.developerId)) {
		return {
			platform: 'darwin',
			status: 'refused',
			code: 'notarize_identity_missing',
			signed: false,
			notarized: false,
			packageClaim: 'unsigned_local_bundle',
			autoUpdate: 'named_gap',
			steps: []
		};
	}

	if (input.platform === 'win32' && !present(input.windowsSigner)) {
		return {
			platform: 'win32',
			status: 'refused',
			code: 'windows_signer_missing',
			signed: false,
			notarized: false,
			packageClaim: 'unsigned_local_bundle',
			autoUpdate: 'unsupported',
			steps: []
		};
	}

	if (input.platform === 'darwin') {
		return {
			platform: 'darwin',
			status: 'ready_to_sign',
			code: 'ready_to_sign',
			signed: false,
			notarized: false,
			packageClaim: 'unsigned_local_bundle',
			autoUpdate: 'named_gap',
			steps: ['codesign Developer ID', 'notarytool submit', 'stapler staple']
		};
	}

	return {
		platform: 'win32',
		status: 'ready_to_sign',
		code: 'ready_to_sign',
		signed: false,
		notarized: false,
		packageClaim: 'unsigned_local_bundle',
		autoUpdate: 'unsupported',
		steps: ['sign installer', 'do not claim SmartScreen reputation']
	};
}
