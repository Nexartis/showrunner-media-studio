<!-- SPDX-License-Identifier: MIT -->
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

	const baseStyles = 'studio-button';
	const variantStyles: Record<Variant, string> = {
		primary: 'primary',
		secondary: 'secondary',
		ghost: 'ghost',
		danger: 'danger',
		success: 'success'
	};
	const sizeStyles: Record<Size, string> = {
		sm: 'sm',
		md: 'md',
		lg: 'lg'
	};
</script>

<button
	class={cn(baseStyles, variantStyles[variant], sizeStyles[size], className)}
	disabled={disabled || loading}
	aria-busy={loading ? 'true' : undefined}
	{...restProps}
>
	{#if loading}<span aria-hidden="true">…</span>{/if}
	{@render children()}
</button>

<style>
	.studio-button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 0.5rem;
		min-height: 38px;
		padding: 0.45rem 1rem;
		font-weight: var(--weight-medium);
		font-size: var(--text-sm);
		border: 1px solid transparent;
		border-radius: var(--radius-md);
		cursor: pointer;
		transition:
			background-color var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard),
			filter var(--duration-fast) var(--ease-standard),
			opacity var(--duration-fast) var(--ease-standard);
	}
	.primary {
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
	}
	.secondary {
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
		border-color: var(--color-border-strong);
	}
	.ghost {
		background: transparent;
		color: var(--color-text-secondary);
	}
	.danger {
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
		border-color: var(--color-status-danger-border);
	}
	.success {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
		border-color: var(--color-status-ok-border);
	}
	.sm {
		min-height: 32px;
		padding: 0.35rem 0.75rem;
		font-size: var(--text-xs);
	}
	.lg {
		min-height: 44px;
		padding: 0.75rem 1.5rem;
		font-size: var(--text-base);
	}
	@media (pointer: coarse) {
		.studio-button {
			min-height: 44px;
		}
	}
	button:hover:not(:disabled) {
		filter: brightness(1.1);
	}
	.secondary:hover:not(:disabled) {
		filter: none;
		background: var(--color-surface-overlay);
		border-color: var(--color-border-glass-strong);
		color: var(--color-text-primary);
	}
	.ghost:hover:not(:disabled) {
		filter: none;
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}
	/* Disabled is not colour-only: dimmed weight, no elevation, a pointer cue,
	   and the native disabled/aria-busy semantics announce the state. */
	button:disabled:not([aria-busy='true']) {
		opacity: 0.5;
		filter: grayscale(1) saturate(0.6);
		box-shadow: none;
		cursor: not-allowed;
	}
	button[aria-busy='true'] {
		opacity: 0.85;
		cursor: progress;
	}
	button:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: var(--focus-ring-offset);
	}
	@media (prefers-reduced-motion: reduce) {
		.studio-button {
			transition: none;
		}
	}
</style>
