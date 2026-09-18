<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';

	import type { FixtureReviewDecision } from '$lib/intake/contracts';
	import {
		filterReviewQueue,
		reviewQueueLabel,
		reviewQueueState,
		type ReviewQueueFilter,
		type ReviewQueueItem
	} from '$lib/review-queue/contracts';
	import { Badge, Button } from '$lib/components/ui';

	interface Props {
		onNavigateStation?: (station: string) => void;
		embedded?: boolean;
	}

	let { onNavigateStation, embedded = false }: Props = $props();

	let items = $state<ReviewQueueItem[]>([]);
	let selectedId = $state('');
	let filter = $state<ReviewQueueFilter>('all');
	let latestBatchOnly = $state(false);
	let loading = $state(true);
	let working = $state(false);
	let notes = $state('');
	let reasonCode = $state('brand-fit');
	let timecodeText = $state('');
	let announcement = $state('Opening the durable review queue.');

	const visibleItems = $derived(filterReviewQueue(items, filter, latestBatchOnly));
	const selected = $derived(
		visibleItems.find((item) => item.job.id === selectedId) ?? visibleItems[0] ?? items[0]
	);
	const readyCount = $derived(items.filter((item) => reviewQueueState(item) === 'ready').length);
	const attentionCount = $derived(
		items.filter((item) => reviewQueueState(item) === 'needs-work').length
	);
	const processingCount = $derived(
		items.filter((item) => reviewQueueState(item) === 'processing').length
	);

	onMount(() => {
		void load();
		const timer = window.setInterval(() => void load(false), 5_000);
		return () => window.clearInterval(timer);
	});

	function errorMessage(value: unknown): string {
		if (!value || typeof value !== 'object') return 'The review action did not complete.';
		const body = value as {
			error?: { message?: string };
			message?: string;
			error_class?: string;
		};
		return (
			body.error?.message ??
			body.message ??
			body.error_class ??
			'The review action did not complete.'
		);
	}

	async function load(showLoading = true): Promise<void> {
		if (showLoading) loading = true;
		try {
			const response = await fetch('/api/local/reviews');
			const body = (await response.json()) as {
				data?: { items?: ReviewQueueItem[] };
				error?: { message?: string };
			};
			if (!response.ok || !Array.isArray(body.data?.items)) throw new Error(errorMessage(body));
			items = body.data.items;
			if (!selectedId && items[0]) choose(items[0]);
		} catch (error) {
			announcement = error instanceof Error ? error.message : 'The review queue is unavailable.';
		} finally {
			loading = false;
		}
	}

	function choose(item: ReviewQueueItem): void {
		selectedId = item.job.id;
		notes = item.latestReview?.notes ?? '';
		reasonCode = item.latestReview?.reasonCode ?? 'brand-fit';
		timecodeText = item.latestReview?.timecodeSec?.toString() ?? '';
	}

	async function requestFingerprint(value: unknown): Promise<string> {
		const bytes = new TextEncoder().encode(JSON.stringify(value));
		const digest = await crypto.subtle.digest('SHA-256', bytes);
		return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(
			''
		);
	}

	async function recordReview(decision: FixtureReviewDecision): Promise<void> {
		if (!selected || working) return;
		const timecodeSec = timecodeText.trim() ? Number(timecodeText) : undefined;
		if (timecodeSec !== undefined && (!Number.isFinite(timecodeSec) || timecodeSec < 0)) {
			announcement = 'Timecode must be a non-negative number of seconds.';
			return;
		}
		if (decision === 'needs-work' && !notes.trim()) {
			announcement = 'Add an actionable note before marking this candidate Needs work.';
			return;
		}
		working = true;
		try {
			const request = {
				decision,
				notes: notes.trim(),
				...(reasonCode.trim() ? { reasonCode: reasonCode.trim() } : {}),
				...(timecodeSec === undefined ? {} : { timecodeSec })
			};
			const fingerprint = await requestFingerprint({
				jobId: selected.job.id,
				outputSha256: selected.job.deliveryArtifact?.sha256,
				...request
			});
			const response = await fetch(
				`/api/local/generations/${encodeURIComponent(selected.job.id)}/reviews`,
				{
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						...request,
						idempotencyKey: `review-queue:${selected.job.id}:${fingerprint}`
					})
				}
			);
			const body = await response.json();
			if (!response.ok) throw new Error(errorMessage(body));
			announcement =
				decision === 'needs-work'
					? 'Needs-work feedback is saved without overwriting candidate history.'
					: decision === 'use-source'
						? 'The source-preferred decision is saved.'
						: 'The candidate is deferred and remains in history.';
			await load(false);
		} catch (error) {
			announcement = error instanceof Error ? error.message : 'Review feedback could not be saved.';
		} finally {
			working = false;
		}
	}

	async function approve(): Promise<void> {
		if (!selected?.job.deliveryArtifact || working) return;
		working = true;
		try {
			const response = await fetch('/api/approvals', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					jobId: selected.job.id,
					choice: {
						requestId: `approval:${selected.job.deliveryArtifact.sha256}`,
						kind: 'option',
						selection: ['approve']
					}
				})
			});
			const body = await response.json();
			if (!response.ok) throw new Error(errorMessage(body));
			announcement = 'The exact delivery digest is approved and preserved in the queue.';
			await load(false);
		} catch (error) {
			announcement = error instanceof Error ? error.message : 'Approval could not be saved.';
		} finally {
			working = false;
		}
	}

	function title(item: ReviewQueueItem): string {
		return item.job.intake?.title ?? `Candidate ${item.job.id.slice(0, 12)}`;
	}

	function badgeStatus(item: ReviewQueueItem): 'success' | 'pending' | 'error' | 'default' {
		const state = reviewQueueState(item);
		return state === 'approved'
			? 'success'
			: state === 'failed'
				? 'error'
				: state === 'ready' || state === 'needs-work'
					? 'pending'
					: 'default';
	}
</script>

<svelte:head>
	<title>Review queue · AIMVS Media Studio</title>
	<meta
		name="description"
		content="Review source and finished media, record append-only feedback, and continue revisions."
	/>
</svelte:head>

<main class="review-shell" class:embedded>
	{#if !embedded}
		<header class="review-header">
			<div>
				<p class="eyebrow">SHOWRUNNER MEDIA STUDIO · ATTENTION QUEUE</p>
				<h1>Processed candidate review</h1>
				<p>
					Compare the source with the finished master, preserve feedback history, and approve exact
					bytes.
				</p>
			</div>
			<nav class="operator-nav-switcher" aria-label="Media Studio Views">
				<button
					type="button"
					class="nav-switch-btn"
					onclick={() =>
						onNavigateStation
							? onNavigateStation('command')
							: (window.location.href = resolve('/'))}
					title="Return to Showrunner Command Center"
				>
					🛰️ Showrunner
				</button>
				<button
					type="button"
					class="nav-switch-btn"
					onclick={() =>
						onNavigateStation
							? onNavigateStation('compilation')
							: (window.location.href = resolve('/studio/compilation'))}
					title="Go to Compilation Workstation"
				>
					🎬 Compilation
				</button>
				<button
					type="button"
					class="nav-switch-btn"
					onclick={() =>
						onNavigateStation
							? onNavigateStation('downloads')
							: (window.location.href = `${resolve('/')}?station=downloads`)}
					title="Go to Downloads Manager"
				>
					⬇️ Downloads
				</button>
				<button
					type="button"
					class="nav-switch-btn"
					onclick={() =>
						onNavigateStation
							? onNavigateStation('team')
							: (window.location.href = `${resolve('/')}?station=team`)}
					title="Go to Team Management"
				>
					👥 Team
				</button>
				<button
					type="button"
					class="nav-switch-btn"
					onclick={() =>
						onNavigateStation
							? onNavigateStation('splitsheets')
							: (window.location.href = `${resolve('/')}?station=splitsheets`)}
					title="Go to Split Sheets"
				>
					📜 Split Sheets
				</button>
				<span class="nav-switch-btn active" title="Current View: Media Review Queue">📋 Review Queue</span>
			</nav>
		</header>
	{/if}

	<section class="summary" aria-label="Queue summary">
		<div><strong>{items.length}</strong><span>Candidates</span></div>
		<div><strong>{readyCount}</strong><span>Ready</span></div>
		<div><strong>{attentionCount}</strong><span>Needs work</span></div>
		<div><strong>{processingCount}</strong><span>Processing</span></div>
		<label>
			<span>Show</span>
			<select bind:value={filter}>
				<option value="all">Everything</option>
				<option value="ready">Ready to review</option>
				<option value="needs-work">Needs work</option>
				<option value="use-source">Use source</option>
				<option value="deferred">Deferred</option>
				<option value="approved">Approved</option>
				<option value="rejected">Rejected</option>
				<option value="failed">Failed</option>
				<option value="processing">Processing</option>
			</select>
		</label>
		<label class="scope-toggle">
			<input type="checkbox" bind:checked={latestBatchOnly} /> Latest intake batch
		</label>
	</section>

	{#if loading}
		<p class="empty" aria-live="polite">Loading the durable queue…</p>
	{:else if items.length === 0}
		<section class="empty">
			<h2>No processed candidates yet</h2>
			<p>Import or generate a rights-cleared source in Studio, then return here after finishing.</p>
		</section>
	{:else}
		<div class="review-workspace">
			<aside class="queue" aria-label="Candidate queue">
				{#each visibleItems as item (item.job.id)}
					<button
						type="button"
						class:active={selected?.job.id === item.job.id}
						aria-pressed={selected?.job.id === item.job.id}
						onclick={() => choose(item)}
					>
						<strong>{title(item)}</strong>
						<span>{item.job.intake?.creator ?? item.job.projectId}</span>
						<Badge status={badgeStatus(item)}>{reviewQueueLabel(item)}</Badge>
					</button>
				{/each}
				{#if visibleItems.length === 0}<p class="empty">No candidates match this view.</p>{/if}
			</aside>

			{#if selected}
				<section class="candidate" aria-label="Selected candidate review">
					<div class="candidate-heading">
						<div>
							<p class="eyebrow">{selected.job.intake?.sourceSystem ?? 'studio generation'}</p>
							<h2>{title(selected)}</h2>
							<p>
								Revision {selected.job.lineage?.version ?? selected.job.briefRevision} ·
								{selected.job.durationSeconds}s · {selected.job.deliveryArtifact?.sha256.slice(
									0,
									12
								) ?? 'processing'}
							</p>
						</div>
						<Badge status={badgeStatus(selected)}>{reviewQueueLabel(selected)}</Badge>
					</div>

					<div class="media-compare">
						<article>
							<h3>Custodied source</h3>
							{#if selected.job.rawArtifact}
								<video controls preload="metadata" src={selected.job.rawArtifact.mediaUrl}>
									<track kind="captions" />
								</video>
								<code>{selected.job.rawArtifact.sha256}</code>
							{:else}
								<p class="media-empty">No separate source asset is attached to this candidate.</p>
							{/if}
						</article>
						<article>
							<h3>Finished delivery</h3>
							{#if selected.job.deliveryArtifact}
								<video controls preload="metadata" src={selected.job.deliveryArtifact.mediaUrl}>
									<track kind="captions" />
								</video>
								<code>{selected.job.deliveryArtifact.sha256}</code>
							{:else}
								<p class="media-empty">The finished candidate is not ready yet.</p>
							{/if}
						</article>
					</div>

					<div class="review-controls">
						<label>Feedback note<textarea bind:value={notes} rows="4"></textarea></label>
						<div class="field-row">
							<label>Reason code<input bind:value={reasonCode} /></label>
							<label>Timecode, seconds<input bind:value={timecodeText} inputmode="decimal" /></label
							>
						</div>
						<div class="actions">
							<Button
								variant="danger"
								disabled={working || !selected.job.deliveryArtifact}
								onclick={() => void recordReview('needs-work')}>Needs work</Button
							>
							<Button
								variant="secondary"
								disabled={working || !selected.job.deliveryArtifact}
								onclick={() => void recordReview('use-source')}>Use source</Button
							>
							<Button
								variant="ghost"
								disabled={working || !selected.job.deliveryArtifact}
								onclick={() => void recordReview('deferred')}>Defer</Button
							>
							<Button
								variant="success"
								disabled={working || !selected.job.deliveryArtifact || Boolean(selected.approval)}
								onclick={() => void approve()}>Approve exact master</Button
							>
							<a
								class="revise-link"
								href={resolve(`/?project=${encodeURIComponent(selected.job.projectId)}`)}
								>Open project to revise</a
							>
						</div>
					</div>

					<section class="history" aria-label="Append-only review history">
						<h3>Review history</h3>
						{#if selected.reviewHistory.length === 0 && !selected.approval}
							<p>No feedback has been recorded.</p>
						{:else}
							<ol>
								{#if selected.approval}
									<li>
										<strong
											>{selected.approval.decision === 'approve' ? 'approved' : 'rejected'}</strong
										>
										<span>Receipt {selected.approval.receiptId}</span>
									</li>
								{/if}
								{#each [...selected.reviewHistory].reverse() as event (event.id)}
									<li>
										<strong>{event.decision.replace('-', ' ')}</strong>
										<span>{new Date(event.createdAt).toLocaleString()}</span>
										{#if event.timecodeSec !== undefined}<span>@ {event.timecodeSec}s</span>{/if}
										{#if event.notes}<p>{event.notes}</p>{/if}
									</li>
								{/each}
							</ol>
						{/if}
					</section>
				</section>
			{/if}
		</div>
	{/if}

	<p class="announcement" aria-live="polite">{announcement}</p>
</main>

<style>
	:global(body) {
		margin: 0;
		background: #080a0f;
		color: #f7f7f4;
		font-family:
			Inter,
			ui-sans-serif,
			system-ui,
			-apple-system,
			BlinkMacSystemFont,
			'Segoe UI',
			sans-serif;
	}
	.review-shell {
		min-height: 100vh;
		padding: clamp(1rem, 3vw, 2.5rem);
		background:
			radial-gradient(circle at 15% 0%, rgba(168, 255, 130, 0.1), transparent 30rem), #080a0f;
	}
	.review-shell.embedded {
		min-height: auto;
		padding: 1.25rem 1.75rem 3rem 1.75rem;
		height: 100%;
		overflow-y: auto;
	}
	.review-header,
	.summary,
	.review-workspace,
	.candidate-heading,
	.media-compare,
	.field-row,
	.actions {
		display: flex;
	}
	.review-header,
	.candidate-heading {
		align-items: flex-start;
		justify-content: space-between;
		gap: 1rem;
	}
	h1,
	h2,
	h3,
	p {
		margin-top: 0;
	}
	h1 {
		margin-bottom: 0.45rem;
		font-size: clamp(2rem, 4vw, 4.5rem);
		letter-spacing: -0.05em;
	}
	.eyebrow {
		margin-bottom: 0.5rem;
		color: #a8ff82;
		font-size: 0.72rem;
		font-weight: 800;
		letter-spacing: 0.15em;
	}
	.revise-link {
		border: 1px solid #454b57;
		border-radius: 999px;
		padding: 0.7rem 1rem;
		color: #f7f7f4;
		text-decoration: none;
	}
	.summary {
		align-items: end;
		gap: 0.75rem;
		margin: 2rem 0 1rem;
		padding: 1rem;
		border: 1px solid #252a35;
		border-radius: 1rem;
		background: #11141b;
		flex-wrap: wrap;
	}
	.summary > div {
		min-width: 7rem;
	}
	.summary strong,
	.summary span {
		display: block;
	}
	.summary strong {
		font-size: 1.35rem;
	}
	.summary span,
	.queue span,
	.candidate-heading p,
	.history span {
		color: #aeb4bf;
		font-size: 0.82rem;
	}
	.summary label {
		margin-left: auto;
	}
	.summary select,
	.review-controls input,
	.review-controls textarea {
		box-sizing: border-box;
		width: 100%;
		border: 1px solid #343a46;
		border-radius: 0.65rem;
		background: #090c12;
		color: inherit;
		padding: 0.65rem;
	}
	.scope-toggle {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		white-space: nowrap;
	}
	.scope-toggle input {
		width: auto;
	}
	.review-workspace {
		align-items: flex-start;
		gap: 1rem;
	}
	.queue {
		position: sticky;
		top: 1rem;
		width: min(22rem, 32vw);
		max-height: calc(100vh - 2rem);
		overflow: auto;
	}
	.queue button {
		display: grid;
		width: 100%;
		gap: 0.35rem;
		margin-bottom: 0.55rem;
		padding: 0.9rem;
		border: 1px solid #252a35;
		border-radius: 0.85rem;
		background: #11141b;
		color: inherit;
		text-align: left;
		cursor: pointer;
	}
	.queue button.active {
		border-color: #a8ff82;
		background: #172018;
	}
	.candidate {
		flex: 1;
		min-width: 0;
		padding: clamp(1rem, 2vw, 1.5rem);
		border: 1px solid #252a35;
		border-radius: 1rem;
		background: #11141b;
	}
	.media-compare {
		gap: 0.75rem;
		margin: 1.25rem 0;
	}
	.media-compare article {
		flex: 1;
		min-width: 0;
	}
	video,
	.media-empty {
		box-sizing: border-box;
		width: 100%;
		aspect-ratio: 16 / 9;
		border-radius: 0.75rem;
		background: #020305;
	}
	.media-empty {
		display: grid;
		place-items: center;
		padding: 1rem;
		color: #8c93a0;
		text-align: center;
	}
	code {
		display: block;
		margin-top: 0.4rem;
		overflow: hidden;
		color: #8c93a0;
		font-size: 0.68rem;
		text-overflow: ellipsis;
	}
	.review-controls,
	.history {
		margin-top: 1rem;
		padding: 1rem;
		border: 1px solid #252a35;
		border-radius: 0.85rem;
		background: #0c0f15;
	}
	.review-controls label {
		display: grid;
		gap: 0.35rem;
		color: #c9ced6;
		font-size: 0.82rem;
	}
	.field-row,
	.actions {
		gap: 0.65rem;
		margin-top: 0.75rem;
		flex-wrap: wrap;
	}
	.field-row label {
		flex: 1;
	}
	.history ol {
		margin: 0;
		padding-left: 1.25rem;
	}
	.history li {
		padding: 0.5rem 0;
	}
	.history li span {
		margin-left: 0.65rem;
	}
	.history li p {
		margin: 0.35rem 0 0;
	}
	.empty {
		padding: 2rem;
		border: 1px dashed #343a46;
		border-radius: 1rem;
		color: #aeb4bf;
		text-align: center;
	}
	.announcement {
		margin-top: 1rem;
		color: #cfd4dc;
	}
	@media (max-width: 800px) {
		.review-header,
		.review-workspace,
		.media-compare {
			flex-direction: column;
		}
		.queue {
			position: static;
			width: 100%;
			max-height: none;
		}
		.summary label {
			margin-left: 0;
		}
	}
</style>
