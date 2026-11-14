// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json } from '@sveltejs/kit';

/**
 * The one refusal envelope every HTTP surface returns (NEE-P-CONSISTENT).
 *
 * `error` is the machine-readable class and `message` is the operator-safe
 * sentence. `error_class` is retained as a compatibility alias for clients
 * written against the earlier dialect; new code reads `error`.
 */
export interface RefusalBody {
	ok: false;
	error: string;
	error_class: string;
	message: string;
}

export function refusalBody(errorClass: string, message: string): RefusalBody {
	return { ok: false, error: errorClass, error_class: errorClass, message };
}

export function apiOk<T>(data: T, requestId: string, init: ResponseInit = {}): Response {
	return json(
		{ ok: true, data, requestId },
		{ ...init, headers: { 'cache-control': 'no-store', ...init.headers } }
	);
}

export function apiError(code: string, message: string, requestId: string, status = 500): Response {
	return json(
		{ ...refusalBody(code, message), requestId },
		{ status, headers: { 'cache-control': 'no-store' } }
	);
}
