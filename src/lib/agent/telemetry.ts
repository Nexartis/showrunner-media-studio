// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Client-side Operator Telemetry Sensor & Co-Driving Context Bus.
// Streams throttled operator signals (normalized pointer coordinates, hovered
// `[data-oaei-target]` + dwell duration, active station/item/player timecode,
// clicks, and hotkeys) to `/api/local/agent-os/telemetry` so external MCP and
// internal Director agents stay in real-time sync with the operator.

import type { OperatorGestureEvent, OperatorPlayerState } from '$lib/server/agent-os/types';

export interface StationContextPatch {
	station?: string;
	subTab?: string | null;
	selectedItemId?: string | null;
	selectedTitle?: string | null;
	selectedArtist?: string | null;
	selectedHandle?: string | null;
	filter?: string | null;
	search?: string | null;
	dirty?: boolean;
	openDrawers?: string[];
	player?: Partial<OperatorPlayerState> | null;
	activeCompId?: string | null;
	activeIssueNumber?: number | null;
	activeTopicId?: string | null;
	activeSpreadId?: string | null;
	flipperSpreadIndex?: number | null;
}

export function publishOperatorContext(patch: StationContextPatch): void {
	if (typeof window === 'undefined') return;
	window.dispatchEvent(new CustomEvent('agent-os:context', { detail: patch }));
}

export function clearOperatorContext(): void {
	publishOperatorContext({
		selectedItemId: null,
		selectedTitle: null,
		selectedArtist: null,
		selectedHandle: null,
		filter: null,
		search: null,
		dirty: false,
		openDrawers: [],
		player: null,
		activeCompId: null,
		activeIssueNumber: null,
		activeTopicId: null,
		activeSpreadId: null,
		flipperSpreadIndex: null
	});
}

function describeElement(el: Element | null): {
	target: string | null;
	itemId: string | null;
	label: string | null;
} {
	if (!(el instanceof Element)) {
		return { target: null, itemId: null, label: null };
	}
	const semantic = el.closest<HTMLElement>('[data-oaei-target]');
	const itemEl = el.closest<HTMLElement>('[data-oaei-item-id]');
	const interactive = el.closest<HTMLElement>('button, a, input, select, textarea, [role="tab"], [role="button"]');
	const labelSource = semantic ?? interactive ?? el;
	const rawLabel =
		labelSource.getAttribute('aria-label') ||
		labelSource.getAttribute('title') ||
		labelSource.getAttribute('data-oaei-label') ||
		labelSource.textContent?.trim() ||
		'';
	return {
		target: semantic?.getAttribute('data-oaei-target') ?? null,
		itemId: itemEl?.getAttribute('data-oaei-item-id') ?? null,
		label: rawLabel ? rawLabel.replace(/\s+/g, ' ').slice(0, 80) : null
	};
}

export interface OperatorTelemetryController {
	setSignalsEnabled(enabled: boolean): void;
	updateContext(patch: StationContextPatch): void;
	destroy(): void;
}

export function createOperatorTelemetryController(options: {
	initialStation: string;
	enabled?: boolean;
}): OperatorTelemetryController {
	let enabled = options.enabled ?? true;
	let destroyed = false;
	let currentStation = options.initialStation;
	let pendingPatch: Record<string, unknown> = { station: currentStation };
	let pendingGestures: Array<Omit<OperatorGestureEvent, 'seq' | 'at'>> = [];
	let flushTimer: ReturnType<typeof setTimeout> | null = null;
	let lastHoveredKey = '';
	let hoverStartedAt = Date.now();
	let inflight = false;

	const scheduleFlush = (delayMs = 160) => {
		if (destroyed || !enabled) return;
		if (flushTimer) return;
		flushTimer = setTimeout(() => {
			flushTimer = null;
			void flush();
		}, delayMs);
	};

	const flush = async () => {
		if (destroyed || !enabled || inflight) return;
		const hasPatch = Object.keys(pendingPatch).length > 0;
		const hasGestures = pendingGestures.length > 0;
		if (!hasPatch && !hasGestures) return;
		const body = {
			...pendingPatch,
			...(hasGestures ? { gestures: pendingGestures.splice(0, 12) } : {})
		};
		pendingPatch = {};
		inflight = true;
		try {
			await fetch('/api/local/agent-os/telemetry', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body),
				keepalive: true
			});
		} catch {
			// Best-effort telemetry; never disrupt operator UX
		} finally {
			inflight = false;
			if (Object.keys(pendingPatch).length > 0 || pendingGestures.length > 0) {
				scheduleFlush(180);
			}
		}
	};

	const onPointerMove = (event: PointerEvent) => {
		if (!enabled || destroyed) return;
		const vw = Math.max(1, window.innerWidth);
		const vh = Math.max(1, window.innerHeight);
		const xPct = Math.min(100, Math.max(0, Math.round((event.clientX / vw) * 1000) / 10));
		const yPct = Math.min(100, Math.max(0, Math.round((event.clientY / vh) * 1000) / 10));
		const meta = describeElement(event.target instanceof Element ? event.target : null);
		const hoverKey = `${meta.target ?? ''}|${meta.itemId ?? ''}|${meta.label ?? ''}`;
		if (hoverKey !== lastHoveredKey) {
			lastHoveredKey = hoverKey;
			hoverStartedAt = Date.now();
		}
		const dwellMs = Math.min(3_600_000, Math.max(0, Date.now() - hoverStartedAt));
		pendingPatch.pointer = {
			xPct,
			yPct,
			viewportWidth: vw,
			viewportHeight: vh,
			hoveredTarget: meta.target,
			hoveredItemId: meta.itemId,
			hoveredLabel: meta.label,
			dwellMs
		};
		scheduleFlush(160);
	};

	const onClick = (event: MouseEvent) => {
		if (!enabled || destroyed) return;
		const el = event.target instanceof Element ? event.target : null;
		if (el?.closest('.codrive-rail')) return;
		const meta = describeElement(el);
		pendingGestures.push({
			kind: 'click',
			station: currentStation,
			target: meta.target,
			itemId: meta.itemId,
			label: meta.label
		});
		scheduleFlush(40);
	};

	const onFocusIn = (event: FocusEvent) => {
		if (!enabled || destroyed) return;
		const meta = describeElement(event.target as Element | null);
		pendingPatch.focusedTarget = meta.target ?? meta.label;
		scheduleFlush(120);
	};

	const onKeydown = (event: KeyboardEvent) => {
		if (!enabled || destroyed) return;
		if (event.metaKey || event.ctrlKey || event.altKey) {
			const combo = `${event.metaKey ? 'Cmd+' : ''}${event.ctrlKey ? 'Ctrl+' : ''}${event.altKey ? 'Alt+' : ''}${event.key}`;
			pendingGestures.push({
				kind: 'hotkey',
				station: currentStation,
				label: combo
			});
			scheduleFlush(60);
		}
	};

	const onContextEvent = (event: Event) => {
		const detail = (event as CustomEvent<StationContextPatch>).detail;
		if (!detail || typeof detail !== 'object') return;
		if (detail.station) currentStation = detail.station;
		pendingPatch = { ...pendingPatch, ...detail };
		scheduleFlush(80);
	};

	if (typeof window !== 'undefined') {
		window.addEventListener('pointermove', onPointerMove, { passive: true });
		window.addEventListener('click', onClick, { capture: true, passive: true });
		window.addEventListener('focusin', onFocusIn, { passive: true });
		window.addEventListener('keydown', onKeydown, { passive: true });
		window.addEventListener('agent-os:context', onContextEvent);
		scheduleFlush(120);
	}

	return {
		setSignalsEnabled(next: boolean) {
			enabled = next;
			if (!enabled) {
				pendingPatch = {};
				pendingGestures = [];
			}
		},
		updateContext(patch: StationContextPatch) {
			if (patch.station) currentStation = patch.station;
			pendingPatch = { ...pendingPatch, ...patch };
			scheduleFlush(80);
		},
		destroy() {
			destroyed = true;
			if (flushTimer) clearTimeout(flushTimer);
			if (typeof window !== 'undefined') {
				window.removeEventListener('pointermove', onPointerMove);
				window.removeEventListener('click', onClick, true);
				window.removeEventListener('focusin', onFocusIn);
				window.removeEventListener('keydown', onKeydown);
				window.removeEventListener('agent-os:context', onContextEvent);
			}
		}
	};
}
