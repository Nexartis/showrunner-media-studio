<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { SvelteURLSearchParams } from 'svelte/reactivity';

	interface Props {
		embedded?: boolean;
	}
	let { embedded = false }: Props = $props();

	interface CurationItem {
		id: string;
		path: string;
		title: string;
		artist: string;
		label?: string | null;
		platform?: string | null;
		genre?: string | null;
		durationSeconds: number;
		width: number;
		height: number;
		fps: number;
		safety?: 'clear' | 'needs_review' | 'blocked' | 'unknown';
		branding?: string | null;
		tags?: string[];
	}

	let library = $state<CurationItem[]>([]);
	let order = $state<string[]>([]);
	let loading = $state(false);
	let saving = $state(false);
	let error = $state<string | null>(null);
	let notice = $state<string | null>(null);

	let q = $state('');
	let sort = $state<'recent' | 'title' | 'artist' | 'duration' | 'safety'>('recent');
	let safety = $state('');
	let genre = $state('');
	let revision = $state(0);
	let dragId = $state<string | null>(null);
	let sequenceId = $state('weekly-order');

	const byId = $derived(new Map(library.map((item) => [item.id, item])));
	const orderedItems = $derived(
		order.map((id) => byId.get(id)).filter((item): item is CurationItem => Boolean(item))
	);

	async function load() {
		loading = true;
		error = null;
		try {
			const params = new SvelteURLSearchParams();
			if (q.trim()) params.set('q', q.trim());
			if (sort) params.set('sort', sort);
			if (safety) params.set('safety', safety);
			if (genre.trim()) params.set('genre', genre.trim());
			params.set('limit', '500');
			const response = await fetch(`/api/local/curation?${params.toString()}`);
			const body = await response.json();
			if (!response.ok || !body.ok) {
				error = body.message ?? body.error ?? 'Curation list failed.';
				return;
			}
			library = (body.items ?? []) as CurationItem[];
			const known = new Set(library.map((item) => item.id));
			order = order.filter((id) => known.has(id));
			if (body.warnings?.length) notice = `${body.warnings.length} unreadable item(s) skipped.`;
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Curation list failed.';
		} finally {
			loading = false;
		}
	}

	async function save() {
		saving = true;
		error = null;
		notice = null;
		try {
			const response = await fetch('/api/local/curation', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					expectedRevision: revision,
					sequence: { id: sequenceId, name: 'Weekly order', items: order }
				})
			});
			const body = await response.json();
			if (!response.ok || !body.ok) {
				error = body.message ?? body.error ?? 'Save failed.';
				return;
			}
			revision = body.sequence.revision;
			notice = `Saved order (revision ${revision}).`;
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Save failed.';
		} finally {
			saving = false;
		}
	}

	function add(id: string) {
		if (!order.includes(id)) order = [...order, id];
	}
	function remove(id: string) {
		order = order.filter((value) => value !== id);
	}
	function onDragStart(event: DragEvent, id: string) {
		dragId = id;
		event.dataTransfer?.setData('text/plain', id);
		if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
	}
	function onDrop(event: DragEvent, target: string) {
		event.preventDefault();
		const source = dragId;
		dragId = null;
		if (!source || source === target) return;
		const from = order.indexOf(source);
		const to = order.indexOf(target);
		if (from < 0 || to < 0) return;
		const next = [...order];
		next.splice(from, 1);
		next.splice(to, 0, source);
		order = next;
	}

	let debounce: ReturnType<typeof setTimeout> | undefined;
	$effect(() => {
		const key = `${q}\u0000${sort}\u0000${safety}\u0000${genre}`;
		clearTimeout(debounce);
		if (key !== null) {
			debounce = setTimeout(() => {
				void load();
			}, 220);
		}
		return () => clearTimeout(debounce);
	});

	function safetyClass(status?: string) {
		if (status === 'blocked') return 'badge badge-blocked';
		if (status === 'needs_review') return 'badge badge-review';
		if (status === 'clear') return 'badge badge-clear';
		return 'badge';
	}
	function formatDuration(seconds: number) {
		const total = Math.max(0, Math.round(seconds));
		const m = Math.floor(total / 60);
		const s = total % 60;
		return `${m}:${String(s).padStart(2, '0')}`;
	}
</script>

<section class="curation" class:embedded aria-label="Curation">
	<header class="curation-head">
		<div>
			<h1>Curation</h1>
			<p class="muted">
				Filter, search and sort the collection, then build the compilation order. Safety badges
				come from the analysis pipeline; a blocked clip must be resolved before it can be used.
			</p>
		</div>
		<div class="head-actions">
			<span class="count">{orderedItems.length} in order</span>
			<button class="primary" onclick={save} disabled={saving || order.length === 0}>
				{saving ? 'Saving…' : 'Save order'}
			</button>
		</div>
	</header>

	{#if error}<p class="error" role="alert">{error}</p>{/if}
	{#if notice}<p class="notice" role="status">{notice}</p>{/if}

	<div class="filters">
		<input
			class="search"
			type="search"
			placeholder="Search title, artist, label, genre, tag…"
			bind:value={q}
			aria-label="Search collection"
		/>
		<select bind:value={sort} aria-label="Sort">
			<option value="recent">Newest</option>
			<option value="title">Title</option>
			<option value="artist">Artist</option>
			<option value="duration">Duration</option>
			<option value="safety">Safety</option>
		</select>
		<select bind:value={safety} aria-label="Safety filter">
			<option value="">Any safety</option>
			<option value="clear">Clear</option>
			<option value="needs_review">Needs review</option>
			<option value="blocked">Blocked</option>
			<option value="unknown">Unknown</option>
		</select>
		<input class="genre" type="text" placeholder="Genre" bind:value={genre} aria-label="Genre" />
	</div>

	<div class="panes">
		<div class="pane">
			<h2>Collection {#if loading}<span class="muted">· loading…</span>{/if}</h2>
			<ul class="items">
				{#each library as item (item.id)}
					<li class="item">
						<div class="item-main">
							<strong>{item.title}</strong>
							<span class="muted">{item.artist}{item.genre ? ` · ${item.genre}` : ''}</span>
						</div>
						<div class="item-meta">
							<span class={safetyClass(item.safety)}>{item.safety ?? 'unknown'}</span>
							<span class="muted">{formatDuration(item.durationSeconds)}</span>
							<button class="add" onclick={() => add(item.id)} disabled={order.includes(item.id)}>
								{order.includes(item.id) ? 'Added' : '+'}
							</button>
						</div>
					</li>
				{:else}
					<li class="empty muted">{loading ? 'Loading collection…' : 'No items match the filter.'}</li>
				{/each}
			</ul>
		</div>

		<div class="pane">
			<h2>Compilation order</h2>
			<ol class="order">
				{#each orderedItems as item, index (item.id)}
					<li
						class="order-item"
						draggable="true"
						ondragstart={(event) => onDragStart(event, item.id)}
						ondragover={(event) => event.preventDefault()}
						ondrop={(event) => onDrop(event, item.id)}
					>
						<span class="handle" aria-hidden="true">⋮⋮</span>
						<span class="index">{index + 1}</span>
						<div class="item-main">
							<strong>{item.title}</strong>
							<span class="muted">{item.artist} · {formatDuration(item.durationSeconds)}</span>
						</div>
						<span class={safetyClass(item.safety)}>{item.safety ?? 'unknown'}</span>
						<button class="remove" onclick={() => remove(item.id)} aria-label="Remove">×</button>
					</li>
				{:else}
					<li class="empty muted">Add clips from the collection to build the order.</li>
				{/each}
			</ol>
		</div>
	</div>
</section>

<style>
	.curation {
		display: grid;
		gap: var(--space-4, 16px);
		padding: var(--space-4, 16px);
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
	}
	.embedded {
		height: 100%;
		overflow: auto;
		grid-template-rows: auto auto minmax(0, 1fr);
	}
	.curation-head {
		display: flex;
		justify-content: space-between;
		gap: var(--space-4, 16px);
		align-items: flex-start;
	}
	h1 {
		font-size: var(--text-lg, 1.25rem);
		margin: 0 0 var(--space-1, 4px);
	}
	h2 {
		font-size: var(--text-sm);
		margin: 0 0 var(--space-2, 8px);
		color: var(--color-text-secondary);
	}
	.muted {
		color: var(--color-text-muted);
		font-size: var(--text-sm);
	}
	.head-actions {
		display: flex;
		align-items: center;
		gap: var(--space-2, 8px);
	}
	.count {
		font-size: var(--text-sm);
		color: var(--color-text-muted);
	}
	.filters {
		display: grid;
		grid-template-columns: minmax(220px, 2fr) repeat(2, minmax(120px, 1fr)) minmax(100px, 1fr);
		gap: var(--space-2, 8px);
	}
	.filters input,
	.filters select {
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-sm);
		padding: var(--space-2, 8px);
		font-size: var(--text-sm);
	}
	.panes {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: var(--space-4, 16px);
		min-height: 0;
	}
	.pane {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		padding: var(--space-3, 12px);
		overflow: auto;
	}
	.items,
	.order {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--space-1, 4px);
	}
	.item,
	.order-item {
		display: flex;
		align-items: center;
		gap: var(--space-2, 8px);
		padding: var(--space-2, 8px);
		border-radius: var(--radius-sm);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
	}
	.order-item {
		cursor: grab;
	}
	.item-main {
		display: grid;
		flex: 1;
		min-width: 0;
	}
	.item-main strong {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.item-meta {
		display: flex;
		align-items: center;
		gap: var(--space-2, 8px);
	}
	.handle {
		color: var(--color-text-muted);
	}
	.index {
		font-family: var(--font-mono);
		color: var(--color-text-muted);
		min-width: 2ch;
	}
	.badge {
		font-size: var(--text-2xs, 0.7rem);
		padding: 2px 6px;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-subtle);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide, 0.04em);
	}
	.badge-clear {
		color: var(--color-status-ok);
	}
	.badge-review {
		color: var(--color-status-warn);
	}
	.badge-blocked {
		color: var(--color-status-danger);
	}
	button {
		background: var(--color-surface-raised);
		color: var(--color-text-primary);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-sm);
		padding: var(--space-1, 4px) var(--space-2, 8px);
		cursor: pointer;
	}
	button.primary {
		background: var(--color-accent-interactive);
		color: var(--color-text-primary);
		border-color: transparent;
	}
	button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.error {
		color: var(--color-status-danger);
	}
	.notice {
		color: var(--color-status-ok);
	}
	.empty {
		padding: var(--space-3, 12px);
	}
	@media (max-width: 900px) {
		.filters,
		.panes {
			grid-template-columns: 1fr;
		}
	}
</style>
