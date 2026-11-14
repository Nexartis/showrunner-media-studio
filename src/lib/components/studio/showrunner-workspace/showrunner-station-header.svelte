<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<header class="station-header">
	<div class="header-left">
		<div class="header-badge-row">
			<span class="live-pulse"></span>
			<span class="station-brand">SHOWRUNNER MEDIA STUDIO</span>
			<span class="divider">/</span>
			<h1 class="station-title">THE SHOWRUNNER PORTAL</h1>
		</div>
		<div class="hardware-tags">
			<span class="hw-tag accelerated">⚡ APPLE SILICON VIDEOTOOLBOX ACCELERATED</span>
			<span class="hw-tag r128">EBU R128 (-14 LUFS)</span>
			<span class="hw-tag did">W3C DID:WEBVH NATIVE</span>
			<span class="hw-tag local">🟢 LOCAL-FIRST ONLINE</span>
		</div>
	</div>
</header>

<style>
	.station-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 12px 20px;
		background: var(--color-surface-sunken);
		border-bottom: 1px solid var(--color-surface-raised);
		flex-shrink: 0;
	}

	.header-left {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.header-badge-row {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.live-pulse {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--color-status-ok);
		box-shadow: 0 0 10px var(--color-status-ok);
		animation: pulse 2s infinite;
	}

	@keyframes pulse {
		0%,
		100% {
			opacity: 1;
			transform: scale(1);
		}
		50% {
			opacity: 0.4;
			transform: scale(0.9);
		}
	}

	.station-brand {
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.1em;
		color: var(--color-text-muted);
	}

	.divider {
		color: var(--color-text-faint);
	}

	.station-title {
		font-size: 14px;
		font-weight: 800;
		letter-spacing: 0.05em;
		color: var(--color-accent-interactive);
	}

	.hardware-tags {
		display: flex;
		gap: 8px;
	}

	.hw-tag {
		font-size: 10px;
		font-family: 'JetBrains Mono', monospace;
		padding: 2px 6px;
		border-radius: 4px;
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
	}

	.hw-tag.accelerated {
		background: rgba(16, 185, 129, 0.15);
		color: var(--color-status-ok);
		border: 1px solid rgba(16, 185, 129, 0.3);
	}

	.hw-tag.local {
		background: rgba(16, 185, 129, 0.15);
		color: var(--color-status-ok);
		border: 1px solid rgba(16, 185, 129, 0.3);
	}
</style>
