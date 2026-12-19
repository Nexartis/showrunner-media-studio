<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	type ReadinessStatus = 'ok' | 'warn' | 'action_required';

	type ReadinessActionKind =
		| 'reconnect_storage'
		| 'open_storage'
		| 'connect_showrunner'
		| 'refresh_showrunner'
		| 'repair_catalog'
		| 'open_codrive'
		| 'open_automation'
		| 'restart_app';

	interface ReadinessAction {
		kind: ReadinessActionKind;
		label: string;
		storageId?: string;
	}

	interface ReadinessCheck {
		id:
			| 'media_engine'
			| 'working_storage'
			| 'showrunner_connection'
			| 'catalog_health'
			| 'codrive_and_automation';
		title: string;
		required: boolean;
		status: ReadinessStatus;
		summary: string;
		detail?: string;
		action?: ReadinessAction;
		secondaryAction?: ReadinessAction;
		autoRepairable?: boolean;
	}

	interface ReadinessReport {
		ok: boolean;
		desktopRuntime: boolean;
		ready: boolean;
		needsAttentionCount: number;
		autoRepairableCount: number;
		checkedAt: string;
		checks: ReadinessCheck[];
		message?: string;
		sessionRefreshed?: boolean;
		repair?: {
			catalogUpgraded?: number;
			libraryIndexUpgraded?: number;
			creatorDidsBackfilled?: number;
			needsReconnect?: boolean;
			skippedReason?: string;
		} | null;
	}

	interface Props {
		refreshVersion?: number;
		openGuideRequest?: number;
		onOpenConnect?: () => void;
		onOpenStorage?: () => void;
		onOpenCodriveSettings?: () => void;
		onOpenAutomation?: () => void;
		onConnectionRefreshed?: () => void;
		onCatalogRepaired?: () => void;
	}

	let {
		refreshVersion = 0,
		openGuideRequest = 0,
		onOpenConnect,
		onOpenStorage,
		onOpenCodriveSettings,
		onOpenAutomation,
		onConnectionRefreshed,
		onCatalogRepaired
	}: Props = $props();

	const AUTO_REPAIR_STORAGE_KEY = 'showrunner.studio.readiness.autoRepaired.v1';

	let report = $state<ReadinessReport | null>(null);
	let loading = $state(false);
	let repairing = $state(false);
	let busyActionKey = $state<string | null>(null);
	let feedback = $state('');
	let feedbackTone = $state<'ok' | 'warn' | 'info'>('info');
	let dismissed = $state(false);
	let guideOpen = $state(false);
	let activeStepIndex = $state(0);
	let dialogEl = $state<HTMLDialogElement | null>(null);
	let lastHandledOpenRequest = 0;
	let feedbackTimer: ReturnType<typeof setTimeout> | null = null;

	function setTransientFeedback(message: string, tone: 'ok' | 'warn' | 'info', autoClearMs = 0) {
		if (feedbackTimer) {
			clearTimeout(feedbackTimer);
			feedbackTimer = null;
		}
		feedback = message;
		feedbackTone = tone;
		if (autoClearMs > 0) {
			feedbackTimer = setTimeout(() => {
				feedback = '';
				feedbackTimer = null;
			}, autoClearMs);
		}
	}

	function firstIssueIndex(data: ReadinessReport | null): number {
		if (!data?.checks.length) return 0;
		const reqIdx = data.checks.findIndex((c) => c.required && c.status !== 'ok');
		if (reqIdx >= 0) return reqIdx;
		const anyIdx = data.checks.findIndex((c) => c.status !== 'ok');
		return anyIdx >= 0 ? anyIdx : 0;
	}

	async function fetchReadiness(signal?: AbortSignal, allowAutoRepair = false): Promise<void> {
		loading = true;
		try {
			const res = await fetch('/api/local/readiness', { cache: 'no-store', signal });
			if (!res.ok) return;
			const data = (await res.json()) as ReadinessReport;
			if (!data || !Array.isArray(data.checks)) return;
			report = data;
			if (!guideOpen) {
				activeStepIndex = firstIssueIndex(data);
			}
			if (
				allowAutoRepair &&
				data.desktopRuntime &&
				data.autoRepairableCount > 0 &&
				typeof sessionStorage !== 'undefined'
			) {
				let alreadyRan = false;
				try {
					alreadyRan = sessionStorage.getItem(AUTO_REPAIR_STORAGE_KEY) === '1';
					if (!alreadyRan) sessionStorage.setItem(AUTO_REPAIR_STORAGE_KEY, '1');
				} catch {
					alreadyRan = true;
				}
				if (!alreadyRan) {
					await runRepair(false);
				}
			}
		} catch (error) {
			if ((error as { name?: string })?.name === 'AbortError') return;
		} finally {
			loading = false;
		}
	}

	async function runRepair(force: boolean): Promise<void> {
		if (repairing) return;
		repairing = true;
		setTransientFeedback('Checking and repairing studio links…', 'info');
		try {
			const res = await fetch('/api/local/readiness', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				cache: 'no-store',
				body: JSON.stringify({ action: 'repair', force })
			});
			const data = (await res.json().catch(() => null)) as ReadinessReport | null;
			if (!data || !Array.isArray(data.checks)) {
				setTransientFeedback('Could not complete automatic repair. Try re-checking.', 'warn');
				return;
			}
			report = data;
			activeStepIndex = firstIssueIndex(data);
			const upgraded =
				(data.repair?.catalogUpgraded ?? 0) + (data.repair?.libraryIndexUpgraded ?? 0);
			const backfilled = data.repair?.creatorDidsBackfilled ?? 0;
			if (data.sessionRefreshed) onConnectionRefreshed?.();
			if (upgraded > 0 || backfilled > 0) onCatalogRepaired?.();

			if (data.repair?.needsReconnect) {
				setTransientFeedback(
					'Showrunner session expired. Sign in again to finish repairing links.',
					'warn'
				);
			} else if (upgraded > 0) {
				setTransientFeedback(
					`Upgraded ${upgraded} catalog ${upgraded === 1 ? 'link' : 'links'}${backfilled > 0 ? ` and ${backfilled} creator ID${backfilled === 1 ? '' : 's'}` : ''}.`,
					'ok',
					7000
				);
			} else if (data.sessionRefreshed) {
				setTransientFeedback('Showrunner session refreshed.', 'ok', 5000);
			} else if (data.ready) {
				setTransientFeedback('', 'info');
			} else if (force) {
				setTransientFeedback('No additional automatic fixes found. Review highlighted step.', 'warn');
			} else {
				setTransientFeedback('', 'info');
			}
		} catch {
			setTransientFeedback('Could not reach readiness service. Try again shortly.', 'warn');
		} finally {
			repairing = false;
		}
	}

	async function executeAction(action: ReadinessAction, checkId: string): Promise<void> {
		const key = `${checkId}:${action.kind}`;
		if (action.kind === 'open_storage') {
			guideOpen = false;
			onOpenStorage?.();
			return;
		}
		if (action.kind === 'connect_showrunner') {
			guideOpen = false;
			onOpenConnect?.();
			return;
		}
		if (action.kind === 'open_codrive') {
			guideOpen = false;
			onOpenCodriveSettings?.();
			return;
		}
		if (action.kind === 'open_automation') {
			guideOpen = false;
			onOpenAutomation?.();
			return;
		}
		if (action.kind === 'repair_catalog' || action.kind === 'refresh_showrunner') {
			busyActionKey = key;
			try {
				await runRepair(action.kind === 'repair_catalog');
			} finally {
				busyActionKey = null;
			}
			return;
		}
		if (action.kind === 'reconnect_storage' && action.storageId) {
			busyActionKey = key;
			setTransientFeedback('Reconnecting network storage…', 'info');
			try {
				const res = await fetch('/api/local/readiness', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					cache: 'no-store',
					body: JSON.stringify({ action: 'reconnect_storage', storageId: action.storageId })
				});
				const data = (await res.json().catch(() => null)) as ReadinessReport | null;
				if (data && Array.isArray(data.checks)) {
					report = data;
					activeStepIndex = firstIssueIndex(data);
				}
				if (res.ok && data?.ok) {
					setTransientFeedback('Working storage reconnected.', 'ok', 6000);
					onCatalogRepaired?.();
				} else {
					setTransientFeedback(
						data?.message || 'Could not reconnect storage. Open Storage settings to check the mount.',
						'warn'
					);
				}
			} catch {
				setTransientFeedback('Storage reconnect request failed.', 'warn');
			} finally {
				busyActionKey = null;
			}
		}
	}

	function openGuide(stepIndex?: number) {
		if (report) {
			activeStepIndex = stepIndex ?? firstIssueIndex(report);
		}
		guideOpen = true;
		void fetchReadiness(undefined, false);
	}

	function closeGuide() {
		guideOpen = false;
	}

	$effect(() => {
		const controller = new AbortController();
		void fetchReadiness(controller.signal, true);
		return () => {
			controller.abort();
			if (feedbackTimer) clearTimeout(feedbackTimer);
		};
	});

	$effect(() => {
		if (refreshVersion <= 0) return;
		dismissed = false;
		const controller = new AbortController();
		void fetchReadiness(controller.signal, false);
		return () => controller.abort();
	});

	$effect(() => {
		if (openGuideRequest > lastHandledOpenRequest) {
			lastHandledOpenRequest = openGuideRequest;
			openGuide();
		}
	});

	$effect(() => {
		if (!dialogEl) return;
		if (guideOpen && !dialogEl.open) {
			dialogEl.showModal();
		} else if (!guideOpen && dialogEl.open) {
			dialogEl.close();
		}
	});

	const requiredChecks = $derived((report?.checks ?? []).filter((c) => c.required));
	const requiredOkCount = $derived(requiredChecks.filter((c) => c.status === 'ok').length);
	const primaryBlocker = $derived(
		(report?.checks ?? []).find((c) => c.required && c.status !== 'ok') ??
			(report?.checks ?? []).find((c) => c.status !== 'ok') ??
			null
	);
	const activeCheck = $derived((report?.checks ?? [])[activeStepIndex] ?? null);
	const showBanner = $derived(
		Boolean(
			report?.desktopRuntime &&
				!dismissed &&
				(repairing || !report.ready || Boolean(feedback))
		)
	);

	function statusLabel(status: ReadinessStatus, required: boolean): string {
		if (status === 'ok') return 'Ready';
		if (status === 'action_required') return required ? 'Action required' : 'Attention';
		return 'Recommended';
	}
</script>

{#if showBanner && report}
	<div
		class="readiness-banner"
		class:tone-ok={!repairing && report.ready && feedbackTone === 'ok'}
		class:tone-info={repairing || (report.ready && feedbackTone === 'info')}
		role="status"
		aria-live="polite"
	>
		<div class="readiness-banner-copy">
			<span class="readiness-dot" aria-hidden="true"></span>
			{#if feedback}
				<span class="readiness-banner-text">{feedback}</span>
			{:else if primaryBlocker}
				<span class="readiness-banner-text">
					<strong>{primaryBlocker.title}:</strong>
					{primaryBlocker.summary}
				</span>
			{/if}
		</div>
		<div class="readiness-banner-actions">
			{#if !repairing && primaryBlocker?.action && !report.ready}
				<button
					type="button"
					class="readiness-btn readiness-btn-primary"
					disabled={busyActionKey !== null}
					onclick={() => primaryBlocker.action && executeAction(primaryBlocker.action, primaryBlocker.id)}
				>
					{busyActionKey === `${primaryBlocker.id}:${primaryBlocker.action.kind}`
						? 'Working…'
						: primaryBlocker.action.label}
				</button>
			{/if}
			<button
				type="button"
				class="readiness-btn readiness-btn-ghost"
				onclick={() => openGuide()}
			>
				Setup guide
			</button>
			<button
				type="button"
				class="readiness-dismiss"
				aria-label="Dismiss readiness banner"
				onclick={() => {
					dismissed = true;
					feedback = '';
				}}
			>
				×
			</button>
		</div>
	</div>
{/if}

<dialog
	bind:this={dialogEl}
	class="readiness-dialog"
	aria-labelledby="startup-readiness-title"
	oncancel={(event) => {
		event.preventDefault();
		closeGuide();
	}}
	onclick={(event) => {
		if (event.target === dialogEl) closeGuide();
	}}
>
	<div class="readiness-modal">
		<header class="readiness-header">
			<div>
				<h2 id="startup-readiness-title">Studio setup &amp; readiness</h2>
				<p class="readiness-subtitle">
					{#if report}
						{#if requiredChecks.length > 0}
							{requiredOkCount} of {requiredChecks.length} required checks ready
						{:else}
							{report.checks.filter((c) => c.status === 'ok').length} of {report.checks.length} checks ready
						{/if}
						{#if report.ready}
							— ready to produce.
						{/if}
					{:else}
						Checking studio configuration…
					{/if}
				</p>
			</div>
			<button
				type="button"
				class="readiness-close"
				aria-label="Close setup guide"
				onclick={closeGuide}
			>
				×
			</button>
		</header>

		{#if feedback}
			<div
				class="readiness-feedback"
				class:tone-ok={feedbackTone === 'ok'}
				class:tone-info={feedbackTone === 'info'}
				role="status"
			>
				{feedback}
			</div>
		{/if}

		{#if report && report.checks.length > 0}
			<nav class="readiness-steps" aria-label="Readiness checklist steps">
				{#each report.checks as check, idx (check.id)}
					<button
						type="button"
						class="readiness-step-pill"
						class:active={idx === activeStepIndex}
						class:is-ok={check.status === 'ok'}
						class:is-warn={check.status === 'warn'}
						class:is-required={check.status === 'action_required'}
						aria-current={idx === activeStepIndex ? 'step' : undefined}
						onclick={() => (activeStepIndex = idx)}
					>
						<span class="step-index">{idx + 1}</span>
						<span class="step-label">{check.title}</span>
					</button>
				{/each}
			</nav>

			{#if activeCheck}
				<section class="readiness-focus" aria-label="Selected setup step">
					<div class="readiness-focus-top">
						<h3>{activeStepIndex + 1}. {activeCheck.title}</h3>
						<span
							class="readiness-badge"
							class:is-ok={activeCheck.status === 'ok'}
							class:is-warn={activeCheck.status === 'warn'}
							class:is-required={activeCheck.status === 'action_required'}
						>
							{statusLabel(activeCheck.status, activeCheck.required)}
						</span>
					</div>
					<p class="readiness-focus-summary">{activeCheck.summary}</p>
					{#if activeCheck.detail}
						<p class="readiness-focus-detail">{activeCheck.detail}</p>
					{/if}
					{#if activeCheck.action || activeCheck.secondaryAction}
						<div class="readiness-focus-actions">
							{#if activeCheck.action}
								<button
									type="button"
									class="readiness-btn readiness-btn-primary"
									disabled={repairing || busyActionKey !== null}
									onclick={() =>
										activeCheck.action && executeAction(activeCheck.action, activeCheck.id)}
								>
									{busyActionKey === `${activeCheck.id}:${activeCheck.action.kind}`
										? 'Working…'
										: activeCheck.action.label}
								</button>
							{/if}
							{#if activeCheck.secondaryAction}
								<button
									type="button"
									class="readiness-btn readiness-btn-ghost"
									disabled={repairing || busyActionKey !== null}
									onclick={() =>
										activeCheck.secondaryAction &&
										executeAction(activeCheck.secondaryAction, activeCheck.id)}
								>
									{activeCheck.secondaryAction.label}
								</button>
							{/if}
						</div>
					{/if}
				</section>
			{/if}

			<ul class="readiness-list">
				{#each report.checks as check, idx (check.id)}
					<li>
						<button
							type="button"
							class="readiness-row"
							class:active={idx === activeStepIndex}
							onclick={() => (activeStepIndex = idx)}
						>
							<span
								class="row-indicator"
								class:is-ok={check.status === 'ok'}
								class:is-warn={check.status === 'warn'}
								class:is-required={check.status === 'action_required'}
								aria-hidden="true"
							></span>
							<span class="row-copy">
								<span class="row-title">{check.title}</span>
								<span class="row-summary">{check.summary}</span>
							</span>
							<span class="row-status">{statusLabel(check.status, check.required)}</span>
						</button>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="readiness-empty">Loading readiness checks…</p>
		{/if}

		<footer class="readiness-footer">
			<div class="readiness-footer-left">
				<button
					type="button"
					class="readiness-btn readiness-btn-ghost"
					disabled={loading || repairing}
					onclick={() => void fetchReadiness(undefined, false)}
				>
					{loading ? 'Checking…' : 'Re-check all'}
				</button>
				{#if report && report.autoRepairableCount > 0}
					<button
						type="button"
						class="readiness-btn readiness-btn-accent"
						disabled={repairing || busyActionKey !== null}
						onclick={() => void runRepair(true)}
					>
						{repairing ? 'Repairing…' : 'Auto-repair all'}
					</button>
				{/if}
			</div>
			<div class="readiness-footer-right">
				{#if report && report.checks.length > 1}
					<button
						type="button"
						class="readiness-btn readiness-btn-ghost"
						disabled={activeStepIndex <= 0}
						onclick={() => (activeStepIndex = Math.max(0, activeStepIndex - 1))}
					>
						Previous
					</button>
					{#if activeStepIndex < report.checks.length - 1}
						<button
							type="button"
							class="readiness-btn readiness-btn-ghost"
							onclick={() =>
								(activeStepIndex = Math.min((report?.checks.length ?? 1) - 1, activeStepIndex + 1))}
						>
							Next step
						</button>
					{/if}
				{/if}
				<button type="button" class="readiness-btn readiness-btn-primary" onclick={closeGuide}>
					Done
				</button>
			</div>
		</footer>
	</div>
</dialog>

<style>
	.readiness-banner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-5);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
		border-bottom: 1px solid var(--color-status-warn-border);
		font-size: var(--text-xs);
		flex-wrap: wrap;
	}
	.readiness-banner.tone-ok {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
		border-bottom-color: var(--color-status-ok-border);
	}
	.readiness-banner.tone-info {
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		border-bottom-color: var(--color-accent-interactive-border);
	}
	.readiness-banner-copy {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
		flex: 1 1 auto;
	}
	.readiness-dot {
		width: var(--space-2);
		height: var(--space-2);
		border-radius: var(--radius-full);
		background: currentColor;
		flex-shrink: 0;
	}
	.readiness-banner-text {
		color: var(--color-text-primary);
		line-height: var(--leading-snug);
	}
	.readiness-banner-actions {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-shrink: 0;
	}
	.readiness-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: var(--space-1);
		padding: var(--space-1) var(--space-3);
		min-height: var(--density-mini-h);
		border-radius: var(--radius-md);
		border: 1px solid transparent;
		font: inherit;
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		transition:
			background var(--duration-fast) var(--ease-standard),
			border-color var(--duration-fast) var(--ease-standard);
	}
	.readiness-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}
	.readiness-btn-primary {
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
	}
	.readiness-btn-accent {
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive-border);
	}
	.readiness-btn-ghost {
		background: var(--color-surface-raised);
		color: var(--color-text-primary);
		border-color: var(--color-border-strong);
	}
	.readiness-btn-ghost:hover:not(:disabled) {
		background: var(--color-surface-overlay);
	}
	.readiness-dismiss,
	.readiness-close {
		border: 0;
		background: transparent;
		color: var(--color-text-secondary);
		font-size: var(--text-lg);
		line-height: var(--leading-none);
		padding: var(--space-1);
		border-radius: var(--radius-sm);
		cursor: pointer;
	}
	.readiness-dismiss:hover,
	.readiness-close:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}
	.readiness-dialog {
		padding: 0;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-xl);
		background: var(--color-surface-card);
		color: var(--color-text-primary);
		box-shadow: var(--shadow-lg);
		width: min(40rem, calc(100vw - var(--space-6)));
		max-height: calc(100vh - var(--space-8));
		margin: auto;
	}
	.readiness-dialog::backdrop {
		background: var(--color-surface-scrim);
	}
	.readiness-modal {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		padding: var(--space-5);
		overflow-y: auto;
		max-height: calc(100vh - var(--space-8));
	}
	.readiness-header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-3);
	}
	.readiness-header h2 {
		margin: 0;
		font-size: var(--text-lg);
		font-weight: var(--weight-semibold);
		color: var(--color-text-primary);
	}
	.readiness-subtitle {
		margin: var(--space-1) 0 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}
	.readiness-feedback {
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
		border: 1px solid var(--color-status-warn-border);
	}
	.readiness-feedback.tone-ok {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
		border-color: var(--color-status-ok-border);
	}
	.readiness-feedback.tone-info {
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive-border);
	}
	.readiness-steps {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
	.readiness-step-pill {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-inset);
		color: var(--color-text-secondary);
		font: inherit;
		font-size: var(--text-caption);
		cursor: pointer;
	}
	.readiness-step-pill.active {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-text-primary);
	}
	.readiness-step-pill .step-index {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: var(--space-4);
		height: var(--space-4);
		border-radius: var(--radius-full);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}
	.readiness-step-pill.is-ok .step-index {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}
	.readiness-step-pill.is-warn .step-index {
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}
	.readiness-step-pill.is-required .step-index {
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}
	.readiness-focus {
		padding: var(--space-4);
		border-radius: var(--radius-lg);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-raised);
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.readiness-focus-top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
	}
	.readiness-focus-top h3 {
		margin: 0;
		font-size: var(--text-base);
		font-weight: var(--weight-semibold);
		color: var(--color-text-primary);
	}
	.readiness-badge {
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-full);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-overlay);
		color: var(--color-text-secondary);
		white-space: nowrap;
	}
	.readiness-badge.is-ok {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
		border-color: var(--color-status-ok-border);
	}
	.readiness-badge.is-warn {
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
		border-color: var(--color-status-warn-border);
	}
	.readiness-badge.is-required {
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
		border-color: var(--color-status-danger-border);
	}
	.readiness-focus-summary {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-primary);
		line-height: var(--leading-normal);
	}
	.readiness-focus-detail {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
		line-height: var(--leading-normal);
		word-break: break-word;
	}
	.readiness-focus-actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		margin-top: var(--space-2);
	}
	.readiness-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}
	.readiness-row {
		width: 100%;
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-inset);
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.readiness-row.active {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-surface-overlay);
	}
	.row-indicator {
		width: var(--space-2);
		height: var(--space-2);
		border-radius: var(--radius-full);
		background: var(--color-text-muted);
		flex-shrink: 0;
	}
	.row-indicator.is-ok {
		background: var(--color-status-ok);
	}
	.row-indicator.is-warn {
		background: var(--color-status-warn);
	}
	.row-indicator.is-required {
		background: var(--color-status-danger);
	}
	.row-copy {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		min-width: 0;
		flex: 1 1 auto;
	}
	.row-title {
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		color: var(--color-text-primary);
	}
	.row-summary {
		font-size: var(--text-caption);
		color: var(--color-text-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.row-status {
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
		white-space: nowrap;
		flex-shrink: 0;
	}
	.readiness-empty {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-muted);
	}
	.readiness-footer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		flex-wrap: wrap;
		padding-top: var(--space-2);
		border-top: 1px solid var(--color-border-subtle);
	}
	.readiness-footer-left,
	.readiness-footer-right {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}
</style>
