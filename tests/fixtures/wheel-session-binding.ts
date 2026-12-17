// SPDX-License-Identifier: MIT
export function wheelBinding(slug: string, email: string, role: string | null = 'admin', domain = 'prod.ocmeregistry.com') {
	const did = `did:webvh:${domain}:showrunner:${slug}`;
	return Response.json({
		ok: true,
		schemaVersion: 'showrunner-session-binding/1',
		authenticated: true,
		actorId: 'operator',
		sub: 'operator',
		email,
		did,
		siteDid: `${did}:site:${slug}`,
		membershipStatus: role === null ? 'none' : 'active',
		role,
		ownerFallback: false,
		resolvedAt: new Date().toISOString(),
		source: 'sentinel-validate'
	});
}
