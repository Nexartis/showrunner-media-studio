<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import StudioIcon, { type StudioIconName } from '$lib/components/ui/StudioIcon.svelte';
	import type { DownloadQueueSummary } from '$lib/server/showrunner-downloads';
	import EnvironmentBadge from './auth/EnvironmentBadge.svelte';
	import ShowrunnerBadge from './auth/ShowrunnerBadge.svelte';
	import type { DesktopShowrunnerConnection } from './auth/DesktopShowrunnerConnectModal.svelte';
	import type { DeploymentStudioEnv, SelectedStudioEnv, SelectionView } from './auth/types';
	import type { ShowrunnerStation, ShowrunnerStationDef } from './ShowrunnerMediaStudio.svelte';

	export interface DockRuntimeHealth {
		state: 'checking' | 'ok' | 'degraded' | 'offline';
		runtime?: string;
		environment?: string;
		platform?: string;
		hardwareAcceleration?: 'videotoolbox' | 'nvenc' | 'vaapi' | 'software' | 'unknown';
		checkedAt?: string;
	}

	interface Props {
		stations: readonly ShowrunnerStationDef[];
		currentStation: ShowrunnerStation;
		studioEnv: SelectedStudioEnv;
		deploymentEnv: DeploymentStudioEnv;
		authenticated: boolean;
		userEmail: string | null;
		remote: boolean;
		selected: SelectionView | null;
		envLabel: string;
		desktopConnection: DesktopShowrunnerConnection | null;
		downloadSummary: DownloadQueueSummary | null;
		health: DockRuntimeHealth;
		healthLabel: string;
		accelerationLabel: { text: string; title: string };
		compact?: boolean;
		onSelectStation: (station: ShowrunnerStation) => void;
		onOpenPalette: () => void;
		onOpenSwitcher: () => void;
		onOpenPicker: () => void;
		onOpenDesktopConnect: () => void;
		onOpenDownloads: () => void;
		onToggleCompact?: () => void;
		codriveOpen?: boolean;
		codriveAgentConnected?: boolean;
		codrivePendingPrompts?: number;
		onToggleCodrive?: () => void;
	}

	let {
		stations,
		currentStation,
		studioEnv,
		deploymentEnv,
		authenticated,
		userEmail,
		remote,
		selected,
		envLabel,
		desktopConnection,
		downloadSummary,
		health,
		healthLabel,
		accelerationLabel,
		compact = false,
		onSelectStation,
		onOpenPalette,
		onOpenSwitcher,
		onOpenPicker,
		onOpenDesktopConnect,
		onOpenDownloads,
		onToggleCompact,
		codriveOpen = false,
		codriveAgentConnected = false,
		codrivePendingPrompts = 0,
		onToggleCodrive
	}: Props = $props();

	const STATION_ICON: Record<string, StudioIconName> = {
		inbox: 'inbox',
		branding: 'tag',
		compiler: 'layers',
		master: 'send',
		signal: 'file-text',
		settings: 'sliders'
	};

	let runtimePopoverOpen = $state(false);
	let barEl = $state<HTMLElement | null>(null);

	const activeDownloadCount = $derived(
		downloadSummary ? downloadSummary.activeCount + downloadSummary.queuedCount : 0
	);

	const isQuarantinedDjMix = $derived(currentStation === 'dj-mix');

	const codrivePendingLabel = $derived(
		codrivePendingPrompts > 9 ? '9+' : String(codrivePendingPrompts)
	);

	const codriveAriaLabel = $derived.by(() => {
		const parts: string[] = ['Toggle Agent OS Co-Drive'];
		if (codrivePendingPrompts > 0) {
			parts.push(
				`${codrivePendingPrompts} pending ${codrivePendingPrompts === 1 ? 'approval' : 'approvals'}`
			);
		}
		if (codriveAgentConnected) {
			parts.push('external MCP agent connected');
		}
		return parts.join(' — ');
	});

	const codriveTitle = $derived.by(() => {
		const details: string[] = [];
		if (codrivePendingPrompts > 0) {
			details.push(
				`${codrivePendingPrompts} pending ${codrivePendingPrompts === 1 ? 'approval' : 'approvals'}`
			);
		}
		if (codriveAgentConnected) {
			details.push('external MCP agent connected');
		}
		return details.length > 0
			? `Agent OS Co-Drive — ${details.join(' · ')} (⌘.)`
			: 'Agent OS Co-Drive (⌘.)';
	});

	function handleWindowClick(event: MouseEvent): void {
		if (!runtimePopoverOpen) return;
		const target = event.target as Node | null;
		if (barEl && target && !barEl.contains(target)) {
			runtimePopoverOpen = false;
		}
	}

	function handleWindowKeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape' && runtimePopoverOpen) {
			event.preventDefault();
			runtimePopoverOpen = false;
			barEl?.querySelector<HTMLElement>('.runtime-dot-btn')?.focus();
		}
	}

	onMount(() => {
		if (typeof window === 'undefined') return;
		window.addEventListener('click', handleWindowClick);
		window.addEventListener('keydown', handleWindowKeydown);
		return () => {
			window.removeEventListener('click', handleWindowClick);
			window.removeEventListener('keydown', handleWindowKeydown);
		};
	});

	function selectStation(stationId: ShowrunnerStation): void {
		onSelectStation(stationId);
		runtimePopoverOpen = false;
	}
</script>

<!-- Permanent, zero-occlusion in-flow Studio Top Bar -->
<div
	class="dock-stage"
	class:compact
	class:popover-open={runtimePopoverOpen}
	data-dock-state={compact ? 'compact' : 'docked'}
>
	<header bind:this={barEl} class="master-header">
		<!-- Left: Brand mark + Env badge -->
		<div class="brand-block">
			<a
				href={resolve('/')}
				class="brand-link"
				aria-label="Media Studio — Show Compiler"
				onclick={(event) => {
					event.preventDefault();
					selectStation('compiler');
				}}
			>
				<div class="brand-avatar" aria-hidden="true">
					<img src="/assets/channel-logo.png" alt="" class="brand-logo-img" />
				</div>
				{#if !compact}
					<span class="brand-title">Media Studio</span>
				{/if}
			</a>
			<EnvironmentBadge
				{studioEnv}
				{deploymentEnv}
				{authenticated}
				{userEmail}
				onSwitch={onOpenSwitcher}
			/>
		</div>

		<!-- Center: 6 Canonical Workstation Tabs -->
		<nav class="master-station-nav" aria-label="Showrunner workstation stations">
			{#each stations as station (station.id)}
				<button
					type="button"
					class="station-nav-btn"
					class:active={currentStation === station.id}
					data-oaei-target={`station-${station.id}`}
					aria-current={currentStation === station.id ? 'page' : undefined}
					aria-keyshortcuts={station.hotkey || undefined}
					aria-label={station.label}
					onclick={() => selectStation(station.id)}
					title={station.hotkey ? `${station.title} (${station.hotkey})` : station.title}
				>
					<span class="station-icon" aria-hidden="true">
						<StudioIcon name={STATION_ICON[station.id] ?? 'layers'} size={compact ? 13 : 14} />
					</span>
					<span class="btn-text">{station.label}</span>
					{#if currentStation === station.id}
						<span class="active-bar" aria-hidden="true"></span>
					{/if}
				</button>
			{/each}

			{#if isQuarantinedDjMix}
				<span class="quarantine-pill" aria-current="page" title="Quarantined App 2 workstation">
					<StudioIcon name="sliders" size={12} />
					<span>DJ Mix</span>
				</span>
			{/if}
		</nav>

		<!-- Right: Showrunner connect, live downloads, Co-Drive, Command Palette, Runtime & Density -->
		<div class="dock-utilities">
			{#if remote && authenticated}
				<ShowrunnerBadge
					name={selected?.name ?? null}
					siteLabel={selected?.siteLabel ?? null}
					{envLabel}
					onOpen={onOpenPicker}
				/>
			{:else if !remote}
				<button
					type="button"
					class="desktop-showrunner-pill"
					class:connected={Boolean(desktopConnection?.connected) && !desktopConnection?.needsReconnect}
					class:needs-reconnect={Boolean(desktopConnection?.needsReconnect)}
					data-testid="desktop-showrunner-button"
					onclick={onOpenDesktopConnect}
					title={desktopConnection?.needsReconnect
						? `Session expired for ${desktopConnection.email ?? 'Showrunner'} — click to sign in and resume syncing`
						: desktopConnection?.connected
							? `Connected to ${desktopConnection.showrunnerName ?? desktopConnection.showrunnerBaseUrl} — click to switch Showrunner`
							: 'Connect to your Showrunner'}
				>
					<span class="conn-dot" aria-hidden="true"></span>
					<span class="conn-label">
						{desktopConnection?.needsReconnect
							? 'Reconnect'
							: desktopConnection?.connected
								? (desktopConnection.showrunnerName ?? desktopConnection.showrunnerBaseUrl)
								: 'Connect'}
					</span>
				</button>

				{#if activeDownloadCount > 0 && downloadSummary}
					<button
						type="button"
						class="download-activity-pill"
						onclick={onOpenDownloads}
						title="Open live video download monitor"
					>
						<StudioIcon name="download" size={12} />
						<span>
							{downloadSummary.activeCount}/{activeDownloadCount}
							{#if downloadSummary.overallPercent !== null}
								· {downloadSummary.overallPercent.toFixed(0)}%
							{/if}
						</span>
					</button>
				{/if}
			{/if}

			{#if !remote && onToggleCodrive}
				<button
					type="button"
					class="dock-icon-btn codrive-btn"
					class:active={codriveOpen}
					class:live={codriveAgentConnected}
					class:has-pending={codrivePendingPrompts > 0}
					data-testid="dock-codrive-button"
					data-oaei-target="dock-codrive-trigger"
					aria-label={codriveAriaLabel}
					aria-pressed={codriveOpen}
					onclick={onToggleCodrive}
					title={codriveTitle}
				>
					<StudioIcon name="sparkles" size={14} />
					{#if !compact}
						<span class="utility-label">Co-Drive</span>
					{/if}
					{#if codrivePendingPrompts > 0}
						<span
							class="codrive-pending-badge"
							data-testid="dock-codrive-pending-badge"
							aria-hidden="true"
						>
							{codrivePendingLabel}
						</span>
					{:else if codriveAgentConnected}
						<span class="codrive-live-dot" aria-hidden="true"></span>
					{/if}
				</button>
			{/if}

			<button
				type="button"
				class="dock-icon-btn palette-trigger"
				aria-label="Open command palette"
				onclick={onOpenPalette}
				title="Search stations, tabs, and actions (⌘K)"
			>
				<StudioIcon name="search" size={13} />
				<kbd>⌘K</kbd>
			</button>

			<!-- Runtime status indicator + popover -->
			<div class="runtime-anchor">
				<span class="sr-only" aria-live="polite" aria-atomic="true">{healthLabel}</span>
				<button
					type="button"
					class="dock-icon-btn runtime-dot-btn {health.state}"
					aria-label={`${healthLabel} — inspect runtime details`}
					aria-expanded={runtimePopoverOpen}
					onclick={() => (runtimePopoverOpen = !runtimePopoverOpen)}
					title={`${healthLabel} (${accelerationLabel.text})`}
				>
					<span class="pulse-dot" aria-hidden="true"></span>
				</button>

				{#if runtimePopoverOpen}
					<div class="runtime-popover" role="region" aria-label="Runtime details">
						<div class="popover-row">
							<span class="popover-label">Status</span>
							<strong class="popover-value {health.state}">{healthLabel}</strong>
						</div>
						<div class="popover-row">
							<span class="popover-label">Encoder</span>
							<span
								class="hardware-pill"
								class:unknown={health.hardwareAcceleration === 'unknown' ||
									!health.hardwareAcceleration}
								title={accelerationLabel.title}
							>
								{accelerationLabel.text}
							</span>
						</div>
						{#if health.platform}
							<div class="popover-row">
								<span class="popover-label">Host</span>
								<span class="popover-mono">{health.platform}</span>
							</div>
						{/if}
						<div class="popover-row">
							<span class="popover-label">Checked</span>
							<span class="popover-mono">
								{health.checkedAt ? health.checkedAt.slice(11, 19) + ' UTC' : 'Pending'}
							</span>
						</div>
					</div>
				{/if}
			</div>

			{#if onToggleCompact}
				<button
					type="button"
					class="dock-icon-btn compact-btn"
					class:active={compact}
					data-testid="dock-compact-button"
					aria-label={compact ? 'Expand top navigation bar' : 'Compact top navigation bar'}
					aria-pressed={compact}
					onclick={onToggleCompact}
					title={compact ? 'Standard top bar (⌘\\)' : 'Compact top bar (⌘\\)'}
				>
					<span class="compact-chevron" class:flipped={!compact} aria-hidden="true">
						<StudioIcon name="chevron-down" size={13} />
					</span>
				</button>
			{/if}
		</div>
	</header>
</div>

<style>
	.dock-stage {
		position: relative;
		z-index: var(--z-chrome);
		flex-shrink: 0;
		width: 100%;
		background: var(--color-surface-sunken);
		border-bottom: 1px solid var(--color-border-subtle);
	}

	.dock-stage.popover-open {
		z-index: var(--z-popover);
	}

	.master-header {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		align-items: center;
		gap: var(--space-3);
		height: var(--shell-topbar-height);
		padding: 0 var(--space-3);
		width: 100%;
	}

	.dock-stage.compact .master-header {
		height: 32px;
		padding: 0 var(--space-2);
		gap: var(--space-2);
	}

	.brand-block {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		flex-shrink: 0;
	}

	.brand-link {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		color: var(--color-text-primary);
		text-decoration: none;
		padding: 2px 6px 2px 2px;
		border-radius: var(--radius-md);
		transition: background-color var(--duration-fast) var(--ease-standard);
	}

	.brand-link:hover {
		background: var(--color-surface-overlay);
	}

	.brand-avatar {
		width: 24px;
		height: 24px;
		border-radius: var(--radius-md);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-strong);
		display: flex;
		align-items: center;
		justify-content: center;
		overflow: hidden;
		flex-shrink: 0;
	}

	.dock-stage.compact .brand-avatar {
		width: 20px;
		height: 20px;
	}

	.brand-logo-img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	.brand-title {
		font-size: var(--text-xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-tight);
		color: var(--color-text-primary);
		white-space: nowrap;
	}

	.master-station-nav {
		display: flex;
		align-items: stretch;
		justify-content: center;
		gap: 2px;
		height: 100%;
		min-width: 0;
		overflow-x: auto;
		scrollbar-width: none;
	}

	.master-station-nav::-webkit-scrollbar {
		display: none;
	}

	.station-nav-btn {
		position: relative;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 0 11px;
		height: 100%;
		border: 0;
		background: transparent;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		white-space: nowrap;
		cursor: pointer;
		flex-shrink: 0;
		transition:
			color var(--duration-fast) var(--ease-standard),
			background-color var(--duration-fast) var(--ease-standard);
	}

	.dock-stage.compact .station-nav-btn {
		padding: 0 8px;
		gap: 5px;
		font-size: var(--text-2xs);
	}

	.station-nav-btn:hover {
		color: var(--color-text-primary);
		background: var(--color-surface-tint-subtle);
	}

	.station-nav-btn.active {
		color: var(--color-text-primary);
		font-weight: var(--weight-semibold);
		background: var(--color-surface-tint-subtle);
	}

	.station-icon {
		display: inline-flex;
		align-items: center;
		color: var(--color-text-faint);
		transition: color var(--duration-fast) var(--ease-standard);
	}

	.station-nav-btn:hover .station-icon {
		color: var(--color-text-secondary);
	}

	.station-nav-btn.active .station-icon {
		color: var(--color-accent-interactive);
	}

	.active-bar {
		position: absolute;
		left: 8px;
		right: 8px;
		bottom: 0;
		height: 2px;
		border-radius: var(--radius-full) var(--radius-full) 0 0;
		background: var(--color-accent-interactive);
	}

	.quarantine-pill {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		align-self: center;
		margin-left: 6px;
		padding: 3px 8px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		white-space: nowrap;
	}

	.dock-utilities {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		flex-shrink: 0;
	}

	.desktop-showrunner-pill {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		height: 28px;
		padding: 0 10px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		cursor: pointer;
		max-width: 11.5rem;
		transition:
			background-color var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard);
	}

	.dock-stage.compact .desktop-showrunner-pill {
		height: 24px;
		padding: 0 8px;
		font-size: var(--text-2xs);
	}

	.desktop-showrunner-pill:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.desktop-showrunner-pill.connected {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}

	.desktop-showrunner-pill.needs-reconnect {
		border-color: var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}

	.conn-dot {
		width: 6px;
		height: 6px;
		border-radius: var(--radius-full);
		background: currentColor;
		flex-shrink: 0;
	}

	.conn-label {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.download-activity-pill {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		height: 28px;
		padding: 0 9px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		font-variant-numeric: tabular-nums;
		cursor: pointer;
		white-space: nowrap;
	}

	.dock-stage.compact .download-activity-pill {
		height: 24px;
		font-size: var(--text-2xs);
	}

	.dock-icon-btn {
		position: relative;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		height: 28px;
		min-width: 28px;
		padding: 0 8px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		cursor: pointer;
		white-space: nowrap;
		transition:
			background-color var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard);
	}

	.dock-stage.compact .dock-icon-btn {
		height: 24px;
		min-width: 24px;
		padding: 0 6px;
		font-size: var(--text-2xs);
	}

	.dock-icon-btn:hover {
		background: var(--color-surface-overlay);
		border-color: var(--color-border-strong);
		color: var(--color-text-primary);
	}

	.dock-icon-btn.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}

	.utility-label {
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
	}

	.codrive-live-dot {
		width: 6px;
		height: 6px;
		border-radius: var(--radius-full);
		background: var(--color-status-ok);
	}

	.codrive-pending-badge {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 16px;
		height: 16px;
		padding: 0 4px;
		border-radius: var(--radius-full);
		background: var(--color-status-warn);
		color: var(--color-text-on-accent);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		font-variant-numeric: tabular-nums;
		line-height: 1;
		flex-shrink: 0;
	}

	.dock-stage.compact .codrive-pending-badge {
		min-width: 14px;
		height: 14px;
		padding: 0 3px;
	}

	.palette-trigger kbd {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}

	.runtime-anchor {
		position: relative;
		display: inline-flex;
		align-items: center;
	}

	.runtime-dot-btn {
		padding: 0;
		width: 28px;
	}

	.dock-stage.compact .runtime-dot-btn {
		width: 24px;
	}

	.pulse-dot {
		width: 8px;
		height: 8px;
		border-radius: var(--radius-full);
		background: var(--color-text-faint);
	}

	.runtime-dot-btn.ok .pulse-dot {
		background: var(--color-status-ok);
	}

	.runtime-dot-btn.checking .pulse-dot,
	.runtime-dot-btn.degraded .pulse-dot {
		background: var(--color-status-warn);
	}

	.runtime-dot-btn.offline .pulse-dot {
		background: var(--color-status-danger);
	}

	.runtime-popover {
		position: absolute;
		top: calc(100% + 8px);
		right: 0;
		width: 230px;
		padding: var(--space-3);
		border-radius: var(--radius-xl);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-glass-strong);
		backdrop-filter: blur(18px);
		box-shadow: var(--shadow-lg);
		z-index: var(--z-popover);
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.popover-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		font-size: var(--text-xs);
	}

	.popover-label {
		color: var(--color-text-muted);
	}

	.popover-value {
		color: var(--color-text-primary);
		font-weight: var(--weight-semibold);
	}

	.popover-value.ok {
		color: var(--color-status-ok);
	}

	.popover-value.degraded,
	.popover-value.checking {
		color: var(--color-status-warn);
	}

	.popover-value.offline {
		color: var(--color-status-danger);
	}

	.popover-mono {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
	}

	.hardware-pill {
		padding: 1px 6px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
	}

	.hardware-pill.unknown {
		border-color: var(--color-border-subtle);
		background: var(--color-surface-raised);
		color: var(--color-text-muted);
	}

	.compact-chevron {
		display: inline-flex;
		align-items: center;
		transition: transform var(--duration-fast) var(--ease-standard);
	}

	.compact-chevron.flipped {
		transform: rotate(180deg);
	}

	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}

	@media (max-width: 1180px) {
		.brand-title,
		.utility-label {
			display: none;
		}
		.station-nav-btn {
			padding: 0 8px;
		}
	}

	@media (max-width: 920px) {
		.station-nav-btn .btn-text {
			display: none;
		}
		.station-nav-btn {
			padding: 0 10px;
		}
	}

	@media print {
		.dock-stage {
			display: none !important;
		}
	}
</style>
