<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type { StudioProposalField } from '$lib/collaboration';
	import type { StudioDraft } from '$lib/local';
	import type { PromptQualityAnalysis } from '../prompt-composer';

	type CreativeField = Exclude<StudioProposalField, 'references'>;
	type DirectField = 'settingStyle' | 'cameraDirection' | 'audioDirection' | 'negativeConstraints';

	interface Props {
		draft: StudioDraft;
		prompt: string;
		promptWordCount: number;
		analysis: PromptQualityAnalysis;
		conflicts: readonly string[];
		setCollaborativeField: (field: CreativeField, value: string) => void;
		setDraftField: (field: DirectField, value: string) => void;
		applyThirtySecondScaffold: () => void;
		enableAdvancedPrompt: () => void;
		disableAdvancedPrompt: () => void;
		acknowledgeConflicts: () => void;
	}

	let {
		draft,
		prompt,
		promptWordCount,
		analysis,
		conflicts,
		setCollaborativeField,
		setDraftField,
		applyThirtySecondScaffold,
		enableAdvancedPrompt,
		disableAdvancedPrompt,
		acknowledgeConflicts
	}: Props = $props();
</script>

<div class="director-shell" role="tabpanel">
	<div class="director-intro">
		<div>
			<span class="eyebrow accent">SEEDANCE 2.5 DIRECTOR</span>
			<strong>Direct the shot, not a bag of keywords.</strong>
			<p>
				Start with one visible event. Add only the scene, camera, sound, and continuity decisions
				that change the result.
			</p>
		</div>
		<div class="capability-pills" aria-label="Seedance 2.5 capabilities">
			<span>8–30s bumper</span><span>Native audio</span><span>Approximate timing</span>
		</div>
	</div>

	<div class="prompt-meter" aria-label="Prompt readiness">
		<div>
			<strong>{analysis.completionPercent}% directed</strong>
			<span
				>{analysis.ready
					? 'Ready to review as one exact provider prompt'
					: 'Complete the highlighted direction before generation'}</span
			>
		</div>
		<div class="meter-track" aria-hidden="true">
			<span style={`width: ${analysis.completionPercent}%`}></span>
		</div>
	</div>

	{#if !draft.advancedPromptEnabled}
		<div class="prompt-fields">
			<label class="prompt-field primary-field">
				<span><b>1</b> Subject + visible action <em>Required</em></span>
				<textarea
					rows="4"
					value={draft.prompt}
					oninput={(event) => setCollaborativeField('prompt', event.currentTarget.value)}
				></textarea>
				<small>Who or what changes on screen, and what is the observable end state?</small>
			</label>

			<div class="prompt-field-grid">
				<label class="prompt-field">
					<span><b>2</b> Setting + visual style</span>
					<textarea
						rows="3"
						value={draft.settingStyle ?? ''}
						oninput={(event) => setDraftField('settingStyle', event.currentTarget.value)}
					></textarea>
					<small>Environment, light, color, material, and only useful style choices.</small>
				</label>
				<label class="prompt-field">
					<span><b>3</b> Camera + cuts</span>
					<textarea
						rows="3"
						value={draft.cameraDirection ?? ''}
						oninput={(event) => setDraftField('cameraDirection', event.currentTarget.value)}
					></textarea>
					<small>Shot size, movement, transition, and final framing.</small>
				</label>
			</div>

			<label class="prompt-field">
				<span><b>4</b> Sound + dialogue</span>
				<textarea
					rows="3"
					value={draft.audioDirection ?? ''}
					oninput={(event) => setDraftField('audioDirection', event.currentTarget.value)}
				></textarea>
				<small>
					Use (music), &lt;sound or ambience&gt;, and {'{dialogue}'} only when the distinction matters.
				</small>
			</label>

			<label class="prompt-field stage-field">
				<span
					><b>5</b> Stage plan
					{#if draft.durationSeconds > 12}<em>Required above 12s</em>{/if}</span
				>
				<textarea
					rows="4"
					value={draft.timingBeats}
					oninput={(event) => setCollaborativeField('storyboard', event.currentTarget.value)}
				></textarea>
				<div class="stage-helper">
					<small>
						Use consecutive ranges such as 0–8s. Give each stage one change and one visible end
						state; timing guides pacing rather than exact frames.
					</small>
					<button type="button" onclick={applyThirtySecondScaffold}>Build a 30s arc</button>
				</div>
			</label>

			<label class="prompt-field">
				<span><b>6</b> Keep consistent + exclude</span>
				<textarea
					rows="3"
					value={draft.negativeConstraints}
					oninput={(event) => setDraftField('negativeConstraints', event.currentTarget.value)}
				></textarea>
				<small>
					Lock identity, count, palette, prop ownership, screen direction, and anything that must
					not appear.
				</small>
			</label>
		</div>
	{:else}
		<div class="advanced-editor">
			<div>
				<span class="eyebrow">ADVANCED EXACT PROMPT</span>
				<strong>This text goes to Seedance without another rewrite.</strong>
			</div>
			<textarea
				rows="16"
				value={draft.advancedPromptOverride ?? ''}
				oninput={(event) =>
					setCollaborativeField('advancedPromptOverride', event.currentTarget.value)}></textarea>
			<button type="button" onclick={disableAdvancedPrompt}>Return to guided builder</button>
		</div>
	{/if}

	<div class="prompt-checklist" aria-label="Prompt quality checklist">
		{#each analysis.checklist as item (item.id)}
			<div class:complete={item.status === 'complete'} class:invalid={item.status === 'invalid'}>
				<span aria-hidden="true">{item.status === 'complete' ? '✓' : '·'}</span>
				<strong>{item.label}</strong>
			</div>
		{/each}
	</div>

	{#if analysis.issues.length > 0}
		<div class="prompt-issues" role="alert" aria-label="Prompt directions to correct">
			{#each analysis.issues as issue (`${issue.code}-${issue.stageIndex ?? 'all'}-${issue.message}`)}
				<span>{issue.message}</span>
			{/each}
		</div>
	{/if}

	<details class="exact-prompt">
		<summary>
			<span
				><strong>Exact Seedance request</strong><small>Review before approving spend</small></span
			>
			<span class:warning={promptWordCount > 1000}>{promptWordCount} words</span>
		</summary>
		<div class="prompt-scroll">
			<pre>{prompt}</pre>
		</div>
		<p>
			Output settings stay in the controls below; the prompt carries only creative direction. Aim
			below 1,000 English words.
		</p>
	</details>

	{#if !draft.advancedPromptEnabled}
		<button class="advanced-toggle" type="button" onclick={enableAdvancedPrompt}
			>Edit exact prompt instead</button
		>
	{/if}

	{#if conflicts.length > 0}
		<div class="conflict-cue" role="alert">
			<div>
				<strong>Merged wording needs a quick review</strong>
				<span
					>Offline and shared edits met in {conflicts.join(' and ')}. The merged proposal is saved;
					no production decision changed.</span
				>
			</div>
			<button type="button" onclick={acknowledgeConflicts}>Review complete</button>
		</div>
	{/if}
</div>

<style>
	.director-shell {
		display: flex;
		flex-direction: column;
		gap: 0.8rem;
	}
	.eyebrow {
		color: var(--color-text-muted);
		font-size: 0.6rem;
		font-weight: 800;
		letter-spacing: 0.16em;
	}
	.eyebrow.accent {
		color: var(--color-accent-signal);
	}
	.director-intro {
		display: flex;
		justify-content: space-between;
		gap: 1rem;
		padding: 0.9rem;
		border: 1px solid rgba(181, 141, 255, 0.24);
		border-radius: 0.7rem;
		background: linear-gradient(135deg, rgba(108, 54, 181, 0.16), rgba(201, 255, 74, 0.035));
	}
	.director-intro > div:first-child {
		display: flex;
		flex-direction: column;
		gap: 0.28rem;
	}
	.director-intro strong {
		font-size: 0.9rem;
	}
	.director-intro p {
		max-width: 42rem;
		margin: 0;
		color: var(--color-text-muted);
		font-size: 0.67rem;
		line-height: 1.5;
	}
	.capability-pills {
		display: flex;
		align-items: flex-start;
		justify-content: flex-end;
		gap: 0.35rem;
		flex-wrap: wrap;
	}
	.capability-pills span {
		white-space: nowrap;
		padding: 0.28rem 0.42rem;
		border: 1px solid var(--color-border-strong);
		border-radius: 999px;
		color: var(--color-text-secondary);
		background: rgba(8, 8, 10, 0.42);
		font-size: 0.55rem;
		font-weight: 750;
	}
	.prompt-meter {
		display: grid;
		grid-template-columns: auto minmax(120px, 0.7fr);
		align-items: center;
		gap: 0.85rem;
		padding: 0.65rem 0.75rem;
		border: 1px solid var(--color-border-strong);
		border-radius: 0.6rem;
		background: var(--color-surface-bg);
	}
	.prompt-meter > div:first-child {
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
	}
	.prompt-meter strong {
		font-size: 0.7rem;
	}
	.prompt-meter span {
		color: var(--color-text-muted);
		font-size: 0.56rem;
	}
	.meter-track {
		height: 0.38rem;
		overflow: hidden;
		border-radius: 999px;
		background: var(--color-surface-card);
	}
	.meter-track span {
		display: block;
		height: 100%;
		min-width: 0.2rem;
		border-radius: inherit;
		background: linear-gradient(90deg, var(--color-brand-primary), var(--color-accent-signal));
		transition: width 180ms ease;
	}
	.prompt-fields {
		display: flex;
		flex-direction: column;
		gap: 0.68rem;
	}
	.prompt-field-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.68rem;
	}
	.prompt-field {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		padding: 0.7rem;
		border: 1px solid var(--color-border-strong);
		border-radius: 0.65rem;
		background: rgba(11, 11, 14, 0.76);
		color: var(--color-text-muted);
		font-size: 0.65rem;
		font-weight: 700;
	}
	.prompt-field.primary-field {
		border-color: rgba(201, 255, 74, 0.22);
	}
	.prompt-field > span {
		display: flex;
		align-items: center;
		gap: 0.4rem;
	}
	.prompt-field b {
		display: grid;
		place-items: center;
		width: 1.3rem;
		height: 1.3rem;
		border-radius: 50%;
		background: rgba(201, 255, 74, 0.08);
		color: var(--color-accent-signal);
		font-size: 0.56rem;
	}
	.prompt-field em {
		margin-left: auto;
		color: var(--color-accent-signal);
		font-size: 0.5rem;
		font-style: normal;
		text-transform: uppercase;
		letter-spacing: 0.08em;
	}
	.prompt-field small,
	.stage-helper small {
		color: var(--color-text-muted);
		font-size: 0.56rem;
		font-weight: 500;
		line-height: 1.45;
	}
	.stage-helper {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
	}
	.stage-helper button,
	.advanced-toggle,
	.advanced-editor button {
		border: 1px solid var(--color-border-strong);
		border-radius: 0.4rem;
		background: var(--color-surface-card);
		color: var(--color-brand-accent);
		padding: 0.4rem 0.55rem;
		font-size: 0.57rem;
		font-weight: 750;
		cursor: pointer;
	}
	.stage-helper button {
		white-space: nowrap;
		border-color: rgba(201, 255, 74, 0.28);
		color: var(--color-accent-signal);
	}
	.prompt-checklist {
		display: flex;
		gap: 0.35rem;
		flex-wrap: wrap;
	}
	.prompt-checklist div {
		display: flex;
		align-items: center;
		gap: 0.25rem;
		padding: 0.28rem 0.38rem;
		border: 1px solid var(--color-surface-raised);
		border-radius: 999px;
		color: var(--color-text-muted);
		font-size: 0.52rem;
	}
	.prompt-checklist div.complete {
		border-color: rgba(85, 217, 144, 0.28);
		color: var(--color-status-ok);
	}
	.prompt-checklist div.invalid {
		border-color: rgba(255, 95, 116, 0.35);
		color: var(--color-status-danger);
	}
	.prompt-issues {
		display: flex;
		flex-direction: column;
		gap: 0.28rem;
		padding: 0.62rem 0.7rem;
		border: 1px solid rgba(255, 95, 116, 0.35);
		border-radius: 0.55rem;
		background: rgba(255, 95, 116, 0.07);
		color: var(--color-status-danger);
		font-size: 0.57rem;
		line-height: 1.45;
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
	.exact-prompt summary > span.warning {
		color: var(--color-status-warn);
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
	.exact-prompt p {
		margin: 0;
		padding: 0 0.75rem 0.7rem;
		color: var(--color-text-faint);
		font-size: 0.54rem;
		line-height: 1.45;
	}
	.prompt-scroll {
		max-width: 100%;
	}
	.advanced-toggle {
		align-self: flex-start;
	}
	.advanced-editor {
		display: flex;
		flex-direction: column;
		gap: 0.65rem;
		padding: 0.8rem;
		border: 1px solid rgba(181, 141, 255, 0.28);
		border-radius: 0.65rem;
		background: rgba(87, 42, 139, 0.08);
	}
	.advanced-editor > div {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
	}
	.advanced-editor strong {
		font-size: 0.7rem;
	}
	.advanced-editor button {
		align-self: flex-start;
	}
	.conflict-cue {
		display: flex;
		align-items: center;
		gap: 0.7rem;
		padding: 0.7rem;
		border: 1px solid rgba(244, 201, 93, 0.4);
		border-radius: 0.55rem;
		background: rgba(244, 201, 93, 0.08);
	}
	.conflict-cue div {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
	}
	.conflict-cue strong {
		color: var(--color-status-warn);
		font-size: 0.68rem;
	}
	.conflict-cue span {
		color: var(--color-text-muted);
		font-size: 0.6rem;
		line-height: 1.45;
	}
	.conflict-cue button {
		margin-left: auto;
		border: 1px solid var(--color-border-strong);
		border-radius: 0.4rem;
		background: transparent;
		color: var(--color-text-secondary);
		padding: 0.42rem 0.6rem;
		font: inherit;
		font-weight: 750;
		cursor: pointer;
		white-space: nowrap;
	}
	.conflict-cue button:focus-visible {
		outline: 2px solid var(--color-accent-signal);
		outline-offset: 2px;
	}
	textarea {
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
	textarea:hover {
		border-color: var(--color-border-strong);
	}
	textarea:focus {
		border-color: var(--color-accent-signal);
		outline: 2px solid rgba(201, 255, 74, 0.12);
	}
	@media (max-width: 780px) {
		.director-intro {
			align-items: flex-start;
			flex-direction: column;
		}
		.prompt-field-grid,
		.prompt-meter {
			grid-template-columns: 1fr;
		}
		.conflict-cue {
			align-items: flex-start;
			flex-direction: column;
		}
		.conflict-cue button {
			margin-left: 0;
		}
	}
</style>
