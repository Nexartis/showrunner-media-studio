<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { resolve } from '$app/paths';

	import type { StudioClipLink } from '$lib/local';

	interface Props {
		episodeTitle: string;
		clips: StudioClipLink[];
		currentId: string;
		busy: boolean;
		hydrated: boolean;
		setEpisodeTitle: (value: string) => void;
		addNextClip: () => void;
	}

	let { episodeTitle, clips, currentId, busy, hydrated, setEpisodeTitle, addNextClip }: Props =
		$props();
</script>

<section class="episode-bar" aria-label="Episode clips">
	<div>
		<span>EPISODE</span>
		<input
			aria-label="Episode title"
			value={episodeTitle}
			oninput={(event) => setEpisodeTitle(event.currentTarget.value)}
			placeholder="Untitled micro-drama"
		/>
	</div>
	<nav aria-label="Clip sequence">
		{#each clips as clip (clip.id)}
			<a
				class:active={clip.id === currentId}
				aria-current={clip.id === currentId ? 'page' : undefined}
				href={resolve(`/?project=${encodeURIComponent(clip.id)}`)}>Clip {clip.clipNumber}</a
			>
		{/each}
		<button type="button" onclick={addNextClip} disabled={busy || !hydrated}>+ Next clip</button>
	</nav>
</section>

<style>
	.episode-bar {
		border: 1px solid var(--color-border-strong);
		border-radius: 18px;
		background: var(--color-surface-inset);
		box-shadow: 0 18px 70px rgba(0, 0, 0, 0.28);
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		margin-bottom: 1rem;
		padding: 0.85rem;
	}
	.episode-bar > div {
		min-width: 0;
	}
	.episode-bar > div > span {
		display: block;
		color: var(--color-text-muted);
		font-size: 0.75rem;
		font-weight: 800;
		letter-spacing: 0.1em;
	}
	.episode-bar input {
		border: 0;
		background: transparent;
		padding: 0.25rem 0;
		font-size: 1rem;
		font-weight: 750;
	}
	input {
		width: 100%;
		min-height: 44px;
		border: 1px solid var(--color-border-strong);
		border-radius: 10px;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		padding: 0.75rem;
		font-size: 1rem;
		line-height: 1.5;
		resize: vertical;
	}
	.episode-bar nav {
		display: flex;
		gap: 0.45rem;
		flex-wrap: wrap;
		justify-content: flex-end;
	}
	.episode-bar button,
	.episode-bar a {
		min-height: 44px;
		border: 1px solid var(--color-border-strong);
		border-radius: 10px;
		background: var(--color-surface-card);
		color: var(--color-text-primary);
		padding: 0.65rem 0.9rem;
		font-size: 0.875rem;
		font-weight: 700;
		cursor: pointer;
	}
	.episode-bar a {
		display: grid;
		place-items: center;
		min-width: 70px;
		text-decoration: none;
	}
	.episode-bar a.active {
		border-color: var(--color-accent-signal);
		color: var(--color-accent-signal);
	}
	input:focus {
		border-color: var(--color-accent-signal);
		outline: 2px solid rgba(201, 255, 74, 0.12);
	}
	input:focus-visible,
	button:focus-visible,
	a:focus-visible {
		outline: 3px solid var(--color-accent-signal);
		outline-offset: 3px;
	}
	@media (max-width: 680px) {
		.episode-bar,
		.episode-bar nav {
			align-items: flex-start;
			flex-direction: column;
		}
	}
</style>
