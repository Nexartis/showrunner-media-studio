<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import {
		notifyStorageRecovered,
		STUDIO_STORAGE_UNAVAILABLE_EVENT
	} from '$lib/studio/storage-recovery';

	type ReadinessStatus = 'ok' | 'warn' | 'action_required';

	type ReadinessActionKind =
		| 'reconnect_storage'
		| 'open_privacy_settings'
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

	interface StorageChecklistStep {
		id: string;
		label: string;
		ok: boolean;
		hint?: string;
	}

	interface ReadinessStorageSnapshot {
		mode: 'custom_working_storage' | 'built_in_mac';
		label: string;
		kind: 'local' | 'external' | 'nas';
		online: boolean;
		status: 'online' | 'warming_up' | 'reconnecting' | 'permission_required' | 'offline' | 'restart_pending';
		retryAfterMs?: number | null;
		totalBytes: number | null;
		freeBytes: number | null;
		usedBytes: number | null;
		usedPercent: number | null;
		mountedLocationsCount: number;
		configuredLocationsCount: number;
		restartRequired: boolean;
		lastVerifiedAt: string | null;
		setupChecklist: StorageChecklistStep[];
	}

	interface ReadinessReport {
		ok: boolean;
		desktopRuntime: boolean;
		ready: boolean;
		needsAttentionCount: number;
		autoRepairableCount: number;
		checkedAt: string;
		checks: ReadinessCheck[];
		storageSnapshot?: ReadinessStorageSnapshot;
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
		openStepId?: ReadinessCheck['id'] | null;
		externalNotice?: string;
		onDismissExternalNotice?: () => void;
		onOpenConnect?: () => void;
		onOpenStorage?: () => void;
		onOpenCodriveSettings?: () => void;
		onOpenAutomation?: () => void;
		onConnectionRefreshed?: () => void;
		onCatalogRepaired?: () => void;
		onStatusRecovered?: () => void;
		onReportChange?: (next: ReadinessReport | null) => void;
	}

	let {
		refreshVersion = 0,
		openGuideRequest = 0,
		openStepId = null,
		externalNotice = '',
		onDismissExternalNotice,
		onOpenConnect,
		onOpenStorage,
		onOpenCodriveSettings,
		onOpenAutomation,
		onConnectionRefreshed,
		onCatalogRepaired,
		onStatusRecovered,
		onReportChange
	}: Props = $props();

	const AUTO_REPAIR_STORAGE_KEY = 'showrunner.studio.readiness.autoRepaired.v1';
	const RETRY_DELAYS_MS = [1_500, 3_000, 6_000, 12_000, 20_000, 30_000];

	let report = $state<ReadinessReport | null>(null);
	let loading = $state(false);
	let repairing = $state(false);
	let busyActionKey = $state<string | null>(null);
	let feedback = $state('');
	let feedbackTone = $state<'ok' | 'warn' | 'info'>('info');
	let trayOpen = $state(false);
	let dismissedSignature = $state('');
	let guideOpen = $state(false);
	let activeStepIndex = $state(0);
	let dialogEl = $state<HTMLDialogElement | null>(null);
	let dockEl = $state<HTMLDivElement | null>(null);
	let triggerBtnEl = $state<HTMLButtonElement | null>(null);
	let lastHandledOpenRequest = 0;
	let feedbackTimer: ReturnType<typeof setTimeout> | null = null;
	let autoRetryTimer: ReturnType<typeof setTimeout> | null = null;
	let activeFetchController: AbortController | null = null;
	let fetchSeq = 0;
	let autoRetryAttempt = $state(0);
	let wasDegraded = false;
	let wasStorageOffline = false;
	let lastFocusProbeMs = 0;

	function formatStorageBytes(bytes: number | null | undefined): string {
		if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return '—';
		const tb = bytes / 1e12;
		if (tb >= 1) return `${tb.toFixed(2)} TB`;
		const gb = bytes / 1e9;
		if (gb >= 1) return `${gb.toFixed(1)} GB`;
		return `${Math.round(bytes / 1e6)} MB`;
	}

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

	function clearAutoRetry() {
		if (autoRetryTimer) {
			clearTimeout(autoRetryTimer);
			autoRetryTimer = null;
		}
	}

	function scheduleTransientRetry(data: ReadinessReport) {
		clearAutoRetry();
		const snapStatus = data.storageSnapshot?.status;
		const storageDegraded =
			snapStatus === 'warming_up' ||
			snapStatus === 'reconnecting' ||
			snapStatus === 'offline';
		const hasTransientWarn = data.checks.some(
			(c) => c.id === 'working_storage' && c.status !== 'ok'
		);
		if (!storageDegraded && !hasTransientWarn) {
			autoRetryAttempt = 0;
			return;
		}
		if (snapStatus === 'permission_required') {
			// Still do a gentle passive poll every 15s so clicking macOS Allow recovers automatically.
			autoRetryTimer = setTimeout(() => {
				autoRetryTimer = null;
				if (typeof document === 'undefined' || document.visibilityState === 'visible') {
					void fetchReadiness(undefined, false);
				}
			}, 15_000);
			return;
		}
		const idx = Math.min(autoRetryAttempt, RETRY_DELAYS_MS.length - 1);
		const serverHint = data.storageSnapshot?.retryAfterMs;
		const delay =
			typeof serverHint === 'number' && serverHint >= 1_000 && serverHint <= 30_000
				? serverHint
				: RETRY_DELAYS_MS[idx]!;
		autoRetryAttempt += 1;
		autoRetryTimer = setTimeout(() => {
			autoRetryTimer = null;
			if (typeof document === 'undefined' || document.visibilityState === 'visible') {
				void fetchReadiness(undefined, false);
			}
		}, delay);
	}

	function firstIssueIndex(data: ReadinessReport | null, preferredId?: ReadinessCheck['id'] | null): number {
		if (!data?.checks.length) return 0;
		if (preferredId) {
			const idx = data.checks.findIndex((c) => c.id === preferredId);
			if (idx >= 0) return idx;
		}
		const reqIdx = data.checks.findIndex((c) => c.required && c.status !== 'ok');
		if (reqIdx >= 0) return reqIdx;
		const anyIdx = data.checks.findIndex((c) => c.status !== 'ok');
		return anyIdx >= 0 ? anyIdx : 0;
	}

	async function fetchReadiness(signal?: AbortSignal, allowAutoRepair = false): Promise<void> {
		activeFetchController?.abort();
		const controller = new AbortController();
		activeFetchController = controller;
		const seq = ++fetchSeq;
		const abortHandler = () => controller.abort();
		signal?.addEventListener('abort', abortHandler, { once: true });
		loading = true;
		try {
			const res = await fetch('/api/local/readiness', { cache: 'no-store', signal: controller.signal });
			if (!res.ok) {
				if (seq === fetchSeq && autoRetryAttempt < RETRY_DELAYS_MS.length) {
					const delay = RETRY_DELAYS_MS[autoRetryAttempt]!;
					autoRetryAttempt += 1;
					clearAutoRetry();
					autoRetryTimer = setTimeout(() => {
						autoRetryTimer = null;
						void fetchReadiness(undefined, false);
					}, delay);
				}
				return;
			}
			const data = (await res.json()) as ReadinessReport;
			if (seq !== fetchSeq || !data || !Array.isArray(data.checks)) return;
			const prevReady = report?.ready;
			const prevStorageOnline = report?.storageSnapshot?.online;
			const nextStorageOnline = data.storageSnapshot?.online;
			report = data;
			onReportChange?.(data);
			if (!guideOpen) {
				activeStepIndex = firstIssueIndex(data);
			}
			const storageRecovered =
				(wasStorageOffline || prevStorageOnline === false) && nextStorageOnline === true;
			const fullReadyRecovered = wasDegraded && data.ready && prevReady === false;
			if (storageRecovered || fullReadyRecovered) {
				wasStorageOffline = false;
				if (data.ready) wasDegraded = false;
				autoRetryAttempt = 0;
				setTransientFeedback(
					storageRecovered && !data.ready
						? 'Working storage is back online.'
						: 'Storage and studio checks are back online.',
					'ok',
					5000
				);
				if (storageRecovered) {
					notifyStorageRecovered(data.storageSnapshot);
				}
				onStatusRecovered?.();
			} else {
				if (nextStorageOnline === false) wasStorageOffline = true;
				if (!data.ready) wasDegraded = true;
			}
			scheduleTransientRetry(data);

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
			if (seq === fetchSeq) {
				const idx = Math.min(autoRetryAttempt, RETRY_DELAYS_MS.length - 1);
				const delay = RETRY_DELAYS_MS[idx]!;
				autoRetryAttempt += 1;
				clearAutoRetry();
				autoRetryTimer = setTimeout(() => {
					autoRetryTimer = null;
					void fetchReadiness(undefined, false);
				}, delay);
			}
		} finally {
			signal?.removeEventListener('abort', abortHandler);
			if (seq === fetchSeq) loading = false;
		}
	}

	async function runRepair(force: boolean): Promise<void> {
		if (repairing) return;
		clearAutoRetry();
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
			onReportChange?.(data);
			activeStepIndex = firstIssueIndex(data);
			scheduleTransientRetry(data);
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
					6000
				);
			} else if (data.sessionRefreshed) {
				setTransientFeedback('Showrunner session refreshed.', 'ok', 5000);
			} else if (data.ready) {
				setTransientFeedback('', 'info');
				onStatusRecovered?.();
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
			trayOpen = false;
			onOpenStorage?.();
			return;
		}
		if (action.kind === 'connect_showrunner') {
			guideOpen = false;
			trayOpen = false;
			onOpenConnect?.();
			return;
		}
		if (action.kind === 'open_codrive') {
			guideOpen = false;
			trayOpen = false;
			onOpenCodriveSettings?.();
			return;
		}
		if (action.kind === 'open_automation') {
			guideOpen = false;
			trayOpen = false;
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
		if (action.kind === 'open_privacy_settings') {
			busyActionKey = key;
			try {
				const res = await fetch('/api/local/readiness', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					cache: 'no-store',
					body: JSON.stringify({ action: 'open_privacy_settings' })
				});
				const data = (await res.json().catch(() => null)) as ReadinessReport | null;
				if (data && Array.isArray(data.checks)) {
					report = data;
					onReportChange?.(data);
				}
				setTransientFeedback(
					data?.message ||
						'Opened macOS System Settings → Privacy & Security → Files & Folders. Enable Showrunner Media Studio, then click Retry.',
					res.ok ? 'info' : 'warn',
					9000
				);
			} catch {
				setTransientFeedback('Could not open macOS Privacy Settings.', 'warn');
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
					onReportChange?.(data);
					activeStepIndex = firstIssueIndex(data, 'working_storage');
				}
				if (res.ok && data?.ok) {
					wasStorageOffline = false;
					setTransientFeedback('Working storage reconnected.', 'ok', 6000);
					notifyStorageRecovered(data.storageSnapshot);
					onCatalogRepaired?.();
					onStatusRecovered?.();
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

	function openGuide(preferredStep?: ReadinessCheck['id'] | null) {
		trayOpen = false;
		if (report) {
			activeStepIndex = firstIssueIndex(report, preferredStep);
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

		const triggerImmediateProbe = () => {
			const now = Date.now();
			if (now - lastFocusProbeMs < 1_500) return;
			lastFocusProbeMs = now;
			autoRetryAttempt = 0;
			void fetchReadiness(undefined, false);
		};
		const onFocus = () => {
			if (report && (!report.ready || report.storageSnapshot?.online === false)) {
				triggerImmediateProbe();
			}
		};
		const onVis = () => {
			if (document.visibilityState === 'visible') onFocus();
		};
		const onUnavailable = () => {
			wasStorageOffline = true;
			triggerImmediateProbe();
		};

		let sse: EventSource | null = null;
		if (typeof EventSource !== 'undefined') {
			try {
				sse = new EventSource('/api/local/storage/events');
				sse.addEventListener('recovered', () => {
					wasStorageOffline = true;
					autoRetryAttempt = 0;
					void fetchReadiness(undefined, false);
				});
				sse.addEventListener('snapshot', (ev) => {
					try {
						const snap = JSON.parse((ev as MessageEvent).data) as { online?: boolean; state?: string };
						if (snap.online === false) {
							wasStorageOffline = true;
							if (report?.storageSnapshot?.online !== false) {
								triggerImmediateProbe();
							}
						} else if (snap.online === true && wasStorageOffline) {
							autoRetryAttempt = 0;
							void fetchReadiness(undefined, false);
						}
					} catch {
						// Ignore malformed SSE frame
					}
				});
			} catch {
				sse = null;
			}
		}

		window.addEventListener('focus', onFocus);
		document.addEventListener('visibilitychange', onVis);
		window.addEventListener(STUDIO_STORAGE_UNAVAILABLE_EVENT, onUnavailable);

		return () => {
			controller.abort();
			sse?.close();
			window.removeEventListener('focus', onFocus);
			document.removeEventListener('visibilitychange', onVis);
			window.removeEventListener(STUDIO_STORAGE_UNAVAILABLE_EVENT, onUnavailable);
			clearAutoRetry();
			if (feedbackTimer) clearTimeout(feedbackTimer);
		};
	});

	$effect(() => {
		if (refreshVersion <= 0) return;
		dismissedSignature = '';
		autoRetryAttempt = 0;
		const controller = new AbortController();
		void fetchReadiness(controller.signal, false);
		return () => controller.abort();
	});

	$effect(() => {
		if (openGuideRequest > lastHandledOpenRequest) {
			lastHandledOpenRequest = openGuideRequest;
			openGuide(openStepId);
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

	$effect(() => {
		if (!trayOpen) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === 'Escape') {
				e.preventDefault();
				trayOpen = false;
				triggerBtnEl?.focus();
			}
		};
		const onPointerDown = (e: PointerEvent) => {
			if (dockEl && !dockEl.contains(e.target as Node)) {
				trayOpen = false;
			}
		};
		window.addEventListener('keydown', onKeyDown);
		window.addEventListener('pointerdown', onPointerDown);
		return () => {
			window.removeEventListener('keydown', onKeyDown);
			window.removeEventListener('pointerdown', onPointerDown);
		};
	});

	const requiredChecks = $derived((report?.checks ?? []).filter((c) => c.required));
	const requiredOkCount = $derived(requiredChecks.filter((c) => c.status === 'ok').length);
	const issueChecks = $derived((report?.checks ?? []).filter((c) => c.status !== 'ok'));
	const primaryBlocker = $derived(
		issueChecks.find((c) => c.required) ?? issueChecks[0] ?? null
	);
	const activeCheck = $derived((report?.checks ?? [])[activeStepIndex] ?? null);

	// Hash only persistent issues + external notices so auto-clearing transient feedback never resurrects dismissed issues.
	const alertSignature = $derived.by(() => {
		const parts = issueChecks.map((c) => `${c.id}:${c.status}:${c.summary}`);
		if (externalNotice) parts.push(`notice:${externalNotice}`);
		return parts.join('|');
	});

	$effect(() => {
		if (!alertSignature && dismissedSignature) {
			dismissedSignature = '';
		}
	});

	const totalNoticeCount = $derived(
		issueChecks.length + (externalNotice ? 1 : 0) + (feedback && issueChecks.length === 0 ? 1 : 0)
	);

	const pillTone = $derived<'danger' | 'warn' | 'ok' | 'info'>(
		issueChecks.some((c) => c.status === 'action_required')
			? 'danger'
			: issueChecks.length > 0
				? 'warn'
				: repairing || feedbackTone === 'info'
					? 'info'
					: 'ok'
	);

	const showPill = $derived(
		Boolean(
			(report?.desktopRuntime || Boolean(externalNotice) || Boolean(feedback)) &&
				totalNoticeCount > 0 &&
				alertSignature !== dismissedSignature
		)
	);

	function dismissAllCurrent(): void {
		dismissedSignature = alertSignature;
		trayOpen = false;
		feedback = '';
		if (externalNotice) onDismissExternalNotice?.();
	}

	function statusLabel(status: ReadinessStatus, required: boolean): string {
		if (status === 'ok') return 'Ready';
		if (status === 'action_required') return required ? 'Action required' : 'Attention';
		return 'Checking';
	}
</script>

<!-- Single Consolidated Minimal System Health Pill & Dismissible Tray -->
{#if showPill}
	<div bind:this={dockEl} class="health-dock" role="region" aria-label="Studio notifications and system status">
		{#if trayOpen}
			<div id="studio-health-tray" class="health-tray" role="dialog" aria-label="System alerts and quick fixes">
				<div class="tray-header">
					<div>
						<strong>System status &amp; alerts</strong>
						<span class="tray-sub">
							{totalNoticeCount} {totalNoticeCount === 1 ? 'item' : 'items'}
							{#if autoRetryAttempt > 0 && report?.storageSnapshot?.status === 'warming_up'}
								· Auto-retrying…
							{/if}
						</span>
					</div>
					<div class="tray-header-actions">
						<button
							type="button"
							class="readiness-btn readiness-btn-ghost"
							disabled={loading || repairing}
							onclick={() => {
								autoRetryAttempt = 0;
								void fetchReadiness(undefined, false);
							}}
						>
							{loading ? 'Checking…' : 'Retry'}
						</button>
						<button
							type="button"
							class="readiness-btn readiness-btn-ghost"
							onclick={() => openGuide(primaryBlocker?.id ?? 'working_storage')}
						>
							Setup guide
						</button>
						<button
							type="button"
							class="readiness-dismiss"
							aria-label="Dismiss all current alerts"
							title="Dismiss"
							onclick={dismissAllCurrent}
						>
							×
						</button>
					</div>
				</div>

				<ul class="tray-list">
					{#if externalNotice}
						<li class="tray-item">
							<span class="row-indicator is-warn" aria-hidden="true"></span>
							<div class="tray-item-copy">
								<span class="row-title">Studio notice</span>
								<span class="tray-item-text">{externalNotice}</span>
							</div>
							<button
								type="button"
								class="readiness-btn readiness-btn-ghost"
								onclick={() => onDismissExternalNotice?.()}
							>
								Dismiss
							</button>
						</li>
					{/if}
					{#if feedback}
						<li class="tray-item">
							<span
								class="row-indicator"
								class:is-ok={feedbackTone === 'ok'}
								class:is-warn={feedbackTone === 'warn'}
								aria-hidden="true"
							></span>
							<div class="tray-item-copy">
								<span class="row-title">Status update</span>
								<span class="tray-item-text">{feedback}</span>
							</div>
						</li>
					{/if}
					{#each issueChecks as issue (issue.id)}
						<li class="tray-item">
							<span
								class="row-indicator"
								class:is-warn={issue.status === 'warn'}
								class:is-required={issue.status === 'action_required'}
								aria-hidden="true"
							></span>
							<div class="tray-item-copy">
								<span class="row-title">{issue.title}</span>
								<span class="tray-item-text">{issue.summary}</span>
								{#if issue.detail}
									<span class="tray-item-detail">{issue.detail}</span>
								{/if}
							</div>
							{#if issue.action}
								<button
									type="button"
									class="readiness-btn readiness-btn-primary"
									disabled={busyActionKey !== null}
									onclick={() => issue.action && executeAction(issue.action, issue.id)}
								>
									{busyActionKey === `${issue.id}:${issue.action.kind}`
										? 'Working…'
										: issue.action.label}
								</button>
							{/if}
						</li>
					{/each}
				</ul>
			</div>
		{/if}

		<div class="health-pill tone-{pillTone}">
			<button
				bind:this={triggerBtnEl}
				type="button"
				class="health-pill-trigger"
				aria-expanded={trayOpen}
				aria-controls="studio-health-tray"
				onclick={() => (trayOpen = !trayOpen)}
			>
				<span class="readiness-dot" aria-hidden="true"></span>
				<span class="pill-text" role="status">
					{#if externalNotice}
						{externalNotice}
						{#if totalNoticeCount > 1}
							<span class="pill-count">+{totalNoticeCount - 1}</span>
						{/if}
					{:else if feedback && issueChecks.length === 0}
						{feedback}
					{:else if primaryBlocker}
						<strong>{primaryBlocker.title}</strong>
						{#if totalNoticeCount > 1}
							<span class="pill-count">+{totalNoticeCount - 1}</span>
						{/if}
					{/if}
				</span>
				<span class="pill-chevron">{trayOpen ? '▾' : '▴'}</span>
			</button>
			<button
				type="button"
				class="pill-dismiss"
				aria-label="Dismiss notification pill"
				title="Dismiss"
				onclick={dismissAllCurrent}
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
				<h2 id="startup-readiness-title">Studio &amp; Storage Setup Guide</h2>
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

					{#if activeCheck.id === 'working_storage' && report.storageSnapshot}
						{@const snap = report.storageSnapshot}
						<div class="storage-guide-card">
							<div class="storage-guide-head">
								<div>
									<strong>{snap.label}</strong>
									<span class="storage-guide-meta">
										{snap.kind.toUpperCase()} · {snap.mountedLocationsCount}/{snap.configuredLocationsCount} configured drives online
									</span>
								</div>
								{#if snap.freeBytes !== null && snap.totalBytes !== null}
									<span class="storage-guide-cap">
										{formatStorageBytes(snap.freeBytes)} free of {formatStorageBytes(snap.totalBytes)}
										{#if snap.usedPercent !== null}({snap.usedPercent}%){/if}
									</span>
								{/if}
							</div>
							{#if snap.usedPercent !== null}
								<div class="cap-bar" aria-label="Storage utilization">
									<div
										class="cap-fill"
										class:high={snap.usedPercent >= 88}
										style={`width: ${Math.min(100, Math.max(2, snap.usedPercent))}%`}
									></div>
								</div>
							{/if}
							<ol class="storage-checklist">
								{#each snap.setupChecklist as step (step.id)}
									<li class="checklist-row">
										<span class="check-mark" class:ok={step.ok}>{step.ok ? '✓' : '!'}</span>
										<div class="checklist-copy">
											<span>{step.label}</span>
											{#if step.hint}
												<span class="checklist-hint">{step.hint}</span>
											{/if}
										</div>
									</li>
								{/each}
							</ol>
						</div>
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
					onclick={() => {
						autoRetryAttempt = 0;
						void fetchReadiness(undefined, false);
					}}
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
	.health-dock {
		position: fixed;
		bottom: var(--space-4);
		left: 50%;
		transform: translateX(-50%);
		z-index: var(--z-toast);
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: var(--space-2);
		max-width: min(36rem, calc(100vw - var(--space-6)));
	}

	.health-pill {
		display: inline-flex;
		align-items: center;
		background: var(--color-surface-glass-strong);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-full);
		box-shadow: var(--shadow-pill);
		overflow: hidden;
		font-size: var(--text-xs);
	}

	.health-pill.tone-danger {
		border-color: var(--color-status-danger-border);
		color: var(--color-status-danger);
	}

	.health-pill.tone-warn {
		border-color: var(--color-status-warn-border);
		color: var(--color-status-warn);
	}

	.health-pill.tone-ok {
		border-color: var(--color-status-ok-border);
		color: var(--color-status-ok);
	}

	.health-pill.tone-info {
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}

	.health-pill-trigger {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		background: transparent;
		border: 0;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}

	.pill-text {
		color: var(--color-text-primary);
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		max-width: 24rem;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.pill-count {
		padding: 0 var(--space-2);
		border-radius: var(--radius-full);
		background: var(--color-surface-overlay);
		color: var(--color-text-secondary);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
	}

	.pill-chevron {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
	}

	.pill-dismiss {
		border: 0;
		border-left: 1px solid var(--color-border-subtle);
		background: transparent;
		color: var(--color-text-muted);
		padding: var(--space-2) var(--space-3);
		cursor: pointer;
		font-size: var(--text-sm);
		line-height: var(--leading-none);
	}

	.pill-dismiss:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}

	.health-tray {
		width: min(34rem, calc(100vw - var(--space-6)));
		background: var(--color-surface-glass-strong);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-xl);
		box-shadow: var(--shadow-dock);
		padding: var(--space-3);
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.tray-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		padding-bottom: var(--space-2);
		border-bottom: 1px solid var(--color-border-subtle);
		font-size: var(--text-xs);
	}

	.tray-sub {
		display: block;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
	}

	.tray-header-actions {
		display: flex;
		align-items: center;
		gap: var(--space-1);
	}

	.tray-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		max-height: 18rem;
		overflow-y: auto;
	}

	.tray-item {
		display: flex;
		align-items: flex-start;
		gap: var(--space-2);
		padding: var(--space-2);
		border-radius: var(--radius-md);
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
	}

	.tray-item-copy {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		flex: 1 1 auto;
		min-width: 0;
	}

	.tray-item-text {
		font-size: var(--text-xs);
		color: var(--color-text-primary);
	}

	.tray-item-detail {
		font-size: var(--text-caption);
		color: var(--color-text-muted);
	}

	.readiness-dot {
		width: var(--space-2);
		height: var(--space-2);
		border-radius: var(--radius-full);
		background: currentColor;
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
		width: min(42rem, calc(100vw - var(--space-6)));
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

	.storage-guide-card {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-3);
		border-radius: var(--radius-md);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		margin-top: var(--space-1);
	}
	.storage-guide-head {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
		font-size: var(--text-xs);
	}
	.storage-guide-meta {
		display: block;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
	}
	.storage-guide-cap {
		font-family: var(--font-mono);
		font-size: var(--text-caption);
		color: var(--color-text-secondary);
	}
	.cap-bar {
		height: var(--space-2);
		border-radius: var(--radius-full);
		background: var(--color-surface-overlay);
		overflow: hidden;
	}
	.cap-fill {
		height: 100%;
		background: var(--color-accent-interactive);
		border-radius: var(--radius-full);
	}
	.cap-fill.high {
		background: var(--color-status-warn);
	}
	.storage-checklist {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.checklist-row {
		display: flex;
		align-items: flex-start;
		gap: var(--space-2);
		font-size: var(--text-xs);
	}
	.check-mark {
		width: var(--space-4);
		height: var(--space-4);
		border-radius: var(--radius-full);
		display: inline-flex;
		align-items: center;
		justify-content: center;
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
		flex-shrink: 0;
	}
	.check-mark.ok {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}
	.checklist-copy {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}
	.checklist-hint {
		font-size: var(--text-caption);
		color: var(--color-text-muted);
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
		margin-top: var(--space-1);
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
