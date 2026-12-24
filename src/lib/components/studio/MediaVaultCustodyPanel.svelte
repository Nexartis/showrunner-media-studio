<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { SvelteSet, SvelteURLSearchParams } from 'svelte/reactivity';
	import { clearOperatorContext, publishOperatorContext } from '$lib/agent/telemetry';
	import { formatDuration } from '$lib/show-compiler/client';

	interface CustodyItem {
		key: string;
		localCatalogId: string | null;
		contentDid: string | null;
		title: string;
		creatorName: string;
		genre: string;
		kind: 'clip' | 'bumper';
		format: string;
		durationSeconds: number | null;
		uploadedAt: string | null;
		availability: string;
		reviewDecision: string | null;
		playableOnDisk: boolean;
		unplayableReason: string | null;
		custody: {
			status: string;
			inCloud: boolean;
			cloudBranded: boolean;
			hasContentDid: boolean;
			onDiskPlayable: boolean;
			needsCloudSync: boolean;
			needsOcmeRegistration: boolean;
		} | null;
		deepAnalyzed: boolean;
		hasTranscript: boolean;
		transcriptWordCount: number;
		explicitFlag: string | null;
		bpm: number | null;
		energyBand: string | null;
		oneLinePitch: string | null;
		moods: string[];
		themes: string[];
		primarySourceName: string;
		airingCount: number;
		neverAired: boolean;
		localPath: string | null;
		brandedPath: string | null;
	}

	interface CustodySummary {
		totalCatalog: number;
		playableOnDisk: number;
		offlineLocal: number;
		deepAnalyzed: number;
		withTranscript: number;
		inCloud: number;
		completeCustody: number;
		missingCloudProduction: number;
		missingLocalBackup: number;
		unregisteredLocal: number;
		bumpersTotal: number;
		bumpersMissingCloud: number;
	}

	interface SynologySnapshot {
		updatedAt: string | null;
		totalVideos: number;
		totalBytes: number;
		totalAudio: number;
		totalZips: number;
		totalBroadcasts: number;
		verifiedCount: number;
		releasedCount: number;
		releasedBytes: number;
		reviewQueueCount: number;
		groups: Array<{ name: string; files: number; bytes: number }>;
		coverage: Record<string, number>;
		holds: Record<string, number>;
		shares?: Array<{ name: string; files: number; bytes: number }>;
	}

	let initialLoading = $state(true);
	let refreshing = $state(false);
	let busyAction = $state<string | null>(null);
	let pullingDids = $state<string[]>([]);
	let selectedDids = $state<string[]>([]);
	let notice = $state<string | null>(null);
	let errorMsg = $state<string | null>(null);

	let activeQueue = $state<'all' | 'missing_cloud' | 'cloud_only' | 'needs_ocme' | 'offline' | 'synology'>('all');
	let searchQuery = $state('');
	let formatFilter = $state('all');
	let kindFilter = $state<'all' | 'clip' | 'bumper'>('all');
	let sortBy = $state<'uploaded_asc' | 'uploaded_desc' | 'creator' | 'title'>('uploaded_asc');
	let deepOnly = $state(false);
	let hideSourceLocations = $state(true);
	let displayLimit = $state(150);
	let pathsLoadedFromServer = $state(false);

	let summary = $state<CustodySummary | null>(null);
	let synology = $state<SynologySnapshot | null>(null);
	let items = $state<CustodyItem[]>([]);
	let totalFiltered = $state(0);
	let syncedAt = $state<string | null>(null);

	let fetchController: AbortController | null = null;
	let inventorySeq = 0;
	let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
	let noticeTimer: ReturnType<typeof setTimeout> | null = null;

	function showTransientNotice(msg: string) {
		notice = msg;
		if (noticeTimer) clearTimeout(noticeTimer);
		noticeTimer = setTimeout(() => {
			notice = null;
			noticeTimer = null;
		}, 6500);
	}

	function scheduleInventoryLoad() {
		if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
		searchDebounceTimer = setTimeout(() => {
			searchDebounceTimer = null;
			void loadInventory(false);
		}, 240);
	}

	function toggleSelectDid(did: string) {
		const set = new SvelteSet(selectedDids);
		if (set.has(did)) set.delete(did);
		else set.add(did);
		selectedDids = [...set];
	}

	function selectAllVisibleCloud() {
		const visible = items
			.filter((i) => i.custody?.status === 'cloud_only' && i.contentDid)
			.map((i) => i.contentDid!);
		selectedDids = visible;
	}

	function formatBytes(bytes: number): string {
		if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
		const tb = bytes / 1e12;
		if (tb >= 1) return `${tb.toFixed(2)} TB`;
		const gb = bytes / 1e9;
		if (gb >= 1) return `${gb.toFixed(1)} GB`;
		const mb = bytes / 1e6;
		return `${mb.toFixed(0)} MB`;
	}

	async function loadInventory(refresh = false): Promise<void> {
		fetchController?.abort();
		const controller = new AbortController();
		fetchController = controller;
		const seq = ++inventorySeq;
		if (summary === null) initialLoading = true;
		else refreshing = true;
		errorMsg = null;
		try {
			const qs = new SvelteURLSearchParams();
			if (refresh) qs.set('refresh', '1');
			if (!hideSourceLocations) qs.set('revealSourceLocations', '1');
			if (searchQuery.trim()) qs.set('q', searchQuery.trim());
			if (activeQueue !== 'all' && activeQueue !== 'synology') qs.set('queue', activeQueue);
			if (formatFilter !== 'all') qs.set('format', formatFilter);
			if (kindFilter !== 'all') qs.set('kind', kindFilter);
			if (deepOnly) qs.set('deepOnly', '1');
			qs.set('sort', sortBy);
			qs.set('limit', String(displayLimit));

			const res = await fetch(`/api/local/storage/custody-inventory?${qs.toString()}`, {
				cache: 'no-store',
				signal: controller.signal
			});
			const data = await res.json();
			if (seq !== inventorySeq) return;
			if (!res.ok || !data.ok) {
				errorMsg = data.message || data.error || 'Failed to load custody inventory';
				return;
			}
			summary = data.summary ?? null;
			synology = data.synologySnapshot ?? null;
			items = data.items ?? [];
			totalFiltered = data.totalFiltered ?? items.length;
			syncedAt = data.syncedAt ?? null;
			pathsLoadedFromServer = !hideSourceLocations;
			publishOperatorContext({
				station: 'inbox',
				subTab: 'vault',
				filter: activeQueue,
				search: searchQuery.trim() || null
			});
		} catch (err) {
			if ((err as { name?: string })?.name === 'AbortError') return;
			if (seq === inventorySeq) {
				errorMsg = err instanceof Error ? err.message : 'Network error loading Media Vault';
			}
		} finally {
			if (seq === inventorySeq) {
				initialLoading = false;
				refreshing = false;
			}
		}
	}

	async function runVaultAction(
		action: 'sync_catalog' | 'deep_analyze_historical' | 'pull_to_local',
		extra: Record<string, unknown> = {}
	): Promise<void> {
		const isPull = action === 'pull_to_local';
		const pullList = Array.isArray(extra.contentDids) ? (extra.contentDids as string[]) : [];
		if (isPull) {
			pullingDids = [...new Set([...pullingDids, ...pullList])];
		} else {
			busyAction = action;
		}
		errorMsg = null;
		try {
			const res = await fetch('/api/local/storage/custody-inventory', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action, ...extra })
			});
			const data = await res.json();
			if (!res.ok || !data.ok) {
				errorMsg = data.message || data.error || `Action ${action} failed`;
				return;
			}
			if (action === 'sync_catalog') {
				showTransientNotice(
					`Catalog synced (${data.totals?.playableOnDisk ?? 0} playable, ${data.totals?.deepAnalyzed ?? 0} deep-analyzed).`
				);
			} else if (action === 'deep_analyze_historical') {
				showTransientNotice(
					`Historical AI MVS deep analysis complete: ${data.succeededCount ?? 0}/${data.processedCount ?? 0} processed (${data.remainingCount ?? 0} remaining).`
				);
			} else if (action === 'pull_to_local') {
				showTransientNotice(
					`Queued ${data.added ?? 0} cloud asset(s) for local backup (${data.skipped ?? 0} already queued).`
				);
				selectedDids = selectedDids.filter((d) => !pullList.includes(d));
				window.dispatchEvent(new CustomEvent('studio:downloads-queued'));
			}
			await loadInventory(false);
		} catch (err) {
			errorMsg = err instanceof Error ? err.message : 'Vault action failed';
		} finally {
			if (isPull) {
				pullingDids = pullingDids.filter((d) => !pullList.includes(d));
			} else {
				busyAction = null;
			}
		}
	}

	function custodyLabel(status: string | undefined): string {
		if (status === 'complete') return 'Cloud + Local';
		if (status === 'cloud_only') return 'Cloud Only';
		if (status === 'missing_cloud_backup') return 'Needs Cloud Copy';
		if (status === 'local_only_needs_ocme') return 'Needs OCME + Cloud';
		if (status === 'offline') return 'Offline Local';
		return status || 'Unknown';
	}

	onMount(() => {
		window.dispatchEvent(new CustomEvent('agent-os:station-ready', { detail: { station: 'inbox' } }));
		void loadInventory(false);
		const handleUiCommand = (ev: Event) => {
			const detail = (ev as CustomEvent<{ type?: string; payload?: Record<string, unknown> }>).detail;
			if (!detail?.type) return;
			if (detail.type === 'refresh_station') {
				const st = detail.payload?.station;
				if (!st || st === 'inbox') void loadInventory(false);
			}
		};
		window.addEventListener('agent-os:ui-command', handleUiCommand);
		return () => {
			fetchController?.abort();
			if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
			if (noticeTimer) clearTimeout(noticeTimer);
			window.removeEventListener('agent-os:ui-command', handleUiCommand);
			window.dispatchEvent(
				new CustomEvent('agent-os:station-unmounted', { detail: { station: 'inbox' } })
			);
			clearOperatorContext();
		};
	});
</script>

<div class="vault-root" data-oaei-target="inbox-media-vault">
	<header class="vault-header">
		<div>
			<h2>Metadata-First Media Vault &amp; 3-Tier Custody</h2>
			<p class="subtitle">
				Organize your entire catalog by metadata with source locations hidden by default. Track Cloud Master, Synology Backup, and OCME registration in one place.
			</p>
		</div>
		<div class="header-actions">
			<label class="toggle-chip">
				<input
					type="checkbox"
					bind:checked={hideSourceLocations}
					onchange={() => {
						if (!hideSourceLocations && !pathsLoadedFromServer) {
							void loadInventory(false);
						}
					}}
				/>
				<span>Hide source locations</span>
			</label>
			<button
				type="button"
				class="btn-ghost"
				disabled={busyAction !== null}
				onclick={() => void runVaultAction('sync_catalog')}
			>
				{busyAction === 'sync_catalog' ? 'Syncing…' : 'Refresh Custody'}
			</button>
			<button
				type="button"
				class="btn-accent"
				disabled={busyAction !== null}
				onclick={() => void runVaultAction('deep_analyze_historical', { limit: 10, sourceFilter: 'musicvideoshow.ai' })}
			>
				{busyAction === 'deep_analyze_historical'
					? 'Analyzing Historical AI MVS…'
					: 'Deep-Analyze Historical AI MVS (Oldest → Newest)'}
			</button>
		</div>
	</header>

	{#if notice}
		<div class="banner ok" role="status">{notice}</div>
	{/if}
	{#if errorMsg}
		<div class="banner danger" role="alert">{errorMsg}</div>
	{/if}

	<section class="kpi-grid" aria-label="Custody overview">
		<div class="kpi-card">
			<span class="kpi-label">Unified Catalog</span>
			<strong class="kpi-val">{summary?.totalCatalog ?? 0}</strong>
			<span class="kpi-sub">{summary?.playableOnDisk ?? 0} playable on disk</span>
		</div>
		<div class="kpi-card ok">
			<span class="kpi-label">Deep Analyzed</span>
			<strong class="kpi-val">{summary?.deepAnalyzed ?? 0}</strong>
			<span class="kpi-sub">{summary?.withTranscript ?? 0} Whisper transcripts</span>
		</div>
		<div class="kpi-card warn">
			<span class="kpi-label">Missing Cloud Backup</span>
			<strong class="kpi-val">{summary?.missingCloudProduction ?? 0}</strong>
			<span class="kpi-sub">{summary?.bumpersMissingCloud ?? 0}/{summary?.bumpersTotal ?? 0} bumpers</span>
		</div>
		<div class="kpi-card info">
			<span class="kpi-label">Cloud Only (No Local)</span>
			<strong class="kpi-val">{summary?.missingLocalBackup ?? 0}</strong>
			<span class="kpi-sub">{summary?.completeCustody ?? 0} complete 3-tier</span>
		</div>
		<div class="kpi-card">
			<span class="kpi-label">Synology Archive</span>
			<strong class="kpi-val">{synology ? synology.totalVideos.toLocaleString() : '—'}</strong>
			<span class="kpi-sub">
				{synology ? `${formatBytes(synology.totalBytes)} · ${synology.coverage['No size match in scan']?.toLocaleString() ?? 0} OCME pending` : 'Snapshot unavailable'}
			</span>
		</div>
	</section>

	<div class="queue-bar">
		<div class="queue-tabs">
			<button
				type="button"
				class="tab-pill"
				class:active={activeQueue === 'all'}
				onclick={() => {
					activeQueue = 'all';
					void loadInventory(false);
				}}
			>
				All Metadata ({summary?.totalCatalog ?? 0})
			</button>
			<button
				type="button"
				class="tab-pill"
				class:active={activeQueue === 'missing_cloud'}
				onclick={() => {
					activeQueue = 'missing_cloud';
					void loadInventory(false);
				}}
			>
				Needs Cloud Sync ({summary?.missingCloudProduction ?? 0})
			</button>
			<button
				type="button"
				class="tab-pill"
				class:active={activeQueue === 'cloud_only'}
				onclick={() => {
					activeQueue = 'cloud_only';
					void loadInventory(false);
				}}
			>
				Cloud Only ({summary?.missingLocalBackup ?? 0})
			</button>
			<button
				type="button"
				class="tab-pill"
				class:active={activeQueue === 'needs_ocme'}
				onclick={() => {
					activeQueue = 'needs_ocme';
					void loadInventory(false);
				}}
			>
				Needs OCME DID ({summary?.unregisteredLocal ?? 0})
			</button>
			<button
				type="button"
				class="tab-pill"
				class:active={activeQueue === 'offline'}
				onclick={() => {
					activeQueue = 'offline';
					void loadInventory(false);
				}}
			>
				Offline Local ({summary?.offlineLocal ?? 0})
			</button>
			<button
				type="button"
				class="tab-pill"
				class:active={activeQueue === 'synology'}
				onclick={() => (activeQueue = 'synology')}
			>
				Synology Groups &amp; OCME Cleanup
			</button>
		</div>

		{#if activeQueue !== 'synology'}
			<div class="filter-controls">
				<input
					type="search"
					class="input-text"
					aria-label="Search vault metadata"
					placeholder="Search title, creator, theme, lyrics…"
					bind:value={searchQuery}
					oninput={scheduleInventoryLoad}
					onkeydown={(e) => e.key === 'Enter' && void loadInventory(false)}
				/>
				<select
					class="input-select"
					aria-label="Filter by asset kind"
					bind:value={kindFilter}
					onchange={() => {
						displayLimit = 150;
						void loadInventory(false);
					}}
				>
					<option value="all">Clips &amp; Bumpers</option>
					<option value="clip">Videos / Films</option>
					<option value="bumper">Bumpers</option>
				</select>
				<select
					class="input-select"
					aria-label="Filter by format"
					bind:value={formatFilter}
					onchange={() => {
						displayLimit = 150;
						void loadInventory(false);
					}}
				>
					<option value="all">All Formats</option>
					<option value="music_video">Music Video</option>
					<option value="short_film">Short Film</option>
					<option value="bumper">Bumper</option>
					<option value="documentary">Documentary</option>
					<option value="trailer">Trailer</option>
				</select>
				<select
					class="input-select"
					aria-label="Sort vault assets"
					bind:value={sortBy}
					onchange={() => void loadInventory(false)}
				>
					<option value="uploaded_asc">Historical (Oldest → Newest)</option>
					<option value="uploaded_desc">Newest → Oldest</option>
					<option value="creator">Creator A–Z</option>
					<option value="title">Title A–Z</option>
				</select>
				<label class="toggle-chip">
					<input
						type="checkbox"
						bind:checked={deepOnly}
						onchange={() => void loadInventory(false)}
					/>
					<span>Deep only</span>
				</label>
				{#if activeQueue === 'cloud_only' && items.length > 0}
					<button type="button" class="btn-mini" onclick={selectAllVisibleCloud}>
						Select visible
					</button>
					{#if selectedDids.length > 0}
						<button
							type="button"
							class="btn-accent"
							disabled={pullingDids.length > 0}
							onclick={() => void runVaultAction('pull_to_local', { contentDids: selectedDids })}
						>
							Pull Selected ({selectedDids.length}) to Local
						</button>
					{/if}
				{/if}
			</div>
		{/if}
	</div>

	<div class="vault-body">
		{#if activeQueue === 'synology'}
			{#if !synology}
				<div class="empty-msg">Synology OCME inventory snapshot is not available on this host.</div>
			{:else}
				<div class="synology-grid">
					<section class="card-panel">
						<h3>Content Groups by Metadata (Source Shares Hidden)</h3>
						<p class="panel-note">
							{synology.totalVideos.toLocaleString()} videos ({formatBytes(synology.totalBytes)}) · {synology.totalAudio.toLocaleString()} audio · {synology.releasedCount.toLocaleString()} verified duplicates already cleaned ({formatBytes(synology.releasedBytes)} freed).
						</p>
						<div class="group-list">
							{#each synology.groups as grp (grp.name)}
								<div class="group-row">
									<span class="group-name">{grp.name}</span>
									<span class="badge mono">{grp.files.toLocaleString()} files</span>
									<span class="badge info mono">{formatBytes(grp.bytes)}</span>
								</div>
							{/each}
						</div>
					</section>

					<section class="card-panel">
						<h3>OCME Registration &amp; Verification Matrix</h3>
						<div class="group-list">
							{#each Object.entries(synology.coverage) as [label, count] (label)}
								<div class="group-row">
									<span class="group-name">{label}</span>
									<span
										class="badge mono"
										class:ok={label.includes('SHA-256')}
										class:warn={label.includes('No size match')}
									>
										{count.toLocaleString()}
									</span>
								</div>
							{/each}
						</div>

						<h3 class="mt">Operator Review Holds ({synology.reviewQueueCount})</h3>
						<div class="group-list">
							{#each Object.entries(synology.holds) as [reason, count] (reason)}
								<div class="group-row">
									<span class="group-name">{reason}</span>
									<span class="badge warn mono">{count}</span>
								</div>
							{/each}
						</div>

						{#if !hideSourceLocations && synology.shares}
							<h3 class="mt">Raw NAS Shares (Engineer View)</h3>
							<div class="group-list">
								{#each synology.shares as sh (sh.name)}
									<div class="group-row">
										<span class="group-name mono">{sh.name}</span>
										<span class="badge mono">{sh.files.toLocaleString()}</span>
										<span class="badge mono">{formatBytes(sh.bytes)}</span>
									</div>
								{/each}
							</div>
						{/if}
					</section>
				</div>
			{/if}
		{:else if initialLoading}
			<div class="empty-msg">Loading metadata-first Media Vault…</div>
		{:else if items.length === 0}
			<div class="empty-msg">No items match the selected custody queue and metadata filters.</div>
		{:else}
			<div class="result-meta">
				Showing {items.length} of {totalFiltered} asset(s)
				{#if refreshing}· Updating…{/if}
				{#if syncedAt}· Synced {new Date(syncedAt).toLocaleTimeString()}{/if}
			</div>
			<div class="asset-list">
				{#each items as item (item.key)}
					<article class="asset-row" data-oaei-item-id={item.localCatalogId ?? item.key}>
						{#if activeQueue === 'cloud_only' && item.contentDid}
							<input
								type="checkbox"
								aria-label={`Select ${item.title}`}
								checked={selectedDids.includes(item.contentDid)}
								onchange={() => item.contentDid && toggleSelectDid(item.contentDid)}
							/>
						{/if}
						<div class="asset-main">
							<div class="asset-top">
								<strong>{item.title}</strong>
								<span class="badge">{item.format.replace(/_/gu, ' ')}</span>
								<span class="badge mono">{formatDuration(item.durationSeconds)}</span>
								{#if item.uploadedAt}
									<span class="badge mono">{item.uploadedAt.slice(0, 10)}</span>
								{/if}
							</div>
							<div class="asset-sub">
								<span>{item.creatorName}</span>
								<span class="muted">· {item.primarySourceName}</span>
								{#if item.bpm}
									<span class="muted">· {Math.round(item.bpm)} BPM</span>
								{/if}
								{#if item.energyBand}
									<span class="muted">· {item.energyBand}</span>
								{/if}
								{#if item.airingCount > 0}
									<span class="muted">· Aired {item.airingCount}×</span>
								{:else}
									<span class="muted">· Never aired</span>
								{/if}
							</div>
							{#if item.oneLinePitch}
								<p class="pitch">{item.oneLinePitch}</p>
							{/if}
							<div class="badge-row">
								<span
									class="badge"
									class:ok={item.custody?.status === 'complete'}
									class:info={item.custody?.status === 'cloud_only'}
									class:warn={item.custody?.status === 'missing_cloud_backup' ||
										item.custody?.status === 'local_only_needs_ocme' ||
										item.custody?.status === 'offline'}
								>
									{custodyLabel(item.custody?.status)}
								</span>
								{#if item.deepAnalyzed}
									<span class="badge ok">Deep Analyzed</span>
								{:else}
									<span class="badge">Pending Deep Scan</span>
								{/if}
								{#if item.hasTranscript}
									<span class="badge info">Whisper ({item.transcriptWordCount}w)</span>
								{/if}
								{#if item.explicitFlag}
									<span class="badge">{item.explicitFlag}</span>
								{/if}
								{#if !hideSourceLocations && (item.brandedPath || item.localPath)}
									<span class="path-text">{item.brandedPath || item.localPath}</span>
								{/if}
							</div>
						</div>
						<div class="asset-actions">
							{#if item.custody?.status === 'cloud_only' && item.contentDid}
								<button
									type="button"
									class="btn-mini"
									disabled={pullingDids.includes(item.contentDid)}
									onclick={() => void runVaultAction('pull_to_local', { contentDids: [item.contentDid] })}
								>
									{pullingDids.includes(item.contentDid) ? 'Queuing…' : 'Pull Local Backup'}
								</button>
							{/if}
						</div>
					</article>
				{/each}
			</div>
			{#if items.length < totalFiltered}
				<button
					type="button"
					class="btn-ghost"
					disabled={refreshing}
					onclick={() => {
						displayLimit += 150;
						void loadInventory(false);
					}}
				>
					Load more ({totalFiltered - items.length} remaining)
				</button>
			{/if}
		{/if}
	</div>
</div>

<style>
	.vault-root {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		padding: var(--space-4);
		gap: var(--space-3);
		overflow: hidden;
	}

	.vault-header {
		display: flex;
		justify-content: space-between;
		align-items: center;
		flex-wrap: wrap;
		gap: var(--space-3);
	}

	.vault-header h2 {
		margin: 0;
		font-size: var(--text-lg);
		font-weight: var(--weight-semibold);
	}

	.subtitle {
		margin: var(--space-1) 0 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}

	.header-actions {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.banner {
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		border: 1px solid var(--color-border-subtle);
	}

	.banner.ok {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok-border);
		color: var(--color-status-ok);
	}

	.banner.danger {
		background: var(--color-status-danger-soft);
		border-color: var(--color-status-danger-border);
		color: var(--color-status-danger);
	}

	.kpi-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
		gap: var(--space-2);
	}

	.kpi-card {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		padding: var(--space-3);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
	}

	.kpi-card.ok {
		border-color: var(--color-status-ok-border);
	}

	.kpi-card.warn {
		border-color: var(--color-status-warn-border);
	}

	.kpi-card.info {
		border-color: var(--color-accent-interactive-border);
	}

	.kpi-label {
		font-size: var(--text-caption);
		color: var(--color-text-muted);
	}

	.kpi-val {
		font-size: var(--text-xl);
		font-family: var(--font-mono);
	}

	.kpi-sub {
		font-size: var(--text-2xs);
		color: var(--color-text-faint);
	}

	.queue-bar {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.queue-tabs,
	.filter-controls {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.tab-pill {
		padding: var(--space-1) var(--space-3);
		border-radius: var(--radius-full);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		cursor: pointer;
	}

	.tab-pill.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		font-weight: var(--weight-semibold);
	}

	.input-text,
	.input-select {
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		padding: var(--space-1) var(--space-2);
		font-size: var(--text-xs);
	}

	.vault-body {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.result-meta {
		font-size: var(--text-caption);
		color: var(--color-text-faint);
	}

	.asset-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.asset-row {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		gap: var(--space-3);
		padding: var(--space-3);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
	}

	.asset-main {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		flex: 1;
		min-width: 0;
	}

	.asset-top,
	.asset-sub,
	.badge-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.asset-sub {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.muted {
		color: var(--color-text-muted);
	}

	.pitch {
		margin: 0;
		font-size: var(--text-caption);
		color: var(--color-text-muted);
	}

	.path-text {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		color: var(--color-text-faint);
		word-break: break-all;
	}

	.synology-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(340px, 1fr));
		gap: var(--space-3);
	}

	.card-panel {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		padding: var(--space-4);
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.card-panel h3 {
		margin: 0;
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
	}

	.mt {
		margin-top: var(--space-3);
	}

	.panel-note {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}

	.group-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.group-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2);
		background: var(--color-surface-inset);
		border-radius: var(--radius-sm);
		font-size: var(--text-xs);
	}

	.group-name {
		flex: 1;
	}

	.mono {
		font-family: var(--font-mono);
	}

	.badge {
		padding: 0 var(--space-2);
		border-radius: var(--radius-full);
		font-size: var(--text-2xs);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-muted);
	}

	.badge.ok {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok-border);
		color: var(--color-status-ok);
	}

	.badge.info {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}

	.badge.warn {
		background: var(--color-status-warn-soft);
		border-color: var(--color-status-warn-border);
		color: var(--color-status-warn);
	}

	.toggle-chip {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-1) var(--space-2);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		cursor: pointer;
	}

	.btn-accent,
	.btn-ghost,
	.btn-mini {
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		cursor: pointer;
		padding: var(--space-1) var(--space-3);
		border: 1px solid var(--color-border-subtle);
	}

	.btn-accent {
		background: var(--color-surface-tint-violet);
		color: var(--color-brand-accent);
		border-color: var(--color-border-tint-violet);
	}

	.btn-ghost,
	.btn-mini {
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
	}

	.btn-mini {
		padding: var(--space-1) var(--space-2);
		font-size: var(--text-caption);
	}

	button:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.empty-msg {
		padding: var(--space-6);
		text-align: center;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}
</style>
