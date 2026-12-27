<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { ShowrunnerContentItem } from '$lib/showrunner/contracts';
	import type { ShowrunnerDownloadJob } from '$lib/server/showrunner-downloads';

	interface Props {
		items: ShowrunnerContentItem[];
		downloadJobsByDid?: Map<string, ShowrunnerDownloadJob>;
		connected?: boolean;
		onInspect: (item: ShowrunnerContentItem) => void;
		onDownloadItem?: (item: ShowrunnerContentItem) => void;
	}

	let {
		items,
		downloadJobsByDid = new Map(),
		connected = false,
		onInspect,
		onDownloadItem
	}: Props = $props();

	let stageEl = $state<HTMLDivElement | null>(null);
	let stageWidth = $state(1120);

	// Continuous clock-arc index (visualIndex smoothly chases targetIndex)
	let targetIndex = $state(0);
	let visualIndex = $state(0);
	let isDragging = $state(false);
	let hoveredCenter = $state(false);
	let failedThumbs = $state<Record<string, true>>({});

	let rafId: number | null = null;
	let snapTimer: ReturnType<typeof setTimeout> | null = null;
	let wheelAccum = 0;
	let dragStartX = 0;
	let dragStartTarget = 0;
	let dragMoved = false;
	let activePointerId: number | null = null;
	let pointerCaptured = false;

	const count = $derived(items.length);
	const circular = $derived(count >= 5);

	function wrapIndex(idx: number, len: number): number {
		if (len <= 0) return 0;
		return ((idx % len) + len) % len;
	}

	function clampTarget(next: number): number {
		if (count <= 1) return 0;
		if (circular) return next;
		return Math.max(0, Math.min(count - 1, next));
	}

	function signedOffset(itemIndex: number, center: number, len: number, wrap: boolean): number {
		if (len <= 0) return 0;
		if (!wrap) return itemIndex - center;
		let d = (itemIndex - center) % len;
		if (d > len / 2) d -= len;
		if (d < -len / 2) d += len;
		return d;
	}

	const activeIndex = $derived(count > 0 ? wrapIndex(Math.round(visualIndex), count) : 0);
	const activeItem = $derived(count > 0 ? (items[activeIndex] ?? null) : null);
	const activeDownloadJob = $derived(
		activeItem ? downloadJobsByDid.get(activeItem.contentDid) : undefined
	);

	// Reset bounds when filtered list shrinks
	$effect(() => {
		const n = items.length;
		if (n === 0) {
			targetIndex = 0;
			visualIndex = 0;
			return;
		}
		if (!circular && targetIndex > n - 1) {
			targetIndex = n - 1;
			visualIndex = n - 1;
		}
	});

	// Measure stage width so card spacing scales gracefully
	$effect(() => {
		const el = stageEl;
		if (!el || typeof ResizeObserver === 'undefined') return;
		stageWidth = el.clientWidth || 1120;
		const ro = new ResizeObserver((entries) => {
			const w = entries[0]?.contentRect.width;
			if (w && w > 0) stageWidth = w;
		});
		ro.observe(el);
		return () => ro.disconnect();
	});

	function startAnimation(): void {
		if (rafId !== null || typeof requestAnimationFrame === 'undefined') return;
		const tick = () => {
			const diff = targetIndex - visualIndex;
			if (Math.abs(diff) < 0.0015 && !isDragging) {
				visualIndex = targetIndex;
				rafId = null;
				return;
			}
			visualIndex += diff * (isDragging ? 0.34 : 0.16);
			rafId = requestAnimationFrame(tick);
		};
		rafId = requestAnimationFrame(tick);
	}

	function scheduleSnap(delayMs = 130): void {
		if (snapTimer) clearTimeout(snapTimer);
		snapTimer = setTimeout(() => {
			targetIndex = clampTarget(Math.round(targetIndex));
			startAnimation();
		}, delayMs);
	}

	function stepBy(delta: number): void {
		if (count <= 1) return;
		if (snapTimer) clearTimeout(snapTimer);
		targetIndex = clampTarget(Math.round(targetIndex) + delta);
		startAnimation();
	}

	function wheelCapture(node: HTMLElement) {
		const onWheel = (event: WheelEvent) => {
			if (count <= 1) return;
			event.preventDefault();
			const raw = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
			// Normalize pixel/line wheel speeds smoothly
			const deltaPx = event.deltaMode === 1 ? raw * 28 : event.deltaMode === 2 ? raw * 320 : raw;
			wheelAccum += deltaPx;
			const step = wheelAccum / 240;
			if (Math.abs(step) >= 0.01) {
				targetIndex = clampTarget(targetIndex + step);
				wheelAccum = 0;
				startAnimation();
				scheduleSnap(140);
			}
		};
		node.addEventListener('wheel', onWheel, { passive: false });
		return {
			destroy() {
				node.removeEventListener('wheel', onWheel);
			}
		};
	}

	function handlePointerDown(event: PointerEvent): void {
		if (event.button !== 0 || count <= 1) return;
		isDragging = true;
		dragMoved = false;
		pointerCaptured = false;
		activePointerId = event.pointerId;
		dragStartX = event.clientX;
		dragStartTarget = targetIndex;
		if (snapTimer) clearTimeout(snapTimer);
	}

	function handlePointerMove(event: PointerEvent): void {
		if (!isDragging || event.pointerId !== activePointerId) return;
		const dx = event.clientX - dragStartX;
		if (!dragMoved && Math.abs(dx) > 6) {
			dragMoved = true;
			pointerCaptured = true;
			(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
		}
		if (!dragMoved) return;
		const spacing = Math.min(284, Math.max(210, stageWidth * 0.255));
		targetIndex = clampTarget(dragStartTarget - dx / spacing);
		startAnimation();
	}

	function handlePointerUp(event: PointerEvent): void {
		if (!isDragging || event.pointerId !== activePointerId) return;
		isDragging = false;
		activePointerId = null;
		if (pointerCaptured) {
			pointerCaptured = false;
			(event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId);
		}
		if (dragMoved) {
			targetIndex = clampTarget(Math.round(targetIndex));
			startAnimation();
			// Prevent trailing click right after a drag
			setTimeout(() => {
				dragMoved = false;
			}, 40);
		}
	}

	function handleCardClick(item: ShowrunnerContentItem, offset: number): void {
		if (dragMoved) return;
		if (Math.abs(offset) < 0.35) {
			onInspect(item);
			return;
		}
		if (snapTimer) clearTimeout(snapTimer);
		targetIndex = clampTarget(Math.round(visualIndex + offset));
		startAnimation();
	}

	function handleKeydown(event: KeyboardEvent): void {
		if (
			event.defaultPrevented ||
			event.metaKey ||
			event.ctrlKey ||
			event.altKey ||
			document.querySelector('dialog[open],[role="dialog"],[aria-modal="true"]') ||
			(event.target as HTMLElement)?.closest?.('input,textarea,select,[contenteditable]')
		) {
			return;
		}
		if (event.key === 'ArrowRight') {
			event.preventDefault();
			stepBy(1);
		} else if (event.key === 'ArrowLeft') {
			event.preventDefault();
			stepBy(-1);
		} else if (
			(event.key === 'Enter' || event.key === ' ') &&
			activeItem &&
			stageEl?.contains(document.activeElement)
		) {
			event.preventDefault();
			onInspect(activeItem);
		}
	}

	function formatDuration(seconds: number): string {
		if (!seconds || seconds <= 0) return '';
		const mins = Math.floor(seconds / 60);
		const secs = Math.floor(seconds % 60)
			.toString()
			.padStart(2, '0');
		return `${mins}:${secs}`;
	}

	function humanizeTag(raw: string): string {
		return raw
			.trim()
			.replace(/[_-]+/g, ' ')
			.replace(/\b\w/g, (ch) => ch.toUpperCase());
	}

	function pillLabel(item: ShowrunnerContentItem, dlJob?: ShowrunnerDownloadJob): string {
		if (dlJob?.status === 'downloading') {
			return dlJob.totalBytes ? `${dlJob.percent.toFixed(0)}%` : 'Downloading';
		}
		if (dlJob?.status === 'verifying') return 'Verifying';
		if (dlJob?.status === 'queued') return 'Queued';
		if (item.genre && item.genre.trim() && item.genre.toLowerCase() !== 'unknown') {
			return humanizeTag(item.genre);
		}
		if (item.tags && item.tags.length > 0) return humanizeTag(item.tags[0]);
		if (item.status === 'approved') return 'Approved';
		if (dlJob?.status === 'completed') return 'Ready';
		return 'Remote';
	}

	function thumbUrlFor(item: ShowrunnerContentItem, dlJob?: ShowrunnerDownloadJob): string | null {
		const localPath = dlJob?.localPath ?? item.sourceFilePath;
		if (!localPath) return null;
		if (failedThumbs[localPath]) return null;
		return `/api/local/intake/thumbnail?path=${encodeURIComponent(localPath)}&v=2`;
	}

	function cardStyle(offset: number): string {
		const spacingX = Math.min(286, Math.max(198, stageWidth * 0.255));
		const absD = Math.abs(offset);
		const x = offset * spacingX;
		// Top-of-clock arc curve: gentle dip at ±1 (+28px), deeper arc at ±2 (+112px)
		const y = offset * offset * 28;
		const rot = offset * 12;
		const scale = Math.max(0.84, 1.05 - absD * 0.08);
		const opacity = Math.max(0, Math.min(1, 1 - Math.max(0, absD - 1.15) * 0.6));
		const zIndex = Math.round(50 - absD * 10);
		return `transform: translate3d(calc(-50% + ${x.toFixed(1)}px), calc(-50% + ${y.toFixed(1)}px), 0) rotateZ(${rot.toFixed(2)}deg) scale(${scale.toFixed(3)}); opacity: ${opacity.toFixed(3)}; z-index: ${zIndex};`;
	}

	const visibleCards = $derived.by(() => {
		const list: Array<{
			item: ShowrunnerContentItem;
			index: number;
			offset: number;
			dlJob: ShowrunnerDownloadJob | undefined;
			key: string;
		}> = [];
		for (let i = 0; i < items.length; i += 1) {
			const offset = signedOffset(i, visualIndex, items.length, circular);
			if (Math.abs(offset) <= 2.65) {
				const item = items[i];
				list.push({
					item,
					index: i,
					offset,
					dlJob: downloadJobsByDid.get(item.contentDid),
					key: `${item.sourceId ?? ''}:${item.contentDid}:${i}`
				});
			}
		}
		return list;
	});

	onDestroy(() => {
		if (rafId !== null) cancelAnimationFrame(rafId);
		if (snapTimer) clearTimeout(snapTimer);
	});
</script>

<svelte:window onkeydown={handleKeydown} />

<div class="rolodex-shell">
	<div
		bind:this={stageEl}
		use:wheelCapture
		class="rolodex-stage"
		class:dragging={isDragging}
		role="region"
		aria-label="Submissions video deck. Scroll to rotate clockwise or counter-clockwise. Click center card to play."
		onpointerdown={handlePointerDown}
		onpointermove={handlePointerMove}
		onpointerup={handlePointerUp}
		onpointercancel={handlePointerUp}
	>
		<div class="stage-glow" aria-hidden="true"></div>

		{#each visibleCards as card (card.key)}
			{@const isCenter = Math.abs(card.offset) < 0.35}
			{@const thumbSrc = thumbUrlFor(card.item, card.dlJob)}
			{@const duration = formatDuration(card.item.durationSeconds)}
			{@const badgeText = pillLabel(card.item, card.dlJob)}
			{@const isVerified = card.dlJob?.status === 'completed' || Boolean(card.item.sourceFilePath)}
			<button
				type="button"
				class="rolodex-card"
				class:is-center={isCenter}
				class:is-side={!isCenter}
				style={cardStyle(card.offset)}
				aria-label={isCenter
					? `Play ${card.item.title} by ${card.item.creatorName}`
					: `Focus ${card.item.title} by ${card.item.creatorName}`}
				aria-current={isCenter ? 'true' : undefined}
				onclick={() => handleCardClick(card.item, card.offset)}
				onmouseenter={() => {
					if (isCenter) hoveredCenter = true;
				}}
				onmouseleave={() => {
					if (isCenter) hoveredCenter = false;
				}}
			>
				{#if thumbSrc}
					<img
						src={thumbSrc}
						alt={card.item.title}
						class="card-thumb"
						draggable="false"
						loading="eager"
						decoding="async"
						onerror={() => {
							const p = card.dlJob?.localPath ?? card.item.sourceFilePath;
							if (p) failedThumbs = { ...failedThumbs, [p]: true };
						}}
					/>
				{:else}
					<div class="card-placeholder" aria-hidden="true">
						<div class="placeholder-glyph">▶</div>
						<span class="placeholder-status">
							{card.dlJob?.status === 'downloading'
								? `Downloading ${card.dlJob.totalBytes ? `${card.dlJob.percent.toFixed(0)}%` : '…'}`
								: isVerified
									? 'Local video'
									: 'Remote video'}
						</span>
					</div>
				{/if}

				<div class="card-scrim" aria-hidden="true"></div>

				{#if isCenter}
					<div class="center-play-cue" class:visible={hoveredCenter} aria-hidden="true">
						<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
							<path
								d="M8 5.14v13.72a1 1 0 0 0 1.53.85l10.86-6.86a1 1 0 0 0 0-1.7L9.53 4.29A1 1 0 0 0 8 5.14Z"
							/>
						</svg>
					</div>
				{/if}

				<div class="card-top-row">
					{#if isVerified}
						<span class="local-dot" title="Verified on disk">
							<span class="dot-glow"></span>
							On disk
						</span>
					{:else if card.dlJob?.status === 'downloading'}
						<span class="local-dot syncing">Syncing</span>
					{:else}
						<span class="local-dot remote">Remote</span>
					{/if}
					{#if duration}
						<span class="duration-chip">{duration}</span>
					{/if}
				</div>

				<div class="card-footer">
					<div class="card-copy">
						<span class="card-title">{card.item.title}</span>
						<span class="card-sub">{card.item.creatorName}</span>
					</div>
					<span class="card-pill">{badgeText}</span>
				</div>
			</button>
		{/each}
	</div>

	{#if count > 0}
		<div class="rolodex-hud">
			<div class="hud-nav">
				<button
					type="button"
					class="hud-arrow"
					aria-label="Previous submission"
					disabled={count <= 1}
					onclick={() => stepBy(-1)}
				>
					‹
				</button>
				<span class="hud-counter">
					{String(activeIndex + 1).padStart(2, '0')}
					<span class="hud-counter-dim">/ {String(count).padStart(2, '0')}</span>
				</span>
				<button
					type="button"
					class="hud-arrow"
					aria-label="Next submission"
					disabled={count <= 1}
					onclick={() => stepBy(1)}
				>
					›
				</button>
			</div>

			<span class="hud-hint">Scroll over deck to rotate · Click center card to play</span>

			<div class="hud-quick-actions">
				{#if activeItem && connected && onDownloadItem && activeDownloadJob?.status !== 'completed' && activeDownloadJob?.status !== 'downloading' && activeDownloadJob?.status !== 'queued' && activeDownloadJob?.status !== 'verifying'}
					<button
						type="button"
						class="hud-btn"
						onclick={() => activeItem && onDownloadItem(activeItem)}
					>
						Download
					</button>
				{/if}
				{#if activeItem}
					<button
						type="button"
						class="hud-btn primary"
						onclick={() => activeItem && onInspect(activeItem)}
					>
						▶ Play
					</button>
				{/if}
			</div>
		</div>
	{/if}
</div>

<style>
	.rolodex-shell {
		display: flex;
		flex-direction: column;
		align-items: center;
		width: 100%;
		user-select: none;
	}

	.rolodex-stage {
		position: relative;
		width: 100%;
		height: clamp(420px, 56vh, 535px);
		overflow: hidden;
		perspective: 1200px;
		cursor: grab;
		touch-action: pan-y;
	}

	.rolodex-stage.dragging {
		cursor: grabbing;
	}

	.stage-glow {
		position: absolute;
		inset: 0;
		pointer-events: none;
		background: radial-gradient(
			ellipse 46% 58% at 50% 48%,
			var(--color-surface-tint-subtle) 0%,
			var(--color-accent-interactive-soft) 38%,
			transparent 74%
		);
	}

	.rolodex-card {
		position: absolute;
		top: 48%;
		left: 50%;
		width: clamp(232px, 23vw, 312px);
		aspect-ratio: 3 / 4;
		border-radius: var(--radius-2xl);
		overflow: hidden;
		padding: 0;
		border: 1px solid transparent;
		background: transparent;
		box-shadow: var(--shadow-dock);
		cursor: pointer;
		text-align: left;
		will-change: transform, opacity;
		outline: none;
		transition:
			box-shadow 220ms ease,
			filter 220ms ease;
	}

	.rolodex-card.is-center {
		border-color: transparent;
		box-shadow: var(--shadow-dock);
	}

	.rolodex-card.is-side {
		filter: brightness(0.84) saturate(0.92);
	}

	.rolodex-card.is-side:hover {
		filter: brightness(0.98) saturate(1.02);
		border-color: transparent;
	}

	.rolodex-card:focus {
		outline: none;
	}

	.rolodex-card:focus-visible {
		outline: none;
		box-shadow: var(--shadow-dock);
	}

	.card-thumb {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
		pointer-events: none;
		transition: transform 380ms cubic-bezier(0.16, 1, 0.3, 1);
	}

	.rolodex-card.is-center:hover .card-thumb {
		transform: scale(1.035);
	}

	.card-placeholder {
		position: absolute;
		inset: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 10px;
		background:
			radial-gradient(circle at 50% 35%, var(--color-accent-interactive-soft), transparent 62%),
			linear-gradient(160deg, var(--color-surface-card) 0%, var(--color-surface-sunken) 100%);
		color: var(--color-text-muted);
	}

	.placeholder-glyph {
		width: 48px;
		height: 48px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-glass-strong);
		background: var(--color-surface-tint-subtle);
		display: grid;
		place-items: center;
		font-size: 16px;
		padding-left: 3px;
	}

	.placeholder-status {
		font-size: 11px;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--color-text-muted);
	}

	.card-scrim {
		position: absolute;
		inset: 0;
		pointer-events: none;
		background: linear-gradient(
			to top,
			var(--color-overlay-scrim-strong) 0%,
			var(--color-overlay-scrim-soft) 34%,
			transparent 62%
		);
	}

	.center-play-cue {
		position: absolute;
		top: 50%;
		left: 50%;
		transform: translate(-50%, -50%) scale(0.92);
		width: 56px;
		height: 56px;
		border-radius: var(--radius-full);
		background: var(--color-surface-glass);
		border: 1px solid var(--color-border-glass-strong);
		backdrop-filter: blur(10px);
		color: var(--color-text-primary);
		display: grid;
		place-items: center;
		padding-left: 2px;
		opacity: 0;
		pointer-events: none;
		transition:
			opacity 200ms ease,
			transform 220ms cubic-bezier(0.16, 1, 0.3, 1);
	}

	.center-play-cue.visible {
		opacity: 1;
		transform: translate(-50%, -50%) scale(1);
	}

	.card-top-row {
		position: absolute;
		top: 12px;
		left: 12px;
		right: 12px;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		pointer-events: none;
	}

	.local-dot {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 3px 9px;
		border-radius: var(--radius-full);
		background: var(--color-surface-glass);
		backdrop-filter: blur(8px);
		border: 1px solid var(--color-border-glass);
		font-size: 10px;
		font-weight: 500;
		color: var(--color-text-secondary);
	}

	.dot-glow {
		width: 6px;
		height: 6px;
		border-radius: var(--radius-full);
		background: var(--color-status-ok);
		box-shadow: var(--shadow-sm);
	}

	.local-dot.syncing {
		color: var(--color-accent-interactive);
	}

	.local-dot.remote {
		color: var(--color-text-muted);
	}

	.duration-chip {
		padding: 3px 8px;
		border-radius: var(--radius-full);
		background: var(--color-surface-glass);
		backdrop-filter: blur(8px);
		border: 1px solid var(--color-border-glass);
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--color-text-secondary);
	}

	.card-footer {
		position: absolute;
		left: 14px;
		right: 14px;
		bottom: 14px;
		display: flex;
		align-items: flex-end;
		justify-content: space-between;
		gap: 10px;
		pointer-events: none;
	}

	.card-copy {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
		flex: 1;
	}

	.card-title {
		font-size: 15px;
		font-weight: 600;
		letter-spacing: -0.015em;
		color: var(--color-text-primary);
		line-height: 1.25;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		text-shadow: 0 1px 10px var(--color-overlay-scrim-strong);
	}

	.card-sub {
		font-size: 12px;
		color: var(--color-text-secondary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.card-pill {
		flex-shrink: 0;
		border-radius: var(--radius-full);
		background: var(--color-surface-glass);
		backdrop-filter: blur(8px);
		border: 1px solid var(--color-border-glass);
		padding: 4px 10px;
		font-size: 10px;
		font-weight: 500;
		color: var(--color-text-primary);
		max-width: 112px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.rolodex-hud {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-4);
		width: 100%;
		max-width: 960px;
		padding: 4px 8px 8px;
		flex-wrap: wrap;
	}

	.hud-nav {
		display: inline-flex;
		align-items: center;
		gap: 10px;
	}

	.hud-arrow {
		width: 30px;
		height: 30px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-strong);
		background: transparent;
		color: var(--color-text-secondary);
		font-size: 18px;
		line-height: 1;
		display: grid;
		place-items: center;
		cursor: pointer;
		transition:
			border-color 150ms ease,
			color 150ms ease,
			background 150ms ease;
	}

	.hud-arrow:hover:not(:disabled) {
		border-color: var(--color-border-glass-strong);
		color: var(--color-text-primary);
		background: var(--color-surface-tint-subtle);
	}

	.hud-arrow:disabled {
		opacity: 0.35;
		cursor: not-allowed;
	}

	.hud-counter {
		font-family: var(--font-mono);
		font-size: 12px;
		font-weight: 600;
		color: var(--color-text-primary);
		min-width: 58px;
		text-align: center;
	}

	.hud-counter-dim {
		color: var(--color-text-muted);
		font-weight: 400;
	}

	.hud-hint {
		font-size: 11px;
		color: var(--color-text-muted);
		letter-spacing: 0.01em;
	}

	.hud-quick-actions {
		display: inline-flex;
		align-items: center;
		gap: 8px;
	}

	.hud-btn {
		padding: 5px 12px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-strong);
		background: transparent;
		color: var(--color-text-secondary);
		font-size: 11px;
		font-weight: 600;
		cursor: pointer;
		transition:
			border-color 150ms ease,
			color 150ms ease,
			background 150ms ease;
	}

	.hud-btn:hover {
		color: var(--color-text-primary);
		border-color: var(--color-border-glass-strong);
		background: var(--color-surface-tint-subtle);
	}

	.hud-btn.primary {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}

	.hud-btn.primary:hover {
		filter: brightness(1.12);
	}
</style>
