<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { Button } from '$lib/components/ui';
	import type { ProviderSettingsView, ProviderId, ProviderView } from '$lib/providers/catalog';
	let { onNavigateStation }: { onNavigateStation?: (station: string) => void } = $props();
	let view = $state<ProviderSettingsView | null>(null);
	let selectedId = $state<ProviderId>('fal');
	let credential = $state('');
	let showCredential = $state(false);
	let modelId = $state('');
	let enabled = $state(true);
	let busy = $state(false);
	let error = $state('');
	let notice = $state('');
	const selected = $derived(view?.providers.find((provider) => provider.id === selectedId));

	const CATEGORY_GROUPS: ReadonlyArray<{
		id: 'video' | 'ai' | 'research';
		label: string;
		subtitle: string;
	}> = [
		{ id: 'video', label: 'Video & Diffusion', subtitle: 'AI bumper & fill-in video generators' },
		{ id: 'ai', label: 'AI & Editorial LLMs', subtitle: 'Research Monster & SIGNAL editorial models' },
		{ id: 'research', label: 'Research & Search', subtitle: 'Semantic search, web capture & embeddings' }
	];

	function providersInCategory(category: 'video' | 'ai' | 'research'): ProviderView[] {
		return (view?.providers ?? []).filter((p) => (p.category ?? 'video') === category);
	}

	function categoryBadge(provider: ProviderView): string {
		if (provider.category === 'ai') return 'AI & Editorial LLM · Research & SIGNAL';
		if (provider.category === 'research') return 'Research & Semantic Search · Research Monster';
		if (provider.id === 'comfy') return 'Diffusion workflows';
		return provider.generationSupported
			? 'Motion generation supported'
			: 'Motion generation unavailable';
	}
	function connectionLabel(status: ProviderView['status']): string {
		return {
			connected: 'Verified',
			untested: 'Not yet tested',
			unconfigured: 'Needs configuration',
			error: 'Connection failed',
			unavailable: 'Unavailable'
		}[status];
	}
	async function request(
		method: string,
		body?: Record<string, unknown>
	): Promise<ProviderSettingsView> {
		const response = await fetch(
			resolve(method === 'TEST' ? '/api/local/providers/test' : '/api/local/providers'),
			{
				method: method === 'TEST' ? 'POST' : method,
				...(body
					? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
					: {})
			}
		);
		const result = await response.json();
		if (!response.ok || !result.ok)
			throw new Error(
				result.error?.message ?? result.message ?? 'Provider settings request failed.'
			);
		return result;
	}
	function selectProvider(id: ProviderId): void {
		if (id !== selectedId && credential.trim().length > 0) {
			if (
				typeof window !== 'undefined' &&
				!window.confirm('You have an unsaved API key in the form. Discard it and switch provider?')
			) {
				return;
			}
		}
		selectedId = id;
		credential = '';
		showCredential = false;
		const provider = view?.providers.find((item) => item.id === id);
		modelId = provider?.defaultModelId ?? '';
		enabled = provider?.enabled ?? false;
		error = '';
		notice = '';
	}
	async function refresh(): Promise<void> {
		busy = true;
		error = '';
		notice = '';
		try {
			view = await request('GET');
			selectProvider(selectedId);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not load provider settings.';
		} finally {
			busy = false;
		}
	}
	async function save(clearCredential = false): Promise<void> {
		if (!view || !selected) return;
		busy = true;
		error = '';
		notice = '';
		try {
			view = await request('PUT', {
				expectedRevision: view.revision,
				providerId: selected.id,
				enabled,
				...(selected.models.length ? { defaultModelId: modelId } : {}),
				...(clearCredential
					? { clearCredential: true }
					: credential.trim()
						? { credential: credential.trim() }
						: {})
			});
			credential = '';
			selectProvider(selectedId);
			notice = clearCredential
				? 'Stored credential removed. Environment credentials, when present, still take precedence.'
				: 'Provider settings saved. Test the connection to verify access.';
		} catch (cause) {
			error =
				cause instanceof Error
					? cause.message
					: 'Could not save provider settings. Refresh to reconcile a changed revision.';
		} finally {
			busy = false;
		}
	}
	async function test(): Promise<void> {
		if (!selected || credential || !selected.configured) return;
		busy = true;
		error = '';
		notice = '';
		try {
			view = await request('TEST', { providerId: selected.id });
			const provider = view.providers.find((item) => item.id === selectedId);
			notice =
				provider?.status === 'connected'
					? 'Connection verified. No media was generated.'
					: (provider?.message ?? 'Connection test completed; review the status below.');
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Connection test failed.';
		} finally {
			busy = false;
		}
	}
	onMount(() => {
		void refresh();
		return () => {
			credential = '';
		};
	});
	let confirmRemoveKey = $state(false);

	$effect(() => {
		const _id = selectedId;
		void _id;
		confirmRemoveKey = false;
	});
</script>

<section class="providers" aria-labelledby="providers-title">
	<header>
		<div>
			<h2 id="providers-title">API Keychain — Video, AI &amp; Research Providers</h2>
			<p>
				Unified macOS Keychain-backed vault for video generators, SIGNAL editorial LLMs, and
				Research Monster search adapters. Stored credentials are never read back.
			</p>
		</div>
		<div class="actions">
			<Button
				size="sm"
				variant="secondary"
				onclick={() => void refresh()}
				disabled={busy || !!credential}
				title={credential ? 'Save or clear the entered key before refreshing' : 'Refresh provider status'}
				>Refresh status</Button
			>{#if onNavigateStation}<Button
					size="sm"
					variant="secondary"
					onclick={() => onNavigateStation?.('compiler')}>Back to Show Compiler</Button
				>{/if}
		</div>
	</header>
	{#if error}<p class="error" role="alert">{error}</p>{/if}
	{#if notice}<p class="notice" role="status">{notice}</p>{/if}
	{#if !view}<p role="status">
			{busy
				? 'Loading provider settings…'
				: 'Provider settings are unavailable. Refresh to try again.'}
		</p>
	{:else}
		<div class="provider-layout">
			<nav aria-label="API Keychain providers">
				{#each CATEGORY_GROUPS as group (group.id)}
					{@const groupProviders = providersInCategory(group.id)}
					{#if groupProviders.length > 0}
						<div class="provider-group">
							<span class="provider-group-heading">{group.label}</span>
							{#each groupProviders as provider (provider.id)}
								<button
									type="button"
									class:active={selectedId === provider.id}
									aria-pressed={selectedId === provider.id}
									disabled={busy}
									onclick={() => selectProvider(provider.id)}
								>
									<strong>{provider.label}</strong>
									<span
										class="provider-pill"
										class:ok={provider.status === 'connected'}
										class:danger={provider.status === 'error'}
										class:warn={provider.status !== 'connected' && provider.status !== 'error'}
									>
										{provider.configured ? 'Configured' : 'Needs setup'} · {connectionLabel(
											provider.status
										)}
									</span>
								</button>
							{/each}
						</div>
					{/if}
				{/each}
			</nav>
			{#if selected}<form
					onsubmit={(event) => {
						event.preventDefault();
						void save();
					}}
				>
					<div class="provider-heading">
						<h3>{selected.label}</h3>
						<span>{categoryBadge(selected)}</span>
					</div>
					<dl>
						<div>
							<dt>Credential</dt>
							<dd>{selected.configured ? 'Configured' : 'Not configured'}</dd>
						</div>
						<div>
							<dt>Source</dt>
							<dd>
								{selected.source === 'env'
									? 'Server environment'
									: selected.source === 'credential-store'
										? 'Server credential store'
										: 'None'}
							</dd>
						</div>
						<div>
							<dt>Connection</dt>
							<dd>
								{connectionLabel(selected.status)}
							</dd>
						</div>
						{#if selected.lastTestedAt}<div>
								<dt>Last tested</dt>
								<dd>{new Date(selected.lastTestedAt).toLocaleString()}</dd>
							</div>{/if}
					</dl>
					{#if selected.message}<p class="hint">{selected.message}</p>{/if}
					{#if selected.source === 'env'}<p class="hint">
							This credential is managed in the server environment. Replacing a stored key does not
							override it.
						</p>{/if}
					<label>
						API key
						<div class="key-input-row">
							<input
								type={showCredential ? 'text' : 'password'}
								bind:value={credential}
								autocomplete="new-password"
								spellcheck="false"
								placeholder={selected.configured
									? 'Leave blank to keep the current key'
									: 'Enter a provider API key'}
								disabled={busy || selected.source === 'env'}
							/>
							<button
								type="button"
								class="reveal-key-btn"
								disabled={busy || selected.source === 'env'}
								onclick={() => (showCredential = !showCredential)}
							>
								{showCredential ? 'Hide' : 'Show'}
							</button>
						</div>
					</label>
					{#if (selected.category ?? 'video') === 'video'}
						<label class="checkbox"
							><input
								type="checkbox"
								bind:checked={enabled}
								disabled={busy || !selected.generationSupported}
							/>Enable this provider for motion generation</label
						>
						{#if selected.id === 'comfy'}
							<p class="hint">
								Save your Comfy Cloud API key here. Choose a registered diffusion workflow in the DJ
								Mix track recipe panel. Node and model readiness is checked separately from this
								connection.
							</p>
						{:else}
							<label
								>Default motion model<select
									bind:value={modelId}
									disabled={busy || !selected.models.length}
									><option value="" disabled>Choose a model</option
									>{#each selected.models as model (model.id)}<option
											value={model.id}
											disabled={!model.generationSupported}
											>{model.label}{model.generationSupported ? '' : ' — unavailable'}</option
										>{/each}</select
								></label
							>
						{/if}
					{:else if selected.category === 'ai' && selected.models.length > 0}
						<label
							>Default AI / editorial model<select bind:value={modelId} disabled={busy}
								><option value="" disabled>Choose a model</option
								>{#each selected.models as model (model.id)}<option value={model.id}
										>{model.label}</option
									>{/each}</select
							></label
						>
					{/if}
					{#if selected.models.find((model) => model.id === modelId)}
						{@const model = selected.models.find((item) => item.id === modelId)!}
						<p class="hint">
							{#if model.durations.length > 0 || model.resolutions.length > 0}
								{model.durations.join(', ')} second clips · {model.resolutions.join(', ')}.
							{/if}
							<!-- Catalog URLs are official external documentation, not application routes. -->
							<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
							<a href={model.docsUrl} target="_blank" rel="noreferrer"
								>Official model documentation</a
							>
						</p>
					{/if}
					<div class="actions">
						<Button size="sm" type="submit" disabled={busy}>Save provider settings</Button><Button
							size="sm"
							variant="secondary"
							onclick={() => void test()}
							disabled={busy || !!credential || !selected.configured}>Test connection</Button
						>{#if selected.source === 'credential-store'}
							{#if confirmRemoveKey}
								<Button
									size="sm"
									variant="danger"
									onclick={() => {
										confirmRemoveKey = false;
										void save(true);
									}}
									disabled={busy}>Confirm remove key</Button
								><Button
									size="sm"
									variant="secondary"
									onclick={() => (confirmRemoveKey = false)}
									disabled={busy}>Cancel</Button
								>
							{:else}
								<Button
									size="sm"
									variant="danger"
									onclick={() => (confirmRemoveKey = true)}
									disabled={busy}>Remove stored key</Button
								>
							{/if}
						{/if}
					</div>
					{#if credential}<p class="hint">
							Save the new key before testing. The key is cleared from this form after a successful
							save.
						</p>{/if}
					<p class="hint">
						Connection tests do not generate media. Generation availability also depends on the
						model integration and account access; a configured key alone does not verify them.
					</p>
				</form>{/if}
		</div>{/if}
</section>

<style>
	.providers {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		padding: var(--space-5);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-xl);
		background: var(--color-surface-card);
		color: var(--color-text-primary);
	}
	header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-3);
		flex-wrap: wrap;
	}
	.actions,
	.provider-heading {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		flex-wrap: wrap;
	}
	.actions {
		justify-content: flex-start;
	}
	h2,
	h3,
	p {
		margin: 0;
	}
	h2 {
		font-size: var(--text-md);
		font-weight: var(--weight-bold);
	}
	h3 {
		font-size: var(--text-sm);
		font-weight: var(--weight-bold);
	}
	p,
	.hint,
	dd,
	dt,
	nav span,
	.provider-heading span {
		font-size: var(--text-xs);
		line-height: 1.5;
	}
	.hint,
	header p,
	dt,
	.provider-heading span {
		color: var(--color-text-muted);
	}
	header p {
		margin-top: var(--space-1);
		max-width: 720px;
	}
	.provider-layout {
		display: grid;
		grid-template-columns: 220px minmax(0, 1fr);
		gap: var(--space-5);
	}
	nav {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	.provider-group {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}
	.provider-group-heading {
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
		text-transform: uppercase;
		color: var(--color-text-faint);
		padding: 0 2px var(--space-1);
	}
	.key-input-row {
		display: flex;
		gap: var(--space-2);
		align-items: stretch;
	}
	.key-input-row input {
		flex: 1;
		min-width: 0;
	}
	.reveal-key-btn {
		padding: 0 10px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-sunken);
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
	}
	.reveal-key-btn:hover:not(:disabled) {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}
	nav button {
		display: grid;
		gap: var(--space-1);
		text-align: left;
		padding: var(--space-3);
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		color: var(--color-text-primary);
		cursor: pointer;
		transition:
			background var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard);
	}
	nav button:hover:not(:disabled) {
		background: var(--color-surface-overlay);
		border-color: var(--color-border-strong);
	}
	nav button.active {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
	}
	.provider-pill {
		display: inline-flex;
		width: fit-content;
		padding: 1px 7px;
		border-radius: var(--radius-full);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-muted);
	}
	.provider-pill.ok {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok-border);
		color: var(--color-status-ok);
	}
	.provider-pill.warn {
		background: var(--color-status-warn-soft);
		border-color: var(--color-status-warn-border);
		color: var(--color-status-warn);
	}
	.provider-pill.danger {
		background: var(--color-status-danger-soft);
		border-color: var(--color-status-danger-border);
		color: var(--color-status-danger);
	}
	form {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		min-width: 0;
	}
	label {
		display: grid;
		gap: var(--space-1);
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}
	input[type='password'],
	select {
		width: 100%;
		min-height: 38px;
		padding: var(--space-2) var(--space-3);
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
	}
	.checkbox {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		color: var(--color-text-primary);
	}
	.checkbox input {
		accent-color: var(--color-accent-interactive);
	}
	dl {
		display: flex;
		gap: var(--space-5);
		flex-wrap: wrap;
		margin: 0;
		padding: var(--space-3);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-sunken);
	}
	dd {
		margin: 0;
	}
	a {
		color: var(--color-accent-interactive);
	}
	.notice,
	.error {
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
	}
	.notice {
		border: 1px solid var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}
	.error {
		border: 1px solid var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}
	button:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	@media (max-width: 760px) {
		.provider-layout {
			grid-template-columns: 1fr;
		}
		nav {
			flex-direction: row;
			flex-wrap: wrap;
		}
		nav button {
			flex: 1;
			min-width: 150px;
		}
	}
	.hint a {
		color: var(--color-accent-interactive);
		text-decoration: underline;
	}
</style>
