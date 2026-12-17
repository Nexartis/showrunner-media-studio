<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { page } from '$app/state';
	import {
		programmeMediaSegments,
		formatDuration,
		type CatalogItem,
		type CompPlanSummary
	} from '$lib/show-compiler/client';
	import {
		computeCompilationSplitSheet,
		type SplitSheetCreditItem
	} from '$lib/showrunner/contracts';
	import { rundownCredits } from '$lib/show-compiler/rundown-check';
	let {
		summary,
		catalog,
		onJoin
	}: {
		summary: CompPlanSummary;
		catalog: ReadonlyMap<string, CatalogItem>;
		onJoin: (index: number) => void;
	} = $props();
	let dialog = $state<HTMLDialogElement>();
	let message = $state('');
	let rows = $state<SplitSheetCreditItem[]>([]);
	let busy = $state(false);
	const current = $derived(programmeMediaSegments(summary.plan));
	const prior = $derived(programmeMediaSegments(summary.renderedPlan));
	const title = (id: string) => catalog.get(id)?.title || catalog.get(id)?.name || id;
	async function estimate() {
		const identity = page.data.showrunnerIdentity;
		message = '';
		rows = [];
		if (!summary.plan || identity?.status !== 'resolved') {
			message = 'Locked · confirm the signed-in operator and Showrunner membership.';
			return;
		}
		const plan = summary.plan;
		busy = true;
		try {
			const prefs = JSON.parse(localStorage.getItem('showrunner_studio_prefs') ?? '{}');
			const fee =
				typeof prefs.curatorReservePercent === 'number' &&
				prefs.curatorReservePercent >= 0 &&
				prefs.curatorReservePercent <= 30
					? prefs.curatorReservePercent
					: 10;
			const mode = prefs.splitMode === 'equal' ? 'equal' : 'pro-rata';
			const response = await fetch('/api/showrunner/command', { cache: 'no-store' });
			const data = await response.json();
			if (
				!response.ok ||
				data.source !== 'live' ||
				!Array.isArray(data.items) ||
				data.recentOnly ||
				data.assignmentsUnavailable ||
				data.sourcesSummary?.some(
					(s: { ok: boolean; recentOnly?: boolean; assignmentsUnavailable?: boolean }) =>
						!s.ok || s.recentOnly || s.assignmentsUnavailable
				)
			)
				throw Error('Refresh the full catalog and confirm assignment access.');
			if (
				page.data.showrunnerIdentity?.status !== 'resolved' ||
				page.data.showrunnerIdentity.identity.verification.bindingId !==
					identity.identity.verification.bindingId ||
				page.data.showrunnerIdentity.identity.tenantRef !== identity.identity.tenantRef ||
				page.data.showrunnerIdentity.identity.actorId !== identity.identity.actorId ||
				plan.digest !== summary.plan?.digest
			)
				throw Error('Session or plan changed. Reopen the saved order.');
			const result = computeCompilationSplitSheet(rundownCredits(plan, catalog, data.items), {
				showrunnerIdentity: identity.identity,
				showrunnerFeePercent: fee,
				mode
			});
			if (
				!result.isBalanced ||
				result.allocations.reduce((n, r) => n + Math.round(r.percentage * 100), 0) !== 10000
			)
				throw Error('Source shares did not balance.');
			rows = result.allocations;
			message = 'Estimate · ' + mode + ' · ' + fee + '% reserve · 10,000 basis points · no payouts';
		} catch (e) {
			message = 'Locked · ' + (e instanceof Error ? e.message : 'Could not verify credits.');
		} finally {
			busy = false;
		}
	}
</script>

<button
	class="check"
	type="button"
	onclick={() => {
		rows = [];
		message = '';
		dialog?.showModal();
	}}>Compare cues</button
>
<dialog bind:this={dialog} aria-label="Compare cues and credits">
	<header>
		<strong>Current order and last render</strong><button
			type="button"
			onclick={() => dialog?.close()}>Close</button
		>
	</header>
	<p>
		{formatDuration(summary.runtimeSeconds ?? 0)} · {current.length} cues · {summary.matchesRender
			? 'Matches last render'
			: summary.renderedPlan
				? 'Order or settings changed'
				: 'No previous render'}
	</p>
	<p>
		Listen from the last 5.5 seconds of a source into the next cue. Use the review render to check
		processed transitions.
	</p>
	<table>
		<thead><tr><th>#</th><th>Current order</th><th>Last render</th><th>Listen</th></tr></thead>
		<tbody>
			{#each Array.from(Array(Math.max(current.length, prior.length)).keys()) as i (i)}
				{@const cue = current[i]}
				{@const prev = prior[i]}
				{@const creator = cue && catalog.get(cue.id)?.creatorDid}
				<tr
					class:change={!!summary.renderedPlan &&
						(cue?.id !== prev?.id ||
							cue?.frameCount !== prev?.frameCount ||
							cue?.startFrame !== prev?.startFrame)}
				>
					<td>{i + 1}</td><td
						>{#if cue}{title(cue.id)}<small
								>{cue.role || cue.kind} · {formatDuration(
									cue.frameCount / (summary.plan?.fps || 30)
								)}{current.slice(0, i).some((s) => s.id === cue.id) ? ' · repeat' : ''}{creator &&
								i > 0 &&
								catalog.get(current[i - 1].id)?.creatorDid === creator
									? ' · same creator'
									: ''}</small
							>{:else}—{/if}</td
					>
					<td
						>{#if prev}{prev.name || title(prev.id)}<small
								>{formatDuration(prev.frameCount / (summary.renderedPlan?.fps || 30))}</small
							>{:else}—{/if}</td
					>
					<td
						>{#if i < current.length - 1}<button
								type="button"
								onclick={() => {
									dialog?.close();
									onJoin(i);
								}}>Join {i + 1}</button
							>{/if}</td
					>
				</tr>
			{/each}
		</tbody>
	</table>
	<p>
		Split preview covers music clips in this saved plan, including repeats. Station cues are
		excluded. Check rights separately.
	</p>
	<button type="button" disabled={busy || !current.length} onclick={() => void estimate()}
		>{busy ? 'Verifying…' : 'Check running order splits'}</button
	>
	<p role="status">{message}</p>
	{#each rows as row, i (i)}<p>
			{row.creatorName || row.creatorDid || row.role} · {row.percentage.toFixed(2)}%
		</p>{/each}
</dialog>

<style>
	dialog {
		box-sizing: border-box;
		background: var(--color-surface-card);
		color: inherit;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		padding: 1rem;
		width: min(48rem, 94vw);
		max-height: 84vh;
		overflow: auto;
		white-space: normal;
		font-size: 0.85rem;
		line-height: 1.5;
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
	}
	button {
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface-card);
		color: inherit;
		cursor: pointer;
		padding: 0.4rem 0.6rem;
		font-size: 0.8rem;
	}
	table {
		width: 100%;
		border-collapse: collapse;
		text-align: left;
		overflow-wrap: anywhere;
	}
	td,
	th {
		padding: 0.4rem;
		border-bottom: 1px solid var(--color-border-subtle);
		vertical-align: top;
	}
	small {
		display: block;
		font-variant-numeric: tabular-nums;
	}
	.change td:first-child {
		border-left: 3px solid var(--color-status-warn);
	}
</style>
