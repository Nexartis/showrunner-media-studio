<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onMount } from 'svelte';
	import type { readDirectorIntake } from '$lib/server/director-intake';
	type Snapshot = ReturnType<typeof readDirectorIntake>;
	const endpoint = '/api/local/intake/automation';
	let info = $state<Snapshot | null>(null);
	let busy = $state(false);
	let problem = $state('');
	let saved = $state('');
	let now = $state(0);
	const last = $derived(info?.last);
	const enabled = $derived(Boolean(info?.settings.enabled));
	const stale = $derived(enabled && last && now - Date.parse(last.checkedAt) > 90 * 60 * 1000);
	const options = [
		{
			id: 'enabled',
			title: 'Check every hour',
			detail:
				'Check new AIMV shares and OCME tags, update the director’s review and report arrivals in this Codex conversation.'
		},
		{
			id: 'brandAimv',
			title: 'Brand verified AIMV videos',
			detail:
				'Save the title, creator and verified handle on an internal review copy. Hold missing credits for review.'
		}
	] as const;
	async function request(settings?: Snapshot['settings']) {
		if (busy) return;
		busy = true;
		problem = '';
		saved = '';
		try {
			const response = await fetch(
				endpoint,
				settings
					? {
							method: 'POST',
							headers: { 'content-type': 'application/json' },
							body: JSON.stringify(settings)
						}
					: { cache: 'no-store' }
			);
			if (!response.ok) throw Error();
			info = await response.json();
			now = Date.now();
			if (settings) saved = 'Saved. New work will follow these settings.';
		} catch {
			problem = settings
				? 'Save failed. Reload to check which settings are active.'
				: 'Couldn’t read the local hourly check. Open the connected desktop app and try again.';
		} finally {
			busy = false;
		}
	}
	onMount(() => {
		void request();
		const timer = setInterval(() => {
			if (!document.hidden) void request();
		}, 60000);
		return () => clearInterval(timer);
	});
</script>

<section class="automation" aria-labelledby="hourly-heading" data-oaei-target="settings-automation">
	<header>
		<div>
			<p class="kicker">Private review</p>
			<h2 id="hourly-heading">Hourly intake</h2>
		</div>
		<span class="state" class:on={enabled && !stale && !!last && !problem}
			>{problem
				? 'Check connection'
				: !info
					? 'Connecting…'
					: !info.linked
						? 'Not linked'
						: !enabled
							? 'Paused'
							: stale
								? 'Check overdue'
								: last
									? 'Enabled'
									: 'Awaiting first check'}</span
		>
	</header>
	<p>
		Codex runs this check on this Mac. Keep the Mac awake, Studio and Codex running, and Synology
		connected.
	</p>
	{#if problem}<p role="alert">{problem}</p>{/if}
	{#if info && !info.linked}<p>
			The hourly task hasn’t been linked on this Mac. Its controls will appear here once connected.
		</p>{/if}
	{#if info?.linked}
		<div class="panel">
			{#each options as item (item.id)}
				{@const checked = info.settings[item.id]}
				<div class="setting">
					<div>
						<h3 id={item.id}>{item.title}</h3>
						<p id={item.id + '-description'}>{item.detail}</p>
					</div>
					<button
						class="switch"
						role="switch"
						type="button"
						aria-labelledby={item.id}
						aria-describedby={item.id + '-description'}
						aria-checked={checked}
						disabled={busy || !!problem || (item.id === 'brandAimv' && !enabled)}
						onclick={() => info && request({ ...info.settings, [item.id]: !checked })}
						><span></span></button
					>
				</div>
			{/each}
			<div class="setting">
				<div>
					<h3>OCME</h3>
					<p>
						Original previews only, including videos shared with both sources. No labels or branded
						copies.
					</p>
				</div>
				<strong class="locked">Preview only</strong>
			</div>
		</div>
		<p class="note">
			Pausing stops new hourly work. Existing jobs and the separate download queue can finish.
			Approvals, uploads and scheduling stay manual.
		</p>
		<p role="status">{saved}</p>
	{/if}
	<div class="history">
		<header>
			<h3>Last successful check</h3>
			<button type="button" class="reload" disabled={busy} onclick={() => request()}
				>{busy ? 'Loading…' : 'Reload status'}</button
			>
		</header>
		{#if last}
			<time datetime={last.checkedAt}
				>{new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
					Date.parse(last.checkedAt)
				)}</time
			>
			{#if stale}<p class="warn">
					More than 90 minutes have passed. Check the Codex task and the Synology connection.
				</p>{/if}
			<dl>
				{#each [['New arrivals', last.arrivals], ['AIMV waiting', last.awaiting], ['AIMV branded', last.branded], ['OCME previews', last.ocme], ['Review entries', last.worksheet]] as metric (metric[0])}
					<div>
						<dt>{metric[0]}</dt>
						<dd>{metric[1]}</dd>
					</div>
				{/each}
			</dl>
		{:else if info?.linked}<p>No completed check recorded yet.</p>{/if}
		{#if info?.linked}<a href="http://127.0.0.1:54866/?view=new" target="_blank" rel="noreferrer"
				>Open director review <span aria-hidden="true">↗</span></a
			>{/if}
	</div>
</section>

<style>
	.automation {
		width: min(100%, 56rem);
		margin: 0 auto;
		padding: clamp(0.85rem, 3vw, 2rem);
		color: var(--color-text-primary);
	}
	header,
	.setting {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
	}
	header {
		flex-wrap: wrap;
	}
	.kicker,
	.state,
	.locked {
		font-size: var(--text-xs);
		font-weight: 650;
	}
	.kicker {
		color: var(--color-accent-interactive);
		text-transform: uppercase;
		letter-spacing: 0.15em;
		margin: 0;
	}
	h2 {
		font-size: 1.85rem;
		letter-spacing: -0.035em;
		margin: 0.3rem 0;
	}
	h3 {
		font-size: 1rem;
		font-weight: 650;
		line-height: 1.4;
		margin: 0;
	}
	p,
	time,
	dt {
		font-size: var(--text-sm);
		color: var(--color-text-muted);
		max-width: 67ch;
		line-height: 1.55;
		margin: 0.3rem 0 0;
	}
	.state,
	.locked {
		padding: 0.35rem 0.7rem;
		border-radius: var(--radius-full);
		background: var(--color-surface-raised);
		white-space: nowrap;
	}
	.on {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}
	.locked {
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}
	.panel,
	.history {
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		border-radius: var(--radius-xl);
		margin: 1.2rem 0 0.65rem;
	}
	.setting,
	.history {
		padding: 1.25rem;
	}
	.setting + .setting {
		border-top: 1px solid var(--color-border-subtle);
	}
	button {
		cursor: pointer;
		font: inherit;
	}
	button:disabled {
		opacity: 0.55;
		cursor: default;
	}
	.switch {
		position: relative;
		flex: none;
		width: 3rem;
		height: 1.75rem;
		border-radius: var(--radius-full);
		padding: 0.25rem;
		background: var(--color-text-faint);
		border: none;
	}
	.switch span {
		display: block;
		width: 1.25rem;
		height: 1.25rem;
		border-radius: var(--radius-full);
		background: var(--color-text-primary);
	}
	.switch[aria-checked='true'] {
		background: var(--color-accent-interactive);
	}
	.switch[aria-checked='true'] span {
		margin-left: auto;
		background: var(--color-text-inverse);
	}
	.reload {
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		background: var(--color-surface-raised);
		padding: 0.45rem 0.7rem;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-strong);
	}
	dl {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(7rem, 1fr));
		gap: 0.8rem;
		margin: 1rem 0;
	}
	dd {
		font-size: 1.6rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		margin: 0.15rem 0;
	}
	.note {
		max-width: none;
	}
	a,
	[role='status'] {
		color: var(--color-accent-interactive);
		font-size: var(--text-sm);
	}
	a:hover,
	.reload:hover {
		text-decoration: underline;
	}
	[role='alert'],
	.warn {
		color: var(--color-status-warn);
	}
	@media (max-width: 480px) {
		.setting {
			padding: 0.85rem;
			gap: 0.55rem;
			flex-wrap: wrap;
		}
		.setting > div {
			flex: 1 1 9rem;
		}
	}
</style>
