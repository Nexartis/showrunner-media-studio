<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import {
		envBadgeAriaLabel,
		envBadgeLabel,
		envPlaneName
	} from './environment';
	import type { DeploymentStudioEnv, SelectedStudioEnv } from './types';

	interface Props {
		studioEnv: SelectedStudioEnv;
		deploymentEnv?: DeploymentStudioEnv;
		authenticated: boolean;
		userEmail?: string | null;
		/** Opens the environment switcher. Local renders a static badge. */
		onSwitch?: () => void;
	}

	let {
		studioEnv,
		deploymentEnv = studioEnv,
		authenticated,
		userEmail = null,
		onSwitch
	}: Props = $props();

	const label = $derived(envBadgeLabel(studioEnv));
	const aria = $derived(envBadgeAriaLabel({ studioEnv, deploymentEnv, authenticated }));
	const isLocal = $derived(studioEnv === 'local');
	const title = $derived(
		isLocal
			? 'Local workspace — no remote environment to switch.'
			: `${envPlaneName(studioEnv)} plane · ${authenticated ? `signed in${userEmail ? ` as ${userEmail}` : ''}` : 'signed out'} · click to switch`
	);
</script>

{#if isLocal}
	<span class="env-badge local" data-testid="env-badge" aria-label={aria} title={title}>
		{label}
	</span>
{:else}
	<button
		type="button"
		class="env-badge remote"
		class:dev={studioEnv === 'dev'}
		class:prod={studioEnv === 'prod'}
		data-testid="env-badge"
		aria-label={aria}
		aria-haspopup="dialog"
		title={title}
		onclick={() => onSwitch?.()}
	>
		{label}
	</button>
{/if}

<style>
	.env-badge {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 3.1rem;
		min-height: 1.6rem;
		padding: 0.15rem 0.45rem;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-muted);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
		line-height: var(--leading-none);
		white-space: nowrap;
	}
	.env-badge.remote {
		cursor: pointer;
	}
	.env-badge.dev {
		color: var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
	}
	.env-badge.prod {
		color: var(--color-env-prod);
		background: var(--color-env-prod-soft);
		border-color: var(--color-env-prod-border);
	}
	.env-badge.remote:hover {
		border-color: var(--color-border-strong);
	}
	.env-badge.remote:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: var(--focus-ring-offset);
	}
	@media (prefers-reduced-motion: no-preference) {
		.env-badge.remote {
			transition:
				border-color var(--duration-base) var(--ease-standard),
				background var(--duration-base) var(--ease-standard);
		}
	}
</style>
