<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { resolve } from '$app/paths';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import EnvironmentBadge from '../auth/EnvironmentBadge.svelte';
	import type { DeploymentStudioEnv, SelectedStudioEnv } from '../auth/types';
	import { projectKindLabel } from './studio-kind';

	import type { StudioPersistenceMode } from '$lib/local';

	interface Props {
		embedded: boolean;
		projectName: string;
		projectKind: string | undefined;
		saveState: 'loading' | 'saved' | 'saving' | 'error';
		persistenceMode: StudioPersistenceMode;
		openFocus: () => void;
		studioEnv?: SelectedStudioEnv;
		deploymentEnv?: DeploymentStudioEnv;
		authenticated?: boolean;
		userEmail?: string | null;
		onSwitchEnvironment?: () => void;
	}

	let {
		embedded,
		projectName,
		projectKind,
		saveState,
		persistenceMode,
		openFocus,
		studioEnv = 'local',
		deploymentEnv = studioEnv,
		authenticated = studioEnv === 'local',
		userEmail = null,
		onSwitchEnvironment
	}: Props = $props();
</script>

{#if !embedded}
	<header class="topbar">
		<a class="brand" href={resolve('/')} aria-label="Media Studio home">
			<span class="brand-mark" aria-hidden="true">M</span>
			<span><strong>MEDIA STUDIO</strong><small>SHOWRUNNER STUDIO</small></span>
		</a>
		<div class="topbar-center" aria-label="Current project">
			<span class="eyebrow">ACTIVE PROJECT</span>
			<strong>{projectName}</strong>
		</div>
		<div class="system-state">
			<EnvironmentBadge
				{studioEnv}
				{deploymentEnv}
				{authenticated}
				{userEmail}
				onSwitch={onSwitchEnvironment}
			/>
			<span
				class="save-dot"
				class:saving={saveState === 'saving'}
				class:error={saveState === 'error'}
			></span>
			<span
				>{saveState === 'saved'
					? `Saved · ${persistenceMode === 'host-sqlite' ? 'Host SQLite' : 'Browser vault'}`
					: saveState === 'saving'
						? 'Saving…'
						: saveState === 'error'
							? 'Storage unavailable · generation locked'
							: 'Opening storage…'}</span
			>
		</div>
	</header>
{:else}
	<div class="embedded-studio-toolbar">
		<div class="embedded-project-info">
			<span class="eyebrow">ACTIVE CLIP DRAFT:</span>
			<strong>{projectName}</strong>
			<span class="kind-tag">{projectKindLabel(projectKind)}</span>
		</div>
		<div class="embedded-storage-status">
			<span
				class="save-dot"
				class:saving={saveState === 'saving'}
				class:error={saveState === 'error'}
			></span>
			<span
				>{saveState === 'saved'
					? `Saved · ${persistenceMode === 'host-sqlite' ? 'Host SQLite' : 'Browser vault'}`
					: saveState === 'saving'
						? 'Saving…'
						: saveState === 'error'
							? 'Storage unavailable · generation locked'
							: 'Opening storage…'}</span
			>
		</div>
		<div class="embedded-view-toggle">
			<button
				type="button"
				class="btn-view-mode"
				onclick={openFocus}
				title="Switch to streamlined focus view"
			>
				<StudioIcon name="target" size={14} />
				<span>Focus View</span>
			</button>
		</div>
	</div>
{/if}

<style>
	.topbar {
		min-height: 66px;
		display: grid;
		grid-template-columns: 1fr minmax(18rem, 0.8fr) 1fr;
		align-items: center;
		gap: 1.5rem;
		padding: 0.7rem clamp(1rem, 3vw, 2.5rem);
		border-bottom: 1px solid var(--color-surface-overlay);
		background: rgba(10, 10, 12, 0.92);
		position: sticky;
		top: 0;
		z-index: 20;
		backdrop-filter: blur(16px);
	}
	.brand {
		display: flex;
		align-items: center;
		gap: 0.72rem;
		text-decoration: none;
	}
	.brand-mark {
		display: grid;
		place-items: center;
		width: 2.35rem;
		height: 2.35rem;
		border-radius: 0.65rem;
		color: var(--color-surface-bg);
		background: var(--color-accent-signal);
		font-weight: 950;
		box-shadow: 0 0 2rem rgba(201, 255, 74, 0.18);
	}
	.brand strong,
	.brand small {
		display: block;
	}
	.brand strong {
		font-size: 0.82rem;
		letter-spacing: 0.16em;
	}
	.brand small {
		color: var(--color-text-muted);
		font-size: 0.58rem;
		letter-spacing: 0.12em;
		margin-top: 0.13rem;
	}
	.topbar-center {
		text-align: center;
		min-width: 0;
	}
	.topbar-center strong {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.82rem;
	}
	.eyebrow {
		color: var(--color-text-muted);
		font-size: 0.6rem;
		font-weight: 800;
		letter-spacing: 0.16em;
	}
	.system-state {
		display: flex;
		justify-content: flex-end;
		align-items: center;
		gap: 0.6rem;
		color: var(--color-text-muted);
		font-size: 0.72rem;
	}
	.save-dot {
		width: 0.45rem;
		height: 0.45rem;
		border-radius: 50%;
		background: var(--color-status-ok);
		box-shadow: 0 0 0.8rem rgba(85, 217, 144, 0.6);
	}
	.save-dot.saving {
		background: var(--color-status-warn);
	}
	.save-dot.error {
		background: var(--color-status-danger);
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
		color: var(--color-text-faint);
		letter-spacing: 0.05em;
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
	.embedded-storage-status {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 12px;
		color: var(--color-text-muted);
	}
	.embedded-view-toggle {
		margin-left: auto;
		display: flex;
		align-items: center;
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
	button:focus-visible {
		outline: 3px solid var(--color-accent-signal);
		outline-offset: 3px;
	}
	@media (max-width: 780px) {
		.topbar {
			grid-template-columns: 1fr auto;
		}
		.topbar-center {
			display: none;
		}
		.system-state > span:not(.save-dot) {
			display: none;
		}
	}
</style>
