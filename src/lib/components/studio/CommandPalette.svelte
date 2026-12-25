<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { tick } from 'svelte';
	import StudioIcon, { type StudioIconName } from '$lib/components/ui/StudioIcon.svelte';

	/** The palette emits navigation intent; the shell owns SPA history. */
	interface PaletteNavigateIntent {
		station: string;
		finalReview?: boolean;
		projectId?: string;
		tab?: string;
		command?:
			| 'toggle-codrive'
			| 'connect-showrunner'
			| 'toggle-sidebar'
			| 'toggle-focus-mode'
			| 'toggle-compact-topbar';
	}

	interface Props {
		open: boolean;
		onClose: () => void;
		onNavigate: (intent: PaletteNavigateIntent) => void;
	}
	let { open, onClose, onNavigate }: Props = $props();

	type ActionGroup = 'Stations' | 'Sub-Views' | 'Display & Actions';

	interface Action {
		id: string;
		group: ActionGroup;
		icon: StudioIconName;
		label: string;
		description: string;
		hotkey?: string;
		/** Stations select directly; global actions carry a door intent. */
		intent?: PaletteNavigateIntent;
	}

	const STATION_ACTIONS: Action[] = [
		{
			id: 'inbox',
			group: 'Stations',
			icon: 'inbox',
			label: 'Inbox & Sync',
			description: 'Preview submissions, track downloads and import local media',
			hotkey: 'Alt+1'
		},
		{
			id: 'branding',
			group: 'Stations',
			icon: 'tag',
			label: 'Brand & Label',
			description:
				'Curator label review, SIGNAL research validation & creator attribution registry',
			hotkey: 'Alt+2'
		},
		{
			id: 'compiler',
			group: 'Stations',
			icon: 'film',
			label: 'Show Compiler',
			description: 'Unified media library, broadcast running order & AI Bumper studio',
			hotkey: 'Alt+3'
		},
		{
			id: 'master',
			group: 'Stations',
			icon: 'send',
			label: 'Master & Deliver',
			description: 'Broadcast masters, final review, branded library sync & split sheets',
			hotkey: 'Alt+4'
		},
		{
			id: 'signal',
			group: 'Stations',
			icon: 'radio',
			label: 'Research & SIGNAL',
			description: 'Research creators and edit a SIGNAL issue',
			hotkey: 'Alt+5'
		},
		{
			id: 'settings',
			group: 'Stations',
			icon: 'settings',
			label: 'Settings',
			description: 'Operator preferences, storage locations, provider keys & desktop runtime',
			hotkey: '⌘,'
		}
	];

	const SUBVIEW_ACTIONS: Action[] = [
		{
			id: 'action:inbox-downloads',
			group: 'Sub-Views',
			icon: 'download',
			label: 'Inbox → Downloads',
			description: 'Monitor incoming Showrunner video downloads and local verification',
			intent: { station: 'inbox', tab: 'downloads' }
		},
		{
			id: 'action:inbox-submissions',
			group: 'Sub-Views',
			icon: 'inbox',
			label: 'Inbox → Submissions',
			description: 'Browse submitted creator videos and queue downloads',
			intent: { station: 'inbox', tab: 'submissions' }
		},
		{
			id: 'action:reload-intake',
			group: 'Sub-Views',
			icon: 'plus',
			label: 'Inbox → Media Ingest',
			description: 'Upload and ffprobe-verify incoming media in Inbox & Sync',
			intent: { station: 'inbox', tab: 'ingest' }
		},
		{
			id: 'action:home',
			hotkey: 'Alt+0',
			group: 'Stations',
			icon: 'activity',
			label: 'Studio home',
			description: 'Weekly overview, production status and the Studio tour',
			intent: { station: 'home' }
		},
		{
			id: 'action:compiler-order',
			group: 'Sub-Views',
			icon: 'film',
			label: 'Show Compiler → Running Order',
			description: 'Assemble, preview, and sequence show compilations and cues',
			intent: { station: 'compiler', tab: 'order' }
		},
		{
			id: 'action:bumper-studio',
			group: 'Sub-Views',
			icon: 'sparkles',
			label: 'Show Compiler → AI Bumper Studio',
			description: 'Generate station bumpers, idents and fill-in clips inside Show Compiler',
			intent: { station: 'compiler', tab: 'bumper' }
		},
		{
			id: 'action:bumper-review',
			group: 'Sub-Views',
			icon: 'check',
			label: 'Show Compiler → Clip Review',
			description: 'Review and approve generated AI bumper candidates inside Show Compiler',
			intent: { station: 'compiler', tab: 'review' }
		},
		{
			id: 'action:final-review',
			group: 'Sub-Views',
			icon: 'check',
			label: 'Master & Deliver → Final Review',
			description: 'Dual-role QC sign-off, master playback, and OCME handoff exports',
			intent: { station: 'master', tab: 'final-review' }
		},
		{
			id: 'action:splitsheets',
			group: 'Sub-Views',
			icon: 'scale',
			label: 'Master & Deliver → Split Sheets',
			description: 'Review creator royalty splits and OCME DID clearances',
			intent: { station: 'master', tab: 'splitsheets' }
		},
		{
			id: 'action:broadcast-wheels',
			group: 'Sub-Views',
			icon: 'send',
			label: 'Master & Deliver → Broadcast & Sync',
			description: 'Deliver rendered broadcast wheels and sync branded catalog',
			intent: { station: 'master', tab: 'wheels' }
		},
		{
			id: 'action:signal-research',
			group: 'Sub-Views',
			icon: 'globe',
			label: 'SIGNAL → Research & Ontology',
			description: 'Check sources, linked creators and social handles',
			intent: { station: 'signal', tab: 'research' }
		},
		{
			id: 'action:signal-composer',
			group: 'Sub-Views',
			icon: 'file-text',
			label: 'SIGNAL → Edition Composer',
			description: 'Draft, rewrite, and approve show-bound magazine spreads',
			intent: { station: 'signal', tab: 'composer' }
		},
		{
			id: 'action:signal-flipper',
			group: 'Sub-Views',
			icon: 'radio',
			label: 'SIGNAL → Flipper & Publish',
			description: 'Preview 2-page magazine spreads, print PDF, and publish HTML edition',
			intent: { station: 'signal', tab: 'flipper' }
		},
		{
			id: 'action:settings-general',
			group: 'Sub-Views',
			icon: 'settings',
			label: 'Settings → General & Account',
			description: 'Connected Showrunner workspace, operator profile & studio defaults',
			intent: { station: 'settings', tab: 'general' }
		},
		{
			id: 'action:settings-automation',
			group: 'Sub-Views',
			icon: 'activity',
			label: 'Settings → Automation',
			description: 'Hourly intake, verified AIMV labels and OCME previews',
			intent: { station: 'settings', tab: 'automation' }
		},
		{
			id: 'action:settings-storage',
			group: 'Sub-Views',
			icon: 'library',
			label: 'Settings → Storage & NAS',
			description: 'Manage local media libraries, external drives, and Synology SMB shares',
			intent: { station: 'settings', tab: 'storage' }
		},
		{
			id: 'action:settings-providers',
			group: 'Sub-Views',
			icon: 'link',
			label: 'Settings → API Keychain',
			description: 'Configure Keychain-backed fal, OpenRouter, Anthropic, OpenAI, Exa & Jina keys',
			intent: { station: 'settings', tab: 'providers' }
		},
		{
			id: 'action:settings-agent-os',
			group: 'Sub-Views',
			icon: 'sparkles',
			label: 'Settings → Agent OS & MCP',
			description: 'Connect Claude, Gemini, Codex, OpenRouter & OAuth 2.1 MCP agents',
			intent: { station: 'settings', tab: 'agent' }
		},
		{
			id: 'action:settings-runtime',
			group: 'Sub-Views',
			icon: 'activity',
			label: 'Settings → Runtime',
			description: 'Hardware acceleration, FFmpeg toolchain & local server diagnostics',
			intent: { station: 'settings', tab: 'runtime' }
		}
	];

	const GLOBAL_ACTIONS: Action[] = [
		{
			id: 'action:toggle-codrive',
			group: 'Display & Actions',
			icon: 'sparkles',
			label: 'Toggle Agent OS Co-Drive Rail',
			description: 'Open or close the docked AI Co-Drive assistant rail',
			hotkey: '⌘.',
			intent: { station: '', command: 'toggle-codrive' }
		},
		{
			id: 'action:toggle-sidebar',
			group: 'Display & Actions',
			icon: 'panel-left',
			label: 'Toggle Navigation Sidebar Rail',
			description: 'Expand or collapse the left studio navigation rail (52px ↔ 208px)',
			hotkey: '⌘\\',
			intent: { station: '', command: 'toggle-sidebar' }
		},
		{
			id: 'action:toggle-focus-mode',
			group: 'Display & Actions',
			icon: 'target',
			label: 'Toggle Focus Mode',
			description: 'Switch into distraction-free Focus layout preset',
			hotkey: '⇧⌘F',
			intent: { station: '', command: 'toggle-focus-mode' }
		},
		{
			id: 'action:connect-showrunner',
			group: 'Display & Actions',
			icon: 'link',
			label: 'Connect or Switch Showrunner',
			description: 'Sign in or switch the connected Showrunner channel workspace',
			intent: { station: '', command: 'connect-showrunner' }
		},
		{
			id: 'action:dj-mix',
			group: 'Display & Actions',
			icon: 'sliders',
			label: 'DJ Mix Workstation (Quarantine)',
			description: 'Edit a DJ mix against its recording',
			intent: { station: 'dj-mix' }
		}
	];

	const ACTIONS: Action[] = [...STATION_ACTIONS, ...SUBVIEW_ACTIONS, ...GLOBAL_ACTIONS];

	let dialogEl = $state<HTMLDialogElement | null>(null);
	let inputEl = $state<HTMLInputElement | null>(null);
	let listEl = $state<HTMLUListElement | null>(null);
	let query = $state('');
	let active = $state(0);

	const filtered = $derived(
		ACTIONS.filter((action) =>
			`${action.group} ${action.label} ${action.description}`
				.toLowerCase()
				.includes(query.trim().toLowerCase())
		)
	);

	interface IndexedGroup {
		name: ActionGroup;
		items: Array<{ action: Action; flatIndex: number }>;
	}

	const grouped = $derived.by<IndexedGroup[]>(() => {
		const order: ActionGroup[] = ['Stations', 'Sub-Views', 'Display & Actions'];
		const buckets: Record<ActionGroup, Array<{ action: Action; flatIndex: number }>> = {
			Stations: [],
			'Sub-Views': [],
			'Display & Actions': []
		};
		for (let i = 0; i < filtered.length; i++) {
			const action = filtered[i];
			buckets[action.group].push({ action, flatIndex: i });
		}
		return order
			.filter((name) => buckets[name].length > 0)
			.map((name) => ({ name, items: buckets[name] }));
	});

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
				aria-label="Search stations, views and actions"
				aria-controls="command-palette-actions"
				aria-activedescendant={filtered[active] ? `palette-opt-${filtered[active].id}` : undefined}
				placeholder="Jump to station, view, or command…"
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
			{#each grouped as section (section.name)}
				<li class="group-heading" role="presentation">{section.name}</li>
				{#each section.items as { action, flatIndex } (action.id)}
					<li role="presentation">
						<button
							id={`palette-opt-${action.id}`}
							type="button"
							role="option"
							aria-selected={flatIndex === active}
							class:active={flatIndex === active}
							onmouseenter={() => (active = flatIndex)}
							onclick={() => choose(action)}
						>
							<span class="action-lead">
								<span class="action-icon" aria-hidden="true">
									<StudioIcon name={action.icon} size={14} />
								</span>
								<span class="action-copy">
									<strong>{action.label}</strong>
									<span>{action.description}</span>
								</span>
							</span>
							{#if action.hotkey}<kbd>{action.hotkey}</kbd>{/if}
						</button>
					</li>
				{/each}
			{:else}
				<li class="empty">No matching station, view, or command.</li>
			{/each}
		</ul>
		<p class="palette-footer">Enter opens · ↑↓ moves · Esc closes · ⌘\ toggles sidebar</p>
	</div>
</dialog>

<style>
	.command-palette {
		width: min(42rem, calc(100vw - 2rem));
		max-height: calc(100dvh - 1rem);
		display: flex;
		flex-direction: column;
		padding: 0;
		border: 1px solid var(--color-border-glass-strong);
		border-radius: var(--radius-2xl);
		background: var(--color-surface-card);
		color: var(--color-text-primary);
		box-shadow: var(--shadow-dock);
		overflow: hidden;
	}
	.command-palette:not([open]) {
		display: none;
	}
	.command-palette::backdrop {
		background: var(--color-surface-scrim);
	}
	@media (prefers-reduced-transparency: no-preference) {
		.command-palette {
			background: var(--color-surface-glass-strong);
			backdrop-filter: blur(10px);
			-webkit-backdrop-filter: blur(10px);
		}
		.command-palette::backdrop {
			backdrop-filter: blur(6px);
		}
	}
	.palette-shell {
		display: flex;
		flex-direction: column;
		flex: 1 1 auto;
		min-height: 0;
		overflow: hidden;
	}
	.palette-search {
		display: grid;
		grid-template-columns: auto 1fr auto;
		align-items: center;
		gap: 0.5rem;
		padding: 0.7rem 0.85rem;
		border-bottom: 1px solid var(--color-border-subtle);
		flex-shrink: 0;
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
		flex: 1;
		min-height: 0;
		max-height: min(28rem, 62dvh);
		overflow: auto;
		margin: 0;
		padding: 0.45rem;
		list-style: none;
		display: grid;
		gap: 0.15rem;
	}
	.group-heading {
		padding: 0.45rem 0.65rem 0.2rem;
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wider);
		color: var(--color-text-faint);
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
		padding: 0.5rem 0.65rem;
		font: inherit;
		cursor: pointer;
	}
	.palette-actions button:hover,
	.palette-actions button.active {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
	}
	.action-lead {
		display: flex;
		align-items: center;
		gap: 0.65rem;
		min-width: 0;
	}
	.action-icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 24px;
		height: 24px;
		border-radius: var(--radius-md);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-muted);
		flex-shrink: 0;
	}
	.palette-actions button.active .action-icon {
		color: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive-border);
	}
	.action-copy {
		display: grid;
		gap: 0.1rem;
		min-width: 0;
	}
	.action-copy strong {
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
	}
	.action-copy span {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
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
		flex-shrink: 0;
	}
	.empty {
		padding: 1rem;
		color: var(--color-text-muted);
		font-size: var(--text-sm);
	}
	.palette-footer {
		margin: 0;
		padding: 0.5rem 0.75rem;
		border-top: 1px solid var(--color-border-subtle);
		flex-shrink: 0;
	}
</style>
