<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	interface Props {
		status: string;
		detail: string;
		retryCollaboration: () => void;
	}

	let { status, detail, retryCollaboration }: Props = $props();
</script>

<section
	class="collaboration-bar"
	class:connected={status === 'connected'}
	class:attention={['revoked', 'blocked'].includes(status)}
	aria-label="Shared proposal status"
	aria-live="polite"
>
	<div>
		<span class="collaboration-dot" aria-hidden="true"></span>
		<strong
			>{status === 'connected'
				? 'Shared proposal connected'
				: status === 'connecting'
					? 'Connecting shared proposal'
					: status === 'offline'
						? 'Working offline'
						: status === 'revoked'
							? 'Shared access revoked'
							: 'Shared editing setup required'}</strong
		>
		<span>{detail}</span>
	</div>
	<span class="proposal-boundary">Prompt + storyboard only · production truth stays locked</span>
	{#if ['offline', 'revoked', 'blocked'].includes(status)}
		<button type="button" onclick={retryCollaboration}>Try shared editing again</button>
	{/if}
</section>

<style>
	.collaboration-bar {
		display: flex;
		align-items: center;
		gap: 0.8rem;
		margin-bottom: 1rem;
		padding: 0.7rem 0.85rem;
		border: 1px solid var(--color-surface-raised);
		border-radius: 0.65rem;
		background: var(--color-surface-inset);
		color: var(--color-text-muted);
		font-size: 0.65rem;
	}
	.collaboration-bar > div {
		display: grid;
		grid-template-columns: auto 1fr;
		align-items: center;
		gap: 0.15rem 0.5rem;
		min-width: 0;
	}
	.collaboration-bar strong {
		color: var(--color-text-secondary);
	}
	.collaboration-bar > div > span:last-child {
		grid-column: 2;
	}
	.collaboration-dot {
		grid-row: 1 / 3;
		width: 0.48rem;
		height: 0.48rem;
		border-radius: 50%;
		background: var(--color-status-warn);
	}
	.collaboration-bar.connected .collaboration-dot {
		background: var(--color-status-ok);
		box-shadow: 0 0 0.7rem rgba(85, 217, 144, 0.5);
	}
	.collaboration-bar.attention .collaboration-dot {
		background: var(--color-status-danger);
	}
	.proposal-boundary {
		margin-left: auto;
		white-space: nowrap;
		color: var(--color-text-muted);
	}
	.collaboration-bar button {
		border: 1px solid var(--color-border-strong);
		border-radius: 0.4rem;
		background: transparent;
		color: var(--color-text-secondary);
		padding: 0.42rem 0.6rem;
		font: inherit;
		font-weight: 750;
		cursor: pointer;
	}
	.collaboration-bar button:focus-visible {
		outline: 2px solid var(--color-accent-signal);
		outline-offset: 2px;
	}
	@media (max-width: 780px) {
		.collaboration-bar {
			align-items: flex-start;
			flex-wrap: wrap;
		}
		.proposal-boundary {
			width: 100%;
			margin-left: 1rem;
			white-space: normal;
		}
	}
</style>
