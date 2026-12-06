<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<!-- Copyright (c) 2026 Nexartis, LLC. All rights reserved. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';

	interface ScopeItem {
		scope: string;
		label: string;
		summary: string;
		tier: string;
	}

	interface ConsentPayload {
		client: {
			clientId: string;
			clientName: string;
			isPredefined: boolean;
		};
		redirectUri: string;
		scopes: ScopeItem[];
		state: string;
		resource: string;
	}

	let loading = $state(true);
	let submitting = $state(false);
	let errorText = $state<string | null>(null);
	let submitError = $state<string | null>(null);
	let consent = $state<ConsentPayload | null>(null);
	let selectedScopes = $state<Record<string, boolean>>({});
	let completedRedirect = $state<string | null>(null);

	function queryParam(name: string): string {
		return page.url.searchParams.get(name) ?? '';
	}

	onMount(() => {
		void loadConsent();
	});

	async function loadConsent(): Promise<void> {
		loading = true;
		errorText = null;
		try {
			const res = await fetch(`/api/oauth/authorize${page.url.search}`, {
				headers: { accept: 'application/json' }
			});
			const data = (await res.json().catch(() => null)) as
				| ({ ok: true } & ConsentPayload)
				| { ok: false; error?: string; errorDescription?: string }
				| null;
			if (!res.ok || !data || !data.ok) {
				errorText =
					(data && !data.ok && (data.errorDescription || data.error)) ||
					'Invalid OAuth 2.1 authorization request.';
				return;
			}
			consent = data;
			const nextMap: Record<string, boolean> = {};
			for (const s of data.scopes) {
				nextMap[s.scope] = true;
			}
			selectedScopes = nextMap;
		} catch (err) {
			errorText = err instanceof Error ? err.message : 'Unable to validate authorization request.';
		} finally {
			loading = false;
		}
	}

	async function submitDecision(decision: 'approve' | 'deny'): Promise<void> {
		if (!consent || submitting) return;
		submitting = true;
		submitError = null;
		try {
			const scopes = consent.scopes
				.filter((s) => s.scope === 'studio:read' || selectedScopes[s.scope])
				.map((s) => s.scope);
			const res = await fetch('/api/oauth/authorize', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					decision,
					client_id: queryParam('client_id'),
					redirect_uri: queryParam('redirect_uri'),
					response_type: queryParam('response_type') || 'code',
					code_challenge: queryParam('code_challenge'),
					code_challenge_method: queryParam('code_challenge_method'),
					scopes,
					state: queryParam('state'),
					resource: queryParam('resource')
				})
			});
			const data = (await res.json().catch(() => null)) as {
				ok?: boolean;
				redirectUrl?: string;
				errorDescription?: string;
				error?: string;
			} | null;
			if (!res.ok || !data?.ok || !data.redirectUrl) {
				submitError = data?.errorDescription || data?.error || 'Authorization decision failed.';
				submitting = false;
				return;
			}
			completedRedirect = data.redirectUrl;
			window.location.assign(data.redirectUrl);
		} catch (err) {
			submitError = err instanceof Error ? err.message : 'Failed to complete authorization.';
			submitting = false;
		}
	}
</script>

<svelte:head>
	<title>Connect Agent — Showrunner Media Studio OAuth 2.1</title>
</svelte:head>

<main class="oauth-shell" data-testid="oauth-consent-page">
	<section class="oauth-card">
		<header class="oauth-header">
			<div class="brand-pill">
				<StudioIcon name="sparkles" size={14} />
				<span>Showrunner Media Studio · OAuth 2.1</span>
			</div>
			<h1>Authorize Agent Co-Drive Access</h1>
			<p class="subtitle">
				Grant scoped, revocable MCP access to your local Showrunner Media Studio instance.
			</p>
		</header>

		{#if loading}
			<div class="state-box">Validating PKCE authorization request…</div>
		{:else if errorText}
			<div class="error-box" role="alert" data-testid="oauth-consent-error">
				<strong>Authorization Refused</strong>
				<p>{errorText}</p>
				<a class="btn secondary" href="/?station=settings">Return to Studio</a>
			</div>
		{:else if consent}
			<div class="client-banner" data-testid="oauth-client-banner">
				<div class="client-meta">
					<div class="client-head-row">
						<span class="client-label">Requesting Agent</span>
						<span class="trust-badge" class:unverified={!consent.client.isPredefined}>
							{consent.client.isPredefined
								? 'Predefined Local Agent'
								: 'Dynamically Registered (Unverified)'}
						</span>
					</div>
					<strong class="client-name">{consent.client.clientName}</strong>
					<code class="client-id">{consent.client.clientId}</code>
				</div>
				<div class="redirect-meta">
					<span class="client-label">Callback Target</span>
					<code class="redirect-uri">{consent.redirectUri}</code>
				</div>
			</div>

			<div class="scope-section">
				<div class="section-label">Requested Permissions</div>
				<div class="scope-list">
					{#each consent.scopes as item (item.scope)}
						<label class="scope-row">
							<input
								type="checkbox"
								checked={item.scope === 'studio:read' || Boolean(selectedScopes[item.scope])}
								disabled={item.scope === 'studio:read' || submitting}
								onchange={(e) => {
									selectedScopes = {
										...selectedScopes,
										[item.scope]: (e.currentTarget as HTMLInputElement).checked
									};
								}}
							/>
							<div class="scope-body">
								<div class="scope-head">
									<span class="scope-title">{item.label}</span>
									<code class="scope-tag">{item.scope}</code>
								</div>
								<p class="scope-desc">{item.summary}</p>
							</div>
						</label>
					{/each}
				</div>
			</div>

			<div class="safety-note">
				<StudioIcon name="check" size={15} />
				<p>
					<strong>Human-Priority Law active:</strong> clicking <em>Take Wheel</em> immediately yields
					agent UI control, and high-impact actions always require your approval card. Revoke anytime in
					<strong>Connect Agent</strong>.
				</p>
			</div>

			{#if submitError}
				<div class="error-box" role="alert">
					<strong>Could not submit decision</strong>
					<p>{submitError}</p>
				</div>
			{/if}

			{#if completedRedirect}
				<div class="state-box">
					Redirecting back to {consent.client.clientName}…
					<a class="inline-link" href={completedRedirect}>Continue now</a>
				</div>
			{:else}
				<div class="actions">
					<button
						type="button"
						class="btn secondary"
						disabled={submitting}
						data-testid="oauth-deny-btn"
						onclick={() => void submitDecision('deny')}
					>
						Deny
					</button>
					<button
						type="button"
						class="btn primary"
						disabled={submitting}
						data-testid="oauth-approve-btn"
						onclick={() => void submitDecision('approve')}
					>
						{submitting ? 'Authorizing…' : `Approve & Connect ${consent.client.clientName}`}
					</button>
				</div>
			{/if}
		{/if}
	</section>
</main>

<style>
	.oauth-shell {
		min-height: 100vh;
		display: grid;
		place-items: center;
		padding: var(--space-6);
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		font-family: var(--font-sans);
	}

	.oauth-card {
		width: 100%;
		max-width: 540px;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-2xl);
		padding: var(--space-6);
		box-shadow: var(--shadow-dock);
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
	}

	.oauth-header {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.brand-pill {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		align-self: flex-start;
		padding: var(--space-1) var(--space-3);
		border-radius: var(--radius-full);
		background: var(--color-surface-tint-violet);
		border: 1px solid var(--color-border-tint-violet);
		color: var(--color-brand-accent);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		letter-spacing: var(--tracking-wide);
		text-transform: uppercase;
	}

	h1 {
		margin: 0;
		font-size: var(--text-xl);
		font-weight: var(--weight-semibold);
		letter-spacing: var(--tracking-tight);
		color: var(--color-text-primary);
	}

	.subtitle {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-muted);
		line-height: var(--leading-normal);
	}

	.client-banner {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		padding: var(--space-4);
		border-radius: var(--radius-xl);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
	}

	.client-meta,
	.redirect-meta {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.client-head-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.trust-badge {
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-full);
		background: var(--color-status-ok-soft);
		border: 1px solid var(--color-status-ok-border);
		color: var(--color-status-ok);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
	}

	.trust-badge.unverified {
		background: var(--color-status-warn-soft);
		border-color: var(--color-status-warn-border);
		color: var(--color-status-warn);
	}

	.client-label {
		font-size: var(--text-2xs);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wider);
		color: var(--color-text-faint);
		font-weight: var(--weight-semibold);
	}

	.client-name {
		font-size: var(--text-md);
		font-weight: var(--weight-semibold);
		color: var(--color-text-primary);
	}

	.client-id,
	.redirect-uri {
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		word-break: break-all;
	}

	.scope-section {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.section-label {
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
		color: var(--color-text-muted);
	}

	.scope-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.scope-row {
		display: flex;
		align-items: flex-start;
		gap: var(--space-3);
		padding: var(--space-3);
		border-radius: var(--radius-lg);
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		cursor: pointer;
	}

	.scope-row input {
		margin-top: var(--space-1);
		accent-color: var(--color-accent-interactive);
	}

	.scope-body {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		flex: 1;
	}

	.scope-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.scope-title {
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
		color: var(--color-text-primary);
	}

	.scope-tag {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-sm);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-accent-interactive);
	}

	.scope-desc {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
		line-height: var(--leading-snug);
	}

	.safety-note {
		display: flex;
		align-items: flex-start;
		gap: var(--space-3);
		padding: var(--space-3);
		border-radius: var(--radius-lg);
		background: var(--color-status-ok-soft);
		border: 1px solid var(--color-status-ok-border);
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		line-height: var(--leading-snug);
	}

	.safety-note p {
		margin: 0;
	}

	.state-box,
	.error-box {
		padding: var(--space-4);
		border-radius: var(--radius-lg);
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.error-box {
		background: var(--color-status-danger-soft);
		border-color: var(--color-status-danger-border);
		color: var(--color-status-danger);
	}

	.error-box p {
		margin: 0;
		color: var(--color-text-primary);
	}

	.actions {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: var(--space-3);
	}

	.btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		padding: var(--space-2) var(--space-4);
		border-radius: var(--radius-lg);
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		text-decoration: none;
		border: 1px solid var(--color-border-strong);
		transition: background var(--duration-fast, 120ms) ease;
	}

	.btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.btn.secondary {
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
	}

	.btn.secondary:hover:not(:disabled) {
		background: var(--color-surface-overlay);
	}

	.btn.primary {
		background: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
	}

	.inline-link {
		color: var(--color-accent-interactive);
		font-weight: var(--weight-semibold);
	}
</style>
