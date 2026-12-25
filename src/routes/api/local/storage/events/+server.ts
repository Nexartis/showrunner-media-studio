// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import type { RequestHandler } from './$types';
import { getDataStoreManager } from '$lib/server/data-store-manager';
import { requireLocalOperator } from '../../_control-plane';

/**
 * Lightweight Server-Sent Events stream pushing DataStoreManager state transitions
 * (`online | warming_up | reconnecting | offline | permission_required`) to the
 * desktop UI in <100ms so stations recover automatically with zero clicks.
 */
export const GET: RequestHandler = async (event) => {
	const context = requireLocalOperator(event);
	if (context instanceof Response) return context;

	const manager = getDataStoreManager();
	const encoder = new TextEncoder();
	let cleanup: (() => void) | null = null;

	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			let closed = false;
			const send = (eventName: string, payload: unknown) => {
				if (closed) return;
				try {
					controller.enqueue(
						encoder.encode(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`)
					);
				} catch {
					closed = true;
					cleanup?.();
				}
			};

			send('snapshot', manager.getSnapshot());
			const unsub = manager.subscribe((snapshot, previous) => {
				send('snapshot', snapshot);
				if (!previous.online && snapshot.online) {
					send('recovered', snapshot);
				}
			});
			const keepAlive = setInterval(() => {
				if (closed) return;
				try {
					controller.enqueue(encoder.encode(': ping\n\n'));
				} catch {
					closed = true;
					cleanup?.();
				}
			}, 25_000);
			keepAlive.unref?.();

			cleanup = () => {
				if (closed) return;
				closed = true;
				clearInterval(keepAlive);
				unsub();
				try {
					controller.close();
				} catch {
					// Already closed
				}
			};

			event.request.signal.addEventListener('abort', () => cleanup?.(), { once: true });
		},
		cancel() {
			cleanup?.();
		}
	});

	return new Response(stream, {
		headers: {
			'content-type': 'text/event-stream; charset=utf-8',
			'cache-control': 'no-cache, no-store, no-transform',
			connection: 'keep-alive'
		}
	});
};
