// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { join, resolve } from 'node:path';

import * as env from '$app/env/private';
import type { RequestEvent, RequestHandler } from '@sveltejs/kit';

import { isResponse, requireLocalControlPlane } from '../../_control-plane';
import { resolveArtifactRoot } from '$lib/server/media-boundary';
import { getOrCreateShowCompilerEngine } from '$lib/server/show-compiler/engine';

function runtimeEnv(event: RequestEvent): Record<string, unknown> {
	const nodeEnv = typeof process !== 'undefined' ? process.env : {};
	return { ...env, ...nodeEnv, ...event.platform?.env };
}

function resolveShowCompilerOut(runtime: Record<string, unknown>): string {
	const configured = typeof runtime.DJ_SETS_OUT === 'string' ? runtime.DJ_SETS_OUT.trim() : '';
	if (configured) return resolve(configured);
	return join(resolveArtifactRoot(runtime), 'dj-sets-drafts-v2');
}

async function dispatch(event: RequestEvent): Promise<Response> {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const runtime = runtimeEnv(event);
	const out = resolveShowCompilerOut(runtime);
	const repoRoot =
		typeof runtime.MEDIA_STUDIO_REPO_ROOT === 'string' && runtime.MEDIA_STUDIO_REPO_ROOT.trim()
			? runtime.MEDIA_STUDIO_REPO_ROOT.trim()
			: process.cwd();
	const runtimeRoot =
		typeof runtime.MEDIA_STUDIO_RUNTIME_ROOT === 'string' && runtime.MEDIA_STUDIO_RUNTIME_ROOT.trim()
			? runtime.MEDIA_STUDIO_RUNTIME_ROOT.trim()
			: undefined;

	const engine = getOrCreateShowCompilerEngine({
		out,
		repoRoot,
		runtimeRoot,
		reviewOnly: runtime.DJ_SETS_REVIEW_ONLY === '1',
		approvalPending: runtime.DJ_SETS_APPROVAL_PENDING === '1',
		baseApiPath: '/api/local/show-compiler'
	});

	return engine.handle(event.request, event.params.path ?? '');
}

export const GET: RequestHandler = dispatch;
export const HEAD: RequestHandler = dispatch;
export const POST: RequestHandler = dispatch;
export const PUT: RequestHandler = dispatch;
export const DELETE: RequestHandler = dispatch;
