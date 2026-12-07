// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import {
	getSelfDevStatus,
	SelfEvolutionError
} from '$lib/server/agent-os/self-evolution';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () => {
	try {
		const status = await getSelfDevStatus({ ...process.env });
		return json({ ...status, available: true });
	} catch (err) {
		if (err instanceof SelfEvolutionError) {
			if (err.code === 'studio_repo_not_found') {
				return json({ ok: true, available: false, reason: 'studio_repo_not_found' }, { status: 200 });
			}
			return json({ ok: false, error: err.code, message: err.message }, { status: err.status });
		}
		return json(
			{ ok: false, error: 'self_dev_status_failed', message: err instanceof Error ? err.message : String(err) },
			{ status: 500 }
		);
	}
};
