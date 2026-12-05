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
		command?: 'toggle-codrive' | 'connect-showrunner' | 'toggle-compact-topbar';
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
	 * Keyboard order is the array order: the 6 stations keep contiguous Alt+1..6,
	 * then the global actions follow. Every action below resolves to a real door.
	 */
	const STATION_ACTIONS: Action[] = [
		{
			id: 'inbox',
			label: 'Inbox & Sync',
			description: 'Showrunner submissions, downloads, local custody ingest & weekly overview',
			hotkey: 'Alt+1'
		},
		{
			id: 'branding',
			label: 'Brand & Label',
			description: 'Curator label review, SIGNAL research validation & creator attribution registry',
			hotkey: 'Alt+2'
		},
		{
			id: 'compiler',
			label: 'Show Compiler',
			description: 'Unified media library, broadcast running order & AI Bumper studio',
			hotkey: 'Alt+3'
		},
		{
			id: 'master',
			label: 'Master & Deliver',
			description: 'Broadcast masters, final review, branded library sync & split sheets',
			hotkey: 'Alt+4'
		},
		{
			id: 'signal',
			label: 'Research & SIGNAL',
			description: 'Show-bound Research Monster, entity ontology & SIGNAL magazine flipper',
			hotkey: 'Alt+5'
		},
		{
			id: 'settings',
			label: 'Settings',
			description: 'Operator preferences, storage locations, provider keys & desktop runtime',
			hotkey: 'Alt+6'
		}
	];
	const GLOBAL_ACTIONS: Action[] = [
		{
			id: 'action:inbox-downloads',
			label: 'Inbox → Downloads Monitor',
			description: 'Monitor incoming Showrunner video downloads and local verification',
			intent: { station: 'inbox', tab: 'downloads' }
		},
		{
			id: 'action:inbox-submissions',
			label: 'Inbox → Showrunner Submissions',
			description: 'Browse submitted creator videos and queue downloads',
			intent: { station: 'inbox', tab: 'submissions' }
		},
		{
			id: 'action:inbox-overview',
			label: 'Inbox → Weekly Overview',
			description: 'Pipeline health, broadcast readiness & quick handoff links',
			intent: { station: 'inbox', tab: 'overview' }
		},
		{
			id: 'action:reload-intake',
			label: 'Inbox → Media Ingest',
			description: 'Upload and ffprobe-verify incoming media in Inbox & Sync',
			intent: { station: 'inbox', tab: 'ingest' }
		},
		{
			id: 'action:bumper-studio',
			label: 'Show Compiler → AI Bumper & Fill-In Studio',
			description: 'Generate station bumpers, idents and fill-in clips inside Show Compiler',
			intent: { station: 'compiler', tab: 'bumper' }
		},
		{
			id: 'action:bumper-review',
			label: 'Show Compiler → AI Clip Review Queue',
			description: 'Review and approve generated AI bumper candidates inside Show Compiler',
			intent: { station: 'compiler', tab: 'review' }
		},
		{
			id: 'action:final-review',
			label: 'Master & Deliver → Final Review & OCME Handoff',
			description: 'Dual-role QC sign-off, master playback, and OCME handoff exports',
			intent: { station: 'master', tab: 'final-review' }
		},
		{
			id: 'action:splitsheets',
			label: 'Master & Deliver → Split Sheets & DID Gate',
			description: 'Review creator royalty splits and OCME DID clearances',
			intent: { station: 'master', tab: 'splitsheets' }
		},
		{
			id: 'action:broadcast-wheels',
			label: 'Master & Deliver → Broadcast & Delivery',
			description: 'Deliver rendered broadcast wheels and sync branded catalog',
			intent: { station: 'master', tab: 'wheels' }
		},
		{
			id: 'action:signal-research',
			label: 'Research & SIGNAL → Deep Research & Ontology',
			description: 'Run Research Monster, explore entity ontology graph & sync brand handles',
			intent: { station: 'signal', tab: 'research' }
		},
		{
			id: 'action:signal-composer',
			label: 'Research & SIGNAL → Edition Composer',
			description: 'Draft, rewrite, and approve show-bound magazine spreads',
			intent: { station: 'signal', tab: 'composer' }
		},
		{
			id: 'action:signal-flipper',
			label: 'Research & SIGNAL → SIGNAL Flipper & Publish',
			description: 'Preview 2-page magazine spreads, print PDF, and publish HTML edition',
			intent: { station: 'signal', tab: 'flipper' }
		},
		{
			id: 'action:settings-storage',
			label: 'Settings → Storage & NAS Locations',
			description: 'Manage local media libraries, external drives, and Synology SMB shares',
			intent: { station: 'settings', tab: 'storage' }
		},
		{
			id: 'action:settings-providers',
			label: 'Settings → API Keychain (Video, AI & Research)',
			description: 'Configure Keychain-backed fal, OpenRouter, Anthropic, OpenAI, Exa & Jina keys',
			intent: { station: 'settings', tab: 'providers' }
		},
		{
			id: 'action:toggle-codrive',
			label: 'Toggle Agent OS Co-Drive Rail',
			description: 'Open or close the docked AI Co-Drive assistant rail',
			hotkey: '⌘.',
			intent: { station: '', command: 'toggle-codrive' }
		},
		{
			id: 'action:connect-showrunner',
			label: 'Connect or Switch Showrunner',
			description: 'Sign in or switch the connected Showrunner channel workspace',
			intent: { station: '', command: 'connect-showrunner' }
		},
		{
			id: 'action:toggle-compact-topbar',
			label: 'Toggle Compact Top Navigation Bar',
			description: 'Switch between standard 44px and compact 32px in-flow top bar',
			hotkey: '⌘\\',
			intent: { station: '', command: 'toggle-compact-topbar' }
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
