<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type { StudioProposalField } from '$lib/collaboration';
	import type { StudioDraft } from '$lib/local';

	type CreativeField = Exclude<StudioProposalField, 'references'>;

	interface Props {
		draft: StudioDraft;
		prompt: string;
		promptWordCount: number;
		setCollaborativeField: (field: CreativeField, value: string) => void;
		setDuration: (seconds: number) => void;
		applyThirtySecondScaffold: () => void;
		enableAdvancedPrompt: () => void;
		disableAdvancedPrompt: () => void;
	}

	let {
		draft,
		prompt,
		promptWordCount,
		setCollaborativeField,
		setDuration,
		applyThirtySecondScaffold,
		enableAdvancedPrompt,
		disableAdvancedPrompt
	}: Props = $props();
</script>

<details class="direction-drawer">
	<summary
		><span
			><strong>Direct the details</strong><small
				>Camera, sound, timing, continuity, and exact prompt</small
			></span
		><span>Optional</span></summary
	>
	<div class="drawer-fields">
		<label
			>Project name<input
				value={draft.projectName}
				oninput={(event) => setCollaborativeField('projectName', event.currentTarget.value)}
			/></label
		>
		<label
			>Purpose<textarea
				rows="2"
				value={draft.purpose}
				oninput={(event) => setCollaborativeField('purpose', event.currentTarget.value)}
			></textarea></label
		>
		<label
			>Creative brief<textarea
				rows="3"
				value={draft.brief}
				oninput={(event) => setCollaborativeField('brief', event.currentTarget.value)}
			></textarea></label
		>
		{#if draft.projectKind === 'micro_drama'}
			<label
				>Episode continuity<textarea
					rows="4"
					value={draft.continuityNotes ?? ''}
					oninput={(event) => setCollaborativeField('continuityNotes', event.currentTarget.value)}
					placeholder="Character identity, wardrobe, location, props, voices, and the prior end state."
				></textarea></label
			>
		{/if}
		<div class="two-fields">
			<label
				>Setting & style<textarea
					rows="3"
					value={draft.settingStyle ?? ''}
					oninput={(event) => setCollaborativeField('settingStyle', event.currentTarget.value)}
				></textarea></label
			>
			<label
				>Camera & cuts<textarea
					rows="3"
					value={draft.cameraDirection ?? ''}
					oninput={(event) => setCollaborativeField('cameraDirection', event.currentTarget.value)}
				></textarea></label
			>
		</div>
		<label
			>Sound & dialogue<textarea
				rows="3"
				value={draft.audioDirection ?? ''}
				oninput={(event) => setCollaborativeField('audioDirection', event.currentTarget.value)}
			></textarea></label
		>
		<label
			>Stage plan<textarea
				rows="4"
				aria-label="Stage plan"
				value={draft.timingBeats}
				oninput={(event) => setCollaborativeField('storyboard', event.currentTarget.value)}
			></textarea></label
		>
		<button class="quiet-button" type="button" onclick={applyThirtySecondScaffold}
			>Build a 30s arc</button
		>
		<label
			>Keep consistent & exclude<textarea
				rows="3"
				value={draft.negativeConstraints}
				oninput={(event) => setCollaborativeField('negativeConstraints', event.currentTarget.value)}
			></textarea></label
		>
		{#if draft.projectKind !== 'micro_drama'}
			<fieldset class="duration-field">
				<legend>Duration</legend>{#each [8, 12, 15, 20, 30] as seconds (seconds)}<button
						type="button"
						class:active={draft.durationSeconds === seconds}
						onclick={() => setDuration(seconds)}>{seconds}s</button
					>{/each}<span
					>{draft.durationSeconds === 30
						? 'Maximum Seedance 2.5 length.'
						: `${draft.durationSeconds} seconds selected.`}</span
				>
			</fieldset>
		{:else}<p class="locked-duration">
				Micro-drama clips are fixed at the maximum 30 seconds.
			</p>{/if}

		{#if !draft.advancedPromptEnabled}
			<button class="quiet-button" type="button" onclick={enableAdvancedPrompt}
				>Edit exact Seedance prompt</button
			>
		{:else}
			<label
				>Exact Seedance prompt<textarea
					rows="12"
					value={draft.advancedPromptOverride ?? ''}
					oninput={(event) =>
						setCollaborativeField('advancedPromptOverride', event.currentTarget.value)}
				></textarea></label
			>
			<button class="quiet-button" type="button" onclick={disableAdvancedPrompt}
				>Return to guided prompt</button
			>
		{/if}
		<details class="exact-prompt">
			<summary
				><span
					><strong>Exact request</strong><small>Seedance 2.5 · {draft.durationSeconds}s</small
					></span
				><span>{promptWordCount} words</span></summary
			>
			<div class="prompt-scroll">
				<pre>{prompt}</pre>
			</div>
		</details>
	</div>
</details>

<style>
	.direction-drawer {
		margin-top: 1rem;
		border: 1px solid var(--color-surface-raised);
		border-radius: 12px;
		background: var(--color-surface-sunken);
	}
	.direction-drawer > summary {
		display: flex;
		align-items: center;
		justify-content: space-between;
		min-height: 64px;
		padding: 0.75rem 0.9rem;
		cursor: pointer;
		list-style: none;
	}
	.direction-drawer summary span:first-child {
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
	}
	.direction-drawer summary > span:last-child {
		color: var(--color-text-muted);
		font-size: 0.82rem;
	}
	.drawer-fields {
		display: flex;
		flex-direction: column;
		gap: 1rem;
		padding: 0 0.9rem 1rem;
	}
	.drawer-fields label {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		color: var(--color-text-muted);
		font-size: 0.875rem;
		font-weight: 700;
	}
	.two-fields {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.8rem;
	}
	.duration-field {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		flex-wrap: wrap;
		border: 0;
		padding: 0;
	}
	.duration-field legend {
		width: 100%;
		margin-bottom: 0.35rem;
		font-size: 0.875rem;
		font-weight: 700;
	}
	.duration-field button {
		min-width: 56px;
		min-height: 44px;
		border: 1px solid var(--color-border-strong);
		border-radius: 9px;
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		font-size: 0.9rem;
	}
	.duration-field button.active {
		border-color: var(--color-accent-signal);
		color: var(--color-accent-signal);
	}
	.duration-field span,
	.locked-duration {
		color: var(--color-text-muted);
		font-size: 0.875rem;
	}
	.quiet-button {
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
	.direction-drawer small {
		color: var(--color-text-muted);
		font-size: 0.875rem;
		line-height: 1.5;
	}
	.direction-drawer input,
	.direction-drawer textarea {
		width: 100%;
		min-height: 44px;
		border: 1px solid var(--color-border-strong);
		border-radius: 10px;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		padding: 0.75rem;
		font-size: 1rem;
		line-height: 1.5;
	}
	.direction-drawer textarea {
		resize: vertical;
	}
	.direction-drawer input:hover,
	.direction-drawer textarea:hover {
		border-color: var(--color-border-strong);
	}
	.direction-drawer input:focus,
	.direction-drawer textarea:focus {
		border-color: var(--color-accent-signal);
		outline: 2px solid rgba(201, 255, 74, 0.12);
	}
	.direction-drawer input:focus-visible,
	.direction-drawer textarea:focus-visible,
	.direction-drawer button:focus-visible,
	.direction-drawer summary:focus-visible {
		outline: 3px solid var(--color-accent-signal);
		outline-offset: 3px;
	}
	.exact-prompt {
		border: 1px solid var(--color-surface-raised);
		border-radius: 0.6rem;
		background: var(--color-surface-bg);
		overflow: hidden;
	}
	.exact-prompt summary {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.7rem;
		padding: 0.65rem 0.72rem;
		cursor: pointer;
		list-style: none;
	}
	.exact-prompt summary span:first-child {
		display: flex;
		flex-direction: column;
		gap: 0.08rem;
	}
	.exact-prompt summary strong {
		font-size: 0.67rem;
	}
	.exact-prompt summary small {
		color: var(--color-text-muted);
		font-size: 0.54rem;
	}
	.exact-prompt summary > span:last-child {
		color: var(--color-status-ok);
		font-size: 0.56rem;
		font-weight: 800;
	}
	.exact-prompt pre {
		margin: 0;
		padding: 0.75rem;
		overflow: visible;
		border-top: 1px solid var(--color-border-subtle);
		white-space: pre-wrap;
		color: var(--color-text-secondary);
		font:
			0.58rem/1.55 ui-monospace,
			SFMono-Regular,
			Menlo,
			monospace;
	}
	.prompt-scroll {
		max-width: 100%;
	}
	@media (max-width: 680px) {
		.two-fields {
			grid-template-columns: 1fr;
		}
	}
</style>
