<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { referenceRightsAreComplete, type StudioReference } from '$lib/local';
	import { Button } from '$lib/components/ui';

	interface Props {
		references: StudioReference[];
		setReferenceOwnership: (
			referenceId: string,
			ownership: 'owned' | 'licensed' | 'pending'
		) => void;
		setReferenceClearance: (referenceId: string, checked: boolean) => void;
		addReferenceSlot: () => void;
	}

	let { references, setReferenceOwnership, setReferenceClearance, addReferenceSlot }: Props =
		$props();
</script>

<div class="reference-stack" role="tabpanel">
	{#each references as reference (reference.id)}
		<article class="reference-card">
			<div class="reference-title">
				<span class="file-type">{reference.kind}</span>
				<div>
					<strong>{reference.name}</strong><small>{reference.sourceLabel}</small>
				</div>
			</div>
			<div class="reference-meta">
				<span>{reference.rights.ownership}</span><span>{reference.rights.territory}</span>
			</div>
			<label
				>Rights basis<select
					aria-label={`Rights basis for ${reference.name}`}
					value={reference.rights.ownership}
					onchange={(event) =>
						setReferenceOwnership(
							reference.id,
							event.currentTarget.value as 'owned' | 'licensed' | 'pending'
						)}
				>
					<option value="pending">Choose…</option>
					<option value="owned">Owned by us</option>
					<option value="licensed">Licensed for use</option>
				</select></label
			>
			<label class="check-row"
				><input
					type="checkbox"
					checked={referenceRightsAreComplete(reference)}
					disabled={reference.rights.ownership === 'pending'}
					onchange={(event) => setReferenceClearance(reference.id, event.currentTarget.checked)}
				/><span
					><strong>Worldwide use & provider processing cleared</strong><small
						>Trademark, likeness, voice, territory, and disclosure</small
					></span
				></label
			>
		</article>
	{/each}
	<Button variant="secondary" size="sm" onclick={addReferenceSlot}>+ Add reference slot</Button>
</div>

<style>
	.reference-stack {
		display: flex;
		flex-direction: column;
		gap: 0.85rem;
	}
	select {
		width: 100%;
		border: 1px solid var(--color-border-strong);
		border-radius: 0.55rem;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		padding: 0.65rem 0.7rem;
		font-size: 0.76rem;
		line-height: 1.5;
		resize: vertical;
	}
	input {
		width: 100%;
		border: 1px solid var(--color-border-strong);
		border-radius: 0.55rem;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		padding: 0.65rem 0.7rem;
		font-size: 0.76rem;
		line-height: 1.5;
	}
	.reference-card {
		padding: 0.75rem;
		background: var(--color-surface-bg);
		border: 1px solid var(--color-border-strong);
		border-radius: 0.65rem;
	}
	.reference-title {
		display: flex;
		gap: 0.65rem;
		align-items: center;
	}
	.reference-title strong,
	.reference-title small {
		display: block;
	}
	.reference-title strong {
		font-size: 0.73rem;
	}
	.reference-title small {
		color: var(--color-text-faint);
		font-size: 0.62rem;
		margin-top: 0.15rem;
	}
	.file-type {
		display: grid;
		place-items: center;
		min-width: 2.6rem;
		height: 2rem;
		border-radius: 0.4rem;
		background: var(--color-surface-overlay);
		color: var(--color-brand-accent);
		font-size: 0.55rem;
		text-transform: uppercase;
		font-weight: 900;
	}
	.reference-meta {
		display: flex;
		gap: 0.4rem;
		margin: 0.65rem 0;
	}
	.reference-meta span {
		padding: 0.18rem 0.35rem;
		background: var(--color-surface-card);
		color: var(--color-text-muted);
		border-radius: 0.25rem;
		font-size: 0.55rem;
		text-transform: uppercase;
	}
	.check-row {
		display: flex;
		gap: 0.55rem;
		align-items: flex-start;
		cursor: pointer;
	}
	.check-row input {
		width: 1rem;
		height: 1rem;
		accent-color: var(--color-accent-signal);
		flex: none;
		margin-top: 0.08rem;
	}
	.check-row strong,
	.check-row small {
		display: block;
	}
	.check-row strong {
		font-size: 0.65rem;
	}
	.check-row small {
		color: var(--color-text-muted);
		font-size: 0.57rem;
		line-height: 1.4;
		margin-top: 0.12rem;
	}
	input:focus,
	select:focus {
		border-color: var(--color-accent-signal);
		outline: 2px solid rgba(201, 255, 74, 0.12);
	}
</style>
