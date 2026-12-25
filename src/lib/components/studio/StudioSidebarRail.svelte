<!-- SPDX-License-Identifier: MIT -->
<!-- Copyright (c) 2026 Nexartis, LLC. All rights reserved. -->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import StudioIcon, { type StudioIconName } from '$lib/components/ui/StudioIcon.svelte';
	import {
		DEFAULT_STUDIO_MONITOR_HEIGHT,
		DEFAULT_THEATER_MONITOR_HEIGHT,
		UI_DENSITY_PRESETS,
		UI_FONT_SCALES,
		studioLayout,
		type CompilerMonitorMode
	} from '$lib/studio/workspace-preferences.svelte';
	import type { DownloadQueueSummary } from '$lib/server/showrunner-downloads';
	import { envBadgeLabel } from './auth/environment';
	import type { DesktopShowrunnerConnection } from './auth/DesktopShowrunnerConnectModal.svelte';
	import type { SelectedStudioEnv, SelectionView } from './auth/types';
	import type { ShowrunnerStation, ShowrunnerStationDef } from './ShowrunnerMediaStudio.svelte';
	interface DockRuntimeHealth {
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
		expanded: boolean;
		onToggleExpanded: () => void;
		onSelectStation: (station: ShowrunnerStation) => void;
		onOpenPalette: () => void;
		onOpenSwitcher: () => void;
		onOpenPicker: () => void;
		onOpenDesktopConnect: (opts?: { forceAuth?: boolean }) => void;
		onOpenDownloads: () => void;
	}

	let {
		stations,
		currentStation,
		studioEnv,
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
		expanded,
		onToggleExpanded,
		onSelectStation,
		onOpenPalette,
		onOpenSwitcher,
		onOpenPicker,
		onOpenDesktopConnect,
		onOpenDownloads
	}: Props = $props();

	let displayPopoverOpen = $state(false);
	let railEl = $state<HTMLElement | null>(null);

	const STATION_ICON: Partial<Record<ShowrunnerStation, StudioIconName>> = {
		inbox: 'inbox',
		branding: 'tag',
		compiler: 'film',
		master: 'send',
		signal: 'radio',
		settings: 'settings',
		'dj-mix': 'sliders'
	};

	const SHORT_LABEL: Partial<Record<ShowrunnerStation, string>> = {
		inbox: 'Inbox & Sync',
		branding: 'Brand & Label',
		compiler: 'Show Compiler',
		master: 'Master & Deliver',
		signal: 'SIGNAL',
		settings: 'Settings'
	};

	const workflowStations = $derived(stations.filter((s) => s.id !== 'settings'));
	const settingsStation = $derived(stations.find((s) => s.id === 'settings'));
	const isQuarantinedDjMix = $derived(currentStation === 'dj-mix');

	const activeDownloadCount = $derived(
		downloadSummary ? downloadSummary.activeCount + downloadSummary.queuedCount : 0
	);

	const activePresetLabel = $derived(
		UI_DENSITY_PRESETS.find((p) => p.id === studioLayout.preset)?.shortLabel ?? 'Studio'
	);

	const envTag = $derived(envBadgeLabel(studioEnv));

	const accountConnected = $derived(
		remote
			? authenticated
			: Boolean(desktopConnection?.connected) && !desktopConnection?.needsReconnect
	);

	const accountNeedsReconnect = $derived(!remote && Boolean(desktopConnection?.needsReconnect));

	const accountLabel = $derived.by(() => {
		if (remote) {
			if (!authenticated) return 'Switch environment';
			if (!selected) return 'Choose Showrunner';
			return selected.siteLabel ? `${selected.name} · ${selected.siteLabel}` : selected.name;
		}
		if (desktopConnection?.needsReconnect) return 'Reconnect';
		if (desktopConnection?.connected) {
			return desktopConnection.showrunnerName ?? desktopConnection.showrunnerBaseUrl ?? 'Connected';
		}
		return 'Connect';
	});

	const accountTitle = $derived.by(() => {
		if (remote) {
			if (!authenticated) return `Switch environment (${envLabel})`;
			return `${accountLabel} (${envTag}) — switch Showrunner${userEmail ? ' · ' + userEmail : ''}`;
		}
		if (desktopConnection?.needsReconnect) {
			return `Session expired for ${desktopConnection.email ?? 'Showrunner'} — click to reconnect`;
		}
		if (desktopConnection?.connected) {
			return `Connected to ${desktopConnection.showrunnerName ?? desktopConnection.showrunnerBaseUrl} (${envTag}) — click to switch`;
		}
		return `Local workspace · Connect to your Showrunner (${envTag})`;
	});

	function handleAccountClick(): void {
		displayPopoverOpen = false;
		if (remote) {
			if (authenticated) onOpenPicker();
			else onOpenSwitcher();
		} else {
			onOpenDesktopConnect();
		}
	}

	function selectStation(id: ShowrunnerStation): void {
		displayPopoverOpen = false;
		onSelectStation(id);
	}

	function setMonitorMode(mode: CompilerMonitorMode): void {
		studioLayout.patchCompiler({
			monitorMode: mode,
			...(mode === 'theater' && studioLayout.compiler.monitorHeight < DEFAULT_THEATER_MONITOR_HEIGHT
				? { monitorHeight: DEFAULT_THEATER_MONITOR_HEIGHT }
				: {}),
			...(mode === 'standard' ? { monitorHeight: DEFAULT_STUDIO_MONITOR_HEIGHT } : {})
		});
	}

	function handleWindowClick(event: MouseEvent): void {
		if (!displayPopoverOpen || !railEl) return;
		if (!railEl.contains(event.target as Node)) {
			displayPopoverOpen = false;
		}
	}

	function handleWindowKey(event: KeyboardEvent): void {
		if (event.key === 'Escape' && displayPopoverOpen) {
			event.preventDefault();
			event.stopPropagation();
			displayPopoverOpen = false;
		}
	}

	onMount(() => {
		window.addEventListener('mousedown', handleWindowClick);
		window.addEventListener('keydown', handleWindowKey, true);
	});

	onDestroy(() => {
		if (typeof window !== 'undefined') {
			window.removeEventListener('mousedown', handleWindowClick);
			window.removeEventListener('keydown', handleWindowKey, true);
		}
	});
</script>

<aside
	bind:this={railEl}
	class="studio-sidebar-rail"
	class:expanded
	class:popover-open={displayPopoverOpen}
	data-sidebar-state={expanded ? 'expanded' : 'collapsed'}
	aria-label="Studio navigation rail"
>
	<!-- Top Anchor: Brand + Collapse Toggle + Command Palette Jump -->
	<div class="rail-top">
		<div class="rail-brand-row">
			<a
				href={resolve('/')}
				class="rail-brand-link"
				aria-label="Studio home"
				aria-keyshortcuts="Alt+0"
				data-oaei-target="station-home"
				aria-current={currentStation === 'home' ? 'page' : undefined}
				title="Studio home (Alt+0)"
				onclick={(event) => {
					event.preventDefault();
					selectStation('home');
				}}
			>
				<span class="brand-avatar" aria-hidden="true">
					<img src="/assets/channel-logo.png" alt="" class="brand-logo-img" />
				</span>
				{#if expanded}
					<span class="brand-name">Studio home</span>
				{/if}
			</a>

			<button
				type="button"
				class={expanded ? 'rail-collapse-btn' : 'rail-item rail-utility-btn'}
				data-testid="sidebar-toggle-button"
				aria-label={expanded ? 'Collapse navigation rail' : 'Expand navigation rail'}
				aria-expanded={expanded}
				aria-controls="studio-stations"
				title={expanded ? 'Collapse sidebar (⌘\\)' : 'Expand sidebar (⌘\\)'}
				onclick={onToggleExpanded}
			>
				<StudioIcon name="panel-left" size={15} />
			</button>
		</div>

		<button
			type="button"
			class="rail-search-btn"
			data-testid="sidebar-palette-button"
			aria-label="Quick command palette"
			aria-keyshortcuts="Meta+K Control+K"
			title="Jump to station or action (⌘K)"
			onclick={() => {
				displayPopoverOpen = false;
				onOpenPalette();
			}}
		>
			<StudioIcon name="search" size={14} />
			{#if expanded}
				<span class="rail-search-label">Jump…</span>
				<kbd class="rail-kbd">⌘K</kbd>
			{/if}
		</button>
	</div>

	<!-- Primary 5-Stage Production Pipeline Navigation -->
	<nav id="studio-stations" class="rail-nav" aria-label="Showrunner workstation stations">
		{#if expanded}<span class="rail-section">Production</span>{/if}
		{#each workflowStations as station (station.id)}
			{#if expanded && station.id === 'signal'}<span class="rail-section">Editorial</span>{/if}
			{@const isActive = currentStation === station.id}
			{@const badgeCount =
				station.id === 'inbox' && activeDownloadCount > 0 ? activeDownloadCount : 0}
			<button
				type="button"
				class="rail-item rail-station-btn"
				class:active={isActive}
				data-oaei-target={`station-${station.id}`}
				aria-current={isActive ? 'page' : undefined}
				aria-keyshortcuts={station.hotkey || undefined}
				aria-label={station.label}
				title={station.hotkey ? `${station.label} (${station.hotkey})` : station.label}
				onclick={() => selectStation(station.id)}
			>
				{#if isActive}
					<span class="rail-active-bar" aria-hidden="true"></span>
				{/if}
				<span class="rail-icon" aria-hidden="true">
					<StudioIcon name={STATION_ICON[station.id] ?? 'layers'} size={16} />
				</span>
				{#if expanded}
					<span class="rail-label">{SHORT_LABEL[station.id] ?? station.label}</span>
				{/if}
				{#if badgeCount > 0}
					<span
						class="rail-badge"
						class:compact-badge={!expanded}
						aria-label={`${badgeCount} active`}
					>
						{badgeCount > 99 ? '99+' : badgeCount}
					</span>
				{/if}
			</button>
		{/each}

		{#if isQuarantinedDjMix}
			<div
				class="rail-item rail-quarantine"
				aria-current="page"
				title="Quarantined DJ Mix workstation"
			>
				<span class="rail-active-bar" aria-hidden="true"></span>
				<span class="rail-icon" aria-hidden="true">
					<StudioIcon name="sliders" size={15} />
				</span>
				{#if expanded}
					<span class="rail-label">DJ Mix</span>
				{/if}
			</div>
		{/if}
	</nav>

	<!-- Pinned Bottom Utility & System Footer -->
	<div class="rail-footer">
		<!-- 1. Conditional Active Downloads Widget -->
		{#if !remote && activeDownloadCount > 0 && downloadSummary}
			<button
				type="button"
				class="rail-item rail-download-btn"
				onclick={onOpenDownloads}
				title={`Downloading ${downloadSummary.activeCount}/${activeDownloadCount}${downloadSummary.overallPercent !== null ? ` (${downloadSummary.overallPercent.toFixed(0)}%)` : ''} — open downloads`}
			>
				<span class="rail-icon download-accent" aria-hidden="true">
					<StudioIcon name="download" size={15} />
				</span>
				{#if expanded}
					<span class="rail-download-meta">
						<span class="rail-download-row">
							<span>Downloads</span>
							<span class="rail-download-pct">
								{downloadSummary.overallPercent !== null
									? `${downloadSummary.overallPercent.toFixed(0)}%`
									: `${downloadSummary.activeCount}/${activeDownloadCount}`}
							</span>
						</span>
						{#if downloadSummary.overallPercent !== null}
							<span class="rail-progress-track" aria-hidden="true">
								<span
									class="rail-progress-fill"
									style:width={`${Math.max(4, Math.min(100, downloadSummary.overallPercent))}%`}
								></span>
							</span>
						{/if}
					</span>
				{:else}
					<span class="rail-badge compact-badge download-badge" aria-hidden="true">
						{activeDownloadCount}
					</span>
				{/if}
			</button>
		{/if}

		<!-- The picker and environment switcher must both remain reachable when signed in. -->
		<button
			type="button"
			class="rail-item rail-account-btn"
			class:connected={accountConnected}
			class:needs-reconnect={accountNeedsReconnect}
			id={remote && authenticated ? 'showrunner-badge-button' : undefined}
			data-testid={remote && authenticated ? 'showrunner-badge' : 'desktop-showrunner-button'}
			aria-label={accountTitle}
			aria-haspopup="dialog"
			title={accountTitle}
			onclick={handleAccountClick}
		>
			<span class="rail-icon" aria-hidden="true">
				<span class="status-dot account-dot"></span>
			</span>
			<span class={expanded ? 'rail-label' : 'sr-only'}>{accountLabel}</span>
			{#if remote && authenticated}
				<span class="sr-only">{envTag}</span>
			{:else}
				<span
					class={expanded ? 'rail-env-tag' : 'sr-only'}
					class:dev={studioEnv === 'dev'}
					class:prod={studioEnv === 'prod'}
					data-testid="env-badge">{envTag}</span
				>
			{/if}
		</button>
		{#if remote && authenticated}
			<button
				type="button"
				class="rail-env-tag rail-env-button"
				class:dev={studioEnv === 'dev'}
				class:prod={studioEnv === 'prod'}
				data-testid="env-badge"
				aria-label={`Switch environment (${envTag})`}
				aria-haspopup="dialog"
				title={`Switch environment (${envLabel})`}
				onclick={() => {
					displayPopoverOpen = false;
					onOpenSwitcher();
				}}>{envTag}</button
			>
		{/if}

		<!-- 3. Unified Runtime Health & Global Display Preferences Popover -->
		<div class="rail-popover-anchor">
			<button
				type="button"
				class="rail-item rail-display-btn"
				class:active={displayPopoverOpen}
				class:focus-on={studioLayout.focusMode}
				data-testid="compiler-layout-trigger"
				aria-expanded={displayPopoverOpen}
				aria-haspopup="dialog"
				aria-label={`Display preferences and runtime status: ${activePresetLabel}, ${healthLabel}`}
				title={`Display (${activePresetLabel} · ${Math.round(studioLayout.uiScale * 100)}%) & Runtime (${healthLabel})`}
				onclick={() => (displayPopoverOpen = !displayPopoverOpen)}
			>
				<span class="rail-icon display-icon-wrap" aria-hidden="true">
					<StudioIcon name="sliders" size={15} />
					<span
						class="health-pip"
						class:ok={health.state === 'ok'}
						class:checking={health.state === 'checking'}
						class:degraded={health.state === 'degraded'}
						class:offline={health.state === 'offline'}
					></span>
				</span>
				{#if expanded}
					<span class="rail-label">Display</span>
					<span class="rail-preset-tag">{activePresetLabel}</span>
				{/if}
			</button>

			{#if displayPopoverOpen}
				<div
					class="rail-display-popover runtime-popover"
					role="dialog"
					aria-label="Workspace display preferences and runtime status"
					data-testid="compiler-layout-popover"
				>
					<div class="pop-section">
						<div class="pop-head">
							<span class="pop-label">Workspace Preset</span>
							<kbd class="pop-kbd">⇧⌘F Focus</kbd>
						</div>
						<div class="preset-grid" role="group" aria-label="Layout density presets">
							{#each UI_DENSITY_PRESETS as preset (preset.id)}
								<button
									type="button"
									class="preset-btn"
									class:active={studioLayout.preset === preset.id}
									aria-pressed={studioLayout.preset === preset.id}
									data-testid={`layout-preset-${preset.id}`}
									title={preset.hint}
									onclick={() => studioLayout.applyPreset(preset.id)}
								>
									{preset.label}
								</button>
							{/each}
						</div>
					</div>

					<div class="pop-section">
						<div class="pop-head">
							<span class="pop-label">Font Scale</span>
							<kbd class="pop-kbd">⌥- / ⌥=</kbd>
						</div>
						<div class="scale-row" role="group" aria-label="Interface font scale">
							{#each UI_FONT_SCALES as scale (scale.value)}
								<button
									type="button"
									class="scale-btn"
									class:active={studioLayout.uiScale === scale.value}
									aria-pressed={studioLayout.uiScale === scale.value}
									data-testid={`layout-scale-${Math.round(scale.value * 100)}`}
									onclick={() => studioLayout.setScale(scale.value)}
								>
									{scale.label}
								</button>
							{/each}
						</div>
					</div>

					{#if currentStation === 'compiler'}
						<div class="pop-section pop-divider">
							<div class="pop-head">
								<span class="pop-label">Compiler Monitor</span>
								<kbd class="pop-kbd">V</kbd>
							</div>
							<div class="scale-row" role="group" aria-label="Preview monitor size">
								<button
									type="button"
									class="scale-btn"
									class:active={studioLayout.compiler.monitorMode === 'mini'}
									onclick={() => setMonitorMode('mini')}
								>
									Mini Bar
								</button>
								<button
									type="button"
									class="scale-btn"
									class:active={studioLayout.compiler.monitorMode === 'standard'}
									onclick={() => setMonitorMode('standard')}
								>
									Standard
								</button>
								<button
									type="button"
									class="scale-btn"
									class:active={studioLayout.compiler.monitorMode === 'theater'}
									onclick={() => setMonitorMode('theater')}
								>
									Theater
								</button>
							</div>
							<div class="toggle-list">
								<label class="toggle-row">
									<input
										type="checkbox"
										checked={studioLayout.compiler.catalogOpen}
										onchange={(e) =>
											studioLayout.patchCompiler({ catalogOpen: e.currentTarget.checked })}
									/>
									<span class="toggle-name">Media Library Rail</span>
									<kbd class="pop-kbd">⌘B</kbd>
								</label>
								<label class="toggle-row">
									<input
										type="checkbox"
										checked={studioLayout.compiler.scrubberOpen}
										onchange={(e) =>
											studioLayout.patchCompiler({ scrubberOpen: e.currentTarget.checked })}
									/>
									<span class="toggle-name">Timeline Scrubber</span>
									<kbd class="pop-kbd">T</kbd>
								</label>
								<label class="toggle-row">
									<input
										type="checkbox"
										checked={studioLayout.compiler.nightOpen}
										onchange={(e) =>
											studioLayout.patchCompiler({ nightOpen: e.currentTarget.checked })}
									/>
									<span class="toggle-name">Night Lineup Strip</span>
									<kbd class="pop-kbd">⇧N</kbd>
								</label>
								<label class="toggle-row">
									<input
										type="checkbox"
										checked={studioLayout.compiler.insightsVisible}
										onchange={(e) =>
											studioLayout.patchCompiler({ insightsVisible: e.currentTarget.checked })}
									/>
									<span class="toggle-name">Insights Pulse Strip</span>
									<kbd class="pop-kbd">I</kbd>
								</label>
								<label class="toggle-row">
									<input
										type="checkbox"
										checked={studioLayout.compiler.showAllBoundaries}
										onchange={(e) =>
											studioLayout.patchCompiler({ showAllBoundaries: e.currentTarget.checked })}
									/>
									<span class="toggle-name">All Transition Rows</span>
								</label>
								<label class="toggle-row">
									<input
										type="checkbox"
										checked={studioLayout.compiler.showCueRationales}
										onchange={(e) =>
											studioLayout.patchCompiler({ showCueRationales: e.currentTarget.checked })}
									/>
									<span class="toggle-name">Concept Cue Notes</span>
								</label>
							</div>
						</div>
					{/if}

					<div class="pop-section pop-divider">
						<span class="pop-label">Studio Runtime</span>
						<div class="runtime-grid">
							<div class="runtime-row">
								<span class="runtime-key">Status</span>
								<span
									class="runtime-val"
									class:ok={health.state === 'ok'}
									class:warn={health.state === 'checking' || health.state === 'degraded'}
									class:offline={health.state === 'offline'}
								>
									{healthLabel}
								</span>
							</div>
							<div class="runtime-row">
								<span class="runtime-key">Encoder</span>
								<span
									class="hardware-pill"
									class:unknown={!health.hardwareAcceleration ||
										health.hardwareAcceleration === 'unknown'}
									title={accelerationLabel.title}
								>
									{accelerationLabel.text}
								</span>
							</div>
							{#if health.runtime}
								<div class="runtime-row">
									<span class="runtime-key">Engine</span>
									<span class="runtime-mono">{health.runtime}</span>
								</div>
							{/if}
						</div>
					</div>

					<div class="pop-foot">
						<button type="button" class="reset-btn" onclick={() => studioLayout.reset()}>
							Reset defaults
						</button>
					</div>
				</div>
			{/if}
		</div>

		<!-- 4. Settings (Pinned System Utility — ⌘, / Alt+6) -->
		{#if settingsStation}
			{@const settingsActive = currentStation === 'settings'}
			<button
				type="button"
				class="rail-item rail-station-btn"
				class:active={settingsActive}
				data-oaei-target="station-settings"
				aria-current={settingsActive ? 'page' : undefined}
				aria-keyshortcuts="Meta+, Alt+6"
				aria-label="Settings"
				title="Studio Settings (⌘, / Alt+6)"
				onclick={() => selectStation('settings')}
			>
				{#if settingsActive}
					<span class="rail-active-bar" aria-hidden="true"></span>
				{/if}
				<span class="rail-icon" aria-hidden="true">
					<StudioIcon name="settings" size={16} />
				</span>
				{#if expanded}
					<span class="rail-label">Settings</span>
					<kbd class="rail-kbd">⌘,</kbd>
				{/if}
			</button>
		{/if}
	</div>
</aside>

<style>
	.studio-sidebar-rail {
		position: relative;
		width: var(--shell-sidebar-collapsed, 52px);
		height: 100%;
		min-height: 0;
		display: flex;
		flex-direction: column;
		background: var(--color-surface-sunken);
		border-right: 1px solid var(--color-border-subtle);
		flex-shrink: 0;
		z-index: var(--z-dock);
		user-select: none;
		transition: width var(--duration-base) var(--ease-dock);
	}

	.studio-sidebar-rail.expanded {
		width: var(--shell-sidebar-expanded, 208px);
	}

	.studio-sidebar-rail.popover-open {
		z-index: var(--z-popover);
	}

	.rail-top {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 8px 8px 10px;
		border-bottom: 1px solid var(--color-border-subtle);
		flex-shrink: 0;
	}

	.rail-brand-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		min-height: 30px;
	}

	.studio-sidebar-rail:not(.expanded) .rail-brand-row {
		flex-direction: column;
		justify-content: center;
	}

	.rail-brand-link[aria-current='page'] .brand-avatar {
		outline: 2px solid var(--color-accent-interactive);
	}
	.rail-brand-link {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		text-decoration: none;
		color: var(--color-text-primary);
		min-width: 0;
		border-radius: var(--radius-md);
		padding: 2px;
	}

	.brand-avatar {
		width: 26px;
		height: 26px;
		border-radius: var(--radius-md);
		overflow: hidden;
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-card);
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
	}

	.brand-logo-img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.brand-name {
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
		letter-spacing: var(--tracking-tight);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.rail-collapse-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 26px;
		height: 26px;
		border-radius: var(--radius-md);
		border: 1px solid transparent;
		background: transparent;
		color: var(--color-text-muted);
		cursor: pointer;
		flex-shrink: 0;
		transition:
			background-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard);
	}

	.rail-brand-row button:focus-visible {
		outline: 2px solid var(--color-accent-interactive);
		outline-offset: 2px;
	}

	.rail-collapse-btn:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.rail-search-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 8px;
		width: 100%;
		height: 32px;
		padding: 0 8px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		cursor: pointer;
		transition:
			background-color var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard);
	}

	.studio-sidebar-rail.expanded .rail-search-btn {
		justify-content: flex-start;
		padding: 0 10px;
	}

	.rail-search-btn:hover {
		background: var(--color-surface-overlay);
		border-color: var(--color-border-strong);
		color: var(--color-text-primary);
	}

	.rail-search-label {
		flex: 1;
		text-align: left;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.rail-kbd {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-sm);
		padding: 1px 4px;
		line-height: 1.2;
		flex-shrink: 0;
	}

	/* ── Primary Station Nav ──────────────────────────────────────────────── */
	.rail-section {
		font-size: var(--text-2xs);
		text-transform: uppercase;
		letter-spacing: 0.12em;
		font-weight: var(--weight-semibold);
		color: var(--color-text-muted);
		padding: 0.8rem 0.65rem 0.25rem;
	}
	.rail-nav {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 10px 8px;
	}

	.rail-item {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 10px;
		width: 100%;
		height: 36px;
		padding: 0 8px;
		border-radius: var(--radius-md);
		border: 1px solid transparent;
		background: transparent;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		cursor: pointer;
		text-align: left;
		transition:
			background-color var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard);
	}

	.studio-sidebar-rail.expanded .rail-item {
		justify-content: flex-start;
		padding: 0 10px;
	}

	.rail-item:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.rail-item.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		font-weight: var(--weight-semibold);
	}

	.rail-active-bar {
		position: absolute;
		left: -8px;
		top: 8px;
		bottom: 8px;
		width: 3px;
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive);
	}

	.rail-icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 20px;
		height: 20px;
		flex-shrink: 0;
	}

	.rail-label {
		flex: 1;
		min-width: 0;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.rail-badge {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 18px;
		height: 16px;
		padding: 0 5px;
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		font-variant-numeric: tabular-nums;
		line-height: 1;
		flex-shrink: 0;
	}

	.rail-badge.compact-badge {
		position: absolute;
		top: 3px;
		right: 3px;
		min-width: 14px;
		height: 14px;
		padding: 0 3px;
	}

	.rail-quarantine {
		color: var(--color-status-warn);
		background: var(--color-status-warn-soft);
		border-color: var(--color-status-warn-border);
		cursor: default;
	}

	/* ── Bottom System Footer ─────────────────────────────────────────────── */
	.rail-footer {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 8px;
		border-top: 1px solid var(--color-border-subtle);
		flex-shrink: 0;
	}

	.rail-download-btn {
		height: auto;
		min-height: 34px;
		padding-top: 5px;
		padding-bottom: 5px;
	}

	.download-accent {
		color: var(--color-accent-interactive);
	}

	.rail-download-meta {
		display: flex;
		flex-direction: column;
		gap: 4px;
		flex: 1;
		min-width: 0;
	}

	.rail-download-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		font-size: var(--text-caption);
		color: var(--color-text-primary);
	}

	.rail-download-pct {
		font-family: var(--font-mono);
		color: var(--color-accent-interactive);
		font-variant-numeric: tabular-nums;
	}

	.rail-progress-track {
		width: 100%;
		height: 3px;
		border-radius: var(--radius-full);
		background: var(--color-surface-overlay);
		overflow: hidden;
	}

	.rail-progress-fill {
		display: block;
		height: 100%;
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive);
	}

	.status-dot {
		width: 8px;
		height: 8px;
		border-radius: var(--radius-full);
		background: var(--color-text-faint);
		display: inline-block;
	}

	.rail-account-btn.connected .account-dot {
		background: var(--color-status-ok);
	}

	.rail-account-btn.needs-reconnect .account-dot {
		background: var(--color-status-warn);
	}

	.rail-account-btn.needs-reconnect {
		color: var(--color-status-warn);
	}

	.rail-env-tag {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
		padding: 1px 5px;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-muted);
		flex-shrink: 0;
	}

	.rail-env-button {
		min-height: 32px;
		padding-inline: 0;
		cursor: pointer;
	}

	.rail-env-tag.dev {
		color: var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
	}

	.rail-env-tag.prod {
		color: var(--color-env-prod);
		background: var(--color-env-prod-soft);
		border-color: var(--color-env-prod-border);
	}

	.rail-popover-anchor {
		position: relative;
	}

	.display-icon-wrap {
		position: relative;
	}

	.health-pip {
		position: absolute;
		top: -1px;
		right: -1px;
		width: 7px;
		height: 7px;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-surface-sunken);
		background: var(--color-text-faint);
	}

	.health-pip.ok {
		background: var(--color-status-ok);
	}

	.health-pip.checking,
	.health-pip.degraded {
		background: var(--color-status-warn);
	}

	.health-pip.offline {
		background: var(--color-status-danger);
	}

	.rail-display-btn.focus-on {
		color: var(--color-accent-interactive);
	}

	.rail-preset-tag {
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		color: var(--color-text-muted);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-sm);
		padding: 1px 5px;
		flex-shrink: 0;
	}

	/* ── Unified Global Display & Runtime Popover ─────────────────────────── */
	.rail-display-popover {
		--popover-width: min(296px, calc(100vw - 16px));
		position: absolute;
		/* Keep the panel inside the viewport even when the navigation is expanded. */
		left: min(calc(100% + 10px), calc(100vw - var(--popover-width) - 16px));
		bottom: 0;
		width: var(--popover-width);
		max-height: min(82vh, 580px);
		overflow-y: auto;
		padding: var(--space-3);
		border-radius: var(--radius-xl);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-card);
		box-shadow: var(--shadow-dock);
		z-index: var(--z-popover);
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	@media (prefers-reduced-transparency: no-preference) {
		.rail-display-popover {
			background: var(--color-surface-glass-strong);
			backdrop-filter: blur(10px);
			-webkit-backdrop-filter: blur(10px);
		}
	}

	.pop-section {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.pop-divider {
		padding-top: var(--space-2);
		border-top: 1px solid var(--color-border-subtle);
	}

	.pop-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
	}

	.pop-label {
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wider);
		color: var(--color-text-muted);
	}

	.pop-kbd {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-sm);
		padding: 0 var(--space-1);
		line-height: var(--leading-normal);
	}

	.preset-grid {
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		gap: var(--space-1);
	}

	.scale-row {
		display: flex;
		gap: var(--space-1);
	}

	.preset-btn,
	.scale-btn {
		flex: 1;
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-inset);
		color: var(--color-text-secondary);
		font-size: var(--text-caption);
		font-weight: var(--weight-medium);
		cursor: pointer;
		text-align: center;
		white-space: nowrap;
		transition:
			background-color var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard);
	}

	.preset-btn:hover,
	.scale-btn:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.preset-btn.active,
	.scale-btn.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
		font-weight: var(--weight-semibold);
	}

	.toggle-list {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.toggle-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-md);
		cursor: pointer;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.toggle-row:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.toggle-row input {
		accent-color: var(--color-accent-interactive);
		margin: 0;
	}

	.toggle-name {
		flex: 1;
	}

	.runtime-grid {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.runtime-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		font-size: var(--text-xs);
	}

	.runtime-key {
		color: var(--color-text-muted);
	}

	.runtime-val {
		font-weight: var(--weight-semibold);
		color: var(--color-text-primary);
	}

	.runtime-val.ok {
		color: var(--color-status-ok);
	}

	.runtime-val.warn {
		color: var(--color-status-warn);
	}

	.runtime-val.offline {
		color: var(--color-status-danger);
	}

	.runtime-mono {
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

	.pop-foot {
		display: flex;
		justify-content: flex-end;
		padding-top: var(--space-2);
		border-top: 1px solid var(--color-border-subtle);
	}

	.reset-btn {
		background: transparent;
		border: none;
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-sm);
		font-size: var(--text-caption);
		color: var(--color-text-muted);
		cursor: pointer;
	}

	.reset-btn:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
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

	@media (max-height: 500px) {
		.rail-top {
			gap: 4px;
			padding: 4px 6px;
		}
		.rail-nav {
			gap: 2px;
			padding: 4px 6px;
		}
		.rail-footer {
			gap: 2px;
			padding: 4px 6px;
		}
		.rail-section {
			padding: 0.35rem 0.5rem 0.15rem;
		}
		.rail-search-btn {
			height: 28px;
		}
		.rail-item {
			height: 28px;
			padding: 4px 6px;
		}
		.studio-sidebar-rail.expanded .rail-item {
			padding: 4px 8px;
		}
		.rail-download-btn {
			min-height: 28px;
			padding-top: 3px;
			padding-bottom: 3px;
		}
		.rail-env-button {
			min-height: 26px;
		}
	}

	@media (max-width: 640px) {
		.studio-sidebar-rail.expanded {
			position: fixed;
			top: 0;
			left: 0;
			bottom: 0;
			width: min(var(--shell-sidebar-expanded, 208px), calc(100vw - 48px));
			z-index: var(--z-drawer-panel);
			box-shadow: var(--shadow-lg);
		}
		.studio-sidebar-rail.expanded.popover-open {
			z-index: var(--z-popover);
		}
	}

	@media print {
		.studio-sidebar-rail {
			display: none !important;
		}
	}
</style>
