<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import './studio-controls.css';
	import type {
		BroadcastChannelSummary,
		CatalogItem,
		CompilationBroadcastRecord,
		CompilationRecord,
		CompPlanSummary,
		ProgrammingIssue,
		RenderQueueJob,
		ShowrunnerPlaylistResult
	} from '$lib/show-compiler/client';
	import {
		formatDuration,
		hydrateCompilationRecord,
		showCompilerApi
	} from '$lib/show-compiler/client';

	export type ActiveCompilerModal =
		| null
		| { kind: 'create' }
		| {
				kind: 'audit';
				issues: ProgrammingIssue[];
				deliveryIssues: Array<{ code: string; message: string; compId?: string }>;
				planRefusals?: Array<{ compId: string; code: string; message: string }>;
				technicalIssues?: Array<{ compId: string; code: string; message: string }>;
				revision?: number;
				isDraft?: boolean;
		  }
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
		catalogById?: Map<string, CatalogItem>;
		planByCompId: Map<string, CompPlanSummary>;
		programmingIssues?: ProgrammingIssue[];
		activeCompId: string | null;
		approvalPending?: boolean;
		busy?: boolean;
		statusMessage?: string;
		broadcastChannels?: BroadcastChannelSummary[];
		defaultChannelId?: string | null;
		broadcastRecords?: Record<string, CompilationBroadcastRecord>;
		showrunnerBaseUrl?: string | null;
		onClose: () => void;
		onCreateCompilation: (title: string, targetMinutes?: number) => Promise<void>;
		onStartRender: (opts: {
			comps: string[];
			purpose: 'broadcast' | 'review';
			audio: boolean;
			video: boolean;
			target?: 'broadcast' | 'publication';
			autoPublish?: boolean;
			channelId?: string | null;
			channelName?: string | null;
		}) => Promise<void>;
		onOpenAudit?: () => Promise<void>;
		onOpenQueue?: () => Promise<void>;
		onOpenRender?: (purpose: 'broadcast' | 'review') => void;
		onRefreshQueue: () => Promise<void>;
		onRemoveJob: (log: string) => Promise<void>;
		onPlayRendered: (compId: string, purpose: 'broadcast' | 'review') => void;
		onOpenHandoff: (compId: string) => Promise<void>;
		onPublishToBroadcast?: (opts: {
			compId: string;
			channelId: string | null;
			channelName: string | null;
			publishToBroadcaster: boolean;
		}) => Promise<void>;
		onRefreshBroadcastStatus?: (compId: string) => Promise<void>;
		onAttachChannel?: (
			compId: string,
			channelId: string,
			channelName: string | null
		) => Promise<void>;
		onResolveConflict: (keepLocal: boolean) => Promise<void>;
	}

	let {
		modal,
		comps,
		catalogById = new Map<string, CatalogItem>(),
		planByCompId,
		programmingIssues = [],
		activeCompId,
		approvalPending = false,
		busy = false,
		statusMessage = '',
		broadcastChannels = [],
		defaultChannelId = null,
		broadcastRecords = {},
		showrunnerBaseUrl = null,
		onClose,
		onCreateCompilation,
		onStartRender,
		onOpenAudit,
		onOpenQueue,
		onOpenRender,
		onRefreshQueue,
		onRemoveJob,
		onPlayRendered,
		onOpenHandoff,
		onPublishToBroadcast,
		onRefreshBroadcastStatus,
		onAttachChannel,
		onResolveConflict
	}: Props = $props();

	let newTitle = $state('');
	let newTargetMinutes = $state(30);
	let newTitleInput = $state<HTMLInputElement | null>(null);
	let selectedRenderComps = $state<string[]>([]);
	let videoReencode = $state(false);
	let audioMaster = $state(true);
	let masterTarget = $state<'broadcast' | 'publication'>('broadcast');
	let selectedChannelId = $state('');
	let autoPublishToChannel = $state(false);
	let queueNowMs = $state(Date.now());

	// Auto-poll Render Queue and tick elapsed clock while any render job is actively running
	$effect(() => {
		if (modal?.kind !== 'queue') return;
		const hasRunning = modal.jobs.some((j) => j.status === 'running');
		if (!hasRunning) return;
		queueNowMs = Date.now();
		const tickClock = setInterval(() => {
			queueNowMs = Date.now();
		}, 1000);
		const pollQueue = setInterval(() => {
			void onRefreshQueue();
		}, 1800);
		return () => {
			clearInterval(tickClock);
			clearInterval(pollQueue);
		};
	});

	function formatElapsed(startedIso: string | undefined, nowMs: number): string {
		if (!startedIso) return 'processing…';
		const started = Date.parse(startedIso);
		if (!Number.isFinite(started)) return 'processing…';
		const secs = Math.max(0, Math.floor((nowMs - started) / 1000));
		if (secs < 60) return `${secs}s elapsed`;
		const mins = Math.floor(secs / 60);
		const rem = secs % 60;
		return `${mins}m ${String(rem).padStart(2, '0')}s elapsed`;
	}

	/** Only physical impossibility blocks a render — editorial/programming findings are advisory only. */
	function isCompRenderBlocked(compId: string): string | null {
		const summary = planByCompId.get(compId);
		if (!summary?.planned || !summary.plan)
			return summary?.refusal?.message || 'empty / add a clip first';
		if (summary.renderJob?.status === 'running') return 'render already running';
		if ((summary.technicalIssues?.length ?? 0) > 0) {
			return `${summary.technicalIssues.length} missing/unreadable source file(s)`;
		}
		return null;
	}

	function compAdvisoryCount(compId: string): number {
		return programmingIssues.filter((i) => !i.compIds?.length || i.compIds.includes(compId)).length;
	}

	function compLabel(compId: string): string {
		const c = comps.find((entry) => entry.id === compId);
		return c ? `${c.title || c.name} (${compId})` : compId;
	}

	function itemLabel(id: string): string {
		const found = catalogById.get(id);
		if (found)
			return `${found.title || found.name}${found.creatorName ? ` · ${found.creatorName}` : ''}`;
		return id.split('/').pop() ?? id;
	}

	function formatQueueTime(iso: string): string {
		const ms = Date.parse(iso);
		if (!Number.isFinite(ms)) return iso;
		return new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' }).format(
			new Date(ms)
		);
	}

	let dialogEl = $state<HTMLDivElement | null>(null);
	let lastFocusedEl: HTMLElement | null = null;

	$effect(() => {
		if (modal) {
			if (
				!lastFocusedEl &&
				typeof document !== 'undefined' &&
				document.activeElement instanceof HTMLElement
			) {
				lastFocusedEl = document.activeElement;
			}
			if (modal.kind === 'create') {
				newTitle = '';
				newTargetMinutes = 30;
				queueMicrotask(() => newTitleInput?.focus());
			} else {
				queueMicrotask(() => dialogEl?.focus());
			}
		} else if (lastFocusedEl) {
			const toRestore = lastFocusedEl;
			lastFocusedEl = null;
			queueMicrotask(() => toRestore.focus());
		}

		if (modal?.kind === 'playlist') {
			const existing = broadcastRecords[modal.data.compId];
			selectedChannelId = existing?.channelId || defaultChannelId || broadcastChannels[0]?.id || '';
		} else if (modal?.kind === 'render') {
			videoReencode = false;
			audioMaster = true;
			masterTarget = 'broadcast';
			if (activeCompId && !isCompRenderBlocked(activeCompId)) {
				selectedRenderComps = [activeCompId];
			} else {
				selectedRenderComps = comps
					.filter((c) => !isCompRenderBlocked(c.id))
					.slice(0, 1)
					.map((c) => c.id);
			}
		}
	});

	function selectAllRenderable() {
		selectedRenderComps = comps.filter((c) => !isCompRenderBlocked(c.id)).map((c) => c.id);
	}

	function toggleRenderComp(compId: string) {
		if (selectedRenderComps.includes(compId)) {
			selectedRenderComps = selectedRenderComps.filter((id) => id !== compId);
		} else {
			selectedRenderComps = [...selectedRenderComps, compId];
		}
	}

	function getFocusableControls(container: HTMLElement): HTMLElement[] {
		return Array.from(
			container.querySelectorAll<HTMLElement>(
				'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
			)
		).filter((el) => el.getClientRects().length > 0);
	}

	function handleKeydown(event: KeyboardEvent) {
		if (!modal) return;
		if (event.key === 'Escape' && !busy) {
			event.preventDefault();
			onClose();
			return;
		}
		if (event.key === 'Tab' && dialogEl) {
			const controls = getFocusableControls(dialogEl);
			if (controls.length === 0) {
				event.preventDefault();
				dialogEl.focus();
				return;
			}
			const first = controls[0]!;
			const last = controls[controls.length - 1]!;
			const active = document.activeElement;
			if (!active || !dialogEl.contains(active)) {
				event.preventDefault();
				(event.shiftKey ? last : first).focus();
			} else if (event.shiftKey && (active === first || active === dialogEl)) {
				event.preventDefault();
				last.focus();
			} else if (!event.shiftKey && active === last) {
				event.preventDefault();
				first.focus();
			}
		}
	}

	function formatPublishPhase(phase: string): string {
		const map: Record<string, string> = {
			idle: 'Ready',
			registering_playlist: 'Registering playlist',
			probing_master: 'Probing master',
			uploading_wheel: 'Uploading wheel',
			publishing_registry: 'Publishing to Registry',
			linking_wheel: 'Linking wheel',
			encoding_hls: 'Encoding HLS',
			attaching_channel: 'Attaching channel',
			ready_for_broadcast: 'HLS Ready',
			published_to_broadcaster: 'Live on Broadcaster',
			failed: 'Publish failed'
		};
		return map[phase] ?? phase.replaceAll('_', ' ');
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
	<div
		class="backdrop"
		role="presentation"
		onclick={() => {
			if (!busy) onClose();
		}}
	>
		<div
			bind:this={dialogEl}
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
			onkeydown={(e) => {
				if (e.key !== 'Escape' && e.key !== 'Tab') e.stopPropagation();
			}}
		>
			{#if modal.kind === 'create'}
				<header class="dialog-header">
					<h2>New Compilation</h2>
					<button type="button" class="btn-ghost" disabled={busy} onclick={onClose}>Close</button>
				</header>
				<form
					class="dialog-body"
					onsubmit={(e) => {
						e.preventDefault();
						if (newTitle.trim()) void onCreateCompilation(newTitle.trim(), newTargetMinutes);
					}}
				>
					<label>
						<span>Show title</span>
						<input
							bind:this={newTitleInput}
							type="text"
							bind:value={newTitle}
							maxlength="200"
							required
							placeholder="e.g. Set 1 · World Premieres Showcase"
						/>
					</label>
					<label class="target-select">
						<span>Target runtime</span>
						<select bind:value={newTargetMinutes}>
							<option value={30}>30 minutes (half-hour block)</option>
							<option value={45}>45 minutes</option>
							<option value={60}>60 minutes (full hour)</option>
						</select>
					</label>
					{#if statusMessage}<p class="status-note" role="status">{statusMessage}</p>{/if}
					<div class="dialog-actions">
						<button type="button" class="btn-ghost" onclick={onClose} disabled={busy}>Cancel</button
						>
						<button type="submit" class="btn-primary" disabled={busy || !newTitle.trim()}>
							{busy ? 'Creating…' : 'Create compilation'}
						</button>
					</div>
				</form>
			{:else if modal.kind === 'audit'}
				<header class="dialog-header">
					<div>
						<h2>Night Programming Report{modal.isDraft ? ' (Includes Unsaved Drafts)' : ''}</h2>
						{#if modal.revision !== undefined}
							<p class="spec-note">
								Revision {modal.revision} · Advisory analytics (never blocks rendering or publishing)
							</p>
						{/if}
					</div>
					<button type="button" class="btn-ghost" onclick={onClose}>Close</button>
				</header>
				<div class="dialog-body">
					{#if (modal.planRefusals?.length ?? 0) > 0}
						<h4>Empty / Unplanned Shows ({modal.planRefusals!.length})</h4>
						<ul class="issue-list">
							{#each modal.planRefusals! as ref, i (`ref-${i}`)}
								<li class="warn"><strong>{ref.compId} · {ref.code}</strong>: {ref.message}</li>
							{/each}
						</ul>
					{/if}
					{#if (modal.technicalIssues?.length ?? 0) > 0}
						<h4>Media Integrity Notes ({modal.technicalIssues!.length})</h4>
						<ul class="issue-list">
							{#each modal.technicalIssues! as issue, i (`tech-${i}`)}
								<li><strong>{issue.compId} · {issue.code}</strong>: {issue.message}</li>
							{/each}
						</ul>
					{/if}
					<h4>Programming &amp; Cross-Show Advisories ({modal.issues.length})</h4>
					{#if modal.issues.length === 0}
						<p class="ok-note">All sets look balanced with zero cross-show notes.</p>
					{:else}
						<ul class="issue-list">
							{#each modal.issues as issue, i (`${issue.code}-${i}`)}
								<li class="warn">
									<strong
										>{issue.compIds?.length
											? `${issue.compIds.join(', ')} · `
											: ''}{issue.code}</strong
									>: {issue.message}
								</li>
							{/each}
						</ul>
					{/if}
					<h4>Attribution &amp; DID Notes ({modal.deliveryIssues.length})</h4>
					{#if modal.deliveryIssues.length === 0}
						<p class="ok-note">All tracks have verified OCME DIDs and attribution metadata.</p>
					{:else}
						<ul class="issue-list">
							{#each modal.deliveryIssues as issue, i (`${issue.code}-${i}`)}
								<li class="warn">
									<strong>{issue.compId ? `${issue.compId} · ` : ''}{issue.code}</strong>: {issue.message}
								</li>
							{/each}
						</ul>
					{/if}
				</div>
			{:else if modal.kind === 'render'}
				<header class="dialog-header">
					<h2>
						{modal.purpose === 'review' ? 'Render Review Preview' : 'Render Broadcast Master'}
					</h2>
					<button type="button" class="btn-ghost" onclick={onClose}>Close</button>
				</header>
				<div class="dialog-body">
					<p class="spec-note">
						House master spec: 1080p SDR BT.709 H.264 @ 30 fps · {masterTarget === 'publication'
							? '−14 LUFS publication'
							: '−23 LUFS integrated · ≤ −2 dBTP broadcast'} · 48 kHz 256 kb/s AAC-LC.
					</p>
					{#if modal.purpose === 'broadcast' && approvalPending}
						<p class="spec-note" role="status">
							Approval status note: environment approval flag is set; you can still queue renders
							here.
						</p>
					{/if}
					<div class="batch-bar">
						<span class="spec-note">Select compilations to render &amp; master in sequence:</span>
						<div class="header-actions">
							<button type="button" class="btn-ghost" onclick={() => selectAllRenderable()}>
								Select all ready
							</button>
							<button type="button" class="btn-ghost" onclick={() => (selectedRenderComps = [])}>
								Clear
							</button>
						</div>
					</div>
					<div class="comp-checklist">
						{#each comps as comp (comp.id)}
							{@const summary = planByCompId.get(comp.id)}
							{@const blockReason = isCompRenderBlocked(comp.id)}
							{@const clipCount =
								summary?.plan?.segments.filter((s) => s.kind === 'clip').length ??
								comp.clipIds.length}
							{@const bumperCount =
								summary?.plan?.segments.filter((s) => s.kind === 'bumper').length ?? 0}
							{@const advisoryNotes = compAdvisoryCount(comp.id)}
							<label class="check-row" class:disabled={Boolean(blockReason)}>
								<input
									type="checkbox"
									checked={selectedRenderComps.includes(comp.id)}
									disabled={Boolean(blockReason)}
									onchange={() => toggleRenderComp(comp.id)}
								/>
								<span>
									<strong>{comp.title || comp.name}</strong> ({comp.id}) ·
									{clipCount} clip{clipCount === 1 ? '' : 's'}{bumperCount
										? `, ${bumperCount} bumper${bumperCount === 1 ? '' : 's'}`
										: ''} ·
									{formatDuration(summary?.runtimeSeconds)}
									{#if summary?.matchesRender}
										· {summary.exact ? 'render up to date' : 'rendered'}{/if}
									{#if blockReason}
										· <em>cannot render: {blockReason}</em>{:else if advisoryNotes > 0}
										· <em>{advisoryNotes} advisory note{advisoryNotes === 1 ? '' : 's'}</em>{/if}
								</span>
							</label>
						{/each}
					</div>
					{#if modal.purpose === 'broadcast'}
						<label class="check-row">
							<input type="checkbox" bind:checked={audioMaster} />
							<span
								>Loudness audio mastering ({masterTarget === 'publication'
									? '−14 LUFS web/publication'
									: '−23 LUFS EBU R128 broadcast'})</span
							>
						</label>
						<label class="check-row">
							<input type="checkbox" bind:checked={videoReencode} />
							<span>Video mastering re-encode (libx264 CRF 18 slow; leave off for stream copy)</span
							>
						</label>
						<label class="target-select">
							<span>Master loudness target</span>
							<select bind:value={masterTarget}>
								<option value="broadcast">Broadcast (−23 LUFS / −2 dBTP)</option>
								<option value="publication">Publication (−14 LUFS / −1 dBTP)</option>
							</select>
						</label>
						{#if masterTarget === 'broadcast'}
							<label class="check-row">
								<input
									type="checkbox"
									bind:checked={autoPublishToChannel}
									onchange={() => {
										if (autoPublishToChannel) audioMaster = true;
									}}
								/>
								<span>
									Auto-publish to {broadcastChannels.find(
										(c) =>
											c.id === (selectedChannelId || defaultChannelId || broadcastChannels[0]?.id)
									)?.name || 'Broadcaster Channel'} (register → upload → HLS → attach channel)
								</span>
							</label>
							{#if autoPublishToChannel && broadcastChannels.length > 0}
								<label class="target-select">
									<span>Target broadcaster channel</span>
									<select bind:value={selectedChannelId}>
										{#each broadcastChannels as ch (ch.id)}
											<option value={ch.id}>
												{ch.name}{ch.id === defaultChannelId ? ' (Default)' : ''}
											</option>
										{/each}
									</select>
								</label>
							{/if}
						{/if}
					{/if}
					{#if statusMessage}<p class="status-note" role="status">{statusMessage}</p>{/if}
					<div class="dialog-actions">
						{#if onOpenAudit}
							<button type="button" class="btn-ghost" onclick={() => void onOpenAudit?.()}>
								Programming audit
							</button>
						{/if}
						{#if onOpenQueue}
							<button type="button" class="btn-ghost" onclick={() => void onOpenQueue?.()}>
								Render queue
							</button>
						{/if}
						<button type="button" class="btn-ghost" onclick={onClose}>Cancel</button>
						<button
							type="button"
							class="btn-primary"
							disabled={busy || selectedRenderComps.length === 0}
							onclick={() => {
								const chosenChannelId =
									selectedChannelId || defaultChannelId || broadcastChannels[0]?.id || null;
								const chosenChannelName =
									broadcastChannels.find((c) => c.id === chosenChannelId)?.name ?? null;
								const shouldAutoPublish =
									modal.purpose === 'broadcast' &&
									masterTarget === 'broadcast' &&
									autoPublishToChannel;
								void onStartRender({
									comps: selectedRenderComps,
									purpose: modal.purpose,
									audio: modal.purpose === 'broadcast' ? audioMaster || shouldAutoPublish : true,
									video: modal.purpose === 'broadcast' && videoReencode,
									target: modal.purpose === 'broadcast' ? masterTarget : 'broadcast',
									autoPublish: shouldAutoPublish,
									channelId: shouldAutoPublish ? chosenChannelId : null,
									channelName: shouldAutoPublish ? chosenChannelName : null
								});
							}}
						>
							{busy
								? 'Starting…'
								: modal.purpose === 'broadcast' &&
									  masterTarget === 'broadcast' &&
									  autoPublishToChannel
									? `Approve, Render & Publish (${selectedRenderComps.length})`
									: `Start ${modal.purpose} render (${selectedRenderComps.length})`}
						</button>
					</div>
				</div>
			{:else if modal.kind === 'queue'}
				<header class="dialog-header">
					<h2>Render Queue ({modal.jobs.length})</h2>
					<div class="header-actions">
						{#if onOpenRender}
							<button type="button" class="btn-ghost" onclick={() => onOpenRender?.('review')}>
								New preview render
							</button>
							<button type="button" class="btn-ghost" onclick={() => onOpenRender?.('broadcast')}>
								New broadcast render
							</button>
						{/if}
						<button type="button" class="btn-ghost" onclick={() => void onRefreshQueue()}
							>Refresh</button
						>
						<button type="button" class="btn-ghost" onclick={onClose}>Close</button>
					</div>
				</header>
				<div class="dialog-body">
					{#if modal.jobs.length === 0}
						<p class="spec-note">No render jobs recorded yet.</p>
					{:else}
						<ul class="queue-list">
							{#each modal.jobs as job (job.log)}
								<li class="queue-row" class:is-running={job.status === 'running'}>
									<div class="queue-info">
										<div class="queue-head-line">
											{#if job.status === 'running'}
												<span class="processing-dot" aria-hidden="true"></span>
											{/if}
											<strong>{job.comps.map((id) => compLabel(id)).join(', ')}</strong>
											<span class="badge" data-status={job.status}>
												{job.status === 'running' ? 'Rendering…' : job.status}
											</span>
											<span class="badge">{job.purpose ?? 'broadcast'}</span>
										</div>
										<div class="meta-line">
											{formatQueueTime(job.at)}{#if job.status === 'running'}
												· {formatElapsed(job.at, queueNowMs)}{/if}
										</div>
										{#if job.status === 'running'}
											<div
												class="queue-progress-track"
												role="progressbar"
												aria-label="Render in progress"
											>
												<div class="queue-progress-indeterminate"></div>
											</div>
											<div class="detail-line">
												{job.detail ||
													'Stitching clips, normalizing broadcast loudness (−23 LUFS), and writing master MP4…'}
											</div>
										{:else if job.detail}
											<div class="detail-line">{job.detail}</div>
										{/if}
									</div>
									<div class="row-actions">
										{#if job.status === 'complete'}
											{#each job.comps as compId (compId)}
												{@const summary = planByCompId.get(compId)}
												{@const digestMatches =
													!job.digests?.[compId] ||
													!summary?.plan?.digest ||
													job.digests[compId] === summary.plan.digest}
												<button
													type="button"
													class="btn-ghost"
													onclick={() => onPlayRendered(compId, job.purpose ?? 'broadcast')}
												>
													Play{job.comps.length > 1 ? ` ${compId}` : ''}
												</button>
												{#if digestMatches && summary?.broadcastMaster?.bound}
													<button
														type="button"
														class="btn-ghost"
														onclick={() => void onOpenHandoff(compId)}
													>
														Handoff{job.comps.length > 1 ? ` ${compId}` : ''}
													</button>
												{/if}
											{/each}
										{/if}
										{#if job.status !== 'running'}
											<button
												type="button"
												class="btn-danger"
												onclick={() => void onRemoveJob(job.log)}
											>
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
					<h2>
						{modal.handoff ? 'Publish Handoff' : 'Showrunner Track List'} · {modal.data.title}
					</h2>
					<button type="button" class="btn-ghost" onclick={onClose}>Close</button>
				</header>
				<div class="dialog-body">
					{#if modal.data.wheel}
						{@const pubRec = broadcastRecords[modal.data.compId]}
						{@const pubMatchesMaster = Boolean(
							pubRec && pubRec.masterSha256 === modal.data.wheel.sha256
						)}
						{@const attachFailed = Boolean(
							pubMatchesMaster && pubRec?.channelAttachStatus === 'failed'
						)}
						{@const attachRetryable = Boolean(attachFailed && pubRec?.channelAttachRetryable)}
						{@const hlsReadyNeedsAttach = Boolean(
							pubMatchesMaster &&
							pubRec?.playlistId &&
							pubRec?.hlsStatus === 'ready' &&
							pubRec?.channelAttachStatus !== 'published'
						)}
						{@const attachTargetChannelId = selectedChannelId || pubRec?.channelId || ''}
						<div class="wheel-box">
							<div class="broadcast-pipeline-header">
								<strong>End-to-End Broadcast Delivery</strong>
								{#if pubRec && pubMatchesMaster}
									<span
										class="badge"
										data-status={pubRec.phase === 'published_to_broadcaster'
											? 'complete'
											: attachFailed || pubRec.phase === 'failed'
												? 'failed'
												: pubRec.phase === 'ready_for_broadcast'
													? 'complete'
													: ''}
									>
										{attachRetryable
											? 'Reconciling attach…'
											: attachFailed
												? 'Attach failed'
												: formatPublishPhase(pubRec.phase)}
									</span>
								{:else}
									<span class="badge">Master ready for upload</span>
								{/if}
							</div>
							<div class="pipeline-steps">
								<span class="pipe-step done">1. Rendered</span>
								<span class="pipe-step done"
									>2. Mastered ({modal.data.wheel.integratedLufs.toFixed(1)} LUFS)</span
								>
								<span class="pipe-step" class:done={Boolean(pubMatchesMaster && pubRec?.playlistId)}
									>3. Registered + DID</span
								>
								<span
									class="pipe-step"
									class:done={Boolean(pubMatchesMaster && pubRec?.wheelContentDid)}
									>4. Uploaded (RIC)</span
								>
								<span
									class="pipe-step"
									class:done={Boolean(pubMatchesMaster && pubRec?.hlsStatus === 'ready')}
								>
									5. HLS {pubMatchesMaster &&
									pubRec?.hlsPercent !== null &&
									pubRec?.hlsPercent !== undefined
										? `(${pubRec.hlsPercent}%)`
										: ''}
								</span>
								<span
									class="pipe-step"
									class:done={Boolean(
										pubMatchesMaster && pubRec?.channelAttachStatus === 'published'
									)}
								>
									6. Broadcaster {pubMatchesMaster &&
									pubRec?.channelAttachStatus === 'deferred_pending_hls'
										? '(queued)'
										: attachRetryable
											? '(reconciling)'
											: attachFailed
												? '(failed)'
												: ''}
								</span>
							</div>
							{#if pubRec && pubMatchesMaster}
								<p class="spec-note">
									<strong>{pubRec.percent}%</strong> · {pubRec.message}
									{#if pubRec.hlsStageLabel}
										· HLS: {pubRec.hlsStageLabel}{pubRec.hlsEtaLabel
											? ` (${pubRec.hlsEtaLabel})`
											: ''}{/if}
								</p>
								{#if pubRec.error}
									<p class="error-note" role={attachRetryable ? 'status' : 'alert'}>
										{pubRec.error}{#if attachRetryable}
											Studio is reconciling automatically in the background — no re-upload needed.{/if}
									</p>
								{/if}
								{#if pubRec.playlistDid || pubRec.wheelContentDid}
									<div class="meta-line">
										{#if pubRec.playlistDid}Playlist DID: <code>{pubRec.playlistDid}</code>{/if}
										{#if pubRec.wheelContentDid}
											· Wheel DID: <code>{pubRec.wheelContentDid}</code>{/if}
									</div>
								{/if}
							{/if}
							<div class="broadcast-controls">
								<label class="target-select">
									<span>Broadcaster channel</span>
									<select bind:value={selectedChannelId}>
										{#if broadcastChannels.length === 0}
											<option value="">Default Showrunner channel</option>
										{:else}
											{#each broadcastChannels as ch (ch.id)}
												<option value={ch.id}>
													{ch.name}{ch.id === defaultChannelId ? ' (Default)' : ''}
												</option>
											{/each}
										{/if}
									</select>
								</label>
								<label class="check-row">
									<input type="checkbox" bind:checked={autoPublishToChannel} />
									<span>Make available to broadcaster automatically once HLS encodes</span>
								</label>
							</div>
							<div class="dialog-actions left">
								{#if hlsReadyNeedsAttach && attachTargetChannelId && onAttachChannel}
									<button
										type="button"
										class="btn-primary"
										disabled={busy}
										onclick={() => {
											const ch = broadcastChannels.find((c) => c.id === attachTargetChannelId);
											void onAttachChannel?.(
												modal.data.compId,
												attachTargetChannelId,
												ch?.name ?? pubRec?.channelName ?? null
											);
										}}
									>
										{attachFailed ? 'Reconcile & Retry Channel Attach' : 'Attach Channel Now'}
									</button>
								{/if}
								{#if onPublishToBroadcast}
									<button
										type="button"
										class={hlsReadyNeedsAttach ? 'btn-ghost' : 'btn-primary'}
										disabled={busy ||
											Boolean(
												pubMatchesMaster &&
												pubRec &&
												![
													'failed',
													'ready_for_broadcast',
													'published_to_broadcaster',
													'encoding_hls',
													'idle'
												].includes(pubRec.phase)
											)}
										onclick={() => {
											const ch = broadcastChannels.find((c) => c.id === selectedChannelId);
											void onPublishToBroadcast?.({
												compId: modal.data.compId,
												channelId: selectedChannelId || null,
												channelName: ch?.name ?? null,
												publishToBroadcaster: autoPublishToChannel
											});
										}}
									>
										{pubMatchesMaster && pubRec?.playlistId
											? 'Re-sync / Upload Wheel'
											: autoPublishToChannel
												? 'Register, Upload & Send to Broadcaster'
												: 'Upload to Showrunner'}
									</button>
								{/if}
								{#if pubMatchesMaster && pubRec?.playlistId && onRefreshBroadcastStatus}
									<button
										type="button"
										class="btn-ghost"
										disabled={busy}
										onclick={() => void onRefreshBroadcastStatus?.(modal.data.compId)}
									>
										Refresh HLS status
									</button>
								{/if}
								{#if !hlsReadyNeedsAttach && pubMatchesMaster && pubRec?.playlistId && attachTargetChannelId && pubRec.channelAttachStatus !== 'published' && onAttachChannel}
									<button
										type="button"
										class="btn-ghost"
										disabled={busy}
										onclick={() => {
											const ch = broadcastChannels.find((c) => c.id === attachTargetChannelId);
											void onAttachChannel?.(
												modal.data.compId,
												attachTargetChannelId,
												ch?.name ?? pubRec?.channelName ?? null
											);
										}}
									>
										Attach channel now
									</button>
								{/if}
							</div>
							<label>
								<span>Verified broadcast master path (click to select)</span>
								<input
									type="text"
									readonly
									value={modal.data.wheel.path}
									onfocus={(e) => e.currentTarget.select()}
									onclick={(e) => e.currentTarget.select()}
								/>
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
							download={`${modal.data.compId}-showrunner-playlist.csv`}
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
						{#if modal.data.wheel}
							{@const rawOrigin = (
								broadcastRecords[modal.data.compId]?.showrunnerBaseUrl ||
								showrunnerBaseUrl ||
								''
							).trim()}
							{#if rawOrigin}
								{@const showrunnerOrigin = rawOrigin.replace(/\/+$/u, '')}
								<a
									class="btn-link"
									href={`${showrunnerOrigin}/showrunner/playlists/builder`}
									target="_blank"
									rel="noreferrer"
								>
									Open Showrunner
								</a>
							{/if}
						{/if}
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
								<li class="warn">
									{item.title} · {item.creatorName}
									({item.missing?.length
										? `missing ${item.missing.join(', ')}`
										: (item.reason ?? 'unregistered')})
								</li>
							{/each}
						</ul>
					{/if}
				</div>
			{:else if modal.kind === 'conflict'}
				<header class="dialog-header">
					<h2>Save Conflict</h2>
					<button type="button" class="btn-ghost" onclick={onClose}>Close</button>
				</header>
				<div class="dialog-body">
					<p class="spec-note">
						Another tab or operator updated one or more compilations while you had unsaved edits.
					</p>
					{#each modal.conflicts as conflict (conflict.id)}
						{@const localHydrated = hydrateCompilationRecord(conflict.local)}
						{@const latestHydrated = hydrateCompilationRecord(conflict.latest)}
						{@const localList = localHydrated.items ?? localHydrated.clipIds.map((id) => ({ id }))}
						{@const latestList =
							latestHydrated.items ?? latestHydrated.clipIds.map((id) => ({ id }))}
						<div class="conflict-card">
							<strong
								>{conflict.latest.title || conflict.local.title || conflict.id} ({conflict.id})</strong
							>
							<div class="conflict-cols">
								<div>
									<h5>Your order ({localList.length})</h5>
									<ol>
										{#each localList as item, i (`l-${i}`)}
											<li>{itemLabel(item.id)}</li>
										{/each}
									</ol>
								</div>
								<div>
									<h5>Latest saved ({latestList.length})</h5>
									<ol>
										{#each latestList as item, i (`r-${i}`)}
											<li>{itemLabel(item.id)}</li>
										{/each}
									</ol>
								</div>
							</div>
						</div>
					{/each}
					<div class="dialog-actions">
						<button
							type="button"
							class="btn-ghost"
							disabled={busy}
							onclick={() => void onResolveConflict(false)}
						>
							Use latest saved
						</button>
						<button
							type="button"
							class="btn-primary"
							disabled={busy}
							onclick={() => void onResolveConflict(true)}
						>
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
		background: var(--color-surface-scrim);
		display: flex;
		align-items: center;
		justify-content: center;
		z-index: var(--z-modal);
		padding: 1rem;
	}
	.dialog {
		width: min(680px, 95vw);
		max-height: 85vh;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow-lg);
		color: var(--color-text-primary);
	}
	.dialog-header {
		flex-shrink: 0;
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 0.9rem 1rem;
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.dialog-header h2 {
		margin: 0;
		font-size: var(--text-md);
		font-weight: var(--weight-bold);
	}
	.header-actions {
		display: flex;
		gap: 0.5rem;
	}
	.dialog-body {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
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
		color: var(--color-status-ok);
	}
	.error-note {
		margin: 0;
		padding: 0.5rem 0.65rem;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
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
	.queue-row.is-running {
		border-color: var(--color-accent-interactive-border);
	}
	.queue-info {
		flex: 1;
		min-width: 0;
	}
	.queue-head-line {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.4rem;
	}
	.processing-dot {
		width: 8px;
		height: 8px;
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive);
		box-shadow: var(--shadow-glow-interactive);
		animation: queue-pulse 1.2s ease-in-out infinite;
		flex-shrink: 0;
	}
	.queue-progress-track {
		position: relative;
		width: 100%;
		height: 5px;
		margin: 0.45rem 0 0.3rem;
		border-radius: var(--radius-full);
		background: var(--color-surface-inset);
		overflow: hidden;
	}
	.queue-progress-indeterminate {
		position: absolute;
		inset: 0 auto 0 0;
		width: 38%;
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive);
		animation: queue-sweep 1.35s ease-in-out infinite;
	}
	@keyframes queue-pulse {
		0%,
		100% {
			opacity: 1;
			transform: scale(1);
		}
		50% {
			opacity: 0.45;
			transform: scale(0.85);
		}
	}
	@keyframes queue-sweep {
		0% {
			transform: translateX(-110%);
		}
		100% {
			transform: translateX(300%);
		}
	}
	.track-list code {
		word-break: break-all;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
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
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}
	.badge[data-status='failed'] {
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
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
		margin-top: 0.4rem;
	}
	.conflict-cols h5 {
		margin: 0 0 0.35rem;
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		color: var(--color-text-secondary);
	}
	.conflict-cols ol {
		margin: 0;
		padding-left: 1.2rem;
		max-height: 220px;
		overflow-y: auto;
	}
	.target-select {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		width: 100%;
		gap: 0.25rem;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}
	.target-select select {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		color: var(--color-text-primary);
		padding: 0.45rem 0.6rem;
		font-size: var(--text-sm);
	}
	.batch-bar,
	.broadcast-pipeline-header {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
		flex-wrap: wrap;
	}
	.pipeline-steps {
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem;
	}
	.pipe-step {
		font-size: var(--text-2xs);
		padding: 0.16rem 0.45rem;
		border-radius: var(--radius-full);
		background: var(--color-surface-overlay);
		color: var(--color-text-muted);
		border: 1px solid var(--color-border-subtle);
	}
	.pipe-step.done {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
		border-color: var(--color-status-ok-border);
	}
	.broadcast-controls {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		padding-top: 0.25rem;
	}
</style>
