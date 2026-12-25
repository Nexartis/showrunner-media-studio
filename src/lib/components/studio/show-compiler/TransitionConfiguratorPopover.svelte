<!-- SPDX-License-Identifier: MIT -->
<!-- Copyright (c) 2026 Nexartis, LLC. All rights reserved. -->
<!--
  Actionable Transition & Effects Configurator Pop-Up for Show Compiler.
  Surfaces the full in-app FFmpeg transition & effects library:
  - 7 Broadcast Pacing Templates + 6 1-click Pro Effect Combos
  - 27 FFmpeg xfade Visual Transitions across Dissolves, Wipes, Slides, Iris & FX
  - Dip color (Black / White Flash), Edge Polish FX (Blur / Mono / Vignette),
    granular timing sliders (Fade Out / Hold Frame / Pause / Fade In), and Audio Fade Curves
  - Live animated visual preview + Apply to All + zero-Save-button instant auto-save.
-->
<script lang="ts">
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import {
		AUDIO_FADE_CURVE_OPTIONS,
		BROADCAST_TRANSITION_TEMPLATES,
		CURATED_TRANSITION_COMBOS,
		EDGE_EFFECT_OPTIONS,
		VISUAL_TRANSITION_EFFECTS,
		formatTransitionGlyph,
		formatTransitionSummaryBadge,
		getTransitionTemplate,
		getVisualTransitionEffect,
		isCustomTransitionSpec,
		resolveBoundaryTransition,
		type AudioFadeCurve,
		type BroadcastTransitionTemplateId,
		type CueTransitionSpec,
		type TransitionDipColor,
		type TransitionEdgeEffect,
		type VisualTransitionCategory,
		type VisualTransitionEffectId
	} from '$lib/show-compiler/transition-templates';

	interface Props {
		boundaryIndex: number;
		fromTitle: string;
		toTitle: string;
		spec: CueTransitionSpec | undefined;
		defaultTemplateId: BroadcastTransitionTemplateId;
		totalBoundaries: number;
		x: number;
		y: number;
		reviewOnly: boolean;
		onUpdateSpec: (spec: CueTransitionSpec | null) => void;
		onApplyToAll?: (spec: CueTransitionSpec | null) => void;
		onClose: () => void;
	}

	let {
		boundaryIndex,
		fromTitle,
		toTitle,
		spec,
		defaultTemplateId,
		totalBoundaries,
		x,
		y,
		reviewOnly,
		onUpdateSpec,
		onApplyToAll,
		onClose
	}: Props = $props();

	type PopTab = 'presets' | 'effects' | 'timing';
	type EffectFilter = 'all' | VisualTransitionCategory;

	let activeTab = $state<PopTab>('presets');
	let effectFilter = $state<EffectFilter>('all');
	let previewNonce = $state(0);
	let appliedAllNotice = $state(false);
	let appliedAllTimer: ReturnType<typeof setTimeout> | null = null;

	const defaultTpl = $derived(getTransitionTemplate(defaultTemplateId));
	const resolved = $derived(resolveBoundaryTransition(spec, 30, defaultTemplateId));
	const isCustom = $derived(isCustomTransitionSpec(spec, defaultTemplateId));
	const activeVisualMeta = $derived(getVisualTransitionEffect(resolved.visualEffect));
	const summaryBadge = $derived(formatTransitionSummaryBadge(resolved));
	const summaryGlyph = $derived(formatTransitionGlyph(resolved));

	const filteredEffects = $derived(
		effectFilter === 'all'
			? VISUAL_TRANSITION_EFFECTS
			: VISUAL_TRANSITION_EFFECTS.filter((fx) => fx.category === effectFilter)
	);

	// Auto-select the Effects tab if opening a boundary that already has a visual xfade effect
	let initializedForBoundary = $state<number | null>(null);
	$effect(() => {
		if (initializedForBoundary !== boundaryIndex) {
			initializedForBoundary = boundaryIndex;
			if (spec?.visualEffect && spec.visualEffect !== 'none') {
				activeTab = 'effects';
			} else {
				activeTab = 'presets';
			}
			previewNonce += 1;
		}
	});

	function replayPreview(): void {
		previewNonce += 1;
	}

	function buildMergedSpec(patch: Partial<CueTransitionSpec>): CueTransitionSpec {
		const baseTemplateId = patch.templateId ?? spec?.templateId ?? defaultTemplateId;
		const baseTpl = getTransitionTemplate(baseTemplateId);
		const nextVisualEffect: VisualTransitionEffectId =
			patch.visualEffect !== undefined ? patch.visualEffect : resolved.visualEffect;
		const nextVisualMeta = getVisualTransitionEffect(nextVisualEffect);
		const nextEffectDuration =
			nextVisualEffect !== 'none'
				? (patch.effectDurationSeconds ??
					(spec?.visualEffect === nextVisualEffect ? spec?.effectDurationSeconds : undefined) ??
					nextVisualMeta?.defaultDurationSeconds ??
					0.75)
				: undefined;
		const nextDipColor = patch.dipColor ?? resolved.dipColor;
		const nextEdgeEffect = patch.edgeEffect ?? resolved.edgeEffect;
		return {
			templateId: baseTemplateId,
			fadeOutSeconds: patch.fadeOutSeconds ?? (patch.templateId ? baseTpl.fadeOutSeconds : resolved.fadeOutSeconds),
			holdLastFrameSeconds:
				patch.holdLastFrameSeconds ??
				(patch.templateId ? baseTpl.holdLastFrameSeconds : resolved.holdLastFrameSeconds),
			pauseSeconds: patch.pauseSeconds ?? (patch.templateId ? baseTpl.pauseSeconds : resolved.pauseSeconds),
			fadeInSeconds: patch.fadeInSeconds ?? (patch.templateId ? baseTpl.fadeInSeconds : resolved.fadeInSeconds),
			audioCurve: patch.audioCurve ?? (patch.templateId ? baseTpl.audioCurve : resolved.audioCurve),
			...(nextVisualEffect !== 'none' ? { visualEffect: nextVisualEffect } : {}),
			...(nextVisualEffect !== 'none' && nextEffectDuration !== undefined
				? { effectDurationSeconds: Math.max(0.2, Math.min(3, Math.round(nextEffectDuration * 100) / 100)) }
				: {}),
			...(nextDipColor !== 'black' ? { dipColor: nextDipColor } : {}),
			...(nextEdgeEffect !== 'none' ? { edgeEffect: nextEdgeEffect } : {}),
			...(spec?.rationale && !patch.templateId && patch.visualEffect === undefined
				? { rationale: spec.rationale }
				: {}),
			source: 'operator'
		};
	}

	function emitSpec(next: CueTransitionSpec | null): void {
		if (reviewOnly) return;
		onUpdateSpec(next);
		replayPreview();
	}

	function selectTemplate(templateId: BroadcastTransitionTemplateId): void {
		const tpl = getTransitionTemplate(templateId);
		emitSpec({
			templateId: tpl.id,
			fadeOutSeconds: tpl.fadeOutSeconds,
			holdLastFrameSeconds: tpl.holdLastFrameSeconds,
			pauseSeconds: tpl.pauseSeconds,
			fadeInSeconds: tpl.fadeInSeconds,
			audioCurve: tpl.audioCurve,
			source: 'operator'
		});
	}

	function selectCombo(comboSpec: CueTransitionSpec): void {
		emitSpec({ ...comboSpec, source: 'operator' });
	}

	function selectVisualEffect(effectId: VisualTransitionEffectId): void {
		if (effectId === 'none') {
			emitSpec(buildMergedSpec({ visualEffect: 'none', effectDurationSeconds: undefined }));
			return;
		}
		const meta = getVisualTransitionEffect(effectId);
		const dur =
			resolved.visualEffect !== 'none' && resolved.effectDurationSeconds >= 0.2
				? resolved.effectDurationSeconds
				: (meta?.defaultDurationSeconds ?? 0.75);
		emitSpec(buildMergedSpec({ visualEffect: effectId, effectDurationSeconds: dur }));
	}

	function setEffectDuration(seconds: number): void {
		const clamped = Math.max(0.2, Math.min(3, Math.round(seconds * 100) / 100));
		const fx = resolved.visualEffect !== 'none' ? resolved.visualEffect : 'fade';
		emitSpec(buildMergedSpec({ visualEffect: fx, effectDurationSeconds: clamped }));
	}

	function setDipColor(color: TransitionDipColor): void {
		emitSpec(buildMergedSpec({ dipColor: color }));
	}

	function setEdgeEffect(effect: TransitionEdgeEffect): void {
		emitSpec(buildMergedSpec({ edgeEffect: effect }));
	}

	function setAudioCurve(curve: AudioFadeCurve): void {
		emitSpec(buildMergedSpec({ audioCurve: curve }));
	}

	function setTimingField(
		field: 'fadeOutSeconds' | 'holdLastFrameSeconds' | 'pauseSeconds' | 'fadeInSeconds',
		value: number
	): void {
		const rounded = Math.max(0, Math.round(value * 100) / 100);
		// Adjusting dip timing switches visualEffect off so timing controls take effect directly
		emitSpec(buildMergedSpec({ visualEffect: 'none', [field]: rounded }));
	}

	function handleApplyAll(): void {
		if (reviewOnly || !onApplyToAll) return;
		onApplyToAll(spec ? { ...spec, source: 'operator' } : null);
		appliedAllNotice = true;
		if (appliedAllTimer) clearTimeout(appliedAllTimer);
		appliedAllTimer = setTimeout(() => {
			appliedAllNotice = false;
			appliedAllTimer = null;
		}, 1800);
	}

	// Map active transition to CSS preview animation class & realistic duration
	const previewMode = $derived.by(() => {
		const fx = resolved.visualEffect;
		if (fx !== 'none') {
			if (fx === 'fade' || fx === 'dissolve' || fx === 'distance') return 'anim-crossfade';
			if (fx === 'fadeblack') return 'anim-dip-black';
			if (fx === 'fadewhite') return 'anim-dip-white';
			if (fx === 'hblur') return 'anim-blur';
			if (fx === 'wipeleft' || fx === 'smoothleft') return 'anim-wipe-left';
			if (fx === 'wiperight' || fx === 'smoothright') return 'anim-wipe-right';
			if (fx === 'wipeup' || fx === 'smoothup') return 'anim-wipe-up';
			if (fx === 'wipedown' || fx === 'smoothdown') return 'anim-wipe-down';
			if (fx === 'slideleft') return 'anim-slide-left';
			if (fx === 'slideright') return 'anim-slide-right';
			if (fx === 'slideup') return 'anim-slide-up';
			if (fx === 'slidedown') return 'anim-slide-down';
			if (fx === 'circleopen' || fx === 'circlecrop') return 'anim-iris-open';
			if (fx === 'circleclose' || fx === 'rectcrop') return 'anim-iris-close';
			if (fx === 'horzopen' || fx === 'horzclose') return 'anim-doors-h';
			if (fx === 'vertopen' || fx === 'vertclose') return 'anim-doors-v';
			if (fx === 'radial') return 'anim-radial';
			if (fx === 'pixelize') return 'anim-pixelize';
			return 'anim-crossfade';
		}
		if (resolved.fadeOutSeconds === 0 && resolved.pauseSeconds === 0 && resolved.fadeInSeconds === 0) {
			return 'anim-hard-cut';
		}
		if (resolved.dipColor === 'white') return 'anim-dip-white';
		if (resolved.edgeEffect === 'blur') return 'anim-blur';
		return 'anim-dip-black';
	});

	const previewDurationMs = $derived.by(() => {
		if (resolved.visualEffect !== 'none') {
			return Math.max(450, Math.min(2600, Math.round(resolved.effectDurationSeconds * 1150)));
		}
		const totalSec =
			resolved.fadeOutSeconds +
			resolved.holdLastFrameSeconds * 0.5 +
			resolved.pauseSeconds * 0.5 +
			resolved.fadeInSeconds;
		return Math.max(320, Math.min(2800, Math.round(totalSec * 900)));
	});

	const clampedStyle = $derived.by(() => {
		if (typeof window === 'undefined') return `left:${x}px;top:${y}px;`;
		const popW = 376;
		const popH = Math.min(560, window.innerHeight - 24);
		const left = Math.max(12, Math.min(window.innerWidth - popW - 12, x));
		const top = Math.max(12, Math.min(window.innerHeight - popH - 12, y));
		return `left:${left}px;top:${top}px;`;
	});
</script>

<div
	class="transition-popover"
	role="dialog"
	aria-label={`Configure transition between cue ${boundaryIndex + 1} and cue ${boundaryIndex + 2}`}
	data-testid="transition-configurator-popover"
	style={clampedStyle}
>
	<!-- Header -->
	<div class="tr-pop-head">
		<div class="tr-head-left">
			<span class="tr-head-eyebrow">Transition · #{boundaryIndex + 1} → #{boundaryIndex + 2}</span>
			<div class="tr-head-clips" title={`${fromTitle} → ${toTitle}`}>
				<span class="clip-name">{fromTitle}</span>
				<span class="clip-arrow" aria-hidden="true">→</span>
				<span class="clip-name">{toTitle}</span>
			</div>
		</div>
		<button
			type="button"
			class="tr-pop-close"
			aria-label="Close transition configurator"
			onclick={onClose}
		>
			<StudioIcon name="close" size={13} />
		</button>
	</div>

	<!-- Live Animated Motion Preview Strip -->
	<div class="tr-preview-bar">
		{#key previewNonce}
			<button
				type="button"
				class="tr-preview-stage {previewMode}"
				style:--preview-dur={`${previewDurationMs}ms`}
				onclick={replayPreview}
				title="Click to replay transition preview"
			>
				<span class="stage-clip stage-a">A</span>
				<span class="stage-clip stage-b">B</span>
				<span class="stage-flash" aria-hidden="true"></span>
			</button>
		{/key}
		<div class="tr-preview-meta">
			<div class="tr-preview-title">
				<span class="tr-preview-glyph" aria-hidden="true">{summaryGlyph}</span>
				<strong>{activeVisualMeta ? activeVisualMeta.label : resolved.label}</strong>
			</div>
			<span class="tr-preview-badge">{summaryBadge}</span>
		</div>
		<button
			type="button"
			class="tr-replay-btn"
			onclick={replayPreview}
			title="Replay preview"
			aria-label="Replay transition preview"
		>
			<StudioIcon name="play" size={11} />
		</button>
	</div>

	{#if spec?.rationale}
		<p class="tr-pop-rationale">{spec.rationale}</p>
	{/if}

	<!-- Mode Tabs -->
	<div class="tr-tabs" role="tablist" aria-label="Transition configuration sections">
		<button
			type="button"
			role="tab"
			class="tr-tab"
			class:active={activeTab === 'presets'}
			aria-selected={activeTab === 'presets'}
			data-testid="tr-tab-presets"
			onclick={() => (activeTab = 'presets')}
		>
			Presets
		</button>
		<button
			type="button"
			role="tab"
			class="tr-tab"
			class:active={activeTab === 'effects'}
			aria-selected={activeTab === 'effects'}
			data-testid="tr-tab-effects"
			onclick={() => (activeTab = 'effects')}
		>
			Effects <span class="tab-count">{VISUAL_TRANSITION_EFFECTS.length}</span>
		</button>
		<button
			type="button"
			role="tab"
			class="tr-tab"
			class:active={activeTab === 'timing'}
			aria-selected={activeTab === 'timing'}
			data-testid="tr-tab-timing"
			onclick={() => (activeTab = 'timing')}
		>
			Timing &amp; Audio
		</button>
	</div>

	<!-- Tab Content -->
	<div class="tr-pop-body">
		{#if activeTab === 'presets'}
			<!-- Show Default -->
			<button
				type="button"
				class="tr-default-row"
				class:selected={!isCustom}
				disabled={reviewOnly}
				data-testid="tr-opt-default"
				onclick={() => emitSpec(null)}
			>
				<span class="tr-opt-main">
					<strong>Show Default</strong>
					<small>{defaultTpl.label} · {defaultTpl.shortBadge}</small>
				</span>
				{#if !isCustom}
					<span class="tr-active-pill">Active</span>
				{/if}
			</button>

			<!-- Quick 1-Click Visual Effect Combos -->
			<div class="tr-section-head">
				<span>Quick Visual Transitions</span>
				<button
					type="button"
					class="tr-link-btn"
					onclick={() => (activeTab = 'effects')}
				>
					All {VISUAL_TRANSITION_EFFECTS.length} →
				</button>
			</div>
			<div class="tr-combo-grid">
				{#each CURATED_TRANSITION_COMBOS as combo (combo.id)}
					{@const comboActive =
						(combo.spec.visualEffect && combo.spec.visualEffect === resolved.visualEffect) ||
						(!combo.spec.visualEffect &&
							resolved.visualEffect === 'none' &&
							combo.spec.edgeEffect &&
							combo.spec.edgeEffect === resolved.edgeEffect &&
							combo.spec.templateId === resolved.templateId)}
					<button
						type="button"
						class="tr-combo-tile"
						class:selected={comboActive}
						disabled={reviewOnly}
						data-testid={`tr-combo-${combo.id}`}
						onclick={() => selectCombo(combo.spec)}
					>
						<span class="combo-glyph" aria-hidden="true">{combo.glyph}</span>
						<span class="combo-text">
							<strong>{combo.label}</strong>
							<small>{combo.badge}</small>
						</span>
					</button>
				{/each}
			</div>

			<!-- Curated Broadcast Pacing Templates -->
			<div class="tr-section-head">
				<span>Broadcast Pacing</span>
			</div>
			<div class="tr-pop-list">
				{#each BROADCAST_TRANSITION_TEMPLATES as tpl (tpl.id)}
					{@const tplSelected =
						isCustom && resolved.visualEffect === 'none' && resolved.templateId === tpl.id && resolved.edgeEffect === 'none' && resolved.dipColor === 'black'}
					<button
						type="button"
						class="tr-pop-opt"
						class:selected={tplSelected}
						disabled={reviewOnly}
						data-testid={`tr-tpl-${tpl.id}`}
						onclick={() => selectTemplate(tpl.id)}
					>
						<span class="tr-opt-main">
							<strong>{tpl.label}</strong>
							<small>{tpl.description}</small>
						</span>
						<span class="tr-opt-badge">{tpl.shortBadge}</span>
					</button>
				{/each}
			</div>
		{:else if activeTab === 'effects'}
			<!-- Duration Control Bar -->
			<div class="tr-dur-bar">
				<div class="tr-dur-top">
					<span class="tr-field-label">Effect Duration</span>
					<div class="tr-dur-chips">
						{#each [0.4, 0.75, 1.2, 2.0] as presetSec (presetSec)}
							<button
								type="button"
								class="tr-chip"
								class:active={resolved.visualEffect !== 'none' && Math.abs(resolved.effectDurationSeconds - presetSec) < 0.04}
								disabled={reviewOnly}
								onclick={() => setEffectDuration(presetSec)}
							>
								{presetSec}s
							</button>
						{/each}
					</div>
				</div>
				<div class="tr-slider-row">
					<input
						type="range"
						class="tr-slider"
						min="0.2"
						max="3"
						step="0.05"
						disabled={reviewOnly}
						aria-label="Visual effect duration in seconds"
						value={resolved.visualEffect !== 'none' ? resolved.effectDurationSeconds : 0.75}
						oninput={(e) => setEffectDuration(Number(e.currentTarget.value))}
					/>
					<span class="tr-slider-val">
						{(resolved.visualEffect !== 'none' ? resolved.effectDurationSeconds : 0.75).toFixed(2)}s
					</span>
				</div>
			</div>

			<!-- Category Filter Pills -->
			<div class="tr-cat-bar" role="group" aria-label="Filter visual effects by category">
				{#each ([
					['all', 'All'],
					['dissolves', 'Dissolves'],
					['wipes', 'Wipes'],
					['slides', 'Slides'],
					['stylized', 'Iris & FX']
				] as const) as [catId, catLabel] (catId)}
					<button
						type="button"
						class="tr-cat-pill"
						class:active={effectFilter === catId}
						onclick={() => (effectFilter = catId)}
					>
						{catLabel}
					</button>
				{/each}
			</div>

			<!-- None / Pure Dip Toggle -->
			<button
				type="button"
				class="tr-none-fx-btn"
				class:selected={resolved.visualEffect === 'none'}
				disabled={reviewOnly}
				onclick={() => selectVisualEffect('none')}
			>
				<span>None · Use Broadcast Dip / Cut Timing</span>
				{#if resolved.visualEffect === 'none'}
					<span class="tr-active-pill">Active</span>
				{/if}
			</button>

			<!-- 27 FFmpeg xfade Effects Grid -->
			<div class="tr-fx-grid">
				{#each filteredEffects as fx (fx.id)}
					<button
						type="button"
						class="tr-fx-tile"
						class:selected={resolved.visualEffect === fx.id}
						disabled={reviewOnly}
						data-testid={`tr-fx-${fx.id}`}
						title={fx.description}
						onclick={() => selectVisualEffect(fx.id)}
					>
						<span class="fx-glyph" aria-hidden="true">{fx.glyph}</span>
						<span class="fx-name">{fx.label}</span>
					</button>
				{/each}
			</div>
		{:else}
			<!-- Timing & Audio Controls -->
			{#if resolved.visualEffect !== 'none'}
				<div class="tr-info-banner">
					<span>
						<strong>{activeVisualMeta?.label}</strong> blends clip A directly into clip B ({resolved.effectDurationSeconds.toFixed(2)}s).
						Adjusting dip sliders below switches to Broadcast Dip mode.
					</span>
				</div>
			{/if}

			<!-- Dip Color -->
			<div class="tr-control-group">
				<span class="tr-field-label">Dip Color</span>
				<div class="tr-seg-row" role="group" aria-label="Broadcast dip color">
					<button
						type="button"
						class="tr-seg-btn"
						class:active={resolved.dipColor === 'black'}
						disabled={reviewOnly}
						onclick={() => setDipColor('black')}
					>
						<span class="color-swatch black" aria-hidden="true"></span>
						Black
					</button>
					<button
						type="button"
						class="tr-seg-btn"
						class:active={resolved.dipColor === 'white'}
						disabled={reviewOnly}
						onclick={() => setDipColor('white')}
					>
						<span class="color-swatch white" aria-hidden="true"></span>
						White Flash
					</button>
				</div>
			</div>

			<!-- Edge Polish FX -->
			<div class="tr-control-group">
				<span class="tr-field-label">Outgoing Optical FX</span>
				<div class="tr-pill-grid" role="group" aria-label="Outgoing optical effect">
					{#each EDGE_EFFECT_OPTIONS as opt (opt.id)}
						<button
							type="button"
							class="tr-seg-btn"
							class:active={resolved.edgeEffect === opt.id}
							disabled={reviewOnly}
							title={opt.hint}
							data-testid={`tr-edge-${opt.id}`}
							onclick={() => setEdgeEffect(opt.id)}
						>
							{opt.label}
						</button>
					{/each}
				</div>
			</div>

			<!-- Granular Timing Sliders -->
			<div class="tr-sliders-panel">
				<label class="tr-slider-block">
					<span class="tr-slider-head">
						<span>Fade Out</span>
						<strong>{resolved.fadeOutSeconds.toFixed(2)}s</strong>
					</span>
					<input
						type="range"
						class="tr-slider"
						min="0"
						max="4"
						step="0.05"
						disabled={reviewOnly}
						value={resolved.fadeOutSeconds}
						oninput={(e) => setTimingField('fadeOutSeconds', Number(e.currentTarget.value))}
					/>
				</label>

				<label class="tr-slider-block">
					<span class="tr-slider-head">
						<span>Hold Last Frame</span>
						<strong>{resolved.holdLastFrameSeconds.toFixed(2)}s</strong>
					</span>
					<input
						type="range"
						class="tr-slider"
						min="0"
						max="3"
						step="0.1"
						disabled={reviewOnly}
						value={resolved.holdLastFrameSeconds}
						oninput={(e) => setTimingField('holdLastFrameSeconds', Number(e.currentTarget.value))}
					/>
				</label>

				<label class="tr-slider-block">
					<span class="tr-slider-head">
						<span>Pause / Breath</span>
						<strong>{resolved.pauseSeconds.toFixed(2)}s</strong>
					</span>
					<input
						type="range"
						class="tr-slider"
						min="0"
						max="5"
						step="0.05"
						disabled={reviewOnly}
						value={resolved.pauseSeconds}
						oninput={(e) => setTimingField('pauseSeconds', Number(e.currentTarget.value))}
					/>
				</label>

				<label class="tr-slider-block">
					<span class="tr-slider-head">
						<span>Fade In (Next Clip)</span>
						<strong>{resolved.fadeInSeconds.toFixed(2)}s</strong>
					</span>
					<input
						type="range"
						class="tr-slider"
						min="0"
						max="4"
						step="0.05"
						disabled={reviewOnly}
						value={resolved.fadeInSeconds}
						oninput={(e) => setTimingField('fadeInSeconds', Number(e.currentTarget.value))}
					/>
				</label>
			</div>

			<!-- Audio Fade Curve -->
			<div class="tr-control-group">
				<span class="tr-field-label">Audio Curve</span>
				<div class="tr-pill-grid" role="group" aria-label="Audio fade curve">
					{#each AUDIO_FADE_CURVE_OPTIONS as curve (curve.id)}
						<button
							type="button"
							class="tr-seg-btn"
							class:active={resolved.audioCurve === curve.id}
							disabled={reviewOnly}
							title={curve.hint}
							data-testid={`tr-curve-${curve.id}`}
							onclick={() => setAudioCurve(curve.id)}
						>
							{curve.label}
						</button>
					{/each}
				</div>
			</div>
		{/if}
	</div>

	<!-- Actionable Footer -->
	<div class="tr-pop-foot">
		<div class="tr-foot-actions">
			{#if onApplyToAll && totalBoundaries > 1}
				<button
					type="button"
					class="tr-foot-btn primary"
					disabled={reviewOnly}
					data-testid="tr-apply-all-btn"
					onclick={handleApplyAll}
				>
					{appliedAllNotice ? `Applied to all ${totalBoundaries}` : `Apply to all (${totalBoundaries})`}
				</button>
			{/if}
			{#if isCustom}
				<button
					type="button"
					class="tr-foot-btn"
					disabled={reviewOnly}
					data-testid="tr-reset-btn"
					onclick={() => emitSpec(null)}
				>
					Reset
				</button>
			{/if}
		</div>
		<span class="tr-autosave-tag">Auto-saved</span>
	</div>
</div>

<style>
	.transition-popover {
		position: fixed;
		z-index: var(--z-popover);
		width: 376px;
		max-width: calc(100vw - 24px);
		max-height: min(560px, calc(100vh - 24px));
		display: flex;
		flex-direction: column;
		border-radius: var(--radius-xl);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-card);
		box-shadow: var(--shadow-dock);
		overflow: hidden;
	}

	@media (prefers-reduced-transparency: no-preference) {
		.transition-popover {
			background: var(--color-surface-glass-strong);
			backdrop-filter: blur(10px);
			-webkit-backdrop-filter: blur(10px);
		}
	}

	/* ── Header ───────────────────────────────────────────────────────────── */
	.tr-pop-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-2);
		padding: 10px 12px 8px;
		border-bottom: 1px solid var(--color-border-subtle);
	}

	.tr-head-left {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.tr-head-eyebrow {
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
		color: var(--color-text-muted);
	}

	.tr-head-clips {
		display: flex;
		align-items: center;
		gap: 5px;
		font-size: var(--text-xs);
		color: var(--color-text-primary);
		min-width: 0;
	}

	.clip-name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: var(--weight-medium);
	}

	.clip-arrow {
		color: var(--color-text-muted);
		flex-shrink: 0;
	}

	.tr-pop-close {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 24px;
		height: 24px;
		border: none;
		border-radius: var(--radius-sm);
		background: transparent;
		color: var(--color-text-muted);
		cursor: pointer;
		flex-shrink: 0;
	}

	.tr-pop-close:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	/* ── Live Animated Preview Bar ────────────────────────────────────────── */
	.tr-preview-bar {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 8px 12px;
		border-bottom: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
	}

	.tr-preview-stage {
		position: relative;
		width: 76px;
		height: 40px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-bg);
		overflow: hidden;
		padding: 0;
		cursor: pointer;
		flex-shrink: 0;
	}

	.stage-clip {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
	}

	.stage-a {
		background: var(--color-surface-tint-violet-subtle);
		color: var(--color-accent-interactive);
	}

	.stage-b {
		background: var(--color-accent-interactive-soft);
		color: var(--color-text-primary);
	}

	.stage-flash {
		position: absolute;
		inset: 0;
		opacity: 0;
		pointer-events: none;
	}

	/* Motion keyframes for each effect family */
	.anim-crossfade .stage-b {
		animation: trFadeIn var(--preview-dur) ease-in-out both;
	}

	.anim-hard-cut .stage-b {
		animation: trHardCut var(--preview-dur) steps(1, end) both;
	}

	.anim-dip-black .stage-flash {
		background: var(--color-surface-bg);
		animation: trDipFlash var(--preview-dur) ease-in-out both;
	}
	.anim-dip-black .stage-b {
		animation: trHardCut var(--preview-dur) steps(1, end) both;
	}

	.anim-dip-white .stage-flash {
		background: var(--color-text-primary);
		animation: trDipFlash var(--preview-dur) ease-in-out both;
	}
	.anim-dip-white .stage-b {
		animation: trHardCut var(--preview-dur) steps(1, end) both;
	}

	.anim-blur .stage-a {
		animation: trBlurOut var(--preview-dur) ease-in-out both;
	}
	.anim-blur .stage-b {
		animation: trBlurIn var(--preview-dur) ease-in-out both;
	}

	.anim-wipe-left .stage-b {
		animation: trWipeLeft var(--preview-dur) ease-in-out both;
	}
	.anim-wipe-right .stage-b {
		animation: trWipeRight var(--preview-dur) ease-in-out both;
	}
	.anim-wipe-up .stage-b {
		animation: trWipeUp var(--preview-dur) ease-in-out both;
	}
	.anim-wipe-down .stage-b {
		animation: trWipeDown var(--preview-dur) ease-in-out both;
	}

	.anim-slide-left .stage-b {
		animation: trSlideLeft var(--preview-dur) cubic-bezier(0.22, 1, 0.36, 1) both;
	}
	.anim-slide-right .stage-b {
		animation: trSlideRight var(--preview-dur) cubic-bezier(0.22, 1, 0.36, 1) both;
	}
	.anim-slide-up .stage-b {
		animation: trSlideUp var(--preview-dur) cubic-bezier(0.22, 1, 0.36, 1) both;
	}
	.anim-slide-down .stage-b {
		animation: trSlideDown var(--preview-dur) cubic-bezier(0.22, 1, 0.36, 1) both;
	}

	.anim-iris-open .stage-b {
		animation: trIrisOpen var(--preview-dur) ease-in-out both;
	}
	.anim-iris-close .stage-a {
		z-index: 2;
		animation: trIrisClose var(--preview-dur) ease-in-out both;
	}
	.anim-doors-h .stage-b {
		animation: trDoorsH var(--preview-dur) ease-in-out both;
	}
	.anim-doors-v .stage-b {
		animation: trDoorsV var(--preview-dur) ease-in-out both;
	}
	.anim-radial .stage-b {
		animation: trFadeIn var(--preview-dur) ease-in-out both;
	}
	.anim-pixelize .stage-b {
		animation: trPixelize var(--preview-dur) steps(5, end) both;
	}

	@keyframes trFadeIn {
		0% { opacity: 0; }
		100% { opacity: 1; }
	}
	@keyframes trHardCut {
		0%, 49% { opacity: 0; }
		50%, 100% { opacity: 1; }
	}
	@keyframes trDipFlash {
		0% { opacity: 0; }
		45%, 55% { opacity: 0.96; }
		100% { opacity: 0; }
	}
	@keyframes trBlurOut {
		0% { filter: blur(0px); opacity: 1; }
		55% { filter: blur(6px); opacity: 0.25; }
		100% { filter: blur(8px); opacity: 0; }
	}
	@keyframes trBlurIn {
		0% { filter: blur(8px); opacity: 0; }
		100% { filter: blur(0px); opacity: 1; }
	}
	@keyframes trWipeLeft {
		0% { clip-path: inset(0 0 0 100%); }
		100% { clip-path: inset(0 0 0 0); }
	}
	@keyframes trWipeRight {
		0% { clip-path: inset(0 100% 0 0); }
		100% { clip-path: inset(0 0 0 0); }
	}
	@keyframes trWipeUp {
		0% { clip-path: inset(100% 0 0 0); }
		100% { clip-path: inset(0 0 0 0); }
	}
	@keyframes trWipeDown {
		0% { clip-path: inset(0 0 100% 0); }
		100% { clip-path: inset(0 0 0 0); }
	}
	@keyframes trSlideLeft {
		0% { transform: translateX(100%); }
		100% { transform: translateX(0); }
	}
	@keyframes trSlideRight {
		0% { transform: translateX(-100%); }
		100% { transform: translateX(0); }
	}
	@keyframes trSlideUp {
		0% { transform: translateY(100%); }
		100% { transform: translateY(0); }
	}
	@keyframes trSlideDown {
		0% { transform: translateY(-100%); }
		100% { transform: translateY(0); }
	}
	@keyframes trIrisOpen {
		0% { clip-path: circle(0% at 50% 50%); }
		100% { clip-path: circle(75% at 50% 50%); }
	}
	@keyframes trIrisClose {
		0% { clip-path: circle(75% at 50% 50%); }
		100% { clip-path: circle(0% at 50% 50%); }
	}
	@keyframes trDoorsH {
		0% { clip-path: inset(0 50% 0 50%); }
		100% { clip-path: inset(0 0 0 0); }
	}
	@keyframes trDoorsV {
		0% { clip-path: inset(50% 0 50% 0); }
		100% { clip-path: inset(0 0 0 0); }
	}
	@keyframes trPixelize {
		0% { opacity: 0; transform: scale(1.12); }
		50% { opacity: 0.55; transform: scale(1.04); }
		100% { opacity: 1; transform: scale(1); }
	}

	.tr-preview-meta {
		flex: 1 1 auto;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.tr-preview-title {
		display: flex;
		align-items: center;
		gap: 5px;
		font-size: var(--text-xs);
		color: var(--color-text-primary);
	}

	.tr-preview-glyph {
		color: var(--color-accent-interactive);
		font-size: var(--text-sm);
		line-height: 1;
	}

	.tr-preview-badge {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}

	.tr-replay-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 26px;
		height: 26px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		cursor: pointer;
		flex-shrink: 0;
	}

	.tr-replay-btn:hover {
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}

	.tr-pop-rationale {
		margin: 0;
		padding: 6px 12px;
		border-bottom: 1px solid var(--color-border-subtle);
		background: var(--color-surface-tint-violet-subtle);
		color: var(--color-text-secondary);
		font-size: var(--text-caption);
		line-height: 1.38;
	}

	/* ── Tabs ─────────────────────────────────────────────────────────────── */
	.tr-tabs {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 4px;
		padding: 6px 10px;
		border-bottom: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
	}

	.tr-tab {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		padding: 5px 8px;
		border-radius: var(--radius-md);
		border: 1px solid transparent;
		background: transparent;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		cursor: pointer;
	}

	.tr-tab:hover {
		color: var(--color-text-primary);
		background: var(--color-surface-overlay);
	}

	.tr-tab.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		font-weight: var(--weight-semibold);
	}

	.tab-count {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		opacity: 0.85;
	}

	/* ── Scrollable Body ──────────────────────────────────────────────────── */
	.tr-pop-body {
		flex: 1 1 auto;
		overflow-y: auto;
		padding: 8px 10px 10px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.tr-section-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 2px 2px 0;
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
		color: var(--color-text-muted);
	}

	.tr-link-btn {
		border: none;
		background: transparent;
		color: var(--color-accent-interactive);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		padding: 0;
	}

	.tr-default-row,
	.tr-none-fx-btn {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		width: 100%;
		padding: 7px 9px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		text-align: left;
		font-size: var(--text-xs);
		cursor: pointer;
	}

	.tr-default-row:hover:not(:disabled),
	.tr-none-fx-btn:hover:not(:disabled) {
		border-color: var(--color-border-strong);
		color: var(--color-text-primary);
	}

	.tr-default-row.selected,
	.tr-none-fx-btn.selected {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}

	.tr-active-pill {
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		padding: 1px 6px;
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive-soft);
		border: 1px solid var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		flex-shrink: 0;
	}

	/* ── Quick Visual Combos Grid ─────────────────────────────────────────── */
	.tr-combo-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 5px;
	}

	.tr-combo-tile {
		display: flex;
		align-items: center;
		gap: 7px;
		padding: 7px 8px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		text-align: left;
		cursor: pointer;
	}

	.tr-combo-tile:hover:not(:disabled) {
		border-color: var(--color-border-strong);
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.tr-combo-tile.selected {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}

	.combo-glyph {
		font-size: var(--text-md);
		line-height: 1;
		width: 18px;
		text-align: center;
		flex-shrink: 0;
	}

	.combo-text {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}

	.combo-text strong {
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.combo-text small {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}

	/* ── Broadcast Pacing List ────────────────────────────────────────────── */
	.tr-pop-list {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.tr-pop-opt {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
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

	/* ── Effects Tab ──────────────────────────────────────────────────────── */
	.tr-dur-bar {
		display: flex;
		flex-direction: column;
		gap: 5px;
		padding: 8px 9px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
	}

	.tr-dur-top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
	}

	.tr-field-label {
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
		color: var(--color-text-muted);
	}

	.tr-dur-chips {
		display: flex;
		align-items: center;
		gap: 4px;
	}

	.tr-chip {
		padding: 2px 6px;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
		color: var(--color-text-secondary);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		cursor: pointer;
	}

	.tr-chip.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}

	.tr-slider-row {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.tr-slider {
		flex: 1 1 auto;
		width: 100%;
		accent-color: var(--color-accent-interactive);
		cursor: pointer;
	}

	.tr-slider-val {
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		color: var(--color-text-primary);
		min-width: 38px;
		text-align: right;
	}

	.tr-cat-bar {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}

	.tr-cat-pill {
		padding: 3px 8px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		font-weight: var(--weight-medium);
		cursor: pointer;
	}

	.tr-cat-pill:hover {
		color: var(--color-text-primary);
	}

	.tr-cat-pill.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		font-weight: var(--weight-semibold);
	}

	.tr-fx-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 4px;
	}

	.tr-fx-tile {
		display: flex;
		align-items: center;
		gap: 7px;
		padding: 6px 8px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		text-align: left;
		cursor: pointer;
	}

	.tr-fx-tile:hover:not(:disabled) {
		border-color: var(--color-border-strong);
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.tr-fx-tile.selected {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		font-weight: var(--weight-semibold);
	}

	.fx-glyph {
		width: 16px;
		text-align: center;
		font-size: var(--text-sm);
		line-height: 1;
		flex-shrink: 0;
	}

	.fx-name {
		font-size: var(--text-xs);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* ── Timing & Audio Tab ───────────────────────────────────────────────── */
	.tr-info-banner {
		padding: 7px 9px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-text-secondary);
		font-size: var(--text-caption);
		line-height: 1.4;
	}

	.tr-control-group {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.tr-seg-row {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 5px;
	}

	.tr-pill-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 5px;
	}

	.tr-seg-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		padding: 6px 8px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		cursor: pointer;
	}

	.tr-seg-btn:hover:not(:disabled) {
		border-color: var(--color-border-strong);
		color: var(--color-text-primary);
	}

	.tr-seg-btn.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		font-weight: var(--weight-semibold);
	}

	.color-swatch {
		width: 10px;
		height: 10px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-strong);
		display: inline-block;
	}

	.color-swatch.black {
		background: var(--color-surface-bg);
	}

	.color-swatch.white {
		background: var(--color-text-primary);
	}

	.tr-sliders-panel {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 8px 9px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
	}

	.tr-slider-block {
		display: flex;
		flex-direction: column;
		gap: 3px;
	}

	.tr-slider-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.tr-slider-head strong {
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		color: var(--color-text-primary);
	}

	/* ── Footer ───────────────────────────────────────────────────────────── */
	.tr-pop-foot {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 8px 12px;
		border-top: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
	}

	.tr-foot-actions {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.tr-foot-btn {
		padding: 4px 9px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		cursor: pointer;
	}

	.tr-foot-btn:hover:not(:disabled) {
		border-color: var(--color-border-strong);
		color: var(--color-text-primary);
	}

	.tr-foot-btn.primary {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}

	.tr-autosave-tag {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
</style>
