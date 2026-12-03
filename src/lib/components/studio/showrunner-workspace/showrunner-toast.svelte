<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';

	interface Props {
		message: string;
	}

	let { message }: Props = $props();
</script>

{#if message}
	<div class="showrunner-toast" role="status">
		<span class="toast-indicator" aria-hidden="true">
			<StudioIcon name="zap" size={14} />
		</span>
		<span>{message}</span>
	</div>
{/if}

<style>
	.showrunner-toast {
		position: fixed;
		bottom: 24px;
		right: 24px;
		background: var(--color-surface-glass-strong);
		border: 1px solid var(--color-accent-interactive-border);
		box-shadow: var(--shadow-dock);
		backdrop-filter: blur(16px);
		-webkit-backdrop-filter: blur(16px);
		color: var(--color-text-primary);
		padding: 10px 18px;
		border-radius: var(--radius-full);
		display: inline-flex;
		align-items: center;
		gap: 8px;
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		z-index: var(--z-toast);
		animation: toastSlideIn var(--duration-base) var(--ease-dock);
	}

	@keyframes toastSlideIn {
		from {
			opacity: 0;
			transform: translateY(8px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	.toast-indicator {
		display: inline-flex;
		color: var(--color-accent-interactive);
	}
</style>
