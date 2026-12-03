<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { resolve } from '$app/paths';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import EnvironmentBadge from '../auth/EnvironmentBadge.svelte';
	import type { DeploymentStudioEnv, SelectedStudioEnv } from '../auth/types';
	import { projectKindLabel } from './studio-kind';

	interface Props {
		embedded: boolean;
		projectName: string;
		projectKind: string | undefined;
		saveState: 'loading' | 'saved' | 'saving' | 'error';
		shareBusy: boolean;
		collaborationStatus: string;
		collaboratorCount: number;
		collaborationReadyToShare: boolean;
		collaborationActionLabel: string;
		shareWorkspace: () => void;
		retryCollaboration: () => void;
		openConsole: () => void;
		studioEnv?: SelectedStudioEnv;
		deploymentEnv?: DeploymentStudioEnv;
		authenticated?: boolean;
		userEmail?: string | null;
		onSwitch?: () => void;
	}

	let {
		embedded,
		projectName,
		projectKind,
		saveState,
		shareBusy,
		collaborationStatus,
		collaboratorCount,
		collaborationReadyToShare,
		collaborationActionLabel,
		shareWorkspace,
		retryCollaboration,
		openConsole,
		studioEnv = 'local',
		deploymentEnv = studioEnv,
		authenticated = studioEnv === 'local',
		userEmail = null,
		onSwitch
	}: Props = $props();
</script>

{#if !embedded}
	<header class="focus-header">
		<a class="focus-brand" href={resolve('/')} aria-label="Media Studio home">
			<span aria-hidden="true"><StudioIcon name="film" size={18} /></span>
			<strong>Showrunner Media Studio</strong>
		</a>
		<div class="focus-actions">
			<EnvironmentBadge {studioEnv} {deploymentEnv} {authenticated} {userEmail} {onSwitch} />
			<a class="review-queue-link" href={resolve('/review')}>Review queue</a>
			<span class="save-state" class:error={saveState === 'error'}>
				{saveState === 'saved'
					? 'Saved'
					: saveState === 'saving'
						? 'Saving…'
						: saveState === 'error'
							? 'Not saved'
							: 'Opening…'}
			</span>
			<button
				class="share-button"
				type="button"
				onclick={collaborationReadyToShare ? shareWorkspace : retryCollaboration}
				disabled={shareBusy || collaborationStatus === 'connecting'}
				aria-label={collaborationReadyToShare
					? `Share this workspace with collaborators · ${collaboratorCount} here`
					: 'Connect shared editing'}
			>
				<span
					class="collaboration-dot"
					class:connected={collaborationReadyToShare}
					aria-hidden="true"
				></span>
				{collaborationActionLabel}
			</button>
		</div>
	</header>
{:else}
	<div class="embedded-studio-toolbar">
		<div class="embedded-project-info">
			<span class="eyebrow">ACTIVE CLIP DRAFT:</span>
			<strong>{projectName}</strong>
			<span class="kind-tag">{projectKindLabel(projectKind)}</span>
		</div>
		<div class="embedded-actions">
			<span class="save-state" class:error={saveState === 'error'}>
				{saveState === 'saved'
					? 'Saved'
					: saveState === 'saving'
						? 'Saving…'
						: saveState === 'error'
							? 'Not saved'
							: 'Opening…'}
			</span>
			<button
				type="button"
				class="btn-view-mode"
				onclick={openConsole}
				title="Switch to full production console"
			>
				<StudioIcon name="sliders" size={14} />
				<span>Full Console</span>
			</button>
		</div>
	</div>
{/if}

<style>
	.focus-header {
		position: sticky;
		top: 0;
		z-index: 20;
		display: flex;
		align-items: center;
		justify-content: space-between;
		min-height: 64px;
		padding: 0.6rem max(1rem, calc((100vw - 880px) / 2));
		border-bottom: 1px solid var(--color-border-subtle);
		background: rgba(8, 8, 11, 0.94);
		backdrop-filter: blur(18px);
	}
	.focus-brand,
	.focus-actions {
		display: flex;
		align-items: center;
		gap: 0.7rem;
	}
	.focus-brand {
		color: inherit;
		font-size: 1rem;
		text-decoration: none;
	}
	.focus-brand > span {
		display: grid;
		place-items: center;
		width: 40px;
		height: 40px;
		border-radius: 12px;
		background: var(--color-accent-signal);
		color: var(--color-text-inverse);
		font-weight: 900;
	}
	.save-state {
		color: var(--color-status-ok);
		font-size: 0.875rem;
	}
	.save-state.error {
		color: var(--color-status-danger);
	}
	.review-queue-link,
	.share-button {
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
	.review-queue-link {
		display: inline-flex;
		align-items: center;
		min-height: 44px;
		box-sizing: border-box;
		text-decoration: none;
	}
	.share-button {
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
	}
	.collaboration-dot {
		grid-row: 1 / 3;
		width: 0.48rem;
		height: 0.48rem;
		border-radius: 50%;
		background: var(--color-status-warn);
	}
	.share-button .collaboration-dot {
		flex: 0 0 auto;
		background: var(--color-status-warn);
	}
	.share-button .collaboration-dot.connected {
		background: var(--color-status-ok);
		box-shadow: 0 0 0.7rem rgba(88, 217, 149, 0.38);
	}
	.embedded-studio-toolbar {
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 8px clamp(1rem, 2vw, 2rem);
		background: var(--color-surface-sunken);
		border-bottom: 1px solid var(--color-surface-raised);
		gap: 16px;
	}
	.embedded-project-info {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 13px;
	}
	.embedded-project-info .eyebrow {
		font-size: 10px;
		color: var(--color-text-muted);
		letter-spacing: 0.05em;
	}
	.eyebrow {
		color: var(--color-text-muted);
		font-size: 0.6rem;
		font-weight: 800;
		letter-spacing: 0.16em;
	}
	.kind-tag {
		font-size: 10px;
		font-weight: 700;
		background: rgba(56, 189, 248, 0.15);
		color: var(--color-accent-interactive);
		padding: 2px 6px;
		border-radius: 4px;
		text-transform: uppercase;
	}
	.embedded-actions {
		display: flex;
		align-items: center;
		gap: 0.8rem;
	}
	.btn-view-mode {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-secondary);
		border-radius: var(--radius-md);
		padding: 4px 10px;
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		gap: 5px;
		transition:
			background var(--duration-base) var(--ease-standard),
			color var(--duration-base) var(--ease-standard);
	}
	.btn-view-mode:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
		border-color: var(--color-border-strong);
	}
	button:focus-visible,
	a:focus-visible {
		outline: 3px solid var(--color-accent-signal);
		outline-offset: 3px;
	}
	@media (max-width: 680px) {
		.focus-header {
			padding-inline: 0.75rem;
		}
		.save-state {
			font-size: 0.78rem;
		}
	}
</style>
