// SPDX-License-Identifier: MIT
import * as env from '$app/env/private';
import { json, type RequestEvent } from '@sveltejs/kit';

import { refusalBody } from '$lib/server/api-response';
import type { ControlPlaneStore } from '$lib/server/local-sqlite';

interface LocalControlPlaneLocals {
	user?: { isAuthenticated: boolean; id: string; roles: readonly string[] } | null;
	tenantRef?: string;
	platformServices?: { localControlPlane?: ControlPlaneStore };
}

export type LocalControlPlaneContext = {
	store: ControlPlaneStore;
	tenantRef: string;
};

export function localApiError(errorClass: string, status: number, message: string): Response {
	return json(refusalBody(errorClass, message), { status });
}

export function requireLocalOperator(event: RequestEvent): { tenantRef: string } | Response {
	const runtime =
		(event.platform?.env as { MEDIA_STUDIO_RUNTIME?: string } | undefined)?.MEDIA_STUDIO_RUNTIME ??
		env.MEDIA_STUDIO_RUNTIME;
	const isLoopback =
		event.url.hostname === '127.0.0.1' ||
		event.url.hostname === 'localhost' ||
		event.url.hostname === '[::1]';
	const rawHost = event.request.headers.get('host');
	let hostLoopback = true;
	if (rawHost) {
		try {
			const parsed = new URL(`http://${rawHost}`);
			hostLoopback =
				!parsed.username &&
				!parsed.password &&
				parsed.pathname === '/' &&
				(parsed.hostname === '127.0.0.1' ||
					parsed.hostname === 'localhost' ||
					parsed.hostname === '[::1]');
		} catch {
			hostLoopback = false;
		}
	}
	if (runtime !== 'local' || !isLoopback || !hostLoopback) {
		return localApiError(
			'local_sqlite_unavailable',
			503,
			'Local SQLite control plane is available only from the loopback sidecar'
		);
	}

	const locals = event.locals as unknown as LocalControlPlaneLocals;
	if (!locals.user?.isAuthenticated || locals.user.id !== 'local-sidecar-operator') {
		return localApiError('local_operator_required', 401, 'Local sidecar operator is required');
	}
	if (!locals.tenantRef) {
		return localApiError(
			'local_tenant_unavailable',
			503,
			'Trusted local tenant context is missing'
		);
	}
	return { tenantRef: locals.tenantRef };
}

export function requireLocalControlPlane(event: RequestEvent): LocalControlPlaneContext | Response {
	const operator = requireLocalOperator(event);
	if (operator instanceof Response) return operator;
	const store = (event.locals as unknown as LocalControlPlaneLocals).platformServices
		?.localControlPlane;
	if (!store) {
		return localApiError(
			'local_sqlite_adapter_unavailable',
			503,
			'Local SQLite adapter is not configured in the sidecar host'
		);
	}
	return { store, tenantRef: operator.tenantRef };
}

export function isResponse(value: LocalControlPlaneContext | Response): value is Response {
	return value instanceof Response;
}
