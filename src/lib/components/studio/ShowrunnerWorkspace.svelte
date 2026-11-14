<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { onMount } from 'svelte';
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
	import ShowrunnerDownloadsPanel from './showrunner-workspace/showrunner-downloads-panel.svelte';
	import ShowrunnerIngestPanel from './showrunner-workspace/showrunner-ingest-panel.svelte';
	import ShowrunnerTeamPanel from './showrunner-workspace/showrunner-team-panel.svelte';
	import ShowrunnerSplitsheetsPanel from './showrunner-workspace/showrunner-splitsheets-panel.svelte';
	import ShowrunnerPreviewModal from './showrunner-workspace/showrunner-preview-modal.svelte';
	import ShowrunnerSplitsModal from './showrunner-workspace/showrunner-splits-modal.svelte';

	type ShowrunnerTab = 'submissions' | 'downloads' | 'ingest' | 'team' | 'splitsheets';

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

	// State
	let activeTab = $state<ShowrunnerTab>('submissions');

	$effect(() => {
		if (initialTab) {
			activeTab = initialTab;
		}
	});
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
	let ingestAnalyzing = $state(false);
	let ingestAnalysisResult = $state<{
		resolution: string;
		fps: number;
		audioSampleRate: number;
		broadcastReady: boolean;
		issues: string[];
	} | null>(null);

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

	// Filtered Content List
	const filteredContent = $derived(
		contentItems.filter((item) => {
			if (statusFilter !== 'all' && item.status !== statusFilter) return false;
			if (genreFilter !== 'all' && !item.genre.toLowerCase().includes(genreFilter.toLowerCase()))
				return false;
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
		window.location.href = `${resolve('/')}?station=compilation`;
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
		showToast('✓ Auto-distributed submissions across active producers');
	}

	function queueDownloadAllApproved() {
		const approved = contentItems.filter((c) => c.status === 'approved');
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
			}
		}
		activeTab = 'downloads';
		showToast('Queued approved records. Transfer and custody verification are still pending.');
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
		const hasLocal = Boolean(item.sourceFilePath);
		downloadQueue.unshift({
			id: `dl-${Date.now()}`,
			contentDid: item.contentDid,
			mediaDid: item.mediaDid,
			title: item.title,
			creatorName: item.creatorName,
			kind: 'original',
			status: hasLocal ? 'completed' : 'pending',
			progressPercent: hasLocal ? 100 : 0,
			localPath:
				item.sourceFilePath ||
				`.media-studio/downloads/${item.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.mp4`,
			byteLength: hasLocal ? 28_000_000 : undefined
		});
		showPreviewModal = false;
		activeTab = 'downloads';
		showToast(`✓ Queued download for ${item.title}`);
	}

	function copySplitSheet(item: ShowrunnerContentItem) {
		if (!item.splitSheet) return;
		navigator.clipboard?.writeText(JSON.stringify(item.splitSheet, null, 2));
		showToast('✓ Copied W3C did:webvh Split Sheet JSON to clipboard');
	}

	function simulateIngestAnalysis() {
		if (!ingestTitle.trim() || !ingestArtist.trim()) return;
		ingestAnalyzing = true;
		ingestAnalysisResult = null;

		setTimeout(() => {
			ingestAnalyzing = false;
			ingestAnalysisResult = {
				resolution: '1920x1080 (16:9 Broadcast Standard)',
				fps: 24,
				audioSampleRate: 48000,
				broadcastReady: true,
				issues: []
			};
		}, 800);
	}

	function finalizeUpload() {
		if (
			!ingestTitle.trim() ||
			!ingestArtist.trim() ||
			!ingestCreatorEmail.trim().includes('@') ||
			!ingestCreatorDid.trim().startsWith('did:')
		)
			return;
		const slug = ingestTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-');
		const localId = crypto.randomUUID();

		contentItems.unshift({
			contentDid: `local:content:${localId}`,
			mediaDid: `local:media:${localId}`,
			title: ingestTitle.trim(),
			creatorName: ingestArtist.trim(),
			creatorEmail: ingestCreatorEmail.trim().toLowerCase(),
			creatorDid: ingestCreatorDid.trim(),
			durationSeconds: 175,
			genre: ingestGenre,
			format: 'music_video',
			status: 'pending_review',
			assignedTo: teamMembers[0]?.id || null,
			thumbnailUrl: '/assets/ai-logo-coral.png',
			previewUrl: null,
			sourceFilePath: `/Users/aimvc-base-station/NEXARTIS/AIMVC-BaseStation/.media-studio/intake/${slug}.mp4`,
			createdAt: new Date().toISOString()
		});

		ingestTitle = '';
		ingestArtist = '';
		ingestCreatorEmail = '';
		ingestCreatorDid = '';
		ingestAnalysisResult = null;
		activeTab = 'submissions';
		showToast('Submission admitted as unverified metadata. Registry identity binding is required.');
	}

	onMount(() => {
		readSplitPreferences();
		window.addEventListener('showrunner-settings-updated', handleSettingsUpdated);

		return () => {
			if (toastTimer) clearTimeout(toastTimer);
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
		activeMemberCount={teamMembers.filter((m) => m.status === 'active').length}
		teamCount={teamMembers.length}
		onOpenCompilation={openCompilationWorkstation}
		onAutoDistribute={autoDistributeWorkload}
		onQueueDownloadAll={queueDownloadAllApproved}
	/>

	<!-- Main Navigation Tabs -->
	<ShowrunnerTabs
		bind:activeTab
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
				onAssignChange={handleAssignChange}
				onInspect={inspectContent}
				onOpenSplits={inspectSplits}
			/>
		{/if}

		<!-- 2. DOWNLOAD MANAGER -->
		{#if activeTab === 'downloads'}
			<ShowrunnerDownloadsPanel {downloadQueue} />
		{/if}

		<!-- 3. INTAKE & FAST UPLOAD -->
		{#if activeTab === 'ingest'}
			<ShowrunnerIngestPanel
				bind:ingestTitle
				bind:ingestArtist
				bind:ingestCreatorEmail
				bind:ingestCreatorDid
				bind:ingestGenre
				{ingestAnalyzing}
				{ingestAnalysisResult}
				onAnalyze={simulateIngestAnalysis}
				onFinalize={finalizeUpload}
			/>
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
		color: var(--color-text-faint);
	}

	.showrunner-station-shell :global(.btn-flow-primary) {
		background: var(--color-accent-interactive);
		color: var(--color-text-primary);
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

	.showrunner-station-shell :global(.modal-backdrop) {
		position: fixed;
		inset: 0;
		background: rgba(0, 0, 0, 0.75);
		backdrop-filter: blur(4px);
		display: flex;
		align-items: center;
		justify-content: center;
		z-index: 50;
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
</style>
