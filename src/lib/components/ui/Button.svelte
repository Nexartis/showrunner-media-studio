<script lang="ts">
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';
	import type { HTMLButtonAttributes } from 'svelte/elements';

	type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'success';
	type Size = 'sm' | 'md' | 'lg';

	interface Props extends HTMLButtonAttributes {
		variant?: Variant;
		size?: Size;
		loading?: boolean;
		children: Snippet;
	}

	const {
		variant = 'primary',
		size = 'md',
		loading = false,
		disabled,
		class: className,
		children,
		...restProps
	}: Props = $props();

	const baseStyles = `inline-flex items-center justify-center gap-2 font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-black disabled:opacity-50 disabled:cursor-not-allowed`;
	const variantStyles: Record<Variant, string> = {
		primary:
			'bg-linear-to-r from-indigo-600 to-purple-600 text-white hover:shadow-lg hover:-translate-y-0.5 active:scale-[0.98]',
		secondary:
			'bg-zinc-800 text-zinc-300 border border-zinc-700 hover:bg-zinc-700 hover:text-white active:scale-[0.98]',
		ghost: 'bg-transparent text-zinc-400 hover:bg-zinc-800 hover:text-white active:scale-[0.98]',
		danger:
			'bg-red-500/15 text-red-400 border border-red-500/30 hover:bg-red-500/25 active:scale-[0.98]',
		success:
			'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 hover:bg-emerald-500/25 active:scale-[0.98]'
	};
	const sizeStyles: Record<Size, string> = {
		sm: 'px-3 py-1.5 text-xs rounded-lg',
		md: 'px-4 py-2 text-sm rounded-xl',
		lg: 'px-6 py-3 text-base rounded-2xl'
	};
</script>

<button
	class={cn(baseStyles, variantStyles[variant], sizeStyles[size], className)}
	disabled={disabled || loading}
	{...restProps}
>
	{#if loading}<span class="animate-spin" aria-hidden="true">⏳</span>{/if}
	{@render children()}
</button>
