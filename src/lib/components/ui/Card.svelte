<script lang="ts">
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';
	interface Props extends HTMLAttributes<HTMLDivElement> {
		variant?: 'default' | 'interactive' | 'elevated';
		padding?: 'none' | 'sm' | 'md' | 'lg';
		children: Snippet;
	}
	const {
		variant = 'default',
		padding = 'md',
		class: className,
		children,
		...restProps
	}: Props = $props();
	const baseStyles = 'rounded-xl border transition-all duration-200';
	const variantStyles = {
		default: 'bg-zinc-900/60 border-zinc-800',
		interactive:
			'bg-zinc-900/60 border-zinc-800 hover:bg-zinc-800/80 hover:border-zinc-700 cursor-pointer',
		elevated: 'bg-zinc-800/80 border-zinc-700 shadow-lg'
	};
	const paddingStyles = { none: '', sm: 'p-3', md: 'p-5', lg: 'p-8' };
</script>

<div
	class={cn(baseStyles, variantStyles[variant], paddingStyles[padding], className)}
	{...restProps}
>
	{@render children()}
</div>
