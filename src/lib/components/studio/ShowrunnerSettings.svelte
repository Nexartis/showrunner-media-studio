<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { onMount } from 'svelte';

	interface Props {
		onNavigateStation?: (station: string) => void;
		embedded?: boolean;
	}

	let { onNavigateStation, embedded = false }: Props = $props();

	// Settings State
	let menuBarIcon = $state(true);
	let dockShortcut = $state(true);
	let protocolHandler = $state(true);
	let globalHotkey = $state(true);
	let launchOnStartup = $state(false);

	let videoEncoder = $state<'mac-hardware-h264' | 'prores' | 'software-h264'>('mac-hardware-h264');
	let safeGuides = $state(true);
	let verticalGuide = $state(false);
	let bottomVignette = $state(false);

	let loudnessTarget = $state('-14.0 LUFS');
	let duckingAmount = $state('-14 dB');
	let sampleRate = $state('48,000 Hz');

	let registryDomain = $state('prod.ocmeregistry.com');
	let showrunnerDid = $state('did:webvh:prod.ocmeregistry.com:showrunner:aimvs-prime');
	let splitMode = $state<'pro-rata' | 'equal'>('pro-rata');
	let curatorReservePercent = $state(10);
	let autoPublishRic = $state(true);

	let stationBugPos = $state<'top-right' | 'top-left'>('top-right');
	let stationBugHeight = $state(56);

	let saveStatus = $state<'saved' | 'saving' | 'dirty'>('saved');
	let toastMessage = $state<string | null>(null);

	function showToast(msg: string) {
		toastMessage = msg;
		setTimeout(() => {
			toastMessage = null;
		}, 3000);
	}

	function saveSettings() {
		saveStatus = 'saving';
		if (typeof window !== 'undefined') {
			const payload = {
				menuBarIcon,
				dockShortcut,
				protocolHandler,
				globalHotkey,
				launchOnStartup,
				videoEncoder,
				safeGuides,
				verticalGuide,
				bottomVignette,
				loudnessTarget,
				duckingAmount,
				sampleRate,
				registryDomain,
				showrunnerDid,
				splitMode,
				curatorReservePercent,
				autoPublishRic,
				stationBugPos,
				stationBugHeight
			};
			localStorage.setItem('showrunner_studio_prefs', JSON.stringify(payload));
		}
		setTimeout(() => {
			saveStatus = 'saved';
			showToast('✓ Preferences saved & applied to Showrunner Workstation');
		}, 300);
	}

	function resetDefaults() {
		menuBarIcon = true;
		dockShortcut = true;
		protocolHandler = true;
		globalHotkey = true;
		launchOnStartup = false;
		videoEncoder = 'mac-hardware-h264';
		safeGuides = true;
		verticalGuide = false;
		bottomVignette = false;
		loudnessTarget = '-14.0 LUFS';
		duckingAmount = '-14 dB';
		sampleRate = '48,000 Hz';
		registryDomain = 'prod.ocmeregistry.com';
		showrunnerDid = 'did:webvh:prod.ocmeregistry.com:showrunner:aimvs-prime';
		splitMode = 'pro-rata';
		curatorReservePercent = 10;
		autoPublishRic = true;
		stationBugPos = 'top-right';
		stationBugHeight = 56;
		saveSettings();
	}

	function copyProtocolLink() {
		if (typeof navigator !== 'undefined' && navigator.clipboard) {
			navigator.clipboard.writeText('showrunner://compilation');
			showToast('📋 Protocol deep link copied: showrunner://compilation');
		}
	}

	onMount(() => {
		if (typeof window !== 'undefined') {
			const saved = localStorage.getItem('showrunner_studio_prefs');
			if (saved) {
				try {
					const data = JSON.parse(saved);
					if (data.menuBarIcon !== undefined) menuBarIcon = data.menuBarIcon;
					if (data.dockShortcut !== undefined) dockShortcut = data.dockShortcut;
					if (data.protocolHandler !== undefined) protocolHandler = data.protocolHandler;
					if (data.globalHotkey !== undefined) globalHotkey = data.globalHotkey;
					if (data.launchOnStartup !== undefined) launchOnStartup = data.launchOnStartup;
					if (data.videoEncoder !== undefined) videoEncoder = data.videoEncoder;
					if (data.loudnessTarget !== undefined) loudnessTarget = data.loudnessTarget;
					if (data.duckingAmount !== undefined) duckingAmount = data.duckingAmount;
					if (data.showrunnerDid !== undefined) showrunnerDid = data.showrunnerDid;
					if (data.splitMode !== undefined) splitMode = data.splitMode;
					if (data.curatorReservePercent !== undefined) curatorReservePercent = data.curatorReservePercent;
				} catch {
					// Fallback to defaults
				}
			}
		}
	});
</script>

<div class="settings-viewport">
	<!-- Toast Notification -->
	{#if toastMessage}
		<div class="settings-toast" role="status">
			<span>{toastMessage}</span>
		</div>
	{/if}

	<header class="settings-header">
		<div>
			{#if !embedded}
				<div class="brand-tag-row">
					<span class="brand-eyebrow">THE AI MUSIC VIDEO SHOW · AIMVS LLC</span>
					<span class="live-dot"></span>
				</div>
			{/if}
			<h1 class="settings-title">Showrunner Operator Preferences & Engine Configuration</h1>
			<p class="settings-sub">
				Configure native macOS integrations, hardware encoding, broadcast audio DSP, and W3C did:webvh royalty split engines.
			</p>
		</div>

		<div class="settings-header-actions">
			<button type="button" class="btn-secondary" onclick={resetDefaults}>
				Reset Defaults
			</button>
			<button type="button" class="btn-primary" onclick={saveSettings}>
				{saveStatus === 'saving' ? 'Applying…' : '✓ Save Preferences'}
			</button>
		</div>
	</header>

	<div class="settings-content-grid">
		<!-- Section 1: macOS System Integration -->
		<section class="settings-card">
			<div class="card-header">
				<span class="card-icon">🖥️</span>
				<div>
					<h2 class="card-title">macOS Desktop & System Integration</h2>
					<p class="card-desc">Operating system hooks, menu bar extra, App Chooser, and URL scheme handlers.</p>
				</div>
			</div>

			<div class="options-list">
				<label class="toggle-row">
					<div class="toggle-info">
						<span class="toggle-label">Show in Mac Menu Bar (Status Extra)</span>
						<span class="toggle-sub">Places the 🎬 Showrunner quick icon in the macOS top status bar for instant canvas summon.</span>
					</div>
					<input type="checkbox" bind:checked={menuBarIcon} onchange={saveSettings} />
				</label>

				<label class="toggle-row">
					<div class="toggle-info">
						<span class="toggle-label">Keep in macOS Dock & App Chooser</span>
						<span class="toggle-sub">Shows Showrunner Media Studio in Cmd+Tab and maintains an active icon in the Dock.</span>
					</div>
					<input type="checkbox" bind:checked={dockShortcut} onchange={saveSettings} />
				</label>

				<label class="toggle-row">
					<div class="toggle-info">
						<span class="toggle-label">Register Custom Protocol Handlers (`showrunner://` & `aimvs://`)</span>
						<span class="toggle-sub">Allows external web links, terminal scripts, and the Matrix to trigger Showrunner compilation workflows directly.</span>
					</div>
					<input type="checkbox" bind:checked={protocolHandler} onchange={saveSettings} />
				</label>

				<label class="toggle-row">
					<div class="toggle-info">
						<span class="toggle-label">Global Summon Hotkey (`Cmd+Shift+S`)</span>
						<span class="toggle-sub">Press Cmd+Shift+S anywhere in macOS to focus the Showrunner Workstation.</span>
					</div>
					<input type="checkbox" bind:checked={globalHotkey} onchange={saveSettings} />
				</label>

				<label class="toggle-row">
					<div class="toggle-info">
						<span class="toggle-label">Launch on macOS Startup</span>
						<span class="toggle-sub">Automatically launch Showrunner Media Studio background service when logging into your Mac.</span>
					</div>
					<input type="checkbox" bind:checked={launchOnStartup} onchange={saveSettings} />
				</label>
			</div>

			<div class="card-actions-bar">
				<button type="button" class="btn-chip" onclick={copyProtocolLink}>
					📋 Copy Protocol Link (`showrunner://`)
				</button>
				<button type="button" class="btn-chip" onclick={() => showToast('📌 Dock shortcut refreshed in macOS Launch Services')}>
					📌 Refresh Dock Icon
				</button>
				{#if onNavigateStation}
					<button type="button" class="btn-chip" onclick={() => onNavigateStation('compilation')}>
						🎬 Launch Compilation NLE
					</button>
					<button type="button" class="btn-chip" onclick={() => onNavigateStation('command')}>
						🛰️ Command Hub
					</button>
				{/if}
			</div>
		</section>

		<!-- Section 2: Hardware & VideoToolbox Encoding Engine -->
		<section class="settings-card">
			<div class="card-header">
				<span class="card-icon">⚡</span>
				<div>
					<h2 class="card-title">Hardware Acceleration & Render Engine</h2>
					<p class="card-desc">Apple Silicon VideoToolbox M4 integration, broadcast framerates, and color pipeline.</p>
				</div>
			</div>

			<div class="options-list">
				<div class="field-row">
					<span class="field-label">Active Video Encoder</span>
					<div class="radio-cards-grid">
						<button
							type="button"
							class="radio-card"
							class:selected={videoEncoder === 'mac-hardware-h264'}
							onclick={() => { videoEncoder = 'mac-hardware-h264'; saveSettings(); }}
						>
							<div class="radio-card-header">
								<span class="radio-title">Apple Silicon VideoToolbox</span>
								<span class="badge-mini green">RECOMMENDED</span>
							</div>
							<p class="radio-sub">Hardware H.264 1080p24 with zero CPU thermal throttling and 15x real-time compilation speeds.</p>
						</button>

						<button
							type="button"
							class="radio-card"
							class:selected={videoEncoder === 'prores'}
							onclick={() => { videoEncoder = 'prores'; saveSettings(); }}
						>
							<div class="radio-card-header">
								<span class="radio-title">Apple ProRes 422 HQ</span>
								<span class="badge-mini cyan">BROADCAST MASTER</span>
							</div>
							<p class="radio-sub">Uncompressed 10-bit broadcast archival master for linear TV, Apple TV, and Roku transcoding.</p>
						</button>

						<button
							type="button"
							class="radio-card"
							class:selected={videoEncoder === 'software-h264'}
							onclick={() => { videoEncoder = 'software-h264'; saveSettings(); }}
						>
							<div class="radio-card-header">
								<span class="radio-title">Software libx264</span>
								<span class="badge-mini gray">CPU FALLBACK</span>
							</div>
							<p class="radio-sub">Software encoder fallback when hardware codecs are bound by other processes.</p>
						</button>
					</div>
				</div>

				<label class="toggle-row">
					<div class="toggle-info">
						<span class="toggle-label">SMPTE Title & Action Safe Guides</span>
						<span class="toggle-sub">Displays broadcast 90% action-safe and 80% title-safe guides on monitor canvas.</span>
					</div>
					<input type="checkbox" bind:checked={safeGuides} onchange={saveSettings} />
				</label>
			</div>
		</section>

		<!-- Section 3: Broadcast Audio DSP & EBU R128 Normalization -->
		<section class="settings-card">
			<div class="card-header">
				<span class="card-icon">📻</span>
				<div>
					<h2 class="card-title">Broadcast Audio DSP & Loudness</h2>
					<p class="card-desc">Loudness compliance, sidechain speech attenuation, and true peak protection.</p>
				</div>
			</div>

			<div class="options-list">
				<div class="field-row">
					<span class="field-label">Target Loudness Normalization</span>
					<select class="settings-select" bind:value={loudnessTarget} onchange={saveSettings}>
						<option value="-14.0 LUFS">-14.0 LUFS (Online & Streaming Master · Default)</option>
						<option value="-16.0 LUFS">-16.0 LUFS (Podcast & Mobile Standard)</option>
						<option value="-23.0 LUFS">-23.0 LUFS (EBU R128 Linear Television Broadcast)</option>
						<option value="-24.0 LUFS">-24.0 LUFS (ATSC A/85 US TV Standard)</option>
					</select>
				</div>

				<div class="field-row">
					<span class="field-label">Default Voiceover Ducking Attenuation</span>
					<select class="settings-select" bind:value={duckingAmount} onchange={saveSettings}>
						<option value="-14 dB">-14 dB (Balanced Speech Clarity · Recommended)</option>
						<option value="-18 dB">-18 dB (Aggressive Hip-Hop / Heavy Bass Cut)</option>
						<option value="-12 dB">-12 dB (Subtle Ambient / Acoustic Ducking)</option>
					</select>
				</div>

				<div class="field-row">
					<span class="field-label">Audio Sample Rate</span>
					<input type="text" class="settings-input mono" bind:value={sampleRate} readonly />
				</div>
			</div>
		</section>

		<!-- Section 4: OCME Registry & W3C Split Sheets -->
		<section class="settings-card">
			<div class="card-header">
				<span class="card-icon">📜</span>
				<div>
					<h2 class="card-title">OCME Registry & Royalty Split Engine</h2>
					<p class="card-desc">Automated W3C did:webvh document minting and pro-rata duration calculation.</p>
				</div>
			</div>

			<div class="options-list">
				<div class="field-row">
					<span class="field-label">OCME Registry Domain</span>
					<input type="text" class="settings-input mono" bind:value={registryDomain} onchange={saveSettings} />
				</div>

				<div class="field-row">
					<span class="field-label">Showrunner Curator DID</span>
					<input type="text" class="settings-input mono" bind:value={showrunnerDid} onchange={saveSettings} />
				</div>

				<div class="field-row">
					<span class="field-label">Showrunner Reserve Share (%)</span>
					<div class="range-row">
						<input type="range" min="0" max="30" step="1" bind:value={curatorReservePercent} onchange={saveSettings} />
						<span class="range-val mono">{curatorReservePercent}%</span>
					</div>
				</div>

				<label class="toggle-row">
					<div class="toggle-info">
						<span class="toggle-label">Auto-Publish to RIC on 1-Click Package</span>
						<span class="toggle-sub">Mint W3C DID document and register signed publication receipt directly with the Registry Gateway.</span>
					</div>
					<input type="checkbox" bind:checked={autoPublishRic} onchange={saveSettings} />
				</label>
			</div>
		</section>
	</div>
</div>

<style>
	.settings-viewport {
		flex: 1;
		overflow-y: auto;
		background: #070a12;
		color: #e2e8f0;
		padding: 24px;
		display: flex;
		flex-direction: column;
		gap: 24px;
	}

	.settings-toast {
		position: fixed;
		bottom: 24px;
		right: 24px;
		background: #10b981;
		color: #042f2e;
		font-weight: 700;
		font-size: 13px;
		padding: 10px 18px;
		border-radius: 8px;
		box-shadow: 0 10px 25px rgba(0, 0, 0, 0.5);
		z-index: 100;
		animation: slideUp 0.2s ease-out;
	}

	@keyframes slideUp {
		from { opacity: 0; transform: translateY(10px); }
		to { opacity: 1; transform: translateY(0); }
	}

	.settings-header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		padding-bottom: 20px;
		border-bottom: 1px solid #1e293b;
	}

	.brand-tag-row {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-bottom: 4px;
	}

	.brand-eyebrow {
		font-size: 11px;
		font-weight: 800;
		letter-spacing: 0.1em;
		color: #38bdf8;
	}

	.live-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: #10b981;
		box-shadow: 0 0 6px #10b981;
	}

	.settings-title {
		font-size: 20px;
		font-weight: 800;
		color: #f8fafc;
		margin: 0 0 6px;
	}

	.settings-sub {
		font-size: 13px;
		color: #94a3b8;
		margin: 0;
		max-width: 720px;
	}

	.settings-header-actions {
		display: flex;
		gap: 10px;
	}

	.btn-primary {
		background: #0284c7;
		color: #ffffff;
		border: none;
		border-radius: 6px;
		font-size: 12px;
		font-weight: 700;
		padding: 8px 16px;
		cursor: pointer;
		transition: background 0.15s;
	}

	.btn-primary:hover {
		background: #0369a1;
	}

	.btn-secondary {
		background: #1e293b;
		color: #cbd5e1;
		border: 1px solid #334155;
		border-radius: 6px;
		font-size: 12px;
		font-weight: 600;
		padding: 8px 14px;
		cursor: pointer;
		transition: all 0.15s;
	}

	.btn-secondary:hover {
		background: #334155;
		color: #ffffff;
	}

	.settings-content-grid {
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: 20px;
	}

	.settings-card {
		background: #0f172a;
		border: 1px solid #1e293b;
		border-radius: 10px;
		padding: 20px;
		display: flex;
		flex-direction: column;
		gap: 16px;
	}

	.card-header {
		display: flex;
		align-items: flex-start;
		gap: 12px;
	}

	.card-icon {
		font-size: 24px;
	}

	.card-title {
		font-size: 15px;
		font-weight: 800;
		color: #f1f5f9;
		margin: 0 0 2px;
	}

	.card-desc {
		font-size: 11px;
		color: #64748b;
		margin: 0;
	}

	.options-list {
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.toggle-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
		cursor: pointer;
		padding: 6px 0;
		border-bottom: 1px solid #141d2f;
	}

	.toggle-info {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.toggle-label {
		font-size: 13px;
		font-weight: 600;
		color: #e2e8f0;
	}

	.toggle-sub {
		font-size: 11px;
		color: #64748b;
	}

	input[type="checkbox"] {
		width: 18px;
		height: 18px;
		accent-color: #0284c7;
		cursor: pointer;
	}

	.field-row {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.field-label {
		font-size: 12px;
		font-weight: 600;
		color: #94a3b8;
	}

	.settings-select, .settings-input {
		background: #121827;
		border: 1px solid #334155;
		color: #f8fafc;
		border-radius: 6px;
		padding: 8px 12px;
		font-size: 12px;
		outline: none;
	}

	.radio-cards-grid {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.radio-card {
		background: #121827;
		border: 1px solid #1e293b;
		border-radius: 8px;
		padding: 10px 14px;
		text-align: left;
		cursor: pointer;
		transition: all 0.15s;
	}

	.radio-card:hover {
		border-color: #334155;
		background: #162032;
	}

	.radio-card.selected {
		border-color: #0284c7;
		background: rgba(2, 132, 199, 0.1);
	}

	.radio-card-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: 2px;
	}

	.radio-title {
		font-size: 13px;
		font-weight: 700;
		color: #f1f5f9;
	}

	.radio-sub {
		font-size: 11px;
		color: #64748b;
		margin: 0;
	}

	.badge-mini {
		font-size: 9px;
		font-weight: 800;
		padding: 1px 6px;
		border-radius: 3px;
		text-transform: uppercase;
	}

	.badge-mini.green { background: rgba(16, 185, 129, 0.2); color: #34d399; }
	.badge-mini.cyan { background: rgba(56, 189, 248, 0.2); color: #38bdf8; }
	.badge-mini.gray { background: #1e293b; color: #94a3b8; }

	.range-row {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	input[type="range"] {
		flex: 1;
		accent-color: #0284c7;
	}

	.range-val {
		font-size: 13px;
		font-weight: 700;
		color: #38bdf8;
		width: 40px;
	}

	.card-actions-bar {
		display: flex;
		gap: 10px;
		margin-top: 6px;
	}

	.btn-chip {
		background: #162032;
		border: 1px solid #334155;
		color: #cbd5e1;
		font-size: 11px;
		font-weight: 600;
		padding: 6px 12px;
		border-radius: 6px;
		cursor: pointer;
		transition: all 0.15s;
	}

	.btn-chip:hover {
		background: #1e293b;
		color: #ffffff;
		border-color: #475569;
	}

	.mono {
		font-family: 'JetBrains Mono', monospace;
	}
</style>
