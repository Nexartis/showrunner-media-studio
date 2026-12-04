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

	$effect(() => {
		if (!cursor?.visible || typeof document === 'undefined') {
			resolvedBox = null;
			return;
		}
		const activeCursor = cursor;
		let rafId = 0;
		let retries = 0;

		const updatePosition = () => {
			if (activeCursor.target) {
				const el = document.querySelector<HTMLElement>(
					`[data-oaei-target="${CSS.escape(activeCursor.target)}"]`
				);
				if (el) {
					const rect = el.getBoundingClientRect();
					if (rect.width > 0 && rect.height > 0) {
						resolvedBox = {
							left: rect.left,
							top: rect.top,
							width: rect.width,
							height: rect.height
						};
						pointerPos = {
							x: Math.min(window.innerWidth - 240, Math.max(12, rect.left + Math.min(rect.width * 0.5, 160))),
							y: Math.min(window.innerHeight - 48, Math.max(12, rect.top + Math.min(rect.height * 0.5, 48)))
						};
						return;
					}
				}
				if (retries < 12) {
					retries += 1;
					rafId = requestAnimationFrame(updatePosition);
				}
			}
			resolvedBox = null;
			pointerPos = {
				x: Math.min(window.innerWidth - 240, Math.max(12, (activeCursor.xPct / 100) * window.innerWidth)),
				y: Math.min(window.innerHeight - 48, Math.max(12, (activeCursor.yPct / 100) * window.innerHeight))
			};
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
			class="agent-cursor-beacon"
			style={`transform:translate3d(${pointerPos.x}px, ${pointerPos.y}px, 0);`}
		>
			<span class="beacon-dot"></span>
			<span class="beacon-pill">
				<strong>{cursor.agentLabel}</strong>
				<span>{cursor.caption}</span>
			</span>
		</div>
	</div>
{/if}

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
	}

	.beacon-pill strong {
		color: var(--color-accent-interactive);
		font-weight: var(--weight-bold);
	}
</style>
