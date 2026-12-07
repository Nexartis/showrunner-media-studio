<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { page } from '$app/state';
	import { envPlaneName, envBadgeLabel, SWITCHER_COPY } from './environment';
	import { openModal } from './modal';
	import type { DeploymentStudioEnv, SelectedStudioEnv } from './types';

	interface Props {
		open: boolean;
		current: Exclude<SelectedStudioEnv, 'local'>;
		deploymentEnv: DeploymentStudioEnv;
		authenticated: boolean;
		onClose: () => void;
	}

	let { open, current, deploymentEnv, authenticated, onClose }: Props = $props();

	const target = $derived<'dev' | 'prod'>(current === 'dev' ? 'prod' : 'dev');
	const requiresTyping = $derived(target === 'prod');
	const pinned = $derived(deploymentEnv === 'feature' && target === 'prod');
	const origin = $derived(page.url.origin);

	let typed = $state('');
	let busy = $state(false);
	let errorMessage = $state('');

	const canConfirm = $derived(
		!busy && !pinned && (!requiresTyping || typed.trim() === 'prod')
	);

	function reset(): void {
		typed = '';
		errorMessage = '';
	}

	function close(): void {
		if (busy) return;
		reset();
		onClose();
	}

	function onDialogClose(): void {
		if (open) {
			reset();
			onClose();
		}
	}

	async function confirm(): Promise<void> {
		if (!canConfirm) return;
		busy = true;
		errorMessage = '';
		try {
			const response = await fetch('/api/studio-env', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ env: target })
			});
			const body = (await response.json()) as {
				ok?: boolean;
				env?: string;
				error?: string;
				message?: string;
			};
			if (!response.ok || body.ok !== true) {
				errorMessage =
					body.message ?? body.error ?? 'The environment could not be switched. Try again.';
				return;
			}
			// The switch clears the session and selection server-side; a full
			// navigation is the only correct next step.
			window.location.assign('/');
		} catch {
			errorMessage = 'The environment could not be switched. Try again.';
		} finally {
			busy = false;
		}
	}
</script>

<dialog
	class="env-dialog"
	data-testid="env-switcher"
	use:openModal={open}
	aria-labelledby="env-switcher-title"
	oncancel={(event) => {
		if (busy) event.preventDefault();
	}}
	onclose={onDialogClose}
	onclick={(event) => {
		if (event.target === event.currentTarget) close();
	}}
>
	<form
		class="env-dialog-body"
		onsubmit={(event) => {
			event.preventDefault();
			if (canConfirm) void confirm();
		}}
	>
		<header class="env-dialog-head">
			<p class="eyebrow">Environment</p>
			<h2 id="env-switcher-title">{SWITCHER_COPY.title}</h2>
			<p class="transition" class:prod={target === 'prod'} data-testid="env-transition">
				{envBadgeLabel(current)} → {envBadgeLabel(target)}
			</p>
		</header>

		<dl class="env-facts">
			<div>
				<dt>{SWITCHER_COPY.targetLabel}</dt>
				<dd>{envPlaneName(target)} · {target.toUpperCase()}</dd>
			</div>
			<div>
				<dt>{SWITCHER_COPY.originLabel}</dt>
				<dd class="mono">{origin}</dd>
			</div>
			<div>
				<dt>Remote identity</dt>
				<dd>{authenticated ? 'Signed in — will be cleared' : 'Signed out'}</dd>
			</div>
		</dl>

		<p class="boundary">{SWITCHER_COPY.boundary}</p>

		{#if pinned}
			<p class="env-pinned" role="status">{SWITCHER_COPY.pinned}</p>
		{:else if requiresTyping}
			<div class="env-confirm-field">
				<label for="env-confirm-input">{SWITCHER_COPY.typedConfirmation}</label>
				<input
					id="env-confirm-input"
					data-testid="env-confirm-input"
					type="text"
					autocomplete="off"
					spellcheck="false"
					bind:value={typed}
					disabled={busy}
					placeholder="prod"
				/>
				<p class="hint">{SWITCHER_COPY.typedHint}</p>
			</div>
		{:else}
			<p class="hint">Prod → Dev is one click; the production session is cleared.</p>
		{/if}

		{#if errorMessage}
			<p class="env-error" role="alert">{errorMessage}</p>
		{/if}

		<div class="env-actions">
			<button
				type="button"
				class="btn-secondary"
				data-testid="env-cancel"
				onclick={close}
				disabled={busy}
			>
				{SWITCHER_COPY.cancel}
			</button>
			<button
				type="submit"
				class="btn-primary"
				data-testid="env-confirm"
				disabled={!canConfirm}
			>
				{busy ? 'Switching…' : SWITCHER_COPY.confirm}
			</button>
		</div>
	</form>
</dialog>

<style>
	.env-dialog {
		padding: 0;
		width: min(30rem, calc(100vw - 2rem));
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-xl);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		box-shadow: var(--shadow-lg);
	}
	.env-dialog::backdrop {
		background: var(--color-surface-scrim);
	}
	.env-dialog-body {
		display: flex;
		flex-direction: column;
		gap: 0.9rem;
		padding: 1.2rem 1.3rem;
	}
	.eyebrow {
		margin: 0;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
		text-transform: uppercase;
	}
	.env-dialog-head h2 {
		margin: 0.2rem 0 0;
		color: var(--color-text-primary);
		font-size: var(--text-lg);
		font-weight: var(--weight-bold);
	}
	.transition {
		margin: 0.25rem 0 0;
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		color: var(--color-accent-interactive);
		letter-spacing: var(--tracking-wide);
	}
	.transition.prod {
		color: var(--color-env-prod);
	}
	.env-facts {
		display: grid;
		gap: 0.45rem;
		margin: 0;
		padding: 0.7rem 0.8rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-sunken);
	}
	.env-facts div {
		display: flex;
		justify-content: space-between;
		gap: 1rem;
	}
	.env-facts dt {
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}
	.env-facts dd {
		margin: 0;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		text-align: right;
		overflow-wrap: anywhere;
	}
	.mono {
		font-family: var(--font-mono);
	}
	.boundary {
		margin: 0;
		padding: 0.65rem 0.8rem;
		border-left: 2px solid var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		border-radius: var(--radius-sm);
	}
	.env-pinned {
		margin: 0;
		color: var(--color-status-warn);
		font-size: var(--text-xs);
	}
	.env-confirm-field {
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
	}
	.env-confirm-field label {
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
	}
	.env-confirm-field input {
		min-height: 2.25rem;
		padding: 0.35rem 0.55rem;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		font-family: var(--font-mono);
		font-size: var(--text-sm);
	}
	.env-confirm-field input:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: var(--focus-ring-offset);
	}
	.hint {
		margin: 0;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
	}
	.env-error {
		margin: 0;
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
		font-size: var(--text-xs);
	}
	.env-actions {
		display: flex;
		justify-content: flex-end;
		gap: 0.6rem;
		margin-top: 0.2rem;
	}
	.env-actions button {
		min-height: 44px;
		padding: 0.55rem 0.95rem;
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		transition:
			background var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			filter var(--duration-fast) var(--ease-standard);
	}
	.btn-secondary {
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
	}
	.btn-secondary:hover:not(:disabled) {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}
	.btn-primary {
		border: 1px solid var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}
	.btn-primary:hover:not(:disabled) {
		filter: brightness(1.12);
	}
	.env-actions button:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	.env-actions button:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: var(--focus-ring-offset);
	}
</style>
