<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onMount } from 'svelte';
	import type { readDirectorIntake } from '$lib/server/director-intake';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	let { onManage }: { onManage: () => void } = $props();
	let info = $state<ReturnType<typeof readDirectorIntake> | null>(null);
	let now = $state(0);
	let offline = $state(false);
	const last = $derived(info?.last);
	const check = $derived(
		offline
			? 'Status unavailable'
			: !info?.settings.enabled
				? 'Paused'
				: !last
					? 'Waiting for first check'
					: now - Date.parse(last.checkedAt) > 90 * 60000
						? 'Overdue'
						: 'Checked'
	);
	onMount(() => {
		const controller = new AbortController();
		let busy = false;
		async function refresh() {
			if (document.hidden || busy) return;
			busy = true;
			try {
				const response = await fetch('/api/local/intake/automation', {
					signal: controller.signal,
					cache: 'no-store'
				});
				const body = await response.json();
				if (!response.ok && body.error !== 'desktop_required') throw Error();
				info = response.ok ? body : null;
				offline = false;
			} catch {
				offline = true;
			} finally {
				now = Date.now();
				busy = false;
			}
		}
		void refresh();
		const timer = setInterval(refresh, 60000);
		document.addEventListener('visibilitychange', refresh);
		return () => {
			controller.abort();
			clearInterval(timer);
			document.removeEventListener('visibilitychange', refresh);
		};
	});
</script>

{#if info?.linked}
	<section class="director" aria-label="Director review">
		<div class="title"><StudioIcon name="inbox" size={18} /><strong>Director review</strong></div>
		{#if last}
			<div class="counts">
				<span><b>{last.arrivals}</b> new at last check</span>
				<a
					class="review-link"
					href="http://127.0.0.1:54866/?view=branded"
					target="_blank"
					rel="noreferrer"
					title="Review branded copies"><b>{last.branded}</b> AIMV branded</a
				>
				<a
					class="review-link"
					href="http://127.0.0.1:54866/?view=OCME"
					target="_blank"
					rel="noreferrer"
					title="Play original OCME previews"><b>{last.ocme}</b> OCME previews</a
				>
				{#if last.awaiting}<span class="wait"><b>{last.awaiting}</b> waiting</span>{/if}
			</div>
		{/if}
		<button
			type="button"
			class:warn={check !== 'Checked'}
			onclick={onManage}
			title="Manage hourly intake"
		>
			{check}
			{#if last}<time datetime={last.checkedAt}
					>{new Intl.DateTimeFormat(undefined, {
						month: 'short',
						day: 'numeric',
						hour: 'numeric',
						minute: '2-digit'
					}).format(Date.parse(last.checkedAt))}</time
				>{/if}
		</button>
		<a
			href={last?.arrivals
				? 'http://127.0.0.1:54866/?view=new'
				: 'http://127.0.0.1:54866/?view=branded'}
			target="_blank"
			rel="noreferrer">Open review <span aria-hidden="true">↗</span></a
		>
	</section>
{:else if offline}
	<button type="button" class="warn" onclick={onManage}
		>Intake unavailable · Check automation</button
	>
{/if}

<style>
	.counts .review-link {
		background: transparent;
		color: inherit;
		border: none;
		padding: 0;
		text-decoration: underline;
		text-underline-offset: 0.25em;
		text-decoration-color: var(--color-border-subtle);
	}
	.counts .review-link:hover {
		color: var(--color-accent-interactive);
		text-decoration-color: currentColor;
	}
	.director,
	.counts,
	.title {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem 1rem;
		align-items: center;
	}
	.director {
		margin-top: 0.8rem;
		padding: 0.8rem 1.05rem;
		border-radius: var(--radius-xl);
		border: 1px solid var(--color-border-subtle);
		background:
			linear-gradient(105deg, var(--color-accent-interactive-soft), transparent 40%),
			var(--color-surface-card);
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
	}
	.title {
		gap: 0.55rem;
		color: var(--color-accent-interactive);
		font-size: var(--text-sm);
	}
	strong,
	b {
		font-weight: var(--weight-semibold);
		font-variant-numeric: tabular-nums;
		color: var(--color-text-primary);
	}
	.counts {
		margin-right: auto;
	}
	.wait,
	button.warn {
		color: var(--color-status-warn);
	}
	button,
	a {
		cursor: pointer;
		padding: 0.42rem 0.65rem;
		border-radius: var(--radius-md);
		border: 1px solid transparent;
		background: transparent;
		color: var(--color-text-muted);
		font: inherit;
	}
	a {
		color: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive-border);
		text-decoration: none;
		font-weight: var(--weight-semibold);
	}
	button:hover,
	a:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}
</style>
