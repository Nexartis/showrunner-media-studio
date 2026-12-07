// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// RFC 9728 Path-Scoped Protected Resource Metadata (`/.well-known/oauth-protected-resource/api/mcp`)
// for MCP 2025-06+ clients that append the resource path segment during discovery.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { buildProtectedResourceMetadata } from '$lib/server/agent-os/oauth-store';
import { requireLocalControlPlane } from '../../../../api/local/_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const GET: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;
	return json(buildProtectedResourceMetadata(event.url.origin), { headers: NO_STORE });
};
