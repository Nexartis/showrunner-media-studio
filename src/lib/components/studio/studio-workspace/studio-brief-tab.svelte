<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	interface Props {
		projectName: string;
		purpose: string;
		brief: string;
	}

	let {
		projectName = $bindable(''),
		purpose = $bindable(''),
		brief = $bindable('')
	}: Props = $props();
</script>

<div class="form-stack" role="tabpanel">
	<label>Project name<input bind:value={projectName} /></label>
	<label>Bumper purpose<textarea rows="3" bind:value={purpose}></textarea></label>
	<label
		>Creative brief<textarea rows="5" bind:value={brief}></textarea><small
			>What must the audience feel and recognize?</small
		></label
	>
</div>

<style>
	.form-stack {
		display: flex;
		flex-direction: column;
		gap: 0.85rem;
	}
	.form-stack label {
		display: flex;
		flex-direction: column;
		gap: 0.38rem;
		color: var(--color-text-muted);
		font-size: 0.66rem;
		font-weight: 750;
		letter-spacing: 0.03em;
	}
	.form-stack small {
		color: var(--color-text-faint);
		font-weight: 500;
	}
	input,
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
	input:focus,
	textarea:focus {
		border-color: var(--color-accent-signal);
		outline: 2px solid rgba(201, 255, 74, 0.12);
	}
</style>
