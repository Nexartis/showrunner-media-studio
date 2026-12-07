<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';

	interface Props {
		message: string;
		tone?: 'info' | 'danger';
		onDismiss?: () => void;
	}

	let { message, tone = 'info', onDismiss }: Props = $props();
</script>

{#if message}
	<div
		class="showrunner-toast"
		class:danger={tone === 'danger'}
		role={tone === 'danger' ? 'alert' : 'status'}
	>
		<span class="toast-indicator" aria-hidden="true">
			<StudioIcon name="zap" size={14} />
		</span>
		<span>{message}</span>
		{#if onDismiss}
			<button type="button" class="toast-close" aria-label="Dismiss notification" onclick={onDismiss}>
				×
			</button>
		{/if}
	</div>
{/if}

<style>
	.showrunner-toast {
		position: fixed;
		bottom: var(--space-6);
		right: calc(var(--space-6) + var(--codrive-active-width, 0px));
		background: var(--color-surface-glass-strong);
		border: 1px solid var(--color-accent-interactive-border);
		box-shadow: var(--shadow-dock);
		backdrop-filter: blur(16px);
		-webkit-backdrop-filter: blur(16px);
		color: var(--color-text-primary);
		padding: 10px 16px;
		border-radius: var(--radius-full);
		display: inline-flex;
		align-items: center;
		gap: 8px;
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		z-index: var(--z-toast);
		animation: toastSlideIn var(--duration-base) var(--ease-dock);
	}

	.showrunner-toast.danger {
		border-color: var(--color-status-danger-border);
		color: var(--color-status-danger);
	}

	.showrunner-toast.danger .toast-indicator {
		color: var(--color-status-danger);
	}

	.toast-close {
		border: 0;
		background: transparent;
		color: var(--color-text-muted);
		font-size: var(--text-sm);
		line-height: 1;
		padding: 0 2px;
		cursor: pointer;
		border-radius: var(--radius-sm);
	}

	.toast-close:hover {
		color: var(--color-text-primary);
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
