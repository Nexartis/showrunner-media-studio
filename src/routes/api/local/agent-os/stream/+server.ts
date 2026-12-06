// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import type { RequestHandler } from './$types';
import { getAgentOsHub } from '$lib/server/agent-os/session-hub';
import { requireLocalControlPlane } from '../../_control-plane';

const SSE_HEADERS = {
	'content-type': 'text/event-stream; charset=utf-8',
	'cache-control': 'no-cache, no-transform',
	connection: 'keep-alive',
	'x-accel-buffering': 'no'
} as const;

export const GET: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;

	if (event.request.signal.aborted) {
		const empty = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.close();
			}
		});
		return new Response(empty, { headers: SSE_HEADERS });
	}

	const hub = getAgentOsHub();
	const encoder = new TextEncoder();
	let cleanup: (() => void) | null = null;
	let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
	let closed = false;

	const teardown = () => {
		if (closed) return;
		closed = true;
		event.request.signal.removeEventListener('abort', teardown);
		if (heartbeatTimer) {
			clearInterval(heartbeatTimer);
			heartbeatTimer = null;
		}
		if (cleanup) {
			cleanup();
			cleanup = null;
		}
	};

	event.request.signal.addEventListener('abort', teardown, { once: true });

	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			if (closed || event.request.signal.aborted) {
				teardown();
				try {
					controller.close();
				} catch {
					// Already closed
				}
				return;
			}

			const send = (eventName: string, data: unknown) => {
				if (closed) return;
				try {
					controller.enqueue(
						encoder.encode(`data: ${JSON.stringify({ type: eventName, data })}\n\n`)
					);
				} catch {
					teardown();
				}
			};

			try {
				controller.enqueue(encoder.encode('retry: 2000\n\n'));
			} catch {
				teardown();
				return;
			}

			cleanup = hub.subscribe((ev) => {
				send(ev.type, ev.data);
			});

			heartbeatTimer = setInterval(() => {
				send('heartbeat', { at: new Date().toISOString(), seq: hub.getSeq() });
			}, 20_000);
			heartbeatTimer.unref?.();
		},
		cancel() {
			teardown();
		}
	});

	return new Response(stream, { headers: SSE_HEADERS });
};
