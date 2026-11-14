<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import {
		referenceRightsAreComplete,
		type StudioReference,
		type StudioReferenceUse
	} from '$lib/local';

	interface Props {
		references: StudioReference[];
		referenceUse: StudioReferenceUse;
		uploadBusy: boolean;
		uploadReference: (event: Event) => void;
		setReferenceUse: (referenceId: string, use: StudioReferenceUse) => void;
		setReferenceOwnership: (
			referenceId: string,
			ownership: 'owned' | 'licensed' | 'pending'
		) => void;
		setReferenceClearance: (referenceId: string, checked: boolean) => void;
		removeReference: (referenceId: string) => void;
	}

	let {
		references,
		referenceUse = $bindable('character'),
		uploadBusy,
		uploadReference,
		setReferenceUse,
		setReferenceOwnership,
		setReferenceClearance,
		removeReference
	}: Props = $props();
</script>

<section class="reference-tray" aria-labelledby="references-title">
	<div class="section-heading">
		<div>
			<h2 id="references-title">Characters & artwork</h2>
			<p>Add a character, logo, location, style, or prop.</p>
		</div>
		<span>{references.length}/30</span>
	</div>
	<div class="upload-row">
		<label>
			<span>Use as</span>
			<select bind:value={referenceUse} aria-label="Reference purpose">
				<option value="character">Character</option>
				<option value="logo">Logo</option>
				<option value="location">Location</option>
				<option value="style">Style</option>
				<option value="prop">Prop</option>
				<option value="other">Other</option>
			</select>
		</label>
		<label class="upload-button">
			<input
				type="file"
				accept="image/png,image/jpeg,.png,.jpg,.jpeg"
				onchange={uploadReference}
				disabled={uploadBusy || references.length >= 30}
			/>
			<span>{uploadBusy ? 'Uploading…' : 'Add PNG or JPEG'}</span>
		</label>
	</div>
	{#if references.length > 0}
		<div class="reference-grid">
			{#each references as reference (reference.id)}
				<article class="reference-tile">
					{#if reference.previewUrl}<img src={reference.previewUrl} alt="" />{:else}<div
							class="reference-placeholder"
						>
							{reference.kind}
						</div>{/if}
					<div>
						<strong>{reference.name}</strong>
						{#if reference.kind === 'image'}
							<label class="reference-role">
								<span>Use as</span>
								<select
									aria-label={`Use ${reference.name} as`}
									value={reference.use ?? 'other'}
									onchange={(event) =>
										setReferenceUse(reference.id, event.currentTarget.value as StudioReferenceUse)}
								>
									<option value="character">Character</option>
									<option value="logo">Logo</option>
									<option value="location">Location</option>
									<option value="style">Style</option>
									<option value="prop">Prop</option>
									<option value="other">Other</option>
								</select>
							</label>
						{:else}
							<span>{reference.kind}</span>
						{/if}
					</div>
					<details>
						<summary
							>{referenceRightsAreComplete(reference)
								? 'Rights cleared'
								: 'Confirm rights'}</summary
						>
						<label class="rights-basis">
							<span>Rights basis</span>
							<select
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
							</select>
						</label>
						<label class="rights-check">
							<input
								type="checkbox"
								checked={referenceRightsAreComplete(reference)}
								disabled={reference.rights.ownership === 'pending'}
								onchange={(event) =>
									setReferenceClearance(reference.id, event.currentTarget.checked)}
							/>
							<span
								>{reference.rights.ownership === 'licensed'
									? 'I confirm our license covers worldwide use and provider processing.'
									: 'I confirm we may use this owned image worldwide and send it to the provider.'}</span
							>
						</label>
						<button type="button" onclick={() => removeReference(reference.id)}>Remove</button>
					</details>
				</article>
			{/each}
		</div>
	{/if}
</section>

<style>
	.reference-tray {
		margin-top: 1.5rem;
		padding-top: 1.3rem;
		border-top: 1px solid var(--color-border-subtle);
	}
	.section-heading {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
	}
	.section-heading h2,
	.section-heading p {
		margin: 0;
	}
	.section-heading h2 {
		font-size: 1.05rem;
	}
	.section-heading > span {
		color: var(--color-accent-signal);
		font-size: 0.95rem;
	}
	.section-heading p {
		color: var(--color-text-muted);
		font-size: 0.875rem;
		line-height: 1.5;
	}
	.upload-row {
		display: grid;
		grid-template-columns: minmax(150px, 0.35fr) 1fr;
		gap: 0.65rem;
		margin-top: 0.8rem;
	}
	.upload-row > label:first-child {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		color: var(--color-text-muted);
		font-size: 0.875rem;
		font-weight: 700;
	}
	input,
	select {
		width: 100%;
		min-height: 44px;
		border: 1px solid var(--color-border-strong);
		border-radius: 10px;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		padding: 0.75rem;
		font-size: 1rem;
		line-height: 1.5;
		resize: vertical;
	}
	.upload-button {
		position: relative;
		display: grid;
		place-items: end stretch;
		cursor: pointer;
	}
	.upload-button input {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		opacity: 0;
	}
	.upload-button span {
		display: grid;
		place-items: center;
		min-height: 48px;
		border: 1px dashed var(--color-border-strong);
		border-radius: 10px;
		color: var(--color-text-primary);
		font-size: 0.95rem;
		font-weight: 750;
	}
	.upload-button:focus-within span {
		outline: 3px solid var(--color-accent-signal);
		outline-offset: 3px;
	}
	.reference-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
		gap: 0.7rem;
		margin-top: 0.9rem;
	}
	.reference-tile {
		overflow: hidden;
		border: 1px solid var(--color-surface-raised);
		border-radius: 12px;
		background: var(--color-surface-sunken);
	}
	.reference-tile > img,
	.reference-placeholder {
		width: 100%;
		aspect-ratio: 16/10;
		object-fit: cover;
		background: var(--color-surface-raised);
	}
	.reference-placeholder {
		display: grid;
		place-items: center;
		color: var(--color-brand-accent);
		text-transform: uppercase;
	}
	.reference-tile > div:not(.reference-placeholder) {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		padding: 0.65rem;
	}
	.reference-tile strong {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.9rem;
	}
	.reference-tile span {
		color: var(--color-text-muted);
		font-size: 0.82rem;
		text-transform: capitalize;
	}
	.reference-role {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		align-items: center;
		gap: 0.5rem;
		margin-top: 0.35rem;
	}
	.reference-role select {
		min-height: 44px;
		padding-block: 0.45rem;
		font-size: 0.875rem;
	}
	.rights-basis {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		margin-bottom: 0.75rem;
		font-size: 0.875rem;
		font-weight: 700;
	}
	.reference-tile details {
		border-top: 1px solid var(--color-border-subtle);
		padding: 0.65rem;
	}
	.reference-tile summary {
		min-height: 44px;
		cursor: pointer;
		font-size: 0.875rem;
		font-weight: 700;
	}
	.reference-tile details button {
		min-height: 44px;
		border: 1px solid var(--color-border-strong);
		border-radius: 10px;
		background: var(--color-surface-card);
		color: var(--color-text-primary);
		padding: 0.65rem 0.9rem;
		font-size: 0.875rem;
		font-weight: 700;
		cursor: pointer;
	}
	.rights-check {
		display: flex !important;
		flex-direction: row !important;
		align-items: flex-start;
		gap: 0.7rem !important;
	}
	.rights-check input {
		width: 22px;
		height: 22px;
		min-height: 22px;
		flex: none;
		accent-color: var(--color-accent-signal);
	}
	input:focus,
	select:focus {
		border-color: var(--color-accent-signal);
		outline: 2px solid rgba(201, 255, 74, 0.12);
	}
	input:focus-visible,
	select:focus-visible,
	summary:focus-visible,
	button:focus-visible {
		outline: 3px solid var(--color-accent-signal);
		outline-offset: 3px;
	}
	@media (max-width: 680px) {
		.upload-row {
			grid-template-columns: 1fr;
		}
	}
</style>
