<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
</script>

<div class="title-group">
	<span class="badge-icon" aria-hidden="true">
		<StudioIcon name="film" size={18} />
	</span>
	<div>
		<h1>SHOWRUNNER COMPILATION WORKSTATION</h1>
		<p class="subtitle">Source preview · Draft editing</p>
	</div>
</div>

<style>
	.title-group {
		display: flex;
		align-items: center;
		gap: 10px;
	}

	.badge-icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 32px;
		height: 32px;
		border-radius: var(--radius-md);
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-accent-interactive);
	}

	h1 {
		font-size: var(--text-sm);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
		margin: 0;
		color: var(--color-text-primary);
	}

	.subtitle {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		margin: 0;
	}
</style>
