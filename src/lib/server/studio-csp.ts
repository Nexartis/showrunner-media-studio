// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import type { StudioEnv } from './studio-env';

// Both Workers share the build's dev CSP. The room token route uses deployment
// bindings, regardless of the operator's selected remote plane. Replace only
// the exact Kraken source, leaving all other directives and nonces intact.
export function deploymentCsp(policy: string, deployment: StudioEnv): string {
	if (deployment !== 'prod') return policy;
	return policy.split(';').map((directive) => {
		if (!/^\s*connect-src\s/iu.test(directive)) return directive;
		return directive.replace(
			/(\s)wss:\/\/kraken-dev\.helixpods\.ai(?=\s|$)/gu,
			'$1wss://kraken.helixpods.ai'
		);
	}).join(';');
}
