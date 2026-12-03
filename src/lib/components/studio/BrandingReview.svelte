<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { beforeNavigate } from '$app/navigation';
	import { SvelteSet } from 'svelte/reactivity';
	import { Button } from '$lib/components/ui';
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

	type Filter =
		| 'all'
		| 'branded'
		| 'review'
		| 'approved'
		| 'verified'
		| 'needs_review'
		| 'unverified'
		| 'test';
	const FILTERS: Array<{ id: Filter; label: string }> = [
		{ id: 'all', label: 'All incoming' },
		{ id: 'branded', label: 'Branded' },
		{ id: 'review', label: 'Needs review' },
		{ id: 'approved', label: 'Approved' },
		{ id: 'verified', label: 'Research verified' },
		{ id: 'needs_review', label: 'Research review' },
		{ id: 'unverified', label: 'Unverified' },
		{ id: 'test', label: 'Test files' }
	];

	const RESEARCH_READY = new Set(['verified', 'needs_review']);
	const RESEARCH_STATUS_LABEL: Record<string, string> = {
		pending: 'Not validated',
		verified: 'Verified',
		needs_review: 'Needs review',
		unverified: 'Unverified',
		unavailable: 'Unavailable'
	};
	const RESEARCH_LINKS_KEY = 'branding_research_links_v1';

	function researchLabel(status: string): string {
		return RESEARCH_STATUS_LABEL[status] ?? status.replaceAll('_', ' ');
	}

	function sourceCountLabel(count: number): string {
		return `${count} ${count === 1 ? 'source' : 'sources'}`;
	}

	function researchReady(status: string): boolean {
		return RESEARCH_READY.has(status);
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
			// A rejected browser write leaves the link for this session only.
		}
	}

	let items = $state<BrandingReviewItem[]>([]);
	let root = $state('');
	let manifestPath = $state<string | null>(null);
	let summary = $state({
		total: 0,
		approved: 0,
		pending: 0,
		needsCorrection: 0,
		held: 0,
		verified: 0,
		needsReview: 0,
		unverified: 0,
		unavailable: 0,
		test: 0
	});
	let loading = $state(true);
	let error = $state('');
	let filter = $state<Filter>('all');
	let search = $state('');
	let selectedSha = $state('');
	let selected = new SvelteSet<string>();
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

	function safetyBadgeClass(status: string | undefined): string {
		if (status === 'clear') return 'ok';
		if (status === 'needs_review') return 'warn';
		if (status === 'blocked') return 'danger';
		return 'neutral';
	}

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
	let mediaVersion = $state(1);
	let previewVideoEl = $state<HTMLVideoElement | null>(null);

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
			if (filter === 'verified' && item.researchStatus !== 'verified') return false;
			if (filter === 'needs_review' && item.researchStatus !== 'needs_review') return false;
			if (filter === 'unverified' && item.researchStatus !== 'unverified') return false;
			if (filter === 'test' && !item.isTest) return false;
			if (!needle) return true;
			return `${item.fileName} ${item.label.title} ${item.label.artist}`
				.toLowerCase()
				.includes(needle);
		});
	});
	const selectedItem = $derived(items.find((item) => item.sourceSha256 === selectedSha) ?? null);
	const filterCounts = $derived.by(() => {
		const count = (matcher: (item: BrandingReviewItem) => boolean) => items.filter(matcher).length;
		return {
			all: items.length,
			branded: count((item) => Boolean(item.brandedPath)),
			review: count((item) => ['pending', 'needs_correction', 'held'].includes(item.decision)),
			approved: count((item) => item.decision === 'approved'),
			verified: count((item) => item.researchStatus === 'verified'),
			needs_review: count((item) => item.researchStatus === 'needs_review'),
			unverified: count((item) => item.researchStatus === 'unverified'),
			test: count((item) => item.isTest)
		} satisfies Record<Filter, number>;
	});
	const realItems = $derived(items.filter((item) => !item.isTest));
	const readyCount = $derived(
		realItems.filter(
			(item) =>
				item.decision === 'approved' && ['verified', 'needs_review'].includes(item.researchStatus)
		).length
	);
	const dirtyRows = $derived(
		items.filter((item) => baseline[item.sourceSha256] !== editableSignature(item))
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
	const effectivePreviewVariant = $derived<'branded' | 'original'>(
		selectedItem?.brandedPath && previewVariant === 'branded' ? 'branded' : 'original'
	);
	const previewSrc = $derived(
		selectedItem
			? `/api/branding/media?sha=${encodeURIComponent(selectedItem.sourceSha256)}&variant=${effectivePreviewVariant}&v=${mediaVersion}`
			: ''
	);
	// Unsaved edits are never ready: the banner cannot claim readiness while a
	// local decision is not on the intake record.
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
		toastTimer = setTimeout(() => (toast = ''), 3500);
	}

	async function load(): Promise<void> {
		if (dirtyRows.length > 0) {
			error = 'unsaved_label_edits: save or discard your edits before reloading the intake.';
			return;
		}
		loading = true;
		error = '';
		try {
			const response = await fetch('/api/branding/review');
			const data = await response.json();
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Branding review unavailable');
			items = data.items;
			root = data.root;
			manifestPath = data.manifestPath;
			summary = data.summary;
			rememberBaseline(items);
			if (!selectedSha && items[0]) selectedSha = items[0].sourceSha256;
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			loading = false;
		}
	}

	function toggleSelected(sha: string): void {
		if (selected.has(sha)) selected.delete(sha);
		else selected.add(sha);
	}

	function selectAllVisible(): void {
		selected.clear();
		for (const item of visible) {
			if (!item.isTest) selected.add(item.sourceSha256);
		}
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

	async function saveAndRerender(item: BrandingReviewItem): Promise<void> {
		rerenderingSha = item.sourceSha256;
		error = '';
		try {
			let current = item;
			if (!researchReady(current.researchStatus)) {
				// Save any draft label edits first, then validate so approval is permitted.
				const draftSaved = await saveItem(current, current.decision === 'approved' ? 'pending' : current.decision);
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
			showToast(
				`Synced ${data.synced ?? 0} video(s) into Show Compiler catalog (${data.total ?? 0} total).`
			);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			syncingCatalog = false;
		}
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

	function setDecision(item: BrandingReviewItem, decision: BrandingReviewItem['decision']): void {
		items = items.map((row) =>
			row.sourceSha256 === item.sourceSha256 ? { ...row, decision, saved: false } : row
		);
	}

	/** The durable decision recorded at the last load/save, from the baseline signature. */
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
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'Video content analysis failed');
			items = data.items;
			summary = data.summary;
			const warnNote =
				Array.isArray(data.warnings) && data.warnings.length
					? ` · ${data.warnings.length} warning(s)`
					: '';
			showToast(
				`Content & QC analysis complete (${data.analyzedCount ?? 0} fresh, ${data.cachedCount ?? 0} cached${warnNote}).`
			);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			analyzing = false;
		}
	}

	async function validateMany(shas?: string[]): Promise<void> {
		if (dirtyRows.length > 0) {
			error = 'unsaved_label_edits: save or discard your edits before validating.';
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
			if (!response.ok || !data.ok) throw new Error(data.message ?? 'SIGNAL validation failed');
			items = data.items;
			summary = data.summary;
			rememberBaseline(items);
			showToast('SIGNAL research validation refreshed.');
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
			showToast('SIGNAL research topic created. The topic link is kept for this intake row.');
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			researchSha = '';
		}
	}

	async function approveValidated(): Promise<void> {
		validating = true;
		try {
			const alreadyApproved = realItems.filter((item) => item.decision === 'approved').length;
			let approvedNow = 0;
			let failed = 0;
			for (const item of realItems) {
				if (item.decision === 'approved') continue;
				if (!['verified', 'needs_review'].includes(item.researchStatus)) continue;
				setDecision(item, 'approved');
				if (await saveItem({ ...item, decision: 'approved' }, 'approved')) approvedNow += 1;
				else failed += 1;
			}
			showToast(
				failed
					? `${alreadyApproved} already approved / ${approvedNow} approved now; ${failed} failed — review the error and retry.`
					: `${alreadyApproved} already approved / ${approvedNow} approved now.`
			);
		} finally {
			validating = false;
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
				// Keep the last durable job evidence; the next poll retries.
			}
			if (keepPolling && job?.id === activeId) schedule();
			else {
				jobTimer = null;
				if (job?.status === 'completed') {
					mediaVersion += 1;
					previewVariant = 'branded';
					if (dirtyRows.length === 0) void load();
					showToast('Branded video render complete — preview updated.');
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

	function statusClass(status: string): string {
		if (status === 'verified') return 'ok';
		if (status === 'needs_review') return 'warn';
		if (status === 'unavailable') return 'danger';
		if (status === 'unverified') return 'muted';
		return 'neutral';
	}
</script>

<div class="branding-review" class:embedded>
	{#if toast}<div class="toast" role="status">{toast}</div>{/if}
	<header class="branding-header">
		<div>
			<p class="eyebrow">CURATOR STATION · INCOMING BRANDING & LABELS</p>
			<h1>Label Review</h1>
			<p class="lede">
				Every incoming video carries a proposed title, artist and handle. Validate the label with
				the SIGNAL research record, correct it here, then approve it for finishing.
			</p>
		</div>
		<div class="header-actions">
			<Button variant="secondary" size="sm" onclick={() => void load()} disabled={loading}>
				Reload intake
			</Button>
			<Button
				variant="secondary"
				size="sm"
				onclick={() => void analyzeVideos(selected.size ? [...selected] : undefined)}
				disabled={analyzing || (!selected.size && !realItems.length)}
			>
				{analyzing ? 'Analyzing…' : `Analyze QC (${selected.size || realItems.length})`}
			</Button>
			<Button
				variant="ghost"
				size="sm"
				onclick={() => onNavigateStation?.('compilation')}
				disabled={!onNavigateStation}
			>
				Open Compilation NLE
			</Button>
			<Button
				variant="secondary"
				size="sm"
				onclick={() => void validateMany([...selected])}
				disabled={validating || (!selected.size && !realItems.length)}
			>
				{validating ? 'Validating…' : `Validate ${selected.size || 'all'}`}
			</Button>
			<Button
				variant="primary"
				size="sm"
				onclick={() => void approveValidated()}
				disabled={validating || !realItems.length}
			>
				Approve validated
			</Button>
			<Button
				variant="secondary"
				size="sm"
				onclick={() => void rebrand()}
				disabled={validating || !realItems.some((item) => item.decision === 'approved')}
			>
				{rebrandLabel}
			</Button>
			<Button
				variant="primary"
				size="sm"
				onclick={() => void syncToCatalog()}
				disabled={syncingCatalog || !items.some((item) => item.brandedPath)}
			>
				{syncingCatalog ? 'Syncing…' : 'Send to Show Catalog'}
			</Button>
		</div>
	</header>

	<div class="verdict" class:ready class:blocked={!ready} role="status">
		<strong>{ready ? 'READY FOR FINISHING' : 'REVIEW IN PROGRESS'}</strong>
		<span>
			{readyCount} of {realItems.length} incoming labels approved · {summary.verified} research verified
			· {summary.needsReview} need research review · {summary.unverified} unverified
		</span>
		<span class="verdict-next">
			Next: {ready
				? 'Re-brand the approved labels to produce branded copies.'
				: 'Approve validated labels; validate with SIGNAL first where research is missing.'}
		</span>
		<span class="root-line"
			>Intake: {root || 'not configured'} · Manifest: {manifestPath ?? 'filename proposals'}</span
		>
	</div>

	{#if error}<p class="error" role="alert">{error}</p>{/if}

	<div class="filters" aria-label="Branding review filters">
		{#each FILTERS as option (option.id)}
			<button
				type="button"
				class="filter"
				class:active={filter === option.id}
				aria-pressed={filter === option.id}
				onclick={() => (filter = option.id)}
			>
				{option.label}
				<span class="filter-count" class:zero={filterCounts[option.id] === 0}
					>{filterCounts[option.id]}</span
				>
			</button>
		{/each}
		<input
			class="search"
			type="search"
			placeholder="Search title, artist or file…"
			aria-label="Search branding review"
			value={search}
			oninput={(event) => (search = event.currentTarget.value)}
		/>
		<Button variant="ghost" size="sm" onclick={selectAllVisible}>Select visible</Button>
	</div>

	{#if !loading && items.length > 0 && visible.length !== items.length}
		<p class="showing">Showing {visible.length} of {items.length} incoming videos</p>
	{/if}

	{#if loading}
		<p class="empty">Scanning the configured intake root…</p>
	{:else if items.length === 0}
		<p class="empty">
			No incoming videos were found. Point MEDIA_STUDIO_SOURCE_ROOTS_JSON at the weekly intake
			folder, then reload.
		</p>
	{:else}
		<div class="review-grid">
			<div class="table-wrap">
				<table>
					<thead>
						<tr>
							<th scope="col"><span class="sr-only">Select</span></th>
							<th scope="col">Incoming video</th>
							<th scope="col">Proposed label</th>
							<th scope="col">SIGNAL research</th>
							<th scope="col">Decision</th>
							<th scope="col">Actions</th>
						</tr>
					</thead>
					<tbody>
						{#each visible as item (item.sourceSha256)}
							<tr
								class:selected={selectedSha === item.sourceSha256}
								class:test={item.isTest}
								tabindex="0"
								aria-current={selectedSha === item.sourceSha256 ? 'true' : undefined}
								onclick={() => (selectedSha = item.sourceSha256)}
								onkeydown={(event) => {
									if (event.key !== 'Enter' && event.key !== ' ') return;
									event.preventDefault();
									selectedSha = item.sourceSha256;
								}}
							>
								<td>
									<input
										type="checkbox"
										aria-label={`Select ${item.fileName}`}
										checked={selected.has(item.sourceSha256)}
										onclick={(event) => event.stopPropagation()}
										onchange={() => toggleSelected(item.sourceSha256)}
									/>
								</td>
								<td>
									<div class="video-cell">
										<span class="video-dot" aria-hidden="true"></span>
										<div>
											<strong>{item.fileName}</strong>
											<span>
												{formatDuration(item.durationSeconds)} · {item.width ?? '?'}×{item.height ??
													'?'}
												· {item.codec ?? 'unknown'}{#if item.audioCodec} / {item.audioCodec}{/if}
											</span>
											<div class="qc-pill-row">
												{#if item.analysis}
													<span class="badge {safetyBadgeClass(item.analysis.safetyStatus)}">
														{SAFETY_LABEL[item.analysis.safetyStatus] ?? item.analysis.safetyStatus}
													</span>
												{:else}
													<span class="badge neutral">Not analyzed</span>
												{/if}
												{#each item.contextFlags ?? [] as flag (flag)}
													<span class="badge warn">{CONTEXT_FLAG_LABEL[flag] ?? flag}</span>
												{/each}
											</div>
											{#if item.probeError}<span class="probe">{item.probeError}</span>{/if}
											{#if item.brandedPath}<span class="ok-line">Branded copy available</span>{/if}
										</div>
									</div>
								</td>
								<td>
									<div class="label-stack">
										<label class="mini-field">
											<span>Title</span>
											<input
												aria-label={`${item.fileName} title`}
												value={item.label.title}
												oninput={(event) =>
													updateField(item.sourceSha256, 'title', event.currentTarget.value)}
											/>
										</label>
										<label class="mini-field">
											<span>Artist</span>
											<input
												aria-label={`${item.fileName} artist`}
												value={item.label.artist}
												oninput={(event) =>
													updateField(item.sourceSha256, 'artist', event.currentTarget.value)}
											/>
										</label>
										<label class="mini-field">
											<span>Handle</span>
											<input
												aria-label={`${item.fileName} handle`}
												value={item.label.handle}
												placeholder="X: @handle or IG: @handle"
												oninput={(event) =>
													updateField(item.sourceSha256, 'handle', event.currentTarget.value)}
											/>
										</label>
									</div>
								</td>
								<td>
									<div class="research-cell">
										<span class="badge {statusClass(item.researchStatus)}">
											{researchLabel(item.researchStatus)}
										</span>
										{#if item.research?.dossier}
											<button
												type="button"
												class="link"
												onclick={(event) => {
													event.stopPropagation();
													openDossier(item);
												}}
											>
												{item.research.dossier.title}
											</button>
											<span class="source-count">
												{sourceCountLabel(item.research.sources.length)}
											</span>
										{:else if item.research?.sources?.length}
											<span class="source-count"
												>{sourceCountLabel(item.research.sources.length)}</span
											>
										{:else}
											<span class="source-count">No dossier match</span>
										{/if}
										<div class="row-actions">
											<Button
												variant="ghost"
												size="sm"
												onclick={(event) => {
													event.stopPropagation();
													void validateItem(item);
												}}
												disabled={validatingSha === item.sourceSha256}
											>
												{validatingSha === item.sourceSha256 ? 'Checking…' : 'Validate with SIGNAL'}
											</Button>
											{#if researchLinks[item.sourceSha256]}
												<button
													type="button"
													class="link"
													onclick={(event) => {
														event.stopPropagation();
														window.open(
															researchLinks[item.sourceSha256],
															'_blank',
															'noopener,noreferrer'
														);
													}}
												>
													Open topic
												</button>
											{:else}
												<Button
													variant="ghost"
													size="sm"
													onclick={(event) => {
														event.stopPropagation();
														void createResearch(item);
													}}
													disabled={researchSha === item.sourceSha256}
												>
													{researchSha === item.sourceSha256 ? 'Creating…' : 'Research creator'}
												</Button>
											{/if}
										</div>
									</div>
								</td>
								<td>
									<select
										aria-label={`${item.fileName} decision`}
										value={item.decision}
										onchange={(event) =>
											setDecision(
												item,
												event.currentTarget.value as BrandingReviewItem['decision']
											)}
									>
										<option value="pending">Pending</option>
										<option value="approved">Approved</option>
										<option value="needs_correction">Needs correction</option>
										<option value="held">Held</option>
									</select>
									<input
										class="note"
										aria-label={`${item.fileName} note`}
										placeholder="Curator note"
										value={item.note}
										oninput={(event) =>
											updateField(item.sourceSha256, 'note', event.currentTarget.value)}
									/>
								</td>
								<td>
									<div class="row-save-stack">
										<Button
											variant="secondary"
											size="sm"
											onclick={(event) => {
												event.stopPropagation();
												void saveItem(item);
											}}
											disabled={savingSha === item.sourceSha256}
										>
											{savingSha === item.sourceSha256 ? 'Saving…' : 'Save'}
										</Button>
										<Button
											variant="ghost"
											size="sm"
											onclick={(event) => {
												event.stopPropagation();
												selectedSha = item.sourceSha256;
												void saveAndRerender(item);
											}}
											disabled={
												rerenderingSha === item.sourceSha256 ||
												savingSha === item.sourceSha256 ||
												job?.status === 'running'
											}
										>
											{rerenderingSha === item.sourceSha256 ? 'Rendering…' : 'Re-render'}
										</Button>
									</div>
									<span class="saved-line">
										{item.saved
											? `Saved ${item.updatedAt?.slice(0, 16).replace('T', ' ')}`
											: 'Unsaved edits'}
									</span>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>

			{#if selectedItem}
				<aside class="evidence" aria-label="Video preview and review inspector">
					<div class="preview-shell">
						<div class="preview-bar">
							<div class="preview-tabs" role="group" aria-label="Video version">
								<button
									type="button"
									class="preview-tab"
									class:active={effectivePreviewVariant === 'branded'}
									disabled={!selectedItem.brandedPath}
									onclick={() => (previewVariant = 'branded')}
								>
									Branded
								</button>
								<button
									type="button"
									class="preview-tab"
									class:active={effectivePreviewVariant === 'original'}
									onclick={() => (previewVariant = 'original')}
								>
									Original
								</button>
							</div>
							<div class="preview-jumps">
								<button type="button" class="preview-tab" onclick={() => seekPreview(0)}>
									Intro (0s)
								</button>
								<button type="button" class="preview-tab" onclick={() => seekPreview(-4.5)}>
									Outro (-4.5s)
								</button>
							</div>
						</div>
						{#key previewSrc}
							<video
								bind:this={previewVideoEl}
								class="preview-video"
								src={previewSrc}
								controls
								preload="metadata"
								playsinline
							>
								<track kind="captions" />
							</video>
						{/key}
					</div>
					<h2>{selectedItem.label.title}</h2>
					<p class="evidence-artist">
						{selectedItem.label.artist}{#if selectedItem.label.handle} · {selectedItem.label.handle}{/if}
					</p>
					<div class="inspector-actions">
						<Button
							variant="primary"
							size="sm"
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
						</Button>
						<Button
							variant="secondary"
							size="sm"
							onclick={() => void saveItem(selectedItem, 'approved')}
							disabled={savingSha === selectedItem.sourceSha256 || !selectedResearchReady}
						>
							Approve label
						</Button>
					</div>
					<div class="evidence-meta">
						<span class="badge {statusClass(selectedItem.researchStatus)}">
							{researchLabel(selectedItem.researchStatus)}
						</span>
						<span>{selectedItem.research?.researchStatus ?? 'No SIGNAL status'}</span>
					</div>
					<div class="qc-evidence">
						<h3>Content &amp; Context Review</h3>
						<div class="qc-pill-row">
							{#if selectedItem.analysis}
								<span class="badge {safetyBadgeClass(selectedItem.analysis.safetyStatus)}">
									{SAFETY_LABEL[selectedItem.analysis.safetyStatus] ??
										selectedItem.analysis.safetyStatus}
								</span>
								{#if selectedItem.analysis.safetyConfidence !== null}
									<span class="source-count">
										{(selectedItem.analysis.safetyConfidence * 100).toFixed(0)}% confidence
									</span>
								{/if}
							{:else}
								<span class="badge neutral">Not analyzed yet</span>
							{/if}
							{#each selectedItem.contextFlags ?? [] as flag (flag)}
								<span class="badge warn">{CONTEXT_FLAG_LABEL[flag] ?? flag}</span>
							{/each}
						</div>
						{#if selectedItem.analysis?.safetyReasons?.length}
							<p class="source-count">{selectedItem.analysis.safetyReasons.join(' · ')}</p>
						{/if}
						<Button
							variant="ghost"
							size="sm"
							onclick={() => void analyzeVideos([selectedItem.sourceSha256])}
							disabled={analyzing}
						>
							{analyzing ? 'Analyzing…' : 'Run video QC & safety analysis'}
						</Button>
					</div>
					{#if selectedItem.research?.dossier}
						<Button variant="secondary" size="sm" onclick={() => openDossier(selectedItem)}>
							Open SIGNAL dossier
						</Button>
					{/if}
					{#if selectedItem.research?.conflictNotes?.length}
						<div class="conflicts">
							<h3>Conflicts and open questions</h3>
							<ul>
								{#each selectedItem.research.conflictNotes as note (note)}
									<li>{note}</li>
								{/each}
							</ul>
						</div>
					{/if}
					{#if selectedItem.research?.sources?.length}
						<div class="sources">
							<h3>Sources</h3>
							<ul>
								{#each selectedItem.research.sources as source (source.url)}
									<li>
										<button
											type="button"
											class="link"
											onclick={() => window.open(source.url, '_blank', 'noopener,noreferrer')}
										>
											{source.label || source.url}
										</button>
									</li>
								{/each}
							</ul>
						</div>
					{:else}
						<p class="hint">
							No usable source list yet. Validate with SIGNAL or create a research topic before
							approving this label.
						</p>
					{/if}
					{#if selectedItem.research?.excerpt}
						<p class="excerpt">{selectedItem.research.excerpt}</p>
					{/if}
					<label class="mini-field">
						<span>Reviewer name</span>
						<input
							aria-label="Reviewer name"
							value={selectedItem.reviewerName}
							oninput={(event) =>
								updateField(selectedItem.sourceSha256, 'reviewerName', event.currentTarget.value)}
						/>
					</label>
					{#if !selectedResearchReady}
						<p class="approval-block" role="note">
							Approval is blocked until SIGNAL research is verified or needs review. Current status: {researchLabel(
								selectedItem.researchStatus
							)}.
						</p>
						<Button
							variant="secondary"
							size="sm"
							onclick={() => void validateItem(selectedItem)}
							disabled={validatingSha === selectedItem.sourceSha256}
						>
							{validatingSha === selectedItem.sourceSha256 ? 'Checking…' : 'Validate with SIGNAL'}
						</Button>
					{/if}
					<Button
						variant="secondary"
						size="sm"
						onclick={() => void saveItem(selectedItem, 'approved')}
						disabled={savingSha === selectedItem.sourceSha256 || !selectedResearchReady}
					>
						Approve this label
					</Button>
				</aside>
			{/if}
		</div>
	{/if}

	{#if job}
		<section class="job" aria-label="Re-brand job">
			<h2>Re-brand job {job.id}</h2>
			<p>
				{job.status} · {job.completed ?? 0}/{job.itemCount} branded
				{job.failed ? `· ${job.failed} failed` : ''}
			</p>
			<progress value={job.progress ?? 0} max="1"></progress>
			<p class="mono">{job.outDir}</p>
			{#if job.status !== 'running'}
				<Button
					variant="secondary"
					size="sm"
					onclick={() => navigator.clipboard.writeText(job?.outDir ?? '')}
				>
					Copy output folder
				</Button>
			{/if}
		</section>
	{/if}
</div>

<style>
	.branding-review {
		display: grid;
		gap: 0.9rem;
		padding: 1rem;
		color: var(--color-text-primary);
	}
	.branding-review.embedded {
		padding: 0.9rem 1.2rem 1.4rem;
	}
	.qc-pill-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.3rem;
		margin-top: 0.25rem;
	}
	.qc-evidence {
		display: grid;
		gap: 0.4rem;
		padding: 0.65rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
	}
	.qc-evidence h3 {
		margin: 0;
		font-size: var(--text-2xs);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
		color: var(--color-text-muted);
	}
	.branding-header,
	.header-actions,
	.filters,
	.row-actions,
	.evidence-meta {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		flex-wrap: wrap;
	}
	.branding-header {
		justify-content: space-between;
		align-items: flex-start;
	}
	.branding-header h1 {
		margin: 0.1rem 0;
		font-size: var(--text-3xl);
	}
	.eyebrow,
	.lede,
	.hint,
	.root-line,
	.saved-line,
	.source-count,
	.evidence-artist {
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}
	.lede {
		max-width: 75ch;
		color: var(--color-text-secondary);
	}
	.verdict {
		display: grid;
		gap: 0.25rem;
		padding: 0.65rem 0.8rem;
		border-radius: var(--radius-lg);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
	}
	.verdict.ready {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
	}
	.verdict.blocked {
		border-color: var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
	}
	.verdict-next {
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
	}
	.filters {
		gap: 0.35rem;
	}
	.filter {
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		border-radius: var(--radius-full);
		padding: 0.25rem 0.65rem;
		font: inherit;
		font-size: var(--text-xs);
		cursor: pointer;
	}
	.filter-count {
		margin-left: 0.35rem;
		color: var(--color-text-muted);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
	}
	.filter-count.zero {
		color: var(--color-text-muted);
		font-weight: 500;
	}
	.showing {
		margin: 0;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}
	.filter.active {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-text-primary);
	}
	.search {
		margin-left: auto;
		min-width: 16rem;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		padding: 0.35rem 0.5rem;
		font: inherit;
	}
	.review-grid {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 22rem;
		gap: 0.8rem;
		align-items: start;
	}
	.table-wrap {
		overflow: auto;
		max-height: 65vh;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-card);
	}
	table {
		width: 100%;
		border-collapse: collapse;
		font-size: var(--text-xs);
	}
	th,
	td {
		text-align: left;
		vertical-align: top;
		padding: 0.55rem;
		border-bottom: 1px solid var(--color-border-subtle);
	}
	th {
		position: sticky;
		top: 0;
		z-index: 1;
		background: var(--color-surface-raised);
		color: var(--color-text-muted);
		font-weight: var(--weight-semibold);
	}
	tbody tr {
		cursor: pointer;
	}
	tbody tr:hover,
	tbody tr.selected {
		background: var(--color-surface-overlay);
	}
	tbody tr.test {
		opacity: 0.55;
	}
	.video-cell {
		display: flex;
		gap: 0.5rem;
		min-width: 15rem;
	}
	.video-cell strong {
		display: block;
		font-weight: var(--weight-medium);
		overflow-wrap: anywhere;
	}
	.video-dot {
		width: 0.65rem;
		height: 0.65rem;
		margin-top: 0.3rem;
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive);
		flex: none;
	}
	.probe,
	.error {
		color: var(--color-status-danger);
	}
	.ok-line {
		color: var(--color-status-ok);
	}
	.label-stack {
		display: grid;
		gap: 0.3rem;
		min-width: 16rem;
	}
	.mini-field {
		display: grid;
		gap: 0.15rem;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.mini-field input,
	.note,
	select {
		width: 100%;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		padding: 0.3rem 0.4rem;
		font: inherit;
	}
	.note {
		margin-top: 0.3rem;
	}
	.research-cell {
		display: grid;
		gap: 0.25rem;
		min-width: 13rem;
	}
	.badge {
		justify-self: start;
		border-radius: var(--radius-full);
		padding: 0.12rem 0.5rem;
		font-size: var(--text-2xs);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
		border: 1px solid var(--color-border-strong);
	}
	.badge.ok {
		color: var(--color-status-ok);
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok-border);
	}
	.badge.warn {
		color: var(--color-status-warn);
		background: var(--color-status-warn-soft);
		border-color: var(--color-status-warn-border);
	}
	.badge.danger {
		color: var(--color-status-danger);
		background: var(--color-status-danger-soft);
		border-color: var(--color-status-danger-border);
	}
	.badge.muted,
	.badge.neutral {
		color: var(--color-text-muted);
		background: var(--color-surface-inset);
	}
	.link {
		border: 0;
		background: transparent;
		color: var(--color-accent-interactive);
		font: inherit;
		font-size: var(--text-xs);
		text-align: left;
		padding: 0;
		cursor: pointer;
		text-decoration: underline;
	}
	.evidence {
		display: grid;
		gap: 0.6rem;
		position: sticky;
		top: 0.5rem;
		padding: 0.85rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-card);
		max-height: 84vh;
		overflow: auto;
	}
	.preview-shell {
		display: grid;
		gap: 0.4rem;
	}
	.preview-bar {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: center;
		gap: 0.35rem;
	}
	.preview-tabs,
	.preview-jumps,
	.inspector-actions,
	.row-save-stack {
		display: flex;
		flex-wrap: wrap;
		gap: 0.3rem;
		align-items: center;
	}
	.preview-tab {
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-sm);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
		font: inherit;
		font-size: var(--text-2xs);
		padding: 0.2rem 0.5rem;
		cursor: pointer;
	}
	.preview-tab.active {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-text-primary);
		font-weight: 600;
	}
	.preview-tab:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
	.preview-video {
		width: 100%;
		aspect-ratio: 16 / 9;
		border-radius: var(--radius-md);
		background: var(--color-surface-bg);
		border: 1px solid var(--color-border-subtle);
	}
	.evidence h2 {
		margin: 0;
		font-size: var(--text-lg);
	}
	.evidence h3 {
		margin: 0 0 0.2rem;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
	}
	.conflicts ul,
	.sources ul {
		margin: 0;
		padding-left: 1rem;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		display: grid;
		gap: 0.3rem;
	}
	.sources .link {
		color: var(--color-accent-interactive);
	}
	.excerpt {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		max-height: 10rem;
		overflow: auto;
	}
	.job {
		display: grid;
		gap: 0.35rem;
		padding: 0.75rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-card);
	}
	.job h2 {
		margin: 0;
		font-size: var(--text-md);
	}
	progress {
		width: 100%;
		height: 0.5rem;
		accent-color: var(--color-accent-interactive);
	}
	.mono {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		word-break: break-all;
		color: var(--color-text-muted);
	}
	.error {
		background: var(--color-status-danger-soft);
		border: 1px solid var(--color-status-danger-border);
		border-radius: var(--radius-md);
		padding: 0.5rem;
	}
	.toast {
		position: sticky;
		top: 0.5rem;
		z-index: 2;
		justify-self: end;
		background: var(--color-surface-raised);
		border: 1px solid var(--color-accent-interactive-border);
		border-radius: var(--radius-md);
		padding: 0.4rem 0.65rem;
		font-size: var(--text-xs);
	}
	.approval-block {
		margin: 0;
		padding: 0.45rem 0.6rem;
		border-radius: var(--radius-md);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
		font-size: var(--text-xs);
	}
	.empty {
		color: var(--color-text-muted);
		padding: 1rem;
	}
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
	@media (max-width: 1100px) {
		.review-grid {
			grid-template-columns: 1fr;
		}
		.evidence {
			position: static;
			max-height: none;
		}
	}
</style>
