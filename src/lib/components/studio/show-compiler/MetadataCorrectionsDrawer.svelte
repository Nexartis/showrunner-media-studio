<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<!-- Copyright (c) 2026 Nexartis, LLC. All rights reserved. -->
<!--
  Streamlined, auto-saving Full Metadata Inspector Card.
  - Opened strictly via right-click or double-tap.
  - Every edit auto-saves cleanly (450ms debounce + flush on blur/close) — no Save button required.
  - Shows only essential editorial/attribution fields by default; technical specs & DIDs stay neatly collapsed.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import './studio-controls.css';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import type {
		CatalogItem,
		CorrectionEntry,
		DirectorDossierRecord,
		KnowledgeGraphRelatedResponse
	} from '$lib/show-compiler/client';
	import {
		contactSheetUrl,
		fetchDirectorDossier,
		fetchKnowledgeGraphRelated,
		formatDuration,
		runDeepAnalyzeCatalogItem,
		synthesizedTags
	} from '$lib/show-compiler/client';

	interface Props {
		item: CatalogItem | null;
		correction: CorrectionEntry | null;
		conflictLatest?: CorrectionEntry | null;
		saving?: boolean;
		readOnly?: boolean;
		onClose: () => void;
		onSave: (itemId: string, patch: CorrectionEntry) => Promise<void>;
		onAudition?: (item: CatalogItem) => void;
		onSelectRelated?: (ref: { itemKey: string; localCatalogId: string | null; contentDid: string | null; title: string }, action: 'audition' | 'add') => void;
	}

	let {
		item,
		correction,
		conflictLatest = null,
		saving = false,
		readOnly = false,
		onClose,
		onSave,
		onAudition,
		onSelectRelated
	}: Props = $props();

	let activeTab = $state<'edit' | 'dossier' | 'related'>('edit');
	let dossierRecord = $state<DirectorDossierRecord | null>(null);
	let dossierLoading = $state(false);
	let dossierLoadedForKey = $state<string | null>(null);
	let analyzingDossier = $state(false);
	let lyricFilter = $state('');
	let sheetBroken = $state(false);
	let relatedData = $state<KnowledgeGraphRelatedResponse | null>(null);
	let relatedLoading = $state(false);
	let relatedLoadedForKey = $state<string | null>(null);

	let creatorName = $state('');
	let label = $state('');
	let genre = $state('');
	let note = $state('');
	let creatorDid = $state('');
	let contentDid = $state('');
	let reviewStatus = $state<'clear' | 'sent_back' | 'resolved'>('clear');
	let reviewReason = $state('');

	let hydratedItemId = $state<string | null>(null);
	let hydratedUpdatedAt = $state<string | null>(null);
	let dirty = $state(false);
	let justSaved = $state(false);
	let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
	let savedBadgeTimer: ReturnType<typeof setTimeout> | null = null;

	function clearTimers(): void {
		if (autoSaveTimer) {
			clearTimeout(autoSaveTimer);
			autoSaveTimer = null;
		}
		if (savedBadgeTimer) {
			clearTimeout(savedBadgeTimer);
			savedBadgeTimer = null;
		}
	}

	onDestroy(clearTimers);

	$effect(() => {
		if (!item) {
			clearTimers();
			hydratedItemId = null;
			hydratedUpdatedAt = null;
			dirty = false;
			justSaved = false;
			return;
		}
		const sameItem = hydratedItemId === item.id;
		if (sameItem && conflictLatest) return;
		const corrStamp = correction?.updatedAt ?? null;
		if (sameItem && (hydratedUpdatedAt === corrStamp || dirty)) return;
		hydratedItemId = item.id;
		hydratedUpdatedAt = corrStamp;
		creatorName = correction?.creatorName ?? item.creatorName ?? item.artist ?? '';
		label = correction?.label ?? item.label ?? item.brandingLabel ?? '';
		genre = correction?.genre ?? item.genre ?? '';
		note = correction?.note ?? '';
		creatorDid = correction?.creatorDid ?? item.creatorDid ?? '';
		contentDid = correction?.contentDid ?? item.contentDid ?? '';
		reviewStatus =
			correction?.review?.state === 'sent_back'
				? 'sent_back'
				: correction?.review?.state === 'resolved'
					? 'resolved'
					: 'clear';
		reviewReason = correction?.review?.reason ?? '';
		dirty = false;
		if (!sameItem) {
			dossierRecord = null;
			dossierLoadedForKey = null;
			relatedData = null;
			relatedLoadedForKey = null;
			lyricFilter = '';
			sheetBroken = false;
		}
	});

	const lookupKey = $derived(
		item ? (item.contentDid || item.sha256 || item.id) : null
	);

	async function ensureDossierLoaded(force = false): Promise<void> {
		const key = lookupKey;
		if (!key) return;
		if (!force && dossierLoadedForKey === key) return;
		dossierLoading = true;
		try {
			const res = await fetchDirectorDossier(key);
			dossierRecord = res?.record ?? null;
			dossierLoadedForKey = key;
			sheetBroken = false;
		} finally {
			dossierLoading = false;
		}
	}

	async function ensureRelatedLoaded(force = false): Promise<void> {
		const key = lookupKey;
		if (!key || !item) return;
		if (!force && relatedLoadedForKey === key) return;
		relatedLoading = true;
		try {
			relatedData = await fetchKnowledgeGraphRelated({
				key,
				creatorName: item.creatorName ?? item.artist ?? undefined,
				limit: 6
			});
			relatedLoadedForKey = key;
		} finally {
			relatedLoading = false;
		}
	}

	$effect(() => {
		if (!item || !lookupKey) return;
		if (activeTab === 'dossier') {
			void ensureDossierLoaded();
		} else if (activeTab === 'related') {
			void ensureRelatedLoaded();
		}
	});

	async function triggerDeepAnalyze(): Promise<void> {
		const key = dossierRecord?.itemKey || lookupKey;
		if (!key || analyzingDossier) return;
		analyzingDossier = true;
		try {
			await runDeepAnalyzeCatalogItem(key);
			await ensureDossierLoaded(true);
		} finally {
			analyzingDossier = false;
		}
	}

	const filteredSegments = $derived.by(() => {
		const segs = dossierRecord?.transcriptSegments ?? [];
		const q = lyricFilter.trim().toLowerCase();
		if (!q) return segs.slice(0, 80);
		return segs.filter((s) => s.text.toLowerCase().includes(q)).slice(0, 80);
	});

	function buildPatch(): CorrectionEntry {
		return {
			creatorName: creatorName.trim(),
			label: label.trim(),
			...(genre.trim() ? { genre: genre.trim() } : { genre: '' }),
			...(note.trim() ? { note: note.trim() } : { note: '' }),
			creatorDid: creatorDid.trim(),
			contentDid: contentDid.trim(),
			flaggedForReview: reviewStatus === 'sent_back',
			review:
				reviewStatus === 'clear'
					? null
					: {
							state: reviewStatus,
							...(reviewStatus === 'sent_back' && reviewReason.trim()
								? { reason: reviewReason.trim() }
								: {}),
							at: new Date().toISOString()
						}
		};
	}

	async function persistNow(): Promise<void> {
		if (autoSaveTimer) {
			clearTimeout(autoSaveTimer);
			autoSaveTimer = null;
		}
		if (!item || readOnly || !dirty) return;
		const targetId = item.id;
		dirty = false;
		await onSave(targetId, buildPatch());
		justSaved = true;
		if (savedBadgeTimer) clearTimeout(savedBadgeTimer);
		savedBadgeTimer = setTimeout(() => {
			justSaved = false;
			savedBadgeTimer = null;
		}, 1800);
	}

	function scheduleAutoSave(): void {
		if (!item || readOnly) return;
		dirty = true;
		justSaved = false;
		if (autoSaveTimer) clearTimeout(autoSaveTimer);
		autoSaveTimer = setTimeout(() => {
			autoSaveTimer = null;
			void persistNow();
		}, 450);
	}

	function selectReviewStatus(next: 'clear' | 'sent_back' | 'resolved'): void {
		if (!item || readOnly) return;
		reviewStatus = next;
		dirty = true;
		void persistNow();
	}

	async function handleClose(): Promise<void> {
		if (dirty && item && !readOnly) {
			await persistNow();
		}
		onClose();
	}

	function handleWindowKeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape' && item) {
			event.preventDefault();
			void handleClose();
		}
	}

	const kindLabel = $derived(item?.kind === 'bumper' ? 'Bumper' : 'Music Video');
	const safetyLabel = $derived(item?.safetyStatus ?? item?.safety ?? null);
	const tagsList = $derived(item ? synthesizedTags(item) : []);
	const hasTechnicalSpecs = $derived(
		Boolean(
			item &&
				(item.width ||
					item.videoCodec ||
					item.integratedLufs !== undefined ||
					item.bpm !== undefined ||
					tagsList.length > 0 ||
					item.path)
		)
	);
</script>

<svelte:window onkeydown={handleWindowKeydown} />

{#if item}
	<div
		class="drawer-backdrop"
		role="presentation"
		onclick={() => void handleClose()}
	></div>
	<div
		class="inspector-panel"
		role="dialog"
		aria-modal="true"
		aria-label="Media metadata editor"
		data-testid="metadata-inspector-drawer"
	>
		<!-- Clean Sticky Header -->
		<header class="inspector-head">
			<div class="inspector-title-block">
				<h2>{item.title || item.name}</h2>
				<div class="inspector-meta-line">
					<span>{kindLabel}</span>
					<span>·</span>
					<span class="mono">{formatDuration(item.durationSeconds)}</span>
					{#if item.width && item.height}
						<span>·</span>
						<span class="mono">{item.width}×{item.height}</span>
					{/if}
					{#if safetyLabel && safetyLabel !== 'unknown'}
						<span
							class="safety-pill"
							class:ok={safetyLabel === 'clear'}
							class:warn={safetyLabel === 'needs_review'}
							class:danger={safetyLabel === 'blocked'}
						>
							{safetyLabel === 'clear' ? 'QC Clear' : safetyLabel.replaceAll('_', ' ')}
						</span>
					{/if}
				</div>
			</div>

			<div class="inspector-head-actions">
				{#if readOnly}
					<span class="save-pill">Read-only</span>
				{:else if saving || dirty}
					<span class="save-pill active" role="status">Saving…</span>
				{:else if justSaved}
					<span class="save-pill saved" role="status">Saved</span>
				{/if}

				{#if onAudition}
					<button
						type="button"
						class="head-icon-btn"
						onclick={() => onAudition?.(item)}
						aria-label="Play video"
						title="Play video"
					>
						<StudioIcon name="play" size={14} />
					</button>
				{/if}
				<button
					type="button"
					class="head-icon-btn"
					onclick={() => void handleClose()}
					aria-label="Close inspector"
					title="Close (Esc)"
				>
					<StudioIcon name="close" size={15} />
				</button>
			</div>
		</header>

		<div class="inspector-tabs" role="tablist" aria-label="Inspector sections">
			<button
				type="button"
				role="tab"
				class="itab"
				class:active={activeTab === 'edit'}
				aria-selected={activeTab === 'edit'}
				onclick={() => (activeTab = 'edit')}
			>
				Edit
			</button>
			<button
				type="button"
				role="tab"
				class="itab"
				class:active={activeTab === 'dossier'}
				aria-selected={activeTab === 'dossier'}
				onclick={() => (activeTab = 'dossier')}
			>
				Dossier &amp; Lyrics
			</button>
			<button
				type="button"
				role="tab"
				class="itab"
				class:active={activeTab === 'related'}
				aria-selected={activeTab === 'related'}
				onclick={() => (activeTab = 'related')}
			>
				Similar &amp; Flow
			</button>
		</div>

		<div class="inspector-body">
			{#if activeTab === 'dossier'}
				{#if dossierLoading}
					<p class="intel-muted">Loading Director’s Dossier &amp; Whisper transcript…</p>
				{:else if !dossierRecord || dossierRecord.dossierTier === 'none'}
					<div class="intel-empty">
						<p class="intel-muted">
							No deep analysis dossier stored for this video yet.
						</p>
						{#if !readOnly}
							<button
								type="button"
								class="intel-cta"
								disabled={analyzingDossier}
								onclick={() => void triggerDeepAnalyze()}
							>
								{analyzingDossier ? 'Running FFmpeg + Whisper…' : 'Run Deep Analysis Now'}
							</button>
						{/if}
					</div>
				{:else}
					{#if dossierRecord.contactSheetPath && !sheetBroken}
						<div class="sheet-wrap">
							<img
								src={contactSheetUrl(dossierRecord.sha256 || dossierRecord.itemKey)}
								alt="3×3 keyframe contact sheet"
								class="sheet-img"
								onerror={() => (sheetBroken = true)}
							/>
						</div>
					{/if}

					{#if dossierRecord.oneLinePitch}
						<p class="dossier-pitch">{dossierRecord.oneLinePitch}</p>
					{/if}

					<div class="badge-row">
						{#if dossierRecord.artStyle}
							<span class="intel-badge">{dossierRecord.artStyle.replace(/_/g, ' ')}</span>
						{/if}
						{#if dossierRecord.visualTone}
							<span class="intel-badge">{dossierRecord.visualTone.replace(/_/g, ' ')}</span>
						{/if}
						{#if dossierRecord.dominantPalette}
							<span class="intel-badge">{dossierRecord.dominantPalette.replace(/_/g, ' ')}</span>
						{/if}
						{#if dossierRecord.bpm}
							<span class="intel-badge">{Math.round(dossierRecord.bpm)} BPM</span>
						{/if}
						{#if dossierRecord.transcriptLanguage}
							<span class="intel-badge">{dossierRecord.transcriptLanguage.toUpperCase()}</span>
						{/if}
						{#if dossierRecord.explicitFlag !== 'clean'}
							<span class="intel-badge warn">{dossierRecord.explicitFlag.replace(/_/g, ' ')}</span>
						{/if}
					</div>

					{#if dossierRecord.idealShowSlots.length > 0}
						<div class="intel-section">
							<span class="field-label">Ideal Show Slots</span>
							<div class="badge-row">
								{#each dossierRecord.idealShowSlots as slot (slot)}
									<span class="intel-badge accent">{slot.replace(/_/g, ' ')}</span>
								{/each}
							</div>
						</div>
					{/if}

					{#if dossierRecord.recommendedTransitionsOut.length > 0}
						<div class="intel-section">
							<span class="field-label">Recommended Exit Transitions</span>
							<div class="badge-row">
								{#each dossierRecord.recommendedTransitionsOut as tr (tr)}
									<span class="intel-badge">{tr}</span>
								{/each}
							</div>
						</div>
					{/if}

					<div class="intel-section">
						<div class="lyric-head">
							<span class="field-label">
								Whisper Transcript ({dossierRecord.transcriptWordCount} words)
							</span>
							{#if dossierRecord.transcriptSegments.length > 4}
								<input
									type="search"
									class="lyric-search"
									bind:value={lyricFilter}
									placeholder="Filter lyrics…"
								/>
							{/if}
						</div>
						{#if filteredSegments.length > 0}
							<div class="lyric-list">
								{#each filteredSegments as seg, idx (`${seg.startSec}-${idx}`)}
									<div class="lyric-line">
										<span class="lyric-ts">{formatDuration(seg.startSec)}</span>
										<span>{seg.text}</span>
									</div>
								{/each}
							</div>
						{:else if dossierRecord.transcriptText}
							<p class="lyric-blob">{dossierRecord.transcriptText}</p>
						{:else}
							<p class="intel-muted">Instrumental or no spoken lyrics detected.</p>
						{/if}
					</div>
				{/if}
			{:else if activeTab === 'related'}
				{#if relatedLoading}
					<p class="intel-muted">Querying CLIP visual twins, sonic flow &amp; SIGNAL graph…</p>
				{:else if !relatedData}
					<p class="intel-muted">No knowledge graph connections indexed yet.</p>
				{:else}
					{#if relatedData.visuallySimilarClips.length > 0}
						<div class="intel-section">
							<span class="field-label">Visually Similar Next Clips (CLIP)</span>
							<div class="rel-list">
								{#each relatedData.visuallySimilarClips as rel (rel.itemKey)}
									<div class="rel-row">
										<div class="rel-info">
											<strong>{rel.title}</strong>
											<span class="rel-sub">
												{rel.creatorName} · {Math.round(rel.score * 100)}% visual{rel.bpm ? ` · ${Math.round(rel.bpm)} BPM` : ''}
											</span>
										</div>
										{#if onSelectRelated}
											<div class="rel-actions">
												<button type="button" class="rel-btn" onclick={() => onSelectRelated(rel, 'audition')}>
													Play
												</button>
												{#if !readOnly}
													<button type="button" class="rel-btn accent" onclick={() => onSelectRelated(rel, 'add')}>
														+ Add
													</button>
												{/if}
											</div>
										{/if}
									</div>
								{/each}
							</div>
						</div>
					{/if}

					{#if relatedData.sonicFlowMatches.length > 0}
						<div class="intel-section">
							<span class="field-label">Smooth Sonic &amp; Pacing Matches</span>
							<div class="rel-list">
								{#each relatedData.sonicFlowMatches as rel (rel.itemKey)}
									<div class="rel-row">
										<div class="rel-info">
											<strong>{rel.title}</strong>
											<span class="rel-sub">
												{rel.creatorName} · {rel.reason}
											</span>
										</div>
										{#if onSelectRelated}
											<div class="rel-actions">
												<button type="button" class="rel-btn" onclick={() => onSelectRelated(rel, 'audition')}>
													Play
												</button>
												{#if !readOnly}
													<button type="button" class="rel-btn accent" onclick={() => onSelectRelated(rel, 'add')}>
														+ Add
													</button>
												{/if}
											</div>
										{/if}
									</div>
								{/each}
							</div>
						</div>
					{/if}

					{#if relatedData.signalGraphNeighbors.length > 0}
						<div class="intel-section">
							<span class="field-label">SIGNAL Knowledge Graph Connections</span>
							<div class="rel-list">
								{#each relatedData.signalGraphNeighbors.slice(0, 10) as edge, idx (`${edge.relationshipType}-${edge.targetName}-${idx}`)}
									<div class="rel-row">
										<div class="rel-info">
											<strong>{edge.targetName}</strong>
											<span class="rel-sub">
												{edge.relationshipType.replace(/_/g, ' ')} · {edge.targetType}
											</span>
										</div>
									</div>
								{/each}
							</div>
						</div>
					{/if}

					{#if relatedData.visuallySimilarClips.length === 0 && relatedData.sonicFlowMatches.length === 0 && relatedData.signalGraphNeighbors.length === 0}
						<p class="intel-muted">Run Knowledge Graph Sync from SIGNAL or Co-Drive to compute visual &amp; sonic similarity links.</p>
					{/if}
				{/if}
			{:else}
			{#if conflictLatest}
				<div class="conflict-banner" role="alert">
					Updated elsewhere while editing. Your edits below will overwrite on your next change.
				</div>
			{/if}

			<!-- Primary Editorial Fields (Auto-Save) -->
			<section class="field-group" aria-label="Primary metadata">
				<label class="field">
					<span class="field-label">Artist / Creator</span>
					<input
						type="text"
						bind:value={creatorName}
						maxlength="300"
						placeholder="Creator or band name"
						disabled={readOnly}
						oninput={scheduleAutoSave}
						onblur={() => void persistNow()}
					/>
				</label>

				<label class="field">
					<span class="field-label">On-Screen Label / Handle</span>
					<input
						type="text"
						bind:value={label}
						maxlength="200"
						placeholder="@handle or credit label"
						disabled={readOnly}
						oninput={scheduleAutoSave}
						onblur={() => void persistNow()}
					/>
				</label>

				<label class="field">
					<span class="field-label">Genre</span>
					<input
						type="text"
						bind:value={genre}
						maxlength="120"
						placeholder="e.g. Synthwave, Indie Pop, Hip-Hop"
						disabled={readOnly}
						oninput={scheduleAutoSave}
						onblur={() => void persistNow()}
					/>
				</label>

				<label class="field">
					<span class="field-label">Producer Note</span>
					<textarea
						rows="2"
						bind:value={note}
						maxlength="500"
						placeholder="Optional pacing, vibe, or broadcast note…"
						disabled={readOnly}
						oninput={scheduleAutoSave}
						onblur={() => void persistNow()}
					></textarea>
				</label>
			</section>

			<!-- Clean 3-State Review Status -->
			<section class="field-group" aria-label="Curator review status">
				<span class="field-label">Review Status</span>
				<div class="status-segmented" role="group" aria-label="Set review status">
					<button
						type="button"
						class="seg-btn"
						class:active={reviewStatus === 'clear'}
						disabled={readOnly}
						onclick={() => selectReviewStatus('clear')}
					>
						Clear
					</button>
					<button
						type="button"
						class="seg-btn warn"
						class:active={reviewStatus === 'sent_back'}
						disabled={readOnly}
						onclick={() => selectReviewStatus('sent_back')}
					>
						Needs Fix
					</button>
					<button
						type="button"
						class="seg-btn ok"
						class:active={reviewStatus === 'resolved'}
						disabled={readOnly}
						onclick={() => selectReviewStatus('resolved')}
					>
						Reviewed
					</button>
				</div>

				{#if reviewStatus === 'sent_back'}
					<label class="field">
						<span class="field-label">Fix Reason</span>
						<textarea
							rows="2"
							bind:value={reviewReason}
							placeholder="Describe what needs attention before broadcast…"
							disabled={readOnly}
							oninput={scheduleAutoSave}
							onblur={() => void persistNow()}
						></textarea>
					</label>
				{/if}
			</section>

			<!-- Optional Collapsed Identifiers & Technical Specs -->
			<details class="advanced-disclosure">
				<summary>Identifiers &amp; Technical</summary>
				<div class="advanced-content">
					<div class="field-row-2">
						<label class="field">
							<span class="field-label">Creator DID</span>
							<input
								type="text"
								class="mono-input"
								bind:value={creatorDid}
								maxlength="300"
								placeholder="did:webvh:…"
								disabled={readOnly}
								oninput={scheduleAutoSave}
								onblur={() => void persistNow()}
							/>
						</label>
						<label class="field">
							<span class="field-label">Content DID</span>
							<input
								type="text"
								class="mono-input"
								bind:value={contentDid}
								maxlength="300"
								placeholder="did:ric:…"
								disabled={readOnly}
								oninput={scheduleAutoSave}
								onblur={() => void persistNow()}
							/>
						</label>
					</div>

					{#if hasTechnicalSpecs}
						<dl class="spec-list">
							{#if item.bpm !== undefined || item.key}
								<dt>Tempo / Key</dt>
								<dd>{item.bpm ? `${item.bpm} BPM` : '—'}{item.key ? ` · ${item.key}` : ''}</dd>
							{/if}
							{#if item.integratedLufs !== undefined}
								<dt>Loudness</dt>
								<dd class="mono">
									{item.integratedLufs.toFixed(1)} LUFS{item.truePeakDbtp !== undefined
										? ` · ${item.truePeakDbtp.toFixed(1)} dBTP`
										: ''}
								</dd>
							{/if}
							{#if item.videoCodec || item.audioCodec}
								<dt>Codecs</dt>
								<dd class="mono">
									{item.videoCodec ?? '—'} / {item.audioCodec ?? (item.hasAudio ? 'audio' : 'silent')}
								</dd>
							{/if}
							{#if tagsList.length > 0}
								<dt>Tags</dt>
								<dd>{tagsList.join(', ')}</dd>
							{/if}
							{#if item.path}
								<dt>File</dt>
								<dd class="mono break-all">{item.path}</dd>
							{/if}
						</dl>
					{/if}
				</div>
			</details>
			{/if}
		</div>
	</div>
{/if}

<style>
	.drawer-backdrop {
		position: fixed;
		inset: 0;
		background: var(--color-overlay-scrim-soft);
		z-index: var(--z-drawer);
	}

	.inspector-panel {
		position: fixed;
		top: var(--shell-topbar-height, 44px);
		right: 0;
		bottom: 0;
		width: min(408px, 94vw);
		background: var(--color-surface-card);
		border-left: 1px solid var(--color-border-strong);
		box-shadow: var(--shadow-dock);
		z-index: var(--z-drawer-panel);
		display: flex;
		flex-direction: column;
		color: var(--color-text-primary);
		overflow: hidden;
	}

	.inspector-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-4) var(--space-4) var(--space-3);
		border-bottom: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
		flex-shrink: 0;
	}

	.inspector-title-block {
		min-width: 0;
		flex: 1;
	}

	.inspector-title-block h2 {
		margin: 0;
		font-size: var(--text-md);
		font-weight: var(--weight-semibold);
		line-height: var(--leading-snug);
		color: var(--color-text-primary);
		overflow-wrap: anywhere;
	}

	.inspector-meta-line {
		margin-top: 4px;
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		font-size: var(--text-caption);
		color: var(--color-text-muted);
	}

	.mono {
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums;
	}

	.safety-pill {
		padding: 1px 6px;
		border-radius: var(--radius-full);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		background: var(--color-surface-overlay);
		color: var(--color-text-secondary);
	}

	.safety-pill.ok {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}

	.safety-pill.warn {
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}

	.safety-pill.danger {
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}

	.inspector-head-actions {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		flex-shrink: 0;
	}

	.save-pill {
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		padding: 2px 8px;
		border-radius: var(--radius-full);
		background: var(--color-surface-overlay);
		color: var(--color-text-muted);
		white-space: nowrap;
	}

	.save-pill.active {
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}

	.save-pill.saved {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}

	.head-icon-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-muted);
		cursor: pointer;
		transition:
			background-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard);
	}

	.head-icon-btn:hover {
		background: var(--color-surface-overlay);
		border-color: var(--color-border-strong);
		color: var(--color-text-primary);
	}

	.inspector-body {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
		padding: var(--space-4);
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.conflict-banner {
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
		font-size: var(--text-xs);
		line-height: var(--leading-snug);
	}

	.field-group {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.field {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.field-label {
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
		color: var(--color-text-muted);
	}

	.field input,
	.field textarea {
		width: 100%;
		padding: 8px 10px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		font-size: var(--text-sm);
		line-height: var(--leading-snug);
		transition:
			border-color var(--duration-fast) var(--ease-standard),
			background-color var(--duration-fast) var(--ease-standard);
	}

	.field input:hover:not(:disabled),
	.field textarea:hover:not(:disabled) {
		border-color: var(--color-border-strong);
	}

	.field input:focus,
	.field textarea:focus {
		outline: none;
		border-color: var(--color-accent-interactive);
		background: var(--color-surface-sunken);
	}

	.field textarea {
		resize: vertical;
		min-height: 58px;
	}

	.mono-input {
		font-family: var(--font-mono);
		font-size: var(--text-xs);
	}

	.status-segmented {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 4px;
		padding: 3px;
		border-radius: var(--radius-lg);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
	}

	.seg-btn {
		height: 30px;
		border-radius: var(--radius-md);
		border: 1px solid transparent;
		background: transparent;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		cursor: pointer;
		transition:
			background-color var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard);
	}

	.seg-btn:hover:not(:disabled) {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.seg-btn.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		font-weight: var(--weight-semibold);
	}

	.seg-btn.warn.active {
		background: var(--color-status-warn-soft);
		border-color: var(--color-status-warn-border);
		color: var(--color-status-warn);
	}

	.seg-btn.ok.active {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok-border);
		color: var(--color-status-ok);
	}

	.advanced-disclosure {
		border-top: 1px solid var(--color-border-subtle);
		padding-top: var(--space-3);
	}

	.advanced-disclosure summary {
		cursor: pointer;
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		color: var(--color-text-muted);
		user-select: none;
	}

	.advanced-disclosure summary:hover {
		color: var(--color-text-primary);
	}

	.advanced-content {
		margin-top: var(--space-3);
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.field-row-2 {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.spec-list {
		margin: 0;
		padding: var(--space-3);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
		display: grid;
		grid-template-columns: 82px minmax(0, 1fr);
		gap: 6px 10px;
		font-size: var(--text-caption);
	}

	.spec-list dt {
		color: var(--color-text-muted);
	}

	.spec-list dd {
		margin: 0;
		color: var(--color-text-secondary);
		min-width: 0;
	}

	.break-all {
		word-break: break-all;
	}

	.inspector-tabs {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: var(--space-1);
		padding: var(--space-2) var(--space-4);
		border-bottom: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
		flex-shrink: 0;
	}

	.itab {
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-sm);
		border: 1px solid transparent;
		background: transparent;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		cursor: pointer;
	}

	.itab.active {
		background: var(--color-surface-card);
		border-color: var(--color-border-strong);
		color: var(--color-text-primary);
	}

	.sheet-wrap {
		border-radius: var(--radius-md);
		overflow: hidden;
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
	}

	.sheet-img {
		display: block;
		width: 100%;
		height: auto;
	}

	.dossier-pitch {
		margin: 0;
		font-size: var(--text-xs);
		line-height: 1.45;
		color: var(--color-text-secondary);
	}

	.badge-row {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
	}

	.intel-badge {
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
		color: var(--color-text-secondary);
		font-size: var(--text-caption);
		text-transform: capitalize;
	}

	.intel-badge.accent {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}

	.intel-badge.warn {
		background: var(--color-status-warn-soft);
		border-color: var(--color-status-warn-border);
		color: var(--color-status-warn);
	}

	.intel-section {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding-top: var(--space-2);
		border-top: 1px solid var(--color-border-subtle);
	}

	.intel-muted {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}

	.intel-empty {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		padding: var(--space-4);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
	}

	.intel-cta {
		align-self: flex-start;
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		cursor: pointer;
	}

	.lyric-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
	}

	.lyric-search {
		width: 130px;
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
		color: var(--color-text-primary);
		font-size: var(--text-caption);
	}

	.lyric-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		max-height: 220px;
		overflow-y: auto;
		padding: var(--space-2);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
		font-size: var(--text-caption);
	}

	.lyric-line {
		display: grid;
		grid-template-columns: 44px minmax(0, 1fr);
		gap: var(--space-2);
		color: var(--color-text-secondary);
	}

	.lyric-ts {
		color: var(--color-text-muted);
		font-family: var(--font-mono);
	}

	.lyric-blob {
		margin: 0;
		font-size: var(--text-caption);
		line-height: 1.5;
		color: var(--color-text-secondary);
		white-space: pre-wrap;
	}

	.rel-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.rel-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		padding: var(--space-2);
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
	}

	.rel-info {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		min-width: 0;
	}

	.rel-info strong {
		font-size: var(--text-xs);
		color: var(--color-text-primary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.rel-sub {
		font-size: var(--text-caption);
		color: var(--color-text-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.rel-actions {
		display: flex;
		gap: var(--space-1);
		flex-shrink: 0;
	}

	.rel-btn {
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		font-size: var(--text-caption);
		cursor: pointer;
	}

	.rel-btn.accent {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}
</style>
