<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { DeliveryPanel, StationSubnav } from '$lib/components/shared';
	import ShowrunnerWorkspace from './ShowrunnerWorkspace.svelte';
	import './show-compiler/studio-controls.css';
	import {
		formatDuration,
		showCompilerApi,
		type DeliveryPackageResult,
		type PlanStatusResponse
	} from '$lib/show-compiler/client';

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

	async function refresh() {
		loading = true;
		statusMessage = '';
		try {
			const [planRes, wheelRes] = await Promise.all([
				showCompilerApi.fetchPlan(),
				fetch('/api/compilation/final-wheel/latest', { cache: 'no-store' })
					.then((r) => (r.ok ? r.json() : null))
					.catch(() => null)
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
			statusMessage = `Versioned broadcast package prepared for ${compId} (${res.data.version.slice(0, 12)}).`;
		} finally {
			busyCompId = null;
		}
	}

	onMount(() => {
		void refresh();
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
		onSelect={(id) => (activeTab = id as MasterTab)}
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
					primaryLabel={busyCompId === comp.compId ? 'Preparing…' : 'Prepare Delivery Package'}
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
</style>
