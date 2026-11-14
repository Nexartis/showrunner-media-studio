<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	interface Props {
		message: string;
	}

	let { message }: Props = $props();
</script>

{#if message}
	<div class="showrunner-toast" role="status">
		<span class="toast-indicator">⚡</span>
		<span>{message}</span>
	</div>
{/if}

<style>
	.showrunner-toast {
		position: absolute;
		top: 60px;
		left: 50%;
		transform: translateX(-50%);
		background: rgba(15, 23, 42, 0.95);
		border: 1px solid rgba(56, 189, 248, 0.4);
		box-shadow:
			0 10px 30px rgba(0, 0, 0, 0.5),
			0 0 20px rgba(56, 189, 248, 0.25);
		backdrop-filter: blur(12px);
		color: var(--color-text-primary);
		padding: 10px 20px;
		border-radius: var(--radius-full, 9999px);
		display: flex;
		align-items: center;
		gap: 10px;
		font-size: 13px;
		font-weight: 600;
		z-index: 1000;
		animation: toastSlideDown 0.25s cubic-bezier(0.16, 1, 0.3, 1);
	}

	@keyframes toastSlideDown {
		from {
			opacity: 0;
			transform: translate(-50%, -10px);
		}
		to {
			opacity: 1;
			transform: translate(-50%, 0);
		}
	}

	.toast-indicator {
		font-size: 14px;
	}
</style>
