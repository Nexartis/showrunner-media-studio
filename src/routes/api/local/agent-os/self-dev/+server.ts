// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import {
	getSelfDevStatus,
	SelfEvolutionError
} from '$lib/server/agent-os/self-evolution';
import { requireLocalControlPlane } from '../../_control-plane';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const GET: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;
	try {
		const status = await getSelfDevStatus({ ...process.env });
		return json({ ...status, available: true }, { headers: NO_STORE });
	} catch (err) {
		if (err instanceof SelfEvolutionError) {
			if (err.code === 'studio_repo_not_found') {
				return json(
					{ ok: true, available: false, reason: 'studio_repo_not_found' },
					{ status: 200, headers: NO_STORE }
				);
			}
			return json(
				{ ok: false, error: err.code, message: err.message },
				{ status: err.status, headers: NO_STORE }
			);
		}
		return json(
			{
				ok: false,
				error: 'self_dev_status_failed',
				message: 'Failed to load self-dev workspace status.'
			},
			{ status: 500, headers: NO_STORE }
		);
	}
};
