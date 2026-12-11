// SPDX-License-Identifier: MIT
export type PreferenceActionClass =
	'read' | 'mutate' | 'device' | 'code-exec' | 'network' | 'destructive';

export type PreferenceApprovalMode = 'allow' | 'require-approval' | 'approval-with-grant' | 'deny';

export interface VerifiedOwnerPreferencePolicy {
	profileId: string;
	expiresAt: string;
	actionModes: Partial<Record<PreferenceActionClass, PreferenceApprovalMode>>;
}

export interface SignedOwnerPreferenceSource {
	/** Returns only signature-verified policy data; malformed or unverifiable data must throw. */
	loadVerifiedPolicy(): Promise<VerifiedOwnerPreferencePolicy | null>;
}

type ParsedSignedOwnerPreferences = ReturnType<typeof parseSignedOwnerPreferencesResponse>;

export function createSignedOwnerPreferenceSource(input: {
	loadResponse(): Promise<unknown>;
	loadPublicKey(verificationMethod: string): Promise<Uint8Array>;
	profileId?: string;
	parse?: (value: unknown) => ParsedSignedOwnerPreferences;
	verify?: (response: ParsedSignedOwnerPreferences, publicKey: Uint8Array) => Promise<boolean>;
}): SignedOwnerPreferenceSource {
	return {
		async loadVerifiedPolicy() {
			const parse = input.parse ?? parseSignedOwnerPreferencesResponse;
			const verify = input.verify ?? verifyOwnerPreferencesSignature;
			const response = parse(await input.loadResponse());
			const publicKey = await input.loadPublicKey(response.signature.verificationMethod);
			if (!(await verify(response, publicKey))) {
				throw new Error('owner_preferences_signature_invalid');
			}
			const profileId = input.profileId ?? response.policy.default;
			const profile = response.policy.profiles[profileId];
			if (!profile) throw new Error('owner_preferences_profile_unknown');
			return {
				profileId,
				expiresAt: response.expiresAt,
				actionModes: { ...profile }
			};
		}
	};
}

export interface ResolvedOwnerPreference {
	source: 'signed-owner-preferences' | 'built-in-conservative';
	profileId: string;
	mode: PreferenceApprovalMode;
	requiresExplicitBudgetApproval: boolean;
}

const CONSERVATIVE_MODE: Readonly<Record<PreferenceActionClass, PreferenceApprovalMode>> = {
	read: 'allow',
	mutate: 'require-approval',
	device: 'require-approval',
	'code-exec': 'deny',
	network: 'approval-with-grant',
	destructive: 'deny'
};

const MODE_STRENGTH: Readonly<Record<PreferenceApprovalMode, number>> = {
	allow: 0,
	'require-approval': 1,
	'approval-with-grant': 2,
	deny: 3
};

export function stricterPreferenceMode(
	left: PreferenceApprovalMode,
	right: PreferenceApprovalMode
): PreferenceApprovalMode {
	return MODE_STRENGTH[left] >= MODE_STRENGTH[right] ? left : right;
}

export async function resolveOwnerPreference(input: {
	source?: SignedOwnerPreferenceSource;
	actionClasses: readonly PreferenceActionClass[];
	now?: Date;
}): Promise<ResolvedOwnerPreference> {
	const now = input.now ?? new Date();
	const policy = await input.source?.loadVerifiedPolicy();
	if (policy) {
		if (
			!Number.isFinite(Date.parse(policy.expiresAt)) ||
			Date.parse(policy.expiresAt) <= now.getTime()
		) {
			throw new Error('owner_preferences_expired');
		}
		const mode = input.actionClasses.reduce<PreferenceApprovalMode>(
			(current, actionClass) =>
				stricterPreferenceMode(
					current,
					policy.actionModes[actionClass] ?? CONSERVATIVE_MODE[actionClass]
				),
			'allow'
		);
		return {
			source: 'signed-owner-preferences',
			profileId: policy.profileId,
			mode,
			requiresExplicitBudgetApproval: input.actionClasses.includes('network')
		};
	}

	const mode = input.actionClasses.reduce<PreferenceApprovalMode>(
		(current, actionClass) => stricterPreferenceMode(current, CONSERVATIVE_MODE[actionClass]),
		'allow'
	);
	return {
		source: 'built-in-conservative',
		profileId: 'media-studio-conservative-v1',
		mode,
		requiresExplicitBudgetApproval: input.actionClasses.includes('network')
	};
}
import {
	parseSignedOwnerPreferencesResponse,
	verifyOwnerPreferencesSignature
} from '@nexartis/owner-preferences';
