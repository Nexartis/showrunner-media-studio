// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

import type { LayoutServerLoad } from './$types';
import {
	resolveVerifiedShowrunnerIdentity,
	ShowrunnerIdentityResolutionError
} from '$lib/server/showrunner-identity';
import { remotePlaneLabel } from '$lib/server/studio-env';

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
			...studioBadge(locals),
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
		return {
			...studioBadge(locals),
			showrunnerIdentity: { status: 'unavailable' as const, code }
		};
	}
};

/**
 * SSR data for the environment badge. Tokens never cross this boundary: the
 * badge only needs the resolved labels and the safe user projection.
 */
function studioBadge(locals: App.Locals) {
	const studioEnv = locals.studioEnv ?? 'local';
	const deploymentEnv = locals.deploymentEnv ?? 'local';
	return {
		studioEnv,
		deploymentEnv,
		selectedEnv: studioEnv,
		remotePlaneLabel: remotePlaneLabel(studioEnv, deploymentEnv),
		user: locals.user
			? {
					isAuthenticated: locals.user.isAuthenticated,
					id: locals.user.id,
					email: locals.user.email,
					roles: locals.user.roles
				}
			: null
	};
}
