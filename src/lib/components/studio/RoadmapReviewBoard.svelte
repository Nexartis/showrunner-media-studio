<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	export type Horizon = 'all' | 'now' | 'near' | 'next' | 'frontier';
	export type Domain = 'all' | 'desktop' | 'nle' | 'agent' | 'edge' | 'royalties';
	export type MilestoneStatus = 'shipped' | 'active' | 'in_progress' | 'planned' | 'research';

	export interface RoadmapMilestone {
		id: string;
		code: string;
		title: string;
		horizon: 'now' | 'near' | 'next' | 'frontier';
		domain: 'desktop' | 'nle' | 'agent' | 'edge' | 'royalties';
		status: MilestoneStatus;
		priority: 'P0' | 'P1' | 'P2';
		description: string;
		deliverables: string[];
		verificationCommand?: string;
		targetStation?: string;
		attestationReceipt?: string;
	}

	interface Props {
		onNavigateStation?: (station: string) => void;
	}

	let { onNavigateStation }: Props = $props();

	let selectedHorizon = $state<Horizon>('all');
	let selectedDomain = $state<Domain>('all');
	let searchQuery = $state('');
	let copiedId = $state<string | null>(null);
	let toastMessage = $state<string | null>(null);

	const milestones: RoadmapMilestone[] = [
		// Horizon 1: Now (Shipped Foundation)
		{
			id: 'm1-rebrand',
			code: 'M-BRD-01',
			title: 'Showrunner Media Studio Rebranding & AIMVS Broadcast Core',
			horizon: 'now',
			domain: 'desktop',
			status: 'shipped',
			priority: 'P0',
			description: 'Rebrand from legacy prototype to Showrunner Media Studio with AIMVS ("If MTV launched in 2025") broadcast identity, electric coral (#ff582d) & broadcast mono design system.',
			deliverables: ['Brand identity integration', 'Repository alias configuration', 'Tokens and typography'],
			verificationCommand: 'pnpm run build && pnpm run check',
			targetStation: 'command',
			attestationReceipt: 'rc-06G8MAAJC82C01B6JZY034FM7R'
		},
		{
			id: 'm1-desktop-bundle',
			code: 'M-DSK-02',
			title: 'macOS Deno Desktop Container & Native Bundle',
			horizon: 'now',
			domain: 'desktop',
			status: 'shipped',
			priority: 'P0',
			description: 'Production macOS application packaging (Showrunner-MediaStudio.app) with laufey_webview, custom URL schemes (showrunner://, aimvs://), and Launch Services integration.',
			deliverables: ['scripts/install-desktop.sh', 'scripts/uninstall-desktop.sh', 'desktop/main.ts', 'Launch Services lsregister'],
			verificationCommand: 'pnpm run test:desktop',
			targetStation: 'settings',
			attestationReceipt: 'rc-06GAWPK5EQVMZRJ8H0SM6T4CH4'
		},
		{
			id: 'm1-videotoolbox',
			code: 'M-NLE-03',
			title: 'Apple Silicon VideoToolbox Hardware Acceleration',
			horizon: 'now',
			domain: 'nle',
			status: 'shipped',
			priority: 'P0',
			description: 'Zero-latency native video rendering bridge using Apple Silicon VideoToolbox h264_videotoolbox and prores_videotoolbox with automatic CPU fallback.',
			deliverables: ['desktop/src/render-bridge.ts', 'mcp/native-compilation-render.ts', 'Hardware capability probe'],
			verificationCommand: 'pnpm vitest run tests/unit/mcp-native-compilation-render.test.ts',
			targetStation: 'compilation',
			attestationReceipt: 'rc-06G95KSQXF7ZRCPZ91V0JQXCNC'
		},
		{
			id: 'm1-mcp-server',
			code: 'M-MCP-04',
			title: 'Production Model Context Protocol (MCP) Server Suite',
			horizon: 'now',
			domain: 'agent',
			status: 'shipped',
			priority: 'P0',
			description: 'High-performance MCP 1.30.0 Stdio server with 11 production tools covering compilation, split sheets, media analysis, asset creation, and batch downloads.',
			deliverables: ['mcp/server.ts', 'mcp/protocol.ts', 'mcp/media-studio.ts', 'Zod validation & cryptographic receipts'],
			verificationCommand: 'pnpm test:mcp',
			targetStation: 'command',
			attestationReceipt: 'rc-06G8VPCFMRS3HKXQNDF0P3TAT8'
		},
		{
			id: 'm1-nle-timeline',
			code: 'M-NLE-05',
			title: 'Multi-Track NLE Timeline with Dynamic Transition Shaders',
			horizon: 'now',
			domain: 'nle',
			status: 'shipped',
			priority: 'P0',
			description: 'Non-linear video compilation timeline featuring 4 simultaneous tracks (V4 Bug, V3 Overlay, V2 Video, A1 Audio) with 20+ FFmpeg xfade transition shaders.',
			deliverables: ['CompilationWorkspace.svelte', 'Interactive playhead scrubber', 'Cut-point transition cycling'],
			verificationCommand: 'pnpm vitest run tests/unit/compilation-routes.test.ts',
			targetStation: 'compilation'
		},
		{
			id: 'm1-did-splits',
			code: 'M-ROY-06',
			title: 'W3C did:webvh Verifiable Split Sheets Engine',
			horizon: 'now',
			domain: 'royalties',
			status: 'shipped',
			priority: 'P0',
			description: 'Automated 100% balanced royalty split calculator allocating 10% Showrunner reserve and pro-rata contributor shares, minting W3C did:webvh document records.',
			deliverables: ['src/lib/showrunner/contracts.ts', 'Split sheet CSV/JSON export', 'Mint compilation DIDs'],
			verificationCommand: 'pnpm vitest run tests/unit/mcp-showrunner-tools.test.ts',
			targetStation: 'splitsheets'
		},

		// Horizon 2: Near (Active Next Frontier Polish & Hardening)
		{
			id: 'm2-agent-copilot',
			code: 'M-AGT-07',
			title: 'Agent OS Director Co-Pilot (ABI Chat SDK Real-Time Canvas)',
			horizon: 'near',
			domain: 'agent',
			status: 'active',
			priority: 'P0',
			description: 'Bidirectional Agent OS control interface with OAEI Layer 1/2/3 depth, interactive batched pickers, real-time timeline manipulation, and direct MCP tool execution.',
			deliverables: ['AgentStudioCoPilot.svelte', 'OAEI batched pickers', 'Voice DSP controls', 'Timeline seek & clip triggers'],
			verificationCommand: 'pnpm vitest run tests/unit/agent-chat-route.test.ts',
			targetStation: 'compilation'
		},
		{
			id: 'm2-broadcast-dsp',
			code: 'M-NLE-08',
			title: 'Broadcast Audio DSP: EBU R128 & ITU-R BS.1770-4 Normalization',
			horizon: 'near',
			domain: 'nle',
			status: 'shipped',
			priority: 'P1',
			description: 'Studio loudness normalization engine targeting -14.0 LUFS online streaming / -23.0 LUFS broadcast television with dynamic sidechain ducking (-14dB to -18dB).',
			deliverables: ['ffmpeg loudnorm integration', 'Sidechain ducking filtergraph', 'Real-time LUFS meter simulation'],
			verificationCommand: 'pnpm run test:mcp:flow',
			targetStation: 'compilation'
		},
		{
			id: 'm2-premiere-typography',
			code: 'M-NLE-09',
			title: '48-Font Typographical Suite & Broadcast Premiere Badges',
			horizon: 'near',
			domain: 'nle',
			status: 'active',
			priority: 'P1',
			description: '12 catalog families and 48 style files are digest-pinned. A missing or drifted face refuses. Pointer drag writes a 0..1 center point, and fade in/out are operator fields. Per-line styles and text case are not migrated. This is not typography parity.',
			deliverables: ['font-table.ts', 'safe-areas.ts', 'dynamic drawtext filterchains'],
			verificationCommand: 'pnpm vitest run tests/unit/packaged-fonts.test.ts',
			targetStation: 'compilation'
		},
		{
			id: 'm2-social-reframe',
			code: 'M-NLE-10',
			title: 'Multi-Aspect Social Re-Framing (9:16 Vertical & 1:1)',
			horizon: 'near',
			domain: 'nle',
			status: 'shipped',
			priority: 'P1',
			description: 'One-click smart aspect ratio conversion for TikTok, Instagram Reels, and YouTube Shorts with interactive on-canvas center crop guides and smart face/action tracking.',
			deliverables: ['Interactive 9:16 guide overlay', 'Crop filter export presets', 'Aspect ratio toggle controls'],
			verificationCommand: 'pnpm run check',
			targetStation: 'compilation'
		},
		{
			id: 'm2-durable-qc',
			code: 'M-DSK-11',
			title: 'Automated Local Intake QC & Rights Attribution Verification',
			horizon: 'near',
			domain: 'desktop',
			status: 'active',
			priority: 'P1',
			description: 'Watched folder daemon with automated ffprobe codec/bitrate/duration verification, SHA-256 asset checksumming, and DID creator verification.',
			deliverables: ['watched-folder-intake.test.ts', 'Local ffprobe inspector', 'QC issue classifier'],
			verificationCommand: 'pnpm vitest run tests/unit/media-qc.test.ts',
			targetStation: 'intake'
		},
		{
			id: 'm2-clip-studio',
			code: 'M-STU-11B',
			title: 'Clip Production Studio & AI Video Model Generation',
			horizon: 'near',
			domain: 'agent',
			status: 'active',
			priority: 'P0',
			description: 'Generative AI clip production console supporting Seedance 2.5, Sora 2, Kling 2.1, Luma Ray 2, and Wan 2.1 with creative brief prompt composer, multi-modal reference rights, and Sentinel spend approvals.',
			deliverables: ['StudioWorkspace.svelte', 'prompt-composer.ts', 'Sentinel spend guard', 'Local SQLite recovery'],
			verificationCommand: 'pnpm vitest run tests/unit/studio-generation-mode.test.ts',
			targetStation: 'studio'
		},

		// Horizon 3: Next (Distributed Edge & Cloudflare Platform)
		{
			id: 'm3-edge-crdt',
			code: 'M-EDG-12',
			title: 'Cloudflare Durable Objects Multi-User Collaborative NLE',
			horizon: 'next',
			domain: 'edge',
			status: 'planned',
			priority: 'P1',
			description: 'Cloudflare Durable Objects + Yjs CRDT room coordination enabling concurrent showrunner and producer editing with live cursor presence and lock-free resolution.',
			deliverables: ['Durable Objects room handler', 'Y-Websocket bridge', 'Shared timeline revision log'],
			verificationCommand: 'pnpm vitest run tests/contracts/platform-collaboration.test.ts',
			targetStation: 'team'
		},
		{
			id: 'm3-abr-transcode',
			code: 'M-EDG-13',
			title: 'Cloudflare Stream & R2 Multi-Bitrate HLS ABR Pipeline',
			horizon: 'next',
			domain: 'edge',
			status: 'planned',
			priority: 'P1',
			description: 'Automated master upload to Cloudflare R2 with Cloudflare Stream transcoding for 1080p60, 720p, 480p adaptive bitrate playback across Apple TV and Roku apps.',
			deliverables: ['R2 direct multipart upload', 'Stream API webhook dispatcher', 'HLS master manifest generator'],
			verificationCommand: 'pnpm vitest run tests/contracts/hls-canary-route.test.ts',
			targetStation: 'downloads'
		},
		{
			id: 'm3-ai-dj-voice',
			code: 'M-AGT-14',
			title: 'On-Device Kokoro MLX AI DJ/VJ Audio Synthesis',
			horizon: 'next',
			domain: 'agent',
			status: 'planned',
			priority: 'P2',
			description: 'Zero-cloud on-device TTS audio generation on Apple Silicon using Kokoro-82M-MLX to produce personality-driven AI VJ voice introductions between clips.',
			deliverables: ['kokoro-mlx adapter', 'Voiceover audio track generator', 'Intro ducking script'],
			verificationCommand: 'pnpm run check',
			targetStation: 'compilation'
		},

		// Horizon 4: Frontier (Autonomous Broadcast Network)
		{
			id: 'm4-linear-scheduler',
			code: 'M-AUT-15',
			title: '24/7 Autonomous Linear Broadcast Programming Engine',
			horizon: 'frontier',
			domain: 'edge',
			status: 'research',
			priority: 'P2',
			description: 'Cloudflare Workers Cron + D1 linear program scheduler generating 24-hour continuous broadcast grids with sponsor interstitials, station bugs, and genre hour blocks.',
			deliverables: ['Linear grid scheduler', 'D1 program schedule schema', 'Automated restream trigger'],
			verificationCommand: 'pnpm run check',
			targetStation: 'command'
		},
		{
			id: 'm4-ric-settlement',
			code: 'M-ROY-16',
			title: 'Autonomous OCME RIC Registry Royalty Settlement Handoff',
			horizon: 'frontier',
			domain: 'royalties',
			status: 'research',
			priority: 'P2',
			description: 'Direct integration with OCME RIC Gateway SDK to automatically settle and record royalty disbursements on-chain as compilations air and stream.',
			deliverables: ['RIC bumper handoff adapter', 'Verifiable receipt signature validation', 'Payout manifest generation'],
			verificationCommand: 'pnpm vitest run tests/contracts/platform-ric.test.ts',
			targetStation: 'splitsheets'
		}
	];

	// Derived metrics
	const totalMilestones = $derived(milestones.length);
	const shippedCount = $derived(milestones.filter((m) => m.status === 'shipped').length);
	const activeCount = $derived(milestones.filter((m) => m.status === 'active' || m.status === 'in_progress').length);
	const plannedCount = $derived(milestones.filter((m) => m.status === 'planned' || m.status === 'research').length);
	const progressPercent = $derived(Math.round((shippedCount / totalMilestones) * 100));

	const filteredMilestones = $derived(
		milestones.filter((m) => {
			if (selectedHorizon !== 'all' && m.horizon !== selectedHorizon) return false;
			if (selectedDomain !== 'all' && m.domain !== selectedDomain) return false;
			if (searchQuery.trim()) {
				const q = searchQuery.toLowerCase();
				return (
					m.title.toLowerCase().includes(q) ||
					m.code.toLowerCase().includes(q) ||
					m.description.toLowerCase().includes(q) ||
					m.deliverables.some((d) => d.toLowerCase().includes(q))
				);
			}
			return true;
		})
	);

	function showToast(msg: string): void {
		toastMessage = msg;
		setTimeout(() => {
			if (toastMessage === msg) toastMessage = null;
		}, 3000);
	}

	function copyCommand(text: string, id: string): void {
		navigator.clipboard.writeText(text);
		copiedId = id;
		showToast(`Copied verification command: ${text}`);
		setTimeout(() => {
			if (copiedId === id) copiedId = null;
		}, 2000);
	}

	function exportRoadmapJson(): void {
		const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(milestones, null, 2));
		const dl = document.createElement('a');
		dl.setAttribute('href', dataStr);
		dl.setAttribute('download', `showrunner-roadmap-${new Date().toISOString().slice(0, 10)}.json`);
		dl.click();
		showToast('Roadmap exported as JSON');
	}

	function triggerAction(milestone: RoadmapMilestone): void {
		if (milestone.targetStation && onNavigateStation) {
			onNavigateStation(milestone.targetStation);
			showToast(`Navigating to ${milestone.targetStation.toUpperCase()} station...`);
		} else if (milestone.verificationCommand) {
			copyCommand(milestone.verificationCommand, milestone.id);
		}
	}
</script>

<div class="roadmap-review-board">
	<!-- Top Broadcast Header & Strategy Overview -->
	<header class="roadmap-header">
		<div class="header-left">
			<div class="header-tag-group">
				<span class="station-badge">🗺️ STRATEGY & ROADMAP BOARD</span>
				<span class="horizon-badge">HORIZONS 1 – 4 · 2026 EDITION</span>
			</div>
			<h1 class="header-title">Showrunner Media Studio · Product Roadmap Review</h1>
			<p class="header-sub">
				Architecture, native desktop hardening, non-linear video compilation, and autonomous Agent OS orchestration for <strong>The AI Music Video Show (AIMVS)</strong>.
			</p>
		</div>

		<div class="header-actions">
			<button type="button" class="action-btn secondary" onclick={exportRoadmapJson}>
				<span class="btn-icon">💾</span>
				<span>Export JSON</span>
			</button>
			<button
				type="button"
				class="action-btn primary"
				onclick={() => {
					// A local board summary. Attestation is a signed platform act and
					// this button does not perform one, so it must not say it did.
					showToast(
						`Board review: ${totalMilestones} milestones across 4 horizons · ${shippedCount} shipped`
					);
				}}
			>
				<span class="btn-icon">🛡️</span>
				<span>Attest Board Review</span>
			</button>
		</div>
	</header>

	<!-- KPI & Velocity Strip -->
	<section class="kpi-strip" aria-label="Roadmap progress metrics">
		<div class="kpi-card">
			<div class="kpi-value">{totalMilestones}</div>
			<div class="kpi-label">Total Milestones</div>
			<div class="kpi-sub">Across 4 Horizons</div>
		</div>

		<div class="kpi-card shipped">
			<div class="kpi-value">{shippedCount}</div>
			<div class="kpi-label">Shipped & Verified</div>
			<div class="kpi-sub">{progressPercent}% Platform Complete</div>
		</div>

		<div class="kpi-card active">
			<div class="kpi-value">{activeCount}</div>
			<div class="kpi-label">Active & In-Flight</div>
			<div class="kpi-sub">Hardening & Co-Pilot</div>
		</div>

		<div class="kpi-card planned">
			<div class="kpi-value">{plannedCount}</div>
			<div class="kpi-label">Next Frontiers</div>
			<div class="kpi-sub">Edge CRDT & Autonomous VJ</div>
		</div>

		<!-- Progress Bar Card -->
		<div class="kpi-card progress-card">
			<div class="progress-header">
				<span class="progress-title">Engineering Velocity</span>
				<span class="progress-pct">{progressPercent}%</span>
			</div>
			<div class="progress-bar-track">
				<div class="progress-bar-fill" style="width: {progressPercent}%;"></div>
			</div>
			<div class="progress-meta">
				<span>⚡ Apple Silicon M-Series</span>
				<span>🛰️ Local-First + D1 Cloud</span>
			</div>
		</div>
	</section>

	<!-- Filter & Search Controls -->
	<section class="filter-bar" aria-label="Roadmap filters">
		<!-- Horizon Filter Tabs -->
		<div class="filter-group">
			<span class="filter-label">Horizon:</span>
			<div class="pill-nav">
				<button
					type="button"
					class="filter-pill"
					class:active={selectedHorizon === 'all'}
					onclick={() => (selectedHorizon = 'all')}
				>
					All ({totalMilestones})
				</button>
				<button
					type="button"
					class="filter-pill"
					class:active={selectedHorizon === 'now'}
					onclick={() => (selectedHorizon = 'now')}
				>
					H1 · Now ({milestones.filter((m) => m.horizon === 'now').length})
				</button>
				<button
					type="button"
					class="filter-pill"
					class:active={selectedHorizon === 'near'}
					onclick={() => (selectedHorizon = 'near')}
				>
					H2 · Near ({milestones.filter((m) => m.horizon === 'near').length})
				</button>
				<button
					type="button"
					class="filter-pill"
					class:active={selectedHorizon === 'next'}
					onclick={() => (selectedHorizon = 'next')}
				>
					H3 · Next ({milestones.filter((m) => m.horizon === 'next').length})
				</button>
				<button
					type="button"
					class="filter-pill"
					class:active={selectedHorizon === 'frontier'}
					onclick={() => (selectedHorizon = 'frontier')}
				>
					H4 · Frontier ({milestones.filter((m) => m.horizon === 'frontier').length})
				</button>
			</div>
		</div>

		<!-- Domain Filter Tabs -->
		<div class="filter-group">
			<span class="filter-label">Domain:</span>
			<div class="pill-nav">
				<button
					type="button"
					class="filter-pill"
					class:active={selectedDomain === 'all'}
					onclick={() => (selectedDomain = 'all')}
				>
					All Domains
				</button>
				<button
					type="button"
					class="filter-pill"
					class:active={selectedDomain === 'desktop'}
					onclick={() => (selectedDomain = 'desktop')}
				>
					🖥️ Desktop Native
				</button>
				<button
					type="button"
					class="filter-pill"
					class:active={selectedDomain === 'nle'}
					onclick={() => (selectedDomain = 'nle')}
				>
					🎬 NLE Engine
				</button>
				<button
					type="button"
					class="filter-pill"
					class:active={selectedDomain === 'agent'}
					onclick={() => (selectedDomain = 'agent')}
				>
					🤖 Agent OS & OAEI
				</button>
				<button
					type="button"
					class="filter-pill"
					class:active={selectedDomain === 'royalties'}
					onclick={() => (selectedDomain = 'royalties')}
				>
					⚖️ W3C DID & Royalties
				</button>
				<button
					type="button"
					class="filter-pill"
					class:active={selectedDomain === 'edge'}
					onclick={() => (selectedDomain = 'edge')}
				>
					☁️ Cloudflare Edge
				</button>
			</div>
		</div>

		<!-- Search Bar -->
		<div class="search-box">
			<span class="search-icon">🔍</span>
			<input
				type="text"
				placeholder="Search milestones, deliverables, codes..."
				bind:value={searchQuery}
				class="search-input"
			/>
			{#if searchQuery}
				<button type="button" class="clear-search" onclick={() => (searchQuery = '')}>✕</button>
			{/if}
		</div>
	</section>

	<!-- Milestones Grid -->
	<section class="milestones-grid" aria-label="Roadmap milestone cards">
		{#if filteredMilestones.length === 0}
			<div class="empty-state">
				<span class="empty-icon">🔍</span>
				<p class="empty-title">No Milestones Match Your Filter</p>
				<p class="empty-sub">Adjust horizon or domain filters, or clear your search term.</p>
				<button
					type="button"
					class="reset-btn"
					onclick={() => {
						selectedHorizon = 'all';
						selectedDomain = 'all';
						searchQuery = '';
					}}
				>
					Reset All Filters
				</button>
			</div>
		{:else}
			{#each filteredMilestones as item (item.id)}
				<article class="milestone-card" class:shipped={item.status === 'shipped'} class:active={item.status === 'active' || item.status === 'in_progress'}>
					<!-- Card Header -->
					<div class="card-top">
						<div class="card-id-block">
							<span class="milestone-code">{item.code}</span>
							<span class="horizon-tag">
								{item.horizon.toUpperCase()}
							</span>
							<span class="priority-tag {item.priority.toLowerCase()}">{item.priority}</span>
						</div>

						<div class="status-indicator-badge">
							{#if item.status === 'shipped'}
								<span class="badge-shipped">
									<span class="dot-green"></span>
									SHIPPED
								</span>
							{:else if item.status === 'active'}
								<span class="badge-active">
									<span class="dot-cyan"></span>
									ACTIVE
								</span>
							{:else if item.status === 'in_progress'}
								<span class="badge-progress">
									<span class="dot-amber"></span>
									IN PROGRESS
								</span>
							{:else if item.status === 'planned'}
								<span class="badge-planned">PLANNED</span>
							{:else}
								<span class="badge-research">RESEARCH</span>
							{/if}
						</div>
					</div>

					<!-- Card Content -->
					<h2 class="card-title">{item.title}</h2>
					<p class="card-desc">{item.description}</p>

					<!-- Deliverables List -->
					<div class="deliverables-section">
						<span class="section-label">KEY DELIVERABLES:</span>
						<ul class="deliverables-list">
							{#each item.deliverables as d (d)}
								<li class="deliverable-item">
									<span class="bullet">▹</span>
									<span>{d}</span>
								</li>
							{/each}
						</ul>
					</div>

					<!-- Verification & Card Footer -->
					<div class="card-footer">
						{#if item.verificationCommand}
							<div class="verify-block">
								<span class="verify-label">VERIFY:</span>
								<button
									type="button"
									class="verify-cmd-btn"
									onclick={() => copyCommand(item.verificationCommand!, item.id)}
									title="Click to copy test command"
								>
									<code>{item.verificationCommand}</code>
									<span class="copy-icon">
										{copiedId === item.id ? '✓' : '📋'}
									</span>
								</button>
							</div>
						{/if}

						{#if item.attestationReceipt}
							<div class="receipt-block">
								<span class="receipt-label">RECEIPT:</span>
								<span class="receipt-id" title="Ed25519 Signed Platform Receipt">{item.attestationReceipt}</span>
							</div>
						{/if}

						<div class="card-action-row">
							{#if item.targetStation}
								<button
									type="button"
									class="station-jump-btn"
									onclick={() => triggerAction(item)}
								>
									<span>Launch {item.targetStation.toUpperCase()} Station</span>
									<span class="arrow">➔</span>
								</button>
							{:else}
								<button
									type="button"
									class="station-jump-btn secondary"
									onclick={() => triggerAction(item)}
								>
									<span>Copy Verification Command</span>
									<span class="arrow">📋</span>
								</button>
							{/if}
						</div>
					</div>
				</article>
			{/each}
		{/if}
	</section>

	<!-- Toast Notification -->
	{#if toastMessage}
		<div class="roadmap-toast" role="status" aria-live="polite">
			<span class="toast-icon">✨</span>
			<span class="toast-text">{toastMessage}</span>
		</div>
	{/if}
</div>

<style>
	.roadmap-review-board {
		display: flex;
		flex-direction: column;
		gap: 24px;
		padding: 32px 40px 80px 40px;
		max-width: 1720px;
		margin: 0 auto;
		width: 100%;
		color: #f4f4f5;
	}

	/* Header */
	.roadmap-header {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		border-bottom: 1px solid #27272a;
		padding-bottom: 24px;
		gap: 24px;
		flex-wrap: wrap;
	}

	.header-tag-group {
		display: flex;
		align-items: center;
		gap: 10px;
		margin-bottom: 8px;
	}

	.station-badge {
		font-family: monospace;
		font-size: 0.75rem;
		font-weight: 700;
		color: #ff582d;
		background: rgba(255, 88, 45, 0.12);
		border: 1px solid rgba(255, 88, 45, 0.3);
		padding: 3px 8px;
		border-radius: 4px;
		letter-spacing: 0.05em;
	}

	.horizon-badge {
		font-family: monospace;
		font-size: 0.75rem;
		font-weight: 600;
		color: #38bdf8;
		background: rgba(56, 189, 248, 0.12);
		border: 1px solid rgba(56, 189, 248, 0.25);
		padding: 3px 8px;
		border-radius: 4px;
	}

	.header-title {
		font-size: 1.8rem;
		font-weight: 800;
		letter-spacing: -0.02em;
		color: #ffffff;
		margin: 0 0 6px 0;
	}

	.header-sub {
		font-size: 0.95rem;
		color: #a1a1aa;
		max-width: 900px;
		line-height: 1.5;
		margin: 0;
	}

	.header-actions {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.action-btn {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		padding: 10px 18px;
		border-radius: 8px;
		font-size: 0.85rem;
		font-weight: 600;
		cursor: pointer;
		transition: all 0.15s ease;
	}

	.action-btn.primary {
		background: linear-gradient(135deg, #ff582d, #ff3b14);
		color: #ffffff;
		border: 1px solid rgba(255, 88, 45, 0.5);
		box-shadow: 0 4px 14px rgba(255, 88, 45, 0.35);
	}

	.action-btn.primary:hover {
		background: linear-gradient(135deg, #ff6b42, #ff4c24);
		transform: translateY(-1px);
	}

	.action-btn.secondary {
		background: #18181b;
		color: #d4d4d8;
		border: 1px solid #3f3f46;
	}

	.action-btn.secondary:hover {
		background: #27272a;
		color: #ffffff;
	}

	/* KPI Strip */
	.kpi-strip {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
		gap: 16px;
	}

	.kpi-card {
		background: #12151f;
		border: 1px solid #27272a;
		border-radius: 12px;
		padding: 20px;
		display: flex;
		flex-direction: column;
		gap: 4px;
		box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25);
	}

	.kpi-card.shipped {
		border-color: rgba(16, 185, 129, 0.3);
		background: linear-gradient(180deg, rgba(16, 185, 129, 0.05), #12151f);
	}

	.kpi-card.active {
		border-color: rgba(56, 189, 248, 0.3);
		background: linear-gradient(180deg, rgba(56, 189, 248, 0.05), #12151f);
	}

	.kpi-card.planned {
		border-color: rgba(139, 92, 246, 0.3);
		background: linear-gradient(180deg, rgba(139, 92, 246, 0.05), #12151f);
	}

	.kpi-value {
		font-size: 2.2rem;
		font-weight: 800;
		font-family: monospace;
		line-height: 1;
		color: #ffffff;
	}

	.kpi-card.shipped .kpi-value {
		color: #10b981;
	}

	.kpi-card.active .kpi-value {
		color: #38bdf8;
	}

	.kpi-card.planned .kpi-value {
		color: #c084fc;
	}

	.kpi-label {
		font-size: 0.85rem;
		font-weight: 700;
		color: #e4e4e7;
		margin-top: 4px;
	}

	.kpi-sub {
		font-size: 0.75rem;
		color: #71717a;
	}

	.progress-card {
		justify-content: center;
		gap: 8px;
	}

	.progress-header {
		display: flex;
		justify-content: space-between;
		font-size: 0.85rem;
		font-weight: 700;
	}

	.progress-pct {
		font-family: monospace;
		color: #38bdf8;
	}

	.progress-bar-track {
		height: 8px;
		background: #27272a;
		border-radius: 999px;
		overflow: hidden;
	}

	.progress-bar-fill {
		height: 100%;
		background: linear-gradient(90deg, #ff582d, #38bdf8);
		border-radius: 999px;
		transition: width 0.4s ease;
	}

	.progress-meta {
		display: flex;
		justify-content: space-between;
		font-size: 0.7rem;
		color: #71717a;
		font-family: monospace;
	}

	/* Filter Bar */
	.filter-bar {
		display: flex;
		flex-direction: column;
		gap: 14px;
		background: #0f121d;
		border: 1px solid #27272a;
		border-radius: 12px;
		padding: 18px 24px;
	}

	.filter-group {
		display: flex;
		align-items: center;
		gap: 16px;
		flex-wrap: wrap;
	}

	.filter-label {
		font-size: 0.8rem;
		font-weight: 700;
		color: #71717a;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		min-width: 70px;
	}

	.pill-nav {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}

	.filter-pill {
		background: #18181b;
		border: 1px solid #3f3f46;
		color: #a1a1aa;
		padding: 6px 14px;
		border-radius: 999px;
		font-size: 0.8rem;
		font-weight: 600;
		cursor: pointer;
		transition: all 0.15s ease;
	}

	.filter-pill:hover {
		color: #ffffff;
		border-color: #71717a;
	}

	.filter-pill.active {
		background: #ff582d;
		border-color: #ff582d;
		color: #ffffff;
		box-shadow: 0 2px 8px rgba(255, 88, 45, 0.35);
	}

	.search-box {
		position: relative;
		display: flex;
		align-items: center;
		width: 100%;
		margin-top: 4px;
	}

	.search-icon {
		position: absolute;
		left: 14px;
		font-size: 0.9rem;
		color: #71717a;
	}

	.search-input {
		width: 100%;
		background: #18181b;
		border: 1px solid #3f3f46;
		border-radius: 8px;
		padding: 10px 38px 10px 40px;
		color: #ffffff;
		font-size: 0.85rem;
		outline: none;
		transition: border-color 0.15s ease;
	}

	.search-input:focus {
		border-color: #38bdf8;
		box-shadow: 0 0 0 1px #38bdf8;
	}

	.clear-search {
		position: absolute;
		right: 12px;
		background: transparent;
		border: none;
		color: #a1a1aa;
		font-size: 0.9rem;
		cursor: pointer;
	}

	/* Milestones Grid */
	.milestones-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(380px, 1fr));
		gap: 20px;
	}

	.milestone-card {
		background: #12151f;
		border: 1px solid #27272a;
		border-radius: 14px;
		padding: 24px;
		display: flex;
		flex-direction: column;
		gap: 16px;
		transition: all 0.2s ease;
		box-shadow: 0 4px 16px rgba(0, 0, 0, 0.3);
	}

	.milestone-card:hover {
		border-color: #3f3f46;
		transform: translateY(-2px);
		box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
	}

	.milestone-card.shipped {
		border-left: 4px solid #10b981;
	}

	.milestone-card.active {
		border-left: 4px solid #38bdf8;
	}

	.card-top {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 12px;
	}

	.card-id-block {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.milestone-code {
		font-family: monospace;
		font-size: 0.8rem;
		font-weight: 700;
		color: #ff582d;
		background: rgba(255, 88, 45, 0.1);
		border: 1px solid rgba(255, 88, 45, 0.25);
		padding: 2px 6px;
		border-radius: 4px;
	}

	.horizon-tag {
		font-family: monospace;
		font-size: 0.7rem;
		font-weight: 600;
		color: #a1a1aa;
		background: #27272a;
		padding: 2px 6px;
		border-radius: 4px;
	}

	.priority-tag {
		font-family: monospace;
		font-size: 0.7rem;
		font-weight: 700;
		padding: 2px 6px;
		border-radius: 4px;
	}

	.priority-tag.p0 {
		background: rgba(239, 68, 68, 0.2);
		color: #f87171;
		border: 1px solid rgba(239, 68, 68, 0.4);
	}

	.priority-tag.p1 {
		background: rgba(245, 158, 11, 0.2);
		color: #fbbf24;
		border: 1px solid rgba(245, 158, 11, 0.4);
	}

	.priority-tag.p2 {
		background: rgba(148, 163, 184, 0.2);
		color: #cbd5e1;
		border: 1px solid rgba(148, 163, 184, 0.3);
	}

	.status-indicator-badge {
		font-size: 0.75rem;
		font-weight: 700;
		font-family: monospace;
	}

	.badge-shipped {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		color: #10b981;
		background: rgba(16, 185, 129, 0.12);
		padding: 3px 8px;
		border-radius: 4px;
	}

	.badge-active {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		color: #38bdf8;
		background: rgba(56, 189, 248, 0.12);
		padding: 3px 8px;
		border-radius: 4px;
	}

	.badge-progress {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		color: #fbbf24;
		background: rgba(251, 191, 36, 0.12);
		padding: 3px 8px;
		border-radius: 4px;
	}

	.badge-planned {
		color: #c084fc;
		background: rgba(192, 132, 252, 0.1);
		padding: 3px 8px;
		border-radius: 4px;
	}

	.badge-research {
		color: #94a3b8;
		background: rgba(148, 163, 184, 0.1);
		padding: 3px 8px;
		border-radius: 4px;
	}

	.dot-green {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: #10b981;
		box-shadow: 0 0 6px #10b981;
	}

	.dot-cyan {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: #38bdf8;
		box-shadow: 0 0 6px #38bdf8;
	}

	.dot-amber {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: #fbbf24;
	}

	.card-title {
		font-size: 1.15rem;
		font-weight: 700;
		color: #ffffff;
		margin: 0;
		line-height: 1.35;
	}

	.card-desc {
		font-size: 0.85rem;
		color: #a1a1aa;
		line-height: 1.5;
		margin: 0;
	}

	.deliverables-section {
		display: flex;
		flex-direction: column;
		gap: 6px;
		background: #090b10;
		padding: 12px 14px;
		border-radius: 8px;
		border: 1px solid #1f2430;
	}

	.section-label {
		font-size: 0.7rem;
		font-weight: 700;
		font-family: monospace;
		color: #71717a;
		letter-spacing: 0.05em;
	}

	.deliverables-list {
		list-style: none;
		padding: 0;
		margin: 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.deliverable-item {
		font-size: 0.8rem;
		color: #d4d4d8;
		display: flex;
		align-items: flex-start;
		gap: 6px;
		line-height: 1.35;
	}

	.bullet {
		color: #ff582d;
		font-size: 0.75rem;
	}

	.card-footer {
		display: flex;
		flex-direction: column;
		gap: 12px;
		border-top: 1px solid #1f2430;
		padding-top: 14px;
		margin-top: auto;
	}

	.verify-block {
		display: flex;
		align-items: center;
		gap: 8px;
		background: #090b10;
		padding: 6px 10px;
		border-radius: 6px;
		border: 1px solid #27272a;
	}

	.verify-label {
		font-family: monospace;
		font-size: 0.65rem;
		font-weight: 700;
		color: #38bdf8;
	}

	.verify-cmd-btn {
		display: flex;
		align-items: center;
		justify-content: space-between;
		width: 100%;
		background: transparent;
		border: none;
		color: #cbd5e1;
		cursor: pointer;
		padding: 0;
		text-align: left;
	}

	.verify-cmd-btn code {
		font-family: monospace;
		font-size: 0.75rem;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		max-width: 280px;
	}

	.copy-icon {
		font-size: 0.8rem;
		color: #71717a;
		margin-left: 6px;
	}

	.verify-cmd-btn:hover .copy-icon {
		color: #ffffff;
	}

	.receipt-block {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 0.7rem;
		font-family: monospace;
	}

	.receipt-label {
		color: #71717a;
	}

	.receipt-id {
		color: #a78bfa;
		background: rgba(167, 139, 250, 0.1);
		padding: 1px 6px;
		border-radius: 4px;
	}

	.card-action-row {
		display: flex;
		width: 100%;
	}

	.station-jump-btn {
		width: 100%;
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 9px 14px;
		background: #181c28;
		border: 1px solid #2e3648;
		border-radius: 8px;
		color: #ffffff;
		font-size: 0.8rem;
		font-weight: 600;
		cursor: pointer;
		transition: all 0.15s ease;
	}

	.station-jump-btn:hover {
		background: #252e42;
		border-color: #38bdf8;
		color: #38bdf8;
	}

	.station-jump-btn.secondary {
		color: #a1a1aa;
	}

	.station-jump-btn.secondary:hover {
		color: #ffffff;
		border-color: #71717a;
	}

	.arrow {
		font-size: 0.85rem;
	}

	/* Empty State */
	.empty-state {
		grid-column: 1 / -1;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		padding: 60px 20px;
		text-align: center;
		background: #12151f;
		border: 1px dashed #27272a;
		border-radius: 16px;
	}

	.empty-icon {
		font-size: 2rem;
		margin-bottom: 12px;
	}

	.empty-title {
		font-size: 1.1rem;
		font-weight: 700;
		color: #ffffff;
		margin: 0 0 6px 0;
	}

	.empty-sub {
		font-size: 0.85rem;
		color: #71717a;
		margin: 0 0 16px 0;
	}

	.reset-btn {
		background: #27272a;
		border: 1px solid #3f3f46;
		color: #ffffff;
		padding: 8px 16px;
		border-radius: 8px;
		font-size: 0.8rem;
		font-weight: 600;
		cursor: pointer;
	}

	.reset-btn:hover {
		background: #3f3f46;
	}

	/* Toast Notification */
	.roadmap-toast {
		position: fixed;
		bottom: 30px;
		right: 30px;
		display: flex;
		align-items: center;
		gap: 10px;
		background: #18181b;
		border: 1px solid #ff582d;
		box-shadow: 0 8px 24px rgba(0, 0, 0, 0.6);
		color: #ffffff;
		padding: 12px 20px;
		border-radius: 10px;
		font-size: 0.85rem;
		font-weight: 600;
		z-index: 9999;
		animation: slideUp 0.2s ease-out;
	}

	.toast-icon {
		font-size: 1.1rem;
	}

	@keyframes slideUp {
		from {
			opacity: 0;
			transform: translateY(12px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}
</style>
