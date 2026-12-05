<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { envBadgeLabel, SIGN_IN_COPY } from './environment';
	import type { SelectedStudioEnv } from './types';

	interface Props {
		studioEnv: SelectedStudioEnv;
		/** Keeps the operator on the Command station after a magic link. */
		redirectTo?: string;
	}

	let { studioEnv, redirectTo = '/?station=command' }: Props = $props();

	const envLabel = $derived(envBadgeLabel(studioEnv === 'local' ? 'dev' : studioEnv));

	let email = $state('');
	let busy = $state(false);
	let message = $state('');
	let errorMessage = $state('');

	async function submit(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (busy || !email.trim()) return;
		busy = true;
		message = '';
		errorMessage = '';
		try {
			const response = await fetch('/api/auth/start-login', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ email: email.trim(), redirectTo })
			});
			const body = (await response.json()) as {
				success?: boolean;
				message?: string;
				error?: string;
				pollReady?: boolean;
			};
			if (!response.ok || body.success === false) {
				errorMessage = body.error ?? 'The sign-in link could not be requested. Try again.';
				return;
			}
			message =
				body.message ??
				'Check your inbox. The link opens in this browser and returns you to Command.';
		} catch {
			errorMessage = 'The sign-in service could not be reached. Try again.';
		} finally {
			busy = false;
		}
	}
</script>

<section
	class="sign-in-panel"
	data-testid="sign-in-panel"
	aria-labelledby="showrunner-sign-in-title"
>
	<header>
		<p class="eyebrow">Showrunner</p>
		<h2 id="showrunner-sign-in-title">{SIGN_IN_COPY.title}</h2>
		<p class="lede">{SIGN_IN_COPY.body(envLabel)}</p>
	</header>

	<form class="sign-in-form" onsubmit={submit}>
		<label for="work-email">{SIGN_IN_COPY.emailLabel}</label>
		<input
			id="work-email"
			name="email"
			type="email"
			autocomplete="email"
			required
			disabled={busy}
			bind:value={email}
			data-testid="sign-in-email"
		/>
		<button type="submit" class="btn-primary" disabled={busy || !email.trim()}>
			{busy ? 'Sending…' : SIGN_IN_COPY.primary}
		</button>
	</form>

	{#if message}
		<p class="notice ok" role="status">{message}</p>
	{/if}
	{#if errorMessage}
		<p class="notice error" role="alert">{errorMessage}</p>
	{/if}

	<p class="secondary">
		<a href={resolve('/auth')}>{SIGN_IN_COPY.secondary}</a>
	</p>

	<p class="boundary">
		Compilation, Intake, Branding, Review and Clip Studio keep working on this machine without an
		account. Only the Showrunner catalog, live reads and team writes need sign-in.
	</p>
</section>

<style>
	.sign-in-panel {
		margin: auto;
		width: min(34rem, calc(100vw - 2rem));
		display: flex;
		flex-direction: column;
		gap: 1rem;
		padding: 1.4rem 1.5rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-xl);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
	}
	.eyebrow {
		margin: 0;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
		text-transform: uppercase;
	}
	h2 {
		margin: 0.2rem 0 0.35rem;
		color: var(--color-text-primary);
		font-size: var(--text-xl);
		font-weight: var(--weight-bold);
	}
	.lede {
		margin: 0;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		line-height: var(--leading-normal);
	}
	.sign-in-form {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
	}
	.sign-in-form label {
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
	}
	.sign-in-form input {
		min-height: 44px;
		padding: 0.45rem 0.65rem;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		font-size: var(--text-sm);
	}
	.sign-in-form input:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: var(--focus-ring-offset);
	}
	.btn-primary {
		margin-top: 0.3rem;
		min-height: 44px;
		padding: 0.55rem 0.95rem;
		border: 1px solid var(--color-accent-interactive-border);
		border-radius: var(--radius-md);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		font-size: var(--text-sm);
		font-weight: var(--weight-bold);
		cursor: pointer;
	}
	.btn-primary:hover:not(:disabled) {
		filter: brightness(1.12);
	}
	.btn-primary:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	.btn-primary:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: var(--focus-ring-offset);
	}
	.notice {
		margin: 0;
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
	}
	.notice.ok {
		border: 1px solid var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}
	.notice.error {
		border: 1px solid var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}
	.secondary a {
		color: var(--color-accent-interactive);
		font-size: var(--text-xs);
	}
	.boundary {
		margin: 0;
		padding-top: 0.7rem;
		border-top: 1px solid var(--color-border-subtle);
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
	}
</style>
