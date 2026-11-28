<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { page } from '$app/state';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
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
			if (!response.ok || !result.ok) throw new Error(result.message ?? 'The branded library could not be loaded.');
			items = offset ? [...new Map([...items, ...result.items as BrandedLibraryEntry[]]
				.map((item) => [item.mediaDid, item])).values()] : result.items;
			total = result.total;
			nextOffset = result.nextOffset;
		} catch (cause) {
			if (attempt === generation) error = cause instanceof Error ? cause.message : 'The branded library could not be loaded.';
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
		const timer = setTimeout(() => { void load(search, mediaKind); }, 240);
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
	<header>
		<h2>Branded library</h2>
		<p>Search approved media from the selected Showrunner.</p>
	</header>
	<div class="filters">
		<input type="search" bind:value={query} placeholder="Search title or creator" aria-label="Search branded media" />
		<select bind:value={kind} aria-label="Branded media kind">
			<option value="">All media</option>
			<option value="clip">Music videos</option>
			<option value="bumper">Bumpers</option>
		</select>
	</div>
	{#if error}
		<p role="alert">{error}</p>
	{:else}
		<p role="status">{loading ? 'Searching Showrunner…' : `${total} results`}</p>
	{/if}
	<ul>
		{#each items as item (item.mediaDid)}
			<li>
				<div>
					<strong>{item.title}</strong>
					<span>{[item.creatorName, item.genre, runtime(item.durationSeconds)].filter(Boolean).join(' · ')}</span>
				</div>
				<a href={downloadHref(item)} download aria-label={`Download ${item.title}`}>Download</a>
			</li>
		{/each}
	</ul>
	{#if nextOffset !== null}
		<button type="button" disabled={loading} onclick={() => void load(query.trim(), kind, nextOffset ?? 0)}>More results</button>
	{/if}
</section>

<style>
	.branded-library { display: grid; gap: var(--space-3); padding: var(--space-4); }
	header p, li span { color: var(--color-text-muted); }
	.filters, li { display: flex; gap: var(--space-3); flex-wrap: wrap; }
	.filters input { flex: 1; }
	ul { list-style: none; margin: 0; padding: 0; }
	li { align-items: center; justify-content: space-between; padding: var(--space-3) 0; border-top: 1px solid var(--color-surface-raised); }
	li span { display: block; }
	a { color: var(--color-accent-interactive); }
</style>
