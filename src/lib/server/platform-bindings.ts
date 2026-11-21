// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

/** Preserve the established SDK/route seam without mutating shared bindings.
 * Kit 3's Cloudflare adapter exposes bindings through cloudflare:workers.
 * Local Node builds use the same per-request shape with process-owned env.
 */
export function attachPlatformBindings(
	event: { platform?: { env?: App.Env } },
	bindings: App.Env
): App.Env {
	const env = event.platform?.env ?? bindings;
	event.platform = { ...event.platform, env };
	return env;
}
