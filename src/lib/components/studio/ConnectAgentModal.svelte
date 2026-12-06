<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<!-- Copyright (c) 2026 Nexartis, LLC. All rights reserved. -->
<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import type {
		AgentBackendPatch,
		AgentBackendProvider,
		AgentBackendPublicView
	} from '$lib/server/agent-os/agent-backend';
	import type { AgentConnectorId, AgentConnectorView } from '$lib/server/agent-os/agent-connectors';
	import type { LocalOllamaProbeResult } from '$lib/server/agent-os/oauth-outbound';
	import type { AuthorizedAgentTokenView } from '$lib/server/agent-os/oauth-store';

	interface Props {
		open: boolean;
		initialTab?: 'agents' | 'brain';
		onClose: () => void;
		onBackendChanged?: (backend: AgentBackendPublicView) => void;
	}

	let { open, initialTab = 'agents', onClose, onBackendChanged }: Props = $props();

	let activeTab = $state<'agents' | 'brain'>('agents');
	let loading = $state(false);
	let busyId = $state<string | null>(null);
	let feedback = $state<{ tone: 'ok' | 'err' | 'info'; text: string } | null>(null);

	let mcpUrl = $state('');
	let oauthEndpoints = $state<Record<string, string>>({});
	let connectors = $state<AgentConnectorView[]>([]);
	let authorizedTokens = $state<AuthorizedAgentTokenView[]>([]);
	let backend = $state<AgentBackendPublicView | null>(null);
	let vaultAvailability = $state<{ openrouter: boolean; anthropic: boolean; openai: boolean }>({
		openrouter: false,
		anthropic: false,
		openai: false
	});
	let ollama = $state<LocalOllamaProbeResult | null>(null);
	let showOAuthDetails = $state(false);

	// Direct provider key inputs (never pre-populated with stored secrets)
	let keyDrafts = $state<Record<'gemini' | 'anthropic' | 'openai' | 'openrouter', string>>({
		gemini: '',
		anthropic: '',
		openai: '',
		openrouter: ''
	});
	let modelDrafts = $state<{
		gemini: string;
		openrouter: string;
		anthropic: string;
		openai: string;
		ollama: string;
	}>({
		gemini: 'gemini-2.5-flash',
		openrouter: 'google/gemini-2.5-flash',
		anthropic: 'claude-sonnet-4-20250514',
		openai: 'gpt-4.1-mini',
		ollama: 'llama3.2'
	});

	let oauthPollTimer: ReturnType<typeof setInterval> | null = null;
	let modalPanelEl = $state<HTMLDivElement | null>(null);
	let previousFocusEl: HTMLElement | null = null;

	function stopOAuthPoll(): void {
		if (oauthPollTimer) {
			clearInterval(oauthPollTimer);
			oauthPollTimer = null;
		}
	}

	function handleWindowMessage(ev: MessageEvent): void {
		if (ev.origin !== window.location.origin) return;
		const data = ev.data as { type?: string; ok?: boolean } | null;
		if (data?.type === 'showrunner:openrouter-oauth-complete') {
			stopOAuthPoll();
			void loadAll();
			if (data.ok) {
				feedback = {
					tone: 'ok',
					text: 'OpenRouter signed in via OAuth PKCE and activated for Co-Drive.'
				};
			} else {
				feedback = {
					tone: 'err',
					text: 'OpenRouter OAuth sign-in did not complete. Click Sign in with OpenRouter to try again.'
				};
			}
		}
	}

	function handleKeydown(ev: KeyboardEvent): void {
		if (open && ev.key === 'Escape') {
			ev.stopPropagation();
			onClose();
		}
	}

	onMount(() => {
		window.addEventListener('message', handleWindowMessage);
		window.addEventListener('keydown', handleKeydown, true);
	});

	onDestroy(() => {
		stopOAuthPoll();
		if (typeof window !== 'undefined') {
			window.removeEventListener('message', handleWindowMessage);
			window.removeEventListener('keydown', handleKeydown, true);
		}
	});

	$effect(() => {
		if (open) {
			if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
				previousFocusEl = document.activeElement;
			}
			activeTab = initialTab;
			feedback = null;
			void loadAll();
			void tick().then(() => modalPanelEl?.focus());
		} else {
			stopOAuthPoll();
			keyDrafts = { gemini: '', anthropic: '', openai: '', openrouter: '' };
			if (previousFocusEl && previousFocusEl.isConnected) {
				previousFocusEl.focus();
			}
			previousFocusEl = null;
		}
	});

	async function loadAll(): Promise<void> {
		loading = true;
		try {
			const res = await fetch('/api/local/agent-os/connectors', {
				headers: { accept: 'application/json' }
			});
			const data = (await res.json().catch(() => null)) as {
				ok?: boolean;
				mcpUrl?: string;
				oauthEndpoints?: Record<string, string>;
				connectors?: AgentConnectorView[];
				authorizedTokens?: AuthorizedAgentTokenView[];
				backend?: AgentBackendPublicView;
				vaultAvailability?: { openrouter: boolean; anthropic: boolean; openai: boolean };
				ollama?: LocalOllamaProbeResult;
			} | null;
			if (!res.ok || !data?.ok) {
				feedback = { tone: 'err', text: 'Could not load Agent Connect status.' };
				return;
			}
			mcpUrl = data.mcpUrl ?? '';
			oauthEndpoints = data.oauthEndpoints ?? {};
			connectors = data.connectors ?? [];
			authorizedTokens = data.authorizedTokens ?? [];
			if (data.backend) {
				backend = data.backend;
				const detectedOllamaModels = data.ollama?.models ?? [];
				const preferredOllama =
					detectedOllamaModels.length > 0 && !detectedOllamaModels.includes(data.backend.ollamaModel)
						? detectedOllamaModels[0]
						: data.backend.ollamaModel;
				modelDrafts = {
					gemini: data.backend.geminiModel,
					openrouter: data.backend.openrouterModel,
					anthropic: data.backend.anthropicModel,
					openai: data.backend.openaiModel,
					ollama: preferredOllama
				};
				onBackendChanged?.(data.backend);
			}
			if (data.vaultAvailability) vaultAvailability = data.vaultAvailability;
			if (data.ollama) ollama = data.ollama;
		} catch (err) {
			feedback = {
				tone: 'err',
				text: err instanceof Error ? err.message : 'Failed to reach connectors API.'
			};
		} finally {
			loading = false;
		}
	}

	async function copyText(text: string, label: string): Promise<void> {
		try {
			await navigator.clipboard.writeText(text);
			feedback = { tone: 'ok', text: `Copied ${label} to clipboard.` };
		} catch {
			feedback = { tone: 'err', text: `Clipboard copy blocked — copy ${label} manually.` };
		}
	}

	async function installConnector(connectorId: AgentConnectorId): Promise<void> {
		busyId = `install:${connectorId}`;
		feedback = null;
		try {
			const res = await fetch('/api/local/agent-os/connectors', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'install_connector', connectorId })
			});
			const data = (await res.json().catch(() => null)) as {
				ok?: boolean;
				connectorName?: string;
				configPath?: string;
				restartHint?: string;
				error?: string;
				connectors?: AgentConnectorView[];
				authorizedTokens?: AuthorizedAgentTokenView[];
			} | null;
			if (data?.connectors) connectors = data.connectors;
			if (data?.authorizedTokens) authorizedTokens = data.authorizedTokens;
			if (!res.ok || !data?.ok) {
				feedback = { tone: 'err', text: data?.error || 'Auto-install failed.' };
				return;
			}
			feedback = {
				tone: 'ok',
				text: `Connected ${data.connectorName} (${data.configPath}). ${data.restartHint ?? ''}`
			};
		} catch (err) {
			feedback = {
				tone: 'err',
				text: err instanceof Error ? err.message : 'Network error during auto-install.'
			};
		} finally {
			busyId = null;
		}
	}

	async function openExternalUrl(url: string, label: string): Promise<void> {
		busyId = `open:${label}`;
		try {
			const res = await fetch('/api/local/agent-os/connectors', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'open_external_url', url })
			});
			const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
			if (!res.ok || !data?.ok) {
				window.open(url, '_blank', 'noopener,noreferrer');
			}
			feedback = { tone: 'info', text: `Opened ${label}.` };
		} catch (err) {
			feedback = {
				tone: 'err',
				text: err instanceof Error ? err.message : `Could not open ${label}.`
			};
		} finally {
			busyId = null;
		}
	}

	async function revokeToken(tokenId: string, clientName: string): Promise<void> {
		busyId = `revoke:${tokenId}`;
		try {
			const res = await fetch('/api/local/agent-os/connectors', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'revoke_token', tokenId })
			});
			const data = (await res.json().catch(() => null)) as {
				ok?: boolean;
				error?: string;
				connectors?: AgentConnectorView[];
				authorizedTokens?: AuthorizedAgentTokenView[];
			} | null;
			if (data?.connectors) connectors = data.connectors;
			if (data?.authorizedTokens) authorizedTokens = data.authorizedTokens;
			if (!res.ok || !data?.ok) {
				feedback = { tone: 'err', text: data?.error || `Failed to revoke token for ${clientName}.` };
				return;
			}
			feedback = { tone: 'ok', text: `Revoked OAuth token for ${clientName}.` };
		} catch (err) {
			feedback = {
				tone: 'err',
				text: err instanceof Error ? err.message : `Network error revoking ${clientName}.`
			};
		} finally {
			busyId = null;
		}
	}

	async function startOpenRouterOAuth(): Promise<void> {
		busyId = 'openrouter-oauth';
		feedback = null;
		try {
			const prevUpdated = backend?.updatedAt ?? '';
			const res = await fetch('/api/local/agent-os/connectors', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'start_openrouter_oauth', openInBrowser: true })
			});
			const data = (await res.json().catch(() => null)) as {
				ok?: boolean;
				authUrl?: string;
				openedInBrowser?: boolean;
				error?: string;
			} | null;
			if (!res.ok || !data?.ok || !data.authUrl) {
				feedback = { tone: 'err', text: data?.error || 'Could not start OpenRouter OAuth.' };
				return;
			}
			if (!data.openedInBrowser) {
				window.open(data.authUrl, '_blank');
			}
			feedback = {
				tone: 'info',
				text: 'Finish approving in OpenRouter in your browser — Co-Drive will connect automatically.'
			};
			// Poll gently for up to 5 minutes in case browser opened outside webview window.opener
			stopOAuthPoll();
			let ticks = 0;
			oauthPollTimer = setInterval(async () => {
				ticks += 1;
				if (ticks > 150) {
					stopOAuthPoll();
					feedback = {
						tone: 'err',
						text: 'OpenRouter sign-in timed out. Click Sign in with OpenRouter to try again.'
					};
					return;
				}
				try {
					const check = await fetch('/api/local/agent-os/backend');
					const payload = (await check.json().catch(() => null)) as {
						ok?: boolean;
						backend?: AgentBackendPublicView;
					} | null;
					if (
						payload?.ok &&
						payload.backend &&
						payload.backend.provider === 'openrouter' &&
						payload.backend.hasOpenrouterKey &&
						payload.backend.updatedAt !== prevUpdated
					) {
						stopOAuthPoll();
						backend = payload.backend;
						onBackendChanged?.(payload.backend);
						feedback = {
							tone: 'ok',
							text: `OpenRouter connected via OAuth PKCE (${payload.backend.openrouterKeyPreview ?? 'saved'}).`
						};
					}
				} catch {
					// keep polling
				}
			}, 2000);
		} catch (err) {
			feedback = {
				tone: 'err',
				text: err instanceof Error ? err.message : 'Network error starting OpenRouter OAuth.'
			};
		} finally {
			busyId = null;
		}
	}

	async function importVaultKey(provider: 'openrouter' | 'anthropic' | 'openai'): Promise<void> {
		busyId = `vault:${provider}`;
		feedback = null;
		try {
			const res = await fetch('/api/local/agent-os/connectors', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'import_vault_key', provider })
			});
			const data = (await res.json().catch(() => null)) as {
				ok?: boolean;
				backend?: AgentBackendPublicView;
				error?: string;
			} | null;
			if (!res.ok || !data?.ok || !data.backend) {
				feedback = { tone: 'err', text: data?.error || `Could not import ${provider} key.` };
				return;
			}
			backend = data.backend;
			onBackendChanged?.(data.backend);
			feedback = {
				tone: 'ok',
				text: `Imported ${provider} key from Studio Keychain Vault and activated Co-Drive.`
			};
		} catch (err) {
			feedback = {
				tone: 'err',
				text: err instanceof Error ? err.message : `Network error importing ${provider} key.`
			};
		} finally {
			busyId = null;
		}
	}

	async function activateOllama(model: string): Promise<void> {
		busyId = 'ollama-activate';
		feedback = null;
		try {
			const res = await fetch('/api/local/agent-os/connectors', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					action: 'activate_ollama',
					model,
					baseUrl: ollama?.baseUrl
				})
			});
			const data = (await res.json().catch(() => null)) as {
				ok?: boolean;
				backend?: AgentBackendPublicView;
				error?: string;
			} | null;
			if (!res.ok || !data?.ok || !data.backend) {
				feedback = { tone: 'err', text: data?.error || 'Could not activate Ollama.' };
				return;
			}
			backend = data.backend;
			onBackendChanged?.(data.backend);
			feedback = { tone: 'ok', text: `Local Ollama (${model}) is now active in Co-Drive.` };
		} catch (err) {
			feedback = {
				tone: 'err',
				text: err instanceof Error ? err.message : 'Network error activating Ollama.'
			};
		} finally {
			busyId = null;
		}
	}

	async function saveProvider(provider: AgentBackendProvider): Promise<void> {
		busyId = `save:${provider}`;
		feedback = null;
		try {
			const patch: AgentBackendPatch = { provider };
			if (provider === 'gemini') {
				patch.geminiModel = modelDrafts.gemini;
				if (keyDrafts.gemini.trim()) patch.geminiApiKey = keyDrafts.gemini.trim();
			} else if (provider === 'openrouter') {
				patch.openrouterModel = modelDrafts.openrouter;
				if (keyDrafts.openrouter.trim()) patch.openrouterApiKey = keyDrafts.openrouter.trim();
			} else if (provider === 'anthropic') {
				patch.anthropicModel = modelDrafts.anthropic;
				if (keyDrafts.anthropic.trim()) patch.anthropicApiKey = keyDrafts.anthropic.trim();
			} else if (provider === 'openai') {
				patch.openaiModel = modelDrafts.openai;
				if (keyDrafts.openai.trim()) patch.openaiApiKey = keyDrafts.openai.trim();
			} else if (provider === 'ollama') {
				patch.ollamaModel = modelDrafts.ollama;
			}
			const res = await fetch('/api/local/agent-os/backend', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(patch)
			});
			const data = (await res.json().catch(() => null)) as {
				ok?: boolean;
				backend?: AgentBackendPublicView;
				message?: string;
			} | null;
			if (!res.ok || !data?.ok || !data.backend) {
				feedback = { tone: 'err', text: data?.message || 'Failed to save provider.' };
				return;
			}
			backend = data.backend;
			onBackendChanged?.(data.backend);
			if (
				provider === 'gemini' ||
				provider === 'openrouter' ||
				provider === 'anthropic' ||
				provider === 'openai'
			) {
				keyDrafts = { ...keyDrafts, [provider]: '' };
			}
			feedback = { tone: 'ok', text: data.backend.statusNote };
		} catch (err) {
			feedback = {
				tone: 'err',
				text: err instanceof Error ? err.message : 'Network error saving provider.'
			};
		} finally {
			busyId = null;
		}
	}

	async function testActiveBackend(): Promise<void> {
		busyId = 'test-backend';
		feedback = null;
		try {
			const res = await fetch('/api/local/agent-os/backend', { method: 'POST' });
			const data = (await res.json().catch(() => null)) as {
				ok?: boolean;
				test?: { ok: boolean; latencyMs: number; replyPreview?: string; error?: string };
			} | null;
			if (data?.test?.ok) {
				feedback = {
					tone: 'ok',
					text: `Live test OK (${data.test.latencyMs}ms): ${data.test.replyPreview ?? 'Ready'}`
				};
			} else {
				feedback = {
					tone: 'err',
					text: data?.test?.error || 'Backend connection test failed.'
				};
			}
		} catch (err) {
			feedback = {
				tone: 'err',
				text: err instanceof Error ? err.message : 'Network error testing backend.'
			};
		} finally {
			busyId = null;
		}
	}
</script>

{#if open}
	<div
		class="modal-backdrop"
		role="presentation"
		onclick={(e) => {
			if (e.target === e.currentTarget) onClose();
		}}
	>
		<div
			bind:this={modalPanelEl}
			tabindex="-1"
			class="modal-panel"
			role="dialog"
			aria-modal="true"
			aria-label="Connect Your Agent to Showrunner Co-Drive"
			data-testid="connect-agent-modal"
		>
			<header class="modal-head">
				<div class="head-copy">
					<div class="eyebrow">OAuth 2.1 + 1-Click Local Connectors</div>
					<h2>Connect Your Agent to Co-Drive</h2>
					<p>
						Attach Claude, Cursor, Antigravity, Windsurf, VS Code, or ChatGPT in one click — or
						sign into OpenRouter / Ollama / Claude / Gemini / OpenAI for the built-in Co-Drive rail.
					</p>
				</div>
				<button type="button" class="close-btn" aria-label="Close" onclick={onClose}>
					<StudioIcon name="close" size={16} />
				</button>
			</header>

			<div class="tab-bar" role="tablist">
				<button
					type="button"
					role="tab"
					class="tab-btn"
					class:active={activeTab === 'agents'}
					aria-selected={activeTab === 'agents'}
					data-testid="connect-tab-agents"
					onclick={() => (activeTab = 'agents')}
				>
					External Agents (MCP OAuth 2.1)
					{#if authorizedTokens.length > 0}
						<span class="pill-count">{authorizedTokens.length}</span>
					{/if}
				</button>
				<button
					type="button"
					role="tab"
					class="tab-btn"
					class:active={activeTab === 'brain'}
					aria-selected={activeTab === 'brain'}
					data-testid="connect-tab-brain"
					onclick={() => (activeTab = 'brain')}
				>
					Built-In Co-Drive Brain
					{#if backend}
						<span class="pill-count">{backend.provider}</span>
					{/if}
				</button>
			</div>

			{#if feedback}
				<div
					class="feedback-bar"
					class:ok={feedback.tone === 'ok'}
					class:err={feedback.tone === 'err'}
					role="status"
					data-testid="connect-feedback"
				>
					<span>{feedback.text}</span>
				</div>
			{/if}

			<div class="modal-body">
				{#if loading && connectors.length === 0}
					<div class="loading-state">Detecting local agents, OAuth endpoints, and AI accounts…</div>
				{:else if activeTab === 'agents'}
					<div class="section-block">
						<div class="section-head">
							<div>
								<h3>1-Click Agent Auto-Connect</h3>
								<p>
									Each click mints a dedicated, revocable OAuth token and merges only
									<code>showrunner-media-studio</code> (with an automatic <code>.bak</code> backup).
								</p>
							</div>
							<button
								type="button"
								class="btn subtle"
								onclick={() => void copyText(mcpUrl, 'MCP OAuth 2.1 URL')}
							>
								Copy MCP URL
							</button>
						</div>

						<div class="connector-grid">
							{#each connectors as c (c.id)}
								<article class="connector-card" data-testid={`connector-card-${c.id}`}>
									<div class="card-top">
										<div class="card-title-row">
											<strong>{c.name}</strong>
											<div class="badges">
												{#if c.activeTokenId}
													<span class="badge ok">Connected</span>
												{:else if c.configured}
													<span class="badge warn">Revoked · Reconnect</span>
												{:else if c.detected}
													<span class="badge info">Detected</span>
												{/if}
											</div>
										</div>
										<p class="card-desc">{c.tagline}</p>
										{#if c.configPath}
											<code class="path-chip" title={c.configPath}>{c.configPath}</code>
										{/if}
									</div>

									<div class="card-actions">
										{#if c.supportsOneClickInstall}
											<button
												type="button"
												class="btn primary"
												disabled={busyId !== null}
												data-testid={`connector-install-${c.id}`}
												onclick={() => void installConnector(c.id)}
											>
												{#if busyId === `install:${c.id}`}
													Connecting…
												{:else if c.configured}
													Reconnect / Rotate Token
												{:else}
													1-Click Connect
												{/if}
											</button>
										{/if}
										{#if c.supportsDeepLink && c.deepLinkUrl}
											<button
												type="button"
												class="btn subtle"
												disabled={busyId !== null}
												onclick={() => void openExternalUrl(c.deepLinkUrl!, 'Cursor Deep Link')}
											>
												Open in Cursor ↗
											</button>
										{/if}
										{#if c.cliCommand}
											<button
												type="button"
												class="btn subtle"
												onclick={() => void copyText(c.cliCommand!, 'Claude Code OAuth command')}
											>
												Copy OAuth CLI
											</button>
										{/if}
										{#if !c.supportsOneClickInstall}
											<button
												type="button"
												class="btn primary"
												onclick={() => void copyText(c.mcpUrl, 'OAuth 2.1 MCP URL')}
											>
												Copy OAuth 2.1 URL
											</button>
										{/if}
									</div>
								</article>
							{/each}
						</div>
					</div>

					<div class="section-block">
						<div class="section-head">
							<div>
								<h3>Authorized Agents &amp; Scoped Tokens</h3>
								<p>Every OAuth 2.1 consent grant and 1-click desktop connector can be revoked live.</p>
							</div>
							<button
								type="button"
								class="btn subtle"
								onclick={() => (showOAuthDetails = !showOAuthDetails)}
							>
								{showOAuthDetails ? 'Hide OAuth 2.1 Endpoints' : 'Show OAuth 2.1 Discovery'}
							</button>
						</div>

						{#if showOAuthDetails}
							<div class="oauth-discovery-box">
								<div class="kv">
									<span>MCP Endpoint</span><code>{mcpUrl}</code>
								</div>
								<div class="kv">
									<span>RFC 9728 Metadata</span><code>{oauthEndpoints.protectedResource}</code>
								</div>
								<div class="kv">
									<span>RFC 8414 Auth Server</span><code>{oauthEndpoints.authorizationServer}</code>
								</div>
								<div class="kv">
									<span>Dynamic Registration</span><code>{oauthEndpoints.register}</code>
								</div>
							</div>
						{/if}

						{#if authorizedTokens.length === 0}
							<div class="empty-box">
								No scoped OAuth agent tokens issued yet. Click <strong>1-Click Connect</strong> above
								or point any OAuth 2.1 MCP client at <code>{mcpUrl}</code>.
							</div>
						{:else}
							<div class="token-list" data-testid="authorized-tokens-list">
								{#each authorizedTokens as tok (tok.tokenId)}
									<div class="token-row">
										<div class="token-info">
											<strong>{tok.clientName}</strong>
											<span class="token-meta">
												{tok.authMethod === 'oauth_pkce' ? 'OAuth 2.1 PKCE' : '1-Click Local'} ·
												{tok.scopes.join(', ')}
												{#if tok.lastUsedAt}
													· Last active {new Date(tok.lastUsedAt).toLocaleTimeString()}
												{/if}
											</span>
										</div>
										<button
											type="button"
											class="btn danger"
											disabled={busyId !== null}
											data-testid={`revoke-token-${tok.tokenId}`}
											onclick={() => void revokeToken(tok.tokenId, tok.clientName)}
										>
											{busyId === `revoke:${tok.tokenId}` ? 'Revoking…' : 'Revoke'}
										</button>
									</div>
								{/each}
							</div>
						{/if}
					</div>
				{:else}
					<!-- Tab 2: Built-In Co-Drive Brain -->
					<div class="section-block">
						<div class="hero-oauth-card">
							<div class="hero-copy">
								<div class="badges">
									<span class="badge accent">Recommended · 1-Click OAuth PKCE</span>
									{#if backend?.provider === 'openrouter' && backend.ready}
										<span class="badge ok">Active</span>
									{/if}
								</div>
								<h3>Sign in with OpenRouter</h3>
								<p>
									One-click browser OAuth PKCE grants instant access to Claude Sonnet 4, Gemini 2.5,
									GPT-4.1, and 200+ models inside the Studio Co-Drive rail — no manual key copying.
								</p>
							</div>
							<div class="hero-actions">
								<button
									type="button"
									class="btn primary"
									disabled={busyId !== null}
									data-testid="openrouter-oauth-btn"
									onclick={() => void startOpenRouterOAuth()}
								>
									{busyId === 'openrouter-oauth'
										? 'Opening Browser…'
										: backend?.hasOpenrouterKey
											? 'Reconnect with OpenRouter ↗'
											: 'Sign in with OpenRouter ↗'}
								</button>
								{#if vaultAvailability.openrouter}
									<button
										type="button"
										class="btn subtle"
										disabled={busyId !== null}
										onclick={() => void importVaultKey('openrouter')}
									>
										Import from Studio Vault
									</button>
								{/if}
								{#if backend?.provider === 'openrouter' && backend.hasOpenrouterKey}
									<button
										type="button"
										class="btn subtle"
										disabled={busyId !== null}
										onclick={() => void testActiveBackend()}
									>
										Test Live
									</button>
								{/if}
							</div>
							{#if backend?.hasOpenrouterKey}
								<div class="inline-model-bar">
									<label for="connect-or-model">Model</label>
									<select id="connect-or-model" bind:value={modelDrafts.openrouter}>
										{#each backend.openrouterModels as m (m.id)}
											<option value={m.id}>{m.label}</option>
										{/each}
									</select>
									<button
										type="button"
										class="btn subtle"
										disabled={busyId !== null}
										onclick={() => void saveProvider('openrouter')}
									>
										Use Model
									</button>
								</div>
							{/if}
						</div>

						<!-- Local Ollama Zero-Key Card -->
						<article class="brain-card">
							<div class="card-top">
								<div class="card-title-row">
									<strong>Local Ollama (100% Private · Zero Key)</strong>
									<div class="badges">
										{#if backend?.provider === 'ollama'}
											<span class="badge ok">Active</span>
										{:else if ollama?.available}
											<span class="badge info">{ollama.models.length} model(s) ready</span>
										{:else}
											<span class="badge muted">Not running</span>
										{/if}
									</div>
								</div>
								<p class="card-desc">
									{#if ollama?.available && ollama.models.length > 0}
										Detected local Ollama on <code>{ollama.baseUrl}</code>. Pick a model to activate in 1 click.
									{:else if ollama?.available}
										Ollama is running on <code>{ollama.baseUrl}</code> — pull a tool-capable model like <code>llama3.2</code> or <code>qwen2.5</code>.
									{:else}
										Run local models completely offline on your Mac via Ollama.
									{/if}
								</p>
							</div>
							<div class="inline-model-bar">
								{#if ollama?.available && ollama.models.length > 0}
									<select bind:value={modelDrafts.ollama} aria-label="Ollama model">
										{#each ollama.models as m (m)}
											<option value={m}>{m}</option>
										{/each}
									</select>
									<button
										type="button"
										class="btn primary"
										disabled={busyId !== null}
										data-testid="activate-ollama-btn"
										onclick={() => void activateOllama(modelDrafts.ollama)}
									>
										1-Click Activate
									</button>
								{:else}
									<button
										type="button"
										class="btn subtle"
										disabled={busyId !== null}
										onclick={() => void openExternalUrl('https://ollama.com', 'Ollama')}
									>
										Get Ollama ↗
									</button>
									<button
										type="button"
										class="btn subtle"
										disabled={busyId !== null}
										onclick={() => void loadAll()}
									>
										Re-detect
									</button>
								{/if}
							</div>
						</article>

						<!-- Direct AI Accounts Grid -->
						<div class="brain-grid">
							<!-- Anthropic Claude -->
							<article class="brain-card">
								<div class="card-top">
									<div class="card-title-row">
										<strong>Anthropic Claude</strong>
										{#if backend?.provider === 'anthropic' && backend.ready}
											<span class="badge ok">Active</span>
										{:else if backend?.hasAnthropicKey}
											<span class="badge info">Key Saved</span>
										{/if}
									</div>
									<p class="card-desc">Direct Claude Sonnet 4 / Opus 4 Messages API with native studio tool calling.</p>
								</div>
								<select bind:value={modelDrafts.anthropic} aria-label="Anthropic model">
									{#each backend?.anthropicModels ?? [] as m (m.id)}
										<option value={m.id}>{m.label}</option>
									{/each}
								</select>
								<input
									type="password"
									class="key-input"
									placeholder={backend?.hasAnthropicKey
										? `Saved (${backend.anthropicKeyPreview}) — paste to replace`
										: 'sk-ant-…'}
									bind:value={keyDrafts.anthropic}
									autocomplete="off"
								/>
								<div class="card-actions">
									<button
										type="button"
										class="btn primary"
										disabled={busyId !== null}
										onclick={() => void saveProvider('anthropic')}
									>
										{backend?.hasAnthropicKey && !keyDrafts.anthropic ? 'Activate Claude' : 'Save & Activate'}
									</button>
									{#if vaultAvailability.anthropic}
										<button
											type="button"
											class="btn subtle"
											disabled={busyId !== null}
											onclick={() => void importVaultKey('anthropic')}
										>
											Import Vault Key
										</button>
									{/if}
									<button
										type="button"
										class="btn subtle"
										onclick={() =>
											void openExternalUrl('https://console.anthropic.com/settings/keys', 'Anthropic Keys')}
									>
										Get Key ↗
									</button>
								</div>
							</article>

							<!-- Google Gemini -->
							<article class="brain-card">
								<div class="card-top">
									<div class="card-title-row">
										<strong>Google Gemini</strong>
										{#if backend?.provider === 'gemini' && backend.ready}
											<span class="badge ok">Active</span>
										{:else if backend?.hasGeminiKey}
											<span class="badge info">Key Saved</span>
										{/if}
									</div>
									<p class="card-desc">Fast native Gemini 2.5 Flash / Pro tool calling directly from Google AI Studio.</p>
								</div>
								<select bind:value={modelDrafts.gemini} aria-label="Gemini model">
									{#each backend?.geminiModels ?? [] as m (m.id)}
										<option value={m.id}>{m.label}</option>
									{/each}
								</select>
								<input
									type="password"
									class="key-input"
									placeholder={backend?.hasGeminiKey
										? `Saved (${backend.geminiKeyPreview}) — paste to replace`
										: 'AIza…'}
									bind:value={keyDrafts.gemini}
									autocomplete="off"
								/>
								<div class="card-actions">
									<button
										type="button"
										class="btn primary"
										disabled={busyId !== null}
										onclick={() => void saveProvider('gemini')}
									>
										{backend?.hasGeminiKey && !keyDrafts.gemini ? 'Activate Gemini' : 'Save & Activate'}
									</button>
									<button
										type="button"
										class="btn subtle"
										onclick={() =>
											void openExternalUrl('https://aistudio.google.com/apikey', 'Google AI Studio')}
									>
										Get Key ↗
									</button>
								</div>
							</article>

							<!-- OpenAI -->
							<article class="brain-card">
								<div class="card-top">
									<div class="card-title-row">
										<strong>OpenAI</strong>
										{#if backend?.provider === 'openai' && backend.ready}
											<span class="badge ok">Active</span>
										{:else if backend?.hasOpenaiKey}
											<span class="badge info">Key Saved</span>
										{/if}
									</div>
									<p class="card-desc">Direct GPT-4.1 / GPT-4o structured tool calling over your live studio.</p>
								</div>
								<select bind:value={modelDrafts.openai} aria-label="OpenAI model">
									{#each backend?.openaiModels ?? [] as m (m.id)}
										<option value={m.id}>{m.label}</option>
									{/each}
								</select>
								<input
									type="password"
									class="key-input"
									placeholder={backend?.hasOpenaiKey
										? `Saved (${backend.openaiKeyPreview}) — paste to replace`
										: 'sk-…'}
									bind:value={keyDrafts.openai}
									autocomplete="off"
								/>
								<div class="card-actions">
									<button
										type="button"
										class="btn primary"
										disabled={busyId !== null}
										onclick={() => void saveProvider('openai')}
									>
										{backend?.hasOpenaiKey && !keyDrafts.openai ? 'Activate OpenAI' : 'Save & Activate'}
									</button>
									{#if vaultAvailability.openai}
										<button
											type="button"
											class="btn subtle"
											disabled={busyId !== null}
											onclick={() => void importVaultKey('openai')}
										>
											Import Vault Key
										</button>
									{/if}
									<button
										type="button"
										class="btn subtle"
										onclick={() =>
											void openExternalUrl('https://platform.openai.com/api-keys', 'OpenAI API Keys')}
									>
										Get Key ↗
									</button>
								</div>
							</article>
						</div>
					</div>
				{/if}
			</div>
		</div>
	</div>
{/if}

<style>
	.modal-backdrop {
		position: fixed;
		inset: 0;
		z-index: 120;
		background: var(--color-overlay-scrim-strong);
		display: grid;
		place-items: center;
		padding: var(--space-5);
	}

	.modal-panel {
		width: 100%;
		max-width: 860px;
		max-height: 88vh;
		display: flex;
		flex-direction: column;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-2xl);
		box-shadow: var(--shadow-dock);
		overflow: hidden;
		color: var(--color-text-primary);
		font-family: var(--font-sans);
	}

	.modal-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-4);
		padding: var(--space-5) var(--space-6) var(--space-4);
		border-bottom: 1px solid var(--color-border-subtle);
	}

	.eyebrow {
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wider);
		color: var(--color-brand-accent);
		margin-bottom: var(--space-1);
	}

	.head-copy h2 {
		margin: 0 0 var(--space-1);
		font-size: var(--text-lg);
		font-weight: var(--weight-semibold);
		letter-spacing: var(--tracking-tight);
	}

	.head-copy p {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
		line-height: var(--leading-snug);
	}

	.close-btn {
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		color: var(--color-text-muted);
		padding: var(--space-2);
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		justify-content: center;
	}

	.close-btn:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.tab-bar {
		display: flex;
		gap: var(--space-2);
		padding: var(--space-3) var(--space-6);
		background: var(--color-surface-sunken);
		border-bottom: 1px solid var(--color-border-subtle);
	}

	.tab-btn {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-4);
		border-radius: var(--radius-lg);
		border: 1px solid transparent;
		background: transparent;
		color: var(--color-text-muted);
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
		cursor: pointer;
	}

	.tab-btn.active {
		background: var(--color-surface-raised);
		border-color: var(--color-border-strong);
		color: var(--color-text-primary);
	}

	.pill-count {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		padding: 0 var(--space-2);
		border-radius: var(--radius-full);
		background: var(--color-surface-inset);
		color: var(--color-accent-interactive);
	}

	.feedback-bar {
		padding: var(--space-3) var(--space-6);
		font-size: var(--text-xs);
		background: var(--color-accent-interactive-soft);
		border-bottom: 1px solid var(--color-accent-interactive-border);
		color: var(--color-text-primary);
	}

	.feedback-bar.ok {
		background: var(--color-status-ok-soft);
		border-bottom-color: var(--color-status-ok-border);
		color: var(--color-status-ok);
	}

	.feedback-bar.err {
		background: var(--color-status-danger-soft);
		border-bottom-color: var(--color-status-danger-border);
		color: var(--color-status-danger);
	}

	.modal-body {
		overflow-y: auto;
		padding: var(--space-5) var(--space-6) var(--space-6);
		display: flex;
		flex-direction: column;
		gap: var(--space-6);
	}

	.loading-state,
	.empty-box {
		padding: var(--space-4);
		border-radius: var(--radius-lg);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}

	.section-block {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.section-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-3);
		flex-wrap: wrap;
	}

	.section-head h3 {
		margin: 0 0 var(--space-1);
		font-size: var(--text-md);
		font-weight: var(--weight-semibold);
	}

	.section-head p {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}

	.connector-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
		gap: var(--space-3);
	}

	.connector-card,
	.brain-card {
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-4);
		border-radius: var(--radius-xl);
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
	}

	.hero-oauth-card {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		padding: var(--space-5);
		border-radius: var(--radius-xl);
		background: var(--color-surface-tint-violet);
		border: 1px solid var(--color-border-tint-violet);
	}

	.hero-copy h3 {
		margin: var(--space-2) 0 var(--space-1);
		font-size: var(--text-md);
		font-weight: var(--weight-semibold);
	}

	.hero-copy p {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		line-height: var(--leading-normal);
	}

	.hero-actions {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.brain-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
		gap: var(--space-3);
	}

	.card-top {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.card-title-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
	}

	.card-title-row strong {
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
	}

	.card-desc {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
		line-height: var(--leading-snug);
	}

	.path-chip {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		color: var(--color-text-faint);
		background: var(--color-surface-inset);
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-sm);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.badges {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		flex-wrap: wrap;
	}

	.badge {
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
	}

	.badge.ok {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok-border);
		color: var(--color-status-ok);
	}

	.badge.info {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}

	.badge.accent {
		background: var(--color-surface-inset);
		border-color: var(--color-border-tint-violet);
		color: var(--color-brand-accent);
	}

	.badge.muted {
		background: var(--color-surface-inset);
		color: var(--color-text-faint);
	}

	.badge.warn {
		background: var(--color-status-warn-soft);
		border-color: var(--color-status-warn-border);
		color: var(--color-status-warn);
	}

	.card-actions {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.inline-model-bar {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.inline-model-bar label {
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}

	select,
	.key-input {
		width: 100%;
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
		font-family: var(--font-mono);
	}

	.inline-model-bar select {
		width: auto;
		flex: 1;
		min-width: 180px;
	}

	.btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.btn.primary {
		background: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
	}

	.btn.subtle {
		background: var(--color-surface-inset);
		border-color: var(--color-border-subtle);
		color: var(--color-text-secondary);
	}

	.btn.subtle:hover:not(:disabled) {
		background: var(--color-surface-overlay);
	}

	.btn.danger {
		background: var(--color-status-danger-soft);
		border-color: var(--color-status-danger-border);
		color: var(--color-status-danger);
	}

	.oauth-discovery-box {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-3);
		border-radius: var(--radius-lg);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
	}

	.kv {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		font-size: var(--text-xs);
		flex-wrap: wrap;
	}

	.kv span {
		color: var(--color-text-muted);
	}

	.kv code {
		font-family: var(--font-mono);
		color: var(--color-text-secondary);
		word-break: break-all;
	}

	.token-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.token-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		border-radius: var(--radius-lg);
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
	}

	.token-info {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.token-info strong {
		font-size: var(--text-sm);
	}

	.token-meta {
		font-size: var(--text-xs);
		color: var(--color-text-muted);
		font-family: var(--font-mono);
	}
</style>
