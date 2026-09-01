<script lang="ts">
	import type { Snippet } from 'svelte';
	interface Props {
		title: string;
		subtitle?: string;
		class?: string;
		children?: Snippet;
	}
	const { title, subtitle, class: className = '', children }: Props = $props();
</script>

<div class="mb-6 flex items-start justify-between gap-4 {className}">
	<div class="flex-1">
		<h1 class="text-2xl font-bold text-white">{title}</h1>
		{#if subtitle}<p class="mt-1 text-sm font-medium text-zinc-400">{subtitle}</p>{/if}
	</div>
	{#if children}<div class="flex items-center gap-3">{@render children()}</div>{/if}
</div>
