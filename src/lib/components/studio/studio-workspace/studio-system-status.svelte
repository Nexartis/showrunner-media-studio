<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type { StudioPersistenceMode } from '$lib/local';

	interface Props {
		persistenceMode: StudioPersistenceMode;
		recoverySubmissionUnknown: number;
		generationMode: 'fixture' | 'live' | 'loading';
		openConsole: () => void;
	}

	let { persistenceMode, recoverySubmissionUnknown, generationMode, openConsole }: Props = $props();
</script>

<details class="system-details">
	<summary>Studio status</summary>
	<p>
		{persistenceMode === 'host-sqlite' ? 'Host SQLite journal' : 'Browser vault'} · restart recovery
		{recoverySubmissionUnknown === 0 ? 'clear' : 'needs review'} · {generationMode === 'fixture'
			? 'fixture mode'
			: 'live mode'}
	</p>
	<button type="button" onclick={openConsole}>Open full production console</button>
</details>

<style>
	.system-details {
		margin-top: 1rem;
		border: 1px solid var(--color-surface-raised);
		border-radius: 12px;
		background: var(--color-surface-sunken);
		padding: 0.8rem 1rem;
		color: var(--color-text-muted);
		font-size: 0.875rem;
	}
	.system-details summary {
		min-height: 44px;
		color: var(--color-text-muted);
		font-weight: 700;
		cursor: pointer;
	}
	.system-details button {
		min-height: 44px;
		border: 1px solid var(--color-border-strong);
		border-radius: 10px;
		background: var(--color-surface-card);
		color: var(--color-text-primary);
		padding: 0.65rem 0.9rem;
		font-size: 0.875rem;
		font-weight: 700;
		cursor: pointer;
	}
	summary:focus-visible,
	button:focus-visible {
		outline: 3px solid var(--color-accent-signal);
		outline-offset: 3px;
	}
</style>
