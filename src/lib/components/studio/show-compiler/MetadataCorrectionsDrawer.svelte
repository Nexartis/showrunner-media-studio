<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import './studio-controls.css';
	import type { CatalogItem, CorrectionEntry } from '$lib/show-compiler/client';
	import { formatDuration, synthesizedTags } from '$lib/show-compiler/client';

	interface Props {
		item: CatalogItem | null;
		correction: CorrectionEntry | null;
		conflictLatest?: CorrectionEntry | null;
		saving?: boolean;
		readOnly?: boolean;
		onClose: () => void;
		onSave: (itemId: string, patch: CorrectionEntry) => Promise<void>;
		onAudition?: (item: CatalogItem) => void;
	}

	let {
		item,
		correction,
		conflictLatest = null,
		saving = false,
		readOnly = false,
		onClose,
		onSave,
		onAudition
	}: Props = $props();

	let creatorName = $state('');
	let creatorDid = $state('');
	let label = $state('');
	let contentDid = $state('');
	let genre = $state('');
	let reviewReason = $state('');
	let hydratedItemId = $state<string | null>(null);
	let hydratedUpdatedAt = $state<string | null>(null);

	$effect(() => {
		if (!item) {
			hydratedItemId = null;
			hydratedUpdatedAt = null;
			return;
		}
		// Never clobber unsaved user edits when a 409 conflict brings back latest server data!
		const sameItem = hydratedItemId === item.id;
		if (sameItem && conflictLatest) return;
		const corrStamp = correction?.updatedAt ?? null;
		if (sameItem && hydratedUpdatedAt === corrStamp) return;
		hydratedItemId = item.id;
		hydratedUpdatedAt = corrStamp;
		creatorName = correction?.creatorName ?? item.creatorName ?? item.artist ?? '';
		creatorDid = correction?.creatorDid ?? item.creatorDid ?? '';
		label = correction?.label ?? item.label ?? item.brandingLabel ?? '';
		contentDid = correction?.contentDid ?? item.contentDid ?? '';
		genre = correction?.genre ?? item.genre ?? '';
		reviewReason = correction?.review?.reason ?? '';
	});

	function handleWindowKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape' && item) {
			event.preventDefault();
			onClose();
		}
	}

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
		if (!item || readOnly) return;
		await onSave(item.id, {
			creatorName: creatorName.trim(),
			creatorDid: creatorDid.trim(),
			label: label.trim(),
			contentDid: contentDid.trim(),
			...(genre.trim() ? { genre: genre.trim() } : {})
		});
	}

	async function setReview(state: 'sent_back' | 'resolved') {
		if (!item || readOnly) return;
		await onSave(item.id, {
			flaggedForReview: state === 'sent_back',
			review: {
				state,
				...(reviewReason.trim() ? { reason: reviewReason.trim() } : {}),
				at: new Date().toISOString()
			}
		});
	}

	const rawFields = $derived.by(() => {
		if (!item) return [];
		return Object.entries(item)
			.filter(([k, v]) => v !== undefined && v !== null && v !== '' && k !== 'browserPreview')
			.map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v)] as const);
	});
</script>

<svelte:window onkeydown={handleWindowKeydown} />

{#if item}
	<div
		class="drawer-backdrop"
		role="presentation"
		onclick={() => {
			if (!saving) onClose();
		}}
	></div>
	<div
		class="drawer"
		role="dialog"
		aria-modal="true"
		aria-label="Media metadata and review drawer"
	>
		<header class="drawer-header">
			<div class="drawer-title-wrap">
				<h2>{item.title || item.name}</h2>
				<p class="subtitle">{item.kind} · {formatDuration(item.durationSeconds)}</p>
			</div>
			<div class="header-actions">
				{#if onAudition}
					<button type="button" class="btn-ghost" onclick={() => onAudition?.(item)}>
						Play video
					</button>
				{/if}
				<button
					type="button"
					class="btn-ghost"
					disabled={saving}
					onclick={onClose}
					aria-label="Close drawer"
				>
					Close
				</button>
			</div>
		</header>

		{#if conflictLatest}
			<div class="conflict-alert" role="alert">
				<strong>Corrections updated elsewhere.</strong> Your unsaved edits are preserved below.
				Latest saved — creator: <code>{conflictLatest.creatorName ?? '—'}</code>, creator DID:
				<code>{conflictLatest.creatorDid ?? '—'}</code>, content DID:
				<code>{conflictLatest.contentDid ?? '—'}</code>, label:
				<code>{conflictLatest.label ?? '—'}</code>. Save again to apply your changes.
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
					disabled={saving || readOnly}
					onclick={() => void setReview('sent_back')}
				>
					Send back for review
				</button>
				<button
					type="button"
					class="btn-ghost"
					disabled={saving || readOnly}
					onclick={() => void setReview('resolved')}
				>
					Mark reviewed
				</button>
			</div>
		</section>

		<form class="section" onsubmit={submitMetadata}>
			<div class="section-head">
				<h4>Identity &amp; Attribution Corrections</h4>
				{#if correction?.updatedAt}
					<span class="chip" data-state="resolved">Correction saved</span>
				{/if}
			</div>
			<label>
				<span>Creator name</span>
				<input type="text" bind:value={creatorName} maxlength="300" disabled={readOnly} />
			</label>
			<label>
				<span>Creator DID</span>
				<input
					type="text"
					bind:value={creatorDid}
					maxlength="300"
					placeholder="did:ric:..."
					disabled={readOnly}
				/>
			</label>
			<label>
				<span>Content DID</span>
				<input
					type="text"
					bind:value={contentDid}
					maxlength="300"
					placeholder="did:ric:..."
					disabled={readOnly}
				/>
			</label>
			<label>
				<span>Label / Branding</span>
				<input type="text" bind:value={label} maxlength="200" disabled={readOnly} />
			</label>
			<label>
				<span>Genre</span>
				<input type="text" bind:value={genre} maxlength="120" disabled={readOnly} />
			</label>
			<button type="submit" class="btn-primary" disabled={saving || readOnly}>
				{saving ? 'Saving…' : 'Save correction'}
			</button>
		</form>

		<section class="section">
			<h4>Technical &amp; Custody</h4>
			<dl class="meta-grid">
				<dt>SHA-256</dt>
				<dd class="path-cell"><code>{item.sha256 || 'missing'}</code></dd>
				<dt>Resolution</dt>
				<dd>
					{item.width && item.height ? `${item.width}×${item.height}` : '—'}
					{item.fps ? ` · ${item.fps.toFixed(2)} fps` : ''}
				</dd>
				<dt>Codecs</dt>
				<dd>
					{item.videoCodec ?? '—'} / {item.audioCodec ?? (item.hasAudio ? 'audio' : 'silent')}
					{item.audioChannels ? ` (${item.audioChannels}ch)` : ''}
					{item.audioSampleRate ? ` · ${item.audioSampleRate} Hz` : ''}
				</dd>
				<dt>Loudness</dt>
				<dd>
					{item.integratedLufs !== undefined ? `${item.integratedLufs.toFixed(1)} LUFS` : '—'}
					{item.truePeakDbtp !== undefined ? ` · ${item.truePeakDbtp.toFixed(1)} dBTP` : ''}
				</dd>
				<dt>Safety</dt>
				<dd>
					{item.safetyStatus ?? item.safety ?? 'unscreened'}
					{#if typeof item.safetyConfidence === 'number'}
						({Math.round(item.safetyConfidence * 100)}%)
					{/if}
					{#if item.safetyProvider} · {item.safetyProvider}{/if}
				</dd>
				{#if item.handle}
					<dt>Attribution</dt>
					<dd>{item.handle}</dd>
				{/if}
				{#if item.bpm !== undefined || item.key}
					<dt>BPM / Key</dt>
					<dd>{item.bpm ?? '—'} / {item.key ?? '—'}</dd>
				{/if}
				{#if item.isrc}
					<dt>ISRC</dt>
					<dd><code>{item.isrc}</code></dd>
				{/if}
				<dt>Tags</dt>
				<dd>{synthesizedTags(item).join(', ') || '—'}</dd>
				<dt>Path</dt>
				<dd class="path-cell"><code>{item.path}</code></dd>
			</dl>
			<details class="raw-details">
				<summary>Raw catalog fields ({rawFields.length})</summary>
				<dl class="meta-grid raw-grid">
					{#each rawFields as [k, v] (k)}
						<dt>{k}</dt>
						<dd class="path-cell"><code>{v}</code></dd>
					{/each}
				</dl>
			</details>
		</section>
	</div>
{/if}

<style>
	.drawer-backdrop {
		position: fixed;
		top: var(--shell-topbar-height, 0px);
		left: 0;
		right: 0;
		bottom: 0;
		background: var(--color-surface-scrim);
		z-index: var(--z-drawer);
	}
	.drawer {
		position: fixed;
		top: var(--shell-topbar-height, 0px);
		right: 0;
		bottom: 0;
		width: min(460px, 95vw);
		background: var(--color-surface-card);
		border-left: 1px solid var(--color-border-strong);
		box-shadow: var(--shadow-lg);
		z-index: var(--z-drawer-panel);
		overflow-y: auto;
		padding: 0 1rem 1rem;
		display: flex;
		flex-direction: column;
		gap: 1rem;
		color: var(--color-text-primary);
	}
	.raw-details {
		margin-top: 0.4rem;
		border-top: 1px solid var(--color-border-subtle);
		padding-top: 0.45rem;
		font-size: var(--text-2xs);
	}
	.raw-details summary {
		cursor: pointer;
		color: var(--color-text-secondary);
		font-weight: 500;
	}
	.raw-grid {
		margin-top: 0.4rem;
	}
	.drawer-header {
		position: sticky;
		top: 0;
		z-index: var(--z-sticky);
		background: var(--color-surface-card);
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		gap: 0.75rem;
		border-bottom: 1px solid var(--color-border-subtle);
		padding: 1rem 0 0.75rem;
	}
	.drawer-title-wrap {
		min-width: 0;
		flex: 1;
	}
	.drawer-header h2 {
		margin: 0;
		font-size: var(--text-md);
		font-weight: var(--weight-bold);
		overflow-wrap: anywhere;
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
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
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
