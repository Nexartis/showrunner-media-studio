<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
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
		onSelectStation: (station: ShowrunnerStation) => void;
		onOpenPalette: () => void;
		onOpenSwitcher: () => void;
		onOpenPicker: () => void;
		onOpenDesktopConnect: () => void;
		onOpenDownloads: () => void;
		onPinnedChange?: (pinned: boolean) => void;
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
		onSelectStation,
		onOpenPalette,
		onOpenSwitcher,
		onOpenPicker,
		onOpenDesktopConnect,
		onOpenDownloads,
		onPinnedChange,
		codriveOpen = false,
		codriveAgentConnected = false,
		codrivePendingPrompts = 0,
		onToggleCodrive
	}: Props = $props();

	const DOCK_PIN_KEY = 'showrunner_nav_dock_pinned';
	const MAG_RADIUS = 148;

	const STATION_ICON: Record<string, StudioIconName> = {
		inbox: 'inbox',
		branding: 'tag',
		library: 'library',
		compiler: 'layers',
		master: 'send',
		signal: 'file-text',
		settings: 'sliders'
	};

	let pinned = $state(false);
	let revealed = $state(true);
	let hasCollapsedOnce = $state(false);
	let pointerInsideDock = $state(false);
	let focusInsideDock = $state(false);
	let runtimePopoverOpen = $state(false);
	let reducedMotion = $state(false);

	// Magnification state — measure layout centers directly from navEl + offsetLeft so transform scale never causes feedback jitter
	let navPointerX = $state<number | null>(null);
	let navEl = $state<HTMLElement | null>(null);
	let buttonEls: Record<string, HTMLButtonElement | null> = {};
	let dockEl = $state<HTMLElement | null>(null);

	let hideTimer: ReturnType<typeof setTimeout> | null = null;

	const activeStationDef = $derived(
		stations.find((entry) => entry.id === currentStation) ?? stations[0]
	);

	const activeDownloadCount = $derived(
		downloadSummary ? downloadSummary.activeCount + downloadSummary.queuedCount : 0
	);

	const dockVisible = $derived(pinned || revealed || focusInsideDock || runtimePopoverOpen);

	function clearHideTimer(): void {
		if (hideTimer) {
			clearTimeout(hideTimer);
			hideTimer = null;
		}
	}

	function showDock(): void {
		clearHideTimer();
		revealed = true;
	}

	function scheduleAutoHide(delayMs = 360): void {
		if (pinned || pointerInsideDock || focusInsideDock || runtimePopoverOpen) return;
		clearHideTimer();
		hideTimer = setTimeout(() => {
			if (!pinned && !pointerInsideDock && !focusInsideDock && !runtimePopoverOpen) {
				revealed = false;
				hasCollapsedOnce = true;
				navPointerX = null;
			}
		}, delayMs);
	}

	function togglePin(): void {
		pinned = !pinned;
		if (pinned) {
			showDock();
		}
		onPinnedChange?.(pinned);
		if (typeof window !== 'undefined') {
			try {
				window.localStorage.setItem(DOCK_PIN_KEY, pinned ? '1' : '0');
			} catch {
				// Ignore storage failures.
			}
		}
	}

	function handleNavPointerEnter(event: PointerEvent): void {
		if (reducedMotion || event.pointerType === 'touch') return;
		navPointerX = event.clientX;
	}

	function handleNavPointerMove(event: PointerEvent): void {
		if (reducedMotion || event.pointerType === 'touch') return;
		navPointerX = event.clientX;
	}

	function handleNavPointerLeave(): void {
		navPointerX = null;
	}

	function magnificationFor(stationId: string): number {
		if (reducedMotion || navPointerX === null || !navEl) return 0;
		const el = buttonEls[stationId];
		if (!el) return 0;
		const navRect = navEl.getBoundingClientRect();
		const center = navRect.left + el.offsetLeft + el.offsetWidth / 2;
		const distance = Math.abs(navPointerX - center);
		if (distance >= MAG_RADIUS) return 0;
		const cos = Math.cos((distance / MAG_RADIUS) * (Math.PI / 2));
		return cos * cos;
	}

	function handleWindowPointerMove(event: PointerEvent): void {
		if (event.pointerType === 'touch') return;
		if (pinned) return;
		if (event.clientY <= 16) {
			showDock();
			return;
		}
		if (event.clientY > 92 && revealed && !pointerInsideDock && !runtimePopoverOpen) {
			scheduleAutoHide(320);
		}
	}

	function handleWindowClick(event: MouseEvent): void {
		if (!runtimePopoverOpen) return;
		const target = event.target as Node | null;
		if (dockEl && target && !dockEl.contains(target)) {
			runtimePopoverOpen = false;
		}
	}

	function handleWindowKeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape' && runtimePopoverOpen) {
			runtimePopoverOpen = false;
			dockEl?.querySelector<HTMLElement>('.runtime-dot-btn')?.focus();
		}
	}

	function handleWindowResize(): void {
		navPointerX = null;
	}

	onMount(() => {
		if (typeof window === 'undefined') return;
		try {
			const saved = window.localStorage.getItem(DOCK_PIN_KEY);
			if (saved === '1') {
				pinned = true;
				onPinnedChange?.(true);
			}
		} catch {
			// Default to auto-hide.
		}
		const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
		reducedMotion = mq.matches;
		const onMotionChange = (ev: MediaQueryListEvent) => {
			reducedMotion = ev.matches;
			if (reducedMotion) navPointerX = null;
		};
		const onDockEnter = () => {
			pointerInsideDock = true;
			showDock();
		};
		const onDockLeave = () => {
			pointerInsideDock = false;
			navPointerX = null;
			if (!pinned) scheduleAutoHide(420);
		};
		const currentDockEl = dockEl;
		currentDockEl?.addEventListener('pointerenter', onDockEnter);
		currentDockEl?.addEventListener('pointerleave', onDockLeave);
		mq.addEventListener('change', onMotionChange);
		window.addEventListener('pointermove', handleWindowPointerMove, { passive: true });
		window.addEventListener('click', handleWindowClick);
		window.addEventListener('keydown', handleWindowKeydown);
		window.addEventListener('resize', handleWindowResize, { passive: true });

		return () => {
			currentDockEl?.removeEventListener('pointerenter', onDockEnter);
			currentDockEl?.removeEventListener('pointerleave', onDockLeave);
			mq.removeEventListener('change', onMotionChange);
			window.removeEventListener('pointermove', handleWindowPointerMove);
			window.removeEventListener('click', handleWindowClick);
			window.removeEventListener('keydown', handleWindowKeydown);
			window.removeEventListener('resize', handleWindowResize);
		};
	});

	onDestroy(() => {
		clearHideTimer();
	});

	function selectAndRelease(stationId: ShowrunnerStation): void {
		onSelectStation(stationId);
		runtimePopoverOpen = false;
	}
</script>

<!-- Invisible top-edge trigger rail when unpinned and collapsed -->
{#if !pinned && !dockVisible}
	<div
		class="dock-hotzone"
		role="presentation"
		onpointerenter={showDock}
	></div>
{/if}

<!-- Whisper-thin top-center peek capsule when auto-hidden -->
<div class="dock-peek-shell" class:visible={!dockVisible} inert={dockVisible}>
	<button
		type="button"
		class="dock-peek-pill"
		data-testid="dock-peek-pill"
		aria-label={`Reveal navigation dock — current station ${activeStationDef?.label ?? 'Studio'}`}
		onclick={showDock}
		onpointerenter={showDock}
	>
		<span
			class="peek-status-dot"
			class:ok={health.state === 'ok'}
			class:warn={health.state === 'checking' || health.state === 'degraded'}
			class:offline={health.state === 'offline'}
			aria-hidden="true"
		></span>
		<StudioIcon name={STATION_ICON[currentStation] ?? 'layers'} size={12} />
		<span class="peek-station">{activeStationDef?.label ?? 'Media Studio'}</span>
		{#if !remote && desktopConnection?.connected}
			<span class="peek-divider" aria-hidden="true">·</span>
			<span class="peek-showrunner">
				{desktopConnection.showrunnerName ?? desktopConnection.showrunnerBaseUrl}
			</span>
		{/if}
		{#if activeDownloadCount > 0 && downloadSummary}
			<span class="peek-download-badge">
				↓ {downloadSummary.activeCount}/{activeDownloadCount}
				{#if downloadSummary.overallPercent !== null}
					· {downloadSummary.overallPercent.toFixed(0)}%
				{/if}
			</span>
		{/if}
		<span class="peek-chevron" aria-hidden="true">
			<StudioIcon name="chevron-down" size={12} />
		</span>
	</button>
</div>

<!-- Floating / Sliding Top Navigation Dock -->
<div
	class="dock-stage"
	class:pinned
	class:overlay-mode={!pinned && hasCollapsedOnce}
	class:hidden={!dockVisible}
	data-dock-state={pinned ? 'pinned' : dockVisible ? 'revealed' : 'hidden'}
>
	<header
		bind:this={dockEl}
		class="master-header"
		class:magnified={navPointerX !== null}
		onfocusin={() => {
			focusInsideDock = true;
			showDock();
		}}
		onfocusout={(event) => {
			const related = event.relatedTarget as Node | null;
			if (!dockEl || !related || !dockEl.contains(related)) {
				focusInsideDock = false;
				if (!pinned && !pointerInsideDock) scheduleAutoHide(320);
			}
		}}
	>
		<!-- Left: Brand mark + Env badge -->
		<div class="brand-block">
			<a
				href={resolve('/')}
				class="brand-link"
				aria-label="Media Studio"
				onclick={(event) => {
					event.preventDefault();
					selectAndRelease('compiler');
				}}
			>
				<div class="brand-avatar" aria-hidden="true">
					<img src="/assets/channel-logo.png" alt="" class="brand-logo-img" />
				</div>
				<span class="brand-title">Media Studio</span>
			</a>
			<EnvironmentBadge
				{studioEnv}
				{deploymentEnv}
				{authenticated}
				{userEmail}
				onSwitch={onOpenSwitcher}
			/>
		</div>

		<span class="dock-sep" aria-hidden="true"></span>

		<!-- Center: Magnifying Station Switcher -->
		<nav
			bind:this={navEl}
			class="master-station-nav"
			aria-label="Showrunner workstation stations"
			onpointerenter={handleNavPointerEnter}
			onpointermove={handleNavPointerMove}
			onpointerleave={handleNavPointerLeave}
		>
			{#each stations as station (station.id)}
				{@const mag = magnificationFor(station.id)}
				<button
					{@attach (el) => {
						buttonEls[station.id] = el;
						return () => {
							buttonEls[station.id] = null;
						};
					}}
					type="button"
					class="station-nav-btn"
					class:active={currentStation === station.id}
					style:--dock-mag={mag.toFixed(4)}
					data-oaei-target={`station-${station.id}`}
					aria-current={currentStation === station.id ? 'page' : undefined}
					aria-keyshortcuts={station.hotkey || undefined}
					aria-label={station.label}
					onclick={() => selectAndRelease(station.id)}
					title={station.hotkey ? `${station.title} (${station.hotkey})` : station.title}
				>
					<span class="station-icon" aria-hidden="true">
						<StudioIcon name={STATION_ICON[station.id] ?? 'layers'} size={15} />
					</span>
					<span class="btn-text">{station.label}</span>
					{#if currentStation === station.id}
						<span class="active-bar" aria-hidden="true"></span>
					{/if}
				</button>
			{/each}
		</nav>

		<span class="dock-sep" aria-hidden="true"></span>

		<!-- Right: Showrunner connect, live downloads, command palette, runtime status & pin -->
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
					data-testid="dock-codrive-button"
					data-oaei-target="dock-codrive-trigger"
					aria-label="Toggle Agent OS Co-Drive"
					aria-pressed={codriveOpen}
					onclick={onToggleCodrive}
					title={codriveAgentConnected
						? 'Agent OS Co-Drive — external MCP agent connected (⌘.)'
						: 'Agent OS Co-Drive (⌘.)'}
				>
					<StudioIcon name="sparkles" size={14} />
					{#if codriveAgentConnected || codrivePendingPrompts > 0}
						<span
							class="codrive-live-dot"
							class:pending={codrivePendingPrompts > 0}
							aria-hidden="true"
						></span>
					{/if}
				</button>
			{/if}

			<button
				type="button"
				class="dock-icon-btn palette-trigger"
				aria-label="Open command palette"
				onclick={onOpenPalette}
				title="Search stations and actions (⌘K)"
			>
				<StudioIcon name="search" size={14} />
				<kbd>⌘K</kbd>
			</button>

			<!-- Compact runtime status dot + glass popover -->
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

			<button
				type="button"
				class="dock-icon-btn pin-btn"
				class:active={pinned}
				data-testid="dock-pin-button"
				aria-label={pinned ? 'Auto-hide navigation dock' : 'Pin navigation dock'}
				aria-pressed={pinned}
				onclick={togglePin}
				title={pinned ? 'Unpin dock (enable smooth auto-hide)' : 'Pin navigation dock open'}
			>
				<StudioIcon name={pinned ? 'pin' : 'pin-off'} size={14} />
			</button>
		</div>
	</header>
</div>

<style>
	.dock-hotzone {
		position: fixed;
		top: 0;
		left: 0;
		right: 0;
		height: 14px;
		z-index: var(--z-overlay);
	}

	/* Top-center whisper-thin peek handle anchored flush to top edge so it never blocks subnav controls */
	.dock-peek-shell {
		position: fixed;
		top: 0;
		left: 50%;
		transform: translate(-50%, -32px);
		opacity: 0;
		pointer-events: none;
		z-index: var(--z-overlay);
		transition:
			transform var(--duration-dock) var(--ease-dock),
			opacity var(--duration-base) var(--ease-standard);
	}

	.dock-peek-shell.visible {
		transform: translate(-50%, 0);
		opacity: 1;
		pointer-events: auto;
	}

	.dock-peek-pill {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		height: 20px;
		padding: 0 12px;
		border: 1px solid var(--color-border-glass);
		border-top: 0;
		border-bottom-left-radius: var(--radius-lg);
		border-bottom-right-radius: var(--radius-lg);
		background: var(--color-surface-glass);
		backdrop-filter: blur(18px) saturate(160%);
		-webkit-backdrop-filter: blur(18px) saturate(160%);
		color: var(--color-text-secondary);
		font-family: var(--font-sans);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		letter-spacing: var(--tracking-wide);
		box-shadow: var(--shadow-pill);
		cursor: pointer;
		white-space: nowrap;
		transition:
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard),
			transform var(--duration-fast) var(--ease-standard);
	}

	.dock-peek-pill:hover {
		color: var(--color-text-primary);
		border-color: var(--color-border-glass-strong);
		transform: translateY(1px);
	}

	.peek-status-dot {
		width: 6px;
		height: 6px;
		border-radius: var(--radius-full);
		background: var(--color-text-faint);
		flex-shrink: 0;
	}

	.peek-status-dot.ok {
		background: var(--color-status-ok);
	}

	.peek-status-dot.warn {
		background: var(--color-status-warn);
	}

	.peek-status-dot.offline {
		background: var(--color-status-danger);
	}

	.peek-divider {
		color: var(--color-text-faint);
	}

	.peek-showrunner {
		color: var(--color-status-ok);
		max-width: 11rem;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.peek-download-badge {
		padding: 1px 6px;
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums;
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
	}

	.peek-chevron {
		display: inline-flex;
		color: var(--color-text-faint);
	}

	/* Dock stage container */
	.dock-stage {
		position: relative;
		z-index: var(--z-overlay);
		display: flex;
		justify-content: center;
		width: 100%;
		padding: 7px 12px;
		background: var(--color-surface-sunken);
		border-bottom: 1px solid var(--color-border-subtle);
		flex-shrink: 0;
		transition:
			transform var(--duration-dock) var(--ease-dock),
			opacity var(--duration-base) var(--ease-standard);
	}

	.dock-stage.overlay-mode {
		position: fixed;
		top: 0;
		left: 0;
		right: 0;
		padding: 8px 14px 12px;
		background: transparent;
		border-bottom: none;
		pointer-events: none;
	}

	.dock-stage.overlay-mode .master-header {
		pointer-events: auto;
	}

	.dock-stage.hidden {
		position: fixed;
		top: 0;
		left: 0;
		right: 0;
		padding: 8px 14px 12px;
		background: transparent;
		border-bottom: none;
		transform: translateY(calc(-100% - 16px));
		opacity: 0;
		pointer-events: none;
	}

	/* Floating glass dock pill */
	.master-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		max-width: min(1420px, calc(100vw - 16px));
		padding: 4px 8px;
		border: 1px solid var(--color-border-glass);
		border-radius: var(--radius-2xl);
		background: var(--color-surface-glass);
		backdrop-filter: blur(20px) saturate(165%);
		-webkit-backdrop-filter: blur(20px) saturate(165%);
		box-shadow: var(--shadow-dock);
		overflow: visible;
	}

	.brand-block {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
		flex-shrink: 0;
	}

	.brand-link {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		text-decoration: none;
		color: inherit;
		padding: 3px 6px 3px 3px;
		border-radius: var(--radius-lg);
		transition: background var(--duration-fast) var(--ease-standard);
	}

	.brand-link:hover {
		background: var(--color-surface-tint-subtle);
	}

	.brand-avatar {
		width: 28px;
		height: 28px;
		flex-shrink: 0;
		border-radius: var(--radius-md);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		display: flex;
		align-items: center;
		justify-content: center;
		overflow: hidden;
	}

	.brand-logo-img {
		width: 20px;
		height: 20px;
		object-fit: contain;
	}

	.brand-title {
		font-size: var(--text-xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-tight);
		color: var(--color-text-primary);
		white-space: nowrap;
	}

	.dock-sep {
		width: 1px;
		height: 20px;
		background: var(--color-border-glass);
		flex-shrink: 0;
	}

	/* Magnifying station rail */
	.master-station-nav {
		position: relative;
		display: flex;
		align-items: center;
		gap: 3px;
		padding: 2px 4px;
		min-width: 0;
		overflow: visible;
	}

	.station-nav-btn {
		position: relative;
		display: inline-flex;
		align-items: center;
		gap: 5px;
		min-height: 34px;
		padding: 5px 8px;
		border: 1px solid transparent;
		border-radius: var(--radius-xl);
		background: transparent;
		color: var(--color-text-muted);
		font-family: var(--font-sans);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		white-space: nowrap;
		user-select: none;
		cursor: pointer;
		transform-origin: center top;
		transform: translateY(calc(var(--dock-mag, 0) * 1.5px))
			scale(calc(1 + var(--dock-mag, 0) * 0.06));
		will-change: transform;
		transition:
			transform 85ms linear,
			background var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			box-shadow var(--duration-fast) var(--ease-standard);
	}

	.master-header:not(.magnified) .station-nav-btn {
		transition:
			transform 200ms var(--ease-dock),
			background var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			box-shadow var(--duration-fast) var(--ease-standard);
	}

	.station-nav-btn:hover {
		color: var(--color-text-primary);
		background: var(--color-surface-overlay);
		border-color: var(--color-border-glass);
		z-index: 2;
	}

	.station-nav-btn:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: 2px;
		z-index: 3;
	}

	.station-nav-btn.active,
	.station-nav-btn[aria-current='page'] {
		color: var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		box-shadow: var(--shadow-glow-interactive);
	}

	.station-icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
	}

	.active-bar {
		position: absolute;
		bottom: -1px;
		left: 24%;
		right: 24%;
		height: 2px;
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive);
	}

	/* Right utility cluster */
	.dock-utilities {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-shrink: 0;
	}

	.desktop-showrunner-pill {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		height: 30px;
		max-width: 11.5rem;
		padding: 0 10px;
		border: 1px solid var(--color-accent-interactive-border);
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		transition:
			background var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard);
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
		height: 30px;
		padding: 0 9px;
		border: 1px solid var(--color-accent-interactive-border);
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums;
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		cursor: pointer;
		white-space: nowrap;
	}

	.dock-icon-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		height: 30px;
		padding: 0 8px;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-full);
		background: var(--color-surface-card);
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		cursor: pointer;
		transition:
			color var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			background var(--duration-fast) var(--ease-standard);
	}

	.dock-icon-btn:hover {
		color: var(--color-text-primary);
		border-color: var(--color-border-strong);
		background: var(--color-surface-overlay);
	}

	.palette-trigger kbd {
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums;
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
	}

	.pin-btn {
		width: 30px;
		padding: 0;
	}

	.pin-btn.active {
		color: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
	}

	.codrive-btn {
		position: relative;
		width: 30px;
		padding: 0;
	}

	.codrive-btn.active {
		color: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
	}

	.codrive-btn.live:not(.active) {
		color: var(--color-status-ok);
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
	}

	.codrive-live-dot {
		position: absolute;
		top: 3px;
		right: 3px;
		width: 6px;
		height: 6px;
		border-radius: var(--radius-full);
		background: var(--color-status-ok);
		border: 1px solid var(--color-surface-card);
	}

	.codrive-live-dot.pending {
		background: var(--color-status-warn);
	}

	/* Compact runtime dot + floating glass popover */
	.runtime-anchor {
		position: relative;
	}

	.runtime-dot-btn {
		width: 30px;
		padding: 0;
	}

	.runtime-dot-btn.ok {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}

	.runtime-dot-btn.checking,
	.runtime-dot-btn.degraded {
		border-color: var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}

	.runtime-dot-btn.offline {
		border-color: var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}

	.pulse-dot {
		width: 7px;
		height: 7px;
		border-radius: var(--radius-full);
		background: currentColor;
	}

	@keyframes dockPulse {
		0%,
		100% {
			opacity: 1;
		}
		50% {
			opacity: 0.35;
		}
	}

	.runtime-dot-btn.checking .pulse-dot {
		animation: dockPulse 1.4s ease-in-out infinite;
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

	.runtime-popover {
		position: absolute;
		top: calc(100% + 10px);
		right: 0;
		min-width: 224px;
		padding: 12px 14px;
		border: 1px solid var(--color-border-glass-strong);
		border-radius: var(--radius-xl);
		background: var(--color-surface-glass-strong);
		backdrop-filter: blur(20px);
		-webkit-backdrop-filter: blur(20px);
		box-shadow: var(--shadow-dock);
		display: flex;
		flex-direction: column;
		gap: 8px;
		z-index: var(--z-overlay);
	}

	.popover-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		font-size: var(--text-xs);
	}

	.popover-label {
		color: var(--color-text-muted);
	}

	.popover-value.ok {
		color: var(--color-status-ok);
	}

	.popover-value.checking,
	.popover-value.degraded {
		color: var(--color-status-warn);
	}

	.popover-value.offline {
		color: var(--color-status-danger);
	}

	.popover-mono {
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums;
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
	}

	.hardware-pill {
		font-size: var(--text-2xs);
		font-family: var(--font-mono);
		font-weight: var(--weight-bold);
		padding: 2px 7px;
		border-radius: var(--radius-sm);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		border: 1px solid var(--color-border-strong);
		white-space: nowrap;
	}

	.hardware-pill.unknown {
		color: var(--color-text-muted);
		border-color: var(--color-border-subtle);
	}

	.desktop-showrunner-pill .conn-label {
		max-width: 112px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	@media (max-width: 1440px) {
		.brand-title {
			display: none;
		}
		.station-nav-btn {
			padding: 5px 7px;
			gap: 4px;
		}
		.desktop-showrunner-pill .conn-label {
			max-width: 96px;
		}
	}

	@media (max-width: 1360px) {
		.station-nav-btn {
			transform: none;
		}
	}

	@media (max-width: 1280px) {
		.palette-trigger kbd {
			display: none;
		}
		.station-nav-btn {
			padding: 5px 6px;
			font-size: var(--text-2xs);
		}
		.station-nav-btn:not(.active) .station-icon {
			display: none;
		}
		.desktop-showrunner-pill .conn-label {
			max-width: 76px;
		}
	}

	@media (max-width: 860px) {
		.master-header {
			flex-wrap: wrap;
			border-radius: var(--radius-xl);
			padding: 6px 10px;
		}
		.dock-sep {
			display: none;
		}
		.master-station-nav {
			order: 3;
			width: 100%;
			overflow-x: auto;
			scrollbar-width: none;
		}
		.master-station-nav::-webkit-scrollbar {
			display: none;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.dock-stage,
		.dock-peek-shell,
		.station-nav-btn,
		.dock-peek-pill {
			transition: none;
			transform: none;
		}
		.dock-stage.hidden {
			transform: translateY(calc(-100% - 16px));
		}
		.dock-peek-shell:not(.visible) {
			transform: translate(-50%, -44px);
		}
		.dock-peek-shell.visible {
			transform: translate(-50%, 0);
		}
	}
</style>
