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
		onLoadDraft: (id: string) => void;
		onSaveDraft: () => void;
		onReload: () => void;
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
		onLoadDraft,
		onSaveDraft,
		onReload,
		onOpenExport
	}: Props = $props();
</script>

<section class="saved-draft-controls" aria-label="Saved compilation drafts">
	<label
		>Saved weekly draft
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
			· {reviewHoldCount} review holds · Not broadcast cleared.
		</p>
		<details class="draft-evidence">
			<summary>Saved draft evidence (L3)</summary>
			<p>
				Canonical SQLite revision {draftRevision}; SHA-256 {draftSha256}. This digest is not an
				approval receipt.
			</p>
			<Button variant="ghost" size="sm" onclick={onOpenExport}>Plan JSON</Button>
		</details>
	{:else}<p>No weekly draft loaded. Demo footage is never substituted.</p>{/if}
	{#if draftError}<p role="alert">{draftError}</p>{/if}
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
</style>
