<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { openModal } from './modal';
	import type { DesktopShowrunnerConnection } from './DesktopShowrunnerConnectModal.svelte';

	export interface PendingShowrunnerPairing {
		siteUrl: string;
		pairCode: string;
		ephemeralKey: string;
	}

	interface Props {
		pending: PendingShowrunnerPairing | null;
		onClose: () => void;
		onPaired: (connection: DesktopShowrunnerConnection, siteOrigin: string) => void;
	}

	let { pending, onClose, onPaired }: Props = $props();

	let busy = $state(false);
	let errorMessage = $state('');
	let customDomainConfirmed = $state(false);
	let lastPairKey = '';

	function isCanonicalShowrunnerHost(rawUrl: string): boolean {
		try {
			const parsed = new URL(rawUrl);
			const host = parsed.hostname.toLowerCase();
			if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') {
				return parsed.protocol === 'http:' || parsed.protocol === 'https:';
			}
			if (parsed.protocol !== 'https:') return false;
			return (
				host === 'musicvideoshow.ai' ||
				host.endsWith('.musicvideoshow.ai') ||
				host === 'surfingvideos.link' ||
				host === 'redrocksrule.link' ||
				host === 'popfilms.link' ||
				host === 'mythosengine.link' ||
				host === 'spacetimeengine.link' ||
				host === 'captainbrak.link' ||
				host.endsWith('.showrunner.link') ||
				host.endsWith('.theric.link')
			);
		} catch {
			return false;
		}
	}

	const isCanonical = $derived(pending ? isCanonicalShowrunnerHost(pending.siteUrl) : true);
	const canApprove = $derived(Boolean(pending) && !busy && (isCanonical || customDomainConfirmed));

	$effect(() => {
		const nextKey = pending ? `${pending.siteUrl}::${pending.pairCode}` : '';
		if (nextKey !== lastPairKey) {
			lastPairKey = nextKey;
			customDomainConfirmed = false;
			errorMessage = '';
			busy = false;
		}
	});

	async function approvePairing() {
		if (!pending || !canApprove) return;
		busy = true;
		errorMessage = '';
		try {
			const res = await fetch('/api/local/showrunner/connection', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					action: 'complete_pairing',
					siteUrl: pending.siteUrl,
					pairCode: pending.pairCode,
					ephemeralKey: pending.ephemeralKey,
					allowCustomOrigin: !isCanonical && customDomainConfirmed
				})
			});
			const payload = (await res.json().catch(() => ({}))) as {
				ok?: boolean;
				message?: string;
				error?: string;
				siteOrigin?: string;
				session?: DesktopShowrunnerConnection;
			};
			if (!res.ok || !payload.ok || !payload.session) {
				errorMessage =
					payload.message ||
					payload.error ||
					'Pairing failed or expired. Click 1-Click Pair Desktop Studio again.';
				return;
			}
			onPaired(payload.session, payload.siteOrigin ?? pending.siteUrl);
		} catch (err) {
			errorMessage = err instanceof Error ? err.message : 'Network error completing pairing.';
		} finally {
			busy = false;
		}
	}
</script>

{#if pending}
	<dialog
		use:openModal={true}
		oncancel={(event) => {
			event.preventDefault();
			if (!busy) onClose();
		}}
		class="pair-modal"
		aria-labelledby="showrunner-pair-title"
	>
		<div class="pair-head">
			<div>
				<p class="pair-eyebrow">1-Click AEAD Pairing</p>
				<h2 id="showrunner-pair-title">Connect Showrunner Cubi v2</h2>
			</div>
			<button type="button" class="pair-close" onclick={onClose} aria-label="Cancel pairing">
				✕
			</button>
		</div>

		<div class="pair-body">
			<p class="pair-copy">
				This desktop studio received a single-use 60-second encrypted handoff from:
			</p>
			<div class="pair-origin-box">
				<code>{pending.siteUrl}</code>
			</div>
			<p class="pair-note">
				The decryption key stayed strictly in your browser's URL fragment and is already scrubbed from
				history. Approve below to redeem the handoff and bind your Showrunner session locally
				(owner-only <code>0600</code> permissions).
			</p>

			{#if !isCanonical}
				<label class="pair-custom-consent">
					<input type="checkbox" bind:checked={customDomainConfirmed} />
					<span>
						I recognize <strong>{pending.siteUrl}</strong> as my custom Showrunner Cubi v2 domain and
						want to trust it on this workstation.
					</span>
				</label>
			{/if}

			{#if errorMessage}
				<p class="pair-error" role="alert">{errorMessage}</p>
			{/if}
		</div>

		<div class="pair-actions">
			<button type="button" class="btn-secondary" onclick={onClose} disabled={busy}>
				Cancel
			</button>
			<button type="button" class="btn-primary" onclick={approvePairing} disabled={!canApprove}>
				{busy ? 'Pairing…' : 'Approve Pairing'}
			</button>
		</div>
	</dialog>
{/if}

<style>
	.pair-modal {
		width: min(500px, calc(100vw - 32px));
		border: 1px solid var(--border-subtle, #2d323b);
		border-radius: 12px;
		background: var(--surface-elevated, #15181e);
		color: var(--ink-primary, #f4f6f9);
		padding: 0;
		box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
	}

	.pair-modal::backdrop {
		background: rgba(6, 8, 12, 0.72);
		backdrop-filter: blur(4px);
	}

	.pair-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
		padding: 18px 20px 14px;
		border-bottom: 1px solid var(--border-subtle, #2d323b);
	}

	.pair-eyebrow {
		margin: 0 0 4px;
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--accent, #e5a93b);
	}

	.pair-head h2 {
		margin: 0;
		font-size: 1.05rem;
		font-weight: 700;
	}

	.pair-close {
		background: transparent;
		border: 1px solid transparent;
		color: var(--ink-secondary, #a2a9b5);
		border-radius: 6px;
		width: 30px;
		height: 30px;
		cursor: pointer;
	}

	.pair-close:hover {
		border-color: var(--border-subtle, #2d323b);
		color: var(--ink-primary, #f4f6f9);
	}

	.pair-body {
		padding: 16px 20px;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.pair-copy,
	.pair-note {
		margin: 0;
		font-size: 13px;
		line-height: 1.5;
		color: var(--ink-secondary, #b5bcc7);
	}

	.pair-origin-box {
		padding: 10px 12px;
		border-radius: 8px;
		background: rgba(255, 255, 255, 0.04);
		border: 1px solid var(--border-subtle, #2d323b);
		font-size: 13px;
		word-break: break-all;
	}

	.pair-custom-consent {
		display: flex;
		align-items: flex-start;
		gap: 10px;
		padding: 10px 12px;
		border-radius: 8px;
		border: 1px solid rgba(229, 169, 59, 0.35);
		background: rgba(229, 169, 59, 0.08);
		font-size: 12.5px;
		line-height: 1.45;
		cursor: pointer;
	}

	.pair-custom-consent input {
		margin-top: 2px;
	}

	.pair-error {
		margin: 0;
		padding: 10px 12px;
		border-radius: 8px;
		background: rgba(220, 53, 69, 0.14);
		border: 1px solid rgba(220, 53, 69, 0.4);
		color: #ffb3ba;
		font-size: 12.5px;
	}

	.pair-actions {
		display: flex;
		justify-content: flex-end;
		gap: 10px;
		padding: 14px 20px 18px;
		border-top: 1px solid var(--border-subtle, #2d323b);
	}

	.btn-primary,
	.btn-secondary {
		min-height: 36px;
		padding: 0 14px;
		border-radius: 8px;
		font-size: 13px;
		font-weight: 600;
		cursor: pointer;
	}

	.btn-secondary {
		background: transparent;
		color: var(--ink-primary, #f4f6f9);
		border: 1px solid var(--border-subtle, #2d323b);
	}

	.btn-primary {
		background: var(--accent, #e5a93b);
		color: #111318;
		border: 1px solid transparent;
	}

	.btn-primary:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
</style>
