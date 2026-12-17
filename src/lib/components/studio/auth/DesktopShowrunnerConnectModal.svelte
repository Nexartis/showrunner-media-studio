<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { openModal } from './modal';
	import type { ShowrunnerRow, ShowrunnerSite } from './types';

	export interface DesktopShowrunnerConnection {
		authenticated: boolean;
		connected: boolean;
		plane: 'prod' | 'dev' | null;
		email: string | null;
		showrunnerDid: string | null;
		showrunnerSlug: string | null;
		showrunnerName: string | null;
		siteSlug: string | null;
		siteLabel: string | null;
		showrunnerBaseUrl: string | null;
		role: string | null;
		connectedAt: string | null;
		updatedAt: string | null;
		needsReconnect?: boolean;
		sessionSource: 'desktop-store' | 'env' | 'none';
	}

	interface Props {
		open: boolean;
		connection: DesktopShowrunnerConnection | null;
		initialSiteUrl?: string | null;
		onClose: () => void;
		onConnected: (connection: DesktopShowrunnerConnection) => void;
	}

	let { open, connection, initialSiteUrl = null, onClose, onConnected }: Props = $props();

	let plane = $state<'prod' | 'dev'>('prod');
	let email = $state('');
	let customUrl = $state('');
	let showCustomInput = $state(false);
	let showReconnectForm = $state(false);
	let busy = $state(false);
	let polling = $state(false);
	let pendingId = $state<string | null>(null);
	let statusMessage = $state('');
	let errorMessage = $state('');

	let directory = $state<ShowrunnerRow[]>([]);
	let directoryLoading = $state(false);
	let directoryNote = $state('');
	let searchQuery = $state('');
	let connectingUrl = $state<string | null>(null);

	let pollTimer: ReturnType<typeof setInterval> | null = null;

	const filteredShowrunners = $derived.by(() => {
		const q = searchQuery.trim().toLowerCase();
		if (!q) return directory;
		return directory.filter(
			(row) =>
				row.name.toLowerCase().includes(q) ||
				row.slug.toLowerCase().includes(q) ||
				row.sites.some(
					(site) =>
						site.domain.toLowerCase().includes(q) ||
						site.name.toLowerCase().includes(q) ||
						site.siteOrigin.toLowerCase().includes(q)
				)
		);
	});

	function stopPolling(): void {
		if (pollTimer) {
			clearInterval(pollTimer);
			pollTimer = null;
		}
		polling = false;
	}

	onDestroy(() => {
		stopPolling();
	});

	$effect(() => {
		if (!open) {
			stopPolling();
			showReconnectForm = false;
			return;
		}
		errorMessage = '';
		const prefillSite = initialSiteUrl?.trim() || '';
		if (prefillSite) {
			customUrl = prefillSite;
			showCustomInput = true;
			try {
				const host = new URL(prefillSite).hostname.toLowerCase();
				if (host.startsWith('dev.') || host.includes('-dev.') || host === 'localhost' || host === '127.0.0.1') {
					plane = 'dev';
				} else if (!connection?.plane) {
					plane = 'prod';
				}
			} catch {
				// Keep existing plane selection if URL cannot be parsed.
			}
			if (!connection?.authenticated) {
				statusMessage = `Sign in to connect directly to ${prefillSite}.`;
			}
		} else if (connection?.plane) {
			plane = connection.plane;
		}
		if (connection?.email && !email) email = connection.email;
		if (connection?.needsReconnect) showReconnectForm = true;
		if (
			connection?.authenticated &&
			connection.sessionSource === 'desktop-store' &&
			!connection.needsReconnect
		) {
			void loadDirectory();
		}
	});

	function primaryReadySite(row: ShowrunnerRow): ShowrunnerSite | null {
		const ready = row.sites.filter((site) => site.addressState === 'ready' && site.siteOrigin);
		return ready[0] ?? null;
	}

	async function loadDirectory(): Promise<void> {
		directoryLoading = true;
		directoryNote = '';
		try {
			const res = await fetch('/api/local/showrunner/connection?directory=1', {
				headers: { accept: 'application/json' }
			});
			const body = (await res.json()) as {
				ok?: boolean;
				session?: DesktopShowrunnerConnection;
				directory?: {
					ok?: boolean;
					showrunners?: ShowrunnerRow[];
					note?: string;
					message?: string;
				};
			};
			if (body.session && Boolean(body.session.needsReconnect) !== Boolean(connection?.needsReconnect)) {
				onConnected(body.session);
			}
			if (body.directory?.ok && Array.isArray(body.directory.showrunners)) {
				directory = body.directory.showrunners;
				directoryNote = body.directory.note ?? '';
			} else if (body.directory?.message) {
				directoryNote = body.directory.message;
			}
		} catch {
			directoryNote = 'Could not load the Showrunner directory. You can still connect by URL below.';
		} finally {
			directoryLoading = false;
		}
	}

	async function startLogin(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (busy || !email.trim()) return;
		stopPolling();
		busy = true;
		errorMessage = '';
		statusMessage = '';

		try {
			const res = await fetch('/api/local/showrunner/connection', {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				body: JSON.stringify({
					action: 'start_login',
					email: email.trim(),
					plane,
					customShowrunnerUrl: customUrl.trim() || undefined
				})
			});
			const body = (await res.json()) as {
				ok?: boolean;
				pendingId?: string;
				message?: string;
				error?: string;
			};
			if (!res.ok || !body.ok || !body.pendingId) {
				errorMessage = body.message ?? body.error ?? 'Could not send magic link.';
				return;
			}
			pendingId = body.pendingId;
			statusMessage =
				body.message ??
				'Magic link sent. Open it in your regular browser — Media Studio will sign you in automatically.';
			beginPolling(body.pendingId);
		} catch {
			errorMessage = 'Could not reach the local Media Studio service.';
		} finally {
			busy = false;
		}
	}

	function beginPolling(id: string): void {
		stopPolling();
		polling = true;
		pollTimer = setInterval(() => {
			void checkPoll(id);
		}, 2000);
	}

	async function checkPoll(id: string): Promise<void> {
		try {
			const res = await fetch('/api/local/showrunner/connection', {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				body: JSON.stringify({ action: 'poll_login', pendingId: id })
			});
			const body = (await res.json()) as {
				ok?: boolean;
				status?: 'pending' | 'expired' | 'completed';
				session?: DesktopShowrunnerConnection;
				showrunners?: ShowrunnerRow[];
				directoryNote?: string;
				message?: string;
				error?: string;
			};
			if (!res.ok || !body.ok) {
				stopPolling();
				errorMessage = body.message ?? body.error ?? 'Sign-in check failed.';
				return;
			}
			if (body.status === 'pending') return;

			stopPolling();
			pendingId = null;

			if (body.status === 'expired') {
				statusMessage = '';
				errorMessage = body.message ?? 'The magic link expired. Send a new link.';
				return;
			}

			if (body.status === 'completed' && body.session) {
				showReconnectForm = false;
				statusMessage = body.message ?? 'Signed in with Sentinel.';
				if (Array.isArray(body.showrunners)) {
					directory = body.showrunners;
				}
				if (body.directoryNote) directoryNote = body.directoryNote;
				onConnected(body.session);
				if (body.session.connected) {
					onClose();
				} else if (!body.showrunners || body.showrunners.length === 0) {
					void loadDirectory();
				}
			}
		} catch {
			// Transient poll failure; keep polling until user cancels or link expires.
		}
	}

	async function connectToShowrunner(params: {
		showrunnerBaseUrl: string;
		showrunnerDid?: string | null;
		showrunnerSlug?: string | null;
		showrunnerName?: string | null;
		siteDid?: string | null;
		siteSlug?: string | null;
		siteLabel?: string | null;
	}): Promise<void> {
		if (connectingUrl) return;
		connectingUrl = params.showrunnerBaseUrl;
		errorMessage = '';
		statusMessage = '';
		try {
			const res = await fetch('/api/local/showrunner/connection', {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				body: JSON.stringify({ action: 'select', ...params })
			});
			const body = (await res.json()) as {
				ok?: boolean;
				session?: DesktopShowrunnerConnection;
				needsReconnect?: boolean;
				message?: string;
				error?: string;
			};
			if (!res.ok || !body.ok || !body.session) {
				if (res.status === 401 || body.needsReconnect) {
					showReconnectForm = true;
					if (body.session) onConnected(body.session);
				}
				errorMessage = body.message ?? body.error ?? 'Could not connect to that Showrunner.';
				return;
			}
			onConnected(body.session);
			onClose();
		} catch {
			errorMessage = 'Could not verify access to that Showrunner.';
		} finally {
			connectingUrl = null;
		}
	}

	async function connectCustomUrl(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (!customUrl.trim()) return;
		await connectToShowrunner({ showrunnerBaseUrl: customUrl.trim() });
	}

	async function disconnect(): Promise<void> {
		busy = true;
		stopPolling();
		errorMessage = '';
		statusMessage = '';
		try {
			const res = await fetch('/api/local/showrunner/connection', {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				body: JSON.stringify({ action: 'disconnect' })
			});
			const body = (await res.json()) as {
				ok?: boolean;
				session?: DesktopShowrunnerConnection;
			};
			directory = [];
			pendingId = null;
			if (body.session) onConnected(body.session);
		} finally {
			busy = false;
		}
	}
</script>

<dialog
	class="connect-dialog"
	data-testid="desktop-showrunner-connect-modal"
	use:openModal={open}
	aria-labelledby="connect-showrunner-title"
	onclose={() => {
		if (open) onClose();
	}}
	onclick={(event) => {
		if (event.target === event.currentTarget) onClose();
	}}
>
	<div class="connect-body">
		<header class="connect-head">
			<div>
				<p class="eyebrow">Showrunner Connection</p>
				<h2 id="connect-showrunner-title">
					{connection?.needsReconnect
						? 'Reconnect Your Showrunner'
						: connection?.connected
							? 'Connected Showrunner'
							: 'Connect to Your Showrunner'}
				</h2>
				<p class="subtitle">
					Sign in once with Sentinel passwordless email, then select any Showrunner where you have
					producer access.
				</p>
			</div>
			<button type="button" class="btn-icon" onclick={onClose} aria-label="Close">✕</button>
		</header>

		{#if connection?.authenticated}
			<div class="connected-summary">
				<div class="connected-meta">
					{#if connection.needsReconnect}
						<span class="pill warn">Session Expired</span>
					{:else}
						<span class="pill ok">
							{connection.connected ? 'Connected' : 'Signed In'}
						</span>
					{/if}
					{#if connection.plane}
						<span class="pill mono">{connection.plane.toUpperCase()}</span>
					{/if}
					{#if connection.email}
						<span class="account-email">{connection.email}</span>
					{/if}
				</div>
				{#if connection.connected}
					<div class="connected-target">
						<strong>{connection.showrunnerName ?? connection.showrunnerBaseUrl}</strong>
						<span class="mono">{connection.showrunnerBaseUrl}</span>
					</div>
				{/if}
				{#if connection.needsReconnect}
					<p class="hint">
						Your Sentinel session expired. Send a fresh magic link below to resume live submissions
						and downloads without losing your configured Showrunners or OCMECO sources.
					</p>
				{/if}
				{#if connection.sessionSource === 'desktop-store'}
					<div class="summary-actions">
						{#if !connection.needsReconnect}
							<button
								type="button"
								class="btn-secondary"
								onclick={() => (showReconnectForm = !showReconnectForm)}
							>
								{showReconnectForm ? 'Hide Sign-In' : 'Re-authenticate'}
							</button>
						{/if}
						<button type="button" class="btn-secondary" onclick={() => void loadDirectory()}>
							Refresh Directory
						</button>
						<button
							type="button"
							class="btn-danger"
							disabled={busy}
							onclick={() => void disconnect()}
						>
							Sign Out
						</button>
					</div>
				{:else if connection.sessionSource === 'env'}
					<p class="hint">
						Session provided by environment configuration. Sign in below to switch to a saved
						desktop Showrunner connection.
					</p>
				{/if}
			</div>
		{/if}

		{#if !connection?.authenticated || connection.sessionSource !== 'desktop-store' || connection.needsReconnect || showReconnectForm}
			<form class="login-form" onsubmit={startLogin}>
				<div class="plane-row" role="radiogroup" aria-label="Environment">
					<button
						type="button"
						role="radio"
						aria-checked={plane === 'prod'}
						class="plane-btn prod"
						class:active={plane === 'prod'}
						onclick={() => (plane = 'prod')}
						disabled={busy || polling}
					>
						Production
					</button>
					<button
						type="button"
						role="radio"
						aria-checked={plane === 'dev'}
						class="plane-btn dev"
						class:active={plane === 'dev'}
						onclick={() => (plane = 'dev')}
						disabled={busy || polling}
					>
						Development
					</button>
				</div>

				<label class="field">
					<span>Work Email</span>
					<input
						type="email"
						required
						autocomplete="email"
						placeholder="producer@yourshowrunner.com"
						bind:value={email}
						disabled={busy || polling}
					/>
				</label>

				<div class="custom-toggle">
					<button
						type="button"
						class="link-btn"
						onclick={() => (showCustomInput = !showCustomInput)}
					>
						{showCustomInput ? 'Hide custom Showrunner URL' : 'Have a direct Showrunner URL?'}
					</button>
				</div>

				{#if showCustomInput}
					<label class="field">
						<span>Showrunner URL (optional)</span>
						<input
							type="url"
							placeholder="https://your-showrunner.example"
							bind:value={customUrl}
							disabled={busy || polling}
						/>
					</label>
				{/if}

				<div class="form-actions">
					<button
						type="submit"
						class="btn-primary"
						disabled={busy || polling || !email.trim()}
					>
						{busy
							? 'Sending magic link…'
							: polling
								? 'Waiting for browser confirmation…'
								: 'Send Magic Link'}
					</button>
					{#if polling && pendingId}
						<button
							type="button"
							class="btn-secondary"
							onclick={() => {
								stopPolling();
								pendingId = null;
								statusMessage = '';
							}}
						>
							Cancel
						</button>
					{/if}
				</div>
			</form>
		{:else}
			<section class="picker-section" aria-label="Choose your Showrunner">
				<div class="picker-toolbar">
					<h3>Select Your Showrunner</h3>
					<label class="sr-only" for="connect-showrunner-search">Search Showrunners or domains</label>
					<input
						id="connect-showrunner-search"
						type="search"
						class="search-input"
						placeholder="Search Showrunners or domains…"
						bind:value={searchQuery}
					/>
				</div>

				{#if directoryLoading}
					<p class="notice" role="status">Loading available Showrunners…</p>
				{:else if filteredShowrunners.length > 0}
					<ul class="showrunner-list">
						{#each filteredShowrunners as row (row.did)}
							{@const readySite = primaryReadySite(row)}
							{@const isCurrent =
								readySite &&
								connection?.showrunnerBaseUrl?.replace(/\/+$/u, '').toLowerCase() ===
									readySite.siteOrigin.replace(/\/+$/u, '').toLowerCase()}
							<li class="showrunner-row" class:current={isCurrent}>
								<div class="row-info">
									<strong>{row.name}</strong>
									<span class="mono row-url">
										{readySite?.siteOrigin || row.slug}
									</span>
								</div>
								{#if readySite}
									<button
										type="button"
										class="btn-primary small"
										disabled={Boolean(connectingUrl)}
										onclick={() =>
											void connectToShowrunner({
												showrunnerBaseUrl: readySite.siteOrigin,
												showrunnerDid: row.did,
												showrunnerSlug: row.slug,
												showrunnerName: row.name,
												siteDid: readySite.siteDid,
												siteSlug: readySite.siteSlug,
												siteLabel: readySite.domain || readySite.name
											})}
									>
										{connectingUrl === readySite.siteOrigin
											? 'Connecting…'
											: isCurrent
												? 'Connected'
												: 'Connect'}
									</button>
								{:else}
									<span class="pill">No public URL</span>
								{/if}
							</li>
						{/each}
					</ul>
				{:else if searchQuery.trim()}
					<p class="notice" role="status">No Showrunners match "{searchQuery.trim()}".</p>
				{:else if directoryNote}
					<p class="notice" role="status">{directoryNote}</p>
				{/if}

				<form class="custom-connect-form" onsubmit={connectCustomUrl}>
					<label class="field">
						<span>Or connect directly by Showrunner URL</span>
						<div class="inline-row">
							<input
								type="url"
								placeholder="https://your-showrunner.example"
								bind:value={customUrl}
								disabled={Boolean(connectingUrl)}
							/>
							<button
								type="submit"
								class="btn-secondary"
								disabled={Boolean(connectingUrl) || !customUrl.trim()}
							>
								{connectingUrl ? 'Checking…' : 'Connect URL'}
							</button>
						</div>
					</label>
				</form>
			</section>
		{/if}

		{#if statusMessage}
			<p class="notice ok" role="status">{statusMessage}</p>
		{/if}
		{#if errorMessage}
			<p class="notice error" role="alert">{errorMessage}</p>
		{/if}
	</div>
</dialog>

<style>
	.connect-dialog {
		padding: 0;
		width: min(38rem, calc(100vw - 2rem));
		max-height: min(86vh, 46rem);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-xl);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		box-shadow: var(--shadow-lg);
	}
	.connect-dialog::backdrop {
		background: var(--color-surface-scrim);
	}
	.connect-body {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		padding: var(--space-5);
		max-height: inherit;
		overflow-y: auto;
	}
	.connect-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-3);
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
		margin: var(--space-1) 0 0;
		color: var(--color-text-primary);
		font-size: var(--text-lg);
		font-weight: var(--weight-bold);
	}
	h3 {
		margin: 0;
		color: var(--color-text-primary);
		font-size: var(--text-sm);
		font-weight: var(--weight-bold);
	}
	.subtitle {
		margin: var(--space-1) 0 0;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		line-height: var(--leading-normal);
	}
	.btn-icon {
		min-width: 36px;
		min-height: 36px;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
		color: var(--color-text-muted);
		cursor: pointer;
	}
	.btn-icon:hover {
		color: var(--color-text-primary);
		border-color: var(--color-border-strong);
	}
	.connected-summary {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-3);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-sunken);
	}
	.connected-meta {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
	.account-email {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}
	.connected-target {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.connected-target strong {
		color: var(--color-text-primary);
		font-size: var(--text-sm);
	}
	.summary-actions {
		display: flex;
		gap: var(--space-2);
		margin-top: var(--space-1);
	}
	.login-form,
	.picker-section,
	.custom-connect-form {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	.plane-row {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: var(--space-2);
	}
	.plane-btn {
		min-height: 40px;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		transition:
			background var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard);
	}
	.plane-btn:hover:not(:disabled) {
		border-color: var(--color-border-strong);
		color: var(--color-text-primary);
	}
	.plane-btn.active {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}
	.plane-btn.prod.active {
		border-color: var(--color-env-prod-border);
		background: var(--color-env-prod-soft);
		color: var(--color-env-prod);
	}
	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}
	.field {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		color: var(--color-text-secondary);
	}
	.field input,
	.search-input {
		min-height: 40px;
		padding: 0 var(--space-3);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		font-size: var(--text-sm);
	}
	.inline-row {
		display: flex;
		gap: var(--space-2);
	}
	.inline-row input {
		flex: 1;
	}
	.custom-toggle {
		display: flex;
	}
	.link-btn {
		border: none;
		background: transparent;
		padding: 0;
		color: var(--color-accent-interactive);
		font-size: var(--text-xs);
		cursor: pointer;
	}
	.form-actions {
		display: flex;
		gap: var(--space-2);
	}
	.picker-toolbar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		flex-wrap: wrap;
	}
	.search-input {
		flex: 1;
		min-width: 12rem;
	}
	.showrunner-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		max-height: 16rem;
		overflow-y: auto;
	}
	.showrunner-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-3);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-sunken);
	}
	.showrunner-row.current {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
	}
	.row-info {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}
	.row-info strong {
		color: var(--color-text-primary);
		font-size: var(--text-sm);
	}
	.row-url {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.pill {
		display: inline-flex;
		align-items: center;
		padding: 2px 8px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
	}
	.pill.ok {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}
	.pill.warn {
		border-color: var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}
	.btn-primary,
	.btn-secondary,
	.btn-danger {
		min-height: 40px;
		padding: 0 var(--space-4);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		font-weight: var(--weight-bold);
		cursor: pointer;
		white-space: nowrap;
		transition:
			background var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			filter var(--duration-fast) var(--ease-standard);
	}
	.btn-primary.small {
		min-height: 34px;
		padding: 0 var(--space-3);
	}
	.btn-primary {
		border: 1px solid var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}
	.btn-primary:hover:not(:disabled),
	.btn-danger:hover:not(:disabled) {
		filter: brightness(1.12);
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
	.btn-danger {
		border: 1px solid var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}
	button:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	.notice {
		margin: 0;
		padding: var(--space-3);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
		font-size: var(--text-xs);
	}
	.notice.ok {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}
	.notice.error {
		border-color: var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}
	.hint {
		margin: 0;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
	}
	.mono {
		font-family: var(--font-mono);
	}
</style>
