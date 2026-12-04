// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import type { RequestHandler } from './$types';
import { getAgentOsHub } from '$lib/server/agent-os/session-hub';
import { requireLocalControlPlane } from '../../_control-plane';

export const GET: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;

	const hub = getAgentOsHub();
	const encoder = new TextEncoder();
	let cleanup: (() => void) | null = null;
	let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
	let closed = false;

	const teardown = () => {
		if (closed) return;
		closed = true;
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

			cleanup = hub.subscribe((ev) => {
				send(ev.type, ev.data);
			});

			heartbeatTimer = setInterval(() => {
				send('heartbeat', { at: new Date().toISOString(), seq: hub.getSnapshot().seq });
			}, 20_000);
			heartbeatTimer.unref?.();
		},
		cancel() {
			teardown();
		}
	});

	return new Response(stream, {
		headers: {
			'content-type': 'text/event-stream; charset=utf-8',
			'cache-control': 'no-cache, no-transform',
			connection: 'keep-alive',
			'x-accel-buffering': 'no'
		}
	});
};
