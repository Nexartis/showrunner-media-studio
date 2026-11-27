<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	interface Props {
		label?: string;
		aspectHint?: string;
		safeArea?: 'none' | 'action' | 'title';
	}

	let { label, aspectHint = '16 / 9', safeArea = 'none' }: Props = $props();

	function normalizeAspect(value: string): string {
		const match = value.trim().match(/^(\d+(?:\.\d+)?)\s*[/:x]\s*(\d+(?:\.\d+)?)$/i);
		return match ? `${match[1]} / ${match[2]}` : '16 / 9';
	}

	const aspect = $derived(normalizeAspect(aspectHint));
</script>

<figure class="monitor-frame">
	{#if label}
		<figcaption class="monitor-frame-label">{label}</figcaption>
	{/if}

	<div class="monitor-frame-screen" style="--monitor-aspect: {aspect};">
		<div class="monitor-frame-content">
			<!-- svelte-ignore slot_element_deprecated -->
			<slot />
		</div>

		<div class="monitor-frame-vignette" aria-hidden="true"></div>

		{#if safeArea !== 'none'}
			<div class="safe-area-action" title="Action Safe (90%)" aria-hidden="true"></div>
		{/if}

		{#if safeArea === 'title'}
			<div class="safe-area-title" title="Title Safe (80%)" aria-hidden="true"></div>
		{/if}
	</div>
</figure>

<style>
	.monitor-frame {
		display: flex;
		flex-direction: column;
		gap: 6px;
		width: 100%;
		min-width: 0;
		margin: 0;
	}

	.monitor-frame-label {
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		letter-spacing: 0.06em;
		text-transform: uppercase;
	}

	.monitor-frame-screen {
		position: relative;
		width: 100%;
		aspect-ratio: var(--monitor-aspect, 16 / 9);
		overflow: hidden;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-sunken);
		box-shadow: var(--shadow-md);
	}

	.monitor-frame-content {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.monitor-frame-vignette {
		position: absolute;
		inset: auto 0 0;
		height: 45%;
		background: linear-gradient(to top, var(--color-surface-scrim) 0%, transparent 100%);
		pointer-events: none;
		z-index: 3;
	}

	.safe-area-action {
		position: absolute;
		inset: 5%;
		border: 1px dashed var(--color-border-strong);
		pointer-events: none;
		z-index: 8;
	}

	.safe-area-title {
		position: absolute;
		inset: 10%;
		border: 1px solid var(--color-text-faint);
		pointer-events: none;
		z-index: 8;
	}
</style>
