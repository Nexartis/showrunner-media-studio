<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import {
		formatDuration,
		type CrossShowOverlap,
		type ProgrammingInsight,
		type ShowAnalyticsReport,
		type TransitionSuggestion
	} from '$lib/show-compiler/client';

	type InsightsTab = 'flow' | 'balance' | 'readiness';

	interface Props {
		analytics: ShowAnalyticsReport;
		crossShowOverlaps?: CrossShowOverlap[];
		expanded?: boolean;
		busy?: boolean;
		onToggleExpanded?: () => void;
		onSelectCue?: (cueIndex: number) => void;
		onKeepAdvisory?: (insightId: string, keep: boolean) => void;
		onAutoSeparateCue?: (cueIndex: number) => void;
		onApplyTransition?: (suggestion: TransitionSuggestion) => void;
		onApplyAllTransitions?: () => void;
		onAnalyzeAudio?: () => void;
		onInspectItem?: (itemId: string) => void;
		onFilterLibrary?: (query: string) => void;
	}

	let {
		analytics,
		crossShowOverlaps = [],
		expanded = false,
		busy = false,
		onToggleExpanded,
		onSelectCue,
		onKeepAdvisory,
		onAutoSeparateCue,
		onApplyTransition,
		onApplyAllTransitions,
		onAnalyzeAudio,
		onInspectItem,
		onFilterLibrary
	}: Props = $props();

	let activeTab = $state<InsightsTab>('flow');

	const clipCurve = $derived(analytics.pacing.energyCurve.filter((pt) => pt.kind === 'clip'));
	const freshTotal = $derived(
		Math.max(
			1,
			analytics.freshness.premiereCount +
				analytics.freshness.unplayedCount +
				analytics.freshness.unknownCount +
				analytics.freshness.restedCount +
				analytics.freshness.recentRepeatCount
		)
	);
	const freshPct = $derived(analytics.freshness.freshRatio === null ? null : Math.round(analytics.freshness.freshRatio * 100));

	const relevantCrossShow = $derived(
		crossShowOverlaps.filter((ov) => ov.compIds.includes(analytics.compId))
	);

	const pacingInsights = $derived(
		analytics.insights.filter((i) => i.category === 'pacing' || i.category === 'runtime' || i.category === 'loudness')
	);
	const varietyInsights = $derived(
		analytics.insights.filter((i) => i.category === 'variety' || i.category === 'freshness')
	);
	const custodyInsights = $derived(
		analytics.insights.filter(
			(i) => i.category === 'metadata' || i.category === 'provenance' || i.category === 'safety'
		)
	);

	const recommendedTransitions = $derived(
		analytics.pacing.transitionSuggestions.filter((s) => s.suggested.templateId !== s.currentTemplateId)
	);

	function energyHeight(energy: number | null): number {
		if (energy === null) return 42;
		return Math.max(16, Math.min(100, Math.round(energy * 100)));
	}

	function energyTone(energy: number | null, band: string | null): string {
		if (band === 'high' || (energy !== null && energy >= 0.72)) return 'peak';
		if (band === 'upbeat' || (energy !== null && energy >= 0.54)) return 'upbeat';
		if (band === 'chill' || (energy !== null && energy < 0.35)) return 'chill';
		return 'mid';
	}

	function renderInsightActions(insight: ProgrammingInsight): {
		canSeparate: boolean;
		canInspect: boolean;
	} {
		return {
			canSeparate: insight.code === 'back_to_back_artist' && typeof insight.cueIndex === 'number' && Boolean(onAutoSeparateCue),
			canInspect: Boolean(insight.itemId && onInspectItem)
		};
	}
</script>

<section class="insights-strip" aria-label="Live compilation analytics">
	<!-- Always-on 1-row Live Show Pulse Strip -->
	<div class="pulse-row">
		<div class="pulse-spark" title="Live Energy & BPM arc — click any cue bar to jump">
			{#if clipCurve.length > 0}
				<div class="spark-bars" role="list" aria-label="Energy curve across clips">
					{#each clipCurve as pt (pt.cueIndex)}
						<button
							type="button"
							class="spark-bar tone-{energyTone(pt.energy, pt.energyBand)}"
							class:premiere={pt.isPremiere}
							style:height={`${energyHeight(pt.energy)}%`}
							title={`#${pt.cueIndex + 1} ${pt.title} · ${pt.artist}${pt.bpm ? ` · ${pt.bpm} BPM` : ''}${pt.integratedLufs !== null ? ` · ${pt.integratedLufs} LUFS` : ''}${pt.isPremiere ? ' · Premiere' : ''}`}
							onclick={() => onSelectCue?.(pt.cueIndex)}
						>
							<span class="sr-only">Cue #{pt.cueIndex + 1} {pt.title}</span>
						</button>
					{/each}
				</div>
				<span class="spark-label">
					{analytics.pacing.energyLabel}
					{#if analytics.pacing.avgBpm} · {analytics.pacing.avgBpm} BPM{/if}
				</span>
			{:else}
				<span class="spark-empty">Add videos to see live Energy, BPM &amp; freshness telemetry</span>
			{/if}
		</div>

		<div class="pulse-pills">
			{#if analytics.runtime.clipCount > 0}
				<button
					type="button"
					class="pulse-pill"
					class:ok={freshPct !== null && freshPct >= 60}
					onclick={() => {
						activeTab = 'balance';
						if (!expanded) onToggleExpanded?.();
					}}
					title="Premieres, unplayed gems, and rotation freshness"
				>
					{analytics.freshness.premiereCount > 0 ? `${analytics.freshness.premiereCount}★ · ` : ''}{freshPct === null ? 'History unknown' : `${freshPct}% fresh${analytics.freshness.unknownCount ? ' (known clips)' : ''}`}
				</button>
				<button
					type="button"
					class="pulse-pill"
					onclick={() => {
						activeTab = 'balance';
						if (!expanded) onToggleExpanded?.();
					}}
					title="Unique creators and mood/genre balance"
				>
					{analytics.diversity.uniqueArtists} artist{analytics.diversity.uniqueArtists === 1 ? '' : 's'}
				</button>
				<button
					type="button"
					class="pulse-pill"
					onclick={() => {
						activeTab = 'flow';
						if (!expanded) onToggleExpanded?.();
					}}
					title="Pre-master loudness consistency across clips"
				>
					{analytics.loudness.avgLufs !== null ? `${analytics.loudness.avgLufs} LUFS` : 'Audio unanalyzed'}
				</button>
			{/if}

			<button
				type="button"
				class="pulse-pill advisor-pill"
				class:ok={analytics.openAdvisoryCount === 0}
				class:info={analytics.openAdvisoryCount > 0}
				aria-expanded={expanded}
				onclick={() => onToggleExpanded?.()}
				title="Open live Compilation Intelligence (advisory only — never blocks your creative choices)"
			>
				{#if analytics.openAdvisoryCount > 0}
					{analytics.openAdvisoryCount} note{analytics.openAdvisoryCount === 1 ? '' : 's'}
				{:else if analytics.keptAdvisoryCount > 0}
					Balanced · {analytics.keptAdvisoryCount} kept ✓
				{:else}
					Balanced ✓
				{/if}
				<span aria-hidden="true">{expanded ? '▴' : '▾'}</span>
			</button>
		</div>
	</div>

	{#if expanded}
		<div class="insights-drawer">
			<header class="drawer-tabs-row">
				<div class="drawer-tabs" role="tablist" aria-label="Compilation analytics sections">
					<button
						type="button"
						role="tab"
						aria-selected={activeTab === 'flow'}
						class:active={activeTab === 'flow'}
						onclick={() => (activeTab = 'flow')}
					>
						Flow &amp; Pacing
						{#if recommendedTransitions.length > 0}
							<span class="tab-count">{recommendedTransitions.length}</span>
						{/if}
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={activeTab === 'balance'}
						class:active={activeTab === 'balance'}
						onclick={() => (activeTab = 'balance')}
					>
						Balance &amp; Freshness
						{#if varietyInsights.filter((i) => !i.kept).length + relevantCrossShow.length > 0}
							<span class="tab-count">
								{varietyInsights.filter((i) => !i.kept).length + relevantCrossShow.length}
							</span>
						{/if}
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={activeTab === 'readiness'}
						class:active={activeTab === 'readiness'}
						onclick={() => (activeTab = 'readiness')}
					>
						Readiness &amp; Custody
						{#if custodyInsights.filter((i) => !i.kept).length > 0}
							<span class="tab-count">{custodyInsights.filter((i) => !i.kept).length}</span>
						{/if}
					</button>
				</div>

				<div class="drawer-meta-note">
					<span>Advisory intelligence · Never blocks render or publish</span>
					{#if onAnalyzeAudio && analytics.loudness.unmeasuredCount > 0}
						<button type="button" class="btn-mini" disabled={busy} onclick={onAnalyzeAudio}>
							Analyze {analytics.loudness.unmeasuredCount} unmeasured clip(s)
						</button>
					{/if}
				</div>
			</header>

			{#if activeTab === 'flow'}
				<div class="tab-panel">
					<div class="kpi-grid">
						<div class="kpi-tile">
							<span>Runtime vs Target</span>
							<strong>
								{formatDuration(analytics.runtime.runtimeSeconds)} /
								{formatDuration(analytics.runtime.targetSeconds)}
							</strong>
							<small>{analytics.runtime.clipCount} clips · {analytics.runtime.bumperCount} bumpers</small>
						</div>
						<div class="kpi-tile">
							<span>Tempo Range</span>
							<strong>
								{analytics.pacing.avgBpm !== null ? `${analytics.pacing.avgBpm} BPM avg` : 'Pending'}
							</strong>
							<small>
								{#if analytics.pacing.bpmMin !== null && analytics.pacing.bpmMax !== null}
									{analytics.pacing.bpmMin}–{analytics.pacing.bpmMax} BPM · {analytics.pacing.bpmJumpCount} big swing(s)
								{:else}
									Run audio analysis to profile tempo
								{/if}
							</small>
						</div>
						<div class="kpi-tile">
							<span>Loudness Profile</span>
							<strong>
								{analytics.loudness.avgLufs !== null ? `${analytics.loudness.avgLufs} LUFS` : 'Pending'}
							</strong>
							<small>
								{#if analytics.loudness.lufsSpread !== null}
									Spread {analytics.loudness.lufsSpread} LU · {analytics.loudness.outlierCount} outlier(s)
								{:else}
									Auto-normalized on broadcast master
								{/if}
							</small>
						</div>
					</div>

					{#if recommendedTransitions.length > 0}
						<div class="insight-group">
							<div class="group-head">
								<h4>Transition Pacing Suggestions ({recommendedTransitions.length})</h4>
								{#if onApplyAllTransitions}
									<button type="button" class="btn-mini accent" disabled={busy} onclick={onApplyAllTransitions}>
										Apply all ({recommendedTransitions.length})
									</button>
								{/if}
							</div>
							<div class="insight-list">
								{#each recommendedTransitions.slice(0, 6) as sug (`${sug.index}:${sug.suggested.templateId}`)}
									<div class="insight-row">
										<div class="insight-copy">
											<strong>
												#{sug.index + 1} {sug.fromTitle} → {sug.toTitle}
											</strong>
											<p>{sug.reason}</p>
										</div>
										<div class="insight-actions">
											{#if onApplyTransition}
												<button
													type="button"
													class="btn-mini accent"
													disabled={busy}
													onclick={() => onApplyTransition(sug)}
												>
													Use {sug.suggested.templateId.replaceAll('_', ' ')}
												</button>
											{/if}
										</div>
									</div>
								{/each}
							</div>
						</div>
					{/if}

					{#if pacingInsights.length > 0}
						<div class="insight-group">
							<h4>Flow &amp; Loudness Notes</h4>
							<div class="insight-list">
								{#each pacingInsights as item (item.id)}
									<div class="insight-row" class:kept={item.kept}>
										<div class="insight-copy">
											<strong>{item.title}</strong>
											<p>{item.message}{item.suggestion ? ` ${item.suggestion}` : ''}</p>
										</div>
										<div class="insight-actions">
											{#if typeof item.cueIndex === 'number' && onSelectCue}
												<button type="button" class="btn-mini" onclick={() => onSelectCue(item.cueIndex!)}>
													Cue #{item.cueIndex + 1}
												</button>
											{/if}
											{#if onKeepAdvisory}
												<button
													type="button"
													class="btn-mini"
													class:ok={item.kept}
													disabled={busy}
													onclick={() => onKeepAdvisory(item.id, !item.kept)}
												>
													{item.kept ? 'Kept ✓' : 'Keep my choice'}
												</button>
											{/if}
										</div>
									</div>
								{/each}
							</div>
						</div>
					{:else if recommendedTransitions.length === 0}
						<p class="calm-empty">Flow, tempo transitions, and loudness profile look smooth across this show.</p>
					{/if}
				</div>
			{:else if activeTab === 'balance'}
				<div class="tab-panel">
					<div class="freshness-card">
						<div class="group-head">
							<h4>Freshness &amp; Rotation Mix</h4>
							<span class="muted">
								{analytics.freshness.premiereCount} premieres · {analytics.freshness.unplayedCount} unplayed ·
								{analytics.freshness.restedCount} rested · {analytics.freshness.recentRepeatCount} recent ·
								{analytics.freshness.unknownCount} unknown
							</span>
						</div>
						<div class="stacked-bar" aria-label="Freshness distribution">
							{#if analytics.freshness.premiereCount > 0}
								<span
									class="seg premiere"
									style:width={`${(analytics.freshness.premiereCount / freshTotal) * 100}%`}
									title={`${analytics.freshness.premiereCount} World Premieres`}
								></span>
							{/if}
							{#if analytics.freshness.unplayedCount > 0}
								<span
									class="seg unplayed"
									style:width={`${(analytics.freshness.unplayedCount / freshTotal) * 100}%`}
									title={`${analytics.freshness.unplayedCount} Unplayed Gems`}
								></span>
							{/if}
							{#if analytics.freshness.restedCount > 0}
								<span
									class="seg rested"
									style:width={`${(analytics.freshness.restedCount / freshTotal) * 100}%`}
									title={`${analytics.freshness.restedCount} Rested Classics`}
								></span>
							{/if}
							{#if analytics.freshness.recentRepeatCount > 0}
								<span
									class="seg recent"
									style:width={`${(analytics.freshness.recentRepeatCount / freshTotal) * 100}%`}
									title={`${analytics.freshness.recentRepeatCount} Recent Airings`}
								></span>
							{/if}
						</div>
					</div>

					{#if analytics.diversity.moods.length > 0 || analytics.diversity.genres.length > 0 || analytics.diversity.themes.length > 0}
						<div class="facet-row">
							{#each analytics.diversity.genres as g (g.label)}
								<button
									type="button"
									class="facet-chip"
									onclick={() => onFilterLibrary?.(g.label)}
									title="Click to filter catalog by this genre"
								>
									{g.label} · {g.count}
								</button>
							{/each}
							{#each analytics.diversity.moods as m (m.label)}
								<button
									type="button"
									class="facet-chip mood"
									onclick={() => onFilterLibrary?.(m.label)}
									title="Click to filter catalog by this mood"
								>
									{m.label} · {m.count}
								</button>
							{/each}
							{#each analytics.diversity.themes as t (t.label)}
								<button
									type="button"
									class="facet-chip theme"
									onclick={() => onFilterLibrary?.(t.label)}
									title="Click to filter catalog by this theme"
								>
									{t.label.replaceAll('_', ' ')} · {t.count}
								</button>
							{/each}
						</div>
					{/if}

					{#if varietyInsights.length > 0 || relevantCrossShow.length > 0}
						<div class="insight-group">
							<h4>Artist Spacing &amp; Cross-Show Notes</h4>
							<div class="insight-list">
								{#each varietyInsights as item (item.id)}
									{@const actions = renderInsightActions(item)}
									<div class="insight-row" class:kept={item.kept}>
										<div class="insight-copy">
											<strong>{item.title}</strong>
											<p>{item.message}</p>
										</div>
										<div class="insight-actions">
											{#if actions.canSeparate && !item.kept}
												<button
													type="button"
													class="btn-mini accent"
													disabled={busy}
													onclick={() => onAutoSeparateCue?.(item.cueIndex!)}
												>
													Auto-separate
												</button>
											{/if}
											{#if onKeepAdvisory}
												<button
													type="button"
													class="btn-mini"
													class:ok={item.kept}
													disabled={busy}
													onclick={() => onKeepAdvisory(item.id, !item.kept)}
												>
													{item.kept ? 'Kept ✓' : 'Keep my choice'}
												</button>
											{/if}
										</div>
									</div>
								{/each}
								{#each relevantCrossShow as ov (`${ov.itemId}:${ov.compIds.join(',')}`)}
									<div class="insight-row">
										<div class="insight-copy">
											<strong>Cross-show appearance: {ov.title}</strong>
											<p>{ov.artist} · scheduled in {ov.compIds.join(', ')}</p>
										</div>
										<div class="insight-actions">
											{#if onKeepAdvisory}
												{@const cid = `cross_show:${ov.itemId}:${ov.compIds.join('_')}`}
												<button
													type="button"
													class="btn-mini"
													disabled={busy}
													onclick={() => onKeepAdvisory(cid, true)}
												>
													Keep across sets
												</button>
											{/if}
										</div>
									</div>
								{/each}
							</div>
						</div>
					{:else}
						<p class="calm-empty">
							Great variety: {analytics.diversity.uniqueArtists} unique creators with clean spacing across the night.
						</p>
					{/if}
				</div>
			{:else}
				<div class="tab-panel">
					<div class="kpi-grid">
						<div class="kpi-tile">
							<span>Registered Works (OCME DID)</span>
							<strong>
								{analytics.attribution.registeredTrackCount} / {analytics.runtime.clipCount}
							</strong>
							<small>{analytics.attribution.unregisteredTrackCount} local/unregistered (still renderable)</small>
						</div>
						<div class="kpi-tile">
							<span>Creator Attribution</span>
							<strong>
								{Math.max(0, analytics.runtime.clipCount - analytics.attribution.missingCreatorDidCount)} /
								{analytics.runtime.clipCount}
							</strong>
							<small>{analytics.attribution.missingCreatorDidCount} missing creator DID</small>
						</div>
						<div class="kpi-tile">
							<span>Curator Decisions</span>
							<strong>{analytics.keptAdvisoryCount} kept</strong>
							<small>{analytics.openAdvisoryCount} open advisory note(s)</small>
						</div>
					</div>

					{#if custodyInsights.length > 0}
						<div class="insight-list">
							{#each custodyInsights as item (item.id)}
								{@const actions = renderInsightActions(item)}
								<div class="insight-row" class:kept={item.kept}>
									<div class="insight-copy">
										<strong>{item.title}</strong>
										<p>{item.message}</p>
									</div>
									<div class="insight-actions">
										{#if actions.canInspect}
											<button
												type="button"
												class="btn-mini"
												onclick={() => onInspectItem?.(item.itemId!)}
											>
												Edit metadata
											</button>
										{/if}
										{#if onKeepAdvisory}
											<button
												type="button"
												class="btn-mini"
												class:ok={item.kept}
												disabled={busy}
												onclick={() => onKeepAdvisory(item.id, !item.kept)}
											>
												{item.kept ? 'Kept ✓' : 'Keep my choice'}
											</button>
										{/if}
									</div>
								</div>
							{/each}
						</div>
					{:else}
						<p class="calm-empty">All tracks have verified metadata and clean custody records.</p>
					{/if}
				</div>
			{/if}
		</div>
	{/if}
</section>

<style>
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
	.insights-strip {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
		padding: 0.45rem 0.65rem;
	}
	.pulse-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		flex-wrap: wrap;
	}
	.pulse-spark {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
		flex: 1;
	}
	.spark-bars {
		display: inline-flex;
		align-items: flex-end;
		gap: 2px;
		height: 22px;
		padding: 2px 4px;
		border-radius: var(--radius-sm);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
	}
	.spark-bar {
		width: 7px;
		min-height: 4px;
		border: 0;
		padding: 0;
		border-radius: var(--radius-sm);
		background: var(--color-accent-interactive);
		cursor: pointer;
		transition: opacity var(--duration-fast) var(--ease-standard);
	}
	.spark-bar:hover {
		opacity: 0.8;
	}
	.spark-bar.tone-peak {
		background: var(--color-accent-signal);
	}
	.spark-bar.tone-upbeat {
		background: var(--color-accent-interactive);
	}
	.spark-bar.tone-mid {
		background: var(--color-brand-accent);
	}
	.spark-bar.tone-chill {
		background: var(--color-text-muted);
	}
	.spark-bar.premiere {
		outline: 1px solid var(--color-status-warn);
	}
	.spark-label {
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		color: var(--color-text-secondary);
		white-space: nowrap;
	}
	.spark-empty {
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}
	.pulse-pills {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}
	.pulse-pill {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 3px 8px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		white-space: nowrap;
	}
	.pulse-pill:hover {
		border-color: var(--color-border-strong);
		color: var(--color-text-primary);
	}
	.pulse-pill.ok {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}
	.pulse-pill.info {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}
	.insights-drawer {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		padding-top: var(--space-2);
		border-top: 1px solid var(--color-border-subtle);
	}
	.drawer-tabs-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		flex-wrap: wrap;
	}
	.drawer-tabs {
		display: inline-flex;
		gap: 2px;
		padding: 2px;
		border-radius: var(--radius-md);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
	}
	.drawer-tabs button {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 4px 9px;
		border-radius: var(--radius-sm);
		border: 0;
		background: transparent;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
	}
	.drawer-tabs button.active {
		background: var(--color-surface-raised);
		color: var(--color-text-primary);
	}
	.tab-count {
		padding: 0 5px;
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		font-size: var(--text-2xs);
	}
	.drawer-meta-note {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.tab-panel {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	.kpi-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
		gap: var(--space-2);
	}
	.kpi-tile {
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
	}
	.kpi-tile span {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.kpi-tile strong {
		font-size: var(--text-sm);
		color: var(--color-text-primary);
	}
	.kpi-tile small {
		font-size: var(--text-2xs);
		color: var(--color-text-faint);
	}
	.freshness-card {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
	}
	.group-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		flex-wrap: wrap;
	}
	.group-head h4,
	.insight-group h4 {
		margin: 0;
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		color: var(--color-text-primary);
	}
	.muted {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.stacked-bar {
		display: flex;
		width: 100%;
		height: 8px;
		border-radius: var(--radius-full);
		overflow: hidden;
		background: var(--color-surface-inset);
	}
	.seg.premiere {
		background: var(--color-accent-signal);
	}
	.seg.unplayed {
		background: var(--color-accent-interactive);
	}
	.seg.rested {
		background: var(--color-brand-primary);
	}
	.seg.recent {
		background: var(--color-text-faint);
	}
	.facet-row {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.facet-chip {
		padding: 3px 8px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		cursor: pointer;
	}
	.facet-chip:hover {
		border-color: var(--color-accent-interactive-border);
		color: var(--color-text-primary);
	}
	.facet-chip.mood {
		border-color: var(--color-border-tint-violet);
		background: var(--color-surface-tint-violet-subtle);
	}
	.insight-group {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.insight-list {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.insight-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: 0.45rem 0.65rem;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		flex-wrap: wrap;
	}
	.insight-row.kept {
		opacity: 0.72;
		border-color: var(--color-status-ok-border);
		background: var(--color-surface-sunken);
	}
	.insight-copy {
		min-width: 0;
		flex: 1;
	}
	.insight-copy strong {
		display: block;
		font-size: var(--text-xs);
		color: var(--color-text-primary);
	}
	.insight-copy p {
		margin: 2px 0 0;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.insight-actions {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		flex-shrink: 0;
	}
	.btn-mini {
		padding: 3px 8px;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		white-space: nowrap;
	}
	.btn-mini:hover:not(:disabled) {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}
	.btn-mini.accent {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}
	.btn-mini.ok {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}
	.btn-mini:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
	.calm-empty {
		margin: 0;
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
		font-size: var(--text-xs);
	}
</style>
