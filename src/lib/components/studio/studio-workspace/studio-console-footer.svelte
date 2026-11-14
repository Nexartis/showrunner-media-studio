<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type { StudioPersistenceMode } from '$lib/local';

	interface Props {
		generationMode: 'fixture' | 'live' | 'loading';
		realSpendLocked: boolean | undefined;
		approvedSpendLabel: string;
		persistenceMode: StudioPersistenceMode;
		runtimeStatus: 'checking' | 'online' | 'unavailable';
		runtimeOrigin: string;
	}

	let {
		generationMode,
		realSpendLocked,
		approvedSpendLabel,
		persistenceMode,
		runtimeStatus,
		runtimeOrigin
	}: Props = $props();
</script>

<footer>
	<span
		><i class:offline={runtimeStatus === 'unavailable'}></i>
		{runtimeStatus === 'online'
			? 'Runtime checked'
			: runtimeStatus === 'checking'
				? 'Checking runtime'
				: 'Runtime status unavailable'} · {runtimeOrigin}</span
	><span
		>{generationMode === 'live'
			? realSpendLocked
				? 'Live mode · spend locked by server configuration'
				: `Live mode · explicit ${approvedSpendLabel} maximum required`
			: 'Fixture mode · real provider locked'} · {persistenceMode === 'host-sqlite'
			? 'host SQLite journal active'
			: persistenceMode === 'browser-indexeddb'
				? 'browser journal active'
				: 'journal unavailable'}</span
	>
</footer>

<style>
	footer {
		display: flex;
		justify-content: space-between;
		align-items: center;
		color: var(--color-text-faint);
		font-size: 0.6rem;
		padding: 1.2rem 0.2rem 0;
	}
	footer i.offline {
		background: var(--color-status-warn);
	}
	footer i {
		display: inline-block;
		width: 0.4rem;
		height: 0.4rem;
		background: var(--color-status-ok);
		border-radius: 50%;
		margin-right: 0.35rem;
	}
	@media (max-width: 780px) {
		footer {
			flex-direction: column;
			align-items: flex-start;
			gap: 0.4rem;
		}
	}
</style>
