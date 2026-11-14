<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type { StudioProjectKind } from '$lib/local';

	interface Props {
		projectKind: StudioProjectKind | undefined;
		hydrated: boolean;
		setProjectKind: (kind: 'bumper' | 'micro_drama') => void;
	}

	let { projectKind, hydrated, setProjectKind }: Props = $props();
</script>

<section class="focus-intro" aria-labelledby="studio-title">
	<div class="kind-switch" aria-label="What are you making?">
		<button
			type="button"
			disabled={!hydrated}
			aria-pressed={(projectKind ?? 'bumper') === 'bumper'}
			class:active={(projectKind ?? 'bumper') === 'bumper'}
			onclick={() => setProjectKind('bumper')}>Bumper</button
		>
		<button
			type="button"
			disabled={!hydrated}
			aria-pressed={projectKind === 'micro_drama'}
			class:active={projectKind === 'micro_drama'}
			onclick={() => setProjectKind('micro_drama')}>Micro-drama</button
		>
	</div>
	<h1 id="studio-title">Create your next clip</h1>
	<p>
		{projectKind === 'micro_drama'
			? 'Build an episode one clear 30-second moment at a time.'
			: 'Make a short channel moment with one clear visual idea.'}
	</p>
</section>

<style>
	.focus-intro {
		padding: 2rem 0 1.4rem;
		text-align: center;
	}
	.kind-switch {
		display: inline-grid;
		grid-template-columns: 1fr 1fr;
		padding: 4px;
		border: 1px solid var(--color-border-strong);
		border-radius: 14px;
		background: var(--color-surface-inset);
	}
	.kind-switch button {
		min-width: 132px;
		min-height: 44px;
		border: 0;
		border-radius: 10px;
		background: transparent;
		color: var(--color-text-muted);
		font-size: 0.94rem;
		font-weight: 750;
		cursor: pointer;
	}
	.kind-switch button.active {
		background: var(--color-text-primary);
		color: var(--color-text-inverse);
	}
	.focus-intro h1 {
		margin: 1.1rem 0 0.45rem;
		font-size: clamp(2rem, 6vw, 3.3rem);
		letter-spacing: -0.055em;
	}
	.focus-intro p {
		margin: 0;
		color: var(--color-text-muted);
		font-size: 1rem;
		line-height: 1.55;
	}
	button:focus-visible {
		outline: 3px solid var(--color-accent-signal);
		outline-offset: 3px;
	}
	@media (max-width: 680px) {
		.kind-switch {
			width: 100%;
		}
		.kind-switch button {
			min-width: 0;
		}
	}
</style>
