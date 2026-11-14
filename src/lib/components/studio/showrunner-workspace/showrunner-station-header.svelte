<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<header class="station-header">
	<div class="header-left">
		<div class="header-badge-row">
			<span class="station-brand">SHOWRUNNER MEDIA STUDIO</span>
			<span class="divider">/</span>
			<h1 class="station-title">THE SHOWRUNNER PORTAL</h1>
		</div>
		<div class="hardware-tags">
			<span class="hw-tag">Streaming −14 LUFS · EBU R128 −23 LUFS</span>
			<span class="hw-tag">did:webvh DID method</span>
			<span class="hw-tag">LOCAL-FIRST WORKSPACE</span>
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

	.station-brand {
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.1em;
		color: var(--color-text-muted);
	}

	.divider {
		color: var(--color-text-muted);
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
</style>
