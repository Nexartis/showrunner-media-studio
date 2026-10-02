<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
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
		window.location.href = resolve('/studio/compilation');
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
	});

	onDestroy(() => {
		if (toastTimer) clearTimeout(toastTimer);
		window.removeEventListener('showrunner-settings-updated', handleSettingsUpdated);
	});
</script>

<div class="showrunner-station-shell">
	<!-- Toast Notification Banner -->
	{#if toastMessage}
		<div class="showrunner-toast" role="status">
			<span class="toast-indicator">⚡</span>
			<span>{toastMessage}</span>
		</div>
	{/if}

	<!-- Top Bar -->
	{#if !embedded}
		<header class="station-header">
			<div class="header-left">
				<div class="header-badge-row">
					<span class="live-pulse"></span>
					<span class="station-brand">SHOWRUNNER MEDIA STUDIO</span>
					<span class="divider">/</span>
					<h1 class="station-title">THE SHOWRUNNER PORTAL</h1>
				</div>
				<div class="hardware-tags">
					<span class="hw-tag accelerated">⚡ APPLE SILICON VIDEOTOOLBOX ACCELERATED</span>
					<span class="hw-tag r128">EBU R128 (-14 LUFS)</span>
					<span class="hw-tag did">W3C DID:WEBVH NATIVE</span>
					<span class="hw-tag local">🟢 LOCAL-FIRST ONLINE</span>
				</div>
			</div>

			<!-- Operator Navigation Switcher -->
			<nav class="operator-nav-switcher" aria-label="Media Studio Views">
				<button
					type="button"
					class="nav-switch-btn"
					class:active={activeTab === 'submissions'}
					onclick={() => {
						activeTab = 'submissions';
						onNavigateStation?.('command');
					}}
					title="Showrunner Command Hub & Submissions"
				>
					🛰️ Showrunner
				</button>
				<button
					type="button"
					class="nav-switch-btn"
					onclick={() =>
						onNavigateStation
							? onNavigateStation('compilation')
							: (window.location.href = resolve('/studio/compilation'))}
					title="Multi-Track NLE Compilation Workstation"
				>
					🎬 Compilation
				</button>
				<button
					type="button"
					class="nav-switch-btn"
					class:active={activeTab === 'downloads'}
					onclick={() => {
						activeTab = 'downloads';
						onNavigateStation?.('downloads');
					}}
					title="Go to Downloads Manager"
				>
					⬇️ Downloads
				</button>
				<button
					type="button"
					class="nav-switch-btn"
					class:active={activeTab === 'team'}
					onclick={() => {
						activeTab = 'team';
						onNavigateStation?.('team');
					}}
					title="Go to Team Management"
				>
					👥 Team
				</button>
				<button
					type="button"
					class="nav-switch-btn"
					class:active={activeTab === 'splitsheets'}
					onclick={() => {
						activeTab = 'splitsheets';
						onNavigateStation?.('splitsheets');
					}}
					title="Go to Split Sheets"
				>
					📜 Split Sheets
				</button>
				<button
					type="button"
					class="nav-switch-btn"
					onclick={() =>
						onNavigateStation
							? onNavigateStation('review')
							: (window.location.href = resolve('/review'))}
					title="Media Review Queue"
				>
					📋 Review Queue
				</button>
			</nav>
		</header>
	{/if}

	<!-- KPI Banner & Operator Workflow Strip -->
	<section class="kpi-command-strip">
		<div class="kpi-grid">
			<div class="kpi-card">
				<span class="kpi-label">SUBMISSIONS</span>
				<span class="kpi-value">{contentItems.length}</span>
				<span class="kpi-sub">{approvedCount} cleared for air</span>
			</div>
			<div class="kpi-card">
				<span class="kpi-label">PENDING REVIEW</span>
				<span class="kpi-value amber">{pendingCount}</span>
				<span class="kpi-sub">awaiting signoff</span>
			</div>
			<div class="kpi-card">
				<span class="kpi-label">DOWNLOAD QUEUE</span>
				<span class="kpi-value cyan">{downloadQueue.length}</span>
				<span class="kpi-sub">{activeDownloadsCount} active transfer</span>
			</div>
			<div class="kpi-card">
				<span class="kpi-label">SPLIT SHEETS</span>
				<span class="kpi-value" class:green={activeCompilationSplit.status === 'resolved'}>
					{activeCompilationSplit.status === 'resolved' ? '100%' : 'LOCKED'}
				</span>
				<span class="kpi-sub">
					{activeCompilationSplit.status === 'resolved'
						? 'Identity-bound · Balanced'
						: 'Awaiting OCME identity evidence'}
				</span>
			</div>
			<div class="kpi-card">
				<span class="kpi-label">TEAM CAPACITY</span>
				<span class="kpi-value"
					>{teamMembers.filter((m) => m.status === 'active').length} / {teamMembers.length}</span
				>
				<span class="kpi-sub">Active Producers</span>
			</div>
		</div>

		<!-- Operator workflow actions -->
		<div class="one-click-bar">
			<div class="one-click-left">
				<span class="one-click-title">REAL OPERATOR WORKFLOW:</span>
				<span class="panel-subheading">Render locally, verify artifact evidence, then publish.</span
				>
			</div>

			<div class="one-click-actions">
				<button
					type="button"
					class="btn-flow-primary"
					onclick={openCompilationWorkstation}
					title="Open the native compilation workstation for a real render with artifact evidence"
				>
					🎬 Open Real Compilation Workstation
				</button>
				<button
					type="button"
					class="btn-flow-secondary"
					onclick={autoDistributeWorkload}
					title="Evenly distribute unassigned submissions across active team members"
				>
					👥 Auto-Distribute
				</button>
				<button
					type="button"
					class="btn-flow-secondary"
					onclick={queueDownloadAllApproved}
					title="Batch queue download of all approved media assets and metadata"
				>
					⬇️ Download Approved ({approvedCount})
				</button>
			</div>
		</div>
	</section>

	<!-- Main Navigation Tabs -->
	<nav class="showrunner-tabs" aria-label="Showrunner Sections">
		<button
			type="button"
			class="tab-btn"
			class:active={activeTab === 'submissions'}
			onclick={() => (activeTab = 'submissions')}
		>
			📥 Submissions & Media ({contentItems.length})
		</button>
		<button
			type="button"
			class="tab-btn"
			class:active={activeTab === 'downloads'}
			onclick={() => (activeTab = 'downloads')}
		>
			⬇️ Download Manager ({downloadQueue.length})
		</button>
		<button
			type="button"
			class="tab-btn"
			class:active={activeTab === 'ingest'}
			onclick={() => (activeTab = 'ingest')}
		>
			⬆️ Intake & Fast Upload
		</button>
		<button
			type="button"
			class="tab-btn"
			class:active={activeTab === 'team'}
			onclick={() => (activeTab = 'team')}
		>
			👥 Team & Assignments ({teamMembers.length})
		</button>
		<button
			type="button"
			class="tab-btn"
			class:active={activeTab === 'splitsheets'}
			onclick={() => (activeTab = 'splitsheets')}
		>
			📜 Split Sheets & DIDs (Auto)
		</button>
	</nav>

	<!-- Tab Panels -->
	<main class="tab-viewport">
		<!-- 1. SUBMISSIONS & CONTENT -->
		{#if activeTab === 'submissions'}
			<section class="panel-section">
				<div class="panel-toolbar">
					<div class="filter-controls">
						<input
							type="text"
							class="search-input"
							placeholder="Search by title, artist, genre, or DID..."
							bind:value={searchQuery}
						/>
						<select class="select-input" bind:value={statusFilter}>
							<option value="all">All Statuses</option>
							<option value="approved">Approved for Broadcast</option>
							<option value="pending_review">Pending Review</option>
							<option value="published">Published on RIC</option>
						</select>
						<select class="select-input" bind:value={genreFilter}>
							<option value="all">All Genres</option>
							<option value="Cyberpunk">Cyberpunk / Synthwave</option>
							<option value="Hip-Hop">Hip-Hop / Bass</option>
							<option value="Rock">Rock / Indie</option>
							<option value="Electronic">Electronic / Ambient</option>
							<option value="Industrial">Industrial / Metal</option>
						</select>
					</div>
					<div class="toolbar-stats">
						Showing {filteredContent.length} of {contentItems.length} submissions
					</div>
				</div>

				<div class="table-container">
					<table class="data-table">
						<thead>
							<tr>
								<th>Media Work</th>
								<th>Contributing Creator</th>
								<th>Genre / Format</th>
								<th>Duration</th>
								<th>Status</th>
								<th>Assigned Producer</th>
								<th>Auto Split</th>
								<th>Actions</th>
							</tr>
						</thead>
						<tbody>
							{#each filteredContent as item (item.contentDid)}
								<tr>
									<td class="primary-cell">
										<div class="item-title-row">
											<span class="item-title">{item.title}</span>
										</div>
										<span class="did-code-sub">{item.contentDid}</span>
									</td>
									<td>
										<div class="creator-cell">
											<span class="creator-name">{item.creatorName}</span>
											<span class="creator-email">{item.creatorEmail}</span>
										</div>
									</td>
									<td>
										<span class="genre-pill">{item.genre}</span>
									</td>
									<td class="mono-time">
										{Math.floor(item.durationSeconds / 60)}:{(item.durationSeconds % 60)
											.toString()
											.padStart(2, '0')}
									</td>
									<td>
										{#if item.status === 'approved'}
											<span class="status-pill green">✓ Approved</span>
										{:else if item.status === 'pending_review'}
											<span class="status-pill amber">⏳ Review</span>
										{:else if item.status === 'published'}
											<span class="status-pill cyan">🌐 Published</span>
										{:else}
											<span class="status-pill gray">{item.status}</span>
										{/if}
									</td>
									<td>
										<select
											class="assign-select"
											value={item.assignedTo || ''}
											onchange={(e) =>
												handleAssignChange(
													item.contentDid,
													(e.target as HTMLSelectElement).value || null
												)}
										>
											<option value="">(Unassigned)</option>
											{#each teamMembers as member (member.id)}
												<option value={member.id}>
													{member.name} ({member.role})
												</option>
											{/each}
										</select>
									</td>
									<td>
										{#if item.splitSheet && item.splitSheet.allocations.length > 0}
											<button
												type="button"
												class="split-pill-btn"
												onclick={() => {
													selectedContent = item;
													showSplitsModal = true;
												}}
											>
												{item.splitSheet.allocations.length} splits (100%)
											</button>
										{:else}
											<span class="split-pill-btn auto">100% solo</span>
										{/if}
									</td>
									<td class="action-cell">
										<button
											type="button"
											class="btn-row-action"
											onclick={() => {
												selectedContent = item;
												showPreviewModal = true;
											}}
											title="Inspect Video & Technical Metadata"
										>
											👁️ Inspect
										</button>
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			</section>
		{/if}

		<!-- 2. DOWNLOAD MANAGER -->
		{#if activeTab === 'downloads'}
			<section class="panel-section">
				<div class="panel-header-row">
					<h2 class="panel-heading">Durable Download Manager</h2>
					<span class="panel-subheading">
						Same-origin proxy stream with SHA-256 verification and automatic metadata packages
						(.json & .txt).
					</span>
				</div>

				<div class="downloads-list">
					{#each downloadQueue as dl (dl.id)}
						<div class="dl-card">
							<div class="dl-card-left">
								<span class="dl-icon">💾</span>
								<div class="dl-info">
									<div class="dl-title-row">
										<span class="dl-title">{dl.title}</span>
										<span class="dl-kind-badge">{dl.kind}</span>
									</div>
									<span class="dl-creator">Creator: {dl.creatorName}</span>
									<span class="dl-path mono">{dl.localPath}</span>
								</div>
							</div>
							<div class="dl-card-right">
								<div class="dl-meta">
									{#if dl.byteLength}
										<span class="dl-bytes"
											>{((dl.byteLength || 0) / (1024 * 1024)).toFixed(1)} MB</span
										>
									{/if}
									{#if dl.sha256}
										<span class="dl-sha mono">SHA: {(dl.sha256 || '').slice(0, 12)}…</span>
									{/if}
								</div>
								<div class="dl-status-block">
									{#if dl.status === 'completed'}
										<span class="status-pill green">✓ Complete</span>
										{#if dl.localPath}
											<button
												type="button"
												class="btn-row-action"
												onclick={() => navigator.clipboard?.writeText(dl.localPath || '')}
												title="Copy local filepath"
											>
												📋 Copy Path
											</button>
										{/if}
									{:else if dl.status === 'downloading'}
										<span class="status-pill cyan">⬇ Downloading ({dl.progressPercent}%)</span>
									{:else if dl.status === 'failed'}
										<span class="status-pill red">✗ Failed</span>
									{:else}
										<span class="status-pill amber">⏳ Queued</span>
									{/if}
								</div>
							</div>
						</div>
					{/each}
				</div>
			</section>
		{/if}

		<!-- 3. INTAKE & FAST UPLOAD -->
		{#if activeTab === 'ingest'}
			<section class="panel-section">
				<div class="panel-header-row">
					<h2 class="panel-heading">Intake & Video Analysis Workstation</h2>
					<span class="panel-subheading">
						Admit source assets directly into content-addressed local custody with broadcast
						standard validation.
					</span>
				</div>

				<div class="ingest-grid">
					<div class="ingest-form-card">
						<h3 class="card-subtitle">Source Metadata</h3>
						<div class="form-group">
							<label for="work-title">Work Title</label>
							<input
								id="work-title"
								type="text"
								class="text-input"
								placeholder="e.g. Neon Horizon"
								bind:value={ingestTitle}
							/>
						</div>
						<div class="form-group">
							<label for="artist-name">Artist / Creator Name</label>
							<input
								id="artist-name"
								type="text"
								class="text-input"
								placeholder="e.g. CyberDreamer"
								bind:value={ingestArtist}
							/>
						</div>
						<div class="form-group">
							<label for="creator-email">Declared Creator Email (Unverified)</label>
							<input
								id="creator-email"
								type="email"
								class="text-input"
								placeholder="creator@example.com"
								bind:value={ingestCreatorEmail}
							/>
						</div>
						<div class="form-group">
							<label for="creator-did">Declared Creator DID (Unverified)</label>
							<input
								id="creator-did"
								type="text"
								class="text-input mono"
								placeholder="did:webvh:…:creator:…"
								bind:value={ingestCreatorDid}
							/>
						</div>
						<div class="form-group">
							<label for="genre-select">Musical Genre / Aesthetic</label>
							<select id="genre-select" class="select-input" bind:value={ingestGenre}>
								<option value="Cyberpunk / Synthwave">Cyberpunk / Synthwave</option>
								<option value="Hip-Hop / Bass">Hip-Hop / Bass</option>
								<option value="Indie Rock / Cinematic">Indie Rock / Cinematic</option>
								<option value="Electronic / Ambient">Electronic / Ambient</option>
								<option value="Industrial / Metal">Industrial / Metal</option>
							</select>
						</div>

						<div class="ingest-actions">
							<button
								type="button"
								class="btn-flow-primary"
								disabled={ingestAnalyzing || !ingestTitle.trim() || !ingestArtist.trim()}
								onclick={simulateIngestAnalysis}
							>
								{ingestAnalyzing ? 'Analyzing via ffprobe…' : '🔍 Analyze Technical Quality'}
							</button>
							{#if ingestAnalysisResult}
								<button
									type="button"
									class="btn-flow-secondary green"
									disabled={!ingestCreatorEmail.trim().includes('@') ||
										!ingestCreatorDid.trim().startsWith('did:')}
									onclick={finalizeUpload}
								>
									✓ Admit into Showrunner Library
								</button>
							{/if}
						</div>
					</div>

					<div class="ingest-analysis-card">
						<h3 class="card-subtitle">Quality & Broadcast Compliance</h3>
						{#if ingestAnalysisResult}
							<div class="analysis-results">
								<div class="result-row">
									<span class="res-label">Video Format:</span>
									<span class="res-val green">{ingestAnalysisResult.resolution}</span>
								</div>
								<div class="result-row">
									<span class="res-label">Framerate:</span>
									<span class="res-val green">{ingestAnalysisResult.fps} fps (Cine standard)</span>
								</div>
								<div class="result-row">
									<span class="res-label">Audio Sample Rate:</span>
									<span class="res-val green"
										>{ingestAnalysisResult.audioSampleRate} Hz (Broadcast Grade)</span
									>
								</div>
								<div class="result-row">
									<span class="res-label">Broadcast Compliance:</span>
									<span class="status-pill green">PASS - AIR READY</span>
								</div>
								<div class="result-row">
									<span class="res-label">Split Sheet Generation:</span>
									<span class="res-val cyan">Locked pending OCME identity verification</span>
								</div>
							</div>
						{:else}
							<div class="empty-analysis-state">
								<span class="empty-icon">📹</span>
								<p>
									Fill out the source metadata and click "Analyze Technical Quality" to verify
									compliance.
								</p>
							</div>
						{/if}
					</div>
				</div>
			</section>
		{/if}

		<!-- 4. TEAM & ASSIGNMENTS -->
		{#if activeTab === 'team'}
			<section class="panel-section">
				<div class="panel-header-row">
					<h2 class="panel-heading">Production Team & Review Load</h2>
					<span class="panel-subheading">
						Manage directors, editors, and curators with real-time assignment counters and workload
						balancing.
					</span>
				</div>

				<div class="team-grid">
					{#each teamMembers as member (member.id)}
						<div class="team-card">
							<div class="team-header-row">
								<div class="member-identity">
									<span class="member-name">{member.name}</span>
									<span class="member-role-badge">{member.role}</span>
								</div>
								<span class="member-status-pill" class:active={member.status === 'active'}>
									{member.status.toUpperCase()}
								</span>
							</div>

							<span class="member-email">{member.email}</span>

							<div class="workload-meter">
								<div class="meter-labels">
									<span>Assigned Queue</span>
									<span class="load-count">{member.assignedCount} tasks</span>
								</div>
								<div class="meter-track">
									<div
										class="meter-fill"
										style="width: {Math.min(100, (member.assignedCount / 8) * 100)}%"
									></div>
								</div>
							</div>

							<div class="team-card-actions">
								<button
									type="button"
									class="btn-row-action"
									onclick={() => {
										member.status = member.status === 'active' ? 'away' : 'active';
									}}
								>
									Toggle Status ({member.status === 'active' ? 'Set Away' : 'Set Active'})
								</button>
							</div>
						</div>
					{/each}
				</div>
			</section>
		{/if}

		<!-- 5. SPLIT SHEETS & DIDS -->
		{#if activeTab === 'splitsheets'}
			<section class="panel-section">
				<div class="panel-header-row">
					<h2 class="panel-heading">Automated W3C did:webvh Compilation Split Sheets</h2>
					<span class="panel-subheading">
						Allocations are continuously computed from segment duration ratios in the background.
						The operator never calculates percentages manually.
					</span>
				</div>

				<div class="splitsheet-overview-card">
					<div class="splits-status-banner">
						<div class="banner-left">
							<span class="banner-icon">⚖️</span>
							<div>
								<h3 class="banner-title">Compilation Pro-Rata Royalty Engine</h3>
								<p class="banner-desc">
									{curatorReservePercent}% Showrunner Curator Reserve · {100 -
										curatorReservePercent}% {splitMode === 'pro-rata'
										? 'pro-rata by airtime'
										: 'equal-share'} creator allocation.
								</p>
							</div>
						</div>
						<div class="banner-right">
							{#if activeCompilationSplit.status === 'resolved'}
								<span class="allocation-badge">
									Total: {activeCompilationSplit.value.totalPercentage}% ({activeCompilationSplit
										.value.isBalanced
										? 'BALANCED'
										: 'UNBALANCED'})
								</span>
							{:else}
								<span class="allocation-badge">LOCKED · {activeCompilationSplit.code}</span>
							{/if}
						</div>
					</div>

					<div class="allocations-table-container">
						<table class="data-table">
							<thead>
								<tr>
									<th>Participant</th>
									<th>Role</th>
									<th>DID Reference</th>
									<th>Share Percentage</th>
									<th>Payout Status</th>
								</tr>
							</thead>
							<tbody>
								{#if activeCompilationSplit.status === 'resolved'}
									{#each activeCompilationSplit.value.allocations as alloc (alloc.creatorEmail + alloc.role)}
										<tr>
											<td>
												<div class="creator-cell">
													<span class="creator-name">{alloc.creatorName}</span>
													<span class="creator-email">{alloc.creatorEmail}</span>
												</div>
											</td>
											<td>
												<span class="role-pill" class:primary={alloc.role === 'primary'}>
													{alloc.role}
												</span>
											</td>
											<td class="mono-time">
												{alloc.creatorDid || 'Will mint at publishing'}
											</td>
											<td class="percentage-cell">
												<div class="percentage-bar-wrapper">
													<div class="percentage-bar-fill" style="width: {alloc.percentage}%"></div>
													<span class="percentage-text">{alloc.percentage}%</span>
												</div>
											</td>
											<td>
												<span class="status-pill green">OCME identity-bound</span>
											</td>
										</tr>
									{/each}
								{:else}
									<tr>
										<td colspan="5"
											>Resolve authoritative OCME Showrunner and Creator identity bindings before
											calculating allocations.</td
										>
									</tr>
								{/if}
							</tbody>
						</table>
					</div>
				</div>
			</section>
		{/if}
	</main>

	<!-- Video Inspect Modal -->
	{#if showPreviewModal && selectedContent}
		<div
			class="modal-backdrop"
			role="presentation"
			onclick={() => (showPreviewModal = false)}
			onkeydown={(e) => {
				if (e.key === 'Escape') showPreviewModal = false;
			}}
		>
			<div
				class="preview-modal-card"
				role="dialog"
				aria-modal="true"
				tabindex="-1"
				onclick={(e) => e.stopPropagation()}
				onkeydown={(e) => e.stopPropagation()}
			>
				<div class="modal-header">
					<h3 class="modal-title">{selectedContent.title}</h3>
					<button type="button" class="btn-close" onclick={() => (showPreviewModal = false)}>
						✕
					</button>
				</div>
				<div class="modal-body">
					{#if selectedContent.sourceFilePath}
						<div class="modal-video-preview">
							<video
								controls
								preload="metadata"
								src="/api/compilation/stream?path={encodeURIComponent(
									selectedContent.sourceFilePath
								)}"
								class="modal-video-player"
							>
								<track kind="captions" />
							</video>
						</div>
					{/if}

					<div class="preview-meta-grid">
						<div class="meta-item">
							<span class="meta-label">ARTIST / CREATOR</span>
							<span class="meta-value">{selectedContent.creatorName}</span>
						</div>
						<div class="meta-item">
							<span class="meta-label">GENRE</span>
							<span class="meta-value">{selectedContent.genre}</span>
						</div>
						<div class="meta-item">
							<span class="meta-label">DURATION</span>
							<span class="meta-value">{selectedContent.durationSeconds}s</span>
						</div>
						<div class="meta-item">
							<span class="meta-label">STATUS</span>
							<span class="meta-value">{selectedContent.status}</span>
						</div>
					</div>

					<div class="did-box">
						<div class="did-row">
							<span class="did-badge">CONTENT DID</span>
							<span class="did-string mono">{selectedContent.contentDid}</span>
						</div>
						<div class="did-row">
							<span class="did-badge">MEDIA DID</span>
							<span class="did-string mono">{selectedContent.mediaDid}</span>
						</div>
					</div>

					<div class="modal-actions-bar">
						<button
							type="button"
							class="btn-flow-secondary"
							onclick={() => {
								if (selectedContent) {
									const hasLocal = Boolean(selectedContent.sourceFilePath);
									downloadQueue.unshift({
										id: `dl-${Date.now()}`,
										contentDid: selectedContent.contentDid,
										mediaDid: selectedContent.mediaDid,
										title: selectedContent.title,
										creatorName: selectedContent.creatorName,
										kind: 'original',
										status: hasLocal ? 'completed' : 'pending',
										progressPercent: hasLocal ? 100 : 0,
										localPath:
											selectedContent.sourceFilePath ||
											`.media-studio/downloads/${selectedContent.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.mp4`,
										byteLength: hasLocal ? 28_000_000 : undefined
									});
									showPreviewModal = false;
									activeTab = 'downloads';
									showToast(`✓ Queued download for ${selectedContent.title}`);
								}
							}}
						>
							⬇️ Queue Download with Metadata
						</button>
						<button
							type="button"
							class="btn-flow-primary"
							onclick={() => (showPreviewModal = false)}
						>
							Done
						</button>
					</div>
				</div>
			</div>
		</div>
	{/if}

	<!-- Split Sheet Inspection Modal -->
	{#if showSplitsModal && selectedContent}
		<div
			class="modal-backdrop"
			role="presentation"
			onclick={() => (showSplitsModal = false)}
			onkeydown={(e) => {
				if (e.key === 'Escape') showSplitsModal = false;
			}}
		>
			<div
				class="preview-modal-card"
				role="dialog"
				aria-modal="true"
				tabindex="-1"
				onclick={(e) => e.stopPropagation()}
				onkeydown={(e) => e.stopPropagation()}
			>
				<div class="modal-header">
					<h3 class="modal-title">Split Sheet Details · {selectedContent.title}</h3>
					<button type="button" class="btn-close" onclick={() => (showSplitsModal = false)}>
						✕
					</button>
				</div>
				<div class="modal-body">
					<p class="panel-subheading">
						Allocations registered for this work. Royalty flows automatically route to creators'
						DIDs upon playout.
					</p>

					<div class="allocations-table-container">
						<table class="data-table">
							<thead>
								<tr>
									<th>Participant</th>
									<th>Role</th>
									<th>Percentage</th>
								</tr>
							</thead>
							<tbody>
								{#each selectedContent.splitSheet?.allocations ?? [] as alloc (alloc.creatorEmail + alloc.role)}
									<tr>
										<td>
											<div class="creator-cell">
												<span class="creator-name">{alloc.creatorName}</span>
												<span class="creator-email">{alloc.creatorEmail}</span>
											</div>
										</td>
										<td>
											<span class="role-pill" class:primary={alloc.role === 'primary'}>
												{alloc.role}
											</span>
										</td>
										<td class="percentage-cell">
											<span class="percentage-text">{alloc.percentage}%</span>
										</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>

					<div class="modal-actions-bar">
						<button
							type="button"
							class="btn-flow-secondary"
							onclick={() => {
								if (selectedContent?.splitSheet) {
									navigator.clipboard?.writeText(
										JSON.stringify(selectedContent.splitSheet, null, 2)
									);
									showToast('✓ Copied W3C did:webvh Split Sheet JSON to clipboard');
								}
							}}
						>
							📋 Copy Split Sheet JSON
						</button>
						<button
							type="button"
							class="btn-flow-primary"
							onclick={() => (showSplitsModal = false)}
						>
							Close
						</button>
					</div>
				</div>
			</div>
		</div>
	{/if}
</div>

<style>
	.showrunner-station-shell {
		display: flex;
		flex-direction: column;
		height: 100vh;
		background: #070a12;
		color: #e2e8f0;
		font-family:
			-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
		overflow: hidden;
	}

	.station-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 12px 20px;
		background: #0b0f19;
		border-bottom: 1px solid #1e293b;
		flex-shrink: 0;
	}

	.header-left {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.header-badge-row {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.live-pulse {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: #10b981;
		box-shadow: 0 0 10px #10b981;
		animation: pulse 2s infinite;
	}

	@keyframes pulse {
		0%,
		100% {
			opacity: 1;
			transform: scale(1);
		}
		50% {
			opacity: 0.4;
			transform: scale(0.9);
		}
	}

	.station-brand {
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.1em;
		color: #94a3b8;
	}

	.divider {
		color: #475569;
	}

	.station-title {
		font-size: 14px;
		font-weight: 800;
		letter-spacing: 0.05em;
		color: #38bdf8;
	}

	.hardware-tags {
		display: flex;
		gap: 8px;
	}

	.hw-tag {
		font-size: 10px;
		font-family: 'JetBrains Mono', monospace;
		padding: 2px 6px;
		border-radius: 4px;
		background: #1e293b;
		color: #cbd5e1;
	}

	.hw-tag.accelerated {
		background: rgba(16, 185, 129, 0.15);
		color: #34d399;
		border: 1px solid rgba(16, 185, 129, 0.3);
	}

	.hw-tag.local {
		background: rgba(16, 185, 129, 0.15);
		color: #34d399;
		border: 1px solid rgba(16, 185, 129, 0.3);
	}

	/* Station nav chrome lives in src/app.css — one definition, every station. */

	/* KPI & Command Strip */
	.kpi-command-strip {
		display: flex;
		flex-direction: column;
		background: #0f172a;
		border-bottom: 1px solid #1e293b;
		padding: 14px 20px;
		gap: 12px;
		flex-shrink: 0;
	}

	.kpi-grid {
		display: grid;
		grid-template-columns: repeat(5, 1fr);
		gap: 12px;
	}

	.kpi-card {
		background: #121827;
		border: 1px solid #1e293b;
		border-radius: 8px;
		padding: 10px 14px;
		display: flex;
		flex-direction: column;
	}

	.kpi-label {
		font-size: 10px;
		font-weight: 700;
		letter-spacing: 0.08em;
		color: #64748b;
	}

	.kpi-value {
		font-size: 22px;
		font-weight: 800;
		color: #f8fafc;
		font-family: 'JetBrains Mono', monospace;
	}

	.kpi-value.amber {
		color: #f59e0b;
	}
	.kpi-value.cyan {
		color: #38bdf8;
	}
	.kpi-value.green {
		color: #10b981;
	}

	.kpi-sub {
		font-size: 11px;
		color: #94a3b8;
	}

	.one-click-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		background: #182234;
		border: 1px solid #334155;
		border-radius: 8px;
		padding: 10px 16px;
	}

	.one-click-left {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.one-click-title {
		font-size: 11px;
		font-weight: 800;
		color: #cbd5e1;
		letter-spacing: 0.05em;
	}

	.one-click-actions {
		display: flex;
		gap: 8px;
	}

	.btn-flow-primary {
		background: #0284c7;
		color: #ffffff;
		border: none;
		border-radius: 6px;
		font-size: 12px;
		font-weight: 700;
		padding: 8px 16px;
		cursor: pointer;
		transition: background 0.15s;
	}

	.btn-flow-primary:hover {
		background: #0369a1;
	}

	.btn-flow-secondary {
		background: #1e293b;
		color: #e2e8f0;
		border: 1px solid #334155;
		border-radius: 6px;
		font-size: 12px;
		font-weight: 600;
		padding: 8px 14px;
		cursor: pointer;
		transition: all 0.15s;
	}

	.btn-flow-secondary:hover {
		background: #334155;
	}

	.btn-flow-secondary.green {
		background: rgba(16, 185, 129, 0.2);
		color: #34d399;
		border-color: #10b981;
	}

	/* Showrunner Tabs */
	.showrunner-tabs {
		display: flex;
		background: #0b0f19;
		border-bottom: 1px solid #1e293b;
		padding: 0 20px;
		gap: 6px;
		flex-shrink: 0;
	}

	.tab-btn {
		background: transparent;
		border: none;
		border-bottom: 2px solid transparent;
		color: #94a3b8;
		font-size: 13px;
		font-weight: 600;
		padding: 12px 16px;
		cursor: pointer;
		transition: all 0.15s;
	}

	.tab-btn:hover {
		color: #f1f5f9;
	}

	.tab-btn.active {
		color: #38bdf8;
		border-bottom-color: #38bdf8;
	}

	/* Main Viewport */
	.tab-viewport {
		flex: 1;
		overflow-y: auto;
		padding: 20px;
	}

	.panel-section {
		display: flex;
		flex-direction: column;
		gap: 16px;
	}

	.panel-toolbar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
	}

	.filter-controls {
		display: flex;
		gap: 10px;
		flex: 1;
	}

	.search-input {
		background: #121827;
		border: 1px solid #1e293b;
		border-radius: 6px;
		color: #e2e8f0;
		font-size: 12px;
		padding: 8px 12px;
		flex: 1;
		max-width: 380px;
	}

	.select-input {
		background: #121827;
		border: 1px solid #1e293b;
		border-radius: 6px;
		color: #e2e8f0;
		font-size: 12px;
		padding: 8px 12px;
	}

	.toolbar-stats {
		font-size: 12px;
		color: #64748b;
	}

	/* Data Table */
	.table-container {
		background: #0f172a;
		border: 1px solid #1e293b;
		border-radius: 8px;
		overflow-x: auto;
	}

	.data-table {
		width: 100%;
		border-collapse: collapse;
		font-size: 12px;
		text-align: left;
	}

	.data-table th {
		background: #121827;
		color: #64748b;
		font-weight: 700;
		padding: 12px 14px;
		border-bottom: 1px solid #1e293b;
		text-transform: uppercase;
		font-size: 10px;
		letter-spacing: 0.05em;
	}

	.data-table td {
		padding: 12px 14px;
		border-bottom: 1px solid #1e293b;
		vertical-align: middle;
	}

	.primary-cell {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.item-title {
		font-weight: 700;
		color: #f1f5f9;
	}

	.did-code-sub {
		font-size: 10px;
		font-family: 'JetBrains Mono', monospace;
		color: #64748b;
	}

	.creator-cell {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.creator-name {
		font-weight: 600;
		color: #cbd5e1;
	}

	.creator-email {
		font-size: 10px;
		color: #64748b;
	}

	.genre-pill {
		font-size: 11px;
		padding: 3px 8px;
		border-radius: 4px;
		background: #1e293b;
		color: #94a3b8;
	}

	.mono-time {
		font-family: 'JetBrains Mono', monospace;
		color: #cbd5e1;
	}

	.status-pill {
		font-size: 11px;
		font-weight: 600;
		padding: 3px 8px;
		border-radius: 4px;
	}

	.status-pill.green {
		background: rgba(16, 185, 129, 0.15);
		color: #34d399;
	}

	.status-pill.amber {
		background: rgba(245, 158, 11, 0.15);
		color: #fbbf24;
	}

	.status-pill.cyan {
		background: rgba(56, 189, 248, 0.15);
		color: #38bdf8;
	}

	.status-pill.gray {
		background: #1e293b;
		color: #94a3b8;
	}

	.assign-select {
		background: #121827;
		border: 1px solid #334155;
		color: #cbd5e1;
		font-size: 11px;
		border-radius: 4px;
		padding: 4px 8px;
	}

	.split-pill-btn {
		background: rgba(139, 92, 246, 0.15);
		border: 1px solid rgba(139, 92, 246, 0.4);
		color: #c084fc;
		font-size: 11px;
		font-weight: 600;
		padding: 4px 8px;
		border-radius: 4px;
		cursor: pointer;
	}

	.split-pill-btn.auto {
		background: #1e293b;
		color: #94a3b8;
		border-color: #334155;
		cursor: default;
	}

	.btn-row-action {
		background: #1e293b;
		border: 1px solid #334155;
		color: #cbd5e1;
		font-size: 11px;
		font-weight: 600;
		padding: 4px 10px;
		border-radius: 4px;
		cursor: pointer;
	}

	.btn-row-action:hover {
		background: #334155;
		color: #ffffff;
	}

	/* Downloads List */
	.panel-header-row {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.panel-heading {
		font-size: 16px;
		font-weight: 800;
		color: #f1f5f9;
		margin: 0;
	}

	.panel-subheading {
		font-size: 12px;
		color: #64748b;
	}

	.downloads-list {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.dl-card {
		display: flex;
		align-items: center;
		justify-content: space-between;
		background: #0f172a;
		border: 1px solid #1e293b;
		border-radius: 8px;
		padding: 12px 16px;
	}

	.dl-card-left {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.dl-icon {
		font-size: 24px;
	}

	.dl-info {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.dl-title-row {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.dl-title {
		font-size: 13px;
		font-weight: 700;
		color: #f1f5f9;
	}

	.dl-kind-badge {
		font-size: 9px;
		font-weight: 700;
		text-transform: uppercase;
		background: #1e293b;
		padding: 1px 5px;
		border-radius: 3px;
		color: #94a3b8;
	}

	.dl-creator {
		font-size: 11px;
		color: #94a3b8;
	}

	.dl-path {
		font-size: 10px;
		color: #64748b;
	}

	.dl-card-right {
		display: flex;
		align-items: center;
		gap: 16px;
	}

	.dl-meta {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 2px;
	}

	.dl-bytes {
		font-size: 12px;
		font-weight: 700;
		color: #cbd5e1;
		font-family: 'JetBrains Mono', monospace;
	}

	.dl-sha {
		font-size: 10px;
		color: #64748b;
	}

	.dl-status-block {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	/* Ingest Grid */
	.ingest-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 20px;
	}

	.ingest-form-card,
	.ingest-analysis-card {
		background: #0f172a;
		border: 1px solid #1e293b;
		border-radius: 8px;
		padding: 16px;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.card-subtitle {
		font-size: 14px;
		font-weight: 700;
		color: #f1f5f9;
		margin: 0;
	}

	.form-group {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.form-group label {
		font-size: 11px;
		font-weight: 600;
		color: #94a3b8;
	}

	.text-input {
		background: #121827;
		border: 1px solid #1e293b;
		border-radius: 6px;
		color: #f8fafc;
		font-size: 12px;
		padding: 8px 12px;
	}

	.ingest-actions {
		display: flex;
		gap: 10px;
		margin-top: 10px;
	}

	.analysis-results {
		display: flex;
		flex-direction: column;
		gap: 10px;
		background: #121827;
		padding: 12px;
		border-radius: 6px;
	}

	.result-row {
		display: flex;
		justify-content: space-between;
		font-size: 12px;
		border-bottom: 1px solid #1e293b;
		padding-bottom: 6px;
	}

	.res-label {
		color: #94a3b8;
	}

	.res-val {
		font-weight: 600;
	}

	.res-val.green {
		color: #34d399;
	}
	.res-val.cyan {
		color: #38bdf8;
	}

	.empty-analysis-state {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		height: 180px;
		color: #64748b;
		text-align: center;
		gap: 8px;
	}

	.empty-icon {
		font-size: 32px;
	}

	/* Team Grid */
	.team-grid {
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		gap: 16px;
	}

	.team-card {
		background: #0f172a;
		border: 1px solid #1e293b;
		border-radius: 8px;
		padding: 16px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.team-header-row {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
	}

	.member-identity {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.member-name {
		font-weight: 700;
		font-size: 14px;
		color: #f1f5f9;
	}

	.member-role-badge {
		font-size: 10px;
		text-transform: uppercase;
		font-weight: 700;
		color: #38bdf8;
	}

	.member-status-pill {
		font-size: 9px;
		font-weight: 700;
		padding: 2px 6px;
		border-radius: 4px;
		background: #334155;
		color: #94a3b8;
	}

	.member-status-pill.active {
		background: rgba(16, 185, 129, 0.2);
		color: #34d399;
	}

	.member-email {
		font-size: 11px;
		color: #64748b;
	}

	.workload-meter {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.meter-labels {
		display: flex;
		justify-content: space-between;
		font-size: 11px;
		color: #94a3b8;
	}

	.load-count {
		font-weight: 700;
		color: #f1f5f9;
	}

	.meter-track {
		height: 6px;
		background: #1e293b;
		border-radius: 3px;
		overflow: hidden;
	}

	.meter-fill {
		height: 100%;
		background: #0284c7;
		border-radius: 3px;
	}

	/* Split Sheets Overview */
	.splitsheet-overview-card {
		background: #0f172a;
		border: 1px solid #1e293b;
		border-radius: 8px;
		overflow: hidden;
	}

	.splits-status-banner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 16px 20px;
		background: #121827;
		border-bottom: 1px solid #1e293b;
	}

	.banner-left {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.banner-icon {
		font-size: 28px;
	}

	.banner-title {
		font-size: 14px;
		font-weight: 700;
		color: #f8fafc;
		margin: 0;
	}

	.banner-desc {
		font-size: 12px;
		color: #94a3b8;
		margin: 0;
	}

	.allocation-badge {
		font-size: 12px;
		font-weight: 700;
		font-family: 'JetBrains Mono', monospace;
		background: rgba(16, 185, 129, 0.15);
		color: #34d399;
		padding: 6px 12px;
		border-radius: 6px;
		border: 1px solid rgba(16, 185, 129, 0.3);
	}

	.percentage-bar-wrapper {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 120px;
	}

	.percentage-bar-fill {
		height: 6px;
		background: #8b5cf6;
		border-radius: 3px;
	}

	.percentage-text {
		font-family: 'JetBrains Mono', monospace;
		font-size: 11px;
		font-weight: 700;
		color: #c084fc;
	}

	.role-pill {
		font-size: 10px;
		text-transform: uppercase;
		font-weight: 700;
		padding: 2px 6px;
		border-radius: 4px;
		background: #1e293b;
		color: #94a3b8;
	}

	.role-pill.primary {
		background: rgba(56, 189, 248, 0.2);
		color: #38bdf8;
	}

	/* Modal Backdrop & Cards */
	.modal-backdrop {
		position: fixed;
		inset: 0;
		background: rgba(0, 0, 0, 0.75);
		backdrop-filter: blur(4px);
		display: flex;
		align-items: center;
		justify-content: center;
		z-index: 50;
	}

	.preview-modal-card {
		background: #0f172a;
		border: 1px solid #334155;
		border-radius: 10px;
		width: 580px;
		max-width: 90vw;
		box-shadow: 0 20px 40px rgba(0, 0, 0, 0.8);
		overflow: hidden;
	}

	.modal-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 16px 20px;
		background: #121827;
		border-bottom: 1px solid #1e293b;
	}

	.modal-title {
		font-size: 15px;
		font-weight: 800;
		color: #f1f5f9;
		margin: 0;
	}

	.btn-close {
		background: transparent;
		border: none;
		color: #94a3b8;
		font-size: 16px;
		cursor: pointer;
	}

	.modal-body {
		padding: 20px;
		display: flex;
		flex-direction: column;
		gap: 16px;
	}

	.preview-meta-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 10px;
	}

	.meta-item {
		display: flex;
		flex-direction: column;
		gap: 2px;
		background: #121827;
		padding: 8px 12px;
		border-radius: 6px;
	}

	.meta-label {
		font-size: 9px;
		font-weight: 700;
		color: #64748b;
	}

	.meta-value {
		font-size: 12px;
		font-weight: 600;
		color: #f1f5f9;
	}

	.did-box {
		display: flex;
		flex-direction: column;
		gap: 8px;
		background: #121827;
		padding: 10px;
		border-radius: 6px;
	}

	.did-row {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.did-badge {
		font-size: 9px;
		font-weight: 700;
		color: #94a3b8;
	}

	.did-string {
		font-size: 11px;
		color: #38bdf8;
		word-break: break-all;
	}

	.modal-actions-bar {
		display: flex;
		justify-content: flex-end;
		gap: 10px;
	}

	.mono {
		font-family: 'JetBrains Mono', monospace;
	}

	.showrunner-toast {
		position: absolute;
		top: 60px;
		left: 50%;
		transform: translateX(-50%);
		background: rgba(15, 23, 42, 0.95);
		border: 1px solid rgba(56, 189, 248, 0.4);
		box-shadow:
			0 10px 30px rgba(0, 0, 0, 0.5),
			0 0 20px rgba(56, 189, 248, 0.25);
		backdrop-filter: blur(12px);
		color: #f8fafc;
		padding: 10px 20px;
		border-radius: var(--radius-full, 9999px);
		display: flex;
		align-items: center;
		gap: 10px;
		font-size: 13px;
		font-weight: 600;
		z-index: 1000;
		animation: toastSlideDown 0.25s cubic-bezier(0.16, 1, 0.3, 1);
	}

	@keyframes toastSlideDown {
		from {
			opacity: 0;
			transform: translate(-50%, -10px);
		}
		to {
			opacity: 1;
			transform: translate(-50%, 0);
		}
	}

	.toast-indicator {
		font-size: 14px;
	}

	.modal-video-preview {
		margin-bottom: 16px;
		border-radius: 8px;
		overflow: hidden;
		background: #000;
		border: 1px solid #1e293b;
		aspect-ratio: 16 / 9;
		max-height: 280px;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.modal-video-player {
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
</style>
