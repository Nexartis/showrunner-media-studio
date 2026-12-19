<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { DeliveryPanel, VideoScrubOverlay, WorkspaceHeader } from '$lib/components/shared';
	import ShowrunnerWorkspace from './ShowrunnerWorkspace.svelte';
	import './show-compiler/studio-controls.css';
	import {
		formatDuration,
		showCompilerApi,
		type CompPlanSummary,
		type CompilationBroadcastRecord,
		type DeliveryPackageResult,
		type PlanStatusResponse
	} from '$lib/show-compiler/client';
	import { clearOperatorContext, publishOperatorContext } from '$lib/agent/telemetry';
	import type { AgentUiCommand } from '$lib/server/agent-os/types';

	type SignoffDecision = 'pending' | 'approved' | 'needs_work';
	interface CompQcSignoff {
		operatorName: string;
		operatorDecision: SignoffDecision;
		operatorAt: string | null;
		curatorName: string;
		curatorDecision: SignoffDecision;
		curatorAt: string | null;
		notes: string;
		holdsCleared: boolean;
		holdsClearedAt: string | null;
	}
	const SIGNOFF_STORAGE_KEY = 'aimvs_master_deliver_qc_signoffs_v1';

	function blankSignoff(): CompQcSignoff {
		return {
			operatorName: '',
			operatorDecision: 'pending',
			operatorAt: null,
			curatorName: '',
			curatorDecision: 'pending',
			curatorAt: null,
			notes: '',
			holdsCleared: false,
			holdsClearedAt: null
		};
	}

	function loadSignoffs(): Record<string, CompQcSignoff> {
		if (typeof localStorage === 'undefined') return {};
		try {
			const raw = localStorage.getItem(SIGNOFF_STORAGE_KEY);
			return raw ? (JSON.parse(raw) as Record<string, CompQcSignoff>) : {};
		} catch {
			return {};
		}
	}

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
		onNavigateStation?: (
			station: string,
			options?: { finalReview?: boolean; projectId?: string; tab?: string }
		) => void;
		onOpenCodrive?: (prefillPrompt?: string) => void;
		embedded?: boolean;
	}

	let {
		initialTab = 'final-review',
		showrunnerBaseUrl = null,
		showrunnerName = null,
		onNavigateStation,
		embedded = false
	}: Props = $props();

	const showrunnerPlaylistsUrl = $derived(
		showrunnerBaseUrl
			? `${showrunnerBaseUrl.replace(/\/+$/u, '')}/showrunner/playlists/builder`
			: null
	);

	let activeTab = $derived<MasterTab>(initialTab);
	let previewingCompId = $state<string | null>(null);
	let qcVideoEl = $state<HTMLVideoElement | null>(null);
	let qcCurrentTime = $state(0);
	let qcDuration = $state(0);
	let qcStageHovered = $state(false);
	let pendingSelectCompId = $state<string | null>(null);

	let plan = $state<PlanStatusResponse | null>(null);
	let broadcastRecords = $state<Record<string, CompilationBroadcastRecord>>({});
	let signoffs = $state<Record<string, CompQcSignoff>>(loadSignoffs());
	let loading = $state(true);
	let statusMessage = $state('');
	let busyCompId = $state<string | null>(null);
	let deliveries = $state<Record<string, DeliveryPackageResult>>({});
	let brandedSummary = $state<BrandedLibrarySummary | null>(null);
	let brandedUploadBusy = $state(false);
	let uploadPollTimer: ReturnType<typeof setInterval> | null = null;

	function signoffKey(comp: CompPlanSummary): string {
		return `${comp.compId}:${comp.plan?.digest ?? 'draft'}`;
	}

	function getSignoff(comp: CompPlanSummary): CompQcSignoff {
		return signoffs[signoffKey(comp)] ?? blankSignoff();
	}

	function updateSignoff(comp: CompPlanSummary, patch: Partial<CompQcSignoff>) {
		const key = signoffKey(comp);
		const next: Record<string, CompQcSignoff> = {
			...signoffs,
			[key]: { ...getSignoff(comp), ...patch }
		};
		signoffs = next;
		try {
			localStorage.setItem(SIGNOFF_STORAGE_KEY, JSON.stringify(next));
		} catch {
			// Ignore storage quota errors
		}
	}

	function buildOcmeHandoffPayload(comp: CompPlanSummary) {
		const record = broadcastRecords[comp.compId] ?? null;
		const signoff = getSignoff(comp);
		return {
			schema: 'showrunner-playlist-handoff@2.0',
			generatedAt: new Date().toISOString(),
			compId: comp.compId,
			title: comp.title || comp.name,
			revision: plan?.revision ?? null,
			planDigest: comp.plan?.digest ?? null,
			runtimeSeconds: comp.runtimeSeconds,
			matchesRender: comp.matchesRender,
			broadcastMaster: comp.broadcastMaster,
			deliveryReadiness: comp.deliveryReadiness,
			technicalIssues: comp.technicalIssues,
			broadcastRecord: record
				? {
						phase: record.phase,
						masterSha256: record.masterSha256,
						masterPath: record.masterPath,
						playlistId: record.playlistId ?? null,
						playlistDid: record.playlistDid ?? null,
						wheelContentDid: record.wheelContentDid ?? null,
						channelId: record.channelId ?? null,
						hlsReady:
							record.phase === 'ready_for_broadcast' || record.phase === 'published_to_broadcaster'
					}
				: null,
			qcSignoff: signoff
		};
	}

	async function copyOcmeHandoffJson(comp: CompPlanSummary) {
		const text = JSON.stringify(buildOcmeHandoffPayload(comp), null, 2);
		try {
			await navigator.clipboard.writeText(text);
			statusMessage = `Copied OCME handoff JSON for ${comp.compId} to clipboard.`;
		} catch {
			statusMessage = 'Clipboard unavailable in this window.';
		}
	}

	function downloadOcmeHandoffJson(comp: CompPlanSummary) {
		const text = JSON.stringify(buildOcmeHandoffPayload(comp), null, 2);
		const blob = new Blob([text], { type: 'application/json' });
		const url = URL.createObjectURL(blob);
		const link = document.createElement('a');
		link.href = url;
		link.download = `showrunner-playlist-handoff-${comp.compId}.json`;
		link.click();
		URL.revokeObjectURL(url);
		statusMessage = `Downloaded showrunner-playlist-handoff-${comp.compId}.json.`;
	}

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
			const [planRes, bcastRes] = await Promise.all([
				showCompilerApi.fetchPlan(),
				showCompilerApi.fetchBroadcastStatus(),
				refreshBrandedSummary()
			]);
			if (planRes.ok) {
				plan = planRes.data;
				if (pendingSelectCompId) {
					const targetId = pendingSelectCompId;
					pendingSelectCompId = null;
					const match = (plan.comps ?? []).find((comp) => comp.compId === targetId);
					if (match) {
						previewingCompId = match.compId;
					}
				}
			}
			if (bcastRes.ok && bcastRes.data.records) {
				broadcastRecords = bcastRes.data.records;
			}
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

	function handleAgentUiCommand(event: Event): void {
		const cmd = (event as CustomEvent<AgentUiCommand>).detail;
		if (!cmd || !cmd.type) return;
		const p = cmd.payload ?? {};
		if (p.station && p.station !== 'master') return;
		if (cmd.type === 'refresh_station') {
			void refresh();
		} else if (cmd.type === 'select_item') {
			const targetId =
				typeof p.compId === 'string' ? p.compId : typeof p.itemId === 'string' ? p.itemId : '';
			if (targetId) {
				if (!plan) {
					pendingSelectCompId = targetId;
				} else {
					const match = (plan.comps ?? []).find((comp) => comp.compId === targetId);
					if (match) {
						pendingSelectCompId = null;
						previewingCompId = match.compId;
					}
				}
			}
		} else if (cmd.type === 'close_drawers') {
			pendingSelectCompId = null;
			previewingCompId = null;
		}
	}

	$effect(() => {
		const comps = plan?.comps ?? [];
		const activeComp =
			(previewingCompId ? comps.find((comp) => comp.compId === previewingCompId) : comps[0]) ??
			null;
		publishOperatorContext({
			station: 'master',
			subTab: activeTab,
			activeCompId: previewingCompId ?? comps[0]?.compId ?? null,
			selectedItemId: previewingCompId ?? null,
			selectedTitle: activeComp ? activeComp.title || activeComp.name : null,
			openDrawers: previewingCompId ? ['master_preview'] : []
		});
	});

	onMount(() => {
		window.addEventListener('agent-os:ui-command', handleAgentUiCommand);
		window.dispatchEvent(
			new CustomEvent('agent-os:station-ready', { detail: { station: 'master' } })
		);
		void refresh();
		return () => {
			window.removeEventListener('agent-os:ui-command', handleAgentUiCommand);
			window.dispatchEvent(
				new CustomEvent('agent-os:station-unmounted', { detail: { station: 'master' } })
			);
			clearOperatorContext();
		};
	});
	onDestroy(() => {
		stopUploadPolling();
	});
</script>

<div class="master-shell" class:embedded>
	<h1 class="sr-only">Master and Deliver</h1>
	<WorkspaceHeader
		label="Master and Deliver sections"
		tabs={[
			{
				id: 'final-review',
				label: 'Final Review',
				...(plan?.comps.length ? { badge: plan.comps.length } : {})
			},
			{ id: 'splitsheets', label: 'Split Sheets' },
			{
				id: 'wheels',
				label: 'Broadcast & Sync',
				...(plan?.comps.filter((c) => c.matchesRender && c.broadcastMaster?.profileCurrent).length
					? {
							badge: plan.comps.filter((c) => c.matchesRender && c.broadcastMaster?.profileCurrent)
								.length
						}
					: {})
			}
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
				<a class="wh-btn" href={showrunnerPlaylistsUrl} target="_blank" rel="noreferrer">
					Open {showrunnerName ?? 'Showrunner'}
				</a>
			{/if}
			{#if activeTab !== 'splitsheets'}
				<button type="button" class="wh-btn" onclick={() => void refresh()}>Refresh</button>
			{/if}
		{/snippet}
	</WorkspaceHeader>

	{#if statusMessage}
		<div class="status-banner" role="status">
			<span>{statusMessage}</span>
			<button
				type="button"
				class="status-dismiss"
				aria-label="Dismiss status message"
				onclick={() => (statusMessage = '')}
			>
				×
			</button>
		</div>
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
		<section
			class="branded-sync-bar"
			aria-label="Showrunner Branded Library Upload"
			data-oaei-target="master-branded-sync-bar"
		>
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
							class={brandedSummary.pendingUploadCount > 0 ||
							brandedSummary.pendingApprovalCount > 0
								? 'btn-primary'
								: 'btn-ghost'}
							data-oaei-target="master-upload-branded-btn"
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
					{#each displayJob.items
						.filter((i) => !['queued', 'already_synced'].includes(i.phase))
						.slice(0, 6) as item (item.sourceSha256)}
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
		<div class="subview" data-oaei-target="master-splitsheets">
			<ShowrunnerWorkspace
				initialTab="splitsheets"
				{onNavigateStation}
				oaeiStation={null}
				embedded={true}
				hideTabs={true}
			/>
		</div>
	{:else if activeTab === 'final-review'}
		{#if loading}
			<p class="empty" role="status">Loading final review status…</p>
		{:else if !plan || plan.comps.length === 0}
			<div class="empty">
				<h2>Your first review starts in Show Compiler</h2>
				<p>Render a compilation to review the master and collect sign-off here.</p>
				<button type="button" class="btn-primary" onclick={() => onNavigateStation?.('compiler')}>
					Open Show Compiler
				</button>
			</div>
		{:else}
			<section
				class="final-review-shell"
				aria-label="Final Review and OCME Handoff"
				data-oaei-target="master-final-review"
			>
				{#if plan.programming.issues.length > 0}
					<div class="audit-banner warn" role="status">
						<strong
							>Programming Advisory Notes ({plan.programming.issues.length} note{plan.programming
								.issues.length === 1
								? ''
								: 's'} · non-blocking)</strong
						>
						<ul>
							{#each plan.programming.issues.slice(0, 6) as issue, idx (`${issue.code}-${idx}`)}
								<li><code>{issue.code}</code> — {issue.message}</li>
							{/each}
						</ul>
					</div>
				{:else}
					<div class="audit-banner ok" role="status">
						<strong>Programming Intelligence Clear</strong> — balanced across {plan.comps.length} show{plan
							.comps.length === 1
							? ''
							: 's'}.
					</div>
				{/if}

				<div class="review-grid">
					{#each plan.comps as comp (comp.compId)}
						{@const master = comp.broadcastMaster}
						{@const pub = broadcastRecords[comp.compId] ?? null}
						{@const signoff = getSignoff(comp)}
						{@const bothApproved =
							signoff.operatorDecision === 'approved' && signoff.curatorDecision === 'approved'}
						{@const issueCount =
							comp.technicalIssues.length + (comp.deliveryReadiness.issues?.length ?? 0)}
						<article
							class="review-card"
							data-oaei-target="master-review-card"
							data-oaei-item-id={comp.compId}
						>
							<header class="review-card-head">
								<div>
									<h3>{comp.compId} · {comp.title || comp.name}</h3>
									<p class="review-sub">
										{formatDuration(comp.runtimeSeconds)}
										{#if comp.plan?.digest}
											· Plan <code>#{comp.plan.digest.slice(0, 8)}</code>{/if}
										{#if master}
											· {master.integratedLufs.toFixed(1)} LUFS / {master.truePeakDbtp.toFixed(1)} dBTP{/if}
									</p>
								</div>
								<span
									class="review-pill"
									class:ok={bothApproved && comp.matchesRender}
									class:warn={!bothApproved}
								>
									{bothApproved ? 'Dual QC Approved' : 'Awaiting QC Sign-off'}
								</span>
							</header>

							<dl class="custody-facts">
								<div>
									<dt>Master Render</dt>
									<dd>
										{comp.matchesRender && master?.profileCurrent
											? 'Verified current'
											: comp.matchesRender
												? 'Rendered (needs master)'
												: 'Pending render'}
									</dd>
								</div>
								<div>
									<dt>Broadcast Status</dt>
									<dd>{pub ? pub.phase.replaceAll('_', ' ') : 'Local only'}</dd>
								</div>
								<div>
									<dt>Advisory Notes</dt>
									<dd>
										{#if issueCount === 0}
											All clear
										{:else}
											{issueCount} advisory note{issueCount === 1 ? '' : 's'}
											{#if signoff.holdsCleared}(reviewed ✓){/if}
										{/if}
									</dd>
								</div>
							</dl>

							{#if issueCount > 0}
								<div class="hold-log">
									<ul>
										{#each comp.technicalIssues as issue, idx (`tech-${idx}`)}
											<li><code>{issue.code}</code> · {issue.message}</li>
										{/each}
										{#each comp.deliveryReadiness.issues ?? [] as issue, idx (`did-${idx}`)}
											<li><code>{issue.code}</code> · {issue.message}</li>
										{/each}
									</ul>
									<label class="hold-check">
										<input
											type="checkbox"
											checked={signoff.holdsCleared}
											onchange={(e) =>
												updateSignoff(comp, {
													holdsCleared: e.currentTarget.checked,
													holdsClearedAt: e.currentTarget.checked ? new Date().toISOString() : null
												})}
										/>
										<span>Mark advisory notes reviewed for OCME handoff</span>
									</label>
								</div>
							{/if}

							<div class="signoff-grid">
								<div class="signoff-role">
									<label>
										<span>Operator</span>
										<input
											type="text"
											placeholder="Operator name"
											value={signoff.operatorName}
											oninput={(e) => updateSignoff(comp, { operatorName: e.currentTarget.value })}
										/>
									</label>
									<select
										aria-label={`Operator decision for ${comp.compId}`}
										value={signoff.operatorDecision}
										onchange={(e) =>
											updateSignoff(comp, {
												operatorDecision: e.currentTarget.value as SignoffDecision,
												operatorAt: new Date().toISOString()
											})}
									>
										<option value="pending">Pending</option>
										<option value="approved">Approved</option>
										<option value="needs_work">Needs work</option>
									</select>
								</div>
								<div class="signoff-role">
									<label>
										<span>Curator</span>
										<input
											type="text"
											placeholder="Curator name"
											value={signoff.curatorName}
											oninput={(e) => updateSignoff(comp, { curatorName: e.currentTarget.value })}
										/>
									</label>
									<select
										aria-label={`Curator decision for ${comp.compId}`}
										value={signoff.curatorDecision}
										onchange={(e) =>
											updateSignoff(comp, {
												curatorDecision: e.currentTarget.value as SignoffDecision,
												curatorAt: new Date().toISOString()
											})}
									>
										<option value="pending">Pending</option>
										<option value="approved">Approved</option>
										<option value="needs_work">Needs work</option>
									</select>
								</div>
							</div>

							<textarea
								class="signoff-notes"
								rows="2"
								placeholder="QC / mastering sign-off notes (included in OCME handoff JSON)…"
								value={signoff.notes}
								oninput={(e) => updateSignoff(comp, { notes: e.currentTarget.value })}></textarea>

							{#if previewingCompId === comp.compId && comp.matchesRender}
								<!-- svelte-ignore a11y_click_events_have_key_events -->
								<!-- svelte-ignore a11y_no_static_element_interactions -->
								<div
									class="qc-preview-box"
									onpointerenter={() => (qcStageHovered = true)}
									onpointerleave={() => (qcStageHovered = false)}
									onclick={() => {
										if (!qcVideoEl) return;
										if (qcVideoEl.paused) void qcVideoEl.play().catch(() => {});
										else qcVideoEl.pause();
									}}
								>
									<video
										bind:this={qcVideoEl}
										playsinline
										preload="metadata"
										src={`/api/local/show-compiler/media?comp=${encodeURIComponent(comp.compId)}&profile=broadcast`}
										onloadedmetadata={(e) => {
											const d = e.currentTarget.duration;
											if (Number.isFinite(d) && d > 0) qcDuration = d;
										}}
										ontimeupdate={(e) => {
											qcCurrentTime = e.currentTarget.currentTime;
										}}
									>
										<track kind="captions" />
									</video>
									<VideoScrubOverlay
										currentTime={qcCurrentTime}
										duration={qcDuration || comp.runtimeSeconds || 0}
										hoverText={comp.title || comp.name}
										stageHovered={qcStageHovered}
										onSeek={(sec) => {
											if (!qcVideoEl) return;
											qcVideoEl.currentTime = sec;
											qcCurrentTime = sec;
										}}
									/>
								</div>
							{/if}

							<footer class="review-actions">
								{#if comp.matchesRender}
									<button
										type="button"
										class="btn-ghost"
										onclick={() =>
											(previewingCompId = previewingCompId === comp.compId ? null : comp.compId)}
									>
										{previewingCompId === comp.compId ? 'Hide Master Preview' : 'Preview Master'}
									</button>
								{/if}
								<button
									type="button"
									class="btn-primary"
									onclick={() => downloadOcmeHandoffJson(comp)}
								>
									Download OCME Handoff JSON
								</button>
								<button
									type="button"
									class="btn-ghost"
									onclick={() => void copyOcmeHandoffJson(comp)}
								>
									Copy JSON
								</button>
								{#if comp.plan}
									<a
										class="btn-link"
										href={showCompilerApi.showrunnerCsvUrl(
											comp.compId,
											plan.revision,
											comp.plan.digest
										)}
									>
										Showrunner CSV
									</a>
								{/if}
								<button
									type="button"
									class="btn-ghost"
									onclick={() => onNavigateStation?.('compiler')}
								>
									Edit in Show Compiler
								</button>
							</footer>
						</article>
					{/each}
				</div>
			</section>
		{/if}
	{:else if loading}
		<p class="empty" role="status">Loading broadcast wheels…</p>
	{:else if !plan || plan.comps.length === 0}
		<div class="empty">
			<h2>No masters to deliver yet</h2>
			<p>Create a master in <strong>Show Compiler</strong>, then check its delivery status here.</p>
			<button type="button" class="btn-primary" onclick={() => onNavigateStation?.('compiler')}>
				Open Show Compiler
			</button>
		</div>
	{:else}
		<section class="panel-grid" data-oaei-target="master-delivery-grid">
			<h2 class="sr-only">Broadcast Wheels and Delivery</h2>
			{#each plan.comps as comp (comp.compId)}
				{@const master = comp.broadcastMaster}
				{@const ready = Boolean(
					comp.matchesRender && master?.profileCurrent && comp.deliveryReadiness.ok
				)}
				{@const isMastered = Boolean(comp.matchesRender && master?.profileCurrent)}
				{@const pkg = deliveries[comp.compId]}
				{@const bcast = broadcastRecords[comp.compId]}
				<div
					class="delivery-card-slot"
					data-oaei-target="master-delivery-card"
					data-oaei-item-id={comp.compId}
				>
					<DeliveryPanel
						title={`${comp.compId} · ${comp.title || comp.name}`}
						status={bcast?.phase === 'published_to_broadcaster' ||
						bcast?.phase === 'ready_for_broadcast'
							? 'Broadcast live'
							: ready
								? 'Broadcast ready'
								: comp.matchesRender
									? 'Needs DID/master check'
									: 'Needs render'}
						statusTone={bcast?.phase === 'published_to_broadcaster' ||
						bcast?.phase === 'ready_for_broadcast' ||
						ready
							? 'ok'
							: bcast?.phase === 'failed'
								? 'danger'
								: comp.matchesRender
									? 'warn'
									: 'neutral'}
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
							...(bcast
								? [
										{
											label: 'Broadcaster',
											value: `${bcast.phase}${bcast.channelName ? ` · ${bcast.channelName}` : ''}`
										}
									]
								: []),
							...(pkg ? [{ label: 'Package version', value: pkg.version.slice(0, 16) }] : [])
						]}
						primaryLabel={!isMastered
							? 'Render in Show Compiler →'
							: busyCompId === comp.compId
								? 'Preparing…'
								: 'Prepare Local Delivery Package'}
						disabled={busyCompId === comp.compId}
						onPrimary={() => {
							if (!isMastered) {
								onNavigateStation?.('compiler');
								return;
							}
							void preparePackage(comp.compId, comp.plan?.digest);
						}}
					>
						{#if pkg}
							<div class="pkg-links">
								<div class="pkg-path-row">
									<input
										type="text"
										readonly
										value={pkg.masterPath}
										aria-label="Broadcast master path"
									/>
									<button
										type="button"
										class="btn-ghost"
										onclick={async () => {
											try {
												await navigator.clipboard.writeText(pkg.masterPath);
												statusMessage = `Copied master path for ${comp.compId}.`;
											} catch {
												statusMessage = 'Copy failed — select path manually.';
											}
										}}
									>
										Copy
									</button>
								</div>
								<div>
									<a href={pkg.playlistUrl}>Download CSV</a> ·
									<a href={pkg.cuesUrl}>Download Cue JSON</a>
								</div>
							</div>
						{:else if comp.plan}
							<div class="pkg-links">
								<a
									href={showCompilerApi.showrunnerCsvUrl(
										comp.compId,
										plan.revision,
										comp.plan.digest
									)}
								>
									Download Showrunner CSV
								</a>
							</div>
						{/if}
					</DeliveryPanel>
				</div>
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
		display: flex;
		flex-direction: column;
		flex: 1;
		min-height: 0;
		overflow: hidden;
	}
	.qc-preview-box {
		position: relative;
		border-radius: var(--radius-md);
		overflow: hidden;
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
		cursor: pointer;
	}
	.qc-preview-box video {
		display: block;
		width: 100%;
		max-height: 460px;
		object-fit: contain;
	}
	.pkg-path-row {
		display: flex;
		gap: var(--space-2);
		align-items: center;
	}
	.pkg-path-row input {
		flex: 1;
		min-width: 0;
	}
	.status-dismiss {
		border: 0;
		background: transparent;
		color: inherit;
		font-size: var(--text-base);
		line-height: 1;
		padding: 0 0.25rem;
		cursor: pointer;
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
	.delivery-card-slot {
		display: flex;
		min-width: 0;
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
	.empty h2 {
		font-size: var(--text-lg);
		font-weight: var(--weight-semibold);
		line-height: 1.3;
	}
	.empty p {
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		line-height: 1.55;
		margin: 0.6rem 0 1.2rem;
	}
	.empty {
		width: min(100% - 2rem, 34rem);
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
	.final-review-shell {
		flex: 1;
		overflow-y: auto;
		padding: 1rem;
		display: flex;
		flex-direction: column;
		gap: 0.9rem;
	}
	.audit-banner {
		padding: 0.75rem 1rem;
		border-radius: var(--radius-lg);
		border: 1px solid var(--color-border-subtle);
		font-size: var(--text-xs);
	}
	.audit-banner.ok {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok);
		color: var(--color-status-ok);
	}
	.audit-banner.warn {
		background: var(--color-status-warn-soft);
		border-color: var(--color-status-warn);
		color: var(--color-status-warn);
	}
	.audit-banner ul {
		margin: 0.45rem 0 0;
		padding-left: 1.2rem;
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
	}
	.review-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 460px), 1fr));
		gap: 0.9rem;
	}
	.review-card {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		padding: 1rem;
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
	}
	.review-card-head {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		gap: 0.75rem;
	}
	.review-card-head > div {
		min-width: 0;
		flex: 1;
	}
	.review-card-head h3 {
		margin: 0;
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
	}
	.review-sub {
		margin: 0.2rem 0 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		font-variant-numeric: tabular-nums;
	}
	.review-pill {
		flex-shrink: 0;
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		padding: 0.2rem 0.55rem;
		border-radius: var(--radius-full);
		background: var(--color-surface-inset);
		color: var(--color-text-secondary);
		border: 1px solid var(--color-border-subtle);
	}
	.review-pill.ok {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok);
		color: var(--color-status-ok);
	}
	.review-pill.warn {
		background: var(--color-status-warn-soft);
		border-color: var(--color-status-warn);
		color: var(--color-status-warn);
	}
	.custody-facts {
		margin: 0;
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 0.5rem;
		padding: 0.6rem 0.75rem;
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-border-subtle);
	}
	.custody-facts dt {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
	}
	.custody-facts dd {
		margin: 0.15rem 0 0;
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		color: var(--color-text-primary);
	}
	.hold-log {
		padding: 0.6rem 0.75rem;
		border-radius: var(--radius-md);
		background: var(--color-status-warn-soft);
		border: 1px solid var(--color-status-warn);
		font-size: var(--text-xs);
		display: flex;
		flex-direction: column;
		gap: 0.45rem;
	}
	.hold-log ul {
		margin: 0;
		padding-left: 1.1rem;
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
	}
	.hold-check {
		display: inline-flex;
		align-items: center;
		gap: 0.45rem;
		cursor: pointer;
		font-weight: var(--weight-medium);
	}
	.signoff-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.65rem;
	}
	.signoff-role {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}
	.signoff-role label {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
	}
	.signoff-role input,
	.signoff-role select,
	.signoff-notes {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		color: var(--color-text-primary);
		padding: 0.4rem 0.55rem;
		font-size: var(--text-xs);
		font-family: inherit;
	}
	.signoff-notes {
		resize: vertical;
		width: 100%;
		box-sizing: border-box;
	}
	.review-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.45rem;
		align-items: center;
	}
</style>
