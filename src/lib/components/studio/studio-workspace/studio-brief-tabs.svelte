<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	type Section = 'brief' | 'direction' | 'references' | 'finishing' | 'compilation';

	interface Props {
		section: Section;
		referenceCount: number;
		overlayCount: number;
	}

	let { section = $bindable('brief'), referenceCount, overlayCount }: Props = $props();
</script>

<div class="tabs" role="tablist" aria-label="Brief sections">
	<button
		class:active={section === 'brief'}
		onclick={() => (section = 'brief')}
		role="tab"
		aria-selected={section === 'brief'}>Brief</button
	>
	<button
		class:active={section === 'direction'}
		onclick={() => (section = 'direction')}
		role="tab"
		aria-selected={section === 'direction'}>Prompt</button
	>
	<button
		class:active={section === 'references'}
		onclick={() => (section = 'references')}
		role="tab"
		aria-selected={section === 'references'}>Rights <span>{referenceCount}</span></button
	>
	<button
		class:active={section === 'finishing'}
		onclick={() => (section = 'finishing')}
		role="tab"
		aria-selected={section === 'finishing'}>Finish <span>{overlayCount}</span></button
	>
	<button
		class:active={section === 'compilation'}
		onclick={() => (section = 'compilation')}
		role="tab"
		aria-selected={section === 'compilation'}>Compilation</button
	>
</div>

<style>
	.tabs {
		display: grid;
		grid-template-columns: repeat(5, 1fr);
		border-bottom: 1px solid var(--color-surface-overlay);
		margin-bottom: 1rem;
	}
	.tabs button {
		border: 0;
		border-bottom: 2px solid transparent;
		background: transparent;
		color: var(--color-text-muted);
		padding: 0.65rem 0.2rem;
		cursor: pointer;
		font-size: 0.7rem;
		font-weight: 700;
	}
	.tabs button.active {
		color: var(--color-text-primary);
		border-color: var(--color-accent-signal);
	}
	.tabs span {
		margin-left: 0.2rem;
		color: var(--color-accent-signal);
	}
	button:focus-visible {
		outline: 3px solid var(--color-accent-signal);
		outline-offset: 3px;
	}
</style>
