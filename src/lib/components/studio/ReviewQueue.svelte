<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onMount } from 'svelte';

	import type { FixtureReviewDecision, FixtureSubmission } from '$lib/intake/contracts';
	import {
		filterReviewQueue,
		reviewQueueLabel,
		reviewQueueState,
		type ReviewQueueFilter,
		type ReviewQueueItem
	} from '$lib/review-queue/contracts';
	import { Badge, Button } from '$lib/components/ui';
	import { errorMessage } from '$lib/studio/shared';
	import { releaseMediaOnDestroy } from '$lib/studio/media-cleanup';

	interface Props {
		embedded?: boolean;
	}

	let { embedded = false }: Props = $props();

	let items = $state<ReviewQueueItem[]>([]);
	let selectedId = $state('');
	let filter = $state<ReviewQueueFilter>('all');
	let latestBatchOnly = $state(false);
	let loading = $state(true);
	let working = $state(false);
	let loadError = $state('');
	let notes = $state('');
	let reasonCode = $state('brand-fit');
	let timecodeText = $state('');
	let announcement = $state('Loading clips for review…');
	let revisionBusy = $state(false);
	let rawVideoError = $state(false);
	let rawVideoRetry = $state(0);
	let deliveryVideoError = $state(false);
	let deliveryVideoRetry = $state(0);

	const visibleItems = $derived(filterReviewQueue(items, filter, latestBatchOnly));
	const selected = $derived(
		visibleItems.find((item) => item.job.id === selectedId) ?? visibleItems[0] ?? null
	);
	const selectedFeedback = $derived(
		selected?.latestReview?.decision === 'needs-work' ? selected.latestReview : null
	);
	const readyCount = $derived(items.filter((item) => reviewQueueState(item) === 'ready').length);
	const attentionCount = $derived(
		items.filter((item) => reviewQueueState(item) === 'needs-work').length
	);
	const processingCount = $derived(
		items.filter((item) => reviewQueueState(item) === 'processing').length
	);
	const verdict = $derived.by(() => {
		if (loading && items.length === 0)
			return { label: 'CHECKING QUEUE', next: 'Loading the durable queue…' };
		if (loadError && items.length === 0)
			return {
				label: 'QUEUE UNAVAILABLE',
				next: 'Retry once the local control plane is reachable.'
			};
		if (items.length === 0)
			return {
				label: 'NO CANDIDATES',
				next: 'Import or generate a source in Studio, then finish it.'
			};
		if (readyCount > 0)
			return { label: 'REVIEW REQUIRED', next: 'Accept or reject the top ready candidate.' };
		if (attentionCount > 0)
			return { label: 'CHANGES NEEDED', next: 'Resolve the candidates marked Needs work.' };
		if (processingCount > 0)
			return { label: 'PROCESSING', next: 'Wait for processing to finish, then review.' };
		return { label: 'QUEUE CLEAR', next: 'No candidate needs an operator decision.' };
	});

	$effect(() => {
		const resolved = selected;
		if (resolved && resolved.job.id !== selectedId) choose(resolved);
	});

	$effect(() => {
		void selected?.job.rawArtifact?.mediaUrl;
		rawVideoError = false;
		rawVideoRetry = 0;
	});

	$effect(() => {
		void selected?.job.deliveryArtifact?.mediaUrl;
		deliveryVideoError = false;
		deliveryVideoRetry = 0;
	});

	onMount(() => {
		void load();
		const timer = window.setInterval(() => void load(false), 5_000);
		return () => window.clearInterval(timer);
	});

	async function load(showLoading = true): Promise<void> {
		if (showLoading) loading = true;
		try {
			const response = await fetch('/api/local/reviews');
			const body = (await response.json()) as {
				data?: { items?: ReviewQueueItem[] };
				error?: { message?: string };
			};
			if (!response.ok || !Array.isArray(body.data?.items))
				throw new Error(errorMessage(body, 'The review action did not complete.'));
			items = body.data.items;
			loadError = '';
		} catch (error) {
			loadError = error instanceof Error ? error.message : 'The review queue is unavailable.';
			announcement = loadError;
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
			if (!response.ok) throw new Error(errorMessage(body, 'The review action did not complete.'));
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
			if (!response.ok) throw new Error(errorMessage(body, 'The review action did not complete.'));
			announcement = 'The exact delivery digest is approved and preserved in the queue.';
			await load(false);
		} catch (error) {
			announcement = error instanceof Error ? error.message : 'Approval could not be saved.';
		} finally {
			working = false;
		}
	}

	/**
	 * Create a successor revision from the selected Needs-work feedback. The
	 * creative change is the feedback note appended to the prompt, so the server
	 * can prove the revision is new work rather than a re-run.
	 */
	async function createRevision(): Promise<void> {
		if (!selected || revisionBusy) return;
		const feedback = selectedFeedback;
		if (!feedback) {
			announcement = 'Record Needs work feedback with a note before creating a revision.';
			return;
		}
		const submission: FixtureSubmission = {
			mode: 'fixture',
			projectId: selected.job.projectId,
			briefRevision: selected.job.briefRevision + 1,
			prompt:
				`${selected.job.prompt}\n\nRevision ${selected.job.briefRevision + 1} instructions: ${feedback.notes}`.trim(),
			output: {
				resolution: selected.job.resolution,
				aspectRatio: selected.job.aspectRatio,
				durationSeconds: selected.job.durationSeconds
			},
			finishing: selected.job.finishing,
			referencesRightsComplete: true,
			spendApproval: { approved: true, amountUsd: 0, currency: 'USD' }
		};
		revisionBusy = true;
		try {
			const response = await fetch(
				`/api/local/generations/${encodeURIComponent(selected.job.id)}/revisions`,
				{
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ submission, feedbackId: feedback.id })
				}
			);
			const body = (await response.json()) as {
				data?: { job?: { id?: string }; duplicate?: boolean };
				message?: string;
			};
			if (!response.ok) throw new Error(errorMessage(body, 'The revision could not be created.'));
			announcement = body.data?.duplicate
				? 'That revision already exists; the existing candidate is shown in the queue.'
				: `Revision created${body.data?.job?.id ? ` (${body.data.job.id.slice(0, 16)}…)` : ''}. It returns to the queue when processed.`;
			await load(false);
		} catch (error) {
			announcement = error instanceof Error ? error.message : 'The revision could not be created.';
		} finally {
			revisionBusy = false;
		}
	}

	const SOURCE_SYSTEM_LABEL: Record<string, string> = {
		showrunner: 'Showrunner',
		upload: 'Upload',
		'watched-folder': 'Watched folder'
	};

	function sourceSystemLabel(value: string | undefined): string {
		return value ? (SOURCE_SYSTEM_LABEL[value] ?? value.replaceAll('_', ' ')) : 'Studio generation';
	}

	function decisionLabel(decision: string): string {
		const spaced = decision.replaceAll('-', ' ');
		return spaced.charAt(0).toUpperCase() + spaced.slice(1);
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
	{#if !embedded}
		<title>Review Queue · Showrunner Media Studio</title>
		<meta
			name="description"
			content="Review source and finished media, record append-only feedback, and continue revisions."
		/>
	{/if}
</svelte:head>

<section class="review-shell" class:embedded aria-label="Review queue">
	{#if embedded}<h1 class="sr-only">Candidate Review</h1>{/if}
	{#if !embedded}
		<header class="review-header">
			<div>
				<p class="eyebrow">SHOWRUNNER MEDIA STUDIO · ATTENTION QUEUE</p>
				<h1>Candidate Review</h1>
				<p>
					Compare the source with the finished master, preserve feedback history, and approve exact
					bytes.
				</p>
			</div>
		</header>
	{/if}

	<section
		class="summary compact-status-bar"
		class:ready={verdict.label === 'QUEUE CLEAR'}
		class:blocked={verdict.label === 'REVIEW REQUIRED' ||
			verdict.label === 'CHANGES NEEDED' ||
			verdict.label === 'QUEUE UNAVAILABLE'}
		aria-label="Queue summary and filters"
	>
		<div class="verdict-inline" role="status">
			<strong class="verdict-badge">{verdict.label}</strong>
			<span class="verdict-stats">
				<span class:zero={items.length === 0}>{items.length} candidates</span> ·
				<span class:zero={readyCount === 0}>{readyCount} ready</span> ·
				<span class:zero={attentionCount === 0}>{attentionCount} need work</span> ·
				<span class:zero={processingCount === 0}>{processingCount} processing</span>
			</span>
			<span class="verdict-next">Next: {verdict.next}</span>
		</div>
		<div class="summary-controls">
			<label class="filter-inline">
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
		</div>
	</section>

	{#if loadError}<p class="load-error" role="alert">{loadError}</p>{/if}

	{#if loading && items.length === 0}
		<p class="empty" aria-live="polite">Loading the durable queue…</p>
	{:else if items.length === 0}
		{#if !loadError}
			<section class="empty">
				<h2>No processed candidates yet</h2>
				<p>Finish a cleared clip in AI Bumper, then come back to review it here.</p>
			</section>
		{/if}
	{:else}
		<p class="showing">
			Showing {visibleItems.length} of {items.length} candidates
			{#if filter !== 'all' || latestBatchOnly}· filtered view{/if}
		</p>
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
							<p class="eyebrow">{sourceSystemLabel(selected.job.intake?.sourceSystem)}</p>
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
								{#if rawVideoError}
									<div class="media-empty media-error" role="status">
										<p>Source video stream could not be loaded or decoded.</p>
										<Button
											variant="secondary"
											onclick={() => {
												rawVideoError = false;
												rawVideoRetry += 1;
											}}>Retry playback</Button
										>
									</div>
								{:else}
									{#key `${selected.job.rawArtifact.mediaUrl}:${rawVideoRetry}`}
										<video
											use:releaseMediaOnDestroy
											controls
											preload="metadata"
											src={selected.job.rawArtifact.mediaUrl}
											onerror={() => {
												rawVideoError = true;
											}}
										>
											<track kind="captions" />
										</video>
									{/key}
								{/if}
								<code>{selected.job.rawArtifact.sha256}</code>
							{:else}
								<p class="media-empty">No separate source asset is attached to this candidate.</p>
							{/if}
						</article>
						<article>
							<h3>Finished delivery</h3>
							{#if selected.job.deliveryArtifact}
								{#if deliveryVideoError}
									<div class="media-empty media-error" role="status">
										<p>Finished delivery stream could not be loaded or decoded.</p>
										<Button
											variant="secondary"
											onclick={() => {
												deliveryVideoError = false;
												deliveryVideoRetry += 1;
											}}>Retry playback</Button
										>
									</div>
								{:else}
									{#key `${selected.job.deliveryArtifact.mediaUrl}:${deliveryVideoRetry}`}
										<video
											use:releaseMediaOnDestroy
											controls
											preload="metadata"
											src={selected.job.deliveryArtifact.mediaUrl}
											onerror={() => {
												deliveryVideoError = true;
											}}
										>
											<track kind="captions" />
										</video>
									{/key}
								{/if}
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
								variant="primary"
								disabled={working || !selected.job.deliveryArtifact || Boolean(selected.approval)}
								onclick={() => void approve()}>Approve exact master</Button
							>
							<Button
								variant="secondary"
								disabled={working || revisionBusy || !selectedFeedback}
								title={selectedFeedback
									? 'Create a successor revision from the selected Needs-work feedback'
									: 'Record Needs work feedback with a note first'}
								onclick={() => void createRevision()}
							>
								{revisionBusy ? 'Creating revision…' : 'Create revision'}
							</Button>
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
										<strong>{decisionLabel(event.decision)}</strong>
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
</section>

<style>
	.review-shell {
		min-height: 100vh;
		padding: clamp(1rem, 3vw, 2.5rem);
		background:
			radial-gradient(circle at 15% 0%, var(--color-accent-signal-soft), transparent 30rem),
			var(--color-surface-bg);
		color: var(--color-text-primary);
		font-family: var(--font-sans);
	}
	.review-shell.embedded {
		min-height: 0;
		flex: 1;
		height: 100%;
		padding: 0.75rem 1rem;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		background: var(--color-surface-bg);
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
		color: var(--color-accent-signal);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
	}
	.summary.compact-status-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		margin: 0 0 0.75rem;
		padding: 0.55rem 0.85rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-card);
		flex-wrap: wrap;
		flex-shrink: 0;
	}
	.summary.compact-status-bar.ready {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
	}
	.summary.compact-status-bar.blocked {
		border-color: var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
	}
	.verdict-inline {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.5rem 0.75rem;
	}
	.verdict-badge {
		font-size: var(--text-xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
		color: var(--color-text-primary);
	}
	.summary-controls {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		flex-wrap: wrap;
	}
	.filter-inline {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}
	.filter-inline select {
		width: auto;
		padding: 0.35rem 0.55rem;
	}
	.verdict-stats,
	.verdict-next {
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
	}
	.zero {
		color: var(--color-text-muted);
		font-weight: 500;
	}
	.load-error {
		margin: 0.75rem 0 0;
		padding: 0.6rem 0.8rem;
		border: 1px solid var(--color-status-danger-border);
		border-radius: var(--radius-md);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
		font-size: var(--text-sm);
	}
	.showing {
		margin: 0.25rem 0 0.75rem;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}
	.summary > div {
		min-width: 7rem;
	}
	.summary strong,
	.summary span {
		display: block;
	}
	.summary strong {
		font-size: var(--text-xl);
	}
	.summary span,
	.queue span,
	.candidate-heading p,
	.history span {
		color: var(--color-text-muted);
		font-size: var(--text-sm);
	}
	.summary label {
		margin-left: auto;
	}
	.summary select,
	.review-controls input,
	.review-controls textarea {
		box-sizing: border-box;
		width: 100%;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface-inset);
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
		flex: 1;
		min-height: 0;
	}
	.review-shell.embedded .review-workspace {
		align-items: stretch;
		overflow: hidden;
	}
	.queue {
		position: sticky;
		top: 1rem;
		width: min(22rem, 32vw);
		max-height: calc(100vh - 8rem);
		overflow: auto;
	}
	.review-shell.embedded .queue {
		position: static;
		max-height: none;
		height: 100%;
		flex-shrink: 0;
	}
	.review-shell.embedded :global(.candidate) {
		flex: 1;
		min-width: 0;
		height: 100%;
		overflow-y: auto;
	}
	.queue button {
		display: grid;
		width: 100%;
		gap: 0.35rem;
		margin-bottom: 0.55rem;
		padding: 0.9rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-card);
		color: inherit;
		text-align: left;
		cursor: pointer;
	}
	.queue button.active {
		border-color: var(--color-accent-signal);
		background: var(--color-accent-signal-soft);
	}
	.candidate {
		flex: 1;
		min-width: 0;
		padding: clamp(1rem, 2vw, 1.5rem);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-xl);
		background: var(--color-surface-card);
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
		border-radius: var(--radius-lg);
		background: var(--color-surface-sunken);
	}
	.media-empty {
		display: grid;
		place-items: center;
		padding: 1rem;
		color: var(--color-text-muted);
		text-align: center;
	}
	.media-error {
		align-content: center;
		gap: var(--space-2);
		border: 1px solid var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
	}
	.media-error p {
		margin: 0;
	}
	code {
		display: block;
		margin-top: 0.4rem;
		overflow: hidden;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		text-overflow: ellipsis;
	}
	.review-controls,
	.history {
		margin-top: 1rem;
		padding: 1rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-raised);
	}
	.review-controls label {
		display: grid;
		gap: 0.35rem;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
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
		border: 1px dashed var(--color-border-subtle);
		border-radius: var(--radius-xl);
		color: var(--color-text-muted);
		text-align: center;
	}
	.announcement {
		margin-top: 1rem;
		color: var(--color-text-secondary);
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

	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}
</style>
