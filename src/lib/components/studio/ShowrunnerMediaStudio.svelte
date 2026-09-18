<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import CompilationWorkspace from './CompilationWorkspace.svelte';
	import ShowrunnerWorkspace from './ShowrunnerWorkspace.svelte';
	import StudioWorkspace from './StudioWorkspace.svelte';
	import ReviewQueue from './ReviewQueue.svelte';
	import ShowrunnerSettings from './ShowrunnerSettings.svelte';
	import RoadmapReviewBoard from './RoadmapReviewBoard.svelte';

	export type ShowrunnerStation =
		| 'command'
		| 'compilation'
		| 'studio'
		| 'intake'
		| 'downloads'
		| 'team'
		| 'splitsheets'
		| 'review'
		| 'roadmap'
		| 'settings';

	interface Props {
		initialStation?: ShowrunnerStation;
	}

	let { initialStation = 'command' }: Props = $props();

	let currentStation = $state<ShowrunnerStation>('command');

	const VALID_STATIONS: ShowrunnerStation[] = [
		'command',
		'compilation',
		'studio',
		'intake',
		'downloads',
		'team',
		'splitsheets',
		'review',
		'roadmap',
		'settings'
	];

	function isValidStation(st: string): st is ShowrunnerStation {
		return VALID_STATIONS.includes(st as ShowrunnerStation);
	}

	$effect(() => {
		if (initialStation && isValidStation(initialStation)) {
			currentStation = initialStation;
		}
	});

	function syncFromUrl(): void {
		if (typeof window === 'undefined') return;
		const params = new URLSearchParams(window.location.search);
		const stationParam = params.get('station');
		if (stationParam && isValidStation(stationParam)) {
			currentStation = stationParam;
		} else if (params.has('project')) {
			currentStation = 'studio';
		} else {
			currentStation = 'command';
		}
	}

	function handleGlobalKeys(e: KeyboardEvent): void {
		if (
			e.target instanceof HTMLInputElement ||
			e.target instanceof HTMLTextAreaElement ||
			e.target instanceof HTMLSelectElement
		) {
			return;
		}
		if (e.altKey && !e.ctrlKey && !e.metaKey) {
			const map: Record<string, ShowrunnerStation> = {
				'1': 'command',
				'2': 'compilation',
				'3': 'studio',
				'4': 'intake',
				'5': 'downloads',
				'6': 'team',
				'7': 'splitsheets',
				'8': 'review',
				'9': 'roadmap',
				'0': 'settings'
			};
			if (map[e.key]) {
				e.preventDefault();
				setStation(map[e.key]);
			}
		}
	}

	onMount(() => {
		syncFromUrl();
		window.addEventListener('popstate', syncFromUrl);
		window.addEventListener('keydown', handleGlobalKeys);
	});

	onDestroy(() => {
		if (typeof window !== 'undefined') {
			window.removeEventListener('popstate', syncFromUrl);
			window.removeEventListener('keydown', handleGlobalKeys);
		}
	});

	function setStation(station: ShowrunnerStation): void {
		currentStation = station;
		if (typeof window !== 'undefined') {
			const url = new URL(window.location.href);
			if (station === 'command') {
				url.searchParams.delete('station');
			} else {
				url.searchParams.set('station', station);
			}
			window.history.replaceState({}, '', url.toString());
		}
	}
</script>

<div class="showrunner-media-studio-app">
	<!-- Unified Desktop Command Header -->
	<header class="master-header">
		<div class="brand-block">
			<a href={resolve('/')} class="brand-link" onclick={(e) => { e.preventDefault(); setStation('command'); }}>
				<div class="brand-avatar">
					<span class="brand-icon">🎬</span>
				</div>
				<div class="brand-text">
					<div class="brand-headline">
						<span class="brand-title">SHOWRUNNER MEDIA STUDIO</span>
						<span class="brand-badge">DESKTOP WORKSTATION</span>
					</div>
					<span class="brand-sub">THE AI MUSIC VIDEO SHOW · BROADCAST MASTER ENGINE</span>
				</div>
			</a>
		</div>

		<!-- Master Station Switcher -->
		<nav class="master-station-nav" aria-label="Showrunner Workstation Stations">
			<button
				type="button"
				class="station-nav-btn"
				class:active={currentStation === 'command'}
				onclick={() => setStation('command')}
				title="Showrunner Command Hub & Submissions (Alt+1)"
			>
				<span class="btn-icon">🛰️</span>
				<span class="btn-text">Command</span>
			</button>
			<button
				type="button"
				class="station-nav-btn"
				class:active={currentStation === 'compilation'}
				onclick={() => setStation('compilation')}
				title="Multi-Track NLE Compilation Timeline & Canvas (Alt+2)"
			>
				<span class="btn-icon">🎬</span>
				<span class="btn-text">Compilation NLE</span>
			</button>
			<button
				type="button"
				class="station-nav-btn"
				class:active={currentStation === 'studio'}
				onclick={() => setStation('studio')}
				title="Clip Generator & Creative Brief Production Studio (Alt+3)"
			>
				<span class="btn-icon">🎛️</span>
				<span class="btn-text">Clip Studio</span>
			</button>
			<button
				type="button"
				class="station-nav-btn"
				class:active={currentStation === 'intake'}
				onclick={() => setStation('intake')}
				title="Media Intake & Technical ffprobe QC (Alt+4)"
			>
				<span class="btn-icon">📥</span>
				<span class="btn-text">Intake & QC</span>
			</button>
			<button
				type="button"
				class="station-nav-btn"
				class:active={currentStation === 'downloads'}
				onclick={() => setStation('downloads')}
				title="Durable Download Queue & Metadata Packages (Alt+5)"
			>
				<span class="btn-icon">⬇️</span>
				<span class="btn-text">Downloads</span>
			</button>
			<button
				type="button"
				class="station-nav-btn"
				class:active={currentStation === 'team'}
				onclick={() => setStation('team')}
				title="Producer Team & Review Workload Balancing (Alt+6)"
			>
				<span class="btn-icon">👥</span>
				<span class="btn-text">Team</span>
			</button>
			<button
				type="button"
				class="station-nav-btn"
				class:active={currentStation === 'splitsheets'}
				onclick={() => setStation('splitsheets')}
				title="Automated W3C did:webvh Royalty Split Sheets (Alt+7)"
			>
				<span class="btn-icon">⚖️</span>
				<span class="btn-text">Split Sheets</span>
			</button>
			<button
				type="button"
				class="station-nav-btn"
				class:active={currentStation === 'review'}
				onclick={() => setStation('review')}
				title="Durable Rights & Quality Review Queue (Alt+8)"
			>
				<span class="btn-icon">📋</span>
				<span class="btn-text">Review Queue</span>
			</button>
			<button
				type="button"
				class="station-nav-btn"
				class:active={currentStation === 'roadmap'}
				onclick={() => setStation('roadmap')}
				title="Engineering & Product Roadmap Review Board (Horizons 1–4) (Alt+9)"
			>
				<span class="btn-icon">🗺️</span>
				<span class="btn-text">Roadmap</span>
			</button>
			<button
				type="button"
				class="station-nav-btn"
				class:active={currentStation === 'settings'}
				onclick={() => setStation('settings')}
				title="Showrunner Operator Preferences & macOS Desktop Levers (Alt+0)"
			>
				<span class="btn-icon">⚙️</span>
				<span class="btn-text">Settings</span>
			</button>
		</nav>

		<!-- System State & Hardware Status -->
		<div class="system-status-cluster">
			<div class="status-pill-group">
				<span class="status-indicator online">
					<span class="pulse-dot"></span>
					LOCAL-FIRST ONLINE
				</span>
				<span class="hardware-pill" title="Apple Silicon VideoToolbox Hardware Encoding Active">
					⚡ VIDEOTOOLBOX M4
				</span>
			</div>
		</div>
	</header>

	<!-- Master Viewport Area -->
	<main class="master-viewport">
		{#if currentStation === 'command'}
			<ShowrunnerWorkspace
				initialTab="submissions"
				onNavigateStation={(st) => setStation(st as ShowrunnerStation)}
				embedded={true}
			/>
		{:else if currentStation === 'compilation'}
			<CompilationWorkspace
				onNavigateStation={(st) => setStation(st as ShowrunnerStation)}
				embedded={true}
			/>
		{:else if currentStation === 'studio'}
			<StudioWorkspace
				onNavigateStation={(st) => setStation(st as ShowrunnerStation)}
				embedded={true}
			/>
		{:else if currentStation === 'intake'}
			<ShowrunnerWorkspace
				initialTab="ingest"
				onNavigateStation={(st) => setStation(st as ShowrunnerStation)}
				embedded={true}
			/>
		{:else if currentStation === 'downloads'}
			<ShowrunnerWorkspace
				initialTab="downloads"
				onNavigateStation={(st) => setStation(st as ShowrunnerStation)}
				embedded={true}
			/>
		{:else if currentStation === 'team'}
			<ShowrunnerWorkspace
				initialTab="team"
				onNavigateStation={(st) => setStation(st as ShowrunnerStation)}
				embedded={true}
			/>
		{:else if currentStation === 'splitsheets'}
			<ShowrunnerWorkspace
				initialTab="splitsheets"
				onNavigateStation={(st) => setStation(st as ShowrunnerStation)}
				embedded={true}
			/>
		{:else if currentStation === 'review'}
			<ReviewQueue
				onNavigateStation={(st) => setStation(st as ShowrunnerStation)}
				embedded={true}
			/>
		{:else if currentStation === 'roadmap'}
			<RoadmapReviewBoard onNavigateStation={(st) => setStation(st as ShowrunnerStation)} />
		{:else if currentStation === 'settings'}
			<ShowrunnerSettings
				onNavigateStation={(st) => setStation(st as ShowrunnerStation)}
				embedded={true}
			/>
		{/if}
	</main>
</div>

<style>
	.showrunner-media-studio-app {
		display: flex;
		flex-direction: column;
		height: 100vh;
		background: #070a12;
		color: #e2e8f0;
		font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
		overflow: hidden;
	}

	.master-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 10px 20px;
		background: #0b0f19;
		border-bottom: 1px solid #1e293b;
		flex-shrink: 0;
		gap: 16px;
	}

	.brand-block {
		display: flex;
		align-items: center;
	}

	.brand-link {
		display: flex;
		align-items: center;
		gap: 12px;
		text-decoration: none;
		color: inherit;
	}

	.brand-avatar {
		width: 34px;
		height: 34px;
		border-radius: 8px;
		background: linear-gradient(135deg, #0284c7, #8b5cf6);
		display: flex;
		align-items: center;
		justify-content: center;
		box-shadow: 0 0 12px rgba(2, 132, 199, 0.4);
	}

	.brand-icon {
		font-size: 18px;
	}

	.brand-text {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.brand-headline {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.brand-title {
		font-size: 13px;
		font-weight: 800;
		letter-spacing: 0.08em;
		color: #f8fafc;
	}

	.brand-badge {
		font-size: 9px;
		font-weight: 800;
		background: rgba(56, 189, 248, 0.2);
		color: #38bdf8;
		padding: 1px 6px;
		border-radius: 4px;
		letter-spacing: 0.05em;
	}

	.brand-sub {
		font-size: 10px;
		font-weight: 600;
		color: #64748b;
		letter-spacing: 0.04em;
	}

	/* Master Station Switcher */
	.master-station-nav {
		display: flex;
		background: #121827;
		padding: 3px;
		border-radius: var(--radius-lg, 8px);
		border: 1px solid #1e293b;
		gap: 3px;
		overflow-x: auto;
		max-width: 100%;
		scrollbar-width: none;
	}

	.master-station-nav::-webkit-scrollbar {
		display: none;
	}

	.station-nav-btn {
		display: flex;
		align-items: center;
		gap: 6px;
		background: transparent;
		border: 1px solid transparent;
		color: #94a3b8;
		font-size: 12px;
		font-weight: 600;
		padding: 6px 12px;
		border-radius: var(--radius-md, 6px);
		cursor: pointer;
		transition: all 0.15s ease;
		white-space: nowrap;
		user-select: none;
	}

	.station-nav-btn:hover {
		color: #f1f5f9;
		background: #1e293b;
	}

	.station-nav-btn:focus-visible {
		outline: 2px solid #38bdf8;
		outline-offset: 1px;
	}

	.station-nav-btn.active {
		color: #38bdf8;
		background: rgba(56, 189, 248, 0.15);
		border-color: rgba(56, 189, 248, 0.4);
		box-shadow: 0 0 10px rgba(56, 189, 248, 0.2);
	}

	.btn-icon {
		font-size: 14px;
	}

	/* System Status Cluster */
	.system-status-cluster {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.status-pill-group {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.status-indicator {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 10px;
		font-family: 'JetBrains Mono', monospace;
		font-weight: 700;
		padding: 4px 8px;
		border-radius: 6px;
		background: rgba(16, 185, 129, 0.15);
		color: #34d399;
		border: 1px solid rgba(16, 185, 129, 0.3);
	}

	.pulse-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: #34d399;
		box-shadow: 0 0 8px #34d399;
		animation: pulse 2s infinite;
	}

	@keyframes pulse {
		0%, 100% { opacity: 1; transform: scale(1); }
		50% { opacity: 0.4; transform: scale(0.85); }
	}

	.hardware-pill {
		font-size: 10px;
		font-family: 'JetBrains Mono', monospace;
		font-weight: 700;
		padding: 4px 8px;
		border-radius: 6px;
		background: #1e293b;
		color: #cbd5e1;
		border: 1px solid #334155;
	}

	.master-viewport {
		flex: 1;
		overflow: hidden;
		position: relative;
		display: flex;
		flex-direction: column;
	}
</style>
