<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { page } from '$app/state';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import type { BrandedLibraryEntry } from '$lib/server/showrunner-branded';

	let query = $state('');
	let kind = $state('');
	let items = $state<BrandedLibraryEntry[]>([]);
	let nextOffset = $state<number | null>(null);
	let total = $state(0);
	let loading = $state(false);
	let error = $state<string | null>(null);
	let generation = 0;
	const siteSlug = $derived(page.url.searchParams.get('siteSlug'));

	function parameters(view: string) {
		const params = new SvelteURLSearchParams({ view });
		if (siteSlug) params.set('siteSlug', siteSlug);
		return params;
	}

	async function load(q: string, mediaKind: string, offset = 0) {
		const attempt = ++generation;
		loading = true;
		error = null;
		try {
			const params = parameters('branded-library');
			params.set('q', q);
			params.set('kind', mediaKind);
			params.set('offset', String(offset));
			const response = await fetch('/api/showrunner/command?' + params);
			const result = await response.json();
			if (attempt !== generation) return;
			if (!response.ok || !result.ok) {
				throw new Error(result.message ?? 'The branded library could not be loaded.');
			}
			items = offset
				? [
						...new Map(
							[...items, ...(result.items as BrandedLibraryEntry[])].map((item) => [
								item.mediaDid,
								item
							])
						).values()
					]
				: result.items;
			total = result.total;
			nextOffset = result.nextOffset;
		} catch (cause) {
			if (attempt === generation) {
				error = cause instanceof Error ? cause.message : 'The branded library could not be loaded.';
			}
		} finally {
			if (attempt === generation) loading = false;
		}
	}

	$effect(() => {
		const search = query.trim();
		const mediaKind = kind;
		const selectedSite = siteSlug;
		void selectedSite;
		items = [];
		nextOffset = null;
		generation += 1;
		const timer = setTimeout(() => {
			void load(search, mediaKind);
		}, 240);
		return () => clearTimeout(timer);
	});

	function downloadHref(item: BrandedLibraryEntry) {
		const params = parameters('branded-file');
		params.set('mediaDid', item.mediaDid);
		params.set('filename', item.title);
		return '/api/showrunner/command?' + params;
	}

	function runtime(seconds: number | null) {
		if (!seconds) return '';
		const whole = Math.round(seconds);
		return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
	}
</script>

<section class="branded-library" aria-label="Showrunner branded library">
	<header class="library-header">
		<div>
			<h2>Branded library</h2>
			<p>Search approved broadcast-ready media from the connected Showrunner.</p>
		</div>
		{#if !error}
			<span class="result-pill" role="status">
				{loading ? 'Searching Showrunner…' : `${total} ${total === 1 ? 'result' : 'results'}`}
			</span>
		{/if}
	</header>

	<div class="filters">
		<div class="search-field">
			<span class="search-icon" aria-hidden="true">
				<StudioIcon name="search" size={14} />
			</span>
			<input
				type="search"
				bind:value={query}
				placeholder="Search title or creator…"
				aria-label="Search branded media"
			/>
		</div>
		<select bind:value={kind} aria-label="Branded media kind">
			<option value="">All media</option>
			<option value="clip">Music videos</option>
			<option value="bumper">Bumpers</option>
		</select>
	</div>

	{#if error}
		<div class="error-banner" role="alert">{error}</div>
	{:else if !loading && items.length === 0}
		<div class="empty-state">
			<StudioIcon name="library" size={24} />
			<p>No branded media matched this query.</p>
		</div>
	{:else}
		<ul class="media-list">
			{#each items as item (item.mediaDid)}
				<li class="media-row">
					<div class="media-meta">
						<strong>{item.title}</strong>
						<span>
							{[item.creatorName, item.genre, runtime(item.durationSeconds)]
								.filter(Boolean)
								.join(' · ')}
						</span>
					</div>
					<!-- Direct API file download route -->
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
					<a
						class="download-btn"
						href={downloadHref(item)}
						download
						aria-label={`Download ${item.title}`}
					>
						<StudioIcon name="download" size={14} />
						<span>Download</span>
					</a>
				</li>
			{/each}
		</ul>
	{/if}

	{#if nextOffset !== null}
		<div class="load-more-row">
			<button
				type="button"
				class="btn-more"
				disabled={loading}
				onclick={() => void load(query.trim(), kind, nextOffset ?? 0)}
			>
				{loading ? 'Loading…' : 'More results'}
			</button>
		</div>
	{/if}
</section>

<style>
	.branded-library {
		display: flex;
		flex-direction: column;
		gap: 1rem;
		padding: 1.25rem;
		max-width: 1120px;
		margin: 0 auto;
		width: 100%;
	}

	.library-header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 1rem;
		flex-wrap: wrap;
	}

	.library-header h2 {
		margin: 0;
		font-size: var(--text-lg);
		font-weight: var(--weight-bold);
		color: var(--color-text-primary);
	}

	.library-header p {
		margin: 0.2rem 0 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}

	.result-pill {
		padding: 4px 10px;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-full);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
	}

	.filters {
		display: flex;
		gap: 0.65rem;
		flex-wrap: wrap;
	}

	.search-field {
		position: relative;
		flex: 1;
		min-width: 220px;
		display: flex;
		align-items: center;
	}

	.search-icon {
		position: absolute;
		left: 11px;
		display: inline-flex;
		color: var(--color-text-faint);
		pointer-events: none;
	}

	.search-field input {
		width: 100%;
		height: 36px;
		padding: 0 12px 0 32px;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
	}

	.search-field input:focus-visible,
	.filters select:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: 1px;
	}

	.filters select {
		height: 36px;
		padding: 0 12px;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
	}

	.error-banner {
		padding: 0.75rem 1rem;
		border: 1px solid var(--color-status-danger-border);
		border-radius: var(--radius-lg);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
		font-size: var(--text-xs);
	}

	.empty-state {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 0.5rem;
		padding: 2.5rem 1.5rem;
		border: 1px dashed var(--color-border-subtle);
		border-radius: var(--radius-xl);
		background: var(--color-surface-card);
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}

	.empty-state p {
		margin: 0;
	}

	.media-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}

	.media-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		padding: 0.75rem 1rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-card);
		transition: border-color var(--duration-fast) var(--ease-standard);
	}

	.media-row:hover {
		border-color: var(--color-border-strong);
	}

	.media-meta {
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
		min-width: 0;
	}

	.media-meta strong {
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
		color: var(--color-text-primary);
	}

	.media-meta span {
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}

	.download-btn {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 6px 12px;
		border: 1px solid var(--color-accent-interactive-border);
		border-radius: var(--radius-md);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		text-decoration: none;
		white-space: nowrap;
		transition: background var(--duration-fast) var(--ease-standard);
	}

	.download-btn:hover {
		background: var(--color-surface-overlay);
	}

	.load-more-row {
		display: flex;
		justify-content: center;
	}

	.btn-more {
		padding: 8px 16px;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		background: var(--color-surface-card);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
	}
</style>
