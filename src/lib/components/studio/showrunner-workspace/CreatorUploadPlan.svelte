<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { z } from 'zod';
	import { SvelteSet } from 'svelte/reactivity';

	let { plan }: { plan: string } = $props();
	const source = $derived(
		JSON.parse(plan) as {
			title: string;
			creatorEmail: string;
			creatorName: string;
			expectedSha256: string;
			localPath: string;
			genre: string;
			kind: string;
		}
	);
	type Contributor = {
		id: number;
		creatorName: string;
		creatorEmail: string;
		percentage?: number;
		role: 'featured' | 'collaborator';
	};
	const email = z.string().email().max(254);
	let nextId = 0;
	let guests = $state<Contributor[]>([]);
	let reviewer = $state('');
	const draft = $derived.by(() => {
		const { creatorName, creatorEmail, ...media } = source;
		const assignTo = reviewer.trim().toLowerCase();
		if (assignTo && !email.safeParse(assignTo).success) {
			return { error: 'Enter a valid reviewer email or leave the assignment empty.' };
		}
		const seen = new SvelteSet([creatorEmail.trim().toLowerCase()]);
		const allocations = [];
		let remaining = 10000;
		for (const guest of guests) {
			const address = guest.creatorEmail.trim().toLowerCase();
			if (!guest.creatorName.trim() || !email.safeParse(address).success) {
				return { error: 'Give every contributor a name and email.' };
			}
			if (seen.has(address)) return { error: 'Use each creator email only once.' };
			seen.add(address);
			const raw = (guest.percentage ?? 0) * 100;
			const shares = Math.round(raw);
			if (!Number.isFinite(raw) || shares <= 0 || Math.abs(raw - shares) > 1e-7) {
				return { error: 'Use positive shares with up to two decimal places.' };
			}
			remaining -= shares;
			allocations.push({
				creatorName: guest.creatorName.trim(),
				creatorEmail: address,
				shares,
				role: guest.role
			});
		}
		if (remaining < 1) return { error: 'Leave at least 0.01% for the primary creator.' };
		const credit = guests.length
			? {
					allocations: [
						{ creatorName, creatorEmail, shares: remaining, role: 'primary' },
						...allocations
					]
				}
			: { creatorName, creatorEmail };
		return {
			primary: (remaining / 100).toFixed(2),
			request: JSON.stringify(
				{ ...media, ...credit, ...(assignTo ? { assignTo } : {}), dryRun: true },
				null,
				2
			)
		};
	});
</script>

<details open>
	<summary>Prepare creator registration</summary>
	<p>{source.title} · {source.localPath}</p>
	<div class="credit-row">
		<strong>Primary · {source.creatorName}</strong>
		<span>{source.creatorEmail}</span>
		<output aria-label="Primary creator share"
			>{draft.primary ? draft.primary + '%' : 'Check shares'}</output
		>
	</div>
	{#each guests as guest, index (guest.id)}
		<fieldset>
			<legend>Contributor {index + 2}</legend>
			<label>Name <input maxlength="200" bind:value={guest.creatorName} /></label>
			<label>Email <input type="email" maxlength="254" bind:value={guest.creatorEmail} /></label>
			<label
				>Share (%) <input
					type="number"
					min="0.01"
					max="99.99"
					step="0.01"
					bind:value={guest.percentage}
				/></label
			>
			<label
				>Role
				<select bind:value={guest.role}>
					<option value="collaborator">Collaborator</option>
					<option value="featured">Featured</option>
				</select>
			</label>
			<button type="button" onclick={() => (guests = guests.filter((row) => row.id !== guest.id))}
				>Remove contributor</button
			>
		</fieldset>
	{/each}
	<button
		type="button"
		disabled={guests.length >= 99}
		onclick={() =>
			guests.push({ id: ++nextId, creatorName: '', creatorEmail: '', role: 'collaborator' })}
	>
		Add contributor
	</button>
	<label
		>Assign reviewer by email (optional)
		<input type="email" maxlength="254" bind:value={reviewer} />
	</label>
	<p role="status">
		{draft.error ??
			'Total 100% · The primary creator receives the remainder. Reviewers receive no share.'}
	</p>
	{#if draft.request}
		<p>
			Confirm the agreed split and creator emails. Set the Showrunner MCP upload root to the intake
			folder and use this dry run with <code>showrunner_upload_media</code>.
		</p>
		<textarea aria-label="Showrunner upload dry run" readonly rows="9" value={draft.request}
		></textarea>
		<p>
			Nothing has been registered. Registry resolves creator identities and may invite new members
			on a live submission.
		</p>
	{/if}
</details>

<style>
	details,
	fieldset {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	details {
		width: 100%;
		text-align: left;
		color: var(--color-text-secondary);
	}
	summary,
	button {
		cursor: pointer;
		color: var(--color-text-primary);
	}
	summary,
	strong,
	output {
		font-weight: var(--weight-semibold);
	}
	p,
	label,
	.credit-row,
	fieldset {
		margin: var(--space-3) 0;
	}
	fieldset,
	.credit-row,
	label {
		display: grid;
		gap: var(--space-2);
	}
	fieldset,
	button,
	input,
	select,
	textarea {
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		padding: var(--space-2);
		background: var(--color-surface-sunken);
		color: var(--color-text-primary);
	}
	input,
	select,
	textarea {
		min-width: 0;
		width: 100%;
		box-sizing: border-box;
	}
	textarea {
		font-family: var(--font-mono);
		font-size: var(--text-caption);
	}
</style>
