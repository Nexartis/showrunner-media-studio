<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<!-- Copyright (c) 2026 Nexartis, LLC. All rights reserved. -->
<!--
  Horizontal scrolling timeline card strip for Show Compiler.
  - Cards sit directly beneath the video player and scale smoothly with timelineZoom.
  - Dedicated interactive Transition Card between every pair of adjacent cues.
  - Right-click any clip/bumper card to immediately open its full metadata card.
  - Ctrl/⌘ + wheel zooms; normal wheel scrolls horizontally.
-->
<script lang="ts">
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import {
		formatDuration,
		formatTimecode,
		humanCueRoleLabel,
		missingMetadataFields,
		type BroadcastTransitionTemplateId,
		type CatalogItem,
		type CompItemRef,
		type CorrectionsState
	} from '$lib/show-compiler/client';
	import {
		BROADCAST_TRANSITION_TEMPLATES,
		getTransitionTemplate
	} from '$lib/show-compiler/transition-templates';
	import { MAX_TIMELINE_ZOOM, MIN_TIMELINE_ZOOM } from '$lib/studio/workspace-preferences.svelte';

	interface MediaSegmentRef {
		startFrame: number;
		durationFrames?: number;
	}

	interface Props {
		items: readonly CompItemRef[];
		catalogById: Map<string, CatalogItem>;
		effectiveCatalogById: Map<string, CatalogItem>;
		corrections: CorrectionsState;
		segments: readonly MediaSegmentRef[];
		fps: number;
		defaultTransitionTemplate: BroadcastTransitionTemplateId;
		rationaleByClipId?: Record<string, string>;
		activeChapterIndex: number;
		auditionActive: boolean;
		playerCurrentTime: number;
		reviewOnly: boolean;
		zoom: number;
		showCueRationales: boolean;
		dragOverIndex: number | 'end' | null;
		onSelectCue: (index: number, autoPlay: boolean) => void;
		onOpenMetadata: (itemId: string) => void;
		onMoveCue: (index: number, delta: -1 | 1) => void;
		onRemoveCue: (index: number) => void;
		onCycleBumperRole: (index: number) => void;
		onSetBoundaryTransition: (index: number, templateId: BroadcastTransitionTemplateId | '') => void;
		onZoomChange: (nextZoom: number) => void;
		onDragStartCue: (index: number) => void;
		onDragOverTarget: (target: number | 'end' | null) => void;
		onDropOnTarget: (target: number | 'end') => void;
		onDragEnd: () => void;
		onOpenAddPicker: () => void;
	}

	let {
		items,
		catalogById,
		effectiveCatalogById,
		corrections,
		segments,
		fps,
		defaultTransitionTemplate,
		rationaleByClipId,
		activeChapterIndex,
		auditionActive,
		playerCurrentTime,
		reviewOnly,
		zoom,
		showCueRationales,
		dragOverIndex,
		onSelectCue,
		onOpenMetadata,
		onMoveCue,
		onRemoveCue,
		onCycleBumperRole,
		onSetBoundaryTransition,
		onZoomChange,
		onDragStartCue,
		onDragOverTarget,
		onDropOnTarget,
		onDragEnd,
		onOpenAddPicker
	}: Props = $props();

	let scrollerEl = $state<HTMLDivElement | null>(null);
	let draggingIdx = $state<number | null>(null);
	let isZooming = $state(false);
	let zoomIdleTimer: ReturnType<typeof setTimeout> | null = null;
	let panning = $state(false);
	let panStartX = 0;
	let panStartScroll = 0;
	let openTransitionPopover = $state<{ index: number; x: number; y: number } | null>(null);

	function cardWidthPx(item: CatalogItem | undefined, cue: CompItemRef): number {
		const dur = Math.max(12, item?.durationSeconds ?? (cue.kind === 'bumper' ? 18 : 195));
		const minW = Math.round(112 + 24 * zoom);
		const maxW = Math.round(280 + 180 * zoom);
		const scaled = Math.round(dur * 1.15 * zoom);
		return Math.max(minW, Math.min(maxW, scaled));
	}

	const transitionWidthPx = $derived(Math.round(70 + 26 * zoom));

	function startSecForIndex(index: number): number {
		const seg = segments[index];
		if (seg && fps > 0) return seg.startFrame / fps;
		let acc = 0;
		for (let i = 0; i < index; i++) {
			acc += catalogById.get(items[i]?.id ?? '')?.durationSeconds ?? 0;
		}
		return acc;
	}

	function isSameCreatorAsPrevious(index: number): boolean {
		if (index <= 0) return false;
		const cur = effectiveCatalogById.get(items[index]?.id ?? '');
		const prev = effectiveCatalogById.get(items[index - 1]?.id ?? '');
		if (!cur || !prev || cur.kind === 'bumper' || prev.kind === 'bumper') return false;
		const a = (cur.creatorName || cur.artist || '').trim().toLowerCase();
		const b = (prev.creatorName || prev.artist || '').trim().toLowerCase();
		return Boolean(a && b && a === b);
	}

	function handleWheel(event: WheelEvent): void {
		if (!scrollerEl) return;
		// Trackpad pinch (ctrlKey on macOS WebKit) or Ctrl/Cmd + mouse wheel -> smooth proportional zoom
		if (event.ctrlKey || event.metaKey) {
			event.preventDefault();
			const scaleFactor = event.deltaMode === 1 ? 0.08 : 0.0085;
			const step = Math.max(-0.14, Math.min(0.14, -event.deltaY * scaleFactor));
			if (Math.abs(step) < 0.002) return;
			const next = Math.min(MAX_TIMELINE_ZOOM, Math.max(MIN_TIMELINE_ZOOM, zoom + step));
			// Anchor zoom smoothly around the cursor's horizontal position in the strip
			const rect = scrollerEl.getBoundingClientRect();
			const cursorOffset = event.clientX - rect.left;
			const prevScrollWidth = scrollerEl.scrollWidth;
			const ratio =
				prevScrollWidth > 0 ? (scrollerEl.scrollLeft + cursorOffset) / prevScrollWidth : 0;
			isZooming = true;
			if (zoomIdleTimer) clearTimeout(zoomIdleTimer);
			zoomIdleTimer = setTimeout(() => {
				isZooming = false;
				zoomIdleTimer = null;
			}, 140);
			onZoomChange(next);
			requestAnimationFrame(() => {
				if (!scrollerEl) return;
				const nextScrollWidth = scrollerEl.scrollWidth;
				scrollerEl.scrollLeft = Math.max(0, ratio * nextScrollWidth - cursorOffset);
			});
			return;
		}
		// Never hijack native macOS two-finger horizontal trackpad inertia/momentum
		if (Math.abs(event.deltaX) > 0) return;
		// Pure vertical mouse wheel smoothly scrolls the horizontal strip
		if (Math.abs(event.deltaY) > 0 && scrollerEl.scrollWidth > scrollerEl.clientWidth) {
			event.preventDefault();
			const multiplier = event.deltaMode === 1 ? 28 : 1;
			scrollerEl.scrollLeft += event.deltaY * multiplier;
		}
	}

	function handleStripPointerDown(event: PointerEvent): void {
		if (event.button !== 0 || !scrollerEl) return;
		const el = event.target instanceof Element ? event.target : null;
		// Only drag-pan when grabbing empty track / ruler surface (never intercept cards or buttons)
		if (el?.closest('.strip-card, .transition-card, .strip-append-card, button')) return;
		panning = true;
		panStartX = event.clientX;
		panStartScroll = scrollerEl.scrollLeft;
		scrollerEl.setPointerCapture?.(event.pointerId);
	}

	function handleStripPointerMove(event: PointerEvent): void {
		if (!panning || !scrollerEl) return;
		scrollerEl.scrollLeft = panStartScroll - (event.clientX - panStartX);
	}

	function handleStripPointerUp(event: PointerEvent): void {
		if (!panning || !scrollerEl) return;
		panning = false;
		if (scrollerEl.hasPointerCapture?.(event.pointerId)) {
			scrollerEl.releasePointerCapture(event.pointerId);
		}
	}

	function openTransitionMenu(index: number, event: MouseEvent): void {
		event.preventDefault();
		event.stopPropagation();
		if (openTransitionPopover?.index === index) {
			openTransitionPopover = null;
			return;
		}
		const target = event.currentTarget as HTMLElement | null;
		const rect = target?.getBoundingClientRect();
		const popW = 264;
		const popH = 290;
		const rawX = rect ? rect.left + rect.width / 2 - popW / 2 : event.clientX;
		const x = Math.max(12, Math.min(window.innerWidth - popW - 12, rawX));
		const aboveY = rect ? rect.top - popH - 8 : event.clientY - popH - 8;
		const y = aboveY >= 12 ? aboveY : Math.min(window.innerHeight - popH - 12, (rect?.bottom ?? event.clientY) + 8);
		openTransitionPopover = { index, x, y };
	}

	// Keep the active playing card smoothly visible when stepping through cues
	$effect(() => {
		const idx = activeChapterIndex;
		if (auditionActive || idx < 0 || !scrollerEl) return;
		const activeEl = scrollerEl.querySelector<HTMLElement>(`[data-strip-cue-index="${idx}"]`);
		activeEl?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
	});

	// Dismiss transition popover on outside click or Escape
	$effect(() => {
		if (!openTransitionPopover || typeof document === 'undefined') return;
		const onDocDown = (ev: MouseEvent) => {
			const el = ev.target instanceof Element ? ev.target : null;
			if (el?.closest('.transition-popover, .transition-card')) return;
			openTransitionPopover = null;
		};
		const onKey = (ev: KeyboardEvent) => {
			if (ev.key === 'Escape') {
				ev.preventDefault();
				ev.stopPropagation();
				openTransitionPopover = null;
			}
		};
		document.addEventListener('mousedown', onDocDown);
		document.addEventListener('keydown', onKey, true);
		return () => {
			document.removeEventListener('mousedown', onDocDown);
			document.removeEventListener('keydown', onKey, true);
		};
	});

	const defaultTpl = $derived(getTransitionTemplate(defaultTransitionTemplate));
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	bind:this={scrollerEl}
	class="horizontal-cue-strip"
	class:zoom-compact={zoom < 0.8}
	class:zoom-detailed={zoom >= 1.35}
	class:zooming={isZooming}
	class:panning
	data-testid="compiler-horizontal-strip"
	data-oaei-target="compiler-running-order"
	onwheel={handleWheel}
	onpointerdown={handleStripPointerDown}
	onpointermove={handleStripPointerMove}
	onpointerup={handleStripPointerUp}
	onpointercancel={handleStripPointerUp}
>
	<div class="strip-track">
		{#each items as cue, index (`${cue.id}-${index}`)}
			{@const rawItem = catalogById.get(cue.id)}
			{@const item = effectiveCatalogById.get(cue.id) ?? rawItem}
			{@const corr = corrections.entries[cue.id]}
			{@const gaps = rawItem ? missingMetadataFields(rawItem, corr) : []}
			{@const isActive = activeChapterIndex === index && !auditionActive}
			{@const safety = (item?.safetyStatus ?? item?.safety ?? 'unknown').toLowerCase()}
			{@const repeatArtist = isSameCreatorAsPrevious(index)}
			{@const startSec = startSecForIndex(index)}
			{@const durSec = Math.max(1, item?.durationSeconds ?? 0)}
			{@const playPct = isActive && durSec > 0 ? Math.max(0, Math.min(100, (playerCurrentTime / durSec) * 100)) : 0}
			{@const widthPx = cardWidthPx(item, cue)}

			<!-- Clip / Bumper Card + Ruler Tick -->
			<div
				class="strip-slot"
				style:width={`${widthPx}px`}
				data-strip-cue-index={index}
			>
				<div class="slot-ruler-tick" class:active={isActive}>
					<span class="ruler-tc">{formatTimecode(startSec)}</span>
					<span class="ruler-line" aria-hidden="true"></span>
				</div>

				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
				<article
					class="strip-card"
					class:active={isActive}
					class:bumper={cue.kind === 'bumper'}
					class:is-dragging={draggingIdx === index}
					class:drag-over={dragOverIndex === index}
					draggable={!reviewOnly}
					ondragstart={() => {
						draggingIdx = index;
						onDragStartCue(index);
					}}
					ondragover={(e) => {
						e.preventDefault();
						onDragOverTarget(index);
					}}
					ondragleave={() => {
						if (dragOverIndex === index) onDragOverTarget(null);
					}}
					ondrop={(e) => {
						e.preventDefault();
						draggingIdx = null;
						onDropOnTarget(index);
					}}
					ondragend={() => {
						draggingIdx = null;
						onDragEnd();
					}}
					onclick={(e) => {
						const el = e.target instanceof Element ? e.target : null;
						if (el?.closest('.card-quick-actions, .role-pill')) return;
						onSelectCue(index, true);
					}}
					ondblclick={(e) => {
						const el = e.target instanceof Element ? e.target : null;
						if (el?.closest('.card-quick-actions, .role-pill')) return;
						e.preventDefault();
						e.stopPropagation();
						onOpenMetadata(cue.id);
					}}
					oncontextmenu={(e) => {
						e.preventDefault();
						e.stopPropagation();
						onOpenMetadata(cue.id);
					}}
				>
					<div class="card-top">
						<span class="card-index">#{index + 1}</span>
						{#if safety === 'clear' || safety === 'needs_review' || safety === 'blocked'}
							<span
								class="safety-dot"
								class:clear={safety === 'clear'}
								class:warn={safety === 'needs_review'}
								class:danger={safety === 'blocked'}
							></span>
						{/if}
						<span class="card-dur">{formatDuration(item?.durationSeconds)}</span>

						{#if !reviewOnly}
							<div class="card-quick-actions">
								<button
									type="button"
									class="card-mini-btn"
									disabled={index === 0}
									onclick={() => onMoveCue(index, -1)}
									aria-label="Move cue earlier"
								>
									<StudioIcon name="back" size={11} />
								</button>
								<button
									type="button"
									class="card-mini-btn"
									disabled={index === items.length - 1}
									onclick={() => onMoveCue(index, 1)}
									aria-label="Move cue later"
								>
									<StudioIcon name="forward" size={11} />
								</button>
								<button
									type="button"
									class="card-mini-btn danger"
									onclick={() => onRemoveCue(index)}
									aria-label="Remove cue"
								>
									<StudioIcon name="close" size={11} />
								</button>
							</div>
						{/if}
					</div>

					<div class="card-body">
						<strong class="card-title">
							{item?.title || item?.name || cue.id}
						</strong>
						<span class="card-artist">
							{item?.creatorName || item?.artist || (cue.kind === 'bumper' ? 'Station Bumper' : 'Unknown creator')}
							{#if zoom >= 1.25 && item?.genre} · {item.genre}{/if}
							{#if zoom >= 1.5 && item?.bpm} · {item.bpm} BPM{/if}
						</span>
						{#if (showCueRationales || zoom >= 1.75) && rationaleByClipId?.[cue.id]}
							<p class="card-rationale">
								{rationaleByClipId[cue.id]}
							</p>
						{/if}
					</div>

					<div class="card-foot">
						{#if cue.kind === 'bumper'}
							<button
								type="button"
								class="role-pill bumper"
								disabled={reviewOnly}
								onclick={() => onCycleBumperRole(index)}
							>
								{humanCueRoleLabel(cue.role) || 'Bumper'}
							</button>
						{:else if cue.role}
							<span class="role-pill">{humanCueRoleLabel(cue.role)}</span>
						{/if}
						{#if repeatArtist}
							<span class="gap-chip">Repeat</span>
						{/if}
						{#if gaps.length > 0}
							<span class="gap-chip">
								{gaps.length} gap{gaps.length === 1 ? '' : 's'}
							</span>
						{/if}
					</div>

					{#if isActive}
						<div class="card-playhead-track" aria-hidden="true">
							<div class="card-playhead-fill" style:width={`${playPct}%`}></div>
						</div>
					{/if}
				</article>
			</div>

			<!-- Dedicated Transition Card between Clip i and Clip i+1 -->
			{#if index < items.length - 1}
				{@const boundarySpec = cue.transitionToNext}
				{@const activeTplId = boundarySpec?.templateId ?? ''}
				{@const isCustom = Boolean(activeTplId && activeTplId !== defaultTransitionTemplate)}
				{@const resolvedTpl = getTransitionTemplate(activeTplId || defaultTransitionTemplate)}
				{@const isPopOpen = openTransitionPopover?.index === index}
				<div class="transition-slot" style:width={`${transitionWidthPx}px`}>
					<div class="slot-ruler-tick transition-tick" aria-hidden="true">
						<span class="ruler-line"></span>
					</div>
					<button
						type="button"
						class="transition-card"
						class:custom={isCustom}
						class:has-note={Boolean(boundarySpec?.rationale)}
						class:open={isPopOpen}
						aria-expanded={isPopOpen}
						aria-haspopup="menu"
						data-testid={`strip-transition-${index}`}
						title={boundarySpec?.rationale
							? `${resolvedTpl.label}: ${boundarySpec.rationale} (Click to change)`
							: `${resolvedTpl.label} — ${resolvedTpl.description} (Click to change transition)`}
						onclick={(e) => openTransitionMenu(index, e)}
						oncontextmenu={(e) => openTransitionMenu(index, e)}
					>
						<span class="tr-glyph" aria-hidden="true">⇄</span>
						<span class="tr-badge">{resolvedTpl.shortBadge}</span>
						{#if zoom >= 0.9}
							<span class="tr-label">{isCustom ? resolvedTpl.label : 'Default'}</span>
						{/if}
						{#if boundarySpec?.rationale}
							<span class="tr-note-dot" aria-hidden="true"></span>
						{/if}
					</button>
				</div>
			{/if}
		{/each}

		<!-- Append / Drop Card at End of Strip -->
		{#if !reviewOnly}
			<div class="strip-slot append-slot">
				<div class="slot-ruler-tick" aria-hidden="true">
					<span class="ruler-line"></span>
				</div>
				<button
					type="button"
					class="strip-append-card"
					class:drag-over={dragOverIndex === 'end'}
					onclick={onOpenAddPicker}
					ondragover={(e) => {
						e.preventDefault();
						onDragOverTarget('end');
					}}
					ondragleave={() => {
						if (dragOverIndex === 'end') onDragOverTarget(null);
					}}
					ondrop={(e) => {
						e.preventDefault();
						onDropOnTarget('end');
					}}
					title="Click to add a cue or drag media from the library here"
				>
					<StudioIcon name="plus" size={16} />
					<span>Add cue</span>
				</button>
			</div>
		{/if}
	</div>
</div>

<!-- Fixed-position Transition Selector Popover (never clipped by horizontal scroll) -->
{#if openTransitionPopover}
	{@const popIdx = openTransitionPopover.index}
	{@const popCue = items[popIdx]}
	{@const popSpec = popCue?.transitionToNext}
	{@const popActiveId = popSpec?.templateId ?? ''}
	<div
		class="transition-popover"
		role="menu"
		aria-label={`Select transition after cue ${popIdx + 1}`}
		style:left={`${openTransitionPopover.x}px`}
		style:top={`${openTransitionPopover.y}px`}
	>
		<div class="tr-pop-head">
			<span>Transition · #{popIdx + 1} → #{popIdx + 2}</span>
			<button
				type="button"
				class="tr-pop-close"
				aria-label="Close transition selector"
				onclick={() => (openTransitionPopover = null)}
			>
				<StudioIcon name="close" size={12} />
			</button>
		</div>
		{#if popSpec?.rationale}
			<p class="tr-pop-rationale">{popSpec.rationale}</p>
		{/if}
		<div class="tr-pop-list">
			<button
				type="button"
				class="tr-pop-opt"
				class:selected={popActiveId === ''}
				role="menuitemradio"
				aria-checked={popActiveId === ''}
				disabled={reviewOnly}
				onclick={() => {
					onSetBoundaryTransition(popIdx, '');
					openTransitionPopover = null;
				}}
			>
				<span class="tr-opt-main">
					<strong>Show Default ({defaultTpl.shortBadge})</strong>
					<small>{defaultTpl.label}</small>
				</span>
			</button>
			{#each BROADCAST_TRANSITION_TEMPLATES as tpl (tpl.id)}
				<button
					type="button"
					class="tr-pop-opt"
					class:selected={popActiveId === tpl.id}
					role="menuitemradio"
					aria-checked={popActiveId === tpl.id}
					disabled={reviewOnly}
					onclick={() => {
						onSetBoundaryTransition(popIdx, tpl.id);
						openTransitionPopover = null;
					}}
				>
					<span class="tr-opt-main">
						<strong>{tpl.label}</strong>
						<small>{tpl.description}</small>
					</span>
					<span class="tr-opt-badge">{tpl.shortBadge}</span>
				</button>
			{/each}
		</div>
	</div>
{/if}

<style>
	.horizontal-cue-strip {
		flex: 1 1 auto;
		min-height: 152px;
		overflow-x: auto;
		overflow-y: hidden;
		overscroll-behavior-x: contain;
		touch-action: pan-x;
		-webkit-overflow-scrolling: touch;
		padding: 0.25rem 0.25rem 0.65rem;
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		display: flex;
		align-items: stretch;
		cursor: grab;
	}

	.horizontal-cue-strip.panning {
		cursor: grabbing;
		user-select: none;
	}

	.strip-track {
		display: flex;
		align-items: stretch;
		gap: 0.35rem;
		min-height: 100%;
		padding: 0 0.25rem;
	}

	.strip-slot,
	.transition-slot {
		display: flex;
		flex-direction: column;
		flex-shrink: 0;
		gap: 0.3rem;
		transition: width var(--duration-fast) var(--ease-standard);
	}

	.horizontal-cue-strip.zooming .strip-slot,
	.horizontal-cue-strip.zooming .transition-slot {
		transition: none;
	}

	.append-slot {
		width: 112px;
	}

	/* ── Synced Timecode Ruler ────────────────────────────────────────────── */
	.slot-ruler-tick {
		display: flex;
		align-items: center;
		gap: 0.3rem;
		height: 18px;
		padding-left: 2px;
		color: var(--color-text-faint);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		font-variant-numeric: tabular-nums;
		user-select: none;
	}

	.slot-ruler-tick.active {
		color: var(--color-accent-interactive);
	}

	.ruler-tc {
		white-space: nowrap;
		flex-shrink: 0;
	}

	.ruler-line {
		flex: 1;
		height: 1px;
		background: var(--color-border-subtle);
	}

	.slot-ruler-tick.active .ruler-line {
		background: var(--color-accent-interactive-border);
	}

	/* ── Clip / Bumper Card ───────────────────────────────────────────────── */
	.strip-card {
		position: relative;
		flex: 1;
		min-height: 116px;
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		gap: 0.35rem;
		padding: 0.55rem 0.65rem 0.6rem;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		border-top: 2px solid var(--color-border-strong);
		background: var(--color-surface-card);
		color: var(--color-text-primary);
		cursor: pointer;
		overflow: hidden;
		transition:
			background-color var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			box-shadow var(--duration-fast) var(--ease-standard),
			opacity var(--duration-fast) var(--ease-standard);
	}

	.strip-card:hover {
		background: var(--color-surface-raised);
		border-color: var(--color-border-strong);
	}

	.strip-card.bumper {
		border-top-color: var(--color-brand-primary);
		background: var(--color-surface-tint-violet-subtle);
	}

	.strip-card.active {
		border-color: var(--color-accent-interactive-border);
		border-top-color: var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
		box-shadow: var(--shadow-glow-interactive);
	}

	.strip-card.is-dragging {
		opacity: 0.45;
	}

	.strip-card.drag-over {
		border-left: 3px solid var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
	}

	.card-top {
		position: relative;
		display: flex;
		align-items: center;
		gap: 0.35rem;
		min-height: 20px;
	}

	.card-index {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		color: var(--color-text-muted);
		font-variant-numeric: tabular-nums;
	}

	.strip-card.active .card-index {
		color: var(--color-accent-interactive);
	}

	.safety-dot {
		width: 6px;
		height: 6px;
		border-radius: var(--radius-full);
		flex-shrink: 0;
	}

	.safety-dot.clear {
		background: var(--color-status-ok);
	}

	.safety-dot.warn {
		background: var(--color-status-warn);
	}

	.safety-dot.danger {
		background: var(--color-status-danger);
	}

	.card-dur {
		margin-left: auto;
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		font-variant-numeric: tabular-nums;
		transition: opacity var(--duration-fast) var(--ease-standard);
	}

	.card-quick-actions {
		position: absolute;
		right: 0;
		top: 50%;
		transform: translateY(-50%);
		display: inline-flex;
		align-items: center;
		gap: 2px;
		padding: 1px 3px;
		border-radius: var(--radius-sm);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-strong);
		opacity: 0;
		pointer-events: none;
		transition: opacity var(--duration-fast) var(--ease-standard);
	}

	.strip-card:hover .card-quick-actions,
	.strip-card:focus-within .card-quick-actions {
		opacity: 1;
		pointer-events: auto;
	}

	.strip-card:hover .card-dur,
	.strip-card:focus-within .card-dur {
		opacity: 0;
	}

	.card-mini-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 20px;
		height: 20px;
		padding: 0;
		border: none;
		border-radius: var(--radius-sm);
		background: transparent;
		color: var(--color-text-muted);
		cursor: pointer;
	}

	.card-mini-btn:hover:not(:disabled) {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.card-mini-btn.danger:hover:not(:disabled) {
		color: var(--color-status-danger);
		background: var(--color-status-danger-soft);
	}

	.card-mini-btn:disabled {
		opacity: 0.35;
		cursor: not-allowed;
	}

	.card-body {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		min-width: 0;
		flex: 1;
	}

	.card-title {
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		color: var(--color-text-primary);
		line-height: 1.3;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
	}

	.horizontal-cue-strip.zoom-compact .card-title {
		-webkit-line-clamp: 1;
		line-clamp: 1;
	}

	.card-artist {
		font-size: var(--text-caption);
		color: var(--color-text-muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.card-rationale {
		margin: 0.15rem 0 0;
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
		line-height: 1.35;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
	}

	.card-foot {
		display: flex;
		align-items: center;
		gap: 0.3rem;
		flex-wrap: nowrap;
		overflow: hidden;
		min-height: 20px;
	}

	.role-pill {
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		padding: 1px 6px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
		white-space: nowrap;
		flex-shrink: 0;
	}

	.role-pill.bumper {
		border-color: var(--color-border-tint-violet);
		background: var(--color-surface-tint-violet);
		color: var(--color-brand-accent);
		cursor: pointer;
	}

	.gap-chip {
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		padding: 1px 6px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
		white-space: nowrap;
		flex-shrink: 0;
	}

	.card-playhead-track {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		height: 3px;
		background: var(--color-border-subtle);
	}

	.card-playhead-fill {
		height: 100%;
		background: var(--color-accent-interactive);
	}

	/* ── Dedicated Transition Card ────────────────────────────────────────── */
	.transition-card {
		position: relative;
		flex: 1;
		min-height: 116px;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 0.25rem;
		padding: 0.45rem 0.35rem;
		border-radius: var(--radius-md);
		border: 1px dashed var(--color-border-strong);
		background: var(--color-surface-inset);
		color: var(--color-text-muted);
		cursor: pointer;
		text-align: center;
		transition:
			background-color var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard);
	}

	.transition-card:hover,
	.transition-card.open {
		border-style: solid;
		border-color: var(--color-accent-interactive-border);
		background: var(--color-surface-card);
		color: var(--color-text-primary);
	}

	.transition-card.custom {
		border-style: solid;
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}

	.tr-glyph {
		font-size: var(--text-sm);
		line-height: 1;
		opacity: 0.8;
	}

	.tr-badge {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		padding: 2px 5px;
		border-radius: var(--radius-sm);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-primary);
		white-space: nowrap;
	}

	.transition-card.custom .tr-badge {
		background: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
	}

	.tr-label {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.tr-note-dot {
		position: absolute;
		top: 6px;
		right: 6px;
		width: 6px;
		height: 6px;
		border-radius: var(--radius-full);
		background: var(--color-brand-accent);
	}

	/* ── Append Card ──────────────────────────────────────────────────────── */
	.strip-append-card {
		flex: 1;
		min-height: 116px;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 0.35rem;
		border-radius: var(--radius-md);
		border: 1px dashed var(--color-border-strong);
		background: transparent;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		cursor: pointer;
		transition:
			border-color var(--duration-fast) var(--ease-standard),
			background-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard);
	}

	.strip-append-card:hover,
	.strip-append-card.drag-over {
		border-color: var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}

	/* ── Fixed Transition Picker Popover ──────────────────────────────────── */
	.transition-popover {
		position: fixed;
		z-index: var(--z-popover);
		width: 264px;
		max-height: 310px;
		display: flex;
		flex-direction: column;
		border-radius: var(--radius-xl);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-glass-strong);
		backdrop-filter: blur(20px);
		-webkit-backdrop-filter: blur(20px);
		box-shadow: var(--shadow-dock);
		overflow: hidden;
	}

	.tr-pop-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		border-bottom: 1px solid var(--color-border-subtle);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
		color: var(--color-text-muted);
	}

	.tr-pop-close {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 22px;
		height: 22px;
		border: none;
		border-radius: var(--radius-sm);
		background: transparent;
		color: var(--color-text-muted);
		cursor: pointer;
	}

	.tr-pop-close:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.tr-pop-rationale {
		margin: 0;
		padding: var(--space-2) var(--space-3);
		border-bottom: 1px solid var(--color-border-subtle);
		background: var(--color-surface-tint-violet-subtle);
		color: var(--color-text-secondary);
		font-size: var(--text-caption);
		line-height: 1.4;
	}

	.tr-pop-list {
		overflow-y: auto;
		padding: var(--space-1);
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.tr-pop-opt {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		width: 100%;
		padding: 6px 8px;
		border-radius: var(--radius-md);
		border: 1px solid transparent;
		background: transparent;
		color: var(--color-text-secondary);
		text-align: left;
		cursor: pointer;
	}

	.tr-pop-opt:hover:not(:disabled) {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.tr-pop-opt.selected {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}

	.tr-opt-main {
		display: flex;
		flex-direction: column;
		gap: 1px;
		min-width: 0;
	}

	.tr-opt-main strong {
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
	}

	.tr-opt-main small {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		line-height: 1.3;
	}

	.tr-opt-badge {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		padding: 1px 5px;
		border-radius: var(--radius-sm);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-muted);
		flex-shrink: 0;
	}
</style>
