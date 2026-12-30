<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { publishOperatorContext } from '$lib/agent/telemetry';
	import { releaseMediaOnDestroy } from '$lib/studio/media-cleanup';
	import {
		formatDuration,
		showCompilerApi,
		type BuilderPoolConfig,
		type BuilderPoolEvaluation,
		type CompilationRecord,
		type ConceptArcStyle,
		type ConceptDraftProposal,
		type ContextualCatalogItem
	} from '$lib/show-compiler/client';
	import { formatDraftFreshness } from '$lib/show-compiler/draft-freshness';

	interface Props {
		comps: CompilationRecord[];
		onMaterialized?: (compId: string) => void;
		onStatus?: (message: string, tone?: 'info' | 'ok' | 'warn' | 'err') => void;
	}

	let { comps, onMaterialized, onStatus }: Props = $props();

	let loading = $state(true);
	let evaluating = $state(false);
	let savingConfig = $state(false);
	let syncingCatalog = $state(false);
	let deepAnalyzing = $state(false);
	let drafting = $state(false);
	let draftProgress = $state('');
	let pullingDids = $state<string[]>([]);
	let materializingIdx = $state<number | null>(null);
	let errorMsg = $state<string | null>(null);
	let lastSavedConfigJson = $state('');
	let evalSeq = 0;
	let evalDebounceTimer: ReturnType<typeof setTimeout> | null = null;

	// Shared Builder Config (persisted via GET/PUT /builder-config, synced with Co-Drive MCP)
	let config = $state<BuilderPoolConfig>({
		onlyPlayableOnDisk: true,
		requireApproved: true,
		requireDeepAnalyzed: false,
		sourceIds: [],
		uploadedAfter: null,
		uploadedBefore: null,
		explicitMax: 'clean',
		excludeTrailers: true,
		excludeMoods: [],
		excludeTags: [],
		excludeCreators: ['Paradox'],
		requiredFormats: {},
		mustIncludeIds: [],
		hideSourceLocations: true
	});

	// Creative brief & drafting parameters
	let concept = $state(
		'Upbeat, festive holiday AI music video compilation with bright joyful energy and a heartwarming holiday short film centerpiece.'
	);
	let draftTitle = $state('');
	let targetMinutes = $state(30);
	let arcStyle = $state<ConceptArcStyle>('balanced_journey');
	let excludeCompMode = $state<'none' | 'all_existing' | 'custom'>('none');
	let customExcludedComps = $state<string[]>([]);
	let requiredShortFilms = $state(1);

	// Interactive chip inputs
	let newExcludedCreator = $state('');
	let newExcludedMood = $state('');

	// Live evaluated pool state
	let pool = $state<BuilderPoolEvaluation | null>(null);
	let catalogSyncedAt = $state<string | null>(null);
	let poolTab = $state<'eligible' | 'remote' | 'excluded'>('eligible');
	let searchQuery = $state('');
	let sortBy = $state<'uploaded_desc' | 'uploaded_asc' | 'duration' | 'energy' | 'title'>('uploaded_desc');
	let previewItem = $state<ContextualCatalogItem | null>(null);
	let previewVideoError = $state(false);
	let previewVideoRetry = $state(0);

	$effect(() => {
		void previewItem?.localCatalogId;
		previewVideoError = false;
		previewVideoRetry = 0;
	});

	// Multi-option drafts (A / B / C)
	let draftOptions = $state<Array<{ label: string; proposal: ConceptDraftProposal }>>([]);
	let activeOptionIdx = $state(0);

	const filteredEligible = $derived.by(() => {
		const items = pool?.eligible ?? [];
		const q = searchQuery.trim().toLowerCase();
		const matched = q
			? items.filter(
					(i) =>
						i.title.toLowerCase().includes(q) ||
						i.creatorName.toLowerCase().includes(q) ||
						(i.oneLinePitch ?? '').toLowerCase().includes(q) ||
						i.tags.some((t) => t.toLowerCase().includes(q)) ||
						i.moods.some((m) => m.toLowerCase().includes(q))
				)
			: items;
		return [...matched].sort((a, b) => {
			if (sortBy === 'uploaded_desc') {
				return (Date.parse(b.uploadedAt ?? '') || 0) - (Date.parse(a.uploadedAt ?? '') || 0);
			}
			if (sortBy === 'uploaded_asc') {
				return (
					(Date.parse(a.uploadedAt ?? '') || Number.MAX_SAFE_INTEGER) -
					(Date.parse(b.uploadedAt ?? '') || Number.MAX_SAFE_INTEGER)
				);
			}
			if (sortBy === 'duration') {
				return (b.durationSeconds ?? 0) - (a.durationSeconds ?? 0);
			}
			if (sortBy === 'energy') {
				return (b.energy ?? 0) - (a.energy ?? 0);
			}
			return a.title.localeCompare(b.title);
		});
	});

	const filteredRemote = $derived.by(() => {
		const items = pool?.remoteEligible ?? [];
		const q = searchQuery.trim().toLowerCase();
		if (!q) return items;
		return items.filter(
			(i) =>
				i.title.toLowerCase().includes(q) ||
				i.creatorName.toLowerCase().includes(q) ||
				i.primarySourceName.toLowerCase().includes(q)
		);
	});

	const totalExcludedCount = $derived(
		Object.values(pool?.excludedCounts ?? {}).reduce((sum, n) => sum + Number(n || 0), 0)
	);

	const deepCoveragePct = $derived.by(() => {
		const total = pool?.deepCoverage?.totalEligible ?? 0;
		if (total === 0) return 0;
		return Math.round(((pool?.deepCoverage?.deepAnalyzed ?? 0) / total) * 100);
	});

	const activeOption = $derived(draftOptions[activeOptionIdx] ?? null);

	function buildExcludeCompIds(): string[] | 'all_existing' | undefined {
		if (excludeCompMode === 'all_existing') return 'all_existing';
		if (excludeCompMode === 'custom' && customExcludedComps.length > 0) {
			return [...customExcludedComps];
		}
		return undefined;
	}

	function effectiveConfigPayload(): BuilderPoolConfig {
		const nextRequired: BuilderPoolConfig['requiredFormats'] = { ...(config.requiredFormats ?? {}) };
		if (requiredShortFilms > 0) {
			nextRequired.short_film = requiredShortFilms;
		} else {
			delete nextRequired.short_film;
		}
		return {
			...config,
			requiredFormats: nextRequired
		};
	}

	const configDirty = $derived(
		Boolean(lastSavedConfigJson) && JSON.stringify(effectiveConfigPayload()) !== lastSavedConfigJson
	);

	function scheduleEvaluation() {
		if (evalDebounceTimer) clearTimeout(evalDebounceTimer);
		evalDebounceTimer = setTimeout(() => {
			evalDebounceTimer = null;
			void runEvaluation();
		}, 160);
	}

	async function loadConfigAndEvaluate(refreshCatalog = false): Promise<void> {
		evaluating = true;
		errorMsg = null;
		try {
			const cfgRes = await showCompilerApi.getBuilderConfig();
			if (cfgRes.ok && cfgRes.data.config) {
				config = { ...config, ...cfgRes.data.config };
				requiredShortFilms = Number(cfgRes.data.config.requiredFormats?.short_film ?? 0);
				lastSavedConfigJson = JSON.stringify(effectiveConfigPayload());
			}
			await runEvaluation({ refreshCatalog, persistConfig: false });
		} catch (err) {
			errorMsg = err instanceof Error ? err.message : 'Failed to load builder pool';
		} finally {
			loading = false;
			evaluating = false;
		}
	}

	async function runEvaluation(opts?: {
		refreshCatalog?: boolean;
		persistConfig?: boolean;
	}): Promise<void> {
		const seq = ++evalSeq;
		evaluating = true;
		errorMsg = null;
		try {
			const payload = effectiveConfigPayload();
			const res = await showCompilerApi.evaluateBuilderPool({
				...payload,
				concept,
				excludeCompIds: buildExcludeCompIds(),
				persistConfig: opts?.persistConfig === true,
				refreshCatalog: opts?.refreshCatalog === true,
				revealSourceLocations: config.hideSourceLocations === false
			});
			if (seq !== evalSeq) return;
			if (!res.ok || !res.data.ok) {
				errorMsg = res.data.error || 'Could not evaluate candidate pool';
				return;
			}
			pool = {
				eligible: res.data.eligible ?? [],
				remoteEligible: res.data.remoteEligible ?? [],
				excludedCounts: res.data.excludedCounts ?? {},
				excludedSample: res.data.excludedSample ?? [],
				deepCoverage: res.data.deepCoverage,
				sourcesBreakdown: res.data.sourcesBreakdown ?? []
			};
			catalogSyncedAt = res.data.catalogSyncedAt ?? null;
			publishOperatorContext({
				station: 'compiler',
				subTab: 'builder',
				filter: poolTab,
				search: searchQuery.trim() || null
			});
		} catch (err) {
			if (seq === evalSeq) {
				errorMsg = err instanceof Error ? err.message : 'Pool evaluation failed';
			}
		} finally {
			if (seq === evalSeq) {
				evaluating = false;
			}
		}
	}

	async function handleSaveSharedConfig(): Promise<void> {
		savingConfig = true;
		try {
			const payload = effectiveConfigPayload();
			const res = await showCompilerApi.saveBuilderConfig(payload);
			if (res.ok && res.data.ok) {
				config = res.data.config;
				lastSavedConfigJson = JSON.stringify(effectiveConfigPayload());
				onStatus?.('Saved shared Builder rules — Co-Drive & Studio are now in sync.', 'ok');
				await runEvaluation();
			} else {
				errorMsg = res.data.error || 'Failed to save builder config';
			}
		} finally {
			savingConfig = false;
		}
	}

	async function handleSyncCatalog(): Promise<void> {
		syncingCatalog = true;
		try {
			const res = await showCompilerApi.syncContextualCatalog();
			if (res.ok && res.data.ok) {
				onStatus?.(
					`Synced catalog: ${res.data.totals.playableOnDisk ?? 0} playable, ${res.data.totals.deepAnalyzed ?? 0} deep-analyzed.`,
					'ok'
				);
				await runEvaluation();
			}
		} finally {
			syncingCatalog = false;
		}
	}

	async function handleDeepAnalyzeUnscanned(): Promise<void> {
		const missing = pool?.deepCoverage?.missingDeepKeys ?? [];
		if (missing.length === 0) {
			onStatus?.('Every eligible clip in this pool is already deep-analyzed!', 'ok');
			return;
		}
		deepAnalyzing = true;
		onStatus?.(`Deep-analyzing ${Math.min(15, missing.length)} unscanned clip(s) (Whisper + Visual v2)…`, 'info');
		try {
			const res = await showCompilerApi.deepAnalyzeCatalog({
				scope: 'all',
				sortOrder: 'chronological_asc',
				limit: Math.min(15, missing.length),
				concurrency: 2,
				includeWhisper: true,
				includeContactSheet: true,
				itemKeys: missing.slice(0, 15)
			});
			if (res.ok && res.data.ok) {
				onStatus?.(
					`Deep-analyzed ${res.data.succeededCount ?? 0}/${res.data.processedCount ?? 0} video(s). Refreshing pool…`,
					'ok'
				);
				await showCompilerApi.syncContextualCatalog();
				await runEvaluation();
			} else {
				errorMsg = res.data.error || 'Deep analysis failed';
			}
		} finally {
			deepAnalyzing = false;
		}
	}

	function applyPreset(preset: 'holiday_clean' | 'dec21_fresh' | 'historical' | 'movie_night'): void {
		if (preset === 'holiday_clean') {
			concept =
				'Upbeat, festive holiday AI music video compilation with joyful energy and a heartwarming holiday short film.';
			arcStyle = 'balanced_journey';
			config = {
				...config,
				onlyPlayableOnDisk: true,
				requireApproved: true,
				explicitMax: 'clean',
				excludeTrailers: true,
				excludeMoods: ['dark'],
				excludeCreators: ['Paradox'],
				uploadedAfter: null,
				uploadedBefore: null
			};
			requiredShortFilms = 1;
		} else if (preset === 'dec21_fresh') {
			concept = 'Fresh broadcast showcase highlighting brand-new verified uploads from December 21 onward.';
			arcStyle = 'premiere_showcase';
			config = {
				...config,
				onlyPlayableOnDisk: true,
				requireApproved: true,
				explicitMax: 'clean',
				excludeTrailers: true,
				excludeMoods: [],
				excludeCreators: ['Paradox'],
				uploadedAfter: '2026-12-21',
				uploadedBefore: null
			};
			requiredShortFilms = 0;
		} else if (preset === 'historical') {
			concept = 'AI Music Video Show historical catalog retrospective featuring classic gems across eras.';
			arcStyle = 'balanced_journey';
			config = {
				...config,
				onlyPlayableOnDisk: true,
				requireApproved: true,
				explicitMax: 'mild',
				excludeTrailers: true,
				excludeMoods: [],
				excludeCreators: ['Paradox'],
				uploadedAfter: null,
				uploadedBefore: null
			};
			requiredShortFilms = 0;
		} else {
			concept = 'Cinematic movie-night anthology pairing narrative short films with atmospheric music videos.';
			arcStyle = 'narrative_feature_companion';
			config = {
				...config,
				onlyPlayableOnDisk: true,
				requireApproved: true,
				explicitMax: 'mild',
				excludeTrailers: true,
				excludeMoods: [],
				excludeCreators: ['Paradox'],
				uploadedAfter: null,
				uploadedBefore: null
			};
			requiredShortFilms = 2;
		}
		void runEvaluation();
	}

	function toggleSourceId(sourceId: string): void {
		const current = new SvelteSet(config.sourceIds ?? []);
		if (current.has(sourceId)) current.delete(sourceId);
		else current.add(sourceId);
		config = { ...config, sourceIds: [...current] };
		scheduleEvaluation();
	}

	function toggleCustomExcludeComp(compId: string): void {
		const set = new SvelteSet(customExcludedComps);
		if (set.has(compId)) set.delete(compId);
		else set.add(compId);
		customExcludedComps = [...set];
		scheduleEvaluation();
	}

	function addExcludedCreator(): void {
		const val = newExcludedCreator.trim();
		if (!val) return;
		const existing = new SvelteSet(config.excludeCreators ?? []);
		existing.add(val);
		config = { ...config, excludeCreators: [...existing] };
		newExcludedCreator = '';
		void runEvaluation();
	}

	function removeExcludedCreator(name: string): void {
		config = {
			...config,
			excludeCreators: (config.excludeCreators ?? []).filter((c) => c !== name)
		};
		void runEvaluation();
	}

	function addExcludedMood(): void {
		const val = newExcludedMood.trim().toLowerCase();
		if (!val) return;
		const existing = new SvelteSet(config.excludeMoods ?? []);
		existing.add(val);
		config = { ...config, excludeMoods: [...existing] };
		newExcludedMood = '';
		void runEvaluation();
	}

	function removeExcludedMood(mood: string): void {
		config = {
			...config,
			excludeMoods: (config.excludeMoods ?? []).filter((m) => m !== mood)
		};
		void runEvaluation();
	}

	function togglePinMustInclude(item: ContextualCatalogItem): void {
		const id = item.localCatalogId ?? item.contentDid ?? item.key;
		const set = new SvelteSet(config.mustIncludeIds ?? []);
		if (set.has(id)) set.delete(id);
		else set.add(id);
		config = { ...config, mustIncludeIds: [...set] };
	}

	function isPinned(item: ContextualCatalogItem): boolean {
		const ids = config.mustIncludeIds ?? [];
		return Boolean(
			(item.localCatalogId && ids.includes(item.localCatalogId)) ||
				(item.contentDid && ids.includes(item.contentDid)) ||
				ids.includes(item.key)
		);
	}

	async function handleGenerateOptions(count: 1 | 3): Promise<void> {
		drafting = true;
		errorMsg = null;
		draftOptions = [];
		activeOptionIdx = 0;
		const labels = ['Option A', 'Option B', 'Option C'];
		const usedIds: string[] = [];
		const payload = effectiveConfigPayload();
		try {
			for (let idx = 0; idx < count; idx++) {
				draftProgress = count > 1 ? `Building ${labels[idx]} (${idx + 1}/${count})…` : 'Building draft…';
				const baseTitle = draftTitle.trim() || 'Show Draft';
				const optionTitle = count > 1 ? `${baseTitle} (${labels[idx]})` : draftTitle.trim() || undefined;
				const res = await showCompilerApi.draftFromConcept({
					mode: 'preview',
					title: optionTitle,
					concept,
					arcStyle,
					targetMinutes,
					excludeCompIds: buildExcludeCompIds(),
					excludeCatalogIds: usedIds.length > 0 ? [...usedIds] : undefined,
					...payload
				});
				if (res.ok && res.data.ok && res.data.proposal) {
					draftOptions = [...draftOptions, { label: labels[idx], proposal: res.data.proposal }];
					// Keep pinned must-include anchors available if user explicitly pinned them, otherwise avoid overlap
					const pinnedSet = new Set(payload.mustIncludeIds ?? []);
					for (const slot of res.data.proposal.slots) {
						if (!pinnedSet.has(slot.localCatalogId)) {
							usedIds.push(slot.localCatalogId);
						}
					}
				}
			}
			if (draftOptions.length === 0) {
				errorMsg = 'No eligible clips matched the current rules to build a draft.';
			} else {
				onStatus?.(`Generated ${draftOptions.length} non-overlapping draft option(s) from verified pool.`, 'ok');
			}
		} catch (err) {
			errorMsg = err instanceof Error ? err.message : 'Draft generation failed';
		} finally {
			drafting = false;
			draftProgress = '';
		}
	}

	async function handleMaterializeOption(idx: number): Promise<void> {
		const opt = draftOptions[idx];
		if (!opt) return;
		materializingIdx = idx;
		errorMsg = null;
		try {
			const payload = effectiveConfigPayload();
			const slotIds = opt.proposal.slots.map((s) => s.localCatalogId);
			const res = await showCompilerApi.draftFromConcept({
				mode: 'create',
				title: opt.proposal.title,
				concept,
				arcStyle,
				targetMinutes,
				excludeCompIds: buildExcludeCompIds(),
				...payload,
				mustIncludeIds: slotIds
			});
			if (res.ok && res.data.ok && res.data.compilation?.id) {
				onStatus?.(`Materialized "${opt.proposal.title}" as ${res.data.compilation.id}!`, 'ok');
				onMaterialized?.(res.data.compilation.id);
			} else {
				errorMsg = res.data.error || 'Failed to materialize compilation';
			}
		} finally {
			materializingIdx = null;
		}
	}

	async function handlePullRemoteItem(item: ContextualCatalogItem): Promise<void> {
		if (!item.contentDid) return;
		const did = item.contentDid;
		pullingDids = [...new Set([...pullingDids, did])];
		try {
			const res = await showCompilerApi.pullRemoteClips({ contentDids: [did] });
			if (res.ok && res.data.ok) {
				onStatus?.(`Queued "${item.title}" for local download & branding.`, 'ok');
				window.dispatchEvent(new CustomEvent('studio:downloads-queued'));
			} else {
				errorMsg = res.data.message || 'Could not queue clip for download.';
			}
		} finally {
			pullingDids = pullingDids.filter((d) => d !== did);
		}
	}

	onMount(() => {
		void loadConfigAndEvaluate();
		const handleUiCommand = (ev: Event) => {
			const detail = (ev as CustomEvent<{ type?: string; payload?: { station?: string } }>).detail;
			if (detail?.type === 'refresh_station' && (!detail.payload?.station || detail.payload.station === 'compiler')) {
				if (configDirty) {
					void runEvaluation();
				} else {
					void loadConfigAndEvaluate();
				}
			}
		};
		window.addEventListener('agent-os:ui-command', handleUiCommand);
		return () => {
			if (evalDebounceTimer) clearTimeout(evalDebounceTimer);
			window.removeEventListener('agent-os:ui-command', handleUiCommand);
		};
	});
</script>

<div class="builder-root" data-oaei-target="compiler-builder-studio">
	<header class="builder-topbar">
		<div class="topbar-title-group">
			<h2>Collaborative Compilation Builder &amp; Source Pool</h2>
			<p class="subtitle">
				Inspect playable, deep-analyzed candidates before compiling. Shared live with Agent Co-Drive.
			</p>
		</div>
		<div class="topbar-metrics">
			<div class="metric-pill ok">
				<span class="metric-val">{pool?.eligible.length ?? 0}</span>
				<span class="metric-lbl">Playable Pool</span>
			</div>
			<div class="metric-pill info">
				<span class="metric-val">{deepCoveragePct}%</span>
				<span class="metric-lbl">Deep Analyzed</span>
			</div>
			<div class="metric-pill">
				<span class="metric-val">{pool?.deepCoverage.withTranscript ?? 0}</span>
				<span class="metric-lbl">Whisper Lyrics</span>
			</div>
			<div class="metric-pill warn">
				<span class="metric-val">{totalExcludedCount}</span>
				<span class="metric-lbl">Filtered Out</span>
			</div>
		</div>
		<div class="topbar-actions">
			<label class="toggle-chip">
				<input
					type="checkbox"
					checked={config.hideSourceLocations !== false}
					onchange={(e) => {
						config = { ...config, hideSourceLocations: e.currentTarget.checked };
						void runEvaluation();
					}}
				/>
				<span>Hide source paths</span>
			</label>
			<button type="button" class="btn-ghost" disabled={syncingCatalog} onclick={handleSyncCatalog}>
				{syncingCatalog ? 'Syncing…' : 'Sync Catalog'}
			</button>
			<button
				type="button"
				class="btn-accent"
				disabled={deepAnalyzing || (pool?.deepCoverage.missingDeepKeys.length ?? 0) === 0}
				onclick={handleDeepAnalyzeUnscanned}
			>
				{deepAnalyzing
					? 'Deep Analyzing…'
					: `Deep-Analyze Unscanned (${pool?.deepCoverage.missingDeepKeys.length ?? 0})`}
			</button>
		</div>
	</header>

	<div class="preset-strip">
		<span class="preset-label">Presets:</span>
		<button type="button" class="preset-btn" onclick={() => applyPreset('holiday_clean')}>
			AI MVS Clean Holiday
		</button>
		<button type="button" class="preset-btn" onclick={() => applyPreset('dec21_fresh')}>
			Dec 21–Today Fresh
		</button>
		<button type="button" class="preset-btn" onclick={() => applyPreset('historical')}>
			Historical Catalog
		</button>
		<button type="button" class="preset-btn" onclick={() => applyPreset('movie_night')}>
			Short-Film Feature Night
		</button>
		{#if catalogSyncedAt}
			<span class="sync-stamp">Synced {new Date(catalogSyncedAt).toLocaleTimeString()}</span>
		{/if}
	</div>

	{#if errorMsg}
		<div class="error-banner" role="alert">{errorMsg}</div>
	{/if}

	<div class="builder-grid">
		<!-- LEFT: SHARED CONFIGURATION -->
		<aside class="panel config-panel">
			<div class="panel-header">
				<h3>1. Source &amp; Editorial Rules</h3>
				<button
					type="button"
					class="btn-mini"
					class:active-pin={configDirty}
					disabled={savingConfig}
					onclick={handleSaveSharedConfig}
				>
					{savingConfig ? 'Saving…' : configDirty ? 'Save Rules •' : 'Save Shared Rules'}
				</button>
			</div>

			<div class="field-group">
				<label class="field-label" for="builder-concept">Creative Brief</label>
				<textarea id="builder-concept" rows="3" bind:value={concept} class="input-area"></textarea>
			</div>

			<div class="field-row">
				<div class="field-group grow">
					<label class="field-label" for="builder-title">Draft Title</label>
					<input
						id="builder-title"
						type="text"
						class="input-text"
						placeholder="e.g. Holiday Special Wheel 4"
						bind:value={draftTitle}
					/>
				</div>
				<div class="field-group small">
					<label class="field-label" for="builder-mins">Target (m)</label>
					<input id="builder-mins" type="number" min="10" max="120" class="input-text" bind:value={targetMinutes} />
				</div>
			</div>

			<div class="field-group">
				<label class="field-label" for="builder-arc">Pacing Arc</label>
				<select id="builder-arc" class="input-select" bind:value={arcStyle}>
					<option value="balanced_journey">Balanced Journey</option>
					<option value="premiere_showcase">Premiere Showcase</option>
					<option value="high_voltage_peak">High Voltage Peak</option>
					<option value="narrative_feature_companion">Narrative / Short-Film Feature</option>
					<option value="movie_night_preshow">Movie Night Preshow</option>
					<option value="midnight_afterglow">Midnight Afterglow</option>
				</select>
			</div>

			<div class="divider"></div>

			<div class="field-group">
				<span class="field-label">Playability, Safety &amp; Deep-Analysis Gates</span>
				<label class="check-row">
					<input
						type="checkbox"
						checked={config.onlyPlayableOnDisk !== false}
						onchange={(e) => {
							config = { ...config, onlyPlayableOnDisk: e.currentTarget.checked };
							void runEvaluation();
						}}
					/>
					<span>Only verified playable files on disk</span>
				</label>
				<label class="check-row">
					<input
						type="checkbox"
						checked={config.requireApproved !== false}
						onchange={(e) => {
							config = { ...config, requireApproved: e.currentTarget.checked };
							void runEvaluation();
						}}
					/>
					<span>Require Brand &amp; Label approved</span>
				</label>
				<label class="check-row">
					<input
						type="checkbox"
						checked={config.requireDeepAnalyzed === true}
						onchange={(e) => {
							config = { ...config, requireDeepAnalyzed: e.currentTarget.checked };
							void runEvaluation();
						}}
					/>
					<span>Require full deep analysis (Whisper + Visual v2)</span>
				</label>
				<label class="check-row">
					<input
						type="checkbox"
						checked={config.excludeTrailers !== false}
						onchange={(e) => {
							config = { ...config, excludeTrailers: e.currentTarget.checked };
							void runEvaluation();
						}}
					/>
					<span>Exclude trailers / teasers</span>
				</label>
			</div>

			<div class="field-row">
				<div class="field-group grow">
					<label class="field-label" for="builder-explicit">Explicitness Ceiling</label>
					<select
						id="builder-explicit"
						class="input-select"
						value={config.explicitMax ?? 'clean'}
						onchange={(e) => {
							config = {
								...config,
								explicitMax: e.currentTarget.value as 'clean' | 'mild' | 'all'
							};
							void runEvaluation();
						}}
					>
						<option value="clean">Clean Only (Family / Holiday)</option>
						<option value="mild">Clean + Mild</option>
						<option value="all">All Ratings</option>
					</select>
				</div>
				<div class="field-group small">
					<label class="field-label" for="builder-films">Short Films</label>
					<input
						id="builder-films"
						type="number"
						min="0"
						max="5"
						class="input-text"
						bind:value={requiredShortFilms}
						onchange={() => void runEvaluation()}
					/>
				</div>
			</div>

			<div class="field-group">
				<span class="field-label">Upload Date Window</span>
				<div class="field-row">
					<input
						type="date"
						class="input-text grow"
						aria-label="Uploaded after"
						value={(config.uploadedAfter ?? '').slice(0, 10)}
						onchange={(e) => {
							config = { ...config, uploadedAfter: e.currentTarget.value || null };
							void runEvaluation();
						}}
					/>
					<input
						type="date"
						class="input-text grow"
						aria-label="Uploaded before"
						value={(config.uploadedBefore ?? '').slice(0, 10)}
						onchange={(e) => {
							config = { ...config, uploadedBefore: e.currentTarget.value || null };
							void runEvaluation();
						}}
					/>
				</div>
			</div>

			<div class="field-group">
				<span class="field-label">Sources (leave unchecked for all)</span>
				<div class="source-list">
					{#each pool?.sourcesBreakdown ?? [] as src (src.sourceId)}
						<label class="source-row">
							<input
								type="checkbox"
								checked={(config.sourceIds ?? []).includes(src.sourceId)}
								onchange={() => toggleSourceId(src.sourceId)}
							/>
							<span class="source-name">{src.sourceName}</span>
							<span class="source-meta">{src.playableOnDisk} playable · {src.deepAnalyzed} deep</span>
						</label>
					{/each}
				</div>
			</div>

			<div class="field-group">
				<span class="field-label">Deduplicate Against Existing Wheels</span>
				<div class="radio-row">
					<button
						type="button"
						class="chip-btn"
						class:active={excludeCompMode === 'none'}
						onclick={() => {
							excludeCompMode = 'none';
							void runEvaluation();
						}}
					>
						None
					</button>
					<button
						type="button"
						class="chip-btn"
						class:active={excludeCompMode === 'all_existing'}
						onclick={() => {
							excludeCompMode = 'all_existing';
							void runEvaluation();
						}}
					>
						All ({comps.length})
					</button>
					<button
						type="button"
						class="chip-btn"
						class:active={excludeCompMode === 'custom'}
						onclick={() => {
							excludeCompMode = 'custom';
							void runEvaluation();
						}}
					>
						Pick Wheels
					</button>
				</div>
				{#if excludeCompMode === 'custom'}
					<div class="chip-wrap">
						{#each comps as c (c.id)}
							<button
								type="button"
								class="chip-btn"
								class:active={customExcludedComps.includes(c.id)}
								onclick={() => toggleCustomExcludeComp(c.id)}
							>
								{c.id}
							</button>
						{/each}
					</div>
				{/if}
			</div>

			<div class="field-group">
				<span class="field-label">Excluded Creators</span>
				<div class="chip-wrap">
					{#each config.excludeCreators ?? [] as creator (creator)}
						<span class="tag-chip danger">
							{creator}
							<button type="button" class="chip-x" onclick={() => removeExcludedCreator(creator)}>×</button>
						</span>
					{/each}
				</div>
				<div class="inline-add">
					<input
						type="text"
						class="input-text grow"
						placeholder="Add creator to exclude…"
						bind:value={newExcludedCreator}
						onkeydown={(e) => e.key === 'Enter' && addExcludedCreator()}
					/>
					<button type="button" class="btn-mini" onclick={addExcludedCreator}>Add</button>
				</div>
			</div>

			<div class="field-group">
				<span class="field-label">Excluded Moods</span>
				<div class="chip-wrap">
					{#each config.excludeMoods ?? [] as mood (mood)}
						<span class="tag-chip warn">
							{mood}
							<button type="button" class="chip-x" onclick={() => removeExcludedMood(mood)}>×</button>
						</span>
					{/each}
				</div>
				<div class="inline-add">
					<input
						type="text"
						class="input-text grow"
						placeholder="e.g. dark, tense…"
						bind:value={newExcludedMood}
						onkeydown={(e) => e.key === 'Enter' && addExcludedMood()}
					/>
					<button type="button" class="btn-mini" onclick={addExcludedMood}>Add</button>
				</div>
			</div>
		</aside>

		<!-- CENTER: LIVE CANDIDATE POOL PREVIEW -->
		<section class="panel pool-panel">
			<div class="panel-header">
				<div class="subtabs">
					<button
						type="button"
						class="subtab-btn"
						class:active={poolTab === 'eligible'}
						onclick={() => (poolTab = 'eligible')}
					>
						Eligible Playable ({pool?.eligible.length ?? 0})
					</button>
					<button
						type="button"
						class="subtab-btn"
						class:active={poolTab === 'remote'}
						onclick={() => (poolTab = 'remote')}
					>
						Cloud Gems ({pool?.remoteEligible.length ?? 0})
					</button>
					<button
						type="button"
						class="subtab-btn"
						class:active={poolTab === 'excluded'}
						onclick={() => (poolTab = 'excluded')}
					>
						Excluded ({totalExcludedCount})
					</button>
				</div>
				<div class="pool-filters">
					{#if evaluating && pool}
						<span class="badge info">Updating…</span>
					{/if}
					<input
						type="search"
						aria-label="Filter candidate pool"
						class="input-text search-input"
						placeholder="Filter title, creator, mood, lyrics…"
						bind:value={searchQuery}
					/>
					{#if poolTab === 'eligible'}
						<select aria-label="Sort candidate pool" class="input-select compact-select" bind:value={sortBy}>
							<option value="uploaded_desc">Newest First</option>
							<option value="uploaded_asc">Oldest First (Historical)</option>
							<option value="energy">Highest Energy</option>
							<option value="duration">Longest Duration</option>
							<option value="title">Title A–Z</option>
						</select>
					{/if}
				</div>
			</div>

			{#if previewItem}
				<div class="preview-bar">
					<div class="preview-meta">
						<strong>{previewItem.title}</strong>
						<span>{previewItem.creatorName} · {formatDuration(previewItem.durationSeconds)}</span>
						{#if previewItem.oneLinePitch}
							<p class="preview-pitch">{previewItem.oneLinePitch}</p>
						{/if}
					</div>
					{#if previewItem.localCatalogId}
						{#if previewVideoError}
							<div class="preview-video-fallback" role="status">
								<span>Preview stream could not be loaded or decoded.</span>
								<button
									type="button"
									class="btn-mini"
									onclick={() => {
										previewVideoError = false;
										previewVideoRetry += 1;
									}}
								>
									Retry preview
								</button>
							</div>
						{:else}
							{#key `${previewItem.localCatalogId}:${previewVideoRetry}`}
								<video
									use:releaseMediaOnDestroy
									class="preview-video"
									controls
									preload="metadata"
									src={`/api/local/show-compiler/media?id=${encodeURIComponent(previewItem.localCatalogId)}`}
									onerror={() => {
										previewVideoError = true;
									}}
								>
									<track kind="captions" />
								</video>
							{/key}
						{/if}
					{/if}
					<button type="button" class="btn-mini" onclick={() => (previewItem = null)}>Close Preview</button>
				</div>
			{/if}

			<div class="pool-scroll">
				{#if loading && !pool}
					<div class="empty-msg">Evaluating live candidate pool…</div>
				{:else if poolTab === 'eligible'}
					{#if filteredEligible.length === 0}
						<div class="empty-msg">
							No playable videos match all active filters. Relax a filter or switch to the Excluded tab to see why items were filtered out.
						</div>
					{:else}
						{#each filteredEligible as item (item.key)}
							<article
								class="candidate-card"
								class:pinned={isPinned(item)}
								data-oaei-item-id={item.localCatalogId ?? item.key}
							>
								<div class="card-main">
									<div class="card-title-row">
										<strong class="card-title">{item.title}</strong>
										<span class="badge format">{item.format.replace(/_/gu, ' ')}</span>
										<span class="badge mono">{formatDuration(item.durationSeconds)}</span>
										{#if item.uploadedAt}
											<span class="badge mono">{item.uploadedAt.slice(0, 10)}</span>
										{/if}
									</div>
									<div class="card-sub-row">
										<span class="creator">{item.creatorName}</span>
										{#if item.bpm}
											<span class="meta-dot">· {Math.round(item.bpm)} BPM</span>
										{/if}
										{#if item.energyBand}
											<span class="meta-dot">· {item.energyBand}</span>
										{/if}
										{#if item.visualTone}
											<span class="meta-dot">· {item.visualTone.replace(/_/gu, ' ')}</span>
										{/if}
									</div>
									{#if item.oneLinePitch}
										<p class="card-pitch">{item.oneLinePitch}</p>
									{/if}
									<div class="badge-row">
										{#if item.deepAnalyzed}
											<span class="badge ok">Deep Analyzed</span>
										{:else}
											<span class="badge warn">Needs Deep Scan</span>
										{/if}
										{#if item.hasTranscript}
											<span class="badge info">Whisper ({item.transcriptWordCount ?? 0}w)</span>
										{/if}
										{#if item.explicitFlag}
											<span class="badge" class:ok={item.explicitFlag === 'clean'} class:warn={item.explicitFlag !== 'clean'}>
												{item.explicitFlag}
											</span>
										{/if}
										{#if item.custody}
											<span class="badge">{item.custody.status.replace(/_/gu, ' ')}</span>
										{/if}
										{#if config.hideSourceLocations === false && item.localPath}
											<span class="path-chip">{item.localPath}</span>
										{/if}
									</div>
								</div>
								<div class="card-actions">
									{#if item.localCatalogId}
										<button type="button" class="btn-mini" onclick={() => (previewItem = item)}>
											Preview
										</button>
									{/if}
									<button
										type="button"
										class="btn-mini"
										class:active-pin={isPinned(item)}
										onclick={() => togglePinMustInclude(item)}
									>
										{isPinned(item) ? 'Pinned ★' : 'Pin ☆'}
									</button>
								</div>
							</article>
						{/each}
					{/if}
				{:else if poolTab === 'remote'}
					{#if filteredRemote.length === 0}
						<div class="empty-msg">No remote-only cloud candidates matching current filters.</div>
					{:else}
						{#each filteredRemote as item (item.key)}
							<article class="candidate-card">
								<div class="card-main">
									<div class="card-title-row">
										<strong class="card-title">{item.title}</strong>
										<span class="badge format">{item.format.replace(/_/gu, ' ')}</span>
										<span class="badge mono">{formatDuration(item.durationSeconds)}</span>
									</div>
									<div class="card-sub-row">
										<span class="creator">{item.creatorName}</span>
										<span class="meta-dot">· {item.primarySourceName}</span>
										{#if item.uploadedAt}
											<span class="meta-dot">· {item.uploadedAt.slice(0, 10)}</span>
										{/if}
									</div>
									<div class="badge-row">
										<span class="badge info">Cloud Only</span>
										{#if item.deepAnalyzed}
											<span class="badge ok">Deep Analyzed</span>
										{/if}
									</div>
								</div>
								<div class="card-actions">
									{#if item.contentDid}
										<button
											type="button"
											class="btn-mini"
											disabled={pullingDids.includes(item.contentDid)}
											onclick={() => void handlePullRemoteItem(item)}
										>
											{pullingDids.includes(item.contentDid) ? 'Queuing…' : 'Pull Local'}
										</button>
									{/if}
								</div>
							</article>
						{/each}
					{/if}
				{:else}
					<div class="excluded-summary">
						{#each Object.entries(pool?.excludedCounts ?? {}) as [reason, count] (reason)}
							<div class="excluded-stat">
								<span class="excluded-key">{reason.replace(/_/gu, ' ')}</span>
								<strong class="excluded-num">{count}</strong>
							</div>
						{/each}
					</div>
					<div class="excluded-list">
						{#each pool?.excludedSample ?? [] as ex (ex.key + ex.reason)}
							<div class="excluded-row">
								<div class="excluded-main">
									<strong>{ex.title}</strong>
									<span class="creator">{ex.creatorName}</span>
								</div>
								<span class="badge warn">{ex.reason.replace(/_/gu, ' ')}</span>
								<span class="excluded-detail">{ex.detail}</span>
							</div>
						{/each}
					</div>
				{/if}
			</div>
		</section>

		<!-- RIGHT: MULTI-OPTION DRAFTS & MATERIALIZE -->
		<aside class="panel draft-panel">
			<div class="panel-header">
				<h3>2. Draft &amp; Compare</h3>
			</div>
			<div class="draft-cta-row">
				<button
					type="button"
					class="btn-primary grow"
					disabled={drafting || (pool?.eligible.length ?? 0) === 0}
					onclick={() => void handleGenerateOptions(3)}
				>
					{drafting ? draftProgress || 'Building Options…' : 'Generate 3 Options (A/B/C)'}
				</button>
				<button
					type="button"
					class="btn-ghost"
					disabled={drafting || (pool?.eligible.length ?? 0) === 0}
					onclick={() => void handleGenerateOptions(1)}
				>
					1 Draft
				</button>
			</div>

			{#if draftOptions.length > 0}
				<div class="option-tabs">
					{#each draftOptions as opt, idx (opt.label)}
						<button
							type="button"
							class="subtab-btn"
							class:active={activeOptionIdx === idx}
							onclick={() => (activeOptionIdx = idx)}
						>
							{opt.label} ({opt.proposal.slots.length})
						</button>
					{/each}
				</div>

				{#if activeOption}
					<div class="option-header">
						<strong>{activeOption.proposal.title}</strong>
						<span class="meta-dot">
							{activeOption.proposal.slots.length} tracks · {activeOption.proposal.estimatedMinutes}m · {formatDraftFreshness(activeOption.proposal.slots)}
						</span>
						<button
							type="button"
							class="btn-primary full"
							disabled={materializingIdx !== null}
							onclick={() => void handleMaterializeOption(activeOptionIdx)}
						>
							{materializingIdx === activeOptionIdx
								? 'Materializing…'
								: `Materialize ${activeOption.label} to Show Compiler`}
						</button>
					</div>

					<ol class="slot-list">
						{#each activeOption.proposal.slots as slot, sIdx (slot.localCatalogId + sIdx)}
							<li class="slot-item">
								<span class="slot-num">{sIdx + 1}</span>
								<div class="slot-body">
									<div class="slot-top">
										<strong>{slot.title}</strong>
										<span class="badge mono">{formatDuration(slot.durationSeconds)}</span>
									</div>
									<div class="slot-sub">
										<span>{slot.creatorName}</span>
										<span class="badge format">{slot.format.replace(/_/gu, ' ')}</span>
									</div>
									<p class="slot-why">{slot.rationale}</p>
								</div>
							</li>
						{/each}
					</ol>
				{/if}
			{:else}
				<div class="empty-msg">
					Configure your sources &amp; rules on the left, pin any Must-Include videos in the center pool, then generate 1 or 3 non-overlapping options to compare side by side.
				</div>
			{/if}
		</aside>
	</div>
</div>

<style>
	.builder-root {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		padding: var(--space-3);
		gap: var(--space-3);
		overflow: hidden;
	}

	.builder-topbar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: var(--space-3);
		padding: var(--space-3);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
	}

	.topbar-title-group h2 {
		margin: 0;
		font-size: var(--text-md);
		font-weight: var(--weight-semibold);
	}

	.subtitle {
		margin: var(--space-1) 0 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}

	.topbar-metrics {
		display: flex;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.metric-pill {
		display: flex;
		flex-direction: column;
		padding: var(--space-1) var(--space-3);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		min-width: 78px;
	}

	.metric-pill.ok {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
	}

	.metric-pill.info {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
	}

	.metric-pill.warn {
		border-color: var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
	}

	.metric-val {
		font-size: var(--text-md);
		font-weight: var(--weight-bold);
		font-family: var(--font-mono);
	}

	.metric-lbl {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}

	.topbar-actions {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.preset-strip {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
		font-size: var(--text-xs);
	}

	.preset-label {
		color: var(--color-text-muted);
		font-weight: var(--weight-medium);
	}

	.preset-btn {
		padding: var(--space-1) var(--space-2);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-full);
		font-size: var(--text-xs);
		cursor: pointer;
	}

	.preset-btn:hover {
		border-color: var(--color-accent-interactive-border);
		color: var(--color-text-primary);
	}

	.sync-stamp {
		margin-left: auto;
		color: var(--color-text-faint);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
	}

	.error-banner {
		padding: var(--space-2) var(--space-3);
		background: var(--color-status-danger-soft);
		border: 1px solid var(--color-status-danger-border);
		color: var(--color-status-danger);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
	}

	.builder-grid {
		display: grid;
		grid-template-columns: 310px minmax(0, 1fr) 340px;
		gap: var(--space-3);
		flex: 1;
		min-height: 0;
	}

	.panel {
		display: flex;
		flex-direction: column;
		min-height: 0;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		padding: var(--space-3);
		gap: var(--space-2);
	}

	.config-panel {
		overflow-y: auto;
	}

	.panel-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.panel-header h3 {
		margin: 0;
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
	}

	.field-group {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.field-row {
		display: flex;
		gap: var(--space-2);
	}

	.grow {
		flex: 1;
		min-width: 0;
	}

	.small {
		width: 82px;
	}

	.field-label {
		font-size: var(--text-caption);
		color: var(--color-text-muted);
		font-weight: var(--weight-medium);
	}

	.input-text,
	.input-area,
	.input-select {
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		padding: var(--space-1) var(--space-2);
		font-size: var(--text-xs);
		font-family: var(--font-sans);
	}

	.input-area {
		resize: vertical;
	}

	.divider {
		height: 1px;
		background: var(--color-border-subtle);
		margin: var(--space-1) 0;
	}

	.check-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		cursor: pointer;
	}

	.source-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		max-height: 140px;
		overflow-y: auto;
	}

	.source-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-1);
		background: var(--color-surface-inset);
		border-radius: var(--radius-sm);
		font-size: var(--text-caption);
		cursor: pointer;
	}

	.source-name {
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.source-meta {
		color: var(--color-text-faint);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
	}

	.radio-row,
	.chip-wrap,
	.inline-add {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
	}

	.chip-btn,
	.subtab-btn {
		padding: var(--space-1) var(--space-2);
		background: var(--color-surface-inset);
		color: var(--color-text-muted);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		font-size: var(--text-caption);
		cursor: pointer;
	}

	.chip-btn.active,
	.subtab-btn.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		font-weight: var(--weight-semibold);
	}

	.tag-chip {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-full);
		font-size: var(--text-2xs);
		border: 1px solid var(--color-border-subtle);
	}

	.tag-chip.danger {
		background: var(--color-status-danger-soft);
		border-color: var(--color-status-danger-border);
		color: var(--color-status-danger);
	}

	.tag-chip.warn {
		background: var(--color-status-warn-soft);
		border-color: var(--color-status-warn-border);
		color: var(--color-status-warn);
	}

	.chip-x {
		background: transparent;
		border: none;
		color: currentColor;
		cursor: pointer;
		padding: 0;
		font-size: var(--text-xs);
	}

	.subtabs,
	.pool-filters,
	.option-tabs {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		flex-wrap: wrap;
	}

	.search-input {
		width: 210px;
	}

	.compact-select {
		max-width: 170px;
	}

	.preview-bar {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2);
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-accent-interactive-border);
		border-radius: var(--radius-md);
	}

	.preview-meta {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		font-size: var(--text-xs);
	}

	.preview-pitch {
		margin: 0;
		color: var(--color-text-muted);
		font-size: var(--text-caption);
	}

	.preview-video {
		width: 220px;
		max-height: 124px;
		border-radius: var(--radius-sm);
		background: var(--color-surface-bg);
	}

	.pool-scroll,
	.slot-list {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.candidate-card {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
	}

	.candidate-card.pinned {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
	}

	.card-main {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		min-width: 0;
		flex: 1;
	}

	.card-title-row,
	.card-sub-row,
	.badge-row {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		flex-wrap: wrap;
	}

	.card-title {
		font-size: var(--text-sm);
	}

	.creator {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.meta-dot {
		font-size: var(--text-caption);
		color: var(--color-text-muted);
	}

	.card-pitch {
		margin: 0;
		font-size: var(--text-caption);
		color: var(--color-text-muted);
	}

	.badge {
		padding: 0 var(--space-2);
		border-radius: var(--radius-full);
		font-size: var(--text-2xs);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-muted);
	}

	.badge.mono {
		font-family: var(--font-mono);
	}

	.badge.format {
		text-transform: capitalize;
	}

	.badge.ok {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok-border);
		color: var(--color-status-ok);
	}

	.badge.info {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}

	.badge.warn {
		background: var(--color-status-warn-soft);
		border-color: var(--color-status-warn-border);
		color: var(--color-status-warn);
	}

	.path-chip {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		color: var(--color-text-faint);
		word-break: break-all;
	}

	.card-actions {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		flex-shrink: 0;
	}

	.excluded-summary {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
		gap: var(--space-2);
	}

	.excluded-stat {
		display: flex;
		justify-content: space-between;
		padding: var(--space-2);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
	}

	.excluded-key {
		color: var(--color-text-muted);
		text-transform: capitalize;
	}

	.excluded-num {
		font-family: var(--font-mono);
		color: var(--color-status-warn);
	}

	.excluded-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.excluded-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2);
		background: var(--color-surface-raised);
		border-radius: var(--radius-sm);
		font-size: var(--text-xs);
	}

	.excluded-main {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}

	.excluded-detail {
		font-size: var(--text-caption);
		color: var(--color-text-muted);
	}

	.draft-cta-row {
		display: flex;
		gap: var(--space-2);
	}

	.option-header {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-2);
		background: var(--color-surface-inset);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
	}

	.slot-item {
		display: flex;
		gap: var(--space-2);
		padding: var(--space-2);
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
	}

	.slot-num {
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		color: var(--color-text-faint);
		min-width: 18px;
	}

	.slot-body {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.slot-top,
	.slot-sub {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-1);
		font-size: var(--text-xs);
	}

	.slot-why {
		margin: 0;
		font-size: var(--text-caption);
		color: var(--color-text-muted);
	}

	.toggle-chip {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-1) var(--space-2);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		cursor: pointer;
	}

	.btn-primary,
	.btn-accent,
	.btn-ghost,
	.btn-mini {
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		cursor: pointer;
		padding: var(--space-1) var(--space-3);
		border: 1px solid var(--color-border-subtle);
	}

	.btn-primary {
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		border-color: var(--color-accent-interactive);
		font-weight: var(--weight-semibold);
	}

	.btn-accent {
		background: var(--color-surface-tint-violet);
		color: var(--color-brand-accent);
		border-color: var(--color-border-tint-violet);
	}

	.btn-ghost,
	.btn-mini {
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
	}

	.btn-mini {
		padding: var(--space-1) var(--space-2);
		font-size: var(--text-caption);
	}

	.btn-mini.active-pin {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}

	.full {
		width: 100%;
	}

	button:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.empty-msg {
		padding: var(--space-6);
		text-align: center;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}

	.preview-video-fallback {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
	}

	@media (max-width: 1180px) {
		.builder-grid {
			grid-template-columns: 1fr;
			overflow-y: auto;
		}
	}
</style>
