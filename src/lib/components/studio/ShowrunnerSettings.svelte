<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { page } from '$app/state';
	import ProviderSettingsPanel from './ProviderSettingsPanel.svelte';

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
	let splitMode = $state<'pro-rata' | 'equal'>('pro-rata');
	let curatorReservePercent = $state(10);
	let autoPublishRic = $state(false);

	let stationBugPos = $state<'top-right' | 'top-left'>('top-right');
	let stationBugHeight = $state(56);

	let saveStatus = $state<'saved' | 'saving' | 'dirty'>('saved');
	let hydrated = $state(false);
	let preferencesReadBack = $state(false);
	let loadNotice = $state('');
	let toastMessage = $state<string | null>(null);
	let toastTimer: ReturnType<typeof setTimeout> | undefined;
	const showrunnerIdentity = $derived(page.data.showrunnerIdentity);
	const verdict = $derived.by(() => {
		if (!hydrated)
			return {
				label: 'CHECKING PREFERENCES',
				detail: 'Reading this browser preference store…',
				next: 'Change a setting, then Save Preferences.',
				tone: 'checking'
			};
		if (loadNotice)
			return {
				label: 'PREFERENCES DEGRADED',
				detail: 'Stored preferences were not loaded; defaults are shown.',
				next: 'Save Preferences to write a verified value.',
				tone: 'blocked'
			};
		if (saveStatus === 'saving')
			return {
				label: 'SAVING PREFERENCES',
				detail: 'Writing to this browser preference store…',
				next: 'Wait for the verified read-back.',
				tone: 'checking'
			};
		if (saveStatus === 'dirty')
			return {
				label: 'SAVE FAILED',
				detail: 'The last write was not verified; nothing else changed.',
				next: 'Save Preferences to retry the write.',
				tone: 'blocked'
			};
		if (!preferencesReadBack)
			return {
				label: 'DEFAULTS',
				detail: 'No stored preferences in this browser; defaults are shown.',
				next: 'Change a setting, then Save Preferences.',
				tone: 'checking'
			};
		return {
			label: 'SETTINGS READY',
			detail: 'Preferences were read back from this browser store.',
			next: 'Change a setting, then Save Preferences.',
			tone: 'ready'
		};
	});

	function showToast(msg: string) {
		if (toastTimer) clearTimeout(toastTimer);
		toastMessage = msg;
		toastTimer = setTimeout(() => {
			toastMessage = null;
			toastTimer = undefined;
		}, 3000);
	}

	onDestroy(() => {
		if (toastTimer) clearTimeout(toastTimer);
	});

	const PREFERENCES_KEY = 'showrunner_studio_prefs';

	function preferencesVerified(expected: Record<string, unknown>, raw: string | null): boolean {
		if (raw === null) return false;
		try {
			const parsed = JSON.parse(raw) as Record<string, unknown>;
			return Object.entries(expected).every(([key, value]) => parsed[key] === value);
		} catch {
			return false;
		}
	}

	function saveSettings() {
		saveStatus = 'saving';
		if (typeof window === 'undefined') {
			saveStatus = 'dirty';
			return;
		}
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
			splitMode,
			curatorReservePercent,
			autoPublishRic,
			stationBugPos,
			stationBugHeight
		};
		try {
			localStorage.setItem(PREFERENCES_KEY, JSON.stringify(payload));
		} catch {
			saveStatus = 'dirty';
			showToast('preferences_save_failed — the browser store rejected the write; nothing changed.');
			return;
		}
		if (!preferencesVerified(payload, localStorage.getItem(PREFERENCES_KEY))) {
			saveStatus = 'dirty';
			showToast('preferences_save_unverified — the write could not be read back.');
			return;
		}
		window.dispatchEvent(new CustomEvent('showrunner-settings-updated', { detail: payload }));
		preferencesReadBack = true;
		saveStatus = 'saved';
		showToast(
			'✓ Preferences saved to this browser store. Native macOS integrations are unavailable in this build.'
		);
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
		splitMode = 'pro-rata';
		curatorReservePercent = 10;
		autoPublishRic = false;
		stationBugPos = 'top-right';
		stationBugHeight = 56;
		saveSettings();
	}

	function copyProtocolLink() {
		if (typeof navigator !== 'undefined' && navigator.clipboard) {
			void navigator.clipboard
				.writeText('showrunner://compilation')
				.then(() =>
					showToast(
						'Copied showrunner://compilation. Protocol handlers are registered by the desktop installer, not by this browser preference.'
					)
				)
				.catch(() =>
					showToast(
						'The protocol URI could not be copied. Select showrunner://compilation and copy it manually.'
					)
				);
		}
	}

	onMount(() => {
		if (typeof window === 'undefined') return;
		let saved: string | null;
		try {
			saved = localStorage.getItem(PREFERENCES_KEY);
		} catch {
			loadNotice =
				'preferences_unreadable — this browser refused the preference store read; defaults are shown and nothing was changed.';
			hydrated = true;
			return;
		}
		if (saved) {
			try {
				const data = JSON.parse(saved);
				if (data.menuBarIcon !== undefined) menuBarIcon = data.menuBarIcon;
				if (data.dockShortcut !== undefined) dockShortcut = data.dockShortcut;
				if (data.protocolHandler !== undefined) protocolHandler = data.protocolHandler;
				if (data.globalHotkey !== undefined) globalHotkey = data.globalHotkey;
				if (data.launchOnStartup !== undefined) launchOnStartup = data.launchOnStartup;
				if (data.videoEncoder !== undefined) videoEncoder = data.videoEncoder;
				if (data.safeGuides !== undefined) safeGuides = data.safeGuides;
				if (data.verticalGuide !== undefined) verticalGuide = data.verticalGuide;
				if (data.bottomVignette !== undefined) bottomVignette = data.bottomVignette;
				if (data.loudnessTarget !== undefined) loudnessTarget = data.loudnessTarget;
				if (data.duckingAmount !== undefined) duckingAmount = data.duckingAmount;
				if (data.sampleRate !== undefined) sampleRate = data.sampleRate;
				if (data.registryDomain !== undefined) registryDomain = data.registryDomain;
				if (data.splitMode !== undefined) splitMode = data.splitMode;
				if (data.curatorReservePercent !== undefined)
					curatorReservePercent = data.curatorReservePercent;
				autoPublishRic = false;
				if (data.stationBugPos !== undefined) stationBugPos = data.stationBugPos;
				if (data.stationBugHeight !== undefined) stationBugHeight = data.stationBugHeight;
				preferencesReadBack = true;
			} catch {
				loadNotice =
					'preferences_load_failed — the stored preferences could not be parsed; defaults are shown and nothing was changed.';
			}
		}
		hydrated = true;
	});
</script>

<div class="settings-viewport">
	<!-- Toast Notification -->
	{#if toastMessage}
		<div class="studio-toast" role="status">
			<span>{toastMessage}</span>
		</div>
	{/if}

	<header class="settings-header">
		<div>
			{#if !embedded}
				<div class="brand-tag-row">
					<span class="brand-eyebrow">THE AI MUSIC VIDEO SHOW · AIMVS LLC</span>
				</div>
			{/if}
			<h1 class="settings-title">Showrunner Operator Preferences</h1>
			<p class="settings-sub">
				Browser-saved preferences for this workstation. Native macOS desktop hooks are unavailable
				in this build; encoder, loudness and royalty settings are recorded here but owned by the
				compilation draft, the final review and the server-side split engine.
			</p>
		</div>

		<div class="settings-header-actions">
			<button type="button" class="btn-secondary" onclick={resetDefaults}> Reset Defaults </button>
			<button type="button" class="btn-primary" onclick={saveSettings}>
				{saveStatus === 'saving' ? 'Saving…' : '✓ Save Preferences'}
			</button>
		</div>
	</header>

	<div
		class="verdict"
		class:ready={verdict.tone === 'ready'}
		class:blocked={verdict.tone === 'blocked'}
		role="status"
	>
		<strong>{verdict.label}</strong>
		<span>{verdict.detail}</span>
		<span class="verdict-next">
			Next: {verdict.next} · 0 native desktop integrations active in this build.
		</span>
	</div>

	{#if loadNotice}<p class="prefs-error" role="alert">{loadNotice}</p>{/if}

	<ProviderSettingsPanel {onNavigateStation} />

	<div class="settings-content-grid">
		<!-- Section 1: macOS System Integration -->
		<section class="settings-card">
			<div class="card-header">
				<span class="card-icon">🖥️</span>
				<div>
					<h2 class="card-title">macOS Desktop Hooks (Unavailable)</h2>
					<p class="card-desc">
						Menu bar extra, Dock, app switcher, login item and URL scheme registration.
					</p>
				</div>
			</div>

			<p class="card-unavailable" id="native-unavailable" role="note">
				Native macOS integrations are unavailable in this build: the desktop host exposes no
				menu-bar, Dock, protocol, hotkey, or login-item bridge, so these toggles are disabled and
				are never applied. Protocol handlers are registered by the desktop installer, not toggleable
				here.
			</p>

			<div class="options-list">
				<label class="toggle-row disabled">
					<div class="toggle-info">
						<span class="toggle-label">Show in menu bar extra</span>
						<span class="toggle-sub"
							>Places the Showrunner quick icon in the macOS menu bar for instant canvas summon.</span
						>
					</div>
					<input type="checkbox" checked={false} disabled aria-describedby="native-unavailable" />
				</label>

				<label class="toggle-row disabled">
					<div class="toggle-info">
						<span class="toggle-label">Keep in Dock and app switcher</span>
						<span class="toggle-sub"
							>Shows Showrunner Media Studio in the app switcher (⌘-Tab) and keeps an active icon in
							the Dock.</span
						>
					</div>
					<input type="checkbox" checked={false} disabled aria-describedby="native-unavailable" />
				</label>

				<label class="toggle-row disabled">
					<div class="toggle-info">
						<span class="toggle-label">
							Register protocol handlers (<code>showrunner://</code> and <code>aimvs://</code>)
						</span>
						<span class="toggle-sub"
							>External links and terminal scripts can open the workstation only after the desktop
							installer registers the scheme.</span
						>
					</div>
					<input type="checkbox" checked={false} disabled aria-describedby="native-unavailable" />
				</label>

				<label class="toggle-row disabled">
					<div class="toggle-info">
						<span class="toggle-label">Global summon hotkey (⌘⇧S)</span>
						<span class="toggle-sub"
							>Press ⌘⇧S anywhere in macOS to focus the Showrunner workstation.</span
						>
					</div>
					<input type="checkbox" checked={false} disabled aria-describedby="native-unavailable" />
				</label>

				<label class="toggle-row disabled">
					<div class="toggle-info">
						<span class="toggle-label">Launch at login</span>
						<span class="toggle-sub"
							>Automatically launch the Showrunner background service when logging in.</span
						>
					</div>
					<input type="checkbox" checked={false} disabled aria-describedby="native-unavailable" />
				</label>
			</div>

			<div class="card-actions-bar">
				<button type="button" class="btn-chip" onclick={copyProtocolLink}>
					Copy protocol URI (<code>showrunner://</code>)
				</button>
				<button
					type="button"
					class="btn-chip"
					disabled
					title="Unavailable in this build: the desktop host exposes no Dock or Launch Services bridge."
				>
					Refresh Dock icon (unavailable)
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

		<!-- Section 2: Render defaults (recorded, not yet applied) -->
		<section class="settings-card">
			<div class="card-header">
				<span class="card-icon">⚡</span>
				<div>
					<h2 class="card-title">Render Defaults (Not Yet Applied)</h2>
					<p class="card-desc">
						Encoder and guide preferences recorded for future sessions. The saved compilation draft
						and the final review own the render plan today.
					</p>
				</div>
			</div>

			<p class="card-unavailable" id="render-defaults-note" role="note">
				Defaults for new sessions (not yet applied to renders). The encoder is chosen in the
				compilation draft and final review; safe-area, vertical and vignette overlays are
				preview-only and are not burned into the master. Change the encoder in the Compilation
				station or the Final Review dialog.
			</p>

			<div class="options-list">
				<div class="field-row">
					<span class="field-label">Encoder Preference (recorded, not applied)</span>
					<div class="radio-cards-grid">
						<button
							type="button"
							class="radio-card"
							class:selected={videoEncoder === 'mac-hardware-h264'}
							disabled
							title="Recorded preference only: the render plan is owned by the saved draft and final review."
						>
							<div class="radio-card-header">
								<span class="radio-title">VideoToolbox H.264</span>
								<span class="badge-mini green">PREFERRED</span>
							</div>
							<p class="radio-sub">
								Used only when the host FFmpeg probe reports VideoToolbox at render time.
							</p>
						</button>

						<button
							type="button"
							class="radio-card"
							class:selected={videoEncoder === 'prores'}
							disabled
							title="Recorded preference only: the render plan is owned by the saved draft and final review."
						>
							<div class="radio-card-header">
								<span class="radio-title">ProRes 422 HQ</span>
								<span class="badge-mini cyan">ARCHIVAL MASTER</span>
							</div>
							<p class="radio-sub">
								ProRes 422 HQ (10-bit) archival master for broadcast and library transcoding.
							</p>
						</button>

						<button
							type="button"
							class="radio-card"
							class:selected={videoEncoder === 'software-h264'}
							disabled
							title="Recorded preference only: the render plan is owned by the saved draft and final review."
						>
							<div class="radio-card-header">
								<span class="radio-title">Software libx264</span>
								<span class="badge-mini gray">CPU FALLBACK</span>
							</div>
							<p class="radio-sub">
								Software fallback when the host reports no usable hardware encoder.
							</p>
						</button>
					</div>
				</div>

				<label class="toggle-row disabled">
					<div class="toggle-info">
						<span class="toggle-label">SMPTE title and action safe guides (preview-only)</span>
						<span class="toggle-sub"
							>Displays 90% action-safe and 80% title-safe guides on the monitor canvas only.</span
						>
					</div>
					<input type="checkbox" checked={false} disabled aria-describedby="render-defaults-note" />
				</label>

				<label class="toggle-row disabled">
					<div class="toggle-info">
						<span class="toggle-label">9:16 vertical safe-area overlay (preview-only)</span>
						<span class="toggle-sub"
							>Projects vertical social boundaries over the widescreen preview only.</span
						>
					</div>
					<input type="checkbox" checked={false} disabled aria-describedby="render-defaults-note" />
				</label>

				<label class="toggle-row disabled">
					<div class="toggle-info">
						<span class="toggle-label">Lower-third contrast vignette (preview-only)</span>
						<span class="toggle-sub"
							>Darkens the lower preview edge for caption readability; it is not rendered into the
							master.</span
						>
					</div>
					<input type="checkbox" checked={false} disabled aria-describedby="render-defaults-note" />
				</label>

				<div class="field-row">
					<label class="field-label" for="station-bug-pos">Station bug position default</label>
					<select id="station-bug-pos" class="settings-select" disabled>
						<option value="top-right">Top-right (standard broadcast · default)</option>
						<option value="top-left">Top-left</option>
					</select>
				</div>

				<div class="field-row">
					<label class="field-label" for="station-bug-height">Station bug render height (px)</label>
					<input
						id="station-bug-height"
						type="number"
						class="settings-input mono"
						min="32"
						max="128"
						step="4"
						value={stationBugHeight}
						disabled
					/>
				</div>
			</div>
		</section>

		<!-- Section 3: Audio DSP defaults (recorded, not yet applied) -->
		<section class="settings-card">
			<div class="card-header">
				<span class="card-icon">📻</span>
				<div>
					<h2 class="card-title">Audio DSP Defaults (Not Yet Applied)</h2>
					<p class="card-desc">
						Loudness and ducking preferences recorded for future sessions. The final review owns the
						mastering target and the renderer applies a fixed ducking curve.
					</p>
				</div>
			</div>

			<p class="card-unavailable" id="audio-defaults-note" role="note">
				Defaults for new sessions (not yet applied to renders). Choose the loudness target and
				normalization in the Final Review dialog; ducking depth is fixed by the renderer (sidechain
				threshold 0.03, ratio 8, 20 ms attack, 300 ms release).
			</p>

			<div class="options-list">
				<div class="field-row">
					<label class="field-label" for="loudness-target"
						>Target loudness default (recorded, not applied)</label
					>
					<select id="loudness-target" class="settings-select" disabled>
						<option value="-14.0 LUFS">-14.0 LUFS (streaming default)</option>
						<option value="-16.0 LUFS">-16.0 LUFS (podcast and mobile)</option>
						<option value="-23.0 LUFS">-23.0 LUFS (EBU R128 linear television)</option>
						<option value="-24.0 LUFS">-24.0 LUFS (ATSC A/85 US television)</option>
					</select>
				</div>

				<div class="field-row">
					<label class="field-label" for="ducking-amount"
						>Voiceover ducking depth default (renderer fixed)</label
					>
					<select id="ducking-amount" class="settings-select" disabled>
						<option value="-14 dB">-14 dB (renderer default)</option>
						<option value="-18 dB">-18 dB (preference only)</option>
						<option value="-12 dB">-12 dB (preference only)</option>
					</select>
				</div>

				<div class="field-row">
					<label class="field-label" for="audio-sample-rate">Audio sample rate</label>
					<input
						id="audio-sample-rate"
						type="text"
						class="settings-input mono"
						bind:value={sampleRate}
						readonly
					/>
				</div>
			</div>
		</section>

		<!-- Section 4: OCME Registry & W3C Split Sheets -->
		<section class="settings-card">
			<div class="card-header">
				<span class="card-icon">📜</span>
				<div>
					<h2 class="card-title">OCME Registry & Royalty Split Engine</h2>
					<p class="card-desc">
						OCME-bound did:webvh DID method attribution and duration-based allocation. Configuration
						alone is never identity evidence.
					</p>
				</div>
			</div>

			<div class="options-list">
				<div class="field-row">
					<label class="field-label" for="registry-domain"
						>OCME Registry Domain (server-configured)</label
					>
					<input
						id="registry-domain"
						type="text"
						class="settings-input mono"
						bind:value={registryDomain}
						readonly
					/>
				</div>

				<div class="field-row">
					<label class="field-label" for="showrunner-curator-did">Showrunner Curator DID</label>
					<input
						id="showrunner-curator-did"
						type="text"
						class="settings-input mono"
						value={showrunnerIdentity?.status === 'resolved'
							? showrunnerIdentity.identity.did
							: (showrunnerIdentity?.code ?? 'showrunner_identity_required')}
						readonly
					/>
				</div>

				<div class="field-row">
					<label class="field-label" for="ocme-verified-operator">OCME-Verified Operator</label>
					<input
						id="ocme-verified-operator"
						type="text"
						class="settings-input mono"
						value={showrunnerIdentity?.status === 'resolved'
							? showrunnerIdentity.identity.email
							: 'Identity unavailable'}
						readonly
					/>
				</div>

				<div class="field-row">
					<label class="field-label" for="creator-allocation-mode">Creator Allocation Mode</label>
					<select
						id="creator-allocation-mode"
						class="settings-input"
						bind:value={splitMode}
						onchange={saveSettings}
					>
						<option value="pro-rata">Pro-rata by airtime</option>
						<option value="equal">Equal shares</option>
					</select>
				</div>

				<div class="field-row">
					<label class="field-label" for="showrunner-reserve-share"
						>Showrunner Reserve Share (%)</label
					>
					<div class="range-row">
						<input
							id="showrunner-reserve-share"
							type="range"
							min="0"
							max="30"
							step="1"
							bind:value={curatorReservePercent}
							onchange={saveSettings}
						/>
						<span class="range-val mono">{curatorReservePercent}%</span>
					</div>
				</div>

				<label class="toggle-row">
					<div class="toggle-info">
						<span class="toggle-label">Auto-Publish to RIC on 1-Click Package (Unavailable)</span>
						<span class="toggle-sub"
							>Registry publication remains locked until a verified Registry roundtrip is bound.</span
						>
					</div>
					<input type="checkbox" bind:checked={autoPublishRic} disabled />
				</label>
			</div>
		</section>
	</div>
</div>

<style>
	.settings-viewport {
		flex: 1;
		overflow-y: auto;
		background: var(--color-surface-bg);
		color: var(--color-text-secondary);
		padding: 24px;
		display: flex;
		flex-direction: column;
		gap: 24px;
	}

	.settings-header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		padding-bottom: 20px;
		border-bottom: 1px solid var(--color-border-subtle);
	}

	.brand-tag-row {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-bottom: 4px;
	}

	.brand-eyebrow {
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
		color: var(--color-accent-interactive);
	}

	.verdict {
		display: grid;
		gap: 0.2rem;
		margin-top: -8px;
		padding: 0.65rem 0.85rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-sunken);
	}

	.verdict.ready {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
	}

	.verdict.blocked {
		border-color: var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
	}

	.verdict strong {
		font-size: var(--text-sm);
		letter-spacing: var(--tracking-wide);
	}

	.verdict span {
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
	}

	.prefs-error {
		margin: 0;
		padding: 0.6rem 0.8rem;
		border: 1px solid var(--color-status-danger-border);
		border-radius: var(--radius-md);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
		font-size: var(--text-sm);
	}

	.settings-title {
		font-size: var(--text-xl);
		font-weight: var(--weight-bold);
		color: var(--color-text-primary);
		margin: 0 0 6px;
	}

	.settings-sub {
		font-size: var(--text-sm);
		color: var(--color-text-muted);
		margin: 0;
		max-width: 720px;
	}

	.settings-header-actions {
		display: flex;
		gap: 10px;
	}

	.btn-primary {
		background: var(--color-accent-interactive);
		color: var(--color-text-inverse);
		border: none;
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		font-weight: var(--weight-bold);
		padding: 8px 16px;
		cursor: pointer;
		transition: background var(--duration-base) var(--ease-standard);
	}

	.btn-primary:hover {
		background: var(--color-brand-accent);
	}

	.btn-secondary {
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		padding: 8px 14px;
		cursor: pointer;
		transition: all var(--duration-base) var(--ease-standard);
	}

	.btn-secondary:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
		border-color: var(--color-border-strong);
	}

	.settings-content-grid {
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: 20px;
	}

	.settings-card {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-xl);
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
		font-size: var(--text-base);
		font-weight: var(--weight-bold);
		color: var(--color-text-primary);
		margin: 0 0 2px;
	}

	.card-desc {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		margin: 0;
	}

	.options-list {
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.card-unavailable {
		margin: 0;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		padding: 8px 10px;
	}

	.toggle-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
		cursor: pointer;
		padding: 6px 0;
		border-bottom: 1px solid var(--color-border-subtle);
	}

	.toggle-row.disabled {
		opacity: 0.65;
		cursor: not-allowed;
	}

	.toggle-info {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.toggle-label {
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
		color: var(--color-text-secondary);
	}

	.toggle-sub {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}

	input[type='checkbox'] {
		width: 18px;
		height: 18px;
		accent-color: var(--color-accent-interactive);
		cursor: pointer;
	}

	.field-row {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.field-label {
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		color: var(--color-text-muted);
	}

	.settings-select,
	.settings-input {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-primary);
		border-radius: var(--radius-md);
		padding: 8px 12px;
		font-size: var(--text-xs);
		outline: none;
	}

	.settings-select:focus,
	.settings-input:focus {
		border-color: var(--color-accent-interactive);
	}

	.radio-cards-grid {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.radio-card {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		padding: 10px 14px;
		text-align: left;
		cursor: pointer;
		transition: all var(--duration-base) var(--ease-standard);
	}

	.radio-card:hover {
		border-color: var(--color-border-strong);
		background: var(--color-surface-raised);
	}

	.radio-card.selected {
		border-color: var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
	}

	.radio-card-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: 2px;
	}

	.radio-title {
		font-size: var(--text-sm);
		font-weight: var(--weight-bold);
		color: var(--color-text-primary);
	}

	.radio-sub {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		margin: 0;
	}

	.badge-mini {
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		padding: 1px 6px;
		border-radius: var(--radius-sm);
		text-transform: uppercase;
	}

	.badge-mini.green {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}
	.badge-mini.cyan {
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}
	.badge-mini.gray {
		background: var(--color-surface-raised);
		color: var(--color-text-muted);
	}

	.range-row {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	input[type='range'] {
		flex: 1;
		accent-color: var(--color-accent-interactive);
	}

	.range-val {
		font-size: var(--text-sm);
		font-weight: var(--weight-bold);
		color: var(--color-accent-interactive);
		width: 40px;
	}

	.card-actions-bar {
		display: flex;
		gap: 10px;
		margin-top: 6px;
	}

	.btn-chip {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		padding: 6px 12px;
		border-radius: var(--radius-md);
		cursor: pointer;
		transition: all var(--duration-base) var(--ease-standard);
	}

	.btn-chip:hover:not(:disabled) {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
		border-color: var(--color-border-strong);
	}

	.btn-chip:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	.mono {
		font-family: var(--font-mono);
	}

	@media (prefers-reduced-motion: reduce) {
		.btn-primary,
		.btn-secondary,
		.radio-card,
		.btn-chip {
			transition: none;
		}
	}
</style>
