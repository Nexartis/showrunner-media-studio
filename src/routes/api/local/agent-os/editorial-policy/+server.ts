// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { getAgentOsHub } from '$lib/server/agent-os/session-hub';
import { RequestBodyError, readBoundedJson } from '$lib/server/local-request-guard';
import { localApiError, requireLocalControlPlane } from '../../_control-plane';

const MAX_POLICY_BYTES = 16 * 1024;
const NO_STORE = { 'cache-control': 'no-store' } as const;

const editorialPolicyPatchSchema = z
	.object({
		excludePremieres: z.boolean().optional(),
		noHolidayBumpers: z.boolean().optional(),
		bumperTheme: z.enum(['standard', 'holiday', 'premiere', 'none']).optional(),
		noDuplicateCreators: z.boolean().optional(),
		zeroPlaysOnly: z.boolean().optional(),
		recencyPriorityDays: z.number().int().min(1).max(90).optional(),
		notes: z.string().max(1000).optional()
	})
	.strict();

export const GET: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;
	const hub = getAgentOsHub();
	return json({ ok: true, policy: hub.getEditorialPolicy() }, { headers: NO_STORE });
};

export const PATCH: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;

	let raw: unknown;
	try {
		raw = await readBoundedJson(event.request, MAX_POLICY_BYTES);
	} catch (err) {
		if (err instanceof RequestBodyError) {
			return localApiError(err.errorClass, err.status, err.message);
		}
		raw = null;
	}

	const parsed = editorialPolicyPatchSchema.safeParse(raw);
	if (!parsed.success) {
		return json(
			{
				ok: false,
				error: 'editorial_policy_invalid',
				message: 'Invalid editorial policy update payload.'
			},
			{ status: 400, headers: NO_STORE }
		);
	}

	const hub = getAgentOsHub();
	const policy = hub.updateEditorialPolicy(parsed.data);
	return json({ ok: true, policy }, { headers: NO_STORE });
};
