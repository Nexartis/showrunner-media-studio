<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import StudioIntroduction from './StudioIntroduction.svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { SvelteDate, SvelteURLSearchParams } from 'svelte/reactivity';
	import { Button } from '$lib/components/ui';
	import { evaluateFinalReview, type FinalReviewReadiness } from '$lib/compilation/final-review';
	import type { CompilationDraft } from '$lib/compilation/draft';
	import { formatDuration } from '$lib/studio/shared';
	import { clearOperatorContext, publishOperatorContext } from '$lib/agent/telemetry';
	import {
		classifyStorage503,
		notifyStorageUnavailable,
		STUDIO_STORAGE_RECOVERED_EVENT
	} from '$lib/studio/storage-recovery';
	import type { AgentUiCommand } from '$lib/server/agent-os/types';
	import type { ShowrunnerStationDef } from './ShowrunnerMediaStudio.svelte';

	interface Props {
		showDirector?: boolean;
		sharedReadiness?: StudioReadinessSnapshot | null;
		sharedHealth?: Health | null;
		onRecheckReadiness?: () => void;
		onNavigateStation?: (
			station: string,
			options?: { projectId?: string; finalReview?: boolean; tab?: string; compId?: string }
		) => void;
		onOpenCodrive?: (prefillPrompt?: string) => void;
		onOpenStorageGuide?: () => void;
	}
	let {
		onNavigateStation,
		onOpenStorageGuide,
		onRecheckReadiness,
		sharedReadiness = null,
		sharedHealth = null,
		showDirector = false
	}: Props = $props();
	import HomeIntake from './HomeIntake.svelte';
	import { showCompilerApi, type CompilationRecord } from '$lib/show-compiler/client';
	let savedShows = $state<CompilationRecord[]>([]);
	let showListUnavailable = $state(false);
	const showCount = $derived(
		savedShows.length === 1 ? '1 saved show' : `${savedShows.length} saved shows`
	);
	function openShow(id: string) {
		onNavigateStation?.('compiler', { compId: id, tab: 'order' });
	}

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
		compilationId?: string | null;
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

	interface ReadinessStorageSnapshot {
		mode: 'custom_working_storage' | 'built_in_mac';
		label: string;
		kind: 'local' | 'external' | 'nas';
		online: boolean;
		status: 'online' | 'warming_up' | 'permission_required' | 'offline' | 'restart_pending';
		totalBytes: number | null;
		freeBytes: number | null;
		usedBytes: number | null;
		usedPercent: number | null;
		mountedLocationsCount: number;
		configuredLocationsCount: number;
		restartRequired: boolean;
		lastVerifiedAt: string | null;
	}
	interface ReadinessConfigSnapshot {
		mediaEngineLabel: string;
		mediaEngineOk: boolean;
		showrunnerName: string | null;
		showrunnerAccount: string | null;
		showrunnerConnected: boolean;
		codriveProvider: string | null;
		codriveReady: boolean;
		autopilotEnabled: boolean | null;
		catalogHealthy: boolean;
		catalogTotal: number;
	}
	interface StudioReadinessSnapshot {
		ready: boolean;
		needsAttentionCount: number;
		storageSnapshot?: ReadinessStorageSnapshot;
		configSnapshot?: ReadinessConfigSnapshot;
	}

	let loading = $state(true);
	let refreshing = $state(false);
	let storageReconnecting = $state(false);
	let storageRetryTimer: ReturnType<typeof setTimeout> | null = null;
	let storageRetryAttempt = 0;
	let error = $state('');
	let localReadiness = $state<StudioReadinessSnapshot | null>(null);
	const studioReadiness = $derived(sharedReadiness ?? localReadiness);
	let loadController: AbortController | null = null;
	let brandItems = $state<BrandItem[]>([]);
	let brandSummary = $state<BrandSummary | null>(null);
	let drafts = $state<DraftListItem[]>([]);
	let pendingSelectProjectId = $state<string | null>(null);
	let currentDraft = $state<CompilationDraft | null>(null);
	let currentRecord = $state<{ projectId: string; revision: number; sha256: string } | null>(null);
	let readiness = $state<FinalReviewReadiness | null>(null);
	let jobs = $state<Job[]>([]);
	let latestWheel = $state<FinalWheel | null>(null);
	let health = $state<Health>({ state: 'checking' });

	$effect(() => {
		if (sharedHealth && sharedHealth.state !== 'checking') {
			health = sharedHealth;
		}
	});
	// Loaded dynamically: Home renders inside the nav component, so a static
	// import of that component would be a module cycle at SSR.
	let navStations = $state<ShowrunnerStationDef[]>([]);
	type FailureKey = 'branding' | 'drafts' | 'jobs' | 'wheel' | 'health' | 'draftDetail';
	let failures = $state<Partial<Record<FailureKey, string>>>({});
	const storageOwnedByHealthPill = $derived(
		storageReconnecting ||
			Boolean(studioReadiness?.storageSnapshot && !studioReadiness.storageSnapshot.online)
	);
	const nonStorageFailures = $derived.by(() => {
		const entries = Object.entries(failures);
		if (!storageOwnedByHealthPill) return entries;
		return entries.filter(([, msg]) => !/working storage|storage/iu.test(msg ?? ''));
	});
	const nonStorageFailureCount = $derived(nonStorageFailures.length);

	function humanizeBytes(bytes: number | null | undefined): string {
		if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0)
			return 'size unavailable';
		if (bytes < 1e3) return `${bytes} B`;
		if (bytes < 1e6) return `${(bytes / 1e3).toFixed(1)} KB`;
		if (bytes < 1e9) return `${(bytes / 1e6).toFixed(1)} MB`;
		if (bytes < 1e12) return `${(bytes / 1e9).toFixed(1)} GB`;
		return `${(bytes / 1e12).toFixed(2)} TB`;
	}

	function basenameOf(value: string | null | undefined): string {
		if (!value) return '';
		return value.split(/[\\/]/u).filter(Boolean).at(-1) ?? value;
	}

	const realItems = $derived(brandItems.filter((item) => !item.isTest));
	const openLabels = $derived(
		realItems.filter((item) => ['pending', 'needs_correction'].includes(item.decision))
	);
	const corrections = $derived(
		openLabels.filter((item) => item.decision === 'needs_correction').length
	);
	const approvedReal = $derived(realItems.filter((item) => item.decision === 'approved').length);
	// Same predicate as Label Review: approved AND (verified or needs review).
	const labelsDoneCount = $derived(
		realItems.filter(
			(item) =>
				item.decision === 'approved' && ['verified', 'needs_review'].includes(item.researchStatus)
		).length
	);
	const labelsDone = $derived(realItems.length > 0 && labelsDoneCount === realItems.length);
	const researchReviewed = $derived(
		realItems.filter((item) => ['verified', 'needs_review'].includes(item.researchStatus)).length
	);
	const realVerified = $derived(
		realItems.filter((item) => item.researchStatus === 'verified').length
	);
	const realNeedsReview = $derived(
		realItems.filter((item) => item.researchStatus === 'needs_review').length
	);
	const realUnverified = $derived(
		realItems.filter((item) => item.researchStatus === 'unverified').length
	);
	const readyForFinal = $derived(readiness?.ready ?? false);
	const currentDraftHoldClips = $derived(
		currentDraft?.clips.filter((clip) => (clip.holdReasons?.length ?? 0) > 0).length ?? 0
	);
	const activeListItem = $derived(
		drafts.find((draft) => draft.projectId === currentRecord?.projectId) ?? drafts[0] ?? null
	);
	const latestJob = $derived(jobs[0] ?? null);
	const JOB_STATUS_LABEL: Record<string, string> = {
		queued: 'Queued',
		running: 'Running',
		completed: 'Completed',
		failed: 'Failed',
		cancelled: 'Cancelled'
	};

	function jobStatusLabel(status: string): string {
		return JOB_STATUS_LABEL[status] ?? status.replaceAll('_', ' ');
	}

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

	async function loadDraftDetail(projectId: string): Promise<void> {
		try {
			const detail = await readJson(
				`/api/local/compilations?projectId=${encodeURIComponent(projectId)}`
			);
			if (detail.draft) {
				currentDraft = detail.draft as CompilationDraft;
				currentRecord = detail.record as {
					projectId: string;
					revision: number;
					sha256: string;
				};
				readiness = evaluateFinalReview(currentDraft, currentDraft.finalReview ?? null);
			}
		} catch (cause) {
			failures.draftDetail = messageOf(cause);
		}

		// Only a wheel that belongs to the open compilation is shown. The route
		// accepts a projectId filter; when it ignores it, the client-side
		// projectId comparison above still keeps the card honest.
		latestWheel = null;
		if (currentRecord) {
			try {
				const wheel = await readJson(
					`/api/compilation/final-wheel/latest?projectId=${encodeURIComponent(currentRecord.projectId)}`
				);
				const candidate = (wheel.wheel as FinalWheel | null) ?? null;
				latestWheel =
					candidate && (!candidate.projectId || candidate.projectId === currentRecord.projectId)
						? candidate
						: null;
			} catch (cause) {
				failures.wheel = messageOf(cause);
			}
		}
	}

	function handleAgentUiCommand(event: Event): void {
		const cmd = (event as CustomEvent<AgentUiCommand>).detail;
		if (!cmd || !cmd.type) return;
		const p = cmd.payload ?? {};
		if (p.station && p.station !== 'home' && p.station !== 'inbox') return;
		if (cmd.type === 'refresh_station') {
			void load();
		} else if (cmd.type === 'select_item') {
			const targetId =
				typeof p.projectId === 'string'
					? p.projectId
					: typeof p.compId === 'string'
						? p.compId
						: typeof p.itemId === 'string'
							? p.itemId
							: '';
			if (targetId) {
				const match = drafts.find(
					(draft) =>
						draft.projectId === targetId || draft.title.toLowerCase() === targetId.toLowerCase()
				);
				if (match) {
					pendingSelectProjectId = null;
					void loadDraftDetail(match.projectId);
				} else if (loading || drafts.length === 0) {
					pendingSelectProjectId = targetId;
				}
			}
		}
	}

	$effect(() => {
		publishOperatorContext({
			station: 'home',
			activeCompId: currentRecord?.projectId ?? null,
			selectedTitle: currentDraft?.title ?? null,
			dirty: false
		});
	});

	let prevStorageOnline: boolean | undefined;
	$effect(() => {
		const isOnline = studioReadiness?.storageSnapshot?.online;
		const recoveredFromOffline = prevStorageOnline === false && isOnline === true;
		prevStorageOnline = isOnline;
		if (!recoveredFromOffline) return;
		untrack(() => {
			if (storageReconnecting || showListUnavailable || Object.keys(failures).length > 0) {
				storageReconnecting = false;
				storageRetryAttempt = 0;
				void load();
			}
		});
	});

	onMount(() => {
		const onStorageRecovered = () => {
			if (storageReconnecting || showListUnavailable || Object.keys(failures).length > 0) {
				storageReconnecting = false;
				storageRetryAttempt = 0;
				void load();
			}
		};
		window.addEventListener('agent-os:ui-command', handleAgentUiCommand);
		window.addEventListener(STUDIO_STORAGE_RECOVERED_EVENT, onStorageRecovered);
		window.dispatchEvent(
			new CustomEvent('agent-os:station-ready', { detail: { station: 'home' } })
		);
		void load();
		void import('./ShowrunnerMediaStudio.svelte')
			.then((module) => {
				navStations = module.STATIONS ?? [];
			})
			.catch(() => {
				navStations = [];
			});
		return () => {
			loadController?.abort();
			if (storageRetryTimer) {
				clearTimeout(storageRetryTimer);
				storageRetryTimer = null;
			}
			window.removeEventListener('agent-os:ui-command', handleAgentUiCommand);
			window.removeEventListener(STUDIO_STORAGE_RECOVERED_EVENT, onStorageRecovered);
			window.dispatchEvent(
				new CustomEvent('agent-os:station-unmounted', { detail: { station: 'home' } })
			);
			clearOperatorContext();
		};
	});

	type JsonRecord = Record<string, unknown>;

	async function readJson(url: string, signal?: AbortSignal): Promise<JsonRecord> {
		const response = await fetch(url, { signal });
		const data = (await response.json().catch(() => ({}))) as JsonRecord;
		if (!response.ok || data.ok === false) {
			const message =
				typeof data.message === 'string'
					? data.message
					: `Request failed with HTTP ${response.status}`;
			const err = new Error(message) as Error & { status?: number; payload?: JsonRecord };
			err.status = response.status;
			err.payload = data;
			throw err;
		}
		return data;
	}

	function scheduleHomeStorageRetry(retryAfterMs = 2_500): void {
		if (storageRetryTimer) clearTimeout(storageRetryTimer);
		const schedule = [1_500, 3_000, 6_000, 12_000];
		const delay =
			storageRetryAttempt === 0
				? retryAfterMs
				: schedule[Math.min(storageRetryAttempt, schedule.length - 1)]!;
		storageRetryAttempt += 1;
		storageRetryTimer = setTimeout(() => {
			storageRetryTimer = null;
			void load();
		}, delay);
	}

	async function load(): Promise<void> {
		loadController?.abort();
		const controller = new AbortController();
		loadController = controller;
		const isFirstLoad = loading;
		if (!isFirstLoad) refreshing = true;
		error = '';
		failures = {};
		try {
			const parentOwnsStartupProbes = Boolean(onRecheckReadiness);
			const [readinessResult, brandResult, draftResult, jobResult, healthResult, compilerResult] =
				await Promise.allSettled([
					sharedReadiness
						? Promise.resolve(sharedReadiness as unknown as JsonRecord)
						: parentOwnsStartupProbes && isFirstLoad
							? Promise.resolve(null)
							: readJson('/api/local/readiness', controller.signal),
					readJson('/api/branding/review', controller.signal),
					readJson('/api/local/compilations', controller.signal),
					readJson('/api/branding/rebrand', controller.signal),
					sharedHealth && sharedHealth.state !== 'checking'
						? Promise.resolve({ data: sharedHealth } as unknown as JsonRecord)
						: parentOwnsStartupProbes && isFirstLoad
							? Promise.resolve(null)
							: readJson('/api/health', controller.signal),
					showDirector ? showCompilerApi.fetchState() : null
				]);
			if (controller.signal.aborted) return;
			if (readinessResult.status === 'fulfilled' && readinessResult.value && !sharedReadiness) {
				localReadiness = readinessResult.value as unknown as StudioReadinessSnapshot;
			}
			const library = compilerResult.status === 'fulfilled' ? compilerResult.value : null;
			const sawStorage503 =
				(library && classifyStorage503(library.status, library.data).isStorage503) ||
				[brandResult, draftResult, jobResult].some((r) => {
					if (r.status !== 'rejected') return false;
					const errObj = r.reason as { status?: number; payload?: unknown } | null;
					return Boolean(
						errObj && classifyStorage503(errObj.status ?? 0, errObj.payload).isStorage503
					);
				});
			if (sawStorage503) {
				storageReconnecting = true;
				notifyStorageUnavailable({ state: 'reconnecting', recoverable: true });
				scheduleHomeStorageRetry(2_500);
			} else {
				storageReconnecting = false;
				storageRetryAttempt = 0;
				if (storageRetryTimer) {
					clearTimeout(storageRetryTimer);
					storageRetryTimer = null;
				}
			}
			showListUnavailable =
				showDirector && !sawStorage503 && (!library?.ok || !Array.isArray(library.data.comps));
			savedShows = library?.ok && Array.isArray(library.data.comps) ? library.data.comps : [];

			if (brandResult.status === 'fulfilled') {
				brandItems = (brandResult.value.items as BrandItem[]) ?? [];
				brandSummary = (brandResult.value.summary as BrandSummary | null) ?? null;
			} else {
				failures.branding = messageOf(brandResult.reason);
				error = `Label Review unavailable: ${failures.branding}`;
			}

			if (draftResult.status === 'fulfilled') {
				drafts = ((draftResult.value.drafts as DraftListItem[]) ?? []).sort((a, b) =>
					a.title.localeCompare(b.title)
				);
			} else {
				failures.drafts = messageOf(draftResult.reason);
				error = error
					? `${error} Compilation drafts unavailable: ${failures.drafts}`
					: `Compilation drafts unavailable: ${failures.drafts}`;
			}

			if (jobResult.status === 'fulfilled') {
				jobs = (jobResult.value.jobs as Job[]) ?? [];
			} else {
				failures.jobs = messageOf(jobResult.reason);
			}

			const healthData =
				healthResult.status === 'fulfilled' && healthResult.value
					? (healthResult.value.data as
							| {
									runtime?: string;
									environment?: string;
									checkedAt?: string;
									capabilities?: { hardwareAcceleration?: string };
							  }
							| undefined)
					: undefined;
			if (typeof healthData?.runtime === 'string' && healthData.checkedAt) {
				health = {
					state: 'ok',
					runtime: healthData.runtime,
					environment: healthData.environment,
					hardwareAcceleration: healthData.capabilities?.hardwareAcceleration,
					checkedAt: healthData.checkedAt
				};
			} else if (sharedHealth && sharedHealth.state !== 'checking') {
				health = sharedHealth;
			} else if (healthResult.status === 'rejected') {
				health = { state: 'offline' };
				failures.health = messageOf(healthResult.reason);
			}

			const pendingTarget = pendingSelectProjectId;
			pendingSelectProjectId = null;
			const pendingMatch = pendingTarget
				? drafts.find(
						(draft) =>
							draft.projectId === pendingTarget ||
							draft.title.toLowerCase() === pendingTarget.toLowerCase()
					)
				: null;
			const requestedProjectId =
				typeof window !== 'undefined'
					? new URL(window.location.href).searchParams.get('projectId')
					: null;
			const activeProjectId =
				pendingMatch?.projectId ??
				(requestedProjectId && drafts.some((draft) => draft.projectId === requestedProjectId)
					? requestedProjectId
					: drafts[0]?.projectId);
			if (activeProjectId) {
				await loadDraftDetail(activeProjectId);
			} else {
				latestWheel = null;
			}
		} catch (cause) {
			error = messageOf(cause);
		} finally {
			loading = false;
			refreshing = false;
		}
	}

	function messageOf(cause: unknown): string {
		return cause instanceof Error ? cause.message : String(cause);
	}

	function navigate(station: string): void {
		const projectId = currentRecord?.projectId;
		if (onNavigateStation) {
			onNavigateStation(station, projectId ? { projectId } : undefined);
			return;
		}
		const params = new SvelteURLSearchParams({ station });
		if (projectId) params.set('projectId', projectId);
		void goto(resolve(`/?${params.toString()}` as '/'));
	}

	function openFinalReview(): void {
		if (onNavigateStation) {
			onNavigateStation('master', { tab: 'final-review' });
			return;
		}
		void goto(resolve('/?station=master&tab=final-review' as '/'));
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

	/** The artifact route keys on compilationId; the compiled URI carries it. */
	function wheelCompilationId(wheel: FinalWheel | null): string | null {
		if (!wheel) return null;
		if (wheel.compilationId) return wheel.compilationId;
		return wheel.artifact?.artifactUri?.match(/media-compilation-[a-f0-9]{32}/u)?.[0] ?? null;
	}

	const wheelArtifactHref = $derived.by(() => {
		const compilationId = wheelCompilationId(latestWheel);
		return compilationId
			? `/api/compilation/final-wheel/artifact?compilationId=${encodeURIComponent(compilationId)}`
			: '';
	});
	const wheelDownloadName = $derived(
		basenameOf(latestWheel?.artifact?.artifactUri) || 'master.mp4'
	);

	function reviewDecisionLabel(role: string, decision: string | null | undefined): string | null {
		if (!decision) return null;
		if (decision === 'approved') return `${role} approved`;
		if (decision === 'needs_work') return `${role} needs work`;
		if (decision === 'pending') return `${role} pending`;
		return `${role} ${decision.replaceAll('_', ' ')}`;
	}

	const wheelReviewLabel = $derived.by(() => {
		const review = latestWheel?.review;
		if (!review) return null;
		const parts = [
			review.playlistTitle,
			reviewDecisionLabel('Operator', review.operatorDecision),
			reviewDecisionLabel('Curator', review.curatorDecision)
		].filter((part): part is string => Boolean(part));
		return parts.length ? parts.join(' · ') : null;
	});

	const stages = $derived([
		{
			number: '01',
			label: 'Intake',
			detail: failures.branding
				? 'Intake summary unavailable'
				: realItems.length
					? `${realItems.length} videos in intake`
					: 'Waiting for downloads',
			state: realItems.length ? 'done' : 'waiting',
			action: 'Import video',
			station: 'inbox',
			tab: 'ingest'
		},
		{
			number: '02',
			label: 'Labels & research',
			detail: failures.branding
				? 'Label Review unavailable'
				: brandSummary
					? `${approvedReal}/${realItems.length} approved · ${realNeedsReview} need research`
					: 'Awaiting intake',
			state: labelsDone ? 'done' : realItems.length ? 'active' : 'waiting',
			action: 'Review incoming labels',
			station: 'branding'
		},
		{
			number: '03',
			label: 'Compilation',
			detail: currentDraft
				? `${currentDraft.clips.length} clips · ${formatDuration(activeListItem?.durationSeconds ?? 0)}`
				: savedShows.length
					? showCount
					: showListUnavailable
						? 'Library unavailable'
						: failures.drafts
							? 'Compilation drafts unavailable'
							: 'No compilation draft opened',
			state: currentDraft || savedShows.length ? 'active' : 'waiting',
			action: 'Show Compiler',
			station: 'compiler'
		},
		{
			number: '04',
			label: 'Final review',
			detail: readyForFinal
				? 'Operator and Curator approved'
				: currentDraft
					? `${currentDraftHoldClips} ${currentDraftHoldClips === 1 ? 'advisory note' : 'advisory notes'} · Ready for Curator sign-off`
					: savedShows.length
						? 'Check each show in Final Review'
						: 'Waiting for a compilation draft',
			state: readyForFinal ? 'done' : currentDraft ? 'active' : 'waiting',
			action: 'Final review',
			station: 'master',
			tab: 'final-review',
			finalReview: true
		},
		{
			number: '05',
			label: 'Delivery',
			detail: latestWheel
				? `Master wheel exported ${latestWheel.finalizedAt?.slice(0, 10) ?? 'recently'} · ${
						wheelRecorded ? 'artifact recorded' : 'artifact evidence pending'
					}`
				: failures.wheel
					? 'Master wheel lookup unavailable'
					: readyForFinal
						? 'Ready to review export options'
						: 'Requires final sign-off',
			state: latestWheel ? 'done' : readyForFinal ? 'active' : 'waiting',
			action: latestWheel ? 'Open master wheel' : 'Master & Deliver',
			station: 'master',
			tab: latestWheel ? 'wheels' : 'final-review',
			...(latestWheel && wheelArtifactHref ? { artifactHref: wheelArtifactHref } : {})
		}
	]);

	const nextActions = $derived([
		{
			label: openLabels.length
				? `Review ${openLabels.length} incoming ${openLabels.length === 1 ? 'label' : 'labels'}`
				: realItems.length
					? 'Check label decisions'
					: 'Open the label queue',
			detail: failures.branding
				? 'Queue unavailable · Retry from Brand & Label'
				: openLabels.length
					? `${openLabels.length - corrections} pending · ${corrections} flagged for correction`
					: `${approvedReal} approved · ${realItems.filter((item) => item.decision === 'held').length} held`,
			station: 'branding'
		},
		{
			label: 'Open Show Compiler',
			detail: currentDraft
				? `${currentDraft.clips.length} clips · ${currentDraftHoldClips} ${currentDraftHoldClips === 1 ? 'clip with holds' : 'clips with holds'}`
				: savedShows.length
					? showCount + ' in the library'
					: 'Build and verify this week’s broadcast lineup',
			station: 'compiler'
		},
		latestWheel && wheelArtifactHref
			? {
					label: 'Review exported master',
					detail: 'Review the exported master and playlist.',
					artifactHref: wheelArtifactHref
				}
			: {
					label: readyForFinal ? 'Review delivery options' : 'Open final review',
					detail: readyForFinal
						? 'The master wheel is approved for export'
						: 'Resolve holds and complete Final Sign-off',
					station: 'master',
					tab: 'final-review',
					finalReview: true
				}
	]);

	function openAction(action: {
		station?: string;
		tab?: string;
		finalReview?: boolean;
		artifactHref?: string;
	}): void {
		if (action.artifactHref) {
			window.open(action.artifactHref, '_blank', 'noopener,noreferrer');
			return;
		}
		if (action.finalReview) openFinalReview();
		else if (action.station) {
			if (onNavigateStation)
				onNavigateStation(action.station, action.tab ? { tab: action.tab } : undefined);
			else navigate(action.station);
		}
	}
</script>

<div class="home-dashboard" class:loading>
	<StudioIntroduction openInbox={() => onNavigateStation?.('inbox', { tab: 'submissions' })} />
	{#if showDirector}<HomeIntake
			onManage={() => onNavigateStation?.('settings', { tab: 'automation' })}
		/>{/if}

	{#if loading}
		<div class="home-skeleton" aria-busy="true" aria-label="Loading production overview">
			<div class="skeleton rail-skeleton"></div>
			<div class="skeleton-grid">
				<div class="skeleton-col">
					<div class="skeleton panel-skeleton"></div>
					<div class="skeleton panel-skeleton"></div>
				</div>
				<div class="skeleton-col">
					<div class="skeleton panel-skeleton"></div>
					<div class="skeleton panel-skeleton"></div>
				</div>
			</div>
		</div>
	{:else}
		<header class="week-summary">
			<h2>{weekLabel}</h2>
			<span
				>{failures.branding
					? 'Label data unavailable'
					: `${approvedReal} of ${realItems.length} labels approved`}</span
			>
			<span class:cleared={readyForFinal}
				>{readyForFinal
					? 'Ready for final export'
					: savedShows.length && !currentDraft
						? 'Review status by show'
						: 'Awaiting final review'}</span
			>
		</header>

		{#if nonStorageFailureCount > 0}
			<div class="home-error" role="alert">
				<p>
					Some production data could not be loaded ({nonStorageFailures
						.map(([k]) => k)
						.join(', ')}).
				</p>
				<Button variant="secondary" size="sm" onclick={() => void load()} disabled={loading || refreshing}
					>Retry</Button
				>
			</div>
		{/if}

		<ol
			class="stage-rail"
			aria-label="Weekly production stages"
			data-oaei-target="inbox-overview-stages"
		>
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
				{#if savedShows.length}
					<section class="home-card" aria-label="Show Compiler library">
						<div class="card-heading">
							<div>
								<p class="eyebrow">Show Compiler</p>
								<h2>{showCount}</h2>
							</div>
							<Button variant="secondary" size="sm" onclick={() => void load()} disabled={loading}
								>Refresh</Button
							>
						</div>
						<div class="shows">
							{#each savedShows as show (show.id)}
								{@const count = show.items?.length || show.clipIds?.length || 0}
								<button type="button" class="show-entry" onclick={() => openShow(show.id)}>
									<strong>{show.title || show.name || show.id}</strong>
									<span>{count} {count === 1 ? 'cue' : 'cues'}</span>
									<span class="resume">Open <span aria-hidden="true">→</span></span>
								</button>
							{/each}
						</div>
					</section>
				{:else if showListUnavailable && !currentDraft}
					<section class="home-card" aria-label="Show Compiler library">
						<h2>Show library unavailable</h2>
						<p class="empty-copy">Check the working storage connection, then refresh.</p>
						<Button variant="secondary" size="sm" onclick={() => void load()} disabled={loading}
							>Retry</Button
						>
					</section>
				{/if}
				{#if currentDraft || (!savedShows.length && !showListUnavailable)}
					<section
						class="home-card current-show"
						aria-label="Current weekly compilation"
						data-oaei-target="inbox-overview-current-show"
					>
						<div class="card-heading">
							<div>
								<p class="eyebrow">CURRENT SHOW</p>
								<h2>
									{currentDraft?.title ??
										(failures.drafts
											? 'Compilation drafts unavailable'
											: 'No compilation draft yet')}
								</h2>
							</div>
							{#if currentRecord}<span class="revision">REV {currentRecord.revision}</span>{/if}
						</div>
						{#if currentDraft}
							<div class="show-metrics">
								<div><strong>{currentDraft.clips.length}</strong> <span>videos</span></div>
								<div>
									<strong>{formatDuration(activeListItem?.durationSeconds ?? 0)}</strong>
									<span>runtime</span>
								</div>
								<div>
									<strong>{currentDraftHoldClips}</strong>
									<span>{currentDraftHoldClips === 1 ? 'clip with holds' : 'clips with holds'}</span
									>
								</div>
								<div>
									<strong>{readyForFinal ? 'Ready' : 'Held'}</strong> <span>final review</span>
								</div>
							</div>
							<div class="show-footer">
								<span class="hint">Source branding is preserved in the wheel.</span>
								<Button variant="secondary" size="sm" onclick={openFinalReview}>
									{readyForFinal ? 'Review delivery options' : 'Open final review'}
								</Button>
							</div>
						{:else if failures.drafts}
							<p class="empty-copy">
								The compilation draft list could not be loaded: {failures.drafts}
							</p>
							<Button variant="secondary" size="sm" onclick={() => void load()} disabled={loading}>
								Retry
							</Button>
						{:else}
							<p class="empty-copy">Open Show Compiler to start this week’s running order.</p>
							<Button variant="secondary" size="sm" onclick={() => navigate('compiler')}>
								Open Show Compiler
							</Button>
						{/if}
					</section>
				{/if}
				<section
					class="home-card"
					aria-label="Next actions"
					data-oaei-target="inbox-overview-next-actions"
				>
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
									>{jobStatusLabel(latestJob.status)} · {latestJob.completed ??
										0}/{latestJob.itemCount} branded</span
								>
							</div>
							<progress value={latestJob.progress ?? 0} max="1"></progress>
						</div>
					{:else if failures.jobs}
						<p class="empty-copy">Re-brand activity unavailable: {failures.jobs}</p>
					{:else}
						<p class="empty-copy">
							No re-brand job has run yet. Approved labels can be re-branded from the Brand &amp;
							Label station.
						</p>
					{/if}
					<div class="activity-row">
						<div>
							<strong>Master wheel</strong>
							<span>
								{latestWheel
									? `${latestWheel.finalizedAt?.slice(0, 10) ?? 'exported'} · ${latestWheel.artifact?.sha256?.slice(0, 12) ?? 'sha unavailable'}…`
									: failures.wheel
										? `Master wheel lookup unavailable: ${failures.wheel}`
										: currentRecord
											? 'No master wheel exported for this compilation yet'
											: savedShows.length
												? 'Check master status in Master & Deliver'
												: 'Open a compilation draft to see its master wheel'}
							</span>
						</div>
						{#if latestWheel}
							<span class="mono">{basenameOf(wheelArtifactLabel) || wheelArtifactLabel}</span>
							{#if wheelArtifactHref}
								<div class="activity-actions">
									<a
										class="wheel-artifact-link"
										href={resolve(wheelArtifactHref as '/')}
										target="_blank"
										rel="noreferrer">Open wheel</a
									>
									<a
										class="wheel-artifact-link"
										href={resolve(
											`${wheelArtifactHref}${wheelArtifactHref.includes('?') ? '&' : '?'}download=1` as '/'
										)}
										download={wheelDownloadName}>Download</a
									>
								</div>
							{/if}
							{#if latestWheel.artifact?.totalDurationSeconds != null}
								<span class="mono">
									{formatDuration(latestWheel.artifact.totalDurationSeconds)}
									{#if latestWheel.artifact.byteLength != null}
										· {humanizeBytes(latestWheel.artifact.byteLength)}
									{/if}
								</span>
							{/if}
							{#if wheelReviewLabel}
								<span class="mono">{wheelReviewLabel}</span>
							{/if}
						{/if}
					</div>
					<div class="activity-row activity-row-split">
						<div>
							<strong>SIGNAL research</strong>
							<span>
								{realVerified} verified · {realNeedsReview} need review · {realUnverified} unverified
							</span>
						</div>
						<Button variant="ghost" size="sm" onclick={() => navigate('branding')}
							>Open labels</Button
						>
					</div>
				</section>
			</div>

			<aside class="home-side">
				<section
					class="home-card readiness"
					aria-label="Storage and basic config snapshot"
					data-oaei-target="inbox-overview-readiness"
				>
					<div class="card-heading">
						<h2>Storage &amp; Config</h2>
						<Button
							variant="ghost"
							size="sm"
							onclick={() => {
								if (onRecheckReadiness) onRecheckReadiness();
								void load();
							}}
							disabled={loading || refreshing}
						>
							{refreshing ? 'Checking…' : 'Re-check'}
						</Button>
					</div>

					{#if studioReadiness?.storageSnapshot}
						{@const snap = studioReadiness.storageSnapshot}
						<div class="storage-snap-box">
							<div class="storage-snap-top">
								<span
									class="status-dot"
									class:ok={snap.online}
									class:degraded={!snap.online && snap.status === 'warming_up'}
									class:offline={!snap.online && snap.status !== 'warming_up'}
								></span>
								<div class="storage-snap-copy">
									<strong>{snap.label}</strong>
									<span>
										{snap.status === 'online'
											? 'Online & verified'
											: snap.status === 'warming_up'
												? 'Warming up · auto-retrying'
												: snap.status === 'permission_required'
													? 'macOS volume permission needed'
													: snap.status === 'restart_pending'
														? 'Restart required to activate'
														: 'Offline — reconnect drive'}
									</span>
								</div>
							</div>
							{#if snap.freeBytes !== null && snap.totalBytes !== null}
								<div class="snap-cap-row">
									<span>{humanizeBytes(snap.freeBytes)} free</span>
									<span>{humanizeBytes(snap.totalBytes)} total ({snap.usedPercent ?? 0}%)</span>
								</div>
								<div class="snap-cap-bar">
									<div
										class="snap-cap-fill"
										class:warn={(snap.usedPercent ?? 0) >= 88}
										style={`width: ${Math.min(100, Math.max(2, snap.usedPercent ?? 0))}%`}
									></div>
								</div>
							{/if}
							<div class="snap-actions">
								{#if onOpenStorageGuide}
									<Button variant="secondary" size="sm" onclick={onOpenStorageGuide}>
										Storage setup guide
									</Button>
								{/if}
								<Button
									variant="ghost"
									size="sm"
									onclick={() => onNavigateStation?.('settings', { tab: 'storage' })}
								>
									Storage settings
								</Button>
							</div>
						</div>
					{:else}
						<div class="readiness-row">
							<span class="status-dot {health.state}"></span>
							<div>
								<strong
									>{health.state === 'ok'
										? 'Media Studio ready'
										: health.state === 'checking'
											? 'Checking Media Studio…'
											: health.state === 'degraded'
												? 'Media Studio degraded'
												: 'Media Studio offline'}</strong
								>
								<span>{health.hardwareAcceleration ?? 'Checking encoder…'}</span>
							</div>
						</div>
					{/if}

					<dl class="detail-list">
						<div>
							<dt>Media engine</dt>
							<dd>
								{studioReadiness?.configSnapshot?.mediaEngineLabel ??
									(health.hardwareAcceleration === 'videotoolbox'
										? 'FFmpeg · Apple VideoToolbox'
										: (health.hardwareAcceleration ?? 'Checking…'))}
							</dd>
						</div>
						<div>
							<dt>Showrunner</dt>
							<dd>
								{studioReadiness?.configSnapshot?.showrunnerConnected
									? `${studioReadiness.configSnapshot.showrunnerName}${studioReadiness.configSnapshot.showrunnerAccount ? ` · ${studioReadiness.configSnapshot.showrunnerAccount}` : ''}`
									: 'Not connected'}
							</dd>
						</div>
						<div>
							<dt>Co-Drive</dt>
							<dd>
								{studioReadiness?.configSnapshot?.codriveReady
									? `${studioReadiness.configSnapshot.codriveProvider}${studioReadiness.configSnapshot.autopilotEnabled ? ' · Autopilot on' : ''}`
									: 'Not configured'}
							</dd>
						</div>
						<div>
							<dt>Research review</dt>
							<dd>
								{failures.branding
									? 'Waiting for storage'
									: `${researchReviewed} of ${realItems.length} labels researched`}
							</dd>
						</div>
					</dl>
				</section>

				<section class="home-card shortcuts" aria-label="Keyboard shortcuts">
					<div class="card-heading"><h2>Keyboard</h2></div>
					<div class="shortcut-grid">
						{#each navStations as station (station.id)}
							<span
								><kbd>Alt</kbd><kbd>{station.hotkey.replace(/^Alt\+/, '')}</kbd>
								{station.label}</span
							>
						{:else}
							<span class="shortcut-unavailable">Station shortcuts unavailable.</span>
						{/each}
						<span><kbd>⌘</kbd><kbd>K</kbd> Command palette</span>
						<span><kbd>⌘</kbd><kbd>.</kbd> Agent Co-Drive</span>
					</div>
				</section>
			</aside>
		</div>
	{/if}
</div>

<style>
	.home-dashboard {
		container: overview / inline-size;
		height: 100%;
		overflow: auto;
		padding: 1.25rem 1.5rem 2rem;
		color: var(--color-text-primary);
		background:
			radial-gradient(circle at 12% 0%, var(--color-accent-interactive-soft), transparent 32rem),
			var(--color-surface-bg);
	}
	.home-card,
	.stage-rail,
	.home-error {
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		border-radius: var(--radius-xl);
	}
	.week-summary {
		display: flex;
		align-items: center;
		gap: 0.5rem 1.2rem;
		flex-wrap: wrap;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		margin-top: 1.3rem;
	}
	.week-summary h2 {
		font-size: var(--text-lg);
		color: var(--color-text-primary);
		margin: 0 auto 0 0;
		letter-spacing: -0.02em;
	}
	.week-summary .cleared {
		color: var(--color-status-ok);
	}
	.eyebrow {
		margin: 0 0 0.35rem;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
	}
	.home-error {
		margin-top: 0.7rem;
		padding: 0.6rem 0.8rem;
		border-color: var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
		font-size: var(--text-sm);
	}
	.home-error p {
		margin: 0 0 0.35rem;
	}
	.failure-list {
		margin: 0 0 0.5rem;
		padding-left: 1.1rem;
		display: grid;
		gap: 0.15rem;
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
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
	}
	.stage-copy span {
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		line-height: var(--leading-snug);
	}
	.stage {
		position: relative;
		align-content: space-between;
		transition: background var(--duration-fast) var(--ease-standard);
	}
	.stage:hover,
	.stage:focus-within {
		background: var(--color-surface-raised);
	}
	.stage-action {
		grid-column: 2;
		justify-self: start;
		align-self: end;
		display: flex;
		align-items: center;
		gap: 0.35rem;
		font: inherit;
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		color: var(--color-accent-interactive);
		cursor: pointer;
		text-align: left;
		background: transparent;
		border: none;
		padding: 0.35rem 0 0.1rem;
	}
	.stage-action::after {
		content: '↗';
		font-size: 1.05em;
	}
	.stage-action::before {
		position: absolute;
		inset: 0;
		content: '';
	}
	.stage-action:focus-visible::before {
		outline: 2px solid var(--color-accent-interactive);
		outline-offset: -3px;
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
	.shows {
		display: grid;
		margin-top: 0.55rem;
	}
	.show-entry {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto auto;
		gap: 0.9rem;
		width: 100%;
		font: inherit;
		font-size: var(--text-sm);
		font-variant-numeric: tabular-nums;
		padding: 0.85rem 0.4rem;
		text-align: left;
		align-items: center;
		cursor: pointer;
		border: none;
		border-top: 1px solid var(--color-border-subtle);
		background: transparent;
		color: var(--color-text-muted);
	}
	.show-entry strong {
		font-weight: var(--weight-medium);
		color: var(--color-text-primary);
		text-overflow: ellipsis;
		overflow: hidden;
		white-space: nowrap;
	}
	.show-entry:hover,
	.show-entry:focus-visible {
		background: var(--color-accent-interactive-soft);
	}
	.resume {
		color: var(--color-accent-interactive);
		font-weight: var(--weight-semibold);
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
	.storage-snap-box {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-3);
		border-radius: var(--radius-md);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		margin-bottom: var(--space-2);
	}
	.storage-snap-top {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}
	.storage-snap-copy {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.storage-snap-copy strong {
		font-size: var(--text-xs);
		color: var(--color-text-primary);
	}
	.storage-snap-copy span {
		font-size: var(--text-caption);
		color: var(--color-text-muted);
	}
	.snap-cap-row {
		display: flex;
		justify-content: space-between;
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.snap-cap-bar {
		height: var(--space-2);
		border-radius: var(--radius-full);
		background: var(--color-surface-overlay);
		overflow: hidden;
	}
	.snap-cap-fill {
		height: 100%;
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive);
	}
	.snap-cap-fill.warn {
		background: var(--color-status-warn);
	}
	.snap-actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		margin-top: var(--space-1);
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
	.wheel-artifact-link {
		display: inline-flex;
		align-items: center;
		min-height: 32px;
		padding: 0.2rem 0.6rem;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		color: var(--color-text-primary);
		font-size: var(--text-2xs);
		text-decoration: none;
	}
	.wheel-artifact-link:hover {
		border-color: var(--color-accent-interactive);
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
	.shortcut-unavailable {
		grid-column: 1 / -1;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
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

	.activity-row-split {
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		gap: var(--space-3);
	}
	.activity-actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		align-items: center;
	}
	.skeleton-grid {
		display: grid;
		grid-template-columns: 1.55fr 0.8fr;
		gap: var(--space-4);
		margin-top: var(--space-4);
	}
	.skeleton-col {
		display: grid;
		gap: var(--space-4);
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
	@container overview (max-width: 62rem) {
		.stage-rail {
			grid-template-columns: 1fr;
		}
		.stage {
			grid-template-columns: auto minmax(0, 1fr) auto;
			align-items: center;
			border-right: 0;
			border-bottom: 1px solid var(--color-border-subtle);
		}
		.stage-action {
			grid-column: 3;
			align-self: center;
		}
		.stage:last-child {
			border-bottom: 0;
		}
		.home-grid,
		.skeleton-grid {
			grid-template-columns: 1fr;
		}
	}
	@container overview (max-width: 33rem) {
		.stage {
			grid-template-columns: auto minmax(0, 1fr);
		}
		.stage-action {
			grid-column: 2;
		}
	}
	@media (max-width: 640px) {
		.home-dashboard {
			padding: 0.75rem;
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
