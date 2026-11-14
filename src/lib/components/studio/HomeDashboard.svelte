<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { SvelteDate } from 'svelte/reactivity';
	import { Button } from '$lib/components/ui';
	import { evaluateFinalReview, type FinalReviewReadiness } from '$lib/compilation/final-review';
	import type { CompilationDraft } from '$lib/compilation/draft';
	import { formatDuration } from '$lib/studio/shared';

	interface Props {
		onNavigateStation?: (
			station: string,
			options?: { projectId?: string; finalReview?: boolean }
		) => void;
	}
	let { onNavigateStation }: Props = $props();

	interface BrandItem {
		sourceSha256: string;
		fileName: string;
		label: { title: string; artist: string; handle: string };
		isTest: boolean;
		decision: string;
		researchStatus: string;
		research: {
			dossier?: { title: string; href: string } | null;
			sources?: Array<{ label: string; url: string }>;
		} | null;
	}
	interface BrandSummary {
		total: number;
		approved: number;
		pending: number;
		needsCorrection: number;
		held: number;
		verified: number;
		needsReview: number;
		unverified: number;
		unavailable: number;
		test: number;
	}
	interface DraftListItem {
		projectId: string;
		title: string;
		revision: number;
		clipCount: number;
		durationSeconds: number;
		holdCount: number;
	}
	interface Job {
		id: string;
		status: string;
		itemCount: number;
		completed?: number;
		failed?: number;
		progress?: number;
		outDir: string;
	}
	interface FinalWheel {
		projectId?: string;
		revision?: number;
		finalizedAt?: string;
		artifact?: {
			artifactUri?: string | null;
			sha256?: string | null;
			byteLength?: number | null;
			totalDurationSeconds?: number | null;
		} | null;
		review?: {
			schemaVersion?: number | null;
			playlistTitle?: string | null;
			genre?: string | null;
			operatorDecision?: string | null;
			curatorDecision?: string | null;
		} | null;
	}
	interface Health {
		state: 'checking' | 'ok' | 'degraded' | 'offline';
		runtime?: string;
		environment?: string;
		hardwareAcceleration?: string;
		checkedAt?: string;
	}

	let loading = $state(true);
	let error = $state('');
	let brandItems = $state<BrandItem[]>([]);
	let brandSummary = $state<BrandSummary | null>(null);
	let root = $state('');
	let manifestPath = $state<string | null>(null);
	let drafts = $state<DraftListItem[]>([]);
	let currentDraft = $state<CompilationDraft | null>(null);
	let currentRecord = $state<{ projectId: string; revision: number; sha256: string } | null>(null);
	let readiness = $state<FinalReviewReadiness | null>(null);
	let jobs = $state<Job[]>([]);
	let latestWheel = $state<FinalWheel | null>(null);
	let health = $state<Health>({ state: 'checking' });

	const realItems = $derived(brandItems.filter((item) => !item.isTest));
	const researchReviewed = $derived(
		realItems.filter((item) => ['verified', 'needs_review'].includes(item.researchStatus)).length
	);
	const readyForFinal = $derived(readiness?.ready ?? false);
	const currentDraftHolds = $derived(
		currentDraft?.clips.reduce((sum, clip) => sum + (clip.holdReasons?.length ?? 0), 0) ?? 0
	);
	const latestJob = $derived(jobs[0] ?? null);
	const weekLabel = $derived.by(() => {
		const now = new SvelteDate();
		const day = now.getDay();
		const mondayOffset = day === 0 ? -6 : 1 - day;
		const monday = new SvelteDate(now);
		monday.setDate(now.getDate() + mondayOffset);
		return `Week of ${new Intl.DateTimeFormat('en-US', {
			month: 'short',
			day: 'numeric',
			year: 'numeric'
		}).format(monday)}`;
	});

	onMount(() => {
		void load();
	});

	async function load(): Promise<void> {
		loading = true;
		error = '';
		try {
			const [brandResult, draftResult, jobResult, healthResult, wheelResult] =
				await Promise.allSettled([
					fetch('/api/branding/review').then((response) => response.json()),
					fetch('/api/local/compilations').then((response) => response.json()),
					fetch('/api/branding/rebrand').then((response) => response.json()),
					fetch('/api/health').then((response) => (response.ok ? response.json() : null)),
					fetch('/api/compilation/final-wheel/latest').then((response) => response.json())
				]);
			if (brandResult.status === 'fulfilled' && brandResult.value?.ok) {
				brandItems = brandResult.value.items ?? [];
				brandSummary = brandResult.value.summary ?? null;
				root = brandResult.value.root ?? '';
				manifestPath = brandResult.value.manifestPath ?? null;
			} else {
				error =
					'The branding review could not be loaded. Intake and research cards may be incomplete.';
			}
			if (draftResult.status === 'fulfilled' && draftResult.value?.ok) {
				drafts = draftResult.value.drafts ?? [];
			}
			if (jobResult.status === 'fulfilled' && jobResult.value?.ok) {
				jobs = jobResult.value.jobs ?? [];
			}
			if (wheelResult.status === 'fulfilled' && wheelResult.value?.ok) {
				latestWheel = wheelResult.value.wheel ?? null;
			}
			const healthData =
				healthResult.status === 'fulfilled'
					? (healthResult.value?.data as
							| {
									runtime?: string;
									environment?: string;
									checkedAt?: string;
									capabilities?: { hardwareAcceleration?: string };
							  }
							| undefined)
					: undefined;
			if (typeof healthData?.runtime === 'string' && healthData.checkedAt) {
				const data = healthData;
				health = {
					state: 'ok',
					runtime: data.runtime,
					environment: data.environment,
					hardwareAcceleration: data.capabilities?.hardwareAcceleration,
					checkedAt: data.checkedAt
				};
			} else {
				health = { state: 'offline' };
			}
			if (drafts[0]) {
				const detail = await fetch(
					`/api/local/compilations?projectId=${encodeURIComponent(drafts[0].projectId)}`
				).then((response) => response.json());
				if (detail?.ok && detail.draft) {
					currentDraft = detail.draft;
					currentRecord = detail.record;
					readiness = evaluateFinalReview(detail.draft, detail.draft.finalReview ?? null);
				}
			}
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			loading = false;
		}
	}

	function navigate(station: string): void {
		onNavigateStation?.(station);
	}

	function openFinalReview(): void {
		if (!currentDraft || !currentRecord) {
			navigate('compilation');
			return;
		}
		const target = `/?station=compilation&projectId=${encodeURIComponent(currentRecord.projectId)}&finalReview=1`;
		if (onNavigateStation) {
			onNavigateStation('compilation', {
				projectId: currentRecord.projectId,
				finalReview: true
			});
			return;
		}
		void goto(resolve(target as '/'));
	}

	const wheelRecorded = $derived(
		Boolean(
			latestWheel?.artifact &&
			(latestWheel.artifact.artifactUri ||
				latestWheel.artifact.sha256 ||
				latestWheel.artifact.byteLength != null ||
				latestWheel.artifact.totalDurationSeconds != null)
		)
	);

	const wheelArtifactLabel = $derived.by(() => {
		if (!latestWheel) return null;
		if (!wheelRecorded) return 'artifact evidence pending';
		return latestWheel.artifact?.artifactUri ?? 'artifact recorded';
	});

	const wheelReviewLabel = $derived.by(() => {
		const review = latestWheel?.review;
		if (!review) return null;
		const parts = [review.playlistTitle, review.operatorDecision, review.curatorDecision].filter(
			(part): part is string => Boolean(part)
		);
		return parts.length ? parts.join(' · ') : null;
	});

	const stages = $derived([
		{
			number: '01',
			label: 'Intake',
			detail: realItems.length
				? `${realItems.length} videos received`
				: 'Waiting for this week’s intake',
			state: realItems.length ? 'done' : 'waiting',
			action: 'Intake',
			station: 'intake'
		},
		{
			number: '02',
			label: 'Labels & research',
			detail: brandSummary
				? `${brandSummary.approved}/${realItems.length} approved · ${brandSummary.needsReview} need review`
				: 'Awaiting intake',
			state:
				realItems.length && brandSummary?.approved === realItems.length
					? 'done'
					: realItems.length
						? 'active'
						: 'waiting',
			action: 'Branding Review',
			station: 'branding'
		},
		{
			number: '03',
			label: 'Compilation',
			detail: currentDraft
				? `${currentDraft.clips.length} clips · ${formatDuration(drafts[0]?.durationSeconds ?? 0)}`
				: 'No draft opened',
			state: currentDraft ? 'active' : 'waiting',
			action: 'Compilation',
			station: 'compilation'
		},
		{
			number: '04',
			label: 'Final review',
			detail: readyForFinal
				? 'Operator and Curator approved'
				: currentDraft
					? `${currentDraftHolds} holds · sign-off pending`
					: 'Waiting for a compilation draft',
			state: readyForFinal ? 'done' : currentDraft ? 'blocked' : 'waiting',
			action: 'Final review',
			station: 'compilation',
			finalReview: true
		},
		{
			number: '05',
			label: 'OCME playlist',
			detail: latestWheel
				? `Wheel exported ${latestWheel.finalizedAt?.slice(0, 10) ?? 'recently'} · ${
						wheelRecorded ? 'artifact recorded' : 'artifact evidence pending'
					}`
				: readyForFinal
					? 'Ready to finalize and queue'
					: 'Blocked until final review is ready',
			state: readyForFinal ? 'active' : 'waiting',
			action: 'Finalize',
			station: 'compilation',
			finalReview: true
		}
	]);

	const nextActions = $derived([
		{
			label:
				brandSummary?.pending || brandSummary?.needsCorrection
					? `Review ${realItems.length} incoming labels`
					: 'Confirm label approvals',
			detail: `${brandSummary?.needsReview ?? 0} need research review · ${brandSummary?.unverified ?? 0} unverified`,
			station: 'branding'
		},
		{
			label: currentDraft ? 'Open the compilation' : 'Open the compilation NLE',
			detail: currentDraft
				? `${currentDraft.clips.length} clips · ${currentDraftHolds} holds`
				: 'No weekly draft has been opened yet',
			station: 'compilation'
		},
		{
			label: readyForFinal ? 'Finalize and queue the playlist' : 'Open final review',
			detail: readyForFinal
				? 'The wheel is cleared for export'
				: 'Resolve holds and obtain Operator + Curator approval',
			station: 'compilation',
			finalReview: true
		}
	]);

	function openAction(action: { station: string; finalReview?: boolean }): void {
		if (action.finalReview) openFinalReview();
		else navigate(action.station);
	}
</script>

<div class="home-dashboard" class:loading>
	{#if loading}
		<div class="home-skeleton" aria-busy="true" aria-label="Loading production overview">
			<h1 class="sr-only">Weekly production home</h1>
			<div class="skeleton hero-skeleton"></div>
			<div class="skeleton rail-skeleton"></div>
			<div class="skeleton-grid">
				<div class="skeleton panel-skeleton"></div>
				<div class="skeleton panel-skeleton"></div>
				<div class="skeleton panel-skeleton"></div>
			</div>
		</div>
	{:else}
		<header class="home-hero">
			<div class="hero-copy">
				<p class="eyebrow">AI MUSIC VIDEO SHOW · WEEKLY PRODUCTION</p>
				<h1>Every video. One broadcast. Ready to air.</h1>
				<p class="lede">
					One production desk for intake, SIGNAL-validated labels, the compilation, Operator/Curator
					sign-off and the OCME playlist.
				</p>
				<div class="hero-actions">
					<Button variant="primary" onclick={() => navigate('branding')}>
						Review incoming labels
					</Button>
					<Button variant="secondary" onclick={() => navigate('compilation')}>
						Open compilation
					</Button>
				</div>
			</div>
			<div class="hero-week">
				<span class="week-label">{weekLabel}</span>
				<strong>{brandSummary?.approved ?? 0} of {realItems.length} labels approved</strong>
				<span>{readyForFinal ? 'Ready for final export' : 'Final export held for review'}</span>
			</div>
		</header>

		{#if error}
			<p class="home-error" role="alert">{error}</p>
		{/if}

		<ol class="stage-rail" aria-label="Weekly production stages">
			{#each stages as stage (stage.number)}
				<li class="stage {stage.state}">
					<div class="stage-number">{stage.number}</div>
					<div class="stage-copy">
						<strong>{stage.label}</strong>
						<span>{stage.detail}</span>
					</div>
					<button type="button" class="stage-action" onclick={() => openAction(stage)}>
						{stage.action}
					</button>
				</li>
			{/each}
		</ol>

		<div class="home-grid">
			<div class="home-main">
				<section class="home-card current-show" aria-label="Current weekly compilation">
					<div class="card-heading">
						<div>
							<p class="eyebrow">CURRENT SHOW</p>
							<h2>{currentDraft?.title ?? 'No weekly compilation yet'}</h2>
						</div>
						{#if currentRecord}<span class="revision">REV {currentRecord.revision}</span>{/if}
					</div>
					{#if currentDraft}
						<div class="show-metrics">
							<div><strong>{currentDraft.clips.length}</strong> <span>videos</span></div>
							<div>
								<strong>{formatDuration(drafts[0]?.durationSeconds ?? 0)}</strong>
								<span>runtime</span>
							</div>
							<div><strong>{currentDraftHolds}</strong> <span>holds</span></div>
							<div>
								<strong>{readyForFinal ? 'Ready' : 'Held'}</strong> <span>final review</span>
							</div>
						</div>
						<div class="show-footer">
							<span class="hint">Source branding is preserved in the wheel.</span>
							<Button variant="secondary" size="sm" onclick={openFinalReview}>
								{readyForFinal ? 'Finalize and queue playlist' : 'Open final review'}
							</Button>
						</div>
					{:else}
						<p class="empty-copy">
							Open the Compilation NLE to load this week’s branded videos and build the first draft.
						</p>
						<Button variant="secondary" size="sm" onclick={() => navigate('compilation')}>
							Open Compilation
						</Button>
					{/if}
				</section>

				<section class="home-card" aria-label="Next actions">
					<div class="card-heading"><h2>Next actions</h2></div>
					<div class="action-list">
						{#each nextActions as action (action.label)}
							<button type="button" class="action-row" onclick={() => openAction(action)}>
								<span class="action-index"></span>
								<span class="action-copy"
									><strong>{action.label}</strong><span>{action.detail}</span></span
								>
								<span class="action-arrow" aria-hidden="true">→</span>
							</button>
						{/each}
					</div>
				</section>

				<section class="home-card" aria-label="Latest production activity">
					<div class="card-heading"><h2>Latest activity</h2></div>
					{#if latestJob}
						<div class="activity-row">
							<div>
								<strong>Re-brand job {latestJob.id}</strong>
								<span
									>{latestJob.status} · {latestJob.completed ?? 0}/{latestJob.itemCount} branded</span
								>
							</div>
							<progress value={latestJob.progress ?? 0} max="1"></progress>
						</div>
					{:else}
						<p class="empty-copy">
							No re-brand job has run yet. Approved labels can be re-branded from the curator
							screen.
						</p>
					{/if}
					<div class="activity-row">
						<div>
							<strong>Final wheel</strong>
							<span>
								{latestWheel
									? `${latestWheel.finalizedAt?.slice(0, 10) ?? 'exported'} · ${latestWheel.artifact?.sha256?.slice(0, 12) ?? 'sha unavailable'}…`
									: 'No final wheel exported yet'}
							</span>
						</div>
						{#if latestWheel}
							<span class="mono">{wheelArtifactLabel}</span>
							{#if latestWheel.artifact?.totalDurationSeconds != null}
								<span class="mono">
									{formatDuration(latestWheel.artifact.totalDurationSeconds)}
									{#if latestWheel.artifact.byteLength != null}
										· {latestWheel.artifact.byteLength} B
									{/if}
								</span>
							{/if}
							{#if wheelReviewLabel}
								<span class="mono">{wheelReviewLabel}</span>
							{/if}
						{/if}
					</div>
					<div class="activity-row">
						<div>
							<strong>SIGNAL research</strong>
							<span>
								{brandSummary?.verified ?? 0} verified · {brandSummary?.needsReview ?? 0} need review
								·
								{brandSummary?.unverified ?? 0} unverified
							</span>
						</div>
						<Button variant="ghost" size="sm" onclick={() => navigate('branding')}
							>Open labels</Button
						>
					</div>
				</section>
			</div>

			<aside class="home-side">
				<section class="home-card readiness" aria-label="System readiness">
					<div class="card-heading"><h2>Readiness</h2></div>
					<div class="readiness-row">
						<span class="status-dot {health.state}"></span>
						<div>
							<strong
								>{health.state === 'ok'
									? 'Media Studio ready'
									: 'Media Studio ' + health.state}</strong
							>
							<span>{health.hardwareAcceleration ?? 'encoder not reported'}</span>
						</div>
					</div>
					<dl class="detail-list">
						<div>
							<dt>Intake</dt>
							<dd>{root || 'Not configured'}</dd>
						</div>
						<div>
							<dt>Manifest</dt>
							<dd>{manifestPath ?? 'Filename proposals'}</dd>
						</div>
						<div>
							<dt>Research review</dt>
							<dd>{researchReviewed} of {realItems.length} labels have a dossier</dd>
						</div>
					</dl>
				</section>

				<section class="home-card shortcuts" aria-label="Keyboard shortcuts">
					<div class="card-heading"><h2>Keyboard</h2></div>
					<div class="shortcut-grid">
						<span><kbd>Alt</kbd><kbd>1</kbd> Home</span>
						<span><kbd>Alt</kbd><kbd>2</kbd> Branding</span>
						<span><kbd>Alt</kbd><kbd>3</kbd> Compilation</span>
						<span><kbd>Alt</kbd><kbd>4</kbd> Intake</span>
						<span><kbd>Alt</kbd><kbd>5</kbd> Downloads</span>
						<span><kbd>Alt</kbd><kbd>6</kbd> Review</span>
					</div>
				</section>

				<section class="home-card" aria-label="Production guide">
					<div class="card-heading"><h2>How to use this desk</h2></div>
					<ol class="guide-list">
						<li>
							<strong>Review labels</strong><span
								>Validate titles and creators with SIGNAL, then approve.</span
							>
						</li>
						<li>
							<strong>Build the compilation</strong><span
								>Open the NLE and place the approved branded videos.</span
							>
						</li>
						<li>
							<strong>Sign off</strong><span
								>Resolve holds, tune transitions/audio, and approve as Operator and Curator.</span
							>
						</li>
						<li>
							<strong>Finalize</strong><span>Render the wheel and hand off the OCME playlist.</span>
						</li>
					</ol>
				</section>
			</aside>
		</div>
	{/if}
</div>

<style>
	.home-dashboard {
		height: 100%;
		overflow: auto;
		padding: 1.25rem 1.5rem 2rem;
		color: var(--color-text-primary);
		background:
			radial-gradient(circle at 12% 0%, var(--color-accent-interactive-soft), transparent 32rem),
			var(--color-surface-bg);
	}
	.home-hero,
	.home-card,
	.stage-rail,
	.home-error {
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		border-radius: var(--radius-xl);
	}
	.home-hero {
		display: flex;
		justify-content: space-between;
		gap: 1rem;
		padding: 1.4rem 1.5rem;
		background:
			linear-gradient(120deg, var(--color-accent-interactive-soft), transparent 55%),
			var(--color-surface-card);
	}
	.hero-copy {
		max-width: 52rem;
	}
	.eyebrow {
		margin: 0 0 0.35rem;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
	}
	.home-hero h1 {
		margin: 0;
		font-size: var(--text-4xl);
		line-height: var(--leading-tight);
		letter-spacing: var(--tracking-tight);
	}
	.lede {
		max-width: 64ch;
		margin: 0.55rem 0 0;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
	}
	.hero-actions {
		display: flex;
		gap: 0.5rem;
		flex-wrap: wrap;
		margin-top: 1rem;
	}
	.hero-week {
		display: grid;
		align-content: center;
		gap: 0.2rem;
		min-width: 15rem;
		padding: 0.8rem 1rem;
		border-left: 1px solid var(--color-border-subtle);
	}
	.hero-week strong {
		font-size: var(--text-lg);
	}
	.hero-week span {
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}
	.week-label {
		color: var(--color-accent-interactive) !important;
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
		text-transform: uppercase;
	}
	.home-error {
		margin-top: 0.7rem;
		padding: 0.6rem 0.8rem;
		border-color: var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
		font-size: var(--text-sm);
	}
	.stage-rail {
		display: grid;
		grid-template-columns: repeat(5, minmax(0, 1fr));
		gap: 0;
		margin-top: 0.8rem;
		overflow: hidden;
	}
	.stage {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 0.45rem;
		align-items: start;
		padding: 0.8rem;
		border-right: 1px solid var(--color-border-subtle);
	}
	.stage:last-child {
		border-right: 0;
	}
	.stage-number {
		display: grid;
		place-items: center;
		width: 1.7rem;
		height: 1.7rem;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-strong);
		color: var(--color-text-muted);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
	}
	.stage.done .stage-number {
		color: var(--color-status-ok);
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
	}
	.stage.active .stage-number {
		color: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
	}
	.stage.blocked .stage-number {
		color: var(--color-status-warn);
		border-color: var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
	}
	.stage-copy {
		display: grid;
		gap: 0.1rem;
		min-width: 0;
	}
	.stage-copy strong {
		font-size: var(--text-xs);
	}
	.stage-copy span {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		line-height: var(--leading-snug);
	}
	.stage-action {
		grid-column: 2;
		justify-self: start;
		margin-top: 0.25rem;
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--color-accent-interactive);
		font: inherit;
		font-size: var(--text-2xs);
		cursor: pointer;
		text-decoration: underline;
	}
	.home-grid {
		display: grid;
		grid-template-columns: minmax(0, 1.55fr) minmax(18rem, 0.8fr);
		gap: 0.8rem;
		margin-top: 0.8rem;
		align-items: start;
	}
	.home-main,
	.home-side {
		display: grid;
		gap: 0.8rem;
	}
	.home-card {
		padding: 1rem;
	}
	.card-heading {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 0.5rem;
		margin-bottom: 0.7rem;
	}
	.card-heading h2 {
		margin: 0;
		font-size: var(--text-lg);
	}
	.revision {
		color: var(--color-text-muted);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
	}
	.show-metrics {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 0.5rem;
	}
	.show-metrics div {
		display: grid;
		gap: 0.1rem;
		padding: 0.55rem;
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
	}
	.show-metrics strong {
		font-size: var(--text-lg);
	}
	.show-metrics span {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
	}
	.show-footer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		margin-top: 0.8rem;
	}
	.hint,
	.empty-copy {
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}
	.empty-copy {
		margin: 0 0 0.6rem;
	}
	.action-list {
		display: grid;
		gap: 0.3rem;
	}
	.action-row {
		display: grid;
		grid-template-columns: auto 1fr auto;
		gap: 0.55rem;
		align-items: center;
		width: 100%;
		padding: 0.55rem;
		border: 1px solid transparent;
		border-radius: var(--radius-md);
		background: transparent;
		color: inherit;
		text-align: left;
		font: inherit;
		cursor: pointer;
	}
	.action-row:hover {
		background: var(--color-surface-overlay);
		border-color: var(--color-border-subtle);
	}
	.action-index {
		width: 0.45rem;
		height: 0.45rem;
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive);
	}
	.action-copy {
		display: grid;
		gap: 0.1rem;
	}
	.action-copy strong {
		font-size: var(--text-sm);
	}
	.action-copy span {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
	}
	.action-arrow {
		color: var(--color-accent-interactive);
	}
	.activity-row,
	.readiness-row {
		display: grid;
		gap: 0.3rem;
		padding: 0.5rem 0;
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.activity-row:last-child,
	.readiness-row:last-child {
		border-bottom: 0;
	}
	.activity-row div,
	.readiness-row div {
		display: grid;
		gap: 0.1rem;
	}
	.activity-row strong,
	.readiness-row strong {
		font-size: var(--text-xs);
	}
	.activity-row span,
	.readiness-row span {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
	}
	progress {
		width: 100%;
		height: 0.35rem;
		accent-color: var(--color-accent-interactive);
	}
	.readiness-row {
		grid-template-columns: auto 1fr;
		align-items: center;
	}
	.status-dot {
		width: 0.55rem;
		height: 0.55rem;
		border-radius: var(--radius-full);
		background: var(--color-status-warn);
	}
	.status-dot.ok {
		background: var(--color-status-ok);
	}
	.status-dot.offline {
		background: var(--color-status-danger);
	}
	.mono {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		word-break: break-all;
	}
	.detail-list {
		display: grid;
		gap: 0.35rem;
		margin: 0.6rem 0 0;
	}
	.detail-list div {
		display: grid;
		grid-template-columns: 6.5rem 1fr;
		gap: 0.4rem;
	}
	.detail-list dt {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
	}
	.detail-list dd {
		margin: 0;
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
		overflow-wrap: anywhere;
	}
	.shortcut-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.35rem;
	}
	.shortcut-grid span {
		display: flex;
		align-items: center;
		gap: 0.25rem;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
	}
	kbd {
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		padding: 0.05rem 0.3rem;
		background: var(--color-surface-sunken);
		color: var(--color-text-secondary);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
	}
	.guide-list {
		display: grid;
		gap: 0.45rem;
		margin: 0;
		padding-left: 1rem;
		font-size: var(--text-xs);
	}
	.guide-list li {
		color: var(--color-text-secondary);
	}
	.guide-list strong {
		display: block;
		color: var(--color-text-primary);
	}
	.guide-list span {
		color: var(--color-text-muted);
	}
	.skeleton-grid {
		display: grid;
		grid-template-columns: 1.55fr 0.8fr;
		gap: 0.8rem;
		margin-top: 0.8rem;
	}
	.skeleton {
		border-radius: var(--radius-xl);
		background: linear-gradient(
			90deg,
			var(--color-surface-card),
			var(--color-surface-overlay),
			var(--color-surface-card)
		);
		background-size: 200% 100%;
		animation: homeShimmer 1.4s linear infinite;
	}
	.hero-skeleton {
		height: 9rem;
	}
	.rail-skeleton {
		height: 5rem;
		margin-top: 0.8rem;
	}
	.panel-skeleton {
		height: 12rem;
	}
	@keyframes homeShimmer {
		from {
			background-position: 200% 0;
		}
		to {
			background-position: -200% 0;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.skeleton {
			animation: none;
		}
	}
	@media (max-width: 1100px) {
		.home-hero {
			flex-direction: column;
		}
		.hero-week {
			border-left: 0;
			border-top: 1px solid var(--color-border-subtle);
			padding-left: 0;
		}
		.stage-rail {
			grid-template-columns: 1fr;
		}
		.stage {
			border-right: 0;
			border-bottom: 1px solid var(--color-border-subtle);
		}
		.stage:last-child {
			border-bottom: 0;
		}
		.home-grid,
		.skeleton-grid {
			grid-template-columns: 1fr;
		}
	}
	@media (max-width: 640px) {
		.home-dashboard {
			padding: 0.75rem;
		}
		.home-hero h1 {
			font-size: var(--text-2xl);
		}
		.show-metrics {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.show-footer {
			align-items: flex-start;
			flex-direction: column;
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
