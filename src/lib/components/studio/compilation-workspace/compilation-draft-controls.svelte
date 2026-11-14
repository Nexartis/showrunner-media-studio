<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type { CompilationDraft } from '$lib/compilation/draft';
	import { Button } from '$lib/components/ui';

	interface DraftListItem {
		projectId: string;
		title: string;
		revision: number;
		clipCount: number;
		durationSeconds: number;
		holdCount: number;
	}

	interface Props {
		draftList: DraftListItem[];
		projectId: string;
		draftBusy: boolean;
		loadedDraft: CompilationDraft | null;
		draftTitle: string;
		draftDirty: boolean;
		draftRevision: number;
		draftSha256: string;
		draftError: string;
		clipCount: number;
		totalDurationLabel: string;
		reviewHoldCount: number;
		draftListState?: 'idle' | 'loading' | 'ready' | 'error';
		onLoadDraft: (id: string) => void;
		onSaveDraft: () => void;
		onReload: () => void;
		onRetryDraftList?: () => void;
		onOpenExport: () => void;
	}

	let {
		draftList,
		projectId,
		draftBusy,
		loadedDraft,
		draftTitle = $bindable(),
		draftDirty,
		draftRevision,
		draftSha256,
		draftError,
		clipCount,
		totalDurationLabel,
		reviewHoldCount,
		draftListState = 'idle',
		onLoadDraft,
		onSaveDraft,
		onReload,
		onRetryDraftList,
		onOpenExport
	}: Props = $props();
</script>

<section class="saved-draft-controls" aria-label="Saved compilation drafts">
	<label
		>Saved compilation draft
		<select
			value={projectId}
			disabled={draftBusy}
			onchange={(event) => {
				void onLoadDraft(event.currentTarget.value);
			}}
		>
			<option value="">Choose a saved draft</option>
			{#each draftList as item (item.projectId)}<option value={item.projectId}
					>{item.title} · {item.clipCount} videos</option
				>{/each}
		</select>
	</label>
	{#if loadedDraft}
		<label>Draft title<input aria-label="Draft title" bind:value={draftTitle} /></label>
		<Button onclick={onSaveDraft} disabled={draftBusy || !draftDirty}>Save draft</Button>
		<Button variant="ghost" onclick={onReload} disabled={draftBusy}>Reload</Button>
		<p role="status">
			Revision {draftRevision} · {draftDirty ? 'Unsaved edits' : 'Saved'} · {clipCount} videos · {totalDurationLabel}
			· {reviewHoldCount}
			{reviewHoldCount === 1 ? 'clip with holds' : 'clips with holds'} · Not broadcast cleared.
		</p>
		<details class="draft-evidence">
			<summary>Saved draft evidence (L3)</summary>
			<p>
				Canonical SQLite revision {draftRevision}; SHA-256 {draftSha256}. This digest is not an
				approval receipt.
			</p>
			<Button variant="ghost" size="sm" onclick={onOpenExport}>Plan JSON</Button>
		</details>
	{:else}
		<div class="draft-empty" role="note">
			<p>
				No compilation draft exists. Drafts are created by the weekly Showrunner batch or the
				<code>media_compilation_draft_save</code> MCP tool.
			</p>
			{#if draftListState === 'error'}
				<p class="draft-list-error" role="alert">
					The saved-draft list could not be loaded{draftError ? `: ${draftError}` : '.'}
				</p>
			{/if}
			{#if onRetryDraftList}
				<Button
					variant="secondary"
					size="sm"
					onclick={onRetryDraftList}
					disabled={draftBusy || draftListState === 'loading'}
					>{draftListState === 'loading' ? 'Retrying…' : 'Retry draft list'}</Button
				>
			{/if}
		</div>
	{/if}
	{#if draftError && loadedDraft}<p role="alert">{draftError}</p>{/if}
</section>

<style>
	.saved-draft-controls {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		width: 100%;
		padding: 0.5rem;
		background: var(--color-surface-card);
		border: 0;
		border-radius: var(--radius-md);
	}
	.saved-draft-controls label {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		max-width: 100%;
		font-size: var(--text-xs);
	}
	.saved-draft-controls select,
	.saved-draft-controls input {
		min-height: 44px;
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		padding: 0.4rem;
		max-width: 100%;
	}
	.saved-draft-controls input {
		width: 18rem;
	}
	.saved-draft-controls p {
		width: 100%;
		margin: 0;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
	}
	.saved-draft-controls details {
		font-size: var(--text-xs);
		overflow-wrap: anywhere;
	}
	.draft-empty {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		width: 100%;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
	}
	.draft-empty p {
		width: 100%;
		margin: 0;
	}
	.draft-empty code {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
	}
	.draft-list-error {
		color: var(--color-status-danger);
	}
</style>
