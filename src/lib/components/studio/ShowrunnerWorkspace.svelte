<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { goto, pushState } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import {
		type ShowrunnerContentItem,
		type ShowrunnerTeamMember,
		type ShowrunnerDownloadQueueItem,
		computeCompilationSplitSheet,
		SplitSheetIdentityError
	} from '$lib/showrunner/contracts';
	import {
		INITIAL_SHOWRUNNER_CONTENT,
		INITIAL_TEAM_MEMBERS,
		INITIAL_DOWNLOAD_QUEUE
	} from '$lib/showrunner/store';
	import ShowrunnerPreviewNote from './showrunner-workspace/showrunner-preview-note.svelte';
	import ShowrunnerToast from './showrunner-workspace/showrunner-toast.svelte';
	import ShowrunnerStationHeader from './showrunner-workspace/showrunner-station-header.svelte';
	import ShowrunnerKpiStrip from './showrunner-workspace/showrunner-kpi-strip.svelte';
	import ShowrunnerTabs from './showrunner-workspace/showrunner-tabs.svelte';
	import ShowrunnerSubmissionsPanel from './showrunner-workspace/showrunner-submissions-panel.svelte';
	import ShowrunnerBrandedLibrary from './showrunner-workspace/showrunner-branded-library.svelte';
	import ShowrunnerDownloadsPanel from './showrunner-workspace/showrunner-downloads-panel.svelte';
	import ShowrunnerIngestPanel from './showrunner-workspace/showrunner-ingest-panel.svelte';
	import ShowrunnerTeamPanel from './showrunner-workspace/showrunner-team-panel.svelte';
	import ShowrunnerSplitsheetsPanel from './showrunner-workspace/showrunner-splitsheets-panel.svelte';
	import ShowrunnerPreviewModal from './showrunner-workspace/showrunner-preview-modal.svelte';
	import ShowrunnerSplitsModal from './showrunner-workspace/showrunner-splits-modal.svelte';

	const SHOWRUNNER_TABS = ['submissions', 'branded', 'downloads', 'ingest', 'team', 'splitsheets'] as const;
	type ShowrunnerTab = (typeof SHOWRUNNER_TABS)[number];
	function isShowrunnerTab(value: string | null): value is ShowrunnerTab {
		return value !== null && (SHOWRUNNER_TABS as readonly string[]).includes(value);
	}

	interface Props {
		initialTab?: ShowrunnerTab;
		onNavigateStation?: (station: string) => void;
		embedded?: boolean;
	}

	let { initialTab = 'submissions', onNavigateStation, embedded = false }: Props = $props();

	// Toast notification state
	let toastMessage = $state<string>('');
	let toastTimer: ReturnType<typeof setTimeout> | null = null;

	function showToast(msg: string): void {
		toastMessage = msg;
		if (toastTimer) clearTimeout(toastTimer);
		toastTimer = setTimeout(() => {
			toastMessage = '';
		}, 3000);
	}

	// State — the tab is a URL param so back/forward and deep links work.
	function readTabFromUrl(): ShowrunnerTab {
		if (typeof window === 'undefined') return initialTab;
		const raw = new URLSearchParams(window.location.search).get('tab');
		return isShowrunnerTab(raw) ? raw : initialTab;
	}

	let activeTab = $state<ShowrunnerTab>('submissions');

	function syncTabFromUrl(): void {
		activeTab = readTabFromUrl();
	}

	/**
	 * Tab selection writes one SPA history entry. `?station=intake&tab=downloads`
	 * and the Downloads station both resolve to the same view.
	 */
	function selectTab(tab: ShowrunnerTab): void {
		if (!isShowrunnerTab(tab) || tab === activeTab) return;
		activeTab = tab;
		if (typeof window === 'undefined') return;
		const url = new URL(window.location.href);
		if (tab === 'submissions') url.searchParams.delete('tab');
		else url.searchParams.set('tab', tab);
		pushState(resolve(`/${url.search}` as '/'), { tab });
	}
	let contentItems = $state<ShowrunnerContentItem[]>(
		INITIAL_SHOWRUNNER_CONTENT.map((item) => ({
			...item,
			splitSheet: item.splitSheet ? { allocations: [...item.splitSheet.allocations] } : undefined
		}))
	);
	let teamMembers = $state<ShowrunnerTeamMember[]>(INITIAL_TEAM_MEMBERS.map((m) => ({ ...m })));
	let downloadQueue = $state<ShowrunnerDownloadQueueItem[]>(
		INITIAL_DOWNLOAD_QUEUE.map((d) => ({ ...d }))
	);
	let commandSource = $state<'connecting' | 'live' | 'preview'>('connecting');
	let commandNotice = $state('');

	async function loadLiveCommand(): Promise<void> {
		try {
			const response = await fetch('/api/showrunner/command', {
				headers: { accept: 'application/json' }
			});
			const data = (await response.json()) as {
				source?: 'live' | 'preview';
				items?: ShowrunnerContentItem[];
				message?: string;
			};
			if (data.source === 'live' && Array.isArray(data.items)) {
				contentItems = data.items.map((item) => ({
					...item,
					splitSheet: item.splitSheet
						? { allocations: [...item.splitSheet.allocations] }
						: undefined
				}));
				commandSource = 'live';
				commandNotice = '';
				return;
			}
			commandSource = 'preview';
			commandNotice =
				data.message ??
				'Connect a Showrunner session to load live submissions; preview data is shown.';
		} catch {
			commandSource = 'preview';
			commandNotice = 'Showrunner API unavailable; preview data is shown.';
		}
	}

	onMount(() => {
		void loadLiveCommand();
	});

	// Filters
	let searchQuery = $state('');
	let statusFilter = $state<string>('all');
	let genreFilter = $state<string>('all');

	// Selected Item for Detail / Preview
	let selectedContent = $state<ShowrunnerContentItem | null>(null);
	let showPreviewModal = $state(false);
	let showSplitsModal = $state(false);

	// Ingest state
	let ingestTitle = $state('');
	let ingestArtist = $state('');
	let ingestCreatorEmail = $state('');
	let ingestCreatorDid = $state('');
	let ingestGenre = $state('Cyberpunk / Synthwave');
	let ingestFile = $state<File | null>(null);
	let intakeBusy = $state(false);
	type IngestNotice = { code: string; message: string };
	let ingestAnalysisNotice = $state<IngestNotice | null>(null);
	let intakeNotice = $state<IngestNotice | null>(null);
	let intakeBrandingReady = $state<boolean | null>(null);
	let intakeBrandingError = $state<string | null>(null);

	// Split Sheet Global Calculation State
	let splitMode = $state<'pro-rata' | 'equal'>('pro-rata');
	let curatorReservePercent = $state(10);

	function applySplitPreferences(value: unknown): void {
		if (!value || typeof value !== 'object') return;
		const data = value as Record<string, unknown>;
		if (data.splitMode === 'pro-rata' || data.splitMode === 'equal') splitMode = data.splitMode;
		if (
			typeof data.curatorReservePercent === 'number' &&
			Number.isFinite(data.curatorReservePercent) &&
			data.curatorReservePercent >= 0 &&
			data.curatorReservePercent <= 30
		) {
			curatorReservePercent = data.curatorReservePercent;
		}
	}

	function readSplitPreferences(): void {
		const saved = localStorage.getItem('showrunner_studio_prefs');
		if (!saved) return;
		try {
			applySplitPreferences(JSON.parse(saved));
		} catch {
			// Invalid browser preferences never replace server-resolved identity.
		}
	}

	function handleSettingsUpdated(event: Event): void {
		applySplitPreferences((event as CustomEvent<unknown>).detail);
	}

	const activeCompilationSplit = $derived.by(() => {
		const identityState = page.data.showrunnerIdentity;
		if (!identityState || identityState.status !== 'resolved') {
			return {
				status: 'unavailable' as const,
				code: identityState?.code ?? 'showrunner_identity_required'
			};
		}
		try {
			return {
				status: 'resolved' as const,
				value: computeCompilationSplitSheet(
					contentItems.filter((c) => c.status === 'approved'),
					{
						showrunnerIdentity: identityState.identity,
						showrunnerFeePercent: curatorReservePercent,
						mode: splitMode
					}
				)
			};
		} catch (error) {
			return {
				status: 'unavailable' as const,
				code: error instanceof SplitSheetIdentityError ? error.code : 'split_sheet_identity_invalid'
			};
		}
	});

	const genreOptions = $derived(
		[...new Set(contentItems.map((item) => item.genre.trim()).filter(Boolean))].sort((a, b) =>
			a.localeCompare(b)
		)
	);

	// Filtered Content List
	const filteredContent = $derived(
		contentItems.filter((item) => {
			if (statusFilter !== 'all' && item.status !== statusFilter) return false;
			if (genreFilter !== 'all' && item.genre !== genreFilter) return false;
			if (searchQuery.trim()) {
				const q = searchQuery.toLowerCase();
				return (
					item.title.toLowerCase().includes(q) ||
					item.creatorName.toLowerCase().includes(q) ||
					item.genre.toLowerCase().includes(q) ||
					item.contentDid.toLowerCase().includes(q)
				);
			}
			return true;
		})
	);

	// Derived metrics
	const approvedCount = $derived(contentItems.filter((c) => c.status === 'approved').length);
	const pendingCount = $derived(contentItems.filter((c) => c.status === 'pending_review').length);
	const activeDownloadsCount = $derived(
		downloadQueue.filter((d) => d.status === 'downloading' || d.status === 'pending').length
	);

	// Packaging is a real native render operation, never a progress animation.
	// Hand the operator to the existing compilation workstation, whose render
	// action calls /api/compilation/render and returns artifact digest evidence.
	function openCompilationWorkstation() {
		if (onNavigateStation) {
			onNavigateStation('compilation');
			return;
		}
		void goto(resolve('/?station=compilation'));
	}

	function openLabelReview() {
		if (onNavigateStation) {
			onNavigateStation('branding');
			return;
		}
		void goto(resolve('/?station=branding'));
	}

	function autoDistributeWorkload() {
		const unassigned = contentItems.filter((c) => !c.assignedTo);
		const activeMembers = teamMembers.filter((m) => m.status === 'active');
		if (activeMembers.length === 0) return;

		for (const item of unassigned) {
			activeMembers.sort((a, b) => a.assignedCount - b.assignedCount);
			const chosen = activeMembers[0];
			item.assignedTo = chosen.id;
			chosen.assignedCount += 1;
		}
		showToast('Preview distribution (not saved) — assignments stay in this view only.');
	}

	function queueDownloadAllApproved() {
		const approved = contentItems.filter((c) => c.status === 'approved');
		let added = 0;
		for (const item of approved) {
			if (!downloadQueue.some((d) => d.contentDid === item.contentDid)) {
				downloadQueue.unshift({
					id: `dl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
					contentDid: item.contentDid,
					mediaDid: item.mediaDid,
					title: item.title,
					creatorName: item.creatorName,
					kind: 'original',
					status: 'pending',
					progressPercent: 0
				});
				added += 1;
			}
		}
		selectTab('downloads');
		showToast(
			added > 0
				? `Queued ${added} approved ${added === 1 ? 'record' : 'records'} for preview. Nothing is transferred.`
				: 'No new records were queued — the approved records are already in the preview queue.'
		);
	}

	function handleAssignChange(contentDid: string, memberId: string | null) {
		const content = contentItems.find((c) => c.contentDid === contentDid);
		if (!content) return;

		if (content.assignedTo) {
			const prev = teamMembers.find((m) => m.id === content.assignedTo);
			if (prev) prev.assignedCount = Math.max(0, prev.assignedCount - 1);
		}

		if (memberId) {
			const next = teamMembers.find((m) => m.id === memberId);
			if (next) next.assignedCount += 1;
		}

		content.assignedTo = memberId;
	}

	function toggleMemberStatus(memberId: string) {
		const member = teamMembers.find((m) => m.id === memberId);
		if (!member) return;
		member.status = member.status === 'active' ? 'away' : 'active';
	}

	function inspectContent(item: ShowrunnerContentItem) {
		selectedContent = item;
		showPreviewModal = true;
	}

	function inspectSplits(item: ShowrunnerContentItem) {
		selectedContent = item;
		showSplitsModal = true;
	}

	function queueDownloadFromPreview(item: ShowrunnerContentItem) {
		// No transfer runs here, so nothing may be marked complete. A later real
		// transfer sets completed together with real byteLength + sha256 custody.
		downloadQueue.unshift({
			id: `dl-${Date.now()}`,
			contentDid: item.contentDid,
			mediaDid: item.mediaDid,
			title: item.title,
			creatorName: item.creatorName,
			kind: 'original',
			status: 'pending',
			progressPercent: 0
		});
		showPreviewModal = false;
		selectTab('downloads');
		showToast(`Queued ${item.title} for preview. Nothing is transferred.`);
	}

	function copySplitSheet(item: ShowrunnerContentItem) {
		if (!item.splitSheet) return;
		navigator.clipboard?.writeText(JSON.stringify(item.splitSheet, null, 2));
		showToast('Copied split allocations JSON to clipboard.');
	}

	function analyzeIngestSource() {
		if (!ingestTitle.trim() || !ingestArtist.trim()) return;
		// Measurements come only from the custody route's ffprobe evidence.
		ingestAnalysisNotice = {
			code: 'technical_probe_requires_source',
			message: ingestFile
				? 'Admit the selected source to measure it. The intake API returns real ffprobe evidence after custody; this panel never invents resolution, framerate or loudness.'
				: 'Select a source media file, then admit it. Technical QC is measured by the intake custody route, never estimated in the browser.'
		};
		showToast('technical_probe_requires_source — no measurements were produced.');
	}

	async function sha256Hex(file: File): Promise<string | undefined> {
		if (typeof crypto === 'undefined' || !crypto.subtle) return undefined;
		try {
			const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
			return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
		} catch {
			return undefined;
		}
	}

	function formatBytes(bytes: number): string {
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
		return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	}

	interface IntakeRefusal {
		code: string;
		message: string;
	}

	async function finalizeUpload(): Promise<void> {
		if (intakeBusy) return;
		if (
			!ingestTitle.trim() ||
			!ingestArtist.trim() ||
			!ingestCreatorEmail.trim().includes('@') ||
			!ingestCreatorDid.trim().startsWith('did:')
		)
			return;
		if (!ingestFile) {
			intakeNotice = {
				code: 'intake_source_required',
				message:
					'No source file was chosen. Select the media file to stream it to the local intake custody route; metadata alone is never admitted.'
			};
			showToast('intake_source_required — choose a source file.');
			return;
		}
		const file = ingestFile;
		intakeBusy = true;
		intakeBrandingReady = null;
		intakeBrandingError = null;
		intakeNotice = {
			code: 'intake_uploading',
			message: `Streaming ${file.name} (${formatBytes(file.size)}) to the local intake custody route…`
		};
		try {
			const sha256 = await sha256Hex(file);
			if (!sha256) {
				intakeNotice = {
					code: 'intake_digest_unavailable',
					message:
						'The browser could not compute the SHA-256 custody digest, so the source was not admitted.'
				};
				return;
			}
			const headers: Record<string, string> = {
				'content-type': file.type || 'application/octet-stream',
				'x-source-file-name': file.name,
				'x-source-sha256': sha256
			};
			const response = await fetch('/api/local/intake/source/stream', {
				method: 'POST',
				headers,
				body: file
			});
			const body = (await response.json()) as {
				ok?: boolean;
				data?: {
					sourceFileName: string;
					sourceSha256: string;
					sourceByteLength: number;
					brandingReady?: boolean;
					brandingErrorClass?: string;
					probe?: { width?: number; height?: number; framesPerSecond?: number };
				};
				error?: string;
				message?: string;
			};
			if (!response.ok || !body.data) {
				const refusal = new Error(
					body.message ?? 'The source was refused before custody.'
				) as Error & IntakeRefusal;
				refusal.code = body.error ?? `intake_http_${response.status}`;
				throw refusal;
			}
			const admitted = body.data;
			const probe = admitted.probe;
			intakeBrandingReady = admitted.brandingReady !== false;
			intakeBrandingError = admitted.brandingErrorClass ?? null;
			const probeCopy =
				probe?.width && probe?.height
					? ` · ${probe.width}×${probe.height}${probe.framesPerSecond ? ` ${probe.framesPerSecond}fps` : ''}`
					: '';
			intakeNotice = {
				code: 'intake_source_admitted',
				message: `Admitted ${admitted.sourceFileName} · ${formatBytes(admitted.sourceByteLength)} · SHA-256 ${admitted.sourceSha256.slice(0, 12)}…${probeCopy}. ${
					admitted.brandingReady === false
						? `Label Review is not linked (${admitted.brandingErrorClass ?? 'incoming_root_unavailable'}).`
						: 'Ready for Label Review.'
				} Metadata fields remain declared, not verified.`
			};
			showToast(`intake_source_admitted — ${admitted.sourceFileName}`);
		} catch (error) {
			const classified = error as Error & Partial<IntakeRefusal>;
			intakeBrandingReady = null;
			intakeBrandingError = null;
			intakeNotice = {
				code: classified.code ?? 'intake_transport_failed',
				message: classified.message ?? 'The source could not be admitted.'
			};
			showToast(`${intakeNotice.code} — source was not admitted.`);
		} finally {
			intakeBusy = false;
		}
	}

	onMount(() => {
		readSplitPreferences();
		const rawTab = new URLSearchParams(window.location.search).get('tab');
		if (rawTab && !isShowrunnerTab(rawTab)) {
			// An unknown tab is never a view. Clean it without a navigation; the
			// station stays put and the default tab is shown.
			const url = new URL(window.location.href);
			url.searchParams.delete('tab');
			window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
		}
		activeTab = readTabFromUrl();
		window.addEventListener('popstate', syncTabFromUrl);
		window.addEventListener('showrunner-settings-updated', handleSettingsUpdated);

		return () => {
			if (toastTimer) clearTimeout(toastTimer);
			window.removeEventListener('popstate', syncTabFromUrl);
			window.removeEventListener('showrunner-settings-updated', handleSettingsUpdated);
		};
	});
</script>

<div class="showrunner-station-shell">
	{#if embedded}<h1 class="sr-only">Showrunner Command Hub</h1>{/if}
	<ShowrunnerPreviewNote {commandSource} {commandNotice} />
	<ShowrunnerToast message={toastMessage} />

	<!-- Top Bar -->
	{#if !embedded}
		<ShowrunnerStationHeader />
	{/if}

	<ShowrunnerKpiStrip
		contentCount={contentItems.length}
		{approvedCount}
		{pendingCount}
		downloadCount={downloadQueue.length}
		{activeDownloadsCount}
		splitResolved={activeCompilationSplit.status === 'resolved'}
		splitTotalPercentage={activeCompilationSplit.status === 'resolved'
			? activeCompilationSplit.value.totalPercentage
			: null}
		splitBalanced={activeCompilationSplit.status === 'resolved'
			? activeCompilationSplit.value.isBalanced
			: false}
		activeMemberCount={teamMembers.filter((m) => m.status === 'active').length}
		teamCount={teamMembers.length}
		onOpenCompilation={openCompilationWorkstation}
		onAutoDistribute={autoDistributeWorkload}
		onQueueDownloadAll={queueDownloadAllApproved}
	/>

	<!-- Main Navigation Tabs -->
	<ShowrunnerTabs
		{activeTab}
		onSelect={selectTab}
		contentCount={contentItems.length}
		downloadCount={downloadQueue.length}
		teamCount={teamMembers.length}
	/>

	<!-- Tab Panels -->
	<section class="tab-viewport" aria-label="Showrunner workspace">
		<!-- 1. SUBMISSIONS & CONTENT -->
		{#if activeTab === 'submissions'}
			<ShowrunnerSubmissionsPanel
				{filteredContent}
				totalCount={contentItems.length}
				{teamMembers}
				bind:searchQuery
				bind:statusFilter
				bind:genreFilter
				genres={genreOptions}
				onAssignChange={handleAssignChange}
				onInspect={inspectContent}
				onOpenSplits={inspectSplits}
			/>
		{/if}

		<!-- 2. DOWNLOAD MANAGER -->
		{#if activeTab === 'branded'}
			<ShowrunnerBrandedLibrary />
		{/if}

		{#if activeTab === 'downloads'}
			<ShowrunnerDownloadsPanel
				{downloadQueue}
				{commandSource}
				onQueueApproved={queueDownloadAllApproved}
			/>
		{/if}

		<!-- 3. INTAKE & FAST UPLOAD -->
		{#if activeTab === 'ingest'}
			<ShowrunnerIngestPanel
				bind:ingestTitle
				bind:ingestArtist
				bind:ingestCreatorEmail
				bind:ingestCreatorDid
				bind:ingestGenre
				bind:ingestFile
				{intakeBusy}
				{ingestAnalysisNotice}
				{intakeNotice}
				onAnalyze={analyzeIngestSource}
				onFinalize={finalizeUpload}
			/>
			{#if intakeBrandingReady !== null}
				<div class="label-review-handoff">
					{#if intakeBrandingReady}
						<button type="button" class="btn-flow-primary" onclick={openLabelReview}>
							Open Label Review
						</button>
					{:else}
						<button
							type="button"
							class="btn-flow-primary"
							disabled
							aria-describedby="label-review-unavailable"
						>
							Open Label Review
						</button>
						<span id="label-review-unavailable" class="label-review-reason">
							Label Review is unavailable: the custody route reported {intakeBrandingError ??
								'incoming_root_unavailable'}.
						</span>
					{/if}
				</div>
			{/if}
		{/if}

		<!-- 4. TEAM & ASSIGNMENTS -->
		{#if activeTab === 'team'}
			<ShowrunnerTeamPanel {teamMembers} onToggleStatus={toggleMemberStatus} />
		{/if}

		<!-- 5. SPLIT SHEETS & DIDS -->
		{#if activeTab === 'splitsheets'}
			<ShowrunnerSplitsheetsPanel {activeCompilationSplit} {curatorReservePercent} {splitMode} />
		{/if}
	</section>

	<!-- Video Inspect Modal -->
	<ShowrunnerPreviewModal
		open={showPreviewModal}
		item={selectedContent}
		onClose={() => (showPreviewModal = false)}
		onQueueDownload={queueDownloadFromPreview}
	/>

	<!-- Split Sheet Inspection Modal -->
	<ShowrunnerSplitsModal
		open={showSplitsModal}
		item={selectedContent}
		onClose={() => (showSplitsModal = false)}
		onCopy={copySplitSheet}
	/>
</div>

<style>
	.showrunner-station-shell {
		display: flex;
		flex-direction: column;
		height: 100vh;
		background: var(--color-surface-bg);
		color: var(--color-text-secondary);
		font-family:
			-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
		overflow: hidden;
	}

	/* Shared primitives render inside child components; scoping the global rules
	   under the station shell keeps them from leaking into another workspace. */
	.showrunner-station-shell :global(.panel-section) {
		display: flex;
		flex-direction: column;
		gap: 16px;
	}

	.showrunner-station-shell :global(.panel-header-row) {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.showrunner-station-shell :global(.panel-heading) {
		font-size: 16px;
		font-weight: 800;
		color: var(--color-text-primary);
		margin: 0;
	}

	.showrunner-station-shell :global(.panel-subheading) {
		font-size: 12px;
		/* --color-text-muted clears 4.5:1 over every station surface it renders on. */
		color: var(--color-text-muted);
	}

	.showrunner-station-shell :global(.btn-flow-primary) {
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		border: none;
		border-radius: 6px;
		font-size: 12px;
		font-weight: 700;
		padding: 8px 16px;
		cursor: pointer;
		transition: background 0.15s;
	}

	.showrunner-station-shell :global(.btn-flow-primary:hover) {
		background: var(--color-accent-interactive);
	}

	.showrunner-station-shell :global(.btn-flow-secondary) {
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
		border: 1px solid var(--color-border-strong);
		border-radius: 6px;
		font-size: 12px;
		font-weight: 600;
		padding: 8px 14px;
		cursor: pointer;
		transition: all 0.15s;
	}

	.showrunner-station-shell :global(.btn-flow-secondary:hover) {
		background: var(--color-border-strong);
	}

	.showrunner-station-shell :global(.btn-flow-secondary.green) {
		background: rgba(16, 185, 129, 0.2);
		color: var(--color-status-ok);
		border-color: var(--color-status-ok);
	}

	.showrunner-station-shell :global(.modal-header) {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 16px 20px;
		background: var(--color-surface-inset);
		border-bottom: 1px solid var(--color-surface-raised);
	}

	.showrunner-station-shell :global(.btn-close) {
		background: transparent;
		border: none;
		color: var(--color-text-muted);
		font-size: 16px;
		cursor: pointer;
	}

	.showrunner-station-shell :global(.modal-body) {
		padding: 20px;
		display: flex;
		flex-direction: column;
		gap: 16px;
	}

	.showrunner-station-shell :global(.modal-actions-bar) {
		display: flex;
		justify-content: flex-end;
		gap: 10px;
	}

	.showrunner-station-shell :global(.mono) {
		font-family: 'JetBrains Mono', monospace;
	}

	.showrunner-station-shell :global(.preview-note) {
		margin: 0.6rem 1rem 0;
		padding: 0.45rem 0.65rem;
		border: 1px solid var(--color-status-warn-border);
		border-radius: var(--radius-md);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
		font-size: var(--text-xs);
	}

	.showrunner-station-shell :global(.preview-note.live) {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}

	.tab-viewport {
		flex: 1;
		overflow-y: auto;
		padding: 20px;
	}

	.label-review-handoff {
		display: flex;
		align-items: center;
		gap: 12px;
		margin-top: 12px;
		padding: 12px 14px;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-card);
	}

	.label-review-reason {
		font-size: var(--text-xs);
		color: var(--color-text-muted);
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

	@media (prefers-reduced-motion: reduce) {
		.showrunner-station-shell :global(.btn-flow-primary),
		.showrunner-station-shell :global(.btn-flow-secondary) {
			transition: none;
		}
	}
</style>
