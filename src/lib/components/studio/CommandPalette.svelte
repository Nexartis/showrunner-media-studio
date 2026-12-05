<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { tick } from 'svelte';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';

	/** The palette emits navigation intent; the shell owns SPA history. */
	interface PaletteNavigateIntent {
		station: string;
		finalReview?: boolean;
		projectId?: string;
		tab?: string;
	}

	interface Props {
		open: boolean;
		onClose: () => void;
		onNavigate: (intent: PaletteNavigateIntent) => void;
	}
	let { open, onClose, onNavigate }: Props = $props();

	interface Action {
		id: string;
		label: string;
		description: string;
		hotkey?: string;
		/** Stations select directly; global actions carry a door intent. */
		intent?: PaletteNavigateIntent;
	}
	/**
	 * Keyboard order is the array order: the nine stations keep Alt+1..9, then
	 * the global actions follow. Every action below resolves to a real door.
	 */
	const STATION_ACTIONS: Action[] = [
		{
			id: 'inbox',
			label: 'Inbox & Sync',
			description: 'Showrunner submissions, local custody ingest, review queue & overview',
			hotkey: 'Alt+1'
		},
		{
			id: 'branding',
			label: 'Brand & Label',
			description: 'Review labels, SIGNAL research validation & overlay designer',
			hotkey: 'Alt+2'
		},
		{
			id: 'library',
			label: 'Library & Curation',
			description: 'Curate local media and search the Showrunner branded library',
			hotkey: 'Alt+3'
		},
		{
			id: 'compiler',
			label: 'Show Compiler',
			description: 'Running-order wheel compiler, Multi-Track NLE & AI Bumper studio',
			hotkey: 'Alt+4'
		},
		{
			id: 'master',
			label: 'Master & Deliver',
			description: 'Broadcast masters, final review, split sheets & Showrunner delivery',
			hotkey: 'Alt+5'
		},
		{
			id: 'signal',
			label: 'Research & SIGNAL',
			description: 'Creator attribution dossiers, Research Monster & magazine features',
			hotkey: 'Alt+6'
		},
		{
			id: 'settings',
			label: 'Settings',
			description: 'Operator preferences, storage locations, provider keys & desktop runtime',
			hotkey: 'Alt+9'
		}
	];
	const GLOBAL_ACTIONS: Action[] = [
		{
			id: 'action:final-review',
			label: 'Open Final Review & Delivery',
			description: 'Jump to Master & Deliver for weekly broadcast wheels and OCME handoff',
			intent: { station: 'master' }
		},
		{
			id: 'action:reload-intake',
			label: 'Open Media Ingest',
			description: 'Upload and ffprobe-verify incoming media in Inbox & Sync',
			intent: { station: 'inbox', tab: 'ingest' }
		},
		{
			id: 'action:compilation-nle',
			label: 'Open Multi-Track NLE',
			description: 'Open the multi-track compilation timeline inside Show Compiler',
			intent: { station: 'compiler', tab: 'nle' }
		},
		{
			id: 'action:bumper-studio',
			label: 'Open AI Bumper & Fill-In Studio',
			description: 'Generate station bumpers, idents and fill-in clips inside Show Compiler',
			intent: { station: 'compiler', tab: 'bumper' }
		},
		{
			id: 'action:dj-mix',
			label: 'DJ Mix Workstation (App 2 Quarantine)',
			description: 'Audio-master-clock Solunaria DJ video mix workstation',
			intent: { station: 'dj-mix' }
		}
	];
	const ACTIONS: Action[] = [...STATION_ACTIONS, ...GLOBAL_ACTIONS];

	let dialogEl = $state<HTMLDialogElement | null>(null);
	let inputEl = $state<HTMLInputElement | null>(null);
	let listEl = $state<HTMLUListElement | null>(null);
	let query = $state('');
	let active = $state(0);
	const filtered = $derived(
		ACTIONS.filter((action) =>
			`${action.label} ${action.description}`.toLowerCase().includes(query.trim().toLowerCase())
		)
	);

	$effect(() => {
		if (!open) return;
		const idx = active;
		void tick().then(() => {
			const items = listEl?.querySelectorAll<HTMLButtonElement>('button[role="option"]');
			items?.[idx]?.scrollIntoView({ block: 'nearest' });
		});
	});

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
		if (action.intent) {
			onNavigate(action.intent);
			return;
		}
		onNavigate({ station: action.id });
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
			<span class="search-mark" aria-hidden="true"><StudioIcon name="search" size={15} /></span>
			<input
				bind:this={inputEl}
				type="search"
				aria-label="Search stations and actions"
				aria-controls="command-palette-actions"
				aria-activedescendant={filtered[active] ? `palette-opt-${filtered[active].id}` : undefined}
				placeholder="Search stations, actions and workflows…"
				value={query}
				oninput={(event) => {
					query = event.currentTarget.value;
					active = 0;
				}}
			/>
			<button type="button" class="close" aria-label="Close (Esc)" onclick={onClose}>Esc</button>
		</div>
		<ul
			bind:this={listEl}
			id="command-palette-actions"
			class="palette-actions"
			role="listbox"
			aria-label="Actions"
		>
			{#each filtered as action, index (action.id)}
				<li role="presentation">
					<button
						id={`palette-opt-${action.id}`}
						type="button"
						role="option"
						aria-selected={index === active}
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
		border: 1px solid var(--color-border-glass-strong);
		border-radius: var(--radius-2xl);
		background: var(--color-surface-glass-strong);
		backdrop-filter: blur(20px);
		-webkit-backdrop-filter: blur(20px);
		color: var(--color-text-primary);
		box-shadow: var(--shadow-dock);
	}
	.command-palette::backdrop {
		background: var(--color-surface-scrim);
		backdrop-filter: blur(6px);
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
		background: transparent;
		color: var(--color-text-primary);
		font: inherit;
		font-size: var(--text-sm);
	}
	input:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: var(--focus-ring-offset);
		border-radius: var(--radius-sm);
	}
	input::placeholder {
		color: var(--color-text-muted);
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
