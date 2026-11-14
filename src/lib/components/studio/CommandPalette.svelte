<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { tick } from 'svelte';

	interface Props {
		open: boolean;
		onClose: () => void;
		onSelect: (id: string) => void;
	}
	let { open, onClose, onSelect }: Props = $props();

	interface Action {
		id: string;
		label: string;
		description: string;
		hotkey?: string;
		/** A same-app route. Route actions navigate; otherwise the id is a station. */
		route?: string;
	}
	/**
	 * Keyboard order is the array order: the nine stations keep Alt+1..9, then
	 * the global actions follow. Every route below resolves to a real door.
	 */
	const STATION_ACTIONS: Action[] = [
		{ id: 'home', label: 'Home', description: 'Weekly production overview and next actions', hotkey: 'Alt+1' },
		{ id: 'branding', label: 'Branding Review', description: 'Review labels and SIGNAL research', hotkey: 'Alt+2' },
		{ id: 'compilation', label: 'Compilation', description: 'Open the weekly compilation NLE', hotkey: 'Alt+3' },
		{ id: 'intake', label: 'Intake', description: 'Upload and QC incoming media', hotkey: 'Alt+4' },
		{ id: 'downloads', label: 'Downloads', description: 'Inspect the download queue', hotkey: 'Alt+5' },
		{ id: 'review', label: 'Review', description: 'Processed candidate review queue', hotkey: 'Alt+6' },
		{ id: 'command', label: 'Command', description: 'Showrunner submissions and production hub', hotkey: 'Alt+7' },
		{ id: 'studio', label: 'Clip Studio', description: 'Generate a new clip or bumper', hotkey: 'Alt+8' },
		{ id: 'settings', label: 'Settings', description: 'Operator preferences and render engine', hotkey: 'Alt+9' }
	];
	const GLOBAL_ACTIONS: Action[] = [
		{
			id: 'action:final-review',
			label: 'Open Final Review',
			description: 'Jump to the final review for the current weekly compilation',
			route: '/?station=compilation&finalReview=1'
		},
		{
			id: 'action:reload-intake',
			label: 'Reload Intake',
			description: 'Open the intake station and pick up incoming media',
			route: '/?station=intake'
		},
		{
			id: 'action:compilation-nle',
			label: 'Open Compilation NLE',
			description: 'Open the multi-track compilation timeline and canvas',
			route: '/?station=compilation'
		}
	];
	const ACTIONS: Action[] = [...STATION_ACTIONS, ...GLOBAL_ACTIONS];

	let dialogEl = $state<HTMLDialogElement | null>(null);
	let inputEl = $state<HTMLInputElement | null>(null);
	let query = $state('');
	let active = $state(0);
	const filtered = $derived(
		ACTIONS.filter((action) =>
			`${action.label} ${action.description}`.toLowerCase().includes(query.trim().toLowerCase())
		)
	);

	$effect(() => {
		if (!open) {
			if (dialogEl?.open) dialogEl.close();
			return;
		}
		query = '';
		active = 0;
		if (!dialogEl?.open) dialogEl?.showModal();
		void tick().then(() => inputEl?.focus());
	});

	function choose(action: Action): void {
		onClose();
		if (action.route) {
			// Full navigation keeps the station reader, the draft loader and the
			// final-review URL flag in one code path (the same door the Home card uses).
			if (typeof window !== 'undefined') window.location.assign(action.route);
			return;
		}
		onSelect(action.id);
	}

	function onKeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape') {
			event.preventDefault();
			onClose();
			return;
		}
		if (event.key === 'ArrowDown') {
			event.preventDefault();
			active = filtered.length ? (active + 1) % filtered.length : 0;
			return;
		}
		if (event.key === 'ArrowUp') {
			event.preventDefault();
			active = filtered.length ? (active - 1 + filtered.length) % filtered.length : 0;
			return;
		}
		if (event.key === 'Enter' && filtered[active]) {
			event.preventDefault();
			choose(filtered[active]);
		}
	}
</script>

<dialog
	bind:this={dialogEl}
	class="command-palette"
	aria-label="Command palette"
	oncancel={onClose}
	onkeydown={onKeydown}
>
	<div class="palette-shell">
		<div class="palette-search">
			<span class="search-mark" aria-hidden="true">⌘K</span>
			<input
				bind:this={inputEl}
				type="search"
				aria-label="Search stations and actions"
				aria-controls="command-palette-actions"
				placeholder="Search stations, actions and workflows…"
				value={query}
				oninput={(event) => {
					query = event.currentTarget.value;
					active = 0;
				}}
			/>
			<button type="button" class="close" aria-label="Close command palette" onclick={onClose}>
				esc
			</button>
		</div>
		<ul id="command-palette-actions" class="palette-actions" aria-label="Actions">
			{#each filtered as action, index (action.id)}
				<li>
					<button
						type="button"
						class:active={index === active}
						onmouseenter={() => (active = index)}
						onclick={() => choose(action)}
					>
						<span class="action-copy">
							<strong>{action.label}</strong>
							<span>{action.description}</span>
						</span>
						{#if action.hotkey}<kbd>{action.hotkey}</kbd>{/if}
					</button>
				</li>
			{:else}
				<li class="empty">No matching station or action.</li>
			{/each}
		</ul>
		<p class="palette-footer">Enter opens · ↑↓ moves · Esc closes</p>
	</div>
</dialog>

<style>
	.command-palette {
		width: min(42rem, calc(100vw - 2rem));
		padding: 0;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-xl);
		background: var(--color-surface-card);
		color: var(--color-text-primary);
		box-shadow: var(--shadow-lg);
	}
	.command-palette::backdrop {
		background: rgba(0, 0, 0, 0.64);
	}
	.palette-shell {
		display: grid;
	}
	.palette-search {
		display: grid;
		grid-template-columns: auto 1fr auto;
		align-items: center;
		gap: 0.5rem;
		padding: 0.7rem;
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.search-mark,
	.close,
	.palette-footer {
		color: var(--color-text-muted);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
	}
	.close {
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		background: var(--color-surface-inset);
		padding: 0.15rem 0.35rem;
		cursor: pointer;
	}
	input {
		width: 100%;
		border: 0;
		outline: 0;
		background: transparent;
		color: var(--color-text-primary);
		font: inherit;
		font-size: var(--text-sm);
	}
	input::placeholder {
		color: var(--color-text-faint);
	}
	.palette-actions {
		max-height: min(26rem, 60vh);
		overflow: auto;
		margin: 0;
		padding: 0.4rem;
		list-style: none;
		display: grid;
		gap: 0.15rem;
	}
	.palette-actions button {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		width: 100%;
		border: 1px solid transparent;
		border-radius: var(--radius-md);
		background: transparent;
		color: inherit;
		text-align: left;
		padding: 0.55rem 0.65rem;
		font: inherit;
		cursor: pointer;
	}
	.palette-actions button:hover,
	.palette-actions button.active {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
	}
	.action-copy {
		display: grid;
		gap: 0.1rem;
	}
	.action-copy strong {
		font-size: var(--text-sm);
	}
	.action-copy span {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
	}
	kbd {
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		background: var(--color-surface-sunken);
		padding: 0.1rem 0.35rem;
		color: var(--color-text-muted);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		white-space: nowrap;
	}
	.empty {
		padding: 1rem;
		color: var(--color-text-muted);
		font-size: var(--text-sm);
	}
	.palette-footer {
		margin: 0;
		padding: 0.5rem 0.7rem;
		border-top: 1px solid var(--color-border-subtle);
	}
</style>
