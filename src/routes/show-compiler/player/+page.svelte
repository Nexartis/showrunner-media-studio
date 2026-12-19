<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { releaseMediaOnDestroy } from '$lib/studio/media-cleanup';
	import { VideoScrubOverlay } from '$lib/components/shared';
	import '$lib/components/studio/show-compiler/studio-controls.css';
	import {
		effectiveCatalogItem,
		formatDuration,
		formatTimecode,
		humanCueRoleLabel,
		hydrateCompilationRecord,
		programmeMediaSegments,
		showCompilerApi,
		type CatalogItem,
		type CompItemRef,
		type CompilationRecord,
		type CorrectionsState,
		type PlanStatusResponse
	} from '$lib/show-compiler/client';

	type PlayerSource = 'playlist' | 'review' | 'rendered';

	let loading = $state(true);
	let loadError = $state('');
	let comps = $state<CompilationRecord[]>([]);
	let activeCompId = $state<string | null>(null);
	let catalogItems = $state<CatalogItem[]>([]);
	let corrections = $state<CorrectionsState>({
		schema: 'aimvs-dj-sets-corrections/v1',
		revision: 0,
		updatedAt: null,
		entries: {}
	});
	let planStatus = $state<PlanStatusResponse | null>(null);

	let playerSource = $state<PlayerSource>('playlist');
	let playerIndex = $state(0);
	let playerMuted = $state(false);
	let isPlaying = $state(false);
	let currentTime = $state(0);
	let mediaDuration = $state(0);
	let stageHovered = $state(false);
	let pendingAutoplay = $state(false);
	let videoEl = $state<HTMLVideoElement | null>(null);
	let videoError = $state('');

	const catalogById = $derived(new Map(catalogItems.map((item) => [item.id, item])));
	const planByCompId = $derived(
		new Map((planStatus?.comps ?? []).map((entry) => [entry.compId, entry]))
	);
	const activeComp = $derived(comps.find((c) => c.id === activeCompId) ?? comps[0] ?? null);
	const activeSummary = $derived(activeComp ? (planByCompId.get(activeComp.id) ?? null) : null);
	const activeSegments = $derived(programmeMediaSegments(activeSummary?.plan));

	const activeItems = $derived.by<CompItemRef[]>(() => {
		if (!activeComp) return [];
		const hydrated = hydrateCompilationRecord(activeComp);
		if (Array.isArray(hydrated.items)) return hydrated.items;
		return hydrated.clipIds.map((id) => ({ id, kind: 'clip' as const }));
	});

	const activeChapterIndex = $derived.by(() => {
		if (playerSource === 'playlist') return playerIndex;
		const fps = activeSummary?.plan?.fps || 30;
		if (!activeSegments.length) return -1;
		for (let i = activeSegments.length - 1; i >= 0; i--) {
			if (currentTime + 0.15 >= activeSegments[i].startFrame / fps) return i;
		}
		return 0;
	});

	const activePlayerUrl = $derived.by(() => {
		if (!activeComp) return '';
		if (playerSource === 'review') return showCompilerApi.mediaUrlForComp(activeComp.id, 'review');
		if (playerSource === 'rendered') {
			return showCompilerApi.mediaUrlForComp(
				activeComp.id,
				activeSummary?.broadcastMaster ? 'broadcast' : 'draft'
			);
		}
		const cue = activeItems[playerIndex];
		if (!cue) return '';
		const item = catalogById.get(cue.id);
		if (!item) return '';
		return showCompilerApi.mediaUrlForPath(item.browserPreview?.path || item.path);
	});

	const totalDuration = $derived.by(() => {
		if (activeSummary?.runtimeSeconds) return activeSummary.runtimeSeconds;
		return activeItems.reduce((sum, c) => sum + (catalogById.get(c.id)?.durationSeconds ?? 0), 0);
	});

	const elapsedDuration = $derived.by(() => {
		if (playerSource !== 'playlist') return currentTime;
		const fps = activeSummary?.plan?.fps || 30;
		const seg = activeSegments[playerIndex];
		const base = seg ? seg.startFrame / fps : 0;
		return base + currentTime;
	});

	function triggerPlay() {
		if (!videoEl) return;
		const p = videoEl.play();
		if (p && typeof p.catch === 'function') p.catch(() => {});
	}

	function selectChapter(idx: number) {
		if (idx < 0 || idx >= activeItems.length) return;
		if (playerSource !== 'playlist') {
			const fps = activeSummary?.plan?.fps || 30;
			const seg = activeSegments[idx];
			if (seg && videoEl) {
				videoEl.currentTime = seg.startFrame / fps;
				currentTime = seg.startFrame / fps;
				triggerPlay();
			}
			return;
		}
		if (playerIndex === idx) {
			if (videoEl) {
				videoEl.currentTime = 0;
				triggerPlay();
			}
		} else {
			pendingAutoplay = true;
			playerIndex = idx;
		}
	}

	function stepChapter(delta: -1 | 1) {
		const cur = activeChapterIndex >= 0 ? activeChapterIndex : 0;
		const next = Math.max(0, Math.min(activeItems.length - 1, cur + delta));
		selectChapter(next);
	}

	async function loadAll() {
		loading = true;
		loadError = '';
		try {
			const [stateRes, catRes, corrRes, planRes] = await Promise.all([
				showCompilerApi.fetchState(),
				showCompilerApi.fetchCatalog(),
				showCompilerApi.fetchCorrections(),
				showCompilerApi.fetchPlan()
			]);
			if (!stateRes.ok || !catRes.ok) {
				loadError = 'Could not load show compiler state.';
				return;
			}
			comps = stateRes.data.comps.map((c) => hydrateCompilationRecord(c));
			catalogItems = catRes.data.items ?? [];
			if (corrRes.ok) corrections = corrRes.data;
			if (planRes.ok) planStatus = planRes.data;

			const params = new URLSearchParams(window.location.search);
			const reqComp = params.get('comp');
			const reqSource = params.get('source');
			if (reqComp && comps.some((c) => c.id === reqComp)) {
				activeCompId = reqComp;
			} else {
				activeCompId = comps[0]?.id ?? null;
			}
			if (reqSource === 'review' || reqSource === 'rendered' || reqSource === 'playlist') {
				playerSource = reqSource;
			}
		} catch (err) {
			loadError = err instanceof Error ? err.message : 'Failed to load player data.';
		} finally {
			loading = false;
		}
	}

	function handleKeydown(e: KeyboardEvent) {
		const tag = (e.target as HTMLElement | null)?.tagName ?? '';
		if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
		if (e.key === ' ' && videoEl) {
			e.preventDefault();
			if (videoEl.paused) triggerPlay();
			else videoEl.pause();
		} else if (e.key === 'ArrowLeft') {
			e.preventDefault();
			stepChapter(-1);
		} else if (e.key === 'ArrowRight') {
			e.preventDefault();
			stepChapter(1);
		}
	}

	onMount(() => {
		void loadAll();
		window.addEventListener('keydown', handleKeydown);
		return () => window.removeEventListener('keydown', handleKeydown);
	});
</script>

<svelte:head>
	<title
		>{activeComp
			? `${activeComp.title || activeComp.name} · QC Player`
			: 'Show Compiler QC Player'}</title
	>
</svelte:head>

<div class="popout-shell">
	<header class="popout-bar">
		<div class="bar-left">
			<a
				class="brand-tag"
				href={activeCompId
					? '/?station=compiler&compId=' + encodeURIComponent(activeCompId)
					: '/?station=compiler'}
				aria-label="Back to Show Compiler">← Show Compiler</a
			><span class="sr-only">QC Player</span>
			{#if comps.length > 0}
				<select
					aria-label="Select compilation"
					value={activeComp?.id ?? ''}
					onchange={(e) => {
						activeCompId = e.currentTarget.value;
						playerIndex = 0;
						currentTime = 0;
					}}
				>
					{#each comps as comp (comp.id)}
						<option value={comp.id}>{comp.id} · {comp.title || comp.name}</option>
					{/each}
				</select>
			{/if}
			<div class="mode-pills" role="tablist" aria-label="Playback source">
				<button
					type="button"
					class="btn-ghost"
					aria-pressed={playerSource === 'playlist'}
					class:active-pill={playerSource === 'playlist'}
					onclick={() => {
						playerSource = 'playlist';
						currentTime = 0;
					}}
				>
					Current order
				</button>
				{#if activeSummary?.reviewRender}
					<button
						type="button"
						class="btn-ghost"
						aria-pressed={playerSource === 'review'}
						class:active-pill={playerSource === 'review'}
						onclick={() => {
							playerSource = 'review';
							currentTime = 0;
						}}
					>
						Review render
					</button>
				{/if}
				{#if activeSummary?.rendered}
					<button
						type="button"
						class="btn-ghost"
						aria-pressed={playerSource === 'rendered'}
						class:active-pill={playerSource === 'rendered'}
						onclick={() => {
							playerSource = 'rendered';
							currentTime = 0;
						}}
					>
						Last render
					</button>
				{/if}
			</div>
		</div>
		<div class="bar-right">
			<span class="clock">{formatDuration(elapsedDuration)} / {formatDuration(totalDuration)}</span>
			<button
				type="button"
				class="btn-ghost"
				onclick={() => stepChapter(-1)}
				disabled={activeChapterIndex <= 0}
			>
				Prev
			</button>
			<button
				type="button"
				class="btn-primary"
				disabled={!activePlayerUrl}
				onclick={() => {
					if (!videoEl) return;
					if (videoEl.paused) triggerPlay();
					else videoEl.pause();
				}}
			>
				{isPlaying ? 'Pause' : 'Play'}
			</button>
			<button
				type="button"
				class="btn-ghost"
				onclick={() => stepChapter(1)}
				disabled={activeChapterIndex < 0 || activeChapterIndex + 1 >= activeItems.length}
			>
				Next
			</button>
			<button
				type="button"
				class="btn-ghost"
				onclick={() => {
					playerMuted = !playerMuted;
					if (videoEl) videoEl.muted = playerMuted;
				}}
			>
				{playerMuted ? 'Sound on' : 'Mute'}
			</button>
		</div>
	</header>

	{#if loading}
		<div class="center-msg">Loading show compilation…</div>
	{:else if loadError}
		<div class="center-msg">{loadError}</div>
	{:else}
		<div class="popout-grid">
			<main class="stage">
				{#if activePlayerUrl}
					<!-- svelte-ignore a11y_click_events_have_key_events -->
					<!-- svelte-ignore a11y_no_static_element_interactions -->
					<div
						class="popout-video-frame"
						onpointerenter={() => (stageHovered = true)}
						onpointerleave={() => (stageHovered = false)}
						onclick={() => {
							if (!videoEl) return;
							if (videoEl.paused) triggerPlay();
							else videoEl.pause();
						}}
					>
						<video
							bind:this={videoEl}
							use:releaseMediaOnDestroy
							src={activePlayerUrl}
							muted={playerMuted}
							playsinline
							preload="metadata"
							onloadedmetadata={() => {
								videoError = '';
								if (videoEl && Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
									mediaDuration = videoEl.duration;
								}
								if (pendingAutoplay) {
									pendingAutoplay = false;
									triggerPlay();
								}
							}}
							onplay={() => (isPlaying = true)}
							onpause={() => (isPlaying = false)}
							ontimeupdate={() => {
								if (videoEl) currentTime = videoEl.currentTime;
							}}
							onvolumechange={() => {
								if (videoEl) playerMuted = videoEl.muted;
							}}
							onended={() => {
								isPlaying = false;
								if (playerSource === 'playlist' && playerIndex + 1 < activeItems.length) {
									pendingAutoplay = true;
									playerIndex += 1;
								}
							}}
							onerror={() => (videoError = 'Media file could not be loaded.')}
						></video>
						<VideoScrubOverlay
							{currentTime}
							duration={mediaDuration || totalDuration}
							{stageHovered}
							onSeek={(sec) => {
								if (!videoEl) return;
								videoEl.currentTime = sec;
								currentTime = sec;
							}}
						/>
					</div>
					{#if videoError}
						<p class="err-note">{videoError}</p>
					{/if}
				{:else}
					<div class="center-msg">No cues in this compilation yet.</div>
				{/if}
			</main>

			<aside class="chapter-rail" aria-label="Chapters">
				<h2>Running Order ({activeItems.length})</h2>
				<ol class="chapter-list">
					{#each activeItems as cue, index (`${cue.id}-${index}`)}
						{@const raw = catalogById.get(cue.id)}
						{@const item = raw ? effectiveCatalogItem(raw, corrections.entries[raw.id]) : undefined}
						{@const seg = activeSegments[index]}
						<li>
							<button
								type="button"
								class="chapter-btn"
								class:active={activeChapterIndex === index}
								onclick={() => selectChapter(index)}
							>
								<span class="ch-idx">{index + 1}</span>
								<span class="ch-body">
									<strong>{item?.title || item?.name || cue.id}</strong>
									<small>
										{humanCueRoleLabel(cue.role) || (cue.kind === 'bumper' ? 'Bumper' : 'Video')}
										{#if item?.creatorName || item?.artist}
											· {item.creatorName || item.artist}{/if}
									</small>
								</span>
								<span class="ch-time">
									{seg
										? formatTimecode(seg.startFrame / (activeSummary?.plan?.fps ?? 30))
										: formatDuration(item?.durationSeconds)}
								</span>
							</button>
						</li>
					{/each}
				</ol>
			</aside>
		</div>
	{/if}
</div>

<style>
	.popout-shell {
		display: flex;
		flex-direction: column;
		height: 100vh;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		overflow: hidden;
	}
	.popout-bar {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.75rem;
		flex-wrap: wrap;
		padding: 0.55rem 0.9rem;
		background: var(--color-surface-card);
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.bar-left,
	.bar-right,
	.mode-pills {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		flex-wrap: wrap;
	}
	.brand-tag {
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		color: var(--color-accent-signal);
		padding: 0.18rem 0.5rem;
		border-radius: var(--radius-full);
		background: var(--color-accent-signal-soft);
	}
	select {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		color: var(--color-text-primary);
		padding: 0.34rem 0.55rem;
		font-size: var(--text-xs);
	}
	.active-pill {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}
	.clock {
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		margin-right: 0.35rem;
	}
	.popout-grid {
		flex: 1;
		min-height: 0;
		display: grid;
		grid-template-columns: minmax(0, 1fr) 340px;
		overflow: hidden;
	}
	@media (max-width: 960px) {
		.popout-grid {
			grid-template-columns: 1fr;
			grid-template-rows: minmax(0, 1fr) 260px;
		}
	}
	.stage {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		background: var(--color-surface-sunken);
		padding: 0.75rem;
		min-height: 0;
	}
	.popout-video-frame {
		position: relative;
		width: 100%;
		height: 100%;
		max-height: 100%;
		display: flex;
		align-items: center;
		justify-content: center;
		overflow: hidden;
		border-radius: var(--radius-sm);
		background: var(--color-surface-bg);
		cursor: pointer;
	}
	.stage video {
		width: 100%;
		height: 100%;
		max-height: 100%;
		object-fit: contain;
		border-radius: var(--radius-sm);
		background: var(--color-surface-bg);
	}
	.chapter-rail {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		padding: 0.75rem;
		background: var(--color-surface-card);
		border-left: 1px solid var(--color-border-subtle);
		min-height: 0;
		overflow: hidden;
	}
	.chapter-rail h2 {
		margin: 0;
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
		color: var(--color-text-secondary);
	}
	.chapter-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
		overflow-y: auto;
		flex: 1;
	}
	.chapter-btn {
		width: 100%;
		display: grid;
		grid-template-columns: 22px minmax(0, 1fr) auto;
		align-items: center;
		gap: 0.45rem;
		padding: 0.42rem 0.55rem;
		text-align: left;
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-sm);
		color: var(--color-text-primary);
		cursor: pointer;
	}
	.chapter-btn.active {
		border-color: var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
	}
	.ch-idx,
	.ch-time {
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.ch-body {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.ch-body strong {
		font-size: var(--text-xs);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.ch-body small {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.center-msg {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		color: var(--color-text-muted);
		font-size: var(--text-sm);
	}
	.err-note {
		margin: 0.5rem 0 0;
		font-size: var(--text-xs);
		color: var(--color-status-warn);
	}
</style>
