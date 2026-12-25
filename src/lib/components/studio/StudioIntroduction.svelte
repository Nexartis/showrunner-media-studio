<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { releaseMediaOnDestroy } from '$lib/studio/media-cleanup';
	let { openInbox }: { openInbox: () => void } = $props();
	let field: HTMLVideoElement;
	let reel: HTMLVideoElement;
	let dialog: HTMLDialogElement;
	let motion = $state(false);
	let visible = $state(true);
	let touring = $state(false);
	let compact = $state(false);
	let position = $state(0);
	let unavailable = $state(false);
	const chapters = [
		['Overview', 'Turn submissions into a show. Start at the production desk.'],
		['Inbox', 'Preview new arrivals and check where each submission came from.'],
		['Credits', 'Verify the creator and their handle before you render a label.'],
		['Sequence', 'Build the running order in Show Compiler, then check the timing.'],
		['Review', 'Check the master and creator splits. Wait for final sign-off before delivery.'],
		['Start', 'Open the inbox to begin your next show.']
	];
	const active = $derived(Math.min(5, Math.floor(position / 4)));
	function remember(key: string, value: boolean) {
		try {
			localStorage.setItem('studio.home.' + key, String(value));
		} catch {
			/* Private browsing */
		}
	}
	onMount(() => {
		const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
		const preference = () => {
			let play = true;
			try {
				play = localStorage.getItem('studio.home.motion') !== 'false';
				compact = localStorage.getItem('studio.home.compact') === 'true';
			} catch {
				/* Private browsing */
			}
			motion = play && !reduce.matches;
		};
		preference();
		let onscreen = true;
		const visibility = () => {
			visible = onscreen && !document.hidden;
		};
		const observer = new IntersectionObserver(([entry]) => {
			onscreen = entry.isIntersecting;
			visibility();
		});
		observer.observe(field);
		reduce.addEventListener('change', preference);
		document.addEventListener('visibilitychange', visibility);
		return () => {
			observer.disconnect();
			reduce.removeEventListener('change', preference);
			document.removeEventListener('visibilitychange', visibility);
		};
	});
	$effect(() => {
		if (motion && visible && !compact && !touring) {
			void field?.play().catch(() => {
				motion = false;
			});
		} else field?.pause();
	});
	function tour() {
		dialog.showModal();
		touring = true;
		unavailable = false;
		if (!reel.getAttribute('src')) reel.src = '/assets/studio-tour.mp4';
		reel.currentTime = 0;
		void reel.play().catch(() => {
			unavailable = Boolean(reel.error);
		});
	}
	function jump(i: number) {
		position = i * 4;
		if (!unavailable) reel.currentTime = position;
	}
</script>

<section
	class="intro"
	class:compact
	data-oaei-target="inbox-overview-hero"
	aria-label="Showrunner Media Studio"
>
	<video
		class="field"
		bind:this={field}
		use:releaseMediaOnDestroy
		src="/assets/studio-field.mp4"
		poster="/assets/studio-field.jpg"
		muted
		loop
		playsinline
		preload="none"
		aria-hidden="true"
		tabindex="-1"
	></video>
	<div class="copy">
		<div class="eyeline"><span></span> Showrunner Media Studio</div>
		<h1>Turn submissions <br />into a show.</h1>
		<p>
			Preview music videos, check creator credits and build a running order your team can review.
		</p>
		<div class="links">
			<button type="button" class="primary" onclick={openInbox}
				>Open inbox <span aria-hidden="true">→</span></button
			>
			<button type="button" onclick={tour}
				><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"
					><path fill="currentColor" d="M3 1.5v13L14 8z" /></svg
				>Watch tour <span class="duration">0:24</span></button
			>
		</div>
	</div>
	<div class="view">
		{#if !compact}<button
				type="button"
				aria-label={motion ? 'Pause background motion' : 'Play background motion'}
				title={motion ? 'Pause background motion' : 'Play background motion'}
				onclick={() => {
					motion = !motion;
					remember('motion', motion);
				}}
			>
				<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"
					><path
						fill="currentColor"
						d={motion ? 'M3 2h3v12H3zM10 2h3v12h-3z' : 'M3 1.5v13L14 8z'}
					/></svg
				>
			</button>{/if}
		<button
			type="button"
			onclick={() => {
				compact = !compact;
				remember('compact', compact);
			}}>{compact ? 'Show intro' : 'Compact view'}</button
		>
	</div>
</section>

<dialog
	bind:this={dialog}
	aria-label="Studio tour"
	onclose={() => {
		reel.pause();
		touring = false;
	}}
>
	<header>
		<strong>Studio tour</strong><span>24 seconds · Silent demo</span><button
			type="button"
			onclick={() => dialog.close()}
			aria-label="Close tour">Close <span aria-hidden="true">×</span></button
		>
	</header>
	<video
		class="reel"
		bind:this={reel}
		use:releaseMediaOnDestroy
		aria-label="Studio workflow in six chapters"
		muted
		playsinline
		controls
		preload="none"
		ontimeupdate={() => (position = reel.currentTime)}
		onerror={() => (unavailable = true)}
	></video>
	{#if unavailable}<p role="status">
			The video couldn’t load. Use the chapter buttons to read the walkthrough.
		</p>{/if}
	<div class="chapters" role="group" aria-label="Tour chapters">
		{#each chapters as chapter, i (chapter[0])}
			<button type="button" aria-current={active === i ? 'step' : undefined} onclick={() => jump(i)}
				>{chapter[0]}</button
			>
		{/each}
	</div>
	<footer>
		<p>{chapters[active][1]}</p>
		<button
			class="primary"
			type="button"
			onclick={() => {
				dialog.close();
				openInbox();
			}}>Open inbox</button
		>
	</footer>
	<details>
		<summary>Read the full walkthrough</summary>
		<ol>
			{#each chapters as chapter (chapter[0])}<li>{chapter[1]}</li>{/each}
		</ol>
	</details>
</dialog>

<style>
	.intro {
		position: relative;
		isolation: isolate;
		overflow: hidden;
		border-radius: var(--radius-2xl);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
		display: flex;
		align-items: center;
		gap: 1rem;
		container-type: inline-size;
	}
	.field,
	.intro::before {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
		pointer-events: none;
		z-index: -2;
	}
	.field {
		object-position: center 43%;
	}
	.intro::before {
		content: '';
		z-index: -1;
		background: linear-gradient(
			92deg,
			var(--color-surface-sunken),
			color-mix(in srgb, var(--color-surface-sunken) 82%, transparent) 31%,
			transparent 76%
		);
	}
	.copy {
		padding: clamp(1.5rem, 3.3cqw, 3.2rem) clamp(1.6rem, 4cqw, 4rem);
	}
	.eyeline {
		font-size: var(--text-xs);
		letter-spacing: 0.16em;
		font-weight: 700;
		display: flex;
		gap: 0.7rem;
		align-items: center;
		color: var(--color-text-secondary);
		text-transform: uppercase;
	}
	.eyeline span {
		background: var(--color-accent-interactive);
		height: 2px;
		width: 1.8rem;
	}
	h1 {
		font-size: clamp(2.25rem, 4.6cqw, 4.2rem);
		font-weight: 700;
		line-height: 1.01;
		letter-spacing: -0.048em;
		color: var(--color-text-primary);
		margin: 0.9rem 0;
	}
	p {
		margin: 0;
		color: var(--color-text-secondary);
		font-size: 1rem;
		line-height: 1.5;
	}
	.intro p {
		max-width: 45ch;
		text-wrap: balance;
	}
	.links,
	.view,
	header,
	footer,
	.chapters {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		flex-wrap: wrap;
	}
	.links {
		margin-top: 1.35rem;
	}
	button {
		display: inline-flex;
		gap: 0.55rem;
		justify-content: center;
		align-items: center;
		padding: 0.6rem 1rem;
		min-height: 2.6rem;
		font: inherit;
		font-size: var(--text-sm);
		font-weight: 600;
		cursor: pointer;
		color: var(--color-text-primary);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-lg);
		background: var(--color-surface-glass);
	}
	button:hover {
		background: var(--color-surface-overlay);
		border-color: var(--color-text-muted);
	}
	.primary {
		color: var(--color-text-inverse);
		background: var(--color-text-primary);
		border-color: transparent;
	}
	.primary:hover {
		background: var(--color-accent-interactive);
		border-color: transparent;
	}
	.primary span {
		font-size: 1.1rem;
		line-height: 1;
	}
	.duration {
		color: var(--color-text-muted);
		font-variant-numeric: tabular-nums;
		font-size: var(--text-xs);
	}
	.view {
		margin-left: auto;
		align-self: end;
		flex-wrap: nowrap;
		padding: 1rem;
		white-space: nowrap;
		gap: 0.4rem;
	}
	.view button {
		min-height: 2.15rem;
		padding: 0.45rem 0.65rem;
		font-size: var(--text-xs);
	}
	.compact .copy {
		display: flex;
		align-items: center;
		gap: 1rem;
		flex-wrap: wrap;
		padding: 1rem 1.3rem;
	}
	.compact .links {
		margin: 0;
	}
	.compact p,
	.compact h1 {
		display: none;
	}
	.compact .view {
		align-self: center;
	}
	dialog {
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-2xl);
		padding: 0;
		color: var(--color-text-primary);
		background: var(--color-surface-card);
		width: min(64rem, 94vw, calc((94dvh - 15rem) * 16 / 9));
		min-width: min(28rem, 94vw);
		max-height: 94dvh;
		margin: auto;
		overflow: auto;
	}
	dialog::backdrop {
		background: var(--color-surface-scrim);
		backdrop-filter: blur(8px);
	}
	header,
	footer,
	.chapters,
	details {
		padding: 0.7rem 1rem;
	}
	header span,
	details {
		font-size: var(--text-sm);
		color: var(--color-text-muted);
	}
	header button,
	footer button {
		margin-left: auto;
		min-height: 2rem;
	}
	.reel {
		display: block;
		width: 100%;
		aspect-ratio: 16/9;
		background: var(--color-surface-bg);
	}
	.chapters {
		padding-top: 1rem;
		gap: 0.35rem;
	}
	.chapters button {
		flex: 1;
		min-height: 2rem;
		padding: 0.5rem;
	}
	.chapters [aria-current] {
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive-border);
	}
	footer p {
		flex: 1 1 20rem;
		font-size: var(--text-sm);
	}
	summary {
		cursor: pointer;
	}
	details {
		padding-bottom: 1rem;
	}
	ol {
		list-style: decimal;
		padding: 1rem;
	}
	@media (max-height: 780px) {
		dialog {
			width: min(94vw, calc((94dvh - 13rem) * 16 / 9));
		}
		header,
		footer,
		.chapters,
		details {
			padding: 0.45rem 0.8rem;
		}
		.chapters button,
		header button,
		footer button {
			padding: 0.35rem 0.6rem;
			min-height: 2rem;
		}
	}
	@media (max-height: 500px) {
		dialog {
			width: min(94vw, 40rem);
		}
		.reel {
			max-height: 40dvh;
			object-fit: contain;
		}
		header,
		footer,
		.chapters,
		details {
			padding: 0.35rem 0.65rem;
		}
	}
	@container (max-width:44rem) {
		.view {
			position: absolute;
			top: 0.4rem;
			right: 0;
			padding: 0.4rem;
		}
		.copy,
		.compact .copy {
			padding: 3.5rem 1rem 1.25rem;
		}
		.intro p {
			max-width: 34ch;
		}
		.eyeline {
			font-size: var(--text-2xs);
		}
		.field {
			opacity: 0.54;
		}
	}
</style>
