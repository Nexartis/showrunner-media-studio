// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// RFC 8414 OAuth 2.0 Authorization Server Metadata for local Studio MCP OAuth 2.1.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { buildAuthorizationServerMetadata } from '$lib/server/agent-os/oauth-store';
import { requireLocalControlPlane } from '../../api/local/_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const GET: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;
	return json(buildAuthorizationServerMetadata(event.url.origin), { headers: NO_STORE });
};
