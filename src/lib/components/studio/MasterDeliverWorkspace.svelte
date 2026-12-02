<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { onMount } from 'svelte';
	import DeliveryPanel from '$lib/components/shared/DeliveryPanel.svelte';
	import ShowrunnerWorkspace from './ShowrunnerWorkspace.svelte';
	import {
		formatDuration,
		showCompilerApi,
		type DeliveryPackageResult,
		type PlanStatusResponse
	} from '$lib/show-compiler/client';

	type MasterTab = 'wheels' | 'final-review' | 'splitsheets';

	interface Props {
		initialTab?: MasterTab;
		onNavigateStation?: (station: string, options?: { finalReview?: boolean; projectId?: string; tab?: string }) => void;
		embedded?: boolean;
	}

	let { initialTab = 'wheels', onNavigateStation, embedded = false }: Props = $props();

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
	<header class="master-topbar">
		<div class="tabs" role="tablist" aria-label="Master and Deliver sections">
			<button
				type="button"
				role="tab"
				aria-selected={activeTab === 'wheels'}
				class:active={activeTab === 'wheels'}
				onclick={() => (activeTab = 'wheels')}
			>
				Broadcast Wheels &amp; Delivery
			</button>
			<button
				type="button"
				role="tab"
				aria-selected={activeTab === 'final-review'}
				class:active={activeTab === 'final-review'}
				onclick={() => (activeTab = 'final-review')}
			>
				Final Review &amp; OCME Handoff
			</button>
			<button
				type="button"
				role="tab"
				aria-selected={activeTab === 'splitsheets'}
				class:active={activeTab === 'splitsheets'}
				onclick={() => (activeTab = 'splitsheets')}
			>
				Split Sheets &amp; DID Gate
			</button>
		</div>
		<div class="actions">
			<a
				class="btn-link"
				href="https://musicvideoshow.ai/showrunner/playlists/builder"
				target="_blank"
				rel="noreferrer"
			>
				Open Showrunner
			</a>
			<a
				class="btn-link"
				href="https://musicvideochannel.ai/admin"
				target="_blank"
				rel="noreferrer"
			>
				Open Broadcaster Admin
			</a>
			<button type="button" class="btn-ghost" onclick={() => void refresh()}>Refresh</button>
		</div>
	</header>

	{#if statusMessage}
		<p class="status-banner" role="status">{statusMessage}</p>
	{/if}

	{#if activeTab === 'splitsheets'}
		<div class="subview">
			<ShowrunnerWorkspace initialTab="splitsheets" {onNavigateStation} embedded={true} />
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
	.master-topbar {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.75rem;
		padding: 0.6rem 1rem;
		background: var(--color-surface-card);
		border-bottom: 1px solid var(--color-border-subtle);
		flex-wrap: wrap;
	}
	.tabs,
	.actions {
		display: flex;
		gap: 0.45rem;
		align-items: center;
		flex-wrap: wrap;
	}
	.tabs button.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}
	.status-banner {
		margin: 0;
		padding: 0.45rem 1rem;
		font-size: var(--text-xs);
		background: var(--color-surface-raised);
		border-bottom: 1px solid var(--color-border-subtle);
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
	button,
	.btn-link {
		cursor: pointer;
		border-radius: var(--radius-sm);
		padding: 0.35rem 0.7rem;
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
		text-decoration: none;
	}
	.btn-primary {
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		border-color: var(--color-accent-interactive);
	}
	.btn-ghost,
	.btn-link {
		background: transparent;
	}
</style>
