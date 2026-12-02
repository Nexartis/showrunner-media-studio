<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type { CatalogItem, CorrectionEntry } from '$lib/show-compiler/client';
	import { formatDuration } from '$lib/show-compiler/client';

	interface Props {
		item: CatalogItem | null;
		correction: CorrectionEntry | null;
		conflictLatest?: CorrectionEntry | null;
		saving?: boolean;
		onClose: () => void;
		onSave: (itemId: string, patch: CorrectionEntry) => Promise<void>;
		onAudition?: (item: CatalogItem) => void;
	}

	let {
		item,
		correction,
		conflictLatest = null,
		saving = false,
		onClose,
		onSave,
		onAudition
	}: Props = $props();

	let creatorName = $state('');
	let creatorDid = $state('');
	let label = $state('');
	let contentDid = $state('');
	let reviewReason = $state('');

	$effect(() => {
		if (!item) return;
		creatorName = correction?.creatorName ?? item.creatorName ?? item.artist ?? '';
		creatorDid = correction?.creatorDid ?? item.creatorDid ?? '';
		label = correction?.label ?? item.label ?? item.brandingLabel ?? '';
		contentDid = correction?.contentDid ?? item.contentDid ?? '';
		reviewReason = correction?.review?.reason ?? '';
	});

	const missingFields = $derived.by(() => {
		if (!item || item.kind !== 'clip') return [];
		const missing: string[] = [];
		if (!creatorName.trim()) missing.push('creator');
		if (!creatorDid.trim()) missing.push('creator DID');
		if (!contentDid.trim()) missing.push('content DID');
		if (!label.trim()) missing.push('label');
		return missing;
	});

	const reviewState = $derived(correction?.review?.state ?? null);

	async function submitMetadata(event: SubmitEvent) {
		event.preventDefault();
		if (!item) return;
		await onSave(item.id, {
			creatorName: creatorName.trim(),
			creatorDid: creatorDid.trim(),
			label: label.trim(),
			contentDid: contentDid.trim()
		});
	}

	async function setReview(state: 'sent_back' | 'resolved') {
		if (!item) return;
		await onSave(item.id, {
			flaggedForReview: state === 'sent_back',
			review: {
				state,
				...(reviewReason.trim() ? { reason: reviewReason.trim() } : {}),
				at: new Date().toISOString()
			}
		});
	}
</script>

{#if item}
	<aside class="drawer" aria-label="Media metadata and review drawer">
		<header class="drawer-header">
			<div>
				<h3>{item.title || item.name}</h3>
				<p class="subtitle">{item.kind} · {formatDuration(item.durationSeconds)}</p>
			</div>
			<div class="header-actions">
				{#if onAudition}
					<button type="button" class="btn-ghost" onclick={() => onAudition?.(item)}>
						Play video
					</button>
				{/if}
				<button type="button" class="btn-ghost" onclick={onClose} aria-label="Close drawer">
					Close
				</button>
			</div>
		</header>

		{#if conflictLatest}
			<div class="conflict-alert" role="alert">
				<strong>Corrections updated elsewhere.</strong> Your unsaved edits are preserved below.
				Latest saved creator: <code>{conflictLatest.creatorName ?? '—'}</code>, DID:
				<code>{conflictLatest.creatorDid ?? '—'}</code>. Save again to apply your changes.
			</div>
		{/if}

		<section class="section">
			<div class="section-head">
				<h4>Review Status</h4>
				<span class="chip" data-state={reviewState ?? 'pending'}>
					{#if reviewState === 'sent_back'}
						Sent back for review
					{:else if reviewState === 'resolved'}
						Reviewed
					{:else if missingFields.length > 0}
						Needs metadata ({missingFields.join(', ')})
					{:else}
						Ready
					{/if}
				</span>
			</div>
			<textarea
				rows="2"
				bind:value={reviewReason}
				placeholder="Review note or send-back reason…"
				aria-label="Review note"
			></textarea>
			<div class="button-row">
				<button
					type="button"
					class="btn-warn"
					disabled={saving}
					onclick={() => void setReview('sent_back')}
				>
					Send back for review
				</button>
				<button
					type="button"
					class="btn-primary"
					disabled={saving}
					onclick={() => void setReview('resolved')}
				>
					Mark reviewed
				</button>
			</div>
		</section>

		<form class="section" onsubmit={submitMetadata}>
			<h4>Identity & Attribution Corrections</h4>
			<label>
				<span>Creator name</span>
				<input type="text" bind:value={creatorName} maxlength="300" />
			</label>
			<label>
				<span>Creator DID</span>
				<input type="text" bind:value={creatorDid} maxlength="300" placeholder="did:webvh:..." />
			</label>
			<label>
				<span>Content DID</span>
				<input type="text" bind:value={contentDid} maxlength="300" placeholder="did:webvh:..." />
			</label>
			<label>
				<span>Label / Branding</span>
				<input type="text" bind:value={label} maxlength="200" />
			</label>
			<button type="submit" class="btn-primary" disabled={saving}>
				{saving ? 'Saving…' : 'Save correction'}
			</button>
		</form>

		<section class="section">
			<h4>Technical & Custody</h4>
			<dl class="meta-grid">
				<dt>SHA-256</dt>
				<dd><code>{item.sha256 ? `${item.sha256.slice(0, 16)}…` : 'missing'}</code></dd>
				<dt>Resolution</dt>
				<dd>{item.width && item.height ? `${item.width}×${item.height}` : '—'}</dd>
				<dt>Codecs</dt>
				<dd>{item.videoCodec ?? '—'} / {item.audioCodec ?? (item.hasAudio ? 'audio' : 'silent')}</dd>
				<dt>Loudness</dt>
				<dd>
					{item.integratedLufs !== undefined ? `${item.integratedLufs.toFixed(1)} LUFS` : '—'}
					{item.truePeakDbtp !== undefined ? ` · ${item.truePeakDbtp.toFixed(1)} dBTP` : ''}
				</dd>
				<dt>Safety</dt>
				<dd>{item.safetyStatus ?? item.safety ?? 'unscreened'}</dd>
				<dt>Genre</dt>
				<dd>{item.genre || '—'}</dd>
				<dt>Path</dt>
				<dd class="path-cell"><code>{item.path}</code></dd>
			</dl>
		</section>
	</aside>
{/if}

<style>
	.drawer {
		position: fixed;
		top: 0;
		right: 0;
		bottom: 0;
		width: min(440px, 95vw);
		background: var(--color-surface-card);
		border-left: 1px solid var(--color-border-strong);
		box-shadow: var(--shadow-lg);
		z-index: 60;
		overflow-y: auto;
		padding: 1rem;
		display: flex;
		flex-direction: column;
		gap: 1rem;
		color: var(--color-text-primary);
	}
	.drawer-header {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		gap: 0.75rem;
		border-bottom: 1px solid var(--color-border-subtle);
		padding-bottom: 0.75rem;
	}
	.drawer-header h3 {
		margin: 0;
		font-size: var(--text-md);
	}
	.subtitle {
		margin: 0.25rem 0 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}
	.header-actions {
		display: flex;
		gap: 0.5rem;
	}
	.conflict-alert {
		background: var(--color-status-warn-soft);
		border: 1px solid var(--color-status-warn);
		color: var(--color-text-primary);
		padding: 0.65rem;
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
	}
	.section {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		padding: 0.75rem;
	}
	.section h4 {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}
	.section-head {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
	}
	.chip {
		font-size: var(--text-xs);
		padding: 0.15rem 0.5rem;
		border-radius: var(--radius-full);
		background: var(--color-surface-overlay);
		color: var(--color-text-secondary);
	}
	.chip[data-state='sent_back'] {
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}
	.chip[data-state='resolved'] {
		background: var(--color-accent-signal-soft);
		color: var(--color-accent-signal);
	}
	label {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}
	input,
	textarea {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		color: var(--color-text-primary);
		padding: 0.45rem 0.55rem;
		font-size: var(--text-sm);
		font-family: inherit;
	}
	.button-row {
		display: flex;
		gap: 0.5rem;
		flex-wrap: wrap;
	}
	button {
		cursor: pointer;
		border-radius: var(--radius-sm);
		padding: 0.4rem 0.75rem;
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		border: 1px solid var(--color-border-strong);
	}
	.btn-primary {
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		border-color: var(--color-accent-interactive);
	}
	.btn-warn {
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
		border-color: var(--color-status-warn);
	}
	.btn-ghost {
		background: transparent;
		color: var(--color-text-secondary);
	}
	.meta-grid {
		display: grid;
		grid-template-columns: 92px 1fr;
		gap: 0.35rem 0.5rem;
		margin: 0;
		font-size: var(--text-xs);
	}
	.meta-grid dt {
		color: var(--color-text-muted);
	}
	.meta-grid dd {
		margin: 0;
		word-break: break-word;
	}
	.path-cell code {
		font-size: var(--text-2xs);
	}
</style>
