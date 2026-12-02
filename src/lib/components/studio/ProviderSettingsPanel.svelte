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
	let modelId = $state('');
	let enabled = $state(true);
	let busy = $state(false);
	let error = $state('');
	let notice = $state('');
	const selected = $derived(view?.providers.find((provider) => provider.id === selectedId));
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
		selectedId = id;
		credential = '';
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
</script>

<section class="providers" aria-labelledby="providers-title">
	<header>
		<div>
			<h2 id="providers-title">Video generation providers</h2>
			<p>
				Connect providers, verify access, and choose models or diffusion workflows. Credentials are
				saved by the server and never read back.
			</p>
		</div>
		<div class="actions">
			<Button
				size="sm"
				variant="ghost"
				onclick={() => void refresh()}
				disabled={busy || !!credential}>Refresh status</Button
			>{#if onNavigateStation}<Button
					size="sm"
					variant="ghost"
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
			<nav aria-label="Video providers">
				{#each view.providers as provider (provider.id)}<button
						type="button"
						class:active={selectedId === provider.id}
						aria-pressed={selectedId === provider.id}
						disabled={busy}
						onclick={() => selectProvider(provider.id)}
						><strong>{provider.label}</strong><span
							>{provider.configured ? 'Configured' : 'Needs configuration'} · {connectionLabel(
								provider.status
							)}</span
						></button
					>{/each}
			</nav>
			{#if selected}<form
					onsubmit={(event) => {
						event.preventDefault();
						void save();
					}}
				>
					<div class="provider-heading">
						<h3>{selected.label}</h3>
						<span
							>{selected.id === 'comfy'
								? 'Diffusion workflows'
								: selected.generationSupported
									? 'Motion generation supported'
									: 'Motion generation unavailable'}</span
						>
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
					<label
						>API key<input
							type="password"
							bind:value={credential}
							autocomplete="new-password"
							spellcheck="false"
							placeholder={selected.configured
								? 'Leave blank to keep the current key'
								: 'Enter a provider API key'}
							disabled={busy || selected.source === 'env'}
						/></label
					>
					<label class="checkbox"
						><input
							type="checkbox"
							bind:checked={enabled}
							disabled={busy || !selected.generationSupported}
						/>Enable this provider for motion generation</label
					>
					{#if selected.id === 'comfy'}<p class="hint">
							Save your Comfy Cloud API key here. Choose a registered diffusion workflow in the DJ
							Mix track recipe panel. Node and model readiness is checked separately from this
							connection.
						</p>{:else}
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
					{#if selected.models.find((model) => model.id === modelId)}{@const model =
							selected.models.find((item) => item.id === modelId)!}
						<p class="hint">
							{model.durations.join(', ')} second clips · {model.resolutions.join(', ')}.
							<!-- Catalog URLs are official external documentation, not application routes. -->
							<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
							<a href={model.docsUrl} target="_blank" rel="noreferrer"
								>Official model documentation</a
							>
						</p>{/if}
					<div class="actions">
						<Button size="sm" type="submit" disabled={busy}>Save provider settings</Button><Button
							size="sm"
							variant="ghost"
							onclick={() => void test()}
							disabled={busy || !!credential || !selected.configured}>Test connection</Button
						>{#if selected.source === 'credential-store'}<Button
								size="sm"
								variant="ghost"
								onclick={() => void save(true)}
								disabled={busy}>Remove stored key</Button
							>{/if}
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
		padding: 20px;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-xl);
		background: var(--color-surface-card);
		margin-bottom: 20px;
		color: var(--color-text-primary);
	}
	header,
	.actions,
	.provider-heading {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
	}
	h2,
	h3,
	p {
		margin: 0;
	}
	h2 {
		font-size: var(--text-lg);
	}
	h3 {
		font-size: var(--text-base);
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
	nav span,
	.provider-heading span {
		color: var(--color-text-muted);
	}
	header p {
		margin-top: 6px;
		max-width: 720px;
	}
	.provider-layout {
		display: grid;
		grid-template-columns: 220px minmax(0, 1fr);
		gap: 24px;
		margin-top: 20px;
	}
	nav {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	nav button {
		display: grid;
		gap: 4px;
		text-align: left;
		padding: 12px;
		background: var(--color-surface-overlay);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		color: var(--color-text-primary);
		cursor: pointer;
	}
	nav button.active {
		border-color: var(--color-accent-interactive);
	}
	form {
		display: flex;
		flex-direction: column;
		gap: 14px;
		min-width: 0;
	}
	label {
		display: grid;
		gap: 6px;
		font-size: var(--text-xs);
	}
	input[type='password'],
	select {
		width: 100%;
		padding: 10px;
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
	}
	.checkbox {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	dl {
		display: flex;
		gap: 20px;
		flex-wrap: wrap;
		margin: 0;
	}
	dd {
		margin: 0;
	}
	a {
		color: var(--color-accent-interactive);
	}
	.notice,
	.error {
		padding: 10px;
		margin-top: 12px;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
	}
	.error {
		color: var(--color-status-danger);
	}
	button:focus-visible,
	input:focus-visible,
	select:focus-visible,
	a:focus-visible {
		outline: 2px solid var(--color-accent-interactive);
		outline-offset: 3px;
	}
	button:disabled {
		opacity: 0.55;
		cursor: default;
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
