<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { DeliveryPanel, StationSubnav } from '$lib/components/shared';
	import ShowrunnerWorkspace from './ShowrunnerWorkspace.svelte';
	import './show-compiler/studio-controls.css';
	import {
		formatDuration,
		showCompilerApi,
		type DeliveryPackageResult,
		type PlanStatusResponse
	} from '$lib/show-compiler/client';

	interface BrandedUploadItem {
		sourceSha256: string;
		title: string;
		artist: string;
		handle: string;
		phase: string;
		percent: number;
		message?: string;
		error?: string;
	}
	interface BrandedUploadJob {
		id: string;
		status: string;
		counts: {
			total: number;
			queued: number;
			active: number;
			uploaded: number;
			alreadySynced: number;
			skipped: number;
			failed: number;
		};
		items: BrandedUploadItem[];
		error: string | null;
	}
	interface BrandedLibrarySummary {
		connected: boolean;
		showrunnerName: string | null;
		totalApprovedBranded: number;
		syncedCount: number;
		pendingUploadCount: number;
		pendingApprovalCount: number;
		activeJob: BrandedUploadJob | null;
		lastJob: BrandedUploadJob | null;
		error?: string;
	}

	type MasterTab = 'wheels' | 'final-review' | 'splitsheets';

	interface Props {
		initialTab?: MasterTab;
		showrunnerBaseUrl?: string | null;
		showrunnerName?: string | null;
		onNavigateStation?: (station: string, options?: { finalReview?: boolean; projectId?: string; tab?: string }) => void;
		embedded?: boolean;
	}

	let {
		initialTab = 'wheels',
		showrunnerBaseUrl = null,
		showrunnerName = null,
		onNavigateStation,
		embedded = false
	}: Props = $props();

	const showrunnerPlaylistsUrl = $derived(
		showrunnerBaseUrl ? `${showrunnerBaseUrl.replace(/\/+$/u, '')}/showrunner/playlists/builder` : null
	);

	let activeTab = $derived<MasterTab>(initialTab);

	let plan = $state<PlanStatusResponse | null>(null);
	let loading = $state(true);
	let statusMessage = $state('');
	let busyCompId = $state<string | null>(null);
	let deliveries = $state<Record<string, DeliveryPackageResult>>({});
	let latestWheel = $state<Record<string, unknown> | null>(null);
	let brandedSummary = $state<BrandedLibrarySummary | null>(null);
	let brandedUploadBusy = $state(false);
	let uploadPollTimer: ReturnType<typeof setInterval> | null = null;

	function stopUploadPolling() {
		if (uploadPollTimer) {
			clearInterval(uploadPollTimer);
			uploadPollTimer = null;
		}
	}

	function startUploadPolling() {
		stopUploadPolling();
		uploadPollTimer = setInterval(async () => {
			try {
				const res = await fetch('/api/branding/upload-branded?live=0', { cache: 'no-store' });
				if (!res.ok) return;
				const data = (await res.json()) as {
					activeJob: BrandedUploadJob | null;
					lastJob: BrandedUploadJob | null;
				};
				if (brandedSummary) {
					brandedSummary = {
						...brandedSummary,
						activeJob: data.activeJob,
						lastJob: data.lastJob
					};
				}
				if (!data.activeJob || data.activeJob.status !== 'running') {
					stopUploadPolling();
					await refreshBrandedSummary();
				}
			} catch {
				// Ignore transient poll glitches
			}
		}, 1500);
	}

	async function refreshBrandedSummary() {
		try {
			const res = await fetch('/api/branding/upload-branded', { cache: 'no-store' });
			if (!res.ok) return;
			const data = (await res.json()) as { ok?: boolean; summary?: BrandedLibrarySummary };
			if (data.ok && data.summary) {
				brandedSummary = data.summary;
				if (data.summary.activeJob?.status === 'running') {
					startUploadPolling();
				}
			}
		} catch {
			// Ignore if local API unreachable
		}
	}

	async function uploadAllApprovedBranded() {
		brandedUploadBusy = true;
		statusMessage = '';
		try {
			const res = await fetch('/api/branding/upload-branded', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ autoApprove: true, trigger: 'manual' })
			});
			const data = (await res.json()) as { ok?: boolean; job?: BrandedUploadJob; message?: string };
			if (!res.ok || !data.ok || !data.job) {
				statusMessage = data.message ?? 'Could not start Showrunner Branded Library upload.';
				return;
			}
			if (brandedSummary) {
				brandedSummary = { ...brandedSummary, activeJob: data.job };
			}
			statusMessage = `Uploading ${data.job.counts.total} approved branded video(s) to ${showrunnerName ?? 'Showrunner'} Branded Library…`;
			startUploadPolling();
		} finally {
			brandedUploadBusy = false;
		}
	}

	async function cancelBrandedUpload() {
		await fetch('/api/branding/upload-branded', { method: 'DELETE' }).catch(() => null);
		stopUploadPolling();
		await refreshBrandedSummary();
		statusMessage = 'Branded Library upload cancelled.';
	}

	async function refresh() {
		loading = true;
		statusMessage = '';
		try {
			const [planRes, wheelRes] = await Promise.all([
				showCompilerApi.fetchPlan(),
				fetch('/api/compilation/final-wheel/latest', { cache: 'no-store' })
					.then((r) => (r.ok ? r.json() : null))
					.catch(() => null),
				refreshBrandedSummary()
			]);
			if (planRes.ok) plan = planRes.data;
			latestWheel = wheelRes;
		} finally {
			loading = false;
		}
	}

	async function preparePackage(compId: string, digest?: string) {
		if (!plan) return;
		busyCompId = compId;
		statusMessage = '';
		try {
			const res = await showCompilerApi.prepareDeliveryPackage({
				compId,
				revision: plan.revision,
				expectedDigest: digest
			});
			if (!res.ok) {
				statusMessage = res.data.message ?? res.data.error ?? 'Prepare delivery refused.';
				return;
			}
			deliveries = { ...deliveries, [compId]: res.data };
			const uploadNote = res.data.brandedLibraryUpload?.started
				? ` · Syncing ${res.data.brandedLibraryUpload.total} approved video(s) to Showrunner Branded Library.`
				: '';
			statusMessage = `Versioned broadcast package prepared for ${compId} (${res.data.version.slice(0, 12)})${uploadNote}`;
			if (res.data.brandedLibraryUpload?.started) {
				await refreshBrandedSummary();
				startUploadPolling();
			}
		} finally {
			busyCompId = null;
		}
	}

	onMount(() => {
		void refresh();
	});
	onDestroy(() => {
		stopUploadPolling();
	});
</script>

<div class="master-shell" class:embedded>
	<h1 class="sr-only">Master and Deliver</h1>
	<StationSubnav
		label="Master and Deliver sections"
		tabs={[
			{ id: 'wheels', label: 'Broadcast Wheels & Delivery' },
			{ id: 'final-review', label: 'Final Review & OCME Handoff' },
			{ id: 'splitsheets', label: 'Split Sheets & DID Gate' }
		]}
		activeId={activeTab}
		onSelect={(id) => {
			activeTab = id as MasterTab;
			onNavigateStation?.('master', { tab: id });
		}}
	>
		{#snippet actions()}
			{#if showrunnerPlaylistsUrl}
				<!-- External Showrunner URL derived from connected Showrunner base URL -->
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
				<a class="btn-link" href={showrunnerPlaylistsUrl} target="_blank" rel="noreferrer">
					Open {showrunnerName ?? 'Showrunner'}
				</a>
			{/if}
			<button type="button" class="btn-ghost" onclick={() => void refresh()}>Refresh</button>
		{/snippet}
	</StationSubnav>

	{#if statusMessage}
		<p class="status-banner" role="status">{statusMessage}</p>
	{/if}

	{#if activeTab === 'wheels' && brandedSummary}
		{@const activeJob = brandedSummary.activeJob}
		{@const displayJob = activeJob ?? brandedSummary.lastJob}
		{@const doneCount = displayJob
			? displayJob.counts.uploaded + displayJob.counts.alreadySynced + displayJob.counts.skipped
			: brandedSummary.syncedCount}
		{@const pct =
			displayJob && displayJob.counts.total > 0
				? Math.round((doneCount / displayJob.counts.total) * 100)
				: brandedSummary.totalApprovedBranded > 0
					? Math.round((brandedSummary.syncedCount / brandedSummary.totalApprovedBranded) * 100)
					: 100}
		<section class="branded-sync-bar" aria-label="Showrunner Branded Library Upload">
			<div class="sync-head">
				<div>
					<h2>Showrunner Branded &amp; Labeled Library</h2>
					<p class="sync-sub">
						{#if !brandedSummary.connected}
							Connect your Showrunner account in Settings to upload approved branded videos.
						{:else if activeJob?.status === 'running'}
							Uploading to {brandedSummary.showrunnerName ?? 'Showrunner'}:
							{activeJob.counts.uploaded} uploaded · {activeJob.counts.alreadySynced} already synced ·
							{activeJob.counts.active} active · {activeJob.counts.queued} queued
							{#if activeJob.counts.failed > 0}· {activeJob.counts.failed} failed{/if}
						{:else}
							<strong>{brandedSummary.syncedCount} / {brandedSummary.totalApprovedBranded}</strong>
							approved branded videos synced to {brandedSummary.showrunnerName ?? 'Showrunner'}
							{#if brandedSummary.pendingUploadCount > 0}
								· <strong>{brandedSummary.pendingUploadCount}</strong> awaiting upload
							{/if}
							{#if brandedSummary.pendingApprovalCount > 0}
								· {brandedSummary.pendingApprovalCount} pending approval
							{/if}
						{/if}
					</p>
				</div>
				<div class="sync-actions">
					{#if activeJob?.status === 'running'}
						<button type="button" class="btn-ghost" onclick={() => void cancelBrandedUpload()}>
							Cancel Upload
						</button>
					{:else}
						<button
							type="button"
							class="btn-primary"
							disabled={!brandedSummary.connected ||
								brandedUploadBusy ||
								brandedSummary.totalApprovedBranded === 0}
							onclick={() => void uploadAllApprovedBranded()}
						>
							{brandedUploadBusy
								? 'Starting…'
								: brandedSummary.pendingUploadCount > 0 || brandedSummary.pendingApprovalCount > 0
									? `Upload ${brandedSummary.pendingUploadCount + brandedSummary.pendingApprovalCount} Approved Video(s)`
									: 'Verify & Sync Branded Library'}
						</button>
					{/if}
				</div>
			</div>
			<div class="sync-progress-track" aria-hidden="true">
				<div class="sync-progress-fill" style:width={`${Math.min(100, Math.max(0, pct))}%`}></div>
			</div>
			{#if displayJob && (activeJob?.status === 'running' || displayJob.counts.failed > 0)}
				<div class="sync-items">
					{#each displayJob.items.filter((i) => !['queued', 'already_synced'].includes(i.phase)).slice(0, 6) as item (item.sourceSha256)}
						<div class="sync-item-row" class:err={item.phase === 'failed'}>
							<span class="sync-item-title">{item.title} · {item.artist}</span>
							<span class="sync-item-state">
								{item.phase === 'uploading'
									? `uploading ${item.percent}%`
									: item.error
										? `failed: ${item.error}`
										: item.phase}
							</span>
						</div>
					{/each}
				</div>
			{/if}
		</section>
	{/if}

	{#if activeTab === 'splitsheets'}
		<div class="subview">
			<ShowrunnerWorkspace
				initialTab="splitsheets"
				{onNavigateStation}
				embedded={true}
				hideTabs={true}
			/>
		</div>
	{:else if activeTab === 'final-review'}
		<section class="panel-grid">
			<DeliveryPanel
				title="Studio Final Wheel Custody"
				status={latestWheel ? 'Final wheel recorded' : 'No final wheel yet'}
				items={[
					{
						label: 'Compilation ID',
						value: String((latestWheel as { compilationId?: string } | null)?.compilationId ?? '—')
					},
					{
						label: 'Playlist status',
						value: String((latestWheel as { playlist?: { status?: string } } | null)?.playlist?.status ?? '—')
					},
					{
						label: 'Action',
						value: 'Open final review in Multi-Track NLE or verify handoff JSON before Showrunner upload'
					}
				]}
				primaryLabel="Open Final Review in Show Compiler"
				onPrimary={() => onNavigateStation?.('compiler', { finalReview: true })}
			/>
		</section>
	{:else if loading}
		<p class="empty" role="status">Loading broadcast wheels…</p>
	{:else if !plan || plan.comps.length === 0}
		<div class="empty">
			<h3>No Broadcast Wheels Found</h3>
			<p>Open <strong>Show Compiler</strong> to build, audit, and master your weekly broadcast wheels.</p>
			<button type="button" class="btn-primary" onclick={() => onNavigateStation?.('compiler')}>
				Go to Show Compiler
			</button>
		</div>
	{:else}
		<section class="panel-grid">
			<h2 class="sr-only">Broadcast Wheels and Delivery</h2>
			{#each plan.comps as comp (comp.compId)}
				{@const master = comp.broadcastMaster}
				{@const ready = Boolean(comp.matchesRender && master?.profileCurrent && comp.deliveryReadiness.ok)}
				{@const pkg = deliveries[comp.compId]}
				<DeliveryPanel
					title={`${comp.compId} · ${comp.title || comp.name}`}
					status={ready ? 'Broadcast ready' : comp.matchesRender ? 'Needs DID/master check' : 'Needs render'}
					items={[
						{ label: 'Runtime', value: formatDuration(comp.runtimeSeconds) },
						{
							label: 'Broadcast master',
							value: master
								? `${master.integratedLufs.toFixed(1)} LUFS · ${master.truePeakDbtp.toFixed(1)} dBTP`
								: 'Not mastered'
						},
						{
							label: 'Delivery DIDs',
							value: comp.deliveryReadiness.ok
								? 'All registered works verified'
								: `${comp.deliveryReadiness.issues?.length ?? 1} metadata finding(s)`
						},
						...(pkg ? [{ label: 'Package version', value: pkg.version.slice(0, 16) }] : [])
					]}
					primaryLabel={busyCompId === comp.compId ? 'Preparing…' : 'Send to Broadcast & Sync Library'}
					disabled={!comp.matchesRender || !master?.profileCurrent || busyCompId === comp.compId}
					onPrimary={() => void preparePackage(comp.compId, comp.plan?.digest)}
				>
					{#if pkg}
						<div class="pkg-links">
							<input type="text" readonly value={pkg.masterPath} aria-label="Broadcast master path" />
							<div>
								<a href={pkg.playlistUrl}>Download CSV</a> ·
								<a href={pkg.cuesUrl}>Download Cue JSON</a>
							</div>
						</div>
					{:else if comp.plan}
						<div class="pkg-links">
							<a href={showCompilerApi.showrunnerCsvUrl(comp.compId, plan.revision, comp.plan.digest)}>
								Download Showrunner CSV
							</a>
						</div>
					{/if}
				</DeliveryPanel>
			{/each}
		</section>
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
	.master-shell {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
	}
	.subview {
		flex: 1;
		min-height: 0;
		overflow: auto;
	}
	.panel-grid {
		flex: 1;
		overflow-y: auto;
		padding: 1rem;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(360px, 1fr));
		gap: 0.85rem;
		align-content: start;
	}
	.pkg-links {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		font-size: var(--text-xs);
	}
	.pkg-links input {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		color: var(--color-text-primary);
		padding: 0.3rem 0.45rem;
		font-size: var(--text-2xs);
	}
	.pkg-links a {
		color: var(--color-accent-interactive);
	}
	.empty {
		margin: 2rem auto;
		padding: 1.5rem;
		max-width: 520px;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
	}
	.branded-sync-bar {
		margin: 0.75rem 1rem 0;
		padding: 0.85rem 1rem;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-lg);
		display: flex;
		flex-direction: column;
		gap: 0.55rem;
	}
	.sync-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		flex-wrap: wrap;
	}
	.sync-head h2 {
		margin: 0;
		font-size: var(--text-sm);
		font-weight: 600;
		color: var(--color-text-primary);
	}
	.sync-sub {
		margin: 0.2rem 0 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}
	.sync-actions {
		display: flex;
		gap: 0.5rem;
		align-items: center;
	}
	.sync-progress-track {
		height: 5px;
		border-radius: var(--radius-full);
		background: var(--color-surface-inset);
		overflow: hidden;
	}
	.sync-progress-fill {
		height: 100%;
		background: var(--color-accent-interactive);
		transition: width var(--duration-slow) var(--ease-standard);
	}
	.sync-items {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		font-size: var(--text-2xs);
	}
	.sync-item-row {
		display: flex;
		justify-content: space-between;
		gap: 0.75rem;
		color: var(--color-text-secondary);
	}
	.sync-item-row.err {
		color: var(--color-status-danger);
	}
	.sync-item-title {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.sync-item-state {
		flex-shrink: 0;
		font-variant-numeric: tabular-nums;
	}
</style>
