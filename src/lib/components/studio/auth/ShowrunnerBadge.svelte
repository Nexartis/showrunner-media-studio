<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	interface Props {
		/** The selected Showrunner name. `null` renders "Choose Showrunner". */
		name?: string | null;
		/** The site label, rendered only when the Showrunner has more than one site. */
		siteLabel?: string | null;
		envLabel: string;
		onOpen: () => void;
	}

	let { name = null, siteLabel = null, envLabel, onOpen }: Props = $props();
</script>

<button
	type="button"
	id="showrunner-badge-button"
	class="showrunner-badge"
	data-testid="showrunner-badge"
	aria-haspopup="dialog"
	aria-label={name
		? `Showrunner ${name}${siteLabel ? ` at ${siteLabel}` : ''} on ${envLabel}. Switch Showrunner.`
		: 'No Showrunner selected. Choose a Showrunner.'}
	title={name
		? `Switch Showrunner · ${name}${siteLabel ? ` · ${siteLabel}` : ''} · ${envLabel}`
		: 'Choose a Showrunner'}
	onclick={onOpen}
>
	{#if name}
		<span class="name">{name}</span>
		{#if siteLabel}
			<span class="sep" aria-hidden="true">·</span>
			<span class="site">{siteLabel}</span>
		{/if}
		<span class="sep" aria-hidden="true">·</span>
		<span class="env">{envLabel}</span>
	{:else}
		<span class="name">Choose Showrunner</span>
	{/if}
</button>

<style>
	.showrunner-badge {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		max-width: 20rem;
		min-height: 2rem;
		padding: 0.25rem 0.55rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		cursor: pointer;
	}
	.showrunner-badge:hover {
		border-color: var(--color-border-strong);
		color: var(--color-text-primary);
	}
	.showrunner-badge:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: var(--focus-ring-offset);
	}
	.name,
	.site {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.name {
		font-weight: var(--weight-semibold);
	}
	.site {
		color: var(--color-text-secondary);
		max-width: 8rem;
	}
	.sep,
	.env {
		color: var(--color-text-muted);
	}
	.env {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
	}
</style>
