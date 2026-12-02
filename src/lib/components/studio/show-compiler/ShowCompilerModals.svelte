<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type {
		CompilationRecord,
		CompPlanSummary,
		ProgrammingIssue,
		RenderQueueJob,
		ShowrunnerPlaylistResult
	} from '$lib/show-compiler/client';
	import { formatDuration, showCompilerApi } from '$lib/show-compiler/client';

	export type ActiveCompilerModal =
		| null
		| { kind: 'create' }
		| { kind: 'audit'; issues: ProgrammingIssue[]; deliveryIssues: Array<{ code: string; message: string }> }
		| { kind: 'render'; purpose: 'broadcast' | 'review' }
		| { kind: 'queue'; jobs: RenderQueueJob[] }
		| { kind: 'playlist'; data: ShowrunnerPlaylistResult; handoff: boolean }
		| {
				kind: 'conflict';
				conflicts: Array<{ id: string; local: CompilationRecord; latest: CompilationRecord }>;
		  };

	interface Props {
		modal: ActiveCompilerModal;
		comps: CompilationRecord[];
		planByCompId: Map<string, CompPlanSummary>;
		activeCompId: string | null;
		approvalPending?: boolean;
		busy?: boolean;
		statusMessage?: string;
		onClose: () => void;
		onCreateCompilation: (title: string) => Promise<void>;
		onStartRender: (opts: {
			comps: string[];
			purpose: 'broadcast' | 'review';
			audio: boolean;
			video: boolean;
		}) => Promise<void>;
		onRefreshQueue: () => Promise<void>;
		onRemoveJob: (log: string) => Promise<void>;
		onPlayRendered: (compId: string, purpose: 'broadcast' | 'review') => void;
		onOpenHandoff: (compId: string) => Promise<void>;
		onResolveConflict: (keepLocal: boolean) => Promise<void>;
	}

	let {
		modal,
		comps,
		planByCompId,
		activeCompId,
		approvalPending = false,
		busy = false,
		statusMessage = '',
		onClose,
		onCreateCompilation,
		onStartRender,
		onRefreshQueue,
		onRemoveJob,
		onPlayRendered,
		onOpenHandoff,
		onResolveConflict
	}: Props = $props();

	let newTitle = $state('');
	let selectedRenderComps = $state<string[]>([]);
	let videoReencode = $state(false);

	$effect(() => {
		if (modal?.kind === 'create') {
			newTitle = '';
		} else if (modal?.kind === 'render') {
			videoReencode = false;
			if (activeCompId && planByCompId.get(activeCompId)?.planned) {
				selectedRenderComps = [activeCompId];
			} else {
				selectedRenderComps = comps
					.filter((c) => planByCompId.get(c.id)?.planned)
					.slice(0, 1)
					.map((c) => c.id);
			}
		}
	});

	function toggleRenderComp(compId: string) {
		if (selectedRenderComps.includes(compId)) {
			selectedRenderComps = selectedRenderComps.filter((id) => id !== compId);
		} else {
			selectedRenderComps = [...selectedRenderComps, compId];
		}
	}

	function handleKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape' && modal) {
			event.preventDefault();
			onClose();
		}
	}

	function downloadRundownJson(data: ShowrunnerPlaylistResult) {
		const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
		const url = URL.createObjectURL(blob);
		const link = document.createElement('a');
		link.href = url;
		link.download = `${data.compId}-programme-cues.json`;
		link.click();
		URL.revokeObjectURL(url);
	}
</script>

<svelte:window onkeydown={handleKeydown} />

{#if modal}
	<div class="backdrop" role="presentation" onclick={onClose}>
		<div
			class="dialog"
			role="dialog"
			aria-modal="true"
			aria-label={modal.kind === 'create'
				? 'New Compilation'
				: modal.kind === 'audit'
					? 'Programming audit'
					: modal.kind === 'render'
						? 'Render compilation'
						: modal.kind === 'queue'
							? 'Render queue'
							: modal.kind === 'playlist'
								? 'Showrunner playlist'
								: 'Save conflict'}
			tabindex="-1"
			onclick={(e) => e.stopPropagation()}
			onkeydown={(e) => e.stopPropagation()}
		>
			{#if modal.kind === 'create'}
				<header class="dialog-header">
					<h3>New Compilation</h3>
					<button type="button" class="btn-ghost" onclick={onClose}>Close</button>
				</header>
				<form
					class="dialog-body"
					onsubmit={(e) => {
						e.preventDefault();
						if (newTitle.trim()) void onCreateCompilation(newTitle.trim());
					}}
				>
					<label>
						<span>Show title</span>
						<input
							type="text"
							bind:value={newTitle}
							maxlength="200"
							required
							placeholder="e.g. Saturday | Night Frequency"
						/>
					</label>
					{#if statusMessage}<p class="status-note" role="status">{statusMessage}</p>{/if}
					<div class="dialog-actions">
						<button type="button" class="btn-ghost" onclick={onClose} disabled={busy}>Cancel</button>
						<button type="submit" class="btn-primary" disabled={busy || !newTitle.trim()}>
							{busy ? 'Creating…' : 'Create compilation'}
						</button>
					</div>
				</form>
			{:else if modal.kind === 'audit'}
				<header class="dialog-header">
					<h3>Programming Audit</h3>
					<button type="button" class="btn-ghost" onclick={onClose}>Close</button>
				</header>
				<div class="dialog-body">
					<h4>Programming Findings ({modal.issues.length})</h4>
					{#if modal.issues.length === 0}
						<p class="ok-note">No programming issues found.</p>
					{:else}
						<ul class="issue-list">
							{#each modal.issues as issue, i (`${issue.code}-${i}`)}
								<li class:warn={issue.code === 'programming_source_repeated' || issue.severity === 'warning'}>
									<strong>{issue.code}</strong>: {issue.message}
								</li>
							{/each}
						</ul>
					{/if}
					<h4>Before Broadcaster Delivery ({modal.deliveryIssues.length})</h4>
					{#if modal.deliveryIssues.length === 0}
						<p class="ok-note">All delivery DIDs and review states are ready.</p>
					{:else}
						<ul class="issue-list">
							{#each modal.deliveryIssues as issue, i (`${issue.code}-${i}`)}
								<li class="warn"><strong>{issue.code}</strong>: {issue.message}</li>
							{/each}
						</ul>
					{/if}
				</div>
			{:else if modal.kind === 'render'}
				<header class="dialog-header">
					<h3>{modal.purpose === 'review' ? 'Render Review Preview' : 'Render Broadcast Master'}</h3>
					<button type="button" class="btn-ghost" onclick={onClose}>Close</button>
				</header>
				<div class="dialog-body">
					<p class="spec-note">
						House master spec: 1080p SDR BT.709 H.264 @ 30 fps · −23 LUFS integrated · ≤ −2 dBTP ·
						48 kHz 256 kb/s AAC-LC.
					</p>
					{#if modal.purpose === 'broadcast' && approvalPending}
						<p class="error-note" role="alert">
							Running order approval is pending (`DJ_SETS_APPROVAL_PENDING=1`). Broadcast renders are locked.
						</p>
					{/if}
					<div class="comp-checklist">
						{#each comps as comp (comp.id)}
							{@const summary = planByCompId.get(comp.id)}
							{@const blocked =
								!summary?.planned ||
								(summary?.technicalIssues?.length ?? 0) > 0 ||
								(modal.purpose === 'broadcast' && approvalPending)}
							<label class="check-row" class:disabled={blocked}>
								<input
									type="checkbox"
									checked={selectedRenderComps.includes(comp.id)}
									disabled={blocked}
									onchange={() => toggleRenderComp(comp.id)}
								/>
								<span>
									<strong>{comp.title || comp.name}</strong> ({comp.id}) ·
									{formatDuration(summary?.runtimeSeconds)}
									{#if summary?.matchesRender} · up to date{/if}
									{#if !summary?.planned} · empty/unplanned{/if}
								</span>
							</label>
						{/each}
					</div>
					{#if modal.purpose === 'broadcast'}
						<label class="check-row">
							<input type="checkbox" bind:checked={videoReencode} />
							<span>Video mastering re-encode (libx264 CRF 18 slow; leave off for stream copy)</span>
						</label>
					{/if}
					{#if statusMessage}<p class="status-note" role="status">{statusMessage}</p>{/if}
					<div class="dialog-actions">
						<button type="button" class="btn-ghost" onclick={onClose}>Cancel</button>
						<button
							type="button"
							class="btn-primary"
							disabled={busy || selectedRenderComps.length === 0}
							onclick={() =>
								void onStartRender({
									comps: selectedRenderComps,
									purpose: modal.purpose,
									audio: true,
									video: modal.purpose === 'broadcast' && videoReencode
								})}
						>
							{busy ? 'Starting…' : `Start ${modal.purpose} render (${selectedRenderComps.length})`}
						</button>
					</div>
				</div>
			{:else if modal.kind === 'queue'}
				<header class="dialog-header">
					<h3>Render Queue ({modal.jobs.length})</h3>
					<div class="header-actions">
						<button type="button" class="btn-ghost" onclick={() => void onRefreshQueue()}>Refresh</button>
						<button type="button" class="btn-ghost" onclick={onClose}>Close</button>
					</div>
				</header>
				<div class="dialog-body">
					{#if modal.jobs.length === 0}
						<p class="spec-note">No render jobs recorded yet.</p>
					{:else}
						<ul class="queue-list">
							{#each modal.jobs as job (job.log)}
								<li class="queue-row">
									<div>
										<strong>{job.comps.join(', ')}</strong>
										<span class="badge" data-status={job.status}>{job.status}</span>
										<span class="badge">{job.purpose ?? 'broadcast'}</span>
										<div class="meta-line">{job.at}</div>
										{#if job.detail}<div class="detail-line">{job.detail}</div>{/if}
									</div>
									<div class="row-actions">
										{#if job.status === 'complete' && job.comps[0]}
											<button
												type="button"
												class="btn-ghost"
												onclick={() => onPlayRendered(job.comps[0], job.purpose ?? 'broadcast')}
											>
												Play
											</button>
											<button
												type="button"
												class="btn-ghost"
												onclick={() => void onOpenHandoff(job.comps[0])}
											>
												Handoff
											</button>
										{/if}
										{#if job.status !== 'running'}
											<button type="button" class="btn-ghost" onclick={() => void onRemoveJob(job.log)}>
												Remove
											</button>
										{/if}
									</div>
								</li>
							{/each}
						</ul>
					{/if}
				</div>
			{:else if modal.kind === 'playlist'}
				<header class="dialog-header">
					<h3>{modal.handoff ? 'Publish Handoff' : 'Showrunner Track List'} · {modal.data.title}</h3>
					<button type="button" class="btn-ghost" onclick={onClose}>Close</button>
				</header>
				<div class="dialog-body">
					{#if modal.data.wheel}
						<div class="wheel-box">
							<label>
								<span>Verified broadcast master path</span>
								<input type="text" readonly value={modal.data.wheel.path} />
							</label>
							<p class="spec-note">
								{modal.data.wheel.integratedLufs.toFixed(1)} LUFS ·
								{modal.data.wheel.truePeakDbtp.toFixed(1)} dBTP · SHA-256
								<code>{modal.data.wheel.sha256.slice(0, 16)}…</code>
							</p>
						</div>
					{/if}
					<div class="dialog-actions left">
						<a
							class="btn-link"
							href={showCompilerApi.showrunnerCsvUrl(
								modal.data.compId,
								modal.data.revision,
								modal.data.planDigest
							)}
						>
							Download Showrunner CSV
						</a>
						<button type="button" class="btn-ghost" onclick={() => downloadRundownJson(modal.data)}>
							Download full rundown JSON
						</button>
						<a
							class="btn-link"
							href="https://musicvideoshow.ai/showrunner/playlists/builder"
							target="_blank"
							rel="noreferrer"
						>
							Open Showrunner
						</a>
					</div>
					<h4>Registered Works ({modal.data.entries.length})</h4>
					<ol class="track-list">
						{#each modal.data.entries as entry (entry.order)}
							<li>
								<strong>{entry.title}</strong> · {entry.creatorName}
								<code>{entry.contentDid}</code>
							</li>
						{/each}
					</ol>
					{#if modal.data.omitted.length > 0}
						<h4>In Programme Only ({modal.data.omitted.length})</h4>
						<ul class="issue-list">
							{#each modal.data.omitted as item, i (`${item.title}-${i}`)}
								<li class="warn">{item.title} · {item.creatorName} ({item.reason})</li>
							{/each}
						</ul>
					{/if}
				</div>
			{:else if modal.kind === 'conflict'}
				<header class="dialog-header">
					<h3>Save Conflict</h3>
					<button type="button" class="btn-ghost" onclick={onClose}>Close</button>
				</header>
				<div class="dialog-body">
					<p class="spec-note">
						Another tab or operator updated one or more compilations while you had unsaved edits.
					</p>
					{#each modal.conflicts as conflict (conflict.id)}
						<div class="conflict-card">
							<strong>{conflict.id}</strong>
							<div class="conflict-cols">
								<div>
									<h5>Your order ({conflict.local.items?.length ?? conflict.local.clipIds.length})</h5>
									<ol>
										{#each conflict.local.items ?? [] as item, i (`l-${i}`)}
											<li>{item.id.split('/').pop()}</li>
										{/each}
									</ol>
								</div>
								<div>
									<h5>Latest saved ({conflict.latest.items?.length ?? conflict.latest.clipIds.length})</h5>
									<ol>
										{#each conflict.latest.items ?? [] as item, i (`r-${i}`)}
											<li>{item.id.split('/').pop()}</li>
										{/each}
									</ol>
								</div>
							</div>
						</div>
					{/each}
					<div class="dialog-actions">
						<button type="button" class="btn-ghost" disabled={busy} onclick={() => void onResolveConflict(false)}>
							Use latest saved
						</button>
						<button type="button" class="btn-primary" disabled={busy} onclick={() => void onResolveConflict(true)}>
							Keep my edits
						</button>
					</div>
				</div>
			{/if}
		</div>
	</div>
{/if}

<style>
	.backdrop {
		position: fixed;
		inset: 0;
		background: color-mix(in srgb, var(--color-surface-bg) 75%, transparent);
		display: flex;
		align-items: center;
		justify-content: center;
		z-index: 70;
		padding: 1rem;
	}
	.dialog {
		width: min(680px, 95vw);
		max-height: 85vh;
		overflow-y: auto;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow-lg);
		color: var(--color-text-primary);
	}
	.dialog-header {
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 0.9rem 1rem;
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.dialog-header h3 {
		margin: 0;
		font-size: var(--text-md);
	}
	.header-actions {
		display: flex;
		gap: 0.5rem;
	}
	.dialog-body {
		padding: 1rem;
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
	}
	.dialog-body h4 {
		margin: 0.25rem 0 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}
	.spec-note,
	.status-note {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}
	.ok-note {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-accent-signal);
	}
	.error-note {
		margin: 0;
		padding: 0.5rem 0.65rem;
		border-radius: var(--radius-sm);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
		font-size: var(--text-xs);
	}
	label {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}
	input[type='text'] {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		color: var(--color-text-primary);
		padding: 0.45rem 0.6rem;
		font-size: var(--text-sm);
	}
	.comp-checklist {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
	}
	.check-row {
		flex-direction: row;
		align-items: center;
		gap: 0.5rem;
		color: var(--color-text-primary);
		font-size: var(--text-xs);
	}
	.check-row.disabled {
		opacity: 0.55;
	}
	.issue-list,
	.queue-list,
	.track-list {
		margin: 0;
		padding-left: 1.2rem;
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		font-size: var(--text-xs);
	}
	.issue-list li.warn {
		color: var(--color-status-warn);
	}
	.queue-list {
		list-style: none;
		padding: 0;
	}
	.queue-row {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		gap: 0.75rem;
		padding: 0.55rem 0.65rem;
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-sm);
	}
	.badge {
		display: inline-block;
		margin-left: 0.35rem;
		padding: 0.1rem 0.45rem;
		border-radius: var(--radius-full);
		font-size: var(--text-2xs);
		background: var(--color-surface-overlay);
	}
	.badge[data-status='complete'] {
		background: var(--color-accent-signal-soft);
		color: var(--color-accent-signal);
	}
	.badge[data-status='failed'] {
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}
	.meta-line,
	.detail-line {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		margin-top: 0.2rem;
		word-break: break-word;
	}
	.row-actions,
	.dialog-actions {
		display: flex;
		gap: 0.5rem;
		justify-content: flex-end;
		flex-wrap: wrap;
	}
	.dialog-actions.left {
		justify-content: flex-start;
	}
	.wheel-box {
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		padding: 0.65rem;
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
	}
	.conflict-card {
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		padding: 0.65rem;
	}
	.conflict-cols {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.75rem;
		font-size: var(--text-xs);
	}
	button,
	.btn-link {
		cursor: pointer;
		border-radius: var(--radius-sm);
		padding: 0.4rem 0.75rem;
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		border: 1px solid var(--color-border-strong);
		text-decoration: none;
		display: inline-flex;
		align-items: center;
	}
	.btn-primary {
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		border-color: var(--color-accent-interactive);
	}
	.btn-ghost,
	.btn-link {
		background: transparent;
		color: var(--color-text-secondary);
	}
</style>
