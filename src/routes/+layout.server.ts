// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

import type { LayoutServerLoad } from './$types';
import {
	resolveVerifiedShowrunnerIdentity,
	ShowrunnerIdentityResolutionError
} from '$lib/server/showrunner-identity';

export const load: LayoutServerLoad = async ({ locals }) => {
	try {
		const actor = locals.user;
		const tenantRef = locals.tenantRef;
		const resolver = locals.platformServices?.showrunnerIdentityBinding;
		const binding =
			actor?.isAuthenticated && tenantRef && resolver
				? await resolver.resolveBinding({ actor, tenantRef })
				: null;
		return {
			showrunnerIdentity: {
				status: 'resolved' as const,
				identity: resolveVerifiedShowrunnerIdentity({ actor, tenantRef, binding })
			}
		};
	} catch (error) {
		const code =
			error instanceof ShowrunnerIdentityResolutionError
				? error.code
				: 'showrunner_identity_binding_unavailable';
		return { showrunnerIdentity: { status: 'unavailable' as const, code } };
	}
};
