<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import {
		coverageSummary,
		emptyCatalogMessage,
		envBadgeLabel,
		filterShowrunners,
		provenanceChip,
		sortShowrunners
	} from './environment';
	import { openModal } from './modal';
	import type {
		BindingResponse,
		BindingSuccess,
		CatalogFailure,
		CatalogResponse,
		CatalogSuccess,
		SelectedStudioEnv,
		SelectionView,
		SelectResponse,
		ShowrunnerRow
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
	let binding = $state<BindingSuccess | null>(null);
	let bindingError = $state('');
	let loading = $state(false);
	let loadError = $state<CatalogFailure | null>(null);
	let query = $state('');
	let selectedDid = $state<string | null>(null);
	let selecting = $state(false);
	let selectError = $state('');
	let requestSeq = 0;

	const ordered = $derived(sortShowrunners(catalog?.showrunners ?? []));
	const filtered = $derived(filterShowrunners(ordered, query));
	const checkedAt = $derived(catalog?.probe.checkedAt);

	function chipFor(row: ShowrunnerRow) {
		return provenanceChip(row, checkedAt);
	}

	async function load(): Promise<void> {
		const seq = ++requestSeq;
		loading = true;
		loadError = null;
		selectError = '';
		bindingError = '';
		binding = null;
		try {
			const [catalogResponse, bindingResponse] = await Promise.all([
				fetch('/api/showrunners', { headers: { accept: 'application/json' } }),
				isLocal
					? Promise.resolve(null)
					: fetch('/api/showrunner/binding', { headers: { accept: 'application/json' } })
			]);
			if (seq !== requestSeq) return;
			const catalogBody = (await catalogResponse.json()) as CatalogResponse;
			if (!catalogResponse.ok || catalogBody.ok !== true) {
				const failure = catalogBody as CatalogFailure;
				loadError = {
					ok: false,
					error: failure.error ?? 'catalog_error',
					message: failure.message ?? 'The Showrunner catalog could not be read.',
					status: catalogResponse.status
				};
				catalog = null;
				return;
			}
			catalog = catalogBody;
			if (bindingResponse) {
				const bindingBody = (await bindingResponse.json()) as BindingResponse;
				if (bindingResponse.ok && bindingBody.ok === true) {
					binding = bindingBody;
				} else {
					const failure = bindingBody as { error?: string; class?: string };
					bindingError = failure.error ?? failure.class ?? 'binding_unavailable';
				}
			}
			const selectable = sortShowrunners(catalogBody.showrunners).filter((row) =>
				provenanceChip(row, catalogBody.probe.checkedAt).selectable
			);
			const preferred = preselectedDid
				? selectable.find((row) => row.did === preselectedDid)
				: undefined;
			selectedDid = preferred?.did ?? selectable[0]?.did ?? null;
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
		if (open) void load();
	});

	async function select(): Promise<void> {
		if (!catalog || !selectedDid || selecting) return;
		const row = ordered.find((candidate) => candidate.did === selectedDid);
		if (!row || !chipFor(row).selectable) return;
		if (!binding?.siteDid) {
			selectError =
				'The live binding is not available yet. Retry the check before selecting a Showrunner.';
			return;
		}
		selecting = true;
		selectError = '';
		try {
			const response = await fetch('/api/showrunner/select', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ did: row.did, slug: row.slug, siteDid: binding.siteDid })
			});
			const body = (await response.json()) as SelectResponse;
			if (!response.ok || body.ok !== true) {
				const failure = body as { error?: string; message?: string };
				selectError = `${failure.error ?? 'selection_failed'}: ${
					failure.message ?? 'The selection was refused.'
				}`;
				return;
			}
			onSelected({
				did: row.did,
				slug: row.slug,
				siteDid: binding.siteDid,
				name: row.name
			});
		} catch {
			selectError = 'The selection could not be saved. Try again.';
		} finally {
			selecting = false;
		}
	}

	function onDialogClose(): void {
		if (open) onClose();
	}

	const currentRow = $derived(
		selectedDid ? (ordered.find((row) => row.did === selectedDid) ?? null) : null
	);
	const canSubmit = $derived(
		Boolean(currentRow) &&
			Boolean(binding?.siteDid) &&
			Boolean(currentRow && chipFor(currentRow).selectable) &&
			!selecting
	);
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
				<p class="eyebrow">Showrunner</p>
				<h2 id="showrunner-picker-title">Choose the Showrunner to work in</h2>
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

		{#if bindingError}
			<div class="state warn" role="status" data-testid="binding-error">
				<p>
					Couldn't verify the live binding ({bindingError}). Selecting a Showrunner stays closed
					until the check succeeds.
				</p>
				<button type="button" class="btn-secondary" onclick={() => void load()}>Retry check</button>
			</div>
		{/if}

		{#if catalog}
			{#if catalog.showrunners.length === 0}
				<div class="state empty" data-testid="picker-empty">
					<p>{emptyCatalogMessage(catalog.catalogSource)}</p>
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
			{:else}
				<div class="toolbar">
					<label class="search">
						<span class="sr-only">Search Showrunners</span>
						<input
							type="search"
							placeholder="Search name, slug or DID"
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
					<fieldset class="rows">
						<legend class="sr-only">Showrunner catalog</legend>
						{#each filtered as row (row.did)}
							{@const chip = chipFor(row)}
							<div
								class="row"
								class:selected={selectedDid === row.did}
								data-testid="showrunner-row"
								data-provenance={row.provenance}
								data-selectable={chip.selectable}
							>
								<label class="row-main">
									<input
										type="radio"
										name="showrunner"
										value={row.did}
										bind:group={selectedDid}
										disabled={!chip.selectable}
									/>
									<span class="row-text">
										<span class="row-name">{row.name}</span>
										<span class="row-meta">
											<span class="slug">{row.slug}</span>
											<span class="did" title={row.did}>{row.did}</span>
										</span>
										{#if row.description}
											<span class="row-description">{row.description}</span>
										{/if}
									</span>
								</label>
								<span class="row-status">
									<span class="chip {chip.tone}" data-testid="provenance-chip"
										>{chip.label}</span
									>
									{#if row.provenance === 'listed' && row.probeClass}
										<button
											type="button"
											class="retry"
											onclick={() => void load()}
											aria-label="Retry the membership check"
										>
											Retry
										</button>
									{/if}
								</span>
							</div>
						{/each}
					</fieldset>
				{/if}

				<p class="coverage" id="showrunner-picker-coverage" data-testid="picker-coverage">
					{coverageSummary(catalog.note, catalog.coverage, catalog.total, filtered.length)}
				</p>
			{/if}
		{/if}

		{#if selectError}
			<p class="state error" role="alert" data-testid="selection-error">{selectError}</p>
		{/if}

		<div class="picker-actions">
			<button type="button" class="btn-secondary" onclick={onClose}>Close</button>
			<button
				type="button"
				class="btn-primary"
				data-testid="picker-select"
				onclick={() => void select()}
				disabled={!canSubmit}
			>
				{selecting ? 'Selecting…' : 'Use this Showrunner'}
			</button>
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
	.did {
		color: var(--color-text-muted);
		font-family: var(--font-mono);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		max-width: 26rem;
	}
	.row-description {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
	}
	.row-status {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		flex-shrink: 0;
	}
	.chip {
		padding: 0.15rem 0.45rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-full);
		font-size: var(--text-2xs);
		white-space: nowrap;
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
	.state button {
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
	.picker-actions button:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	.picker-actions button:focus-visible,
	.state button:focus-visible,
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
