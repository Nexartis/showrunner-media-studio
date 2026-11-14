<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type { StudioProjectKind } from '$lib/local/contracts';

	interface Props {
		generationMode: 'fixture' | 'live' | 'loading';
		projectKind?: StudioProjectKind;
	}

	let { generationMode, projectKind }: Props = $props();

	const isMicroDrama = $derived(projectKind === 'micro_drama');
</script>

<section class="page-intro" aria-labelledby="studio-title">
	<div>
		<p class="eyebrow accent">
			{isMicroDrama ? 'MICRO-DRAMA WORKSPACE' : 'BUMPER WORKSPACE'} · {generationMode === 'live'
				? 'LIVE MODE'
				: 'FIXTURE MODE'}
		</p>
		<h1 id="studio-title">
			{isMicroDrama
				? 'Production control for every micro-drama clip'
				: 'Production control for every bumper'}
		</h1>
		<p>Shape the brief, prove the rights, generate once, and hand off an approved master.</p>
	</div>
	<div class="profile-chip">
		<span>CHANNEL PROFILE</span><strong>1080p · 16:9 · 24 fps · up to 30s</strong>
	</div>
</section>

<style>
	.page-intro {
		display: flex;
		justify-content: space-between;
		align-items: flex-end;
		gap: 2rem;
		margin-bottom: 1.35rem;
	}
	.eyebrow {
		color: var(--color-text-muted);
		font-size: 0.6rem;
		font-weight: 800;
		letter-spacing: 0.16em;
	}
	.eyebrow.accent {
		color: var(--color-accent-signal);
	}
	h1 {
		margin: 0.25rem 0 0.2rem;
		font-size: clamp(1.55rem, 2.5vw, 2.45rem);
		letter-spacing: -0.035em;
	}
	.page-intro p:last-child {
		color: var(--color-text-muted);
		margin: 0;
		font-size: 0.88rem;
	}
	.profile-chip {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		padding: 0.72rem 0.9rem;
		border: 1px solid var(--color-surface-raised);
		border-radius: 0.65rem;
		background: var(--color-surface-inset);
	}
	.profile-chip span {
		color: var(--color-text-muted);
		font-size: 0.56rem;
		letter-spacing: 0.16em;
		font-weight: 800;
	}
	.profile-chip strong {
		font-size: 0.76rem;
	}
	@media (max-width: 780px) {
		.page-intro {
			align-items: flex-start;
			flex-direction: column;
			gap: 0.8rem;
		}
	}
</style>
