<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { tick } from 'svelte';
	import {
		coverageSummary,
		emptyCatalogMessage,
		envBadgeLabel,
		failureChip,
		filterShowrunners,
		hasSiteStep,
		isMembershipDenial,
		membershipChip,
		PICKER_COPY,
		provenanceChip,
		readySites,
		siteLabelFor,
		siteToken,
		sortShowrunners,
		sortSitesDomainFirst,
		type ProvenanceChip
	} from './environment';
	import { openModal } from './modal';
	import type {
		CatalogFailure,
		CatalogSuccess,
		SelectFailure,
		SelectResponse,
		SelectedStudioEnv,
		SelectionView,
		ShowrunnerRow,
		ShowrunnerSite,
		SiteAddressState
	} from './types';

	interface Props {
		open: boolean;
		studioEnv: SelectedStudioEnv;
		authenticated: boolean;
		preselectedDid?: string | null;
		onClose: () => void;
		onSelected: (selection: SelectionView) => void;
		onSwitchEnvironment: () => void;
		onSignedOut: () => void;
	}

	let {
		open,
		studioEnv,
		authenticated,
		preselectedDid = null,
		onClose,
		onSelected,
		onSwitchEnvironment,
		onSignedOut
	}: Props = $props();

	const envLabel = $derived(envBadgeLabel(studioEnv === 'local' ? 'dev' : studioEnv));
	const isLocal = $derived(studioEnv === 'local');

	let catalog = $state<CatalogSuccess | null>(null);
	let loading = $state(false);
	let loadError = $state<CatalogFailure | null>(null);
	let query = $state('');
	let step = $state<'showrunner' | 'site'>('showrunner');
	let selectedDid = $state<string | null>(null);
	let siteSlug = $state<string | null>(null);
	let probeState = $state<'idle' | 'checking' | 'resolved' | 'failed'>('idle');
	let checkedChip = $state<ProvenanceChip | null>(null);
	let checkingSiteLabel = $state('');
	let retryTarget = $state<{ did: string; siteSlug: string | null } | null>(null);
	let rowListEl = $state<HTMLFieldSetElement | null>(null);
	let siteListEl = $state<HTMLFieldSetElement | null>(null);
	let requestSeq = 0;

	const probing = $derived(probeState === 'checking');
	const ordered = $derived(sortShowrunners(catalog?.showrunners ?? []));
	const filtered = $derived(filterShowrunners(ordered, query));
	const currentRow = $derived(
		selectedDid ? (ordered.find((row) => row.did === selectedDid) ?? null) : null
	);
	const currentSites = $derived(currentRow ? sortSitesDomainFirst(currentRow.sites) : []);

	const coverageText = $derived.by(() => {
		if (loading) return 'Reading the Showrunner catalog…';
		if (loadError) return 'Coverage unavailable — the catalog could not be read.';
		if (!catalog) return PICKER_COPY.coverageUnavailable;
		return coverageSummary(catalog.note, catalog.coverage, catalog.total, filtered.length);
	});

	function text(value: unknown): string {
		return typeof value === 'string' ? value : '';
	}

	function addressState(value: unknown): SiteAddressState {
		if (value === 'ready' || value === 'missing' || value === 'invalid') return value;
		return 'missing';
	}

	/** Archived sites never appear in the picker, even if a directory leaks one. */
	function normalizeSite(raw: unknown): ShowrunnerSite | null {
		if (!raw || typeof raw !== 'object') return null;
		const record = raw as Record<string, unknown>;
		if (record.status === 'archived') return null;
		return {
			siteDid: text(record.siteDid),
			siteSlug: text(record.siteSlug),
			name: text(record.name),
			domain: text(record.domain),
			siteOrigin: text(record.siteOrigin),
			addressState: addressState(record.addressState)
		};
	}

	/**
	 * The server contract is authoritative. A row that arrives without the new
	 * directory fields is rendered as addressless (honest: no public address),
	 * never as selectable and never probed.
	 */
	function normalizeRow(raw: unknown): ShowrunnerRow {
		const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
		const sites = Array.isArray(record.sites)
			? record.sites.map(normalizeSite).filter((site): site is ShowrunnerSite => site !== null)
			: [];
		const addressable = record.addressable === true || sites.some((site) => site.addressState === 'ready');
		const provenance = record.provenance === 'selectable' && addressable ? 'selectable' : 'listed';
		return {
			did: text(record.did),
			slug: text(record.slug),
			name: text(record.name) || text(record.slug),
			description: text(record.description),
			logoUrl: typeof record.logoUrl === 'string' ? record.logoUrl : null,
			sites,
			addressable,
			provenance
		};
	}

	async function load(): Promise<void> {
		const seq = ++requestSeq;
		loading = true;
		loadError = null;
		try {
			const response = await fetch('/api/showrunners', { headers: { accept: 'application/json' } });
			const body = (await response.json()) as CatalogSuccess | CatalogFailure;
			if (seq !== requestSeq) return;
			if (!response.ok || body.ok !== true) {
				const failure = body as CatalogFailure;
				loadError = {
					ok: false,
					error: failure.error ?? 'catalog_error',
					message: failure.message ?? 'The Showrunner catalog could not be read.',
					status: response.status
				};
				catalog = null;
				return;
			}
			const rows = Array.isArray(body.showrunners) ? body.showrunners.map(normalizeRow) : [];
			catalog = {
				ok: true,
				source: body.source ?? 'live',
				env: body.env ?? null,
				showrunners: rows,
				total: typeof body.total === 'number' ? body.total : rows.length,
				coverage: body.coverage ?? { total: rows.length, addressable: 0, listed: rows.length },
				note: body.note ?? 'The active Showrunner directory was read.',
				catalogSource: body.catalogSource
			};
		} catch {
			if (seq === requestSeq) {
				loadError = {
					ok: false,
					error: 'catalog_unreachable',
					message: 'The Showrunner catalog could not be reached.'
				};
				catalog = null;
			}
		} finally {
			if (seq === requestSeq) loading = false;
		}
	}

	$effect(() => {
		if (!open) return;
		step = 'showrunner';
		selectedDid = null;
		siteSlug = null;
		query = '';
		resetProbe();
		void load();
	});

	$effect(() => {
		if (!open) return;
		if (step === 'site') void focusFirstSite();
	});

	function resetProbe(): void {
		probeState = 'idle';
		checkedChip = null;
		checkingSiteLabel = '';
		retryTarget = null;
	}

	function chooseShowrunner(row: ShowrunnerRow): void {
		if (probing || !provenanceChip(row).selectable) return;
		selectedDid = row.did;
		resetProbe();
		const ready = readySites(row);
		if (ready.length === 1) {
			siteSlug = ready[0].siteSlug;
			void runSelect(row, ready[0]);
			return;
		}
		if (ready.length > 1) {
			siteSlug = null;
			step = 'site';
			return;
		}
		// A selectable row with no ready site is inconsistent; report it honestly.
		applyFailure('site_address_missing');
	}

	function chooseSite(site: ShowrunnerSite): void {
		const row = currentRow;
		if (!row || probing || site.addressState !== 'ready') return;
		siteSlug = site.siteSlug;
		void runSelect(row, site);
	}

	function siteFor(row: ShowrunnerRow, slug: string | null): ShowrunnerSite | undefined {
		const ready = readySites(row);
		if (slug) {
			const match = row.sites.find((site) => site.siteSlug === slug);
			if (match) return match;
		}
		return ready[0];
	}

	function applyFailure(probeClass: string): void {
		probeState = 'failed';
		if (isMembershipDenial(probeClass)) {
			checkedChip = { label: PICKER_COPY.notMember, tone: 'danger', selectable: false, rawClass: probeClass };
			retryTarget = null;
			return;
		}
		checkedChip = failureChip(probeClass);
		retryTarget = selectedDid
			? { did: selectedDid, siteSlug: siteSlug ?? null }
			: null;
	}

	async function runSelect(row: ShowrunnerRow, site: ShowrunnerSite): Promise<void> {
		probeState = 'checking';
		checkedChip = null;
		retryTarget = null;
		checkingSiteLabel = siteLabelFor(row, site);
		try {
			const response = await fetch('/api/showrunner/select', {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				body: JSON.stringify({ did: row.did, ...(site.siteSlug ? { siteSlug: site.siteSlug } : {}) })
			});
			const body = (await response.json()) as SelectResponse;
			if (!response.ok || body.ok !== true) {
				const failure = body as SelectFailure;
				applyFailure(failure.probe_class ?? failure.error ?? 'probe_error');
				return;
			}
			const chip = membershipChip(body.binding);
			checkedChip = chip;
			probeState = 'resolved';
			checkingSiteLabel = '';
			const resolvedSite = row.sites.find((entry) => entry.siteSlug === body.site.siteSlug) ?? site;
			if (chip.selectable) {
				onSelected({
					did: row.did,
					slug: row.slug,
					name: row.name,
					siteSlug: body.site.siteSlug,
					siteLabel: hasSiteStep(row) ? siteLabelFor(row, resolvedSite) : null
				});
			}
		} catch {
			applyFailure('probe_error');
		}
	}

	function retry(): void {
		if (probing || !retryTarget) return;
		const row = ordered.find((candidate) => candidate.did === retryTarget?.did);
		if (!row) return;
		const site = siteFor(row, retryTarget.siteSlug);
		if (!site) return;
		void runSelect(row, site);
	}

	function back(): void {
		if (probing) return;
		step = 'showrunner';
		selectedDid = null;
		siteSlug = null;
		resetProbe();
		void focusFirstRow();
	}

	async function focusFirstRow(): Promise<void> {
		await tick();
		rowListEl?.querySelector<HTMLInputElement>('input[type="radio"]')?.focus();
	}

	async function focusFirstSite(): Promise<void> {
		await tick();
		siteListEl?.querySelector<HTMLInputElement>('input[type="radio"]')?.focus();
	}

	function rowChip(row: ShowrunnerRow): ProvenanceChip {
		if (selectedDid === row.did && checkedChip) return checkedChip;
		return provenanceChip(row);
	}

	function siteChip(site: ShowrunnerSite): ProvenanceChip | null {
		if (siteSlug === site.siteSlug && checkedChip) return checkedChip;
		return null;
	}

	function isRetryShowrunner(did: string): boolean {
		return retryTarget?.did === did;
	}

	function isRetrySite(did: string, slug: string): boolean {
		return retryTarget?.did === did && retryTarget.siteSlug === slug;
	}

	function onDialogClose(): void {
		if (open) onClose();
	}

	function reasonId(prefix: string, value: string): string {
		return `${prefix}-${value.replace(/[^a-zA-Z0-9_-]/gu, '-')}`;
	}
</script>

<dialog
	class="picker-dialog"
	data-testid="showrunner-picker"
	use:openModal={open}
	aria-labelledby="showrunner-picker-title"
	aria-describedby="showrunner-picker-coverage"
	onclose={onDialogClose}
	onclick={(event) => {
		if (event.target === event.currentTarget) onClose();
	}}
>
	<div class="picker-body">
		<header class="picker-head">
			<div>
				<p class="eyebrow">{PICKER_COPY.eyebrow}</p>
				<h2 id="showrunner-picker-title">{PICKER_COPY.title}</h2>
			</div>
			<span class="env-tag">{envLabel}</span>
		</header>

		{#if isLocal}
			<p class="local-note" role="status">
				The local sidecar runs a preview catalog with no remote selection. Local projects stay on
				this machine.
			</p>
		{/if}

		{#if loading}
			<p class="state" role="status">Reading the Showrunner catalog…</p>
		{/if}

		{#if loadError}
			<div class="state error" role="alert" data-testid="catalog-error">
				<p>{loadError.message}</p>
				<p class="class-line">Class: {loadError.error}</p>
				<button type="button" class="btn-secondary" onclick={() => void load()}>Retry</button>
			</div>
		{/if}

		{#if catalog}
			{#if catalog.showrunners.length === 0}
				<div class="state empty" data-testid="picker-empty">
					<p>{emptyCatalogMessage(
							catalog.catalogSource ?? (catalog.source === 'preview' ? 'local_preview' : 'gateway')
						)}</p>
					<div class="empty-actions">
						<button type="button" class="btn-secondary" onclick={() => void load()}>Retry</button>
						{#if !isLocal}
							<button type="button" class="btn-secondary" onclick={onSwitchEnvironment}>
								Switch environment
							</button>
						{/if}
						{#if authenticated && !isLocal}
							<button type="button" class="btn-secondary" onclick={onSignedOut}>Sign out</button>
						{/if}
					</div>
				</div>
			{:else if step === 'showrunner'}
				<div class="toolbar">
					<label class="search">
						<span class="sr-only">{PICKER_COPY.searchLabel}</span>
						<input
							type="search"
							placeholder={PICKER_COPY.searchPlaceholder}
							bind:value={query}
							data-testid="picker-search"
						/>
					</label>
					<span class="count" data-testid="picker-count"
						>Showing {filtered.length} of {catalog.total}</span
					>
				</div>

				{#if filtered.length === 0}
					<p class="state" role="status">No Showrunner matches that search.</p>
				{:else}
					<fieldset class="rows" bind:this={rowListEl}>
						<legend class="sr-only">Showrunner catalog</legend>
						{#each filtered as row (row.did)}
							{@const chip = rowChip(row)}
							{@const selectable = provenanceChip(row).selectable}
							{@const blockedReasonId = reasonId('showrunner-reason', row.did)}
							<div
								class="row"
								class:selected={selectedDid === row.did}
								class:current={row.did === preselectedDid}
								data-testid="showrunner-row"
								data-provenance={row.provenance}
								data-selectable={selectable}
							>
								<label class="row-main">
									<input
										type="radio"
										name="showrunner"
										value={row.did}
										checked={selectedDid === row.did}
										aria-disabled={!selectable}
										aria-describedby={!selectable ? blockedReasonId : undefined}
										disabled={probing}
										onchange={(event) => {
											if (selectable) {
												chooseShowrunner(row);
											} else {
												(event.currentTarget as HTMLInputElement).checked =
													selectedDid === row.did;
											}
										}}
									/>
									<span class="row-text">
										<span class="row-name">{row.name}</span>
										<span class="row-meta">
											<span class="slug">{row.slug}</span>
											<span class="did" title={row.did}>{row.did}</span>
										</span>
										<span class="row-site" data-testid="site-token">{siteToken(row)}</span>
										{#if row.description}
											<span class="row-description">{row.description}</span>
										{/if}
										{#if !selectable}
											<span class="blocked-reason" id={blockedReasonId}
												>{PICKER_COPY.noAddressReason}</span
											>
										{/if}
									</span>
								</label>
								<span class="row-status">
									<span
										class="chip {chip.tone}"
										title={chip.rawClass ?? chip.label}
										data-testid="provenance-chip">{chip.label}</span
									>
									{#if isRetryShowrunner(row.did)}
										<button
											type="button"
											class="retry"
											data-testid="probe-retry"
											onclick={() => retry()}
											aria-label="Retry the membership check"
										>
											{PICKER_COPY.retry}
										</button>
									{/if}
								</span>
							</div>
						{/each}
					</fieldset>
				{/if}

				{#if probing}
					<p class="state checking" role="status" data-testid="picker-checking">
						{PICKER_COPY.checking(checkingSiteLabel)}
					</p>
				{/if}

				{#if !probing && retryTarget && checkedChip?.rawClass}
					<p class="state warn" role="status" data-testid="picker-check-failed">
						{PICKER_COPY.failedTitle}
					</p>
				{/if}
			{:else if step === 'site' && currentRow}
				<header class="site-head">
					<div>
						<p class="eyebrow">{currentRow.name}</p>
						<h3>{PICKER_COPY.siteStepTitle}</h3>
						<p class="site-body">{PICKER_COPY.siteStepBody}</p>
					</div>
					<button
						type="button"
						class="btn-secondary"
						data-testid="site-back"
						onclick={() => back()}
						disabled={probing}
					>
						{PICKER_COPY.back}
					</button>
				</header>

				<fieldset class="rows" bind:this={siteListEl}>
					<legend class="sr-only">Sites</legend>
					{#each currentSites as site (site.siteDid || site.siteSlug)}
						{@const ready = site.addressState === 'ready'}
						{@const siteState = siteChip(site)}
						{@const blockedReasonId = reasonId('site-reason', site.siteSlug || site.siteDid)}
						<div class="row" data-testid="site-row" data-address-state={site.addressState}>
							<label class="row-main">
								<input
									type="radio"
									name="site"
									value={site.siteSlug}
									checked={siteSlug === site.siteSlug}
									aria-disabled={!ready}
									aria-describedby={!ready ? blockedReasonId : undefined}
									disabled={probing}
									onchange={(event) => {
										if (ready) {
											chooseSite(site);
										} else {
											(event.currentTarget as HTMLInputElement).checked =
												siteSlug === site.siteSlug;
										}
									}}
								/>
								<span class="row-text">
									<span class="row-name">{site.name || site.siteSlug}</span>
									<span class="row-meta">
										<span class="slug">{site.siteSlug}</span>
										<span class="domain">{site.domain || '—'}</span>
									</span>
									{#if !ready}
										<span class="blocked-reason" id={blockedReasonId}>
											{PICKER_COPY.noPublicAddress}
										</span>
									{/if}
								</span>
							</label>
							<span class="row-status">
								{#if siteState}
									<span
										class="chip {siteState.tone}"
										title={siteState.rawClass ?? siteState.label}
										data-testid="provenance-chip">{siteState.label}</span
									>
									{#if isRetrySite(currentRow.did, site.siteSlug)}
										<button
											type="button"
											class="retry"
											data-testid="probe-retry"
											onclick={() => retry()}
											aria-label="Retry the membership check"
										>
											{PICKER_COPY.retry}
										</button>
									{/if}
								{:else}
									<span class="chip {ready ? 'ok' : 'warn'}" data-testid="site-chip">
										{ready ? PICKER_COPY.ready : PICKER_COPY.noPublicAddress}
									</span>
								{/if}
							</span>
						</div>
					{/each}
				</fieldset>

				{#if probing}
					<p class="state checking" role="status" data-testid="picker-checking">
						{PICKER_COPY.checking(checkingSiteLabel)}
					</p>
				{/if}
			{/if}

			<p class="coverage" id="showrunner-picker-coverage" data-testid="picker-coverage">
				{coverageText}
			</p>
		{:else}
			<p class="coverage" id="showrunner-picker-coverage" data-testid="picker-coverage">
				{coverageText}
			</p>
		{/if}

		<div class="picker-actions">
			<button type="button" class="btn-secondary" onclick={onClose}>{PICKER_COPY.close}</button>
		</div>
	</div>
</dialog>

<style>
	.picker-dialog {
		padding: 0;
		width: min(48rem, calc(100vw - 2rem));
		max-height: min(84vh, 52rem);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-xl);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		box-shadow: var(--shadow-lg);
	}
	.picker-dialog::backdrop {
		background: var(--color-surface-scrim);
	}
	.picker-body {
		display: flex;
		flex-direction: column;
		gap: 0.8rem;
		padding: 1.15rem 1.25rem;
		max-height: inherit;
		overflow: auto;
	}
	.picker-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 1rem;
	}
	.eyebrow {
		margin: 0;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
		text-transform: uppercase;
	}
	h2 {
		margin: 0.2rem 0 0;
		color: var(--color-text-primary);
		font-size: var(--text-lg);
	}
	h3 {
		margin: 0.2rem 0 0.3rem;
		color: var(--color-text-primary);
		font-size: var(--text-md);
	}
	.env-tag {
		padding: 0.15rem 0.45rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
		color: var(--color-text-muted);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
	}
	.local-note {
		margin: 0;
		padding: 0.55rem 0.7rem;
		border-left: 2px solid var(--color-border-strong);
		background: var(--color-surface-sunken);
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}
	.state {
		margin: 0;
		padding: 0.65rem 0.8rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-sunken);
		font-size: var(--text-xs);
	}
	.state p {
		margin: 0 0 0.35rem;
	}
	.state.checking {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}
	.state.error {
		border-color: var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}
	.state.warn {
		border-color: var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}
	.state.empty {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
	}
	.class-line {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		opacity: 0.85;
	}
	.empty-actions,
	.picker-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.55rem;
	}
	.toolbar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.8rem;
	}
	.search {
		flex: 1;
	}
	.search input {
		width: 100%;
		min-height: 2.25rem;
		padding: 0.35rem 0.6rem;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		font-size: var(--text-sm);
	}
	.search input:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: var(--focus-ring-offset);
	}
	.count {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		white-space: nowrap;
	}
	.rows {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		margin: 0;
		padding: 0;
		border: 0;
	}
	.row {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 0.8rem;
		padding: 0.55rem 0.65rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-sunken);
		list-style: none;
	}
	.row.selected {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
	}
	.row-main {
		display: flex;
		gap: 0.6rem;
		min-width: 0;
		cursor: pointer;
	}
	.row-main input {
		margin-top: 0.25rem;
		accent-color: var(--color-accent-interactive);
	}
	.row-text {
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
		min-width: 0;
	}
	.row-name {
		color: var(--color-text-primary);
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
	}
	.row-meta {
		display: flex;
		flex-wrap: wrap;
		gap: 0.45rem;
		font-size: var(--text-2xs);
	}
	.slug {
		color: var(--color-text-secondary);
	}
	.domain {
		color: var(--color-text-muted);
		font-family: var(--font-mono);
	}
	.did {
		color: var(--color-text-muted);
		font-family: var(--font-mono);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		max-width: 26rem;
	}
	.row-site {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		font-family: var(--font-mono);
	}
	.row-description {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
	}
	.blocked-reason {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		line-height: var(--leading-normal);
	}
	.row-status {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		flex-shrink: 0;
	}
	.chip {
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
		max-width: 12rem;
		text-align: right;
		padding: 0.15rem 0.45rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-full);
		font-size: var(--text-2xs);
		white-space: normal;
		overflow-wrap: anywhere;
	}
	.chip.ok {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}
	.chip.warn {
		border-color: var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}
	.chip.danger {
		border-color: var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}
	.chip.muted {
		color: var(--color-text-muted);
	}
	.retry {
		min-height: 28px;
		padding: 0.1rem 0.45rem;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		cursor: pointer;
	}
	.site-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 1rem;
	}
	.site-body {
		margin: 0;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		line-height: var(--leading-normal);
	}
	.coverage {
		margin: 0;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		line-height: var(--leading-normal);
	}
	.picker-actions {
		justify-content: flex-end;
	}
	.picker-actions button,
	.state button,
	.site-head button {
		min-height: 40px;
		padding: 0.45rem 0.85rem;
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
	}
	.btn-secondary {
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
	}
	.btn-primary {
		border: 1px solid var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}
	.picker-actions button:disabled,
	.site-head button:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	.picker-actions button:focus-visible,
	.state button:focus-visible,
	.site-head button:focus-visible,
	.retry:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: var(--focus-ring-offset);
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
