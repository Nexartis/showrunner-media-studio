<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { beforeNavigate } from '$app/navigation';
	import { SvelteSet } from 'svelte/reactivity';
	import { StationSubnav } from '$lib/components/shared';
	import { Button } from '$lib/components/ui';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import type { BrandingReviewItem, RebrandJob } from '$lib/server/branding-service';
	import { formatDuration } from '$lib/studio/shared';

	interface Props {
		embedded?: boolean;
		onNavigateStation?: (station: string) => void;
		onDraftStateChange?: (state: { dirty: boolean; busy: boolean }) => void;
	}
	let {
		embedded = false,
		onNavigateStation,
		onDraftStateChange
	}: Props = $props();

	type Filter = 'all' | 'branded' | 'review' | 'approved' | 'flagged' | 'test';
	const FILTERS: Array<{ id: Filter; label: string }> = [
		{ id: 'all', label: 'All' },
		{ id: 'branded', label: 'Branded' },
		{ id: 'review', label: 'Needs review' },
		{ id: 'approved', label: 'Approved' },
		{ id: 'flagged', label: 'Flagged' },
		{ id: 'test', label: 'Test' }
	];

	const RESEARCH_READY = new Set(['verified', 'needs_review']);
	const RESEARCH_STATUS_LABEL: Record<string, string> = {
		pending: 'Not validated',
		verified: 'Verified',
		needs_review: 'Needs review',
		unverified: 'Unverified',
		unavailable: 'Unavailable'
	};
	const CONTEXT_FLAG_LABEL: Record<string, string> = {
		explicit_title_review: 'Explicit title',
		duration_over_10m: 'Long (>10m)',
		duration_under_30s: 'Short (<30s)',
		missing_audio_stream: 'No audio',
		below_720p: 'Below 720p',
		vertical_aspect: 'Vertical',
		probe_error: 'Probe error'
	};
	const SAFETY_LABEL: Record<string, string> = {
		clear: 'Content clear',
		needs_review: 'Content review',
		blocked: 'Content blocked',
		unavailable: 'QC unavailable'
	};
	const RESEARCH_LINKS_KEY = 'branding_research_links_v1';

	function researchLabel(status: string): string {
		return RESEARCH_STATUS_LABEL[status] ?? status.replaceAll('_', ' ');
	}

	function researchReady(status: string): boolean {
		return RESEARCH_READY.has(status);
	}

	function safetyBadgeClass(status: string | undefined): string {
		if (status === 'clear') return 'ok';
		if (status === 'needs_review') return 'warn';
		if (status === 'blocked') return 'danger';
		return 'neutral';
	}

	function statusClass(status: string): string {
		if (status === 'verified') return 'ok';
		if (status === 'needs_review') return 'warn';
		if (status === 'unavailable') return 'danger';
		if (status === 'unverified') return 'muted';
		return 'neutral';
	}

	function isFlagged(item: BrandingReviewItem): boolean {
		return (
			Boolean(item.contextFlags?.length) ||
			Boolean(item.probeError) ||
			item.analysis?.safetyStatus === 'needs_review' ||
			item.analysis?.safetyStatus === 'blocked'
		);
	}

	function readResearchLinks(): Record<string, string> {
		if (typeof window === 'undefined') return {};
		try {
			const raw = window.localStorage.getItem(RESEARCH_LINKS_KEY);
			if (!raw) return {};
			const parsed = JSON.parse(raw) as Record<string, unknown>;
			return Object.fromEntries(
				Object.entries(parsed).filter(
					(entry): entry is [string, string] => typeof entry[1] === 'string'
				)
			);
		} catch {
			return {};
		}
	}

	function persistResearchLinks(links: Record<string, string>): void {
		if (typeof window === 'undefined') return;
		try {
			window.localStorage.setItem(RESEARCH_LINKS_KEY, JSON.stringify(links));
		} catch {
			// Session-only fallback if storage is restricted.
		}
	}

	let items = $state<BrandingReviewItem[]>([]);
	let loading = $state(true);
	let error = $state('');
	let filter = $state<Filter>('all');
	let search = $state('');
	let selectedSha = $state('');
	let selected = new SvelteSet<string>();

	let analyzing = $state(false);
	let validating = $state(false);
	let validatingSha = $state('');
	let savingSha = $state('');
	let rerenderingSha = $state('');
	let syncingCatalog = $state(false);
	let researchSha = $state('');
	let researchLinks = $state<Record<string, string>>({});
	let job = $state<RebrandJob | null>(null);
	let jobTimer: ReturnType<typeof setTimeout> | null = null;
	let toast = $state('');
	let toastTimer: ReturnType<typeof setTimeout> | null = null;
	let baseline = $state<Record<string, string>>({});

	let previewVariant = $state<'branded' | 'original'>('branded');
	let playerMuted = $state(false);
	let mediaVersion = $state(1);
	let previewVideoEl = $state<HTMLVideoElement | null>(null);
	let detailsOpen = $state(false);

	function editableSignature(item: BrandingReviewItem): string {
		return JSON.stringify([
			item.label.title,
			item.label.artist,
			item.label.handle,
			item.label.platform,
			item.label.template,
			item.decision,
			item.note,
			item.reviewerName
		]);
	}

	function rememberBaseline(rows: BrandingReviewItem[]): void {
		baseline = Object.fromEntries(rows.map((item) => [item.sourceSha256, editableSignature(item)]));
	}

	const visible = $derived.by(() => {
		const needle = search.trim().toLowerCase();
		return items.filter((item) => {
			if (filter === 'branded' && !item.brandedPath) return false;
			if (filter === 'review' && !['pending', 'needs_correction', 'held'].includes(item.decision))
				return false;
			if (filter === 'approved' && item.decision !== 'approved') return false;
			if (filter === 'flagged' && !isFlagged(item)) return false;
			if (filter === 'test' && !item.isTest) return false;
			if (filter !== 'test' && item.isTest) return false;
			if (!needle) return true;
			return `${item.label.title} ${item.label.artist} ${item.label.handle} ${item.fileName}`
				.toLowerCase()
				.includes(needle);
		});
	});

	const selectedIndex = $derived(visible.findIndex((item) => item.sourceSha256 === selectedSha));
	const selectedItem = $derived(
		items.find((item) => item.sourceSha256 === selectedSha) ?? visible[0] ?? null
	);

	const realItems = $derived(items.filter((item) => !item.isTest));
	const filterCounts = $derived.by(() => {
		const count = (matcher: (item: BrandingReviewItem) => boolean) => items.filter(matcher).length;
		return {
			all: realItems.length,
			branded: count((item) => !item.isTest && Boolean(item.brandedPath)),
			review: count(
				(item) => !item.isTest && ['pending', 'needs_correction', 'held'].includes(item.decision)
			),
			approved: count((item) => !item.isTest && item.decision === 'approved'),
			flagged: count((item) => !item.isTest && isFlagged(item)),
			test: count((item) => item.isTest)
		} satisfies Record<Filter, number>;
	});

	const readyCount = $derived(
		realItems.filter(
			(item) => item.decision === 'approved' && RESEARCH_READY.has(item.researchStatus)
		).length
	);
	const brandedCount = $derived(realItems.filter((item) => Boolean(item.brandedPath)).length);
	const dirtyRows = $derived(
		items.filter((item) => baseline[item.sourceSha256] !== editableSignature(item))
	);
	const selectedDirty = $derived(
		selectedItem
			? baseline[selectedItem.sourceSha256] !== editableSignature(selectedItem)
			: false
	);
	const busy = $derived(
		Boolean(
			savingSha ||
				validating ||
				validatingSha ||
				researchSha ||
				analyzing ||
				rerenderingSha ||
				syncingCatalog
		)
	);
	const ready = $derived(
		realItems.length > 0 && readyCount === realItems.length && dirtyRows.length === 0
	);
	$effect(() => onDraftStateChange?.({ dirty: dirtyRows.length > 0, busy }));

	beforeNavigate((navigation) => {
		if (dirtyRows.length > 0 && !window.confirm('Leave with unsaved label edits?')) {
			navigation.cancel();
		}
	});

	const selectedResearchReady = $derived(
		selectedItem ? researchReady(selectedItem.researchStatus) : false
	);
	const approvedRealCount = $derived(
		realItems.filter((item) => item.decision === 'approved').length
	);
	const rebrandLabel = $derived(
		selected.size
			? `Re-brand selected (${selected.size})`
			: `Re-brand all approved (${approvedRealCount})`
	);
	const effectivePreviewVariant = $derived<'branded' | 'original'>(
		selectedItem?.brandedPath && previewVariant === 'branded' ? 'branded' : 'original'
	);
	const previewSrc = $derived(
		selectedItem
			? `/api/branding/media?sha=${encodeURIComponent(selectedItem.sourceSha256)}&variant=${effectivePreviewVariant}&v=${mediaVersion}`
			: ''
	);

	function warnUnsaved(event: BeforeUnloadEvent): void {
		if (dirtyRows.length > 0) {
			event.preventDefault();
			event.returnValue = '';
		}
	}

	onMount(() => {
		researchLinks = readResearchLinks();
		window.addEventListener('beforeunload', warnUnsaved);
		void load();
	});
	onDestroy(() => {
		if (jobTimer) clearTimeout(jobTimer);
		if (toastTimer) clearTimeout(toastTimer);
		if (typeof window !== 'undefined') window.removeEventListener('beforeunload', warnUnsaved);
	});

	function showToast(message: string): void {
		toast = message;
		if (toastTimer) clearTimeout(toastTimer);
		toastTimer = setTimeout(() => (toast = ''), 4000);
	}

	async function load(): Promise<void> {
		if (dirtyRows.length > 0) {
			error = 'Save or discard your edits before reloading.';
			return;
		}
		loading = true;
		error = '';
		try {
			const response = await fetch('/api/branding/review');
			const data = await response.json();
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Branding review unavailable');
			items = data.items;
			rememberBaseline(items);
			if (!selectedSha || !items.some((item) => item.sourceSha256 === selectedSha)) {
				const first = items.find((item) => !item.isTest) ?? items[0];
				if (first) selectedSha = first.sourceSha256;
			}
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			loading = false;
		}
	}

	function selectByIndex(index: number): void {
		const target = visible[index];
		if (!target) return;
		selectedSha = target.sourceSha256;
	}

	function toggleSelected(sha: string): void {
		if (selected.has(sha)) selected.delete(sha);
		else selected.add(sha);
	}

	function updateField(
		sha: string,
		field: 'title' | 'artist' | 'handle' | 'platform' | 'note' | 'reviewerName',
		value: string
	): void {
		items = items.map((item) => {
			if (item.sourceSha256 !== sha) return item;
			if (field === 'note' || field === 'reviewerName') {
				return { ...item, saved: false, [field]: value };
			}
			return { ...item, saved: false, label: { ...item.label, [field]: value } };
		});
	}

	function setDecision(item: BrandingReviewItem, decision: BrandingReviewItem['decision']): void {
		items = items.map((row) =>
			row.sourceSha256 === item.sourceSha256 ? { ...row, decision, saved: false } : row
		);
	}

	function savedDecision(item: BrandingReviewItem): BrandingReviewItem['decision'] {
		const signature = baseline[item.sourceSha256];
		if (!signature) return item.decision;
		try {
			const parsed = JSON.parse(signature) as unknown[];
			return (parsed[5] as BrandingReviewItem['decision']) ?? item.decision;
		} catch {
			return item.decision;
		}
	}

	function seekPreview(targetSeconds: number): void {
		if (!previewVideoEl) return;
		const duration = Number.isFinite(previewVideoEl.duration)
			? previewVideoEl.duration
			: (selectedItem?.durationSeconds ?? 0);
		const clamped =
			targetSeconds < 0 ? Math.max(0, duration + targetSeconds) : Math.max(0, targetSeconds);
		previewVideoEl.currentTime = clamped;
		void previewVideoEl.play().catch(() => {});
	}

	function togglePlayPause(): void {
		if (!previewVideoEl) return;
		if (previewVideoEl.paused) void previewVideoEl.play().catch(() => {});
		else previewVideoEl.pause();
	}

	async function saveItem(item: BrandingReviewItem, decision = item.decision): Promise<boolean> {
		savingSha = item.sourceSha256;
		error = '';
		try {
			const response = await fetch('/api/branding/review', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					sourceSha256: item.sourceSha256,
					sourcePath: item.filePath,
					title: item.label.title,
					artist: item.label.artist,
					handle: item.label.handle,
					platform: item.label.platform,
					template: item.label.template,
					decision,
					note: item.note,
					reviewerName: item.reviewerName,
					expectedUpdatedAt: item.updatedAt
				})
			});
			const data = await response.json();
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Label save refused');
			const nextItems = items.map((row) =>
				row.sourceSha256 === item.sourceSha256
					? { ...row, saved: true, decision: data.saved.decision, updatedAt: data.saved.updatedAt }
					: row
			);
			items = nextItems;
			const savedRow = nextItems.find((row) => row.sourceSha256 === item.sourceSha256);
			if (savedRow) baseline = { ...baseline, [item.sourceSha256]: editableSignature(savedRow) };
			showToast('Label saved.');
			return true;
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
			const durable = savedDecision(item);
			items = items.map((row) =>
				row.sourceSha256 === item.sourceSha256
					? { ...row, decision: durable, saved: false }
					: row
			);
			return false;
		} finally {
			savingSha = '';
		}
	}

	async function saveAndRerender(item: BrandingReviewItem): Promise<void> {
		rerenderingSha = item.sourceSha256;
		error = '';
		try {
			let current = item;
			if (!researchReady(current.researchStatus)) {
				const draftSaved = await saveItem(
					current,
					current.decision === 'approved' ? 'pending' : current.decision
				);
				if (!draftSaved) return;
				await validateMany([current.sourceSha256]);
				const refreshed = items.find((row) => row.sourceSha256 === item.sourceSha256);
				if (!refreshed || !researchReady(refreshed.researchStatus)) {
					error = 'Validate the label before re-rendering.';
					return;
				}
				current = refreshed;
			}
			const approved = await saveItem(current, 'approved');
			if (!approved) return;
			const response = await fetch('/api/branding/rebrand', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ sourceShas: [current.sourceSha256] })
			});
			const data = await response.json();
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Re-brand refused');
			job = data.job;
			pollJob();
			showToast(`Re-rendering "${current.label.title}"…`);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			rerenderingSha = '';
		}
	}

	async function analyzeVideos(shas?: string[]): Promise<void> {
		analyzing = true;
		error = '';
		try {
			const response = await fetch('/api/branding/analyze', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(shas?.length ? { sourceShas: shas } : {})
			});
			const data = await response.json();
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Video QC analysis failed');
			items = data.items;
			const warnNote =
				Array.isArray(data.warnings) && data.warnings.length
					? ` · ${data.warnings.length} warning(s)`
					: '';
			showToast(
				`QC complete (${data.analyzedCount ?? 0} fresh, ${data.cachedCount ?? 0} cached${warnNote}).`
			);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			analyzing = false;
		}
	}

	async function validateMany(shas?: string[]): Promise<void> {
		if (dirtyRows.length > 0) {
			error = 'Save or discard your edits before validating.';
			return;
		}
		validating = true;
		error = '';
		try {
			const response = await fetch('/api/branding/validate', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(shas?.length ? { sourceShas: shas } : {})
			});
			const data = await response.json();
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Validation failed');
			items = data.items;
			rememberBaseline(items);
			showToast('Research validation refreshed.');
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			validating = false;
		}
	}

	async function validateItem(item: BrandingReviewItem): Promise<void> {
		validatingSha = item.sourceSha256;
		try {
			await validateMany([item.sourceSha256]);
		} finally {
			validatingSha = '';
		}
	}

	async function createResearch(item: BrandingReviewItem): Promise<void> {
		researchSha = item.sourceSha256;
		error = '';
		try {
			const response = await fetch('/api/branding/research', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					subject: item.label.artist,
					featuredWork: item.label.title,
					confirm: true
				})
			});
			const data = await response.json();
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Research topic refused');
			const nextLinks = { ...researchLinks, [item.sourceSha256]: data.href };
			researchLinks = nextLinks;
			persistResearchLinks(nextLinks);
			showToast('Research topic created.');
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			researchSha = '';
		}
	}

	async function rebrand(): Promise<void> {
		error = '';
		try {
			const response = await fetch('/api/branding/rebrand', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ sourceShas: selected.size ? [...selected] : undefined })
			});
			const data = await response.json();
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Re-brand refused');
			job = data.job;
			pollJob();
			showToast('Re-brand job started.');
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		}
	}

	async function syncToCatalog(): Promise<void> {
		syncingCatalog = true;
		error = '';
		try {
			const response = await fetch('/api/local/show-compiler/sync-local', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({})
			});
			const data = await response.json();
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Catalog sync failed');
			showToast(`Synced ${data.synced ?? 0} video(s) into Show Compiler (${data.total ?? 0} total).`);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			syncingCatalog = false;
		}
	}

	function pollJob(): void {
		if (jobTimer) clearTimeout(jobTimer);
		const activeId = job?.id;
		if (!activeId) return;
		const schedule = () => {
			jobTimer = setTimeout(tick, 2000);
		};
		const tick = async () => {
			if (job?.id !== activeId) return;
			let keepPolling = true;
			try {
				const response = await fetch(`/api/branding/jobs/${encodeURIComponent(activeId)}`);
				const data = await response.json();
				if (data.ok && data.job && job?.id === activeId) {
					job = data.job;
					keepPolling = data.job.status === 'running';
				}
			} catch {
				// Retry on next tick.
			}
			if (keepPolling && job?.id === activeId) schedule();
			else {
				jobTimer = null;
				if (job?.status === 'completed') {
					mediaVersion += 1;
					previewVariant = 'branded';
					if (dirtyRows.length === 0) void load();
					showToast('Render complete — preview updated.');
				}
			}
		};
		schedule();
	}

	function openDossier(item: BrandingReviewItem): void {
		if (item.research?.dossier?.href) {
			window.open(item.research.dossier.href, '_blank', 'noopener,noreferrer');
		}
	}
</script>

<div class="review-shell" class:embedded>
	<h1 class="sr-only">Label Review</h1>
	<StationSubnav
		label="Brand and label review"
		tabs={[
			{
				id: 'review',
				label: realItems.length
					? `Brand & Label (${brandedCount}/${realItems.length})`
					: 'Brand & Label'
			}
		]}
		activeId="review"
		onSelect={() => {}}
	>
		{#snippet actions()}
			<span class="verdict-pill" class:ready role="status">
				{ready ? 'READY FOR FINISHING' : 'REVIEW IN PROGRESS'} · {readyCount}/{realItems.length} approved
			</span>
			<button
				type="button"
				class="btn-ghost"
				onclick={() => void analyzeVideos(selected.size ? [...selected] : undefined)}
				disabled={analyzing || !realItems.length}
			>
				{analyzing ? 'Analyzing…' : 'Analyze QC'}
			</button>
			<button
				type="button"
				class="btn-ghost"
				onclick={() => void validateMany([...selected])}
				disabled={validating || !realItems.length}
			>
				{validating ? 'Validating…' : `Validate ${selected.size || 'all'}`}
			</button>
			<button
				type="button"
				class="btn-ghost"
				onclick={() => void rebrand()}
				disabled={validating || !approvedRealCount}
			>
				{rebrandLabel}
			</button>
			<button
				type="button"
				class="btn-primary"
				onclick={() => void syncToCatalog()}
				disabled={syncingCatalog || !brandedCount}
			>
				{syncingCatalog ? 'Syncing…' : 'Send to Show Catalog'}
			</button>
		{/snippet}
	</StationSubnav>

	{#if toast}
		<div class="status-banner" role="status">{toast}</div>
	{/if}
	{#if error}
		<div class="error-banner" role="alert">{error}</div>
	{/if}

	{#if job}
		<div class="job-strip" aria-label="Re-brand job">
			<div class="job-strip-meta">
				<strong>Re-brand job {job.id}</strong>
				<span>
					{job.status} · {job.completed ?? 0}/{job.itemCount} branded
					{job.failed ? ` · ${job.failed} failed` : ''}
				</span>
				<span class="mono">{job.outDir}</span>
			</div>
			<progress value={job.progress ?? 0} max="1"></progress>
		</div>
	{/if}

	{#if loading}
		<div class="empty-state" role="status">Scanning incoming videos…</div>
	{:else if items.length === 0}
		<div class="empty-state">
			<h2>No incoming videos yet</h2>
			<p>
				No incoming videos were found. Download submissions from your connected Showrunner, then
				reload to review and brand them.
			</p>
			<div class="empty-actions">
				<Button variant="primary" size="sm" onclick={() => void load()}>Reload intake</Button>
				{#if onNavigateStation}
					<Button variant="secondary" size="sm" onclick={() => onNavigateStation('showrunner')}>
						Open Download Manager
					</Button>
				{/if}
			</div>
		</div>
	{:else}
		<div class="studio-grid">
			<!-- Left primary stage: Broadcast Video Monitor up top + Focused Editor below -->
			<section class="stage-pane">
				{#if selectedItem}
					<div class="player-card">
						<div class="player-bar">
							<div class="source-tabs" role="tablist" aria-label="Video version">
								<button
									type="button"
									role="tab"
									aria-selected={effectivePreviewVariant === 'branded'}
									class:active={effectivePreviewVariant === 'branded'}
									disabled={!selectedItem.brandedPath}
									onclick={() => (previewVariant = 'branded')}
								>
									Branded
								</button>
								<button
									type="button"
									role="tab"
									aria-selected={effectivePreviewVariant === 'original'}
									class:active={effectivePreviewVariant === 'original'}
									onclick={() => (previewVariant = 'original')}
								>
									Original
								</button>
							</div>
							<div class="transport">
								<button
									type="button"
									class="btn-ghost"
									disabled={selectedIndex <= 0}
									onclick={() => selectByIndex(selectedIndex - 1)}
								>
									Prev
								</button>
								<button type="button" class="btn-ghost" onclick={togglePlayPause}>
									Play / Pause
								</button>
								<button
									type="button"
									class="btn-ghost"
									disabled={selectedIndex < 0 || selectedIndex >= visible.length - 1}
									onclick={() => selectByIndex(selectedIndex + 1)}
								>
									Next
								</button>
								<button type="button" class="btn-ghost" onclick={() => seekPreview(0)}>
									Intro (0s)
								</button>
								<button type="button" class="btn-ghost" onclick={() => seekPreview(-4.5)}>
									Outro (-4.5s)
								</button>
								<button
									type="button"
									class="btn-ghost"
									onclick={() => (playerMuted = !playerMuted)}
								>
									{playerMuted ? 'Sound on' : 'Mute'}
								</button>
							</div>
						</div>

						<div class="video-frame">
							{#key previewSrc}
								<video
									bind:this={previewVideoEl}
									src={previewSrc}
									muted={playerMuted}
									controls
									preload="metadata"
									playsinline
								>
									<track kind="captions" />
								</video>
							{/key}
						</div>

						<div class="player-caption">
							<span class="caption-title">
								{selectedIndex >= 0 ? `${selectedIndex + 1}/${visible.length} · ` : ''}{selectedItem
									.label.title}
							</span>
							<span class="caption-meta">
								{formatDuration(selectedItem.durationSeconds)} · {selectedItem.width ?? '?'}×{selectedItem.height ??
									'?'} · {selectedItem.codec ?? 'video'}{#if selectedItem.audioCodec} / {selectedItem.audioCodec}{/if}
							</span>
						</div>
					</div>

					<!-- Focused Editor Card for the active video -->
					<div class="editor-card" role="row" aria-label={selectedItem.fileName}>
						<div class="editor-head">
							<div class="editor-badges">
								{#if selectedItem.brandedPath}
									<span class="badge ok">Branded</span>
								{:else}
									<span class="badge neutral">Unbranded</span>
								{/if}
								{#if selectedItem.analysis}
									<span class="badge {safetyBadgeClass(selectedItem.analysis.safetyStatus)}">
										{SAFETY_LABEL[selectedItem.analysis.safetyStatus] ??
											selectedItem.analysis.safetyStatus}
									</span>
								{:else}
									<span class="badge neutral">QC pending</span>
								{/if}
								<span class="badge {statusClass(selectedItem.researchStatus)}">
									{researchLabel(selectedItem.researchStatus)}
								</span>
								{#each selectedItem.contextFlags ?? [] as flag (flag)}
									<span class="badge warn">{CONTEXT_FLAG_LABEL[flag] ?? flag}</span>
								{/each}
							</div>
							<span class="save-state">
								{selectedDirty
									? 'Unsaved edits'
									: selectedItem.saved
										? 'Saved'
										: 'Draft'}
							</span>
						</div>

						<div class="editor-fields">
							<label class="field">
								<span>Title</span>
								<input
									aria-label={`${selectedItem.fileName} title`}
									value={selectedItem.label.title}
									oninput={(event) =>
										updateField(selectedItem.sourceSha256, 'title', event.currentTarget.value)}
								/>
							</label>
							<label class="field">
								<span>Artist / Creator</span>
								<input
									aria-label={`${selectedItem.fileName} artist`}
									value={selectedItem.label.artist}
									oninput={(event) =>
										updateField(selectedItem.sourceSha256, 'artist', event.currentTarget.value)}
								/>
							</label>
							<label class="field">
								<span>Social Handle</span>
								<input
									aria-label={`${selectedItem.fileName} handle`}
									value={selectedItem.label.handle}
									placeholder="X: @handle or IG: @handle"
									oninput={(event) =>
										updateField(selectedItem.sourceSha256, 'handle', event.currentTarget.value)}
								/>
							</label>
							<label class="field">
								<span>Review Status</span>
								<select
									aria-label={`${selectedItem.fileName} decision`}
									value={selectedItem.decision}
									onchange={(event) =>
										setDecision(
											selectedItem,
											event.currentTarget.value as BrandingReviewItem['decision']
										)}
								>
									<option value="pending">Pending</option>
									<option value="approved">Approved</option>
									<option value="needs_correction">Needs correction</option>
									<option value="held">Held</option>
								</select>
							</label>
						</div>

						<div class="editor-footer">
							<div class="editor-primary-actions">
								<button
									type="button"
									class="btn-primary"
									onclick={() => void saveAndRerender(selectedItem)}
									disabled={
										rerenderingSha === selectedItem.sourceSha256 ||
										savingSha === selectedItem.sourceSha256 ||
										job?.status === 'running'
									}
								>
									{rerenderingSha === selectedItem.sourceSha256
										? 'Starting render…'
										: 'Save & Re-render'}
								</button>
								<button
									type="button"
									class="btn-ghost"
									onclick={() => void saveItem(selectedItem)}
									disabled={savingSha === selectedItem.sourceSha256}
								>
									{savingSha === selectedItem.sourceSha256 ? 'Saving…' : 'Save'}
								</button>
								{#if selectedItem.decision !== 'approved'}
									<button
										type="button"
										class="btn-ghost"
										onclick={() => void saveItem(selectedItem, 'approved')}
										disabled={savingSha === selectedItem.sourceSha256 || !selectedResearchReady}
									>
										Approve
									</button>
								{/if}
							</div>

							<button
								type="button"
								class="details-toggle"
								aria-expanded={detailsOpen}
								onclick={() => (detailsOpen = !detailsOpen)}
							>
								{detailsOpen ? 'Hide QC & SIGNAL details' : 'QC & SIGNAL details'}
							</button>
						</div>

						{#if detailsOpen}
							<div class="details-drawer">
								<div class="details-grid">
									<label class="field">
										<span>Curator note</span>
										<input
											aria-label={`${selectedItem.fileName} note`}
											placeholder="Optional review note"
											value={selectedItem.note}
											oninput={(event) =>
												updateField(selectedItem.sourceSha256, 'note', event.currentTarget.value)}
										/>
									</label>
									<label class="field">
										<span>Reviewer</span>
										<input
											aria-label="Reviewer name"
											value={selectedItem.reviewerName}
											oninput={(event) =>
												updateField(
													selectedItem.sourceSha256,
													'reviewerName',
													event.currentTarget.value
												)}
										/>
									</label>
								</div>

								{#if selectedItem.analysis?.safetyReasons?.length}
									<p class="detail-line">
										<strong>QC evidence:</strong>
										{selectedItem.analysis.safetyReasons.join(' · ')}
									</p>
								{/if}
								{#if selectedItem.research?.excerpt}
									<p class="detail-line">
										<strong>Source metadata:</strong>
										{selectedItem.research.excerpt}
									</p>
								{/if}
								{#if selectedItem.research?.conflictNotes?.length}
									<p class="detail-line warn-text">
										{selectedItem.research.conflictNotes.join(' ')}
									</p>
								{/if}
								<p class="detail-line mono">{selectedItem.filePath}</p>

								<div class="detail-actions">
									<button
										type="button"
										class="btn-mini"
										onclick={() => void analyzeVideos([selectedItem.sourceSha256])}
										disabled={analyzing}
									>
										{analyzing ? 'Analyzing…' : 'Re-run QC'}
									</button>
									<button
										type="button"
										class="btn-mini"
										onclick={() => void validateItem(selectedItem)}
										disabled={validatingSha === selectedItem.sourceSha256}
									>
										{validatingSha === selectedItem.sourceSha256
											? 'Checking…'
											: 'Validate with SIGNAL'}
									</button>
									{#if selectedItem.research?.dossier}
										<button
											type="button"
											class="btn-mini"
											onclick={() => openDossier(selectedItem)}
										>
											Open dossier
										</button>
									{:else if researchLinks[selectedItem.sourceSha256]}
										<button
											type="button"
											class="btn-mini"
											onclick={() =>
												window.open(
													researchLinks[selectedItem.sourceSha256],
													'_blank',
													'noopener,noreferrer'
												)}
										>
											Open research topic
										</button>
									{:else}
										<button
											type="button"
											class="btn-mini"
											onclick={() => void createResearch(selectedItem)}
											disabled={researchSha === selectedItem.sourceSha256}
										>
											{researchSha === selectedItem.sourceSha256
												? 'Creating…'
												: 'Research creator'}
										</button>
									{/if}
								</div>
							</div>
						{/if}
					</div>
				{/if}
			</section>

			<!-- Right Rail (410px, mirrors Show Compiler Library rail): Clean Scannable Queue -->
			<aside class="queue-pane" aria-label="Incoming videos queue">
				<div class="queue-controls">
					<div class="queue-search-row">
						<input
							class="search-input"
							type="search"
							placeholder="Search title, artist, or handle…"
							aria-label="Search branding review"
							value={search}
							oninput={(event) => (search = event.currentTarget.value)}
						/>
						<button
							type="button"
							class="btn-mini"
							onclick={() => void load()}
							disabled={loading}
							title="Reload intake"
						>
							Reload
						</button>
					</div>
					<div class="filter-tabs" role="tablist" aria-label="Filter queue">
						{#each FILTERS as option (option.id)}
							{#if option.id !== 'test' || filterCounts.test > 0}
								<button
									type="button"
									role="tab"
									aria-selected={filter === option.id}
									class:active={filter === option.id}
									onclick={() => (filter = option.id)}
								>
									{option.label}
									<span class="tab-count">{filterCounts[option.id]}</span>
								</button>
							{/if}
						{/each}
					</div>
				</div>

				<div class="queue-meta">
					<span>Showing {visible.length} of {items.length}</span>
					{#if selected.size > 0}
						<button type="button" class="link-btn" onclick={() => selected.clear()}>
							Clear selection ({selected.size})
						</button>
					{/if}
				</div>

				<ul class="queue-list">
					{#each visible as item (item.sourceSha256)}
						{@const active = selectedItem?.sourceSha256 === item.sourceSha256}
						{@const flagged = isFlagged(item)}
						<li class="queue-row" class:active>
							<input
								type="checkbox"
								class="row-check"
								aria-label={`Select ${item.label.title}`}
								checked={selected.has(item.sourceSha256)}
								onclick={(event) => event.stopPropagation()}
								onchange={() => toggleSelected(item.sourceSha256)}
							/>
							<button
								type="button"
								class="row-main"
								onclick={() => (selectedSha = item.sourceSha256)}
							>
								<div class="row-top">
									<strong class="row-title">{item.label.title}</strong>
									<span class="row-dur">{formatDuration(item.durationSeconds)}</span>
								</div>
								<div class="row-sub">
									<span>
										{item.label.artist}{#if item.label.handle} · {item.label.handle}{/if}
									</span>
								</div>
								<div class="row-pills">
									{#if item.brandedPath}
										<span class="mini-pill ok">Branded</span>
									{:else}
										<span class="mini-pill neutral">Raw</span>
									{/if}
									{#if item.analysis?.safetyStatus === 'clear'}
										<span class="mini-pill ok">QC Clear</span>
									{:else if item.analysis}
										<span class="mini-pill {safetyBadgeClass(item.analysis.safetyStatus)}">
											{SAFETY_LABEL[item.analysis.safetyStatus] ?? item.analysis.safetyStatus}
										</span>
									{/if}
									{#if flagged}
										{#each item.contextFlags ?? [] as flag (flag)}
											<span class="mini-pill warn">{CONTEXT_FLAG_LABEL[flag] ?? flag}</span>
										{/each}
									{/if}
									{#if item.decision === 'approved'}
										<span class="mini-pill accent">Approved</span>
									{:else if item.decision === 'held'}
										<span class="mini-pill warn">Held</span>
									{:else if item.decision === 'needs_correction'}
										<span class="mini-pill warn">Fix</span>
									{/if}
								</div>
							</button>
							<span class="row-play" aria-hidden="true">
								<StudioIcon name="play" size={14} />
							</span>
						</li>
					{/each}
				</ul>
			</aside>
		</div>
	{/if}
</div>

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
	.review-shell {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
	}
	.verdict-pill {
		font-size: var(--text-2xs);
		font-weight: 600;
		letter-spacing: var(--tracking-wide);
		padding: 0.25rem 0.55rem;
		border-radius: var(--radius-pill);
		background: var(--color-status-warn-soft);
		border: 1px solid var(--color-status-warn-border);
		color: var(--color-status-warn);
		white-space: nowrap;
	}
	.verdict-pill.ready {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok-border);
		color: var(--color-status-ok);
	}
	.btn-ghost,
	.btn-primary,
	.btn-mini {
		font: inherit;
		font-size: var(--text-xs);
		border-radius: var(--radius-sm);
		padding: 0.34rem 0.65rem;
		cursor: pointer;
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-raised);
		color: var(--color-text-primary);
		transition: background 120ms ease, border-color 120ms ease;
	}
	.btn-ghost:hover:not(:disabled),
	.btn-mini:hover:not(:disabled) {
		border-color: var(--color-border-strong);
		background: var(--color-surface-hover);
	}
	.btn-primary {
		background: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive);
		color: var(--color-surface-bg);
		font-weight: 600;
	}
	.btn-primary:hover:not(:disabled) {
		opacity: 0.92;
	}
	.btn-mini {
		font-size: var(--text-2xs);
		padding: 0.24rem 0.5rem;
	}
	.btn-ghost:disabled,
	.btn-primary:disabled,
	.btn-mini:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
	.status-banner,
	.error-banner {
		padding: 0.42rem 1rem;
		font-size: var(--text-xs);
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.status-banner {
		background: var(--color-accent-interactive-soft);
		color: var(--color-text-primary);
	}
	.error-banner {
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}
	.job-strip {
		display: grid;
		gap: 0.3rem;
		padding: 0.45rem 1rem;
		background: var(--color-surface-card);
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.job-strip-meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.75rem;
		font-size: var(--text-xs);
	}
	.job-strip progress {
		width: 100%;
		height: 0.35rem;
		accent-color: var(--color-accent-interactive);
	}
	.empty-state {
		padding: 2rem;
		max-width: 560px;
		margin: 2rem auto;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		display: grid;
		gap: 0.65rem;
	}
	.empty-state h2 {
		margin: 0;
		font-size: var(--text-lg);
	}
	.empty-state p {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}
	.empty-actions {
		display: flex;
		gap: 0.5rem;
		margin-top: 0.25rem;
	}
	/* Mirrors ShowCompilerWorkspace .compiler-grid exactly */
	.studio-grid {
		flex: 1;
		min-height: 0;
		display: grid;
		grid-template-columns: minmax(0, 1fr) 410px;
		gap: 0.75rem;
		padding: 0.75rem 1rem;
		overflow: hidden;
	}
	.stage-pane {
		min-height: 0;
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		overflow-y: auto;
	}
	.player-card {
		display: flex;
		flex-direction: column;
		gap: 0.45rem;
		padding: 0.65rem;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
	}
	.player-bar {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: center;
		gap: 0.4rem;
	}
	.source-tabs,
	.transport {
		display: flex;
		align-items: center;
		gap: 0.35rem;
		flex-wrap: wrap;
	}
	.source-tabs button {
		font: inherit;
		font-size: var(--text-xs);
		padding: 0.28rem 0.65rem;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
		cursor: pointer;
	}
	.source-tabs button.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		font-weight: 600;
	}
	.source-tabs button:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}
	.video-frame {
		width: 100%;
		aspect-ratio: 16 / 9;
		max-height: 44vh;
		background: var(--color-surface-bg);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		overflow: hidden;
		display: flex;
		align-items: center;
		justify-content: center;
	}
	.video-frame video {
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
	.player-caption {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
		font-size: var(--text-xs);
	}
	.caption-title {
		font-weight: 600;
		color: var(--color-text-primary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.caption-meta {
		color: var(--color-text-muted);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.editor-card {
		display: grid;
		gap: 0.7rem;
		padding: 0.85rem;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
	}
	.editor-head {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
		flex-wrap: wrap;
	}
	.editor-badges {
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem;
		align-items: center;
	}
	.save-state {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.editor-fields {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.65rem;
	}
	.field {
		display: grid;
		gap: 0.25rem;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.field input,
	.field select,
	.search-input {
		width: 100%;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-sm);
		padding: 0.42rem 0.55rem;
		font: inherit;
		font-size: var(--text-xs);
	}
	.field input:focus,
	.field select:focus,
	.search-input:focus {
		outline: none;
		border-color: var(--color-accent-interactive);
	}
	.editor-footer {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
		flex-wrap: wrap;
		padding-top: 0.2rem;
	}
	.editor-primary-actions {
		display: flex;
		gap: 0.45rem;
		flex-wrap: wrap;
	}
	.details-toggle,
	.link-btn {
		border: 0;
		background: transparent;
		color: var(--color-accent-interactive);
		font: inherit;
		font-size: var(--text-xs);
		cursor: pointer;
		padding: 0.2rem 0;
	}
	.details-drawer {
		display: grid;
		gap: 0.5rem;
		padding-top: 0.65rem;
		border-top: 1px solid var(--color-border-subtle);
	}
	.details-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.65rem;
	}
	.detail-line {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		line-height: 1.45;
	}
	.detail-line.warn-text {
		color: var(--color-status-warn);
	}
	.detail-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
	}
	.mono {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		word-break: break-all;
		color: var(--color-text-muted);
	}
	/* Right Rail Queue — mirrors Show Compiler catalog rail */
	.queue-pane {
		min-height: 0;
		display: flex;
		flex-direction: column;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		overflow: hidden;
	}
	.queue-controls {
		display: grid;
		gap: 0.5rem;
		padding: 0.65rem;
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.queue-search-row {
		display: flex;
		gap: 0.4rem;
		align-items: center;
	}
	.filter-tabs {
		display: flex;
		flex-wrap: wrap;
		gap: 0.3rem;
	}
	.filter-tabs button {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		font: inherit;
		font-size: var(--text-2xs);
		padding: 0.22rem 0.5rem;
		border-radius: var(--radius-pill);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
		cursor: pointer;
	}
	.filter-tabs button.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-text-primary);
		font-weight: 600;
	}
	.tab-count {
		color: var(--color-text-muted);
		font-variant-numeric: tabular-nums;
	}
	.queue-meta {
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 0.38rem 0.7rem;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.queue-list {
		list-style: none;
		margin: 0;
		padding: 0.35rem;
		overflow-y: auto;
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
	}
	.queue-row {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		align-items: center;
		gap: 0.45rem;
		padding: 0.5rem 0.55rem;
		border-radius: var(--radius-md);
		border: 1px solid transparent;
		background: var(--color-surface-raised);
		transition: border-color 120ms ease, background 120ms ease;
	}
	.queue-row:hover {
		border-color: var(--color-border-subtle);
	}
	.queue-row.active {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
	}
	.row-check {
		margin: 0;
		cursor: pointer;
	}
	.row-main {
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		padding: 0;
		cursor: pointer;
		display: grid;
		gap: 0.2rem;
		min-width: 0;
	}
	.row-top {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: 0.4rem;
	}
	.row-title {
		font-size: var(--text-xs);
		font-weight: 600;
		color: var(--color-text-primary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.row-dur {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		font-variant-numeric: tabular-nums;
		flex-shrink: 0;
	}
	.row-sub {
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.row-pills {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem;
		margin-top: 0.1rem;
	}
	.row-play {
		color: var(--color-text-muted);
		display: inline-flex;
		align-items: center;
	}
	.badge,
	.mini-pill {
		display: inline-flex;
		align-items: center;
		font-size: var(--text-2xs);
		font-weight: 600;
		padding: 0.14rem 0.45rem;
		border-radius: var(--radius-pill);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
	}
	.mini-pill {
		padding: 0.08rem 0.38rem;
		font-weight: 500;
	}
	.badge.ok,
	.mini-pill.ok {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok-border);
		color: var(--color-status-ok);
	}
	.badge.warn,
	.mini-pill.warn {
		background: var(--color-status-warn-soft);
		border-color: var(--color-status-warn-border);
		color: var(--color-status-warn);
	}
	.badge.danger,
	.mini-pill.danger {
		background: var(--color-status-danger-soft);
		border-color: var(--color-status-danger-border);
		color: var(--color-status-danger);
	}
	.badge.accent,
	.mini-pill.accent {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}
	.badge.muted {
		color: var(--color-text-muted);
	}
	@media (max-width: 1080px) {
		.studio-grid {
			grid-template-columns: 1fr;
			overflow: auto;
		}
		.editor-fields,
		.details-grid {
			grid-template-columns: 1fr;
		}
	}
</style>
