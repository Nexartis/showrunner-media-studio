<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';

	type Status = 'default' | 'success' | 'warning' | 'error' | 'info' | 'pending';

	interface Props {
		status?: Status;
		size?: 'sm' | 'md';
		class?: string;
		children: Snippet;
	}

	const { status = 'default', size = 'sm', class: className, children }: Props = $props();

	const baseStyles =
		'inline-flex items-center font-semibold uppercase tracking-wide rounded-full whitespace-nowrap';

	const statusStyles: Record<Status, string> = {
		default: 'bg-zinc-800 text-zinc-400 border border-zinc-700',
		success: 'bg-emerald-500/15 text-emerald-400',
		warning: 'bg-amber-500/15 text-amber-400',
		error: 'bg-red-500/15 text-red-400',
		info: 'bg-blue-500/15 text-blue-400',
		pending: 'bg-purple-500/15 text-purple-400'
	};

	const sizeStyles = {
		sm: 'px-2 py-0.5 text-[0.625rem]',
		md: 'px-3 py-1 text-xs'
	};
</script>

<span class={cn(baseStyles, statusStyles[status], sizeStyles[size], className)}>
	{@render children()}
</span>
