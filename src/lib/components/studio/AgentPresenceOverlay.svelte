<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<!-- Copyright (c) 2026 Nexartis, LLC. All rights reserved. -->
<script lang="ts">
	import type { AgentCursorState } from '$lib/server/agent-os/types';

	interface Props {
		cursor: AgentCursorState | null;
	}

	let { cursor }: Props = $props();

	let resolvedBox = $state<{ left: number; top: number; width: number; height: number } | null>(null);
	let pointerPos = $state<{ x: number; y: number }>({ x: 50, y: 50 });
	let beaconEl = $state<HTMLElement | null>(null);
	let lastScrolledKey = '';

	const BEACON_MARGIN = 12;
	const MAX_BEACON_WIDTH = 300;

	function resolveSpotlightTarget(activeCursor: AgentCursorState): HTMLElement | null {
		const target = activeCursor.target?.trim() || '';
		const itemId = activeCursor.itemId?.trim() || '';
		if (target && itemId) {
			const exact = document.querySelector<HTMLElement>(
				`[data-oaei-target="${CSS.escape(target)}"][data-oaei-item-id="${CSS.escape(itemId)}"]`
			);
			if (exact) return exact;
			const nested = document.querySelector<HTMLElement>(
				`[data-oaei-target="${CSS.escape(target)}"] [data-oaei-item-id="${CSS.escape(itemId)}"]`
			);
			if (nested) return nested;
		}
		if (itemId) {
			const byItem = document.querySelector<HTMLElement>(
				`[data-oaei-item-id="${CSS.escape(itemId)}"]`
			);
			if (byItem) return byItem;
		}
		if (target) {
			const byTarget = document.querySelector<HTMLElement>(
				`[data-oaei-target="${CSS.escape(target)}"]`
			);
			if (byTarget) return byTarget;
		}
		return null;
	}

	function clampBeaconPosition(rawX: number, rawY: number, el: HTMLElement | null): { x: number; y: number } {
		const beaconWidth = Math.min(MAX_BEACON_WIDTH, el?.offsetWidth || 240);
		const beaconHeight = el?.offsetHeight || 36;
		const maxX = Math.max(BEACON_MARGIN, window.innerWidth - beaconWidth - BEACON_MARGIN);
		const maxY = Math.max(BEACON_MARGIN, window.innerHeight - beaconHeight - BEACON_MARGIN);
		return {
			x: Math.min(maxX, Math.max(BEACON_MARGIN, rawX)),
			y: Math.min(maxY, Math.max(BEACON_MARGIN, rawY))
		};
	}

	$effect(() => {
		if (!cursor?.visible || typeof document === 'undefined') {
			resolvedBox = null;
			return;
		}
		const activeCursor = cursor;
		const activeBeacon = beaconEl;
		// Re-measure when caption changes so dynamic beacon width stays clamped inside viewport.
		void activeCursor.caption;
		let rafId = 0;
		let retries = 0;

		const updatePosition = () => {
			if (activeCursor.target || activeCursor.itemId) {
				const el = resolveSpotlightTarget(activeCursor);
				if (el) {
					const rect = el.getBoundingClientRect();
					if (rect.width > 0 && rect.height > 0) {
						const isOffscreen =
							rect.top < 0 ||
							rect.bottom > window.innerHeight ||
							rect.left < 0 ||
							rect.right > window.innerWidth;
						const scrollKey = `${activeCursor.target ?? ''}|${activeCursor.itemId ?? ''}|${activeCursor.updatedAt}`;
						if (isOffscreen && lastScrolledKey !== scrollKey) {
							lastScrolledKey = scrollKey;
							el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
						}
						resolvedBox = {
							left: rect.left,
							top: rect.top,
							width: rect.width,
							height: rect.height
						};
						pointerPos = clampBeaconPosition(
							rect.left + Math.min(rect.width * 0.5, 160),
							rect.top + Math.min(rect.height * 0.5, 48),
							beaconEl ?? activeBeacon
						);
						return;
					}
				}
				if (retries < 12) {
					retries += 1;
					rafId = requestAnimationFrame(updatePosition);
				}
			}
			resolvedBox = null;
			pointerPos = clampBeaconPosition(
				(activeCursor.xPct / 100) * window.innerWidth,
				(activeCursor.yPct / 100) * window.innerHeight,
				beaconEl ?? activeBeacon
			);
		};

		updatePosition();
		const onViewportChange = () => {
			cancelAnimationFrame(rafId);
			rafId = requestAnimationFrame(updatePosition);
		};
		window.addEventListener('scroll', onViewportChange, true);
		window.addEventListener('resize', onViewportChange, { passive: true });
		return () => {
			cancelAnimationFrame(rafId);
			window.removeEventListener('scroll', onViewportChange, true);
			window.removeEventListener('resize', onViewportChange);
		};
	});
</script>

{#if cursor?.visible}
	<div class="agent-spotlight-layer" aria-hidden="true" data-testid="agent-presence-overlay">
		{#if resolvedBox}
			<div
				class="agent-target-ring"
				style={`left:${resolvedBox.left - 4}px;top:${resolvedBox.top - 4}px;width:${resolvedBox.width + 8}px;height:${resolvedBox.height + 8}px;`}
			></div>
		{/if}
		<div
			bind:this={beaconEl}
			class="agent-cursor-beacon"
			style={`transform:translate3d(${pointerPos.x}px, ${pointerPos.y}px, 0);`}
		>
			<span class="beacon-dot"></span>
			<span class="beacon-pill">
				<strong>{cursor.agentLabel}</strong>
				<span class="beacon-caption">{cursor.caption}</span>
			</span>
		</div>
	</div>
{/if}
<div class="sr-only" role="status" aria-live="polite" aria-atomic="true">
	{#if cursor?.visible}
		{cursor.agentLabel}: {cursor.caption}
	{/if}
</div>

<style>
	.agent-spotlight-layer {
		position: fixed;
		inset: 0;
		pointer-events: none;
		z-index: var(--z-toast);
		overflow: hidden;
	}

	.agent-target-ring {
		position: fixed;
		border: 2px solid var(--color-accent-interactive);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow-dock);
		background: var(--color-accent-interactive-soft);
		opacity: 0.35;
		transition:
			left var(--duration-base) var(--ease-standard),
			top var(--duration-base) var(--ease-standard),
			width var(--duration-base) var(--ease-standard),
			height var(--duration-base) var(--ease-standard);
	}

	.agent-cursor-beacon {
		position: fixed;
		top: 0;
		left: 0;
		max-width: 300px;
		display: inline-flex;
		align-items: center;
		gap: 8px;
		transition: transform var(--duration-base) var(--ease-dock);
		will-change: transform;
	}

	.beacon-dot {
		width: 12px;
		height: 12px;
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive);
		border: 2px solid var(--color-surface-card);
		box-shadow: var(--shadow-pill);
		flex-shrink: 0;
	}

	.beacon-pill {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
		max-width: 100%;
		padding: 4px 10px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-glass-strong);
		background: var(--color-surface-glass);
		backdrop-filter: blur(16px);
		-webkit-backdrop-filter: blur(16px);
		color: var(--color-text-primary);
		font-family: var(--font-sans);
		font-size: var(--text-2xs);
		box-shadow: var(--shadow-pill);
		white-space: nowrap;
		overflow: hidden;
	}

	.beacon-pill strong {
		color: var(--color-accent-interactive);
		font-weight: var(--weight-bold);
		flex-shrink: 0;
	}

	.beacon-caption {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}
</style>
