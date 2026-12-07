<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { page } from '$app/state';

	const POLL_INTERVAL_MS = 2000;
	const MAX_POLLS = 150; // 5 minutes at 2s

	type Phase =
		| 'idle'
		| 'sending'
		| 'sent'
		| 'polling'
		| 'completed'
		| 'expired'
		| 'error'
		| 'cancelled';

	let phase = $state<Phase>('idle');
	let email = $state('');
	let message = $state('');
	let pollCount = $state(0);
	let timer: ReturnType<typeof setTimeout> | null = null;

	let busy = $derived(phase === 'sending' || phase === 'polling');
	let remaining = $derived(Math.max(0, Math.ceil(((MAX_POLLS - pollCount) * POLL_INTERVAL_MS) / 1000)));

	function stopTimer() {
		if (timer !== null) {
			clearTimeout(timer);
			timer = null;
		}
	}

	function redirectTarget(): string | undefined {
		const requested = page.url.searchParams.get('redirect');
		return requested && requested.startsWith('/') && !requested.startsWith('//') ? requested : undefined;
	}

	async function startLogin(event: SubmitEvent) {
		event.preventDefault();
		stopTimer();
		phase = 'sending';
		message = '';
		pollCount = 0;
		try {
			const response = await fetch('/api/auth/start-login', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ email, redirectTo: redirectTarget() })
			});
			const body = (await response.json()) as { pollReady?: boolean; message?: string };
			message = body.message ?? 'Check your inbox for a sign-in link.';
			if (body.pollReady === false) {
				// No transaction was opened (the neutral anti-enumeration path).
				// Do not poll: there is nothing to poll, and an "expired" state
				// would imply the address is known.
				phase = 'sent';
				return;
			}
			phase = 'polling';
			schedulePoll();
		} catch {
			phase = 'error';
			message = 'We could not reach the sign-in service. Try again.';
		}
	}

	function schedulePoll() {
		stopTimer();
		if (pollCount >= MAX_POLLS) {
			phase = 'expired';
			message = 'That sign-in window expired. Start again to get a fresh link.';
			return;
		}
		timer = setTimeout(poll, POLL_INTERVAL_MS);
	}

	async function poll() {
		timer = null;
		pollCount += 1;
		try {
			const response = await fetch('/api/auth/poll', { method: 'POST' });
			const body = (await response.json()) as { status?: string };
			if (body.status === 'completed') {
				phase = 'completed';
				message = 'Signed in. Opening the Studio…';
				window.location.assign('/api/auth/claim');
				return;
			}
			if (body.status === 'expired') {
				phase = 'expired';
				message = 'That sign-in window expired. Start again to get a fresh link.';
				return;
			}
			if (body.status === 'error') {
				phase = 'error';
				message = 'The sign-in service returned an error. Try again.';
				return;
			}
		} catch {
			// A single transient poll failure is not terminal — keep the bounded
			// window running; the max-poll bound still ends the wait.
		}
		schedulePoll();
	}

	function cancel() {
		stopTimer();
		phase = 'cancelled';
		message = 'Waiting cancelled. You can start again whenever you like.';
	}

	onDestroy(stopTimer);
</script>

<svelte:head>
	<title>Sign in · Showrunner Media Studio</title>
</svelte:head>

<main class="auth-shell">
	<section class="auth-card" aria-labelledby="auth-title">
		<header>
			<p class="auth-eyebrow">Showrunner Media Studio</p>
			<h1 id="auth-title">Sign in without a password</h1>
			<p class="auth-lede">
				Enter your email and we will send a one-time sign-in link. Open it in this browser to
				finish.
			</p>
		</header>

		<form class="auth-form" onsubmit={startLogin}>
			<label class="auth-label" for="auth-email">Email</label>
			<input
				id="auth-email"
				class="auth-input"
				type="email"
				name="email"
				autocomplete="email"
				required
				disabled={busy}
				bind:value={email}
			/>
			<button class="auth-button" type="submit" disabled={busy || !email.trim()}>
				{phase === 'sending' ? 'Sending…' : 'Send sign-in link'}
			</button>
		</form>

		{#if phase === 'sent'}
			<div class="auth-status" role="status" aria-live="polite">
				<p>{message}</p>
				<button class="auth-secondary" type="button" onclick={() => (phase = 'idle')}>
					Try again
				</button>
			</div>
		{:else if phase === 'polling'}
			<div class="auth-status" role="status" aria-live="polite">
				<p>{message}</p>
				<p class="auth-meta">
					Waiting for you to open the link · {remaining}s remaining
				</p>
				<button class="auth-secondary" type="button" onclick={cancel}>Cancel</button>
			</div>
		{:else if phase === 'completed'}
			<div class="auth-status is-success" role="status" aria-live="polite">
				<p>{message}</p>
			</div>
		{:else if phase === 'expired'}
			<div class="auth-status is-warning" role="status" aria-live="polite">
				<p>{message}</p>
				<button class="auth-secondary" type="button" onclick={() => (phase = 'idle')}>
					Try again
				</button>
			</div>
		{:else if phase === 'error'}
			<div class="auth-status is-error" role="alert">
				<p>{message}</p>
				<button class="auth-secondary" type="button" onclick={() => (phase = 'idle')}>
					Try again
				</button>
			</div>
		{:else if phase === 'cancelled'}
			<div class="auth-status" role="status" aria-live="polite">
				<p>{message}</p>
				<button class="auth-secondary" type="button" onclick={() => (phase = 'idle')}>
					Start again
				</button>
			</div>
		{/if}

		{#if page.url.searchParams.get('error')}
			<p class="auth-inline-error" role="alert">
				Sign-in failed ({page.url.searchParams.get('error')}). Start again.
			</p>
		{/if}
		{#if page.url.searchParams.get('success') === 'magic_link_clicked'}
			<p class="auth-inline-note" role="status">
				The link was opened in another browser. Return to the browser where you started.
			</p>
		{/if}
	</section>
</main>

<style>
	.auth-shell {
		min-height: 100dvh;
		display: grid;
		place-items: center;
		padding: var(--space-6, 24px);
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		font-family: var(--font-sans);
	}
	.auth-card {
		width: min(440px, 100%);
		padding: var(--space-6, 24px);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow-lg);
	}
	.auth-eyebrow {
		margin: 0 0 4px;
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: var(--color-text-muted);
	}
	h1 {
		margin: 0 0 8px;
		font-size: var(--text-xl, 1.5rem);
		line-height: var(--leading-tight);
	}
	.auth-lede {
		margin: 0 0 20px;
		font-size: var(--text-sm);
		color: var(--color-text-muted);
	}
	.auth-form {
		display: grid;
		gap: 8px;
	}
	.auth-label {
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		color: var(--color-text-muted);
	}
	.auth-input {
		padding: 10px 12px;
		font-size: var(--text-sm);
		color: var(--color-text-primary);
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
	}
	.auth-input:focus-visible,
	.auth-button:focus-visible,
	.auth-secondary:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: 1px;
	}
	.auth-button {
		margin-top: 4px;
		padding: 10px 14px;
		font-size: var(--text-sm);
		font-weight: var(--weight-bold, 600);
		color: var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
		border: 1px solid var(--color-accent-interactive-border);
		border-radius: var(--radius-md);
		cursor: pointer;
	}
	.auth-button:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}
	.auth-secondary {
		margin-top: 8px;
		padding: 6px 10px;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
		background: transparent;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		cursor: pointer;
	}
	.auth-status {
		margin-top: 16px;
		padding: 12px;
		font-size: var(--text-sm);
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
	}
	.auth-status p {
		margin: 0;
	}
	.auth-status.is-success {
		border-color: var(--color-accent-interactive-border);
	}
	.auth-status.is-warning,
	.auth-status.is-error {
		border-color: var(--color-border-strong);
	}
	.auth-meta {
		margin-top: 4px;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}
	.auth-inline-error,
	.auth-inline-note {
		margin: 16px 0 0;
		font-size: var(--text-xs);
	}
	.auth-inline-error {
		color: var(--color-text-primary);
	}
	.auth-inline-note {
		color: var(--color-text-muted);
	}
</style>
