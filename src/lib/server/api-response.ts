import { json } from '@sveltejs/kit';

export function apiOk<T>(data: T, requestId: string, init: ResponseInit = {}): Response {
	return json(
		{ ok: true, data, requestId },
		{ ...init, headers: { 'cache-control': 'no-store', ...init.headers } }
	);
}

export function apiError(code: string, message: string, requestId: string, status = 500): Response {
	return json(
		{ ok: false, error: { code, message }, requestId },
		{ status, headers: { 'cache-control': 'no-store' } }
	);
}
