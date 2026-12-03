// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	clearStoredDesktopSession,
	listDesktopShowrunners,
	pollDesktopSentinelLogin,
	readStoredDesktopSession,
	refreshDesktopShowrunnerTokens,
	selectDesktopShowrunner,
	startDesktopSentinelLogin,
	toPublicDesktopSession
} from '$lib/server/local-showrunner-session';
import { isResponse, localApiError, requireLocalControlPlane } from '../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const stored = readStoredDesktopSession();
	const session = toPublicDesktopSession(stored);

	if (event.url.searchParams.get('directory') === '1' && stored) {
		const directory = await listDesktopShowrunners({
			session: stored,
			fetchFn: event.fetch
		});
		return json(
			{
				ok: true,
				session,
				directory: directory.ok
					? {
							ok: true,
							plane: directory.plane,
							showrunners: directory.showrunners,
							coverage: directory.coverage,
							note: directory.note
						}
					: {
							ok: false,
							error: directory.code,
							message: directory.message
						}
			},
			{ headers: NO_STORE }
		);
	}

	return json({ ok: true, session }, { headers: NO_STORE });
};

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	let body: Record<string, unknown>;
	try {
		body = (await event.request.json()) as Record<string, unknown>;
	} catch {
		return localApiError('invalid_json', 400, 'Request body must be valid JSON.');
	}

	const action = typeof body.action === 'string' ? body.action.trim() : '';

	if (action === 'start_login') {
		const email = typeof body.email === 'string' ? body.email : '';
		const plane = body.plane === 'dev' ? 'dev' : 'prod';
		const customShowrunnerUrl =
			typeof body.customShowrunnerUrl === 'string' ? body.customShowrunnerUrl : null;
		const result = await startDesktopSentinelLogin({
			email,
			plane,
			customShowrunnerUrl,
			fetchFn: event.fetch
		});
		if (!result.ok) {
			return localApiError(result.code, result.status, result.message);
		}
		return json(result, { headers: NO_STORE });
	}

	if (action === 'poll_login') {
		const pendingId = typeof body.pendingId === 'string' ? body.pendingId.trim() : '';
		if (!pendingId) {
			return localApiError('pending_id_required', 400, 'Login transaction id is required.');
		}
		const result = await pollDesktopSentinelLogin({
			pendingId,
			fetchFn: event.fetch
		});
		if (!result.ok) {
			return localApiError(result.code, result.status, result.message);
		}
		return json(result, { headers: NO_STORE });
	}

	if (action === 'select') {
		const showrunnerBaseUrl =
			typeof body.showrunnerBaseUrl === 'string' ? body.showrunnerBaseUrl : '';
		const result = await selectDesktopShowrunner({
			showrunnerBaseUrl,
			showrunnerDid: typeof body.showrunnerDid === 'string' ? body.showrunnerDid : null,
			showrunnerSlug: typeof body.showrunnerSlug === 'string' ? body.showrunnerSlug : null,
			showrunnerName: typeof body.showrunnerName === 'string' ? body.showrunnerName : null,
			siteSlug: typeof body.siteSlug === 'string' ? body.siteSlug : null,
			siteLabel: typeof body.siteLabel === 'string' ? body.siteLabel : null,
			fetchFn: event.fetch
		});
		if (!result.ok) {
			return localApiError(result.code, result.status, result.message);
		}
		return json(result, { headers: NO_STORE });
	}

	if (action === 'refresh') {
		const result = await refreshDesktopShowrunnerTokens({ fetchFn: event.fetch });
		if (!result.ok) {
			return localApiError(result.code, 401, result.message);
		}
		return json(
			{ ok: true, session: toPublicDesktopSession(result.session) },
			{ headers: NO_STORE }
		);
	}

	if (action === 'disconnect') {
		clearStoredDesktopSession();
		return json(
			{ ok: true, session: toPublicDesktopSession(null) },
			{ headers: NO_STORE }
		);
	}

	return localApiError(
		'unsupported_action',
		400,
		'Action must be one of: start_login, poll_login, select, refresh, disconnect.'
	);
};
