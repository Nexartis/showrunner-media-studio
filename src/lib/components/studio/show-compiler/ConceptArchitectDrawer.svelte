<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import {
		formatDuration,
		showCompilerApi,
		type CompilationRecord,
		type ConceptArcStyle,
		type ConceptDraftProposal,
		type ContextualCatalogStore,
		type RefinementTrace,
		type ScoredContextualItem
	} from '$lib/show-compiler/client';

	interface Props {
		open: boolean;
		comps: CompilationRecord[];
		activeCompId: string | null;
		readOnly?: boolean;
		onClose: () => void;
		onDraftMaterialized: (compId: string, title: string, revision: number) => Promise<void> | void;
		onAddLocalClip: (catalogId: string) => void;
		onOpenCodrive?: (prefillPrompt?: string) => void;
	}

	let {
		open,
		comps,
		activeCompId,
		readOnly = false,
		onClose,
		onDraftMaterialized,
		onAddLocalClip,
		onOpenCodrive
	}: Props = $props();

	let tab = $state<'concept' | 'catalog'>('concept');

	// Concept Draft form state
	let title = $state('');
	let concept = $state('');
	let arcStyle = $state<ConceptArcStyle>('narrative_feature_companion');
	let companionGroup = $state('');
	let targetMinutes = $state(30);
	let preferFresh = $state(true);
	let excludeExistingShows = $state(false);
	let includeRemoteCandidates = $state(true);
	let drafting = $state(false);
	let refiningV4 = $state(false);
	let applying = $state(false);
	let pulling = $state(false);
	let statusMessage = $state('');
	let statusTone = $state<'info' | 'ok' | 'error'>('info');
	let proposal = $state<ConceptDraftProposal | null>(null);
	let refinementTrace = $state<RefinementTrace | null>(null);
	let enrichedStats = $state<{
		totalEntries: number;
		withVisualAnalysis: number;
		writesThisRun: number;
	} | null>(null);

	// Full Contextual Catalog browser state
	let catalogQuery = $state('');
	let availabilityFilter = $state<
		'all' | 'local_ready' | 'local_pending_approval' | 'remote_downloadable'
	>('all');
	let formatFilter = $state<'all' | 'narrative_or_film' | 'short_film' | 'trailer' | 'music_video'>(
		'all'
	);
	let neverAiredOnly = $state(false);
	let catalogLoading = $state(false);
	let catalogSyncing = $state(false);
	let catalogMeta = $state<{
		syncedAt: string;
		totals: ContextualCatalogStore['totals'];
		sources: ContextualCatalogStore['sources'];
	} | null>(null);
	let catalogMatches = $state<ScoredContextualItem[]>([]);
	let pulledDids = $state<Record<string, boolean>>({});

	const PRESETS: Array<{
		label: string;
		title: string;
		arcStyle: ConceptArcStyle;
		minutes: number;
		group: string;
		concept: string;
	}> = [
		{
			label: 'Movie Night · Pre-Show',
			title: 'Movie Night Companion I · Cinema Doors & Opening Reel',
			arcStyle: 'movie_night_preshow',
			minutes: 25,
			group: 'Movie Night Companions',
			concept:
				'Warm-up opening reel before the main feature: cinematic trailers, retro/cyberpunk visualizers, and anticipation-building sci-fi and mythic music videos.'
		},
		{
			label: 'Tales & Visions Narrative',
			title: 'Movie Night Companion II · Tales & Visions Showcase',
			arcStyle: 'narrative_feature_companion',
			minutes: 30,
			group: 'Movie Night Companions',
			concept:
				'Story-driven short films, Lovecraftian horror mythos, surreal worlds, cyberpunk legends, and dramatic narrative music videos with strong cinematography.'
		},
		{
			label: 'Midnight Afterglow',
			title: 'Movie Night Companion III · After-Credits Midnight Drift',
			arcStyle: 'midnight_afterglow',
			minutes: 25,
			group: 'Movie Night Companions',
			concept:
				'Late-night after-credits wind-down: cosmic atmospheres, noir dreamscapes, hypnotic ambient visuals, and emotional soul/synthwave closers.'
		},
		{
			label: 'Fresh Unplayed Gems',
			title: 'Fresh Signal · Unplayed Gems Showcase',
			arcStyle: 'premiere_showcase',
			minutes: 30,
			group: '',
			concept:
				'Never-aired premieres and deeply rested catalog gems with strong visual polish and diverse creator voices.'
		}
	];

	function applyPreset(p: (typeof PRESETS)[number]) {
		title = p.title;
		arcStyle = p.arcStyle;
		targetMinutes = p.minutes;
		companionGroup = p.group;
		concept = p.concept;
		proposal = null;
		refinementTrace = null;
		enrichedStats = null;
		statusMessage = '';
	}

	async function runRefineV4(mode: 'preview' | 'create' | 'apply') {
		if (!concept.trim()) {
			statusTone = 'error';
			statusMessage = 'Enter a show concept or pick a preset first.';
			return;
		}
		if (mode === 'preview') refiningV4 = true;
		else applying = true;
		statusMessage = '';

		try {
			const res = await showCompilerApi.refineConceptV4({
				mode,
				compId: mode === 'apply' ? activeCompId ?? undefined : undefined,
				title: title.trim() || undefined,
				concept: concept.trim(),
				arcStyle,
				companionGroup: companionGroup.trim() || undefined,
				targetMinutes,
				preferFresh,
				includeRemoteCandidates,
				excludeCompIds: excludeExistingShows ? comps.map((c) => c.id) : undefined
			});
			if (!res.ok || !res.data.ok) {
				statusTone = 'error';
				statusMessage = res.data.error ?? 'Could not complete 3-round V4 refinement.';
				return;
			}
			proposal = res.data.proposal ?? null;
			refinementTrace = res.data.refinementTrace ?? res.data.proposal?.concept.refinementTrace ?? null;
			enrichedStats = res.data.enrichedLibraryStats ?? null;
			if (mode === 'preview') {
				statusTone = 'ok';
				statusMessage = `Built Version 4 after 3 review rounds: score ${refinementTrace?.initialScore ?? 0} → ${refinementTrace?.finalScore ?? 0}/100, ${refinementTrace?.totalNewChallengersEvaluated ?? 0} fresh challengers, ${refinementTrace?.totalClipsAnalyzed ?? 0} deep-analyzed.`;
			} else if (res.data.compilation?.id) {
				statusTone = 'ok';
				statusMessage = `Saved Version 4 (${refinementTrace?.roundsCompleted ?? 3} rounds) to ${res.data.compilation.id} (${res.data.compilation.title}).`;
				await onDraftMaterialized(
					res.data.compilation.id,
					res.data.compilation.title,
					res.data.revision ?? 0
				);
			}
		} catch (err) {
			statusTone = 'error';
			statusMessage = err instanceof Error ? err.message : '3-round V4 refinement failed.';
		} finally {
			refiningV4 = false;
			applying = false;
		}
	}

	async function runDraft(mode: 'preview' | 'create' | 'apply') {
		if (!concept.trim()) {
			statusTone = 'error';
			statusMessage = 'Enter a show concept or pick a preset first.';
			return;
		}
		if (mode === 'preview') drafting = true;
		else applying = true;
		statusMessage = '';

		try {
			const res = await showCompilerApi.draftFromConcept({
				mode,
				compId: mode === 'apply' ? activeCompId ?? undefined : undefined,
				title: title.trim() || undefined,
				concept: concept.trim(),
				arcStyle,
				companionGroup: companionGroup.trim() || undefined,
				targetMinutes,
				preferFresh,
				includeRemoteCandidates,
				excludeCompIds: excludeExistingShows ? comps.map((c) => c.id) : undefined
			});
			if (!res.ok || !res.data.ok) {
				statusTone = 'error';
				statusMessage = res.data.error ?? 'Could not build concept draft.';
				return;
			}
			proposal = res.data.proposal ?? null;
			if (mode === 'preview') {
				statusTone = 'ok';
				statusMessage = `Drafted ${proposal?.stats.trackCount ?? 0} tracks (${proposal?.estimatedMinutes ?? 0}m) from ${proposal?.stats.candidatePoolSize ?? 0} eligible clips.`;
			} else if (res.data.compilation?.id) {
				statusTone = 'ok';
				statusMessage = `${mode === 'create' ? 'Created' : 'Updated'} ${res.data.compilation.id} (${res.data.compilation.title}).`;
				await onDraftMaterialized(
					res.data.compilation.id,
					res.data.compilation.title,
					res.data.revision ?? 0
				);
			}
		} catch (err) {
			statusTone = 'error';
			statusMessage = err instanceof Error ? err.message : 'Concept draft failed.';
		} finally {
			drafting = false;
			applying = false;
		}
	}

	async function pullRemoteList(contentDids: string[]) {
		if (contentDids.length === 0) return;
		pulling = true;
		try {
			const res = await showCompilerApi.pullRemoteClips({ contentDids });
			if (res.ok && res.data.ok) {
				const next = { ...pulledDids };
				for (const d of contentDids) next[d] = true;
				pulledDids = next;
				statusTone = 'ok';
				statusMessage = `Queued ${res.data.added ?? 0} remote video(s) for local download (${res.data.skipped ?? 0} already queued/local).`;
			} else {
				statusTone = 'error';
				statusMessage = res.data.message ?? res.data.code ?? 'Could not queue remote download.';
			}
		} catch (err) {
			statusTone = 'error';
			statusMessage = err instanceof Error ? err.message : 'Download enqueue failed.';
		} finally {
			pulling = false;
		}
	}

	async function loadContextualCatalog(forceRefresh = false) {
		if (forceRefresh) catalogSyncing = true;
		else catalogLoading = true;
		try {
			const res = await showCompilerApi.fetchContextualCatalog({
				q: catalogQuery.trim() || undefined,
				availability: availabilityFilter,
				format: formatFilter,
				neverAiredOnly,
				refresh: forceRefresh,
				limit: 60
			});
			if (res.ok && res.data.ok) {
				catalogMeta = {
					syncedAt: res.data.syncedAt,
					totals: res.data.totals,
					sources: res.data.sources
				};
				catalogMatches = res.data.matches ?? [];
			}
		} finally {
			catalogLoading = false;
			catalogSyncing = false;
		}
	}

	$effect(() => {
		if (open && tab === 'catalog' && !catalogMeta && !catalogLoading) {
			void loadContextualCatalog(false);
		}
	});
</script>

{#if open}
	<div
		class="drawer-backdrop"
		role="presentation"
		onclick={(e) => {
			if (e.target === e.currentTarget) onClose();
		}}
	>
		<div
			class="concept-drawer"
			role="dialog"
			aria-modal="true"
			aria-label="Concept Architect and Full Contextual Catalog"
			data-oaei-target="compiler-concept-architect"
			data-oaei-drawer-open="true"
		>
			<header class="drawer-head">
				<div class="drawer-title-group">
					<span class="drawer-kicker">
						<StudioIcon name="sparkles" size={14} />
						Show Compiler Intelligence
					</span>
					<h2>Concept Architect &amp; All-Sources Catalog</h2>
				</div>
				<div class="drawer-head-actions">
					{#if onOpenCodrive}
						<button
							type="button"
							class="btn-ghost btn-sm"
							onclick={() =>
								onOpenCodrive?.(
									concept.trim()
										? `Refine this concept brief and draft a ${targetMinutes}m show (${arcStyle}): ${concept.trim()}`
										: activeCompId
											? `Analyze and suggest fresh tracks for ${activeCompId} using the all-sources catalog`
											: 'Draft a themed compilation from unplayed gems across the all-sources catalog'
								)}
						>
							AI Co-Drive
						</button>
					{/if}
					<button type="button" class="btn-mini" onclick={onClose} aria-label="Close drawer">
						<StudioIcon name="close" size={15} />
					</button>
				</div>
			</header>

			<nav class="drawer-tabs" aria-label="Concept Architect sections">
				<button
					type="button"
					class="drawer-tab"
					class:active={tab === 'concept'}
					onclick={() => (tab = 'concept')}
				>
					Concept Draft
				</button>
				<button
					type="button"
					class="drawer-tab"
					class:active={tab === 'catalog'}
					onclick={() => {
						tab = 'catalog';
						if (!catalogMeta) void loadContextualCatalog(false);
					}}
				>
					All-Sources Catalog
					{#if catalogMeta}
						<span class="tab-count">{catalogMeta.totals.total}</span>
					{/if}
				</button>
			</nav>

			{#if statusMessage}
				<div
					class="status-banner drawer-banner"
					class:ok={statusTone === 'ok'}
					class:error={statusTone === 'error'}
					role="status"
				>
					{statusMessage}
				</div>
			{/if}

			<div class="drawer-body">
				{#if tab === 'concept'}
					<div class="preset-row">
						{#each PRESETS as preset (preset.label)}
							<button
								type="button"
								class="preset-chip"
								onclick={() => applyPreset(preset)}
							>
								{preset.label}
							</button>
						{/each}
					</div>

					<div class="form-grid">
						<label class="field">
							<span>Creative concept &amp; narrative brief</span>
							<textarea
								rows="3"
								bind:value={concept}
								placeholder="Describe the theme, narrative mood, visual world, or movie-night companion role…"
							></textarea>
						</label>

						<div class="field-row">
							<label class="field">
								<span>Draft title (optional)</span>
								<input
									type="text"
									bind:value={title}
									placeholder="Auto-titled from concept if blank"
								/>
							</label>
							<label class="field compact">
								<span>Target runtime</span>
								<select bind:value={targetMinutes}>
									<option value={20}>20 min</option>
									<option value={25}>25 min</option>
									<option value={30}>30 min</option>
									<option value={45}>45 min</option>
									<option value={60}>60 min</option>
								</select>
							</label>
						</div>

						<div class="field-row">
							<label class="field">
								<span>Pacing arc</span>
								<select bind:value={arcStyle}>
									<option value="movie_night_preshow">Movie Night · Pre-Show Warm-Up</option>
									<option value="narrative_feature_companion">Narrative &amp; Cinema Showcase</option>
									<option value="midnight_afterglow">Midnight Afterglow Wind-Down</option>
									<option value="premiere_showcase">Fresh Premieres &amp; Unplayed</option>
									<option value="high_voltage_peak">High Voltage Peak</option>
									<option value="balanced_journey">Balanced Journey</option>
								</select>
							</label>
							<label class="field">
								<span>Companion series tag (optional)</span>
								<input
									type="text"
									bind:value={companionGroup}
									placeholder="e.g. Movie Night · Dec 5"
								/>
							</label>
						</div>

						<div class="toggle-row">
							<label class="check-pill">
								<input type="checkbox" bind:checked={preferFresh} />
								<span>Prefer never-aired &amp; rested</span>
							</label>
							<label class="check-pill">
								<input type="checkbox" bind:checked={excludeExistingShows} />
								<span>Zero overlap with existing shows</span>
							</label>
							<label class="check-pill">
								<input type="checkbox" bind:checked={includeRemoteCandidates} />
								<span>Surface remote pull gems</span>
							</label>
						</div>

						<div class="action-row">
							<button
								type="button"
								class="btn-primary"
								disabled={refiningV4 || drafting || applying || !concept.trim()}
								onclick={() => void runRefineV4('preview')}
								title="Runs Seed V1 + 3 review rounds with deep visual/audio analysis and fresh challengers on every round, presenting Version 4 as your first draft"
							>
								{refiningV4 ? 'Running 3 Review Rounds → V4…' : 'Build V4 Draft (3 Review Rounds)'}
							</button>
							<button
								type="button"
								class="btn-ghost"
								disabled={refiningV4 || drafting || applying || !concept.trim()}
								onclick={() => void runDraft('preview')}
							>
								{drafting ? 'Previewing…' : 'Fast 1-Pass Preview'}
							</button>
							{#if proposal && !readOnly}
								<button
									type="button"
									class="btn-ghost"
									disabled={applying || refiningV4}
									onclick={() =>
										void (refinementTrace ? runRefineV4('create') : runDraft('create'))}
								>
									{applying ? 'Saving…' : refinementTrace ? 'Create V4 Show' : 'Create New Draft Show'}
								</button>
								{#if activeCompId}
									<button
										type="button"
										class="btn-ghost"
										disabled={applying || refiningV4}
										onclick={() =>
											void (refinementTrace ? runRefineV4('apply') : runDraft('apply'))}
									>
										Apply {refinementTrace ? 'V4 ' : ''}to {activeCompId}
									</button>
								{/if}
							{/if}
						</div>
					</div>

					{#if proposal}
						<section class="proposal-card">
							<header class="proposal-head">
								<div>
									<h3>
										{proposal.title}
										{#if refinementTrace}
											<span class="v4-pill">V{refinementTrace.version} · {refinementTrace.roundsCompleted} Rounds</span>
										{/if}
									</h3>
									<p class="proposal-notes">{proposal.concept.curatorialNotes}</p>
								</div>
								<span class="mono-pill">
									{proposal.stats.trackCount} tracks · {formatDuration(proposal.estimatedSeconds)}
								</span>
							</header>

							{#if refinementTrace}
								<div class="trace-box">
									<div class="trace-summary">
										<span>Score <strong>{refinementTrace.initialScore} → {refinementTrace.finalScore}/100</strong></span>
										<span><strong>{refinementTrace.totalNewChallengersEvaluated}</strong> fresh challengers</span>
										<span><strong>{refinementTrace.totalClipsAnalyzed}</strong> v2 visual analyzed</span>
										{#if enrichedStats}
											<span><strong>{enrichedStats.totalEntries}</strong> in Living Library</span>
										{/if}
									</div>
									<div class="trace-rounds">
										{#each refinementTrace.rounds as r (r.round)}
											<div class="trace-round-row">
												<span class="round-tag">R{r.round} → V{r.resultingVersion}</span>
												<div class="round-copy">
													<strong>{r.focus}</strong>
													<span>{r.summary}</span>
													{#if r.swaps.length > 0}
														<span class="round-swaps">
															{r.swaps
																.map((s) => `+ ${s.inTitle} (replacing ${s.outTitle})`)
																.join(' · ')}
														</span>
													{/if}
												</div>
											</div>
										{/each}
									</div>
								</div>
							{/if}

							<div class="slot-list">
								{#each proposal.slots as slot (slot.localCatalogId)}
									<div class="slot-row">
										<span class="slot-idx">{String(slot.slot).padStart(2, '0')}</span>
										<div class="slot-main">
											<div class="slot-title-line">
												<strong>{slot.title}</strong>
												<span class="beat-pill">{slot.beat}</span>
												{#if slot.visualTone}
													<span class="meta-pill">{slot.visualTone.replace(/_/gu, ' ')}</span>
												{/if}
												{#if slot.visualPacing}
													<span class="meta-pill">{slot.visualPacing}</span>
												{/if}
												{#if slot.neverAired}
													<span class="fresh-pill">Fresh</span>
												{:else if slot.daysSinceLastAired !== null}
													<span class="meta-pill">{Math.round(slot.daysSinceLastAired)}d rested</span>
												{/if}
											</div>
											<div class="slot-sub">
												{slot.creatorName} · {slot.rationale}
											</div>
										</div>
										<span class="slot-dur">{formatDuration(slot.durationSeconds)}</span>
									</div>
								{/each}
							</div>

							{#if proposal.remoteRecommendations.length > 0}
								<div class="remote-section">
									<div class="remote-head">
										<strong>Remote Catalog Gems ({proposal.remoteRecommendations.length})</strong>
										<button
											type="button"
											class="btn-mini"
											disabled={pulling}
											onclick={() =>
												void pullRemoteList(
													proposal!.remoteRecommendations.map((r) => r.contentDid)
												)}
										>
											{pulling ? 'Queuing…' : 'Pull All to Local'}
										</button>
									</div>
									{#each proposal.remoteRecommendations as rec (rec.contentDid)}
										<div class="remote-row">
											<div class="remote-info">
												<strong>{rec.title}</strong>
												<span>
													{rec.creatorName} · {rec.sourceName} · {rec.rationale}
												</span>
											</div>
											<button
												type="button"
												class="btn-mini"
												disabled={pulling || Boolean(pulledDids[rec.contentDid])}
												onclick={() => void pullRemoteList([rec.contentDid])}
											>
												{pulledDids[rec.contentDid] ? 'Queued' : 'Pull'}
											</button>
										</div>
									{/each}
								</div>
							{/if}
						</section>
					{/if}
				{:else}
					<div class="catalog-toolbar">
						<div class="field-row">
							<input
								type="search"
								class="catalog-search"
								bind:value={catalogQuery}
								placeholder="Search concept, narrative, creator, theme, mood across all 5 sources…"
								onkeydown={(e) => {
									if (e.key === 'Enter') void loadContextualCatalog(false);
								}}
							/>
							<button
								type="button"
								class="btn-primary btn-sm"
								disabled={catalogLoading}
								onclick={() => void loadContextualCatalog(false)}
							>
								Search
							</button>
							<button
								type="button"
								class="btn-ghost btn-sm"
								disabled={catalogSyncing}
								onclick={() => void loadContextualCatalog(true)}
								title="Resync all 5 remote sources, local library, play history & SIGNAL dossiers"
							>
								{catalogSyncing ? 'Syncing…' : 'Sync All'}
							</button>
						</div>
						<div class="field-row">
							<select
								bind:value={availabilityFilter}
								onchange={() => void loadContextualCatalog(false)}
							>
								<option value="all">All availability</option>
								<option value="local_ready">Local Ready</option>
								<option value="local_pending_approval">Local Pending Approval</option>
								<option value="remote_downloadable">Remote Downloadable</option>
							</select>
							<select bind:value={formatFilter} onchange={() => void loadContextualCatalog(false)}>
								<option value="all">All formats</option>
								<option value="narrative_or_film">Narrative &amp; Short Film</option>
								<option value="short_film">Short Film</option>
								<option value="trailer">Trailer / Teaser</option>
								<option value="music_video">Music Video</option>
							</select>
							<label class="check-pill">
								<input
									type="checkbox"
									bind:checked={neverAiredOnly}
									onchange={() => void loadContextualCatalog(false)}
								/>
								<span>Never aired</span>
							</label>
						</div>
						{#if catalogMeta}
							<div class="catalog-summary-strip">
								<span><strong>{catalogMeta.totals.total}</strong> total mapped</span>
								<span><strong>{catalogMeta.totals.localReady}</strong> local ready</span>
								<span><strong>{catalogMeta.totals.remoteDownloadable}</strong> remote pullable</span>
								<span><strong>{catalogMeta.totals.narrativeOrFilm}</strong> narrative/film</span>
								<span><strong>{catalogMeta.totals.withVisualAnalysis ?? 0}</strong> v2 visual</span>
								<span><strong>{catalogMeta.totals.enrichedLibraryCount ?? 0}</strong> enriched</span>
							</div>
						{/if}
					</div>

					<div class="catalog-results">
						{#if catalogLoading}
							<p class="empty-note">Querying unified contextual catalog…</p>
						{:else if catalogMatches.length === 0}
							<p class="empty-note">No items matched those contextual filters.</p>
						{:else}
							{#each catalogMatches as match (match.item.key)}
								{@const it = match.item}
								<div class="ctx-row">
									<div class="ctx-main">
										<div class="ctx-title-line">
											<strong>{it.title}</strong>
											<span
												class="avail-pill"
												class:ready={it.availability === 'local_ready'}
												class:remote={it.availability === 'remote_downloadable'}
												class:warn={it.availability === 'remote_grant_required' ||
													it.availability === 'local_pending_approval'}
											>
												{it.availability === 'local_ready'
													? 'Local Ready'
													: it.availability === 'local_pending_approval'
														? 'In Review'
														: it.availability === 'remote_downloadable'
															? 'Remote'
															: 'Grant Needed'}
											</span>
											<span class="meta-pill">{it.format.replace(/_/gu, ' ')}</span>
											{#if it.visualTone}
												<span class="meta-pill">{it.visualTone.replace(/_/gu, ' ')}</span>
											{/if}
											{#if it.visualPacing}
												<span class="meta-pill">{it.visualPacing}</span>
											{/if}
										</div>
										<div class="ctx-sub">
											{it.creatorName}
											{#if it.durationSeconds} · {formatDuration(it.durationSeconds)}{/if}
											{#if it.neverAired} · Never aired{:else if it.airingCount > 0} · {it.airingCount} plays{/if}
											{#if it.themes.length > 0} · {it.themes.slice(0, 3).join(', ')}{/if}
										</div>
										{#if match.reasons.length > 0}
											<div class="ctx-reasons">{match.reasons.join(' · ')}</div>
										{/if}
									</div>
									<div class="ctx-actions">
										{#if it.availability === 'local_ready' && it.localCatalogId && !readOnly}
											<button
												type="button"
												class="btn-mini"
												onclick={() => onAddLocalClip(it.localCatalogId!)}
											>
												+ Add
											</button>
										{:else if it.availability === 'remote_downloadable' && it.contentDid}
											<button
												type="button"
												class="btn-mini"
												disabled={pulling || Boolean(pulledDids[it.contentDid])}
												onclick={() => void pullRemoteList([it.contentDid!])}
											>
												{pulledDids[it.contentDid] ? 'Queued' : 'Pull'}
											</button>
										{/if}
									</div>
								</div>
							{/each}
						{/if}
					</div>
				{/if}
			</div>
		</div>
	</div>
{/if}

<style>
	.drawer-backdrop {
		position: fixed;
		inset: 0;
		background: var(--color-surface-scrim);
		z-index: var(--z-drawer);
		display: flex;
		justify-content: flex-end;
	}
	.concept-drawer {
		width: min(640px, 96vw);
		height: 100%;
		background: var(--color-surface-card);
		border-left: 1px solid var(--color-border-strong);
		box-shadow: var(--shadow-lg);
		z-index: var(--z-drawer-panel);
		display: flex;
		flex-direction: column;
		overflow: hidden;
	}
	.drawer-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-4);
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.drawer-title-group {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		min-width: 0;
	}
	.drawer-kicker {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--color-brand-accent);
	}
	.drawer-head h2 {
		margin: 0;
		font-size: var(--text-md);
		color: var(--color-text-primary);
	}
	.drawer-head-actions {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}
	.drawer-tabs {
		display: flex;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-4);
		border-bottom: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
	}
	.drawer-tab {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-1) var(--space-3);
		border-radius: var(--radius-md);
		border: 1px solid transparent;
		background: transparent;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
	}
	.drawer-tab.active {
		background: var(--color-surface-card);
		border-color: var(--color-border-tint-violet);
		color: var(--color-text-primary);
	}
	.tab-count {
		padding: 0 var(--space-1);
		border-radius: var(--radius-full);
		background: var(--color-surface-tint-violet-subtle);
		color: var(--color-brand-accent);
		font-size: var(--text-2xs);
		font-family: var(--font-mono);
	}
	.drawer-banner {
		margin: var(--space-3) var(--space-4) 0;
	}
	.drawer-body {
		flex: 1;
		overflow-y: auto;
		padding: var(--space-4);
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}
	.preset-row {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
	.preset-chip {
		padding: var(--space-1) var(--space-3);
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-tint-violet);
		background: var(--color-surface-tint-violet-subtle);
		color: var(--color-brand-accent);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
	}
	.preset-chip:hover {
		background: var(--color-surface-tint-violet);
	}
	.form-grid {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	.field {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		flex: 1;
		min-width: 0;
	}
	.field.compact {
		flex: 0 0 120px;
	}
	.field > span {
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		color: var(--color-text-secondary);
	}
	.field input,
	.field select,
	.field textarea,
	.catalog-toolbar input,
	.catalog-toolbar select {
		width: 100%;
		padding: var(--space-2);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
		font-family: inherit;
	}
	.field-row {
		display: flex;
		gap: var(--space-2);
		align-items: flex-end;
	}
	.toggle-row {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
	.check-pill {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		cursor: pointer;
	}
	.action-row {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		align-items: center;
	}
	.proposal-card {
		border: 1px solid var(--color-border-tint-violet);
		border-radius: var(--radius-lg);
		background: var(--color-surface-raised);
		padding: var(--space-3);
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	.proposal-head {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		gap: var(--space-2);
	}
	.proposal-head h3 {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-primary);
	}
	.proposal-notes {
		margin: var(--space-1) 0 0;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.mono-pill {
		flex-shrink: 0;
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-full);
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-border-subtle);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		color: var(--color-text-primary);
	}
	.slot-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}
	.slot-row,
	.remote-row,
	.ctx-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2);
		border-radius: var(--radius-md);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
	}
	.slot-idx {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		color: var(--color-text-faint);
		width: 20px;
		text-align: center;
	}
	.slot-main,
	.remote-info,
	.ctx-main {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}
	.slot-title-line,
	.ctx-title-line {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		flex-wrap: wrap;
	}
	.slot-title-line strong,
	.remote-info strong,
	.ctx-title-line strong {
		font-size: var(--text-xs);
		color: var(--color-text-primary);
	}
	.slot-sub,
	.remote-info span,
	.ctx-sub {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.ctx-reasons {
		font-size: var(--text-2xs);
		color: var(--color-brand-accent);
	}
	.slot-dur {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
		font-variant-numeric: tabular-nums;
	}
	.beat-pill,
	.fresh-pill,
	.meta-pill,
	.avail-pill {
		padding: 0 var(--space-2);
		border-radius: var(--radius-full);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
	}
	.beat-pill {
		background: var(--color-surface-tint-violet-subtle);
		color: var(--color-brand-accent);
	}
	.fresh-pill,
	.avail-pill.ready {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}
	.avail-pill.remote {
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}
	.avail-pill.warn {
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}
	.meta-pill {
		background: var(--color-surface-sunken);
		color: var(--color-text-muted);
	}
	.remote-section {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding-top: var(--space-2);
		border-top: 1px solid var(--color-border-subtle);
	}
	.remote-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: var(--text-xs);
		color: var(--color-text-primary);
	}
	.catalog-toolbar {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.catalog-search {
		flex: 1;
	}
	.catalog-summary-strip {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3);
		padding: var(--space-2);
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.catalog-summary-strip strong {
		color: var(--color-text-primary);
		font-family: var(--font-mono);
	}
	.catalog-results {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.ctx-actions {
		flex-shrink: 0;
	}
	.btn-sm {
		padding: var(--space-1) var(--space-2);
		font-size: var(--text-xs);
	}
	.empty-note {
		margin: var(--space-4) 0;
		text-align: center;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}
	.v4-pill {
		display: inline-flex;
		align-items: center;
		margin-left: var(--space-2);
		padding: 1px var(--space-2);
		border-radius: var(--radius-pill);
		font-size: var(--text-2xs);
		font-family: var(--font-mono);
		color: var(--color-brand-accent);
		background: var(--color-brand-accent-tint);
		border: 1px solid var(--color-border-accent);
		vertical-align: middle;
	}
	.trace-box {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-2);
		border-radius: var(--radius-md);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
	}
	.trace-summary {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3);
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.trace-summary strong {
		color: var(--color-text-primary);
		font-family: var(--font-mono);
	}
	.trace-rounds {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}
	.trace-round-row {
		display: flex;
		align-items: flex-start;
		gap: var(--space-2);
		padding-top: var(--space-1);
		border-top: 1px solid var(--color-border-subtle);
		font-size: var(--text-2xs);
	}
	.round-tag {
		flex-shrink: 0;
		padding: 1px var(--space-1);
		border-radius: var(--radius-sm);
		background: var(--color-surface-sunken);
		color: var(--color-brand-accent);
		font-family: var(--font-mono);
		font-weight: var(--weight-semibold);
	}
	.round-copy {
		display: flex;
		flex-direction: column;
		gap: 2px;
		color: var(--color-text-secondary);
		min-width: 0;
	}
	.round-copy strong {
		color: var(--color-text-primary);
	}
	.round-swaps {
		color: var(--color-text-muted);
	}
</style>
