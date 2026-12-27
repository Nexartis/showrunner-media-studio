<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { DeliveryPanel, VideoScrubOverlay, WorkspaceHeader } from '$lib/components/shared';
	import ShowrunnerWorkspace from './ShowrunnerWorkspace.svelte';
	import './show-compiler/studio-controls.css';
	import {
		deliveryChannelStatus,
		formatDuration,
		isBroadcastRecordCurrent,
		masterReviewStatus,
		showCompilerApi,
		stageLocalDelivery,
		type BroadcastChannelSummary,
		type CompPlanSummary,
		type CompilationBroadcastRecord,
		type DeliveryPackageResult,
		type PlanStatusResponse
	} from '$lib/show-compiler/client';
	import { clearOperatorContext, publishOperatorContext } from '$lib/agent/telemetry';
	import {
		classifyStorage503,
		notifyStorageUnavailable,
		STUDIO_STORAGE_RECOVERED_EVENT
	} from '$lib/studio/storage-recovery';
	import type { AgentUiCommand } from '$lib/server/agent-os/types';
	import { openModal } from '$lib/studio/modal-focus';
	import { pauseAndReleaseMedia, releaseMediaOnDestroy } from '$lib/studio/media-cleanup';

	type SignoffDecision = 'pending' | 'approved' | 'needs_work';
	interface CompQcSignoff {
		operatorName: string;
		operatorDecision: SignoffDecision;
		operatorAt: string | null;
		curatorName: string;
		curatorDecision: SignoffDecision;
		curatorAt: string | null;
		notes: string;
		holdsCleared: boolean;
		holdsClearedAt: string | null;
	}
	const SIGNOFF_STORAGE_KEY = 'aimvs_master_deliver_qc_signoffs_v1';

	function blankSignoff(): CompQcSignoff {
		return {
			operatorName: '',
			operatorDecision: 'pending',
			operatorAt: null,
			curatorName: '',
			curatorDecision: 'pending',
			curatorAt: null,
			notes: '',
			holdsCleared: false,
			holdsClearedAt: null
		};
	}

	function loadSignoffs(): Record<string, CompQcSignoff> {
		if (typeof localStorage === 'undefined') return {};
		try {
			const raw = localStorage.getItem(SIGNOFF_STORAGE_KEY);
			return raw ? (JSON.parse(raw) as Record<string, CompQcSignoff>) : {};
		} catch {
			return {};
		}
	}

	interface BrandedUploadItem {
		sourceSha256: string;
		title: string;
		artist: string;
		handle: string;
		phase: string;
		percent: number;
		message?: string;
		error?: string;
	}
	interface BrandedUploadJob {
		id: string;
		status: string;
		counts: {
			total: number;
			queued: number;
			active: number;
			uploaded: number;
			registrationPending: number;
			alreadySynced: number;
			skipped: number;
			failed: number;
		};
		items: BrandedUploadItem[];
		error: string | null;
	}
	interface BrandedLibrarySummary {
		connected: boolean;
		showrunnerName: string | null;
		totalApprovedBranded: number;
		syncedCount: number;
		pendingUploadCount: number;
		pendingRegistrationCount: number;
		pendingApprovalCount: number;
		blockedCount: number;
		missingContentDidCount: number;
		activeJob: BrandedUploadJob | null;
		lastJob: BrandedUploadJob | null;
		error?: string;
	}

	type MasterTab = 'wheels' | 'final-review' | 'splitsheets';

	interface Props {
		initialTab?: MasterTab;
		showrunnerBaseUrl?: string | null;
		showrunnerName?: string | null;
		onNavigateStation?: (
			station: string,
			options?: { finalReview?: boolean; projectId?: string; tab?: string }
		) => void;
		onOpenCodrive?: (prefillPrompt?: string) => void;
		embedded?: boolean;
	}

	let {
		initialTab = 'final-review',
		showrunnerBaseUrl = null,
		showrunnerName = null,
		onNavigateStation,
		embedded = false
	}: Props = $props();

	const showrunnerPlaylistsUrl = $derived(
		showrunnerBaseUrl
			? `${showrunnerBaseUrl.replace(/\/+$/u, '')}/showrunner/playlists/builder`
			: null
	);

	let activeTab = $derived<MasterTab>(initialTab);
	let showNotesOpen = $state(false);
	let previewingCompId = $state<string | null>(null);
	let qcVideoEl = $state<HTMLVideoElement | null>(null);
	let qcCurrentTime = $state(0);
	let qcDuration = $state(0);
	let qcStageHovered = $state(false);
	let pendingSelectCompId = $state<string | null>(null);

	let plan = $state<PlanStatusResponse | null>(null);
	let broadcastRecords = $state<Record<string, CompilationBroadcastRecord>>({});
	let broadcastChannels = $state<BroadcastChannelSummary[]>([]);
	let selectedChannelId = $state('');
	let publishingCompId = $state<string | null>(null);
	let attachingCompId = $state<string | null>(null);
	let destroyed = false;
	let broadcastPollTimer: ReturnType<typeof setInterval> | null = null;
	let signoffs = $state<Record<string, CompQcSignoff>>(loadSignoffs());
	let loading = $state(true);
	let storageReconnecting = $state(false);
	let storageReconnectLabel = $state<string | null>(null);
	let storageRetryTimer: ReturnType<typeof setTimeout> | null = null;
	let storageRetryAttempt = 0;
	let qcVideoRetryNonce = $state(0);
	let statusMessage = $state('');
	let busyCompId = $state<string | null>(null);
	let deliveries = $state<Record<string, DeliveryPackageResult>>({});
	let brandedSummary = $state<BrandedLibrarySummary | null>(null);
	let brandedUploadBusy = $state(false);
	let uploadPollTimer: ReturnType<typeof setInterval> | null = null;

	function formatIssueCode(code: string): string {
		const cleaned = code.replace(/[_-]+/gu, ' ').trim();
		if (!cleaned) return 'Note';
		return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
	}

	function formatBroadcastPhase(phase: string): string {
		const cleaned = phase.replaceAll('_', ' ').trim();
		if (!cleaned) return 'Local only';
		return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
	}

	function isPublishActive(record: CompilationBroadcastRecord | null): boolean {
		if (!record) return false;
		return (
			record.phase === 'registering_playlist' ||
			record.phase === 'probing_master' ||
			record.phase === 'uploading_wheel' ||
			record.phase === 'publishing_registry' ||
			record.phase === 'linking_wheel' ||
			record.phase === 'encoding_hls' ||
			record.phase === 'attaching_channel' ||
			(record.channelAttachStatus === 'failed' && record.channelAttachRetryable === true)
		);
	}

	function publishStepLabel(record: CompilationBroadcastRecord): string {
		switch (record.phase) {
			case 'registering_playlist':
				return 'Step 1 of 5 · Registering playlist';
			case 'probing_master':
			case 'uploading_wheel':
				return `Step 2 of 5 · Uploading wheel${record.percent > 0 ? ` (${Math.round(record.percent)}%)` : ''}`;
			case 'publishing_registry':
			case 'linking_wheel':
				return 'Step 3 of 5 · Registering with OCME';
			case 'encoding_hls':
				return `Step 4 of 5 · Encoding HLS${record.hlsPercent != null ? ` (${Math.round(record.hlsPercent)}%)` : ''}`;
			case 'attaching_channel':
				return 'Step 5 of 5 · Attaching to channel';
			default:
				return formatBroadcastPhase(record.phase);
		}
	}

	function stopBroadcastPolling() {
		if (broadcastPollTimer) {
			clearInterval(broadcastPollTimer);
			broadcastPollTimer = null;
		}
	}

	function isUploadingPhase(record: CompilationBroadcastRecord | null): boolean {
		if (!record) return false;
		return (
			record.phase === 'registering_playlist' ||
			record.phase === 'probing_master' ||
			record.phase === 'uploading_wheel' ||
			record.phase === 'publishing_registry' ||
			record.phase === 'linking_wheel' ||
			record.phase === 'attaching_channel'
		);
	}

	function ensureBroadcastPolling() {
		if (destroyed) return;
		const anyActive = (plan?.comps ?? []).some((comp) =>
			isPublishActive(currentBroadcastRecord(comp))
		);
		if (!anyActive) {
			stopBroadcastPolling();
			return;
		}
		if (broadcastPollTimer) return;
		let polling = false;
		let tickCount = 0;
		broadcastPollTimer = setInterval(async () => {
			if (polling) return;
			polling = true;
			tickCount += 1;
			try {
				const comps = plan?.comps ?? [];
				const anyUploading = comps.some((comp) => isUploadingPhase(currentBroadcastRecord(comp)));
				const anyWaitingHls = comps.some((comp) => {
					const rec = currentBroadcastRecord(comp);
					return (
						rec?.phase === 'encoding_hls' ||
						rec?.channelAttachStatus === 'deferred_pending_hls' ||
						(rec?.channelAttachStatus === 'failed' && rec?.channelAttachRetryable === true)
					);
				});
				// Never block status polls with remote Showrunner HTTP calls during active uploads;
				// when waiting solely on remote HLS encoding, poll upstream every ~12s (every 4th tick).
				const shouldPollRemote = !anyUploading && anyWaitingHls && tickCount % 4 === 0;
				const res = await showCompilerApi.fetchBroadcastStatus({ poll: shouldPollRemote });
				if (res.ok && res.data.records) {
					broadcastRecords = res.data.records;
					const stillActive = (plan?.comps ?? []).some((comp) =>
						isPublishActive(currentBroadcastRecord(comp))
					);
					if (!stillActive) stopBroadcastPolling();
				}
			} catch {
				// Ignore transient poll errors
			} finally {
				polling = false;
			}
		}, 3000);
	}

	const programmingIssues = $derived(plan?.programming.issues ?? []);
	const wheelIssueGroups = $derived(
		(plan?.comps ?? [])
			.map((comp) => ({
				compId: comp.compId,
				title: comp.title || comp.name,
				issues: [
					...comp.technicalIssues.map((i) => ({
						code: i.code,
						message: i.message,
						kind: 'Technical'
					})),
					...(comp.deliveryReadiness.issues ?? []).map((i) => ({
						code: i.code,
						message: i.message,
						kind: 'Delivery'
					}))
				]
			}))
			.filter((group) => group.issues.length > 0)
	);
	const totalWheelNotes = $derived(
		wheelIssueGroups.reduce((sum, group) => sum + group.issues.length, 0)
	);
	const totalShowNotes = $derived(programmingIssues.length + totalWheelNotes);

	function signoffKey(comp: CompPlanSummary): string {
		return `${comp.compId}:${comp.plan?.digest ?? 'draft'}`;
	}

	function getSignoff(comp: CompPlanSummary): CompQcSignoff {
		return signoffs[signoffKey(comp)] ?? blankSignoff();
	}

	function updateSignoff(comp: CompPlanSummary, patch: Partial<CompQcSignoff>) {
		const key = signoffKey(comp);
		const next: Record<string, CompQcSignoff> = {
			...signoffs,
			[key]: { ...getSignoff(comp), ...patch }
		};
		signoffs = next;
		try {
			localStorage.setItem(SIGNOFF_STORAGE_KEY, JSON.stringify(next));
		} catch {
			// Ignore storage quota errors
		}
	}

	function currentBroadcastRecord(comp: CompPlanSummary): CompilationBroadcastRecord | null {
		const record = broadcastRecords[comp.compId];
		return isBroadcastRecordCurrent(record, comp.plan?.digest, {
			matchesRender: comp.matchesRender
		})
			? record
			: null;
	}

	function buildOcmeHandoffPayload(comp: CompPlanSummary) {
		const record = broadcastRecords[comp.compId];
		const signoff = getSignoff(comp);
		return {
			schema: 'showrunner-playlist-handoff@2.0',
			generatedAt: new Date().toISOString(),
			compId: comp.compId,
			title: comp.title || comp.name,
			revision: plan?.revision ?? null,
			planDigest: comp.plan?.digest ?? null,
			runtimeSeconds: comp.runtimeSeconds,
			matchesRender: comp.matchesRender,
			broadcastMaster: comp.broadcastMaster,
			deliveryReadiness: comp.deliveryReadiness,
			technicalIssues: comp.technicalIssues,
			broadcastRecord: isBroadcastRecordCurrent(record, comp.plan?.digest)
				? {
						phase: record.phase,
						masterSha256: record.masterSha256,
						masterPath: record.masterPath,
						playlistId: record.playlistId ?? null,
						playlistDid: record.playlistDid ?? null,
						wheelContentDid: record.wheelContentDid ?? null,
						channelId: record.channelId ?? null,
						hlsReady:
							record.phase === 'ready_for_broadcast' || record.phase === 'published_to_broadcaster'
					}
				: null,
			qcSignoff: signoff
		};
	}

	async function copyOcmeHandoffJson(comp: CompPlanSummary) {
		const text = JSON.stringify(buildOcmeHandoffPayload(comp), null, 2);
		try {
			await navigator.clipboard.writeText(text);
			statusMessage = `Copied OCME handoff JSON for ${comp.compId} to clipboard.`;
		} catch {
			statusMessage = 'Clipboard unavailable in this window.';
		}
	}

	function downloadOcmeHandoffJson(comp: CompPlanSummary) {
		const text = JSON.stringify(buildOcmeHandoffPayload(comp), null, 2);
		const blob = new Blob([text], { type: 'application/json' });
		const url = URL.createObjectURL(blob);
		const link = document.createElement('a');
		link.href = url;
		link.download = `showrunner-playlist-handoff-${comp.compId}.json`;
		link.click();
		URL.revokeObjectURL(url);
		statusMessage = `Downloaded showrunner-playlist-handoff-${comp.compId}.json.`;
	}

	function stopUploadPolling() {
		if (uploadPollTimer) {
			clearInterval(uploadPollTimer);
			uploadPollTimer = null;
		}
	}

	function startUploadPolling() {
		stopUploadPolling();
		uploadPollTimer = setInterval(async () => {
			try {
				const res = await fetch('/api/branding/upload-branded?live=0', { cache: 'no-store' });
				if (!res.ok) return;
				const data = (await res.json()) as {
					activeJob: BrandedUploadJob | null;
					lastJob: BrandedUploadJob | null;
				};
				if (brandedSummary) {
					brandedSummary = {
						...brandedSummary,
						activeJob: data.activeJob,
						lastJob: data.lastJob
					};
				}
				if (!data.activeJob || data.activeJob.status !== 'running') {
					stopUploadPolling();
					await refreshBrandedSummary();
				}
			} catch {
				// Ignore transient poll glitches
			}
		}, 1500);
	}

	async function refreshBrandedSummary() {
		try {
			const res = await fetch('/api/branding/upload-branded', { cache: 'no-store' });
			if (!res.ok) return;
			const data = (await res.json()) as { ok?: boolean; summary?: BrandedLibrarySummary };
			if (data.ok && data.summary) {
				brandedSummary = data.summary;
				if (data.summary.activeJob?.status === 'running') {
					startUploadPolling();
				}
			}
		} catch {
			// Ignore if local API unreachable
		}
	}

	async function uploadAllApprovedBranded(verifyOnly: boolean) {
		brandedUploadBusy = true;
		statusMessage = '';
		try {
			const res = await fetch('/api/branding/upload-branded', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ trigger: verifyOnly ? 'verify' : 'manual' })
			});
			const data = (await res.json()) as { ok?: boolean; job?: BrandedUploadJob; message?: string };
			if (!res.ok || !data.ok || !data.job) {
				statusMessage = data.message ?? 'Could not start Showrunner Branded Library upload.';
				return;
			}
			if (brandedSummary) {
				brandedSummary = { ...brandedSummary, activeJob: data.job };
			}
			startUploadPolling();
		} finally {
			brandedUploadBusy = false;
		}
	}

	async function cancelBrandedUpload() {
		await fetch('/api/branding/upload-branded', { method: 'DELETE' }).catch(() => null);
		stopUploadPolling();
		await refreshBrandedSummary();
		statusMessage = 'Branded Library upload cancelled.';
	}

	function clearStorageRetry() {
		if (storageRetryTimer) {
			clearTimeout(storageRetryTimer);
			storageRetryTimer = null;
		}
	}

	function scheduleStorageRetry(retryAfterMs = 2_500) {
		clearStorageRetry();
		const backoff = [1_500, 3_000, 5_000, 8_000, 15_000];
		const idx = Math.min(storageRetryAttempt, backoff.length - 1);
		const delay = storageRetryAttempt === 0 ? retryAfterMs : backoff[idx]!;
		storageRetryAttempt += 1;
		storageRetryTimer = setTimeout(() => {
			storageRetryTimer = null;
			if (!destroyed) void refresh();
		}, delay);
	}

	async function loadChannelsNonBlocking() {
		try {
			const chanRes = await showCompilerApi.fetchBroadcastChannels();
			if (chanRes.ok && Array.isArray(chanRes.data.channels)) {
				broadcastChannels = chanRes.data.channels;
				const preferred = selectedChannelId || chanRes.data.defaultChannelId;
				selectedChannelId =
					broadcastChannels.find((channel) => channel.id === preferred)?.id ??
					(broadcastChannels.length === 1 ? broadcastChannels[0].id : '');
			}
		} catch {
			// Best-effort channel list
		}
	}

	async function refresh() {
		clearStorageRetry();
		if (!storageReconnecting) loading = true;
		statusMessage = '';
		try {
			// Load fast local plan + broadcast status first so review & wheel cards paint immediately
			// without blocking on remote Showrunner channels or full SMB branded-library scans.
			const [planRes, bcastRes] = await Promise.all([
				showCompilerApi.fetchPlan(),
				showCompilerApi.fetchBroadcastStatus()
			]);
			if (!planRes.ok) {
				const s503 = classifyStorage503(planRes.status, planRes.data);
				if (s503.isStorage503) {
					storageReconnecting = true;
					storageReconnectLabel = s503.label;
					notifyStorageUnavailable(s503);
					scheduleStorageRetry(s503.retryAfterMs);
					return;
				}
			}
			storageReconnecting = false;
			storageReconnectLabel = null;
			storageRetryAttempt = 0;
			if (planRes.ok) {
				plan = planRes.data;
				if (pendingSelectCompId) {
					const targetId = pendingSelectCompId;
					pendingSelectCompId = null;
					const match = (plan.comps ?? []).find((comp) => comp.compId === targetId);
					if (match) {
						previewingCompId = match.compId;
					}
				}
			}
			if (bcastRes.ok && bcastRes.data.records) {
				broadcastRecords = bcastRes.data.records;
			}
			ensureBroadcastPolling();
			// Fetch remote channels & branded sync summary lazily when on the Broadcast & Sync tab
			if (activeTab === 'wheels') {
				void loadChannelsNonBlocking();
				void refreshBrandedSummary();
			}
		} catch {
			storageReconnecting = true;
			notifyStorageUnavailable({ state: 'reconnecting', recoverable: true });
			scheduleStorageRetry(2_000);
		} finally {
			loading = false;
		}
	}

	$effect(() => {
		if (activeTab === 'wheels' && !loading && !storageReconnecting) {
			if (broadcastChannels.length === 0) void loadChannelsNonBlocking();
			if (!brandedSummary) void refreshBrandedSummary();
		}
	});

	async function publishWheelToShowrunnerOnly(comp: CompPlanSummary) {
		if (!plan || !comp.plan || loading || publishingCompId) return;
		const record = currentBroadcastRecord(comp);
		if (isPublishActive(record)) return;
		publishingCompId = comp.compId;
		statusMessage = `Uploading ${comp.title || comp.name} to your Showrunner playlists…`;
		try {
			const res = await showCompilerApi.publishToBroadcast({
				compId: comp.compId,
				revision: plan.revision,
				expectedDigest: comp.plan?.digest,
				channelId: null,
				channelName: null,
				publishToBroadcaster: false,
				syncBrandedLibrary: false
			});
			if (!res.ok) {
				statusMessage = res.data.message ?? res.data.error ?? 'Showrunner upload could not start.';
				return;
			}
			if (res.data.package) {
				deliveries = { ...deliveries, [comp.compId]: res.data.package };
			}
			if (res.data.record) {
				broadcastRecords = { ...broadcastRecords, [comp.compId]: res.data.record };
				statusMessage = `Uploading ${comp.title || comp.name} to your Showrunner — ${res.data.record.message || formatBroadcastPhase(res.data.record.phase)}`;
			}
			ensureBroadcastPolling();
		} finally {
			publishingCompId = null;
		}
	}

	async function publishWheel(comp: CompPlanSummary) {
		if (!plan || !comp.plan || loading || publishingCompId) return;
		const record = currentBroadcastRecord(comp);
		const { channel, isLive, needsAttachment } = deliveryChannelStatus(
			record,
			broadcastChannels,
			selectedChannelId
		);
		if (!channel || isLive || needsAttachment || isPublishActive(record)) return;
		publishingCompId = comp.compId;
		statusMessage = `Starting publish for ${comp.title || comp.name}${channel ? ` → ${channel.name}` : ''}…`;
		try {
			const res = await showCompilerApi.publishToBroadcast({
				compId: comp.compId,
				revision: plan.revision,
				expectedDigest: comp.plan?.digest,
				channelId: channel.id,
				channelName: channel.name,
				publishToBroadcaster: true,
				syncBrandedLibrary: false
			});
			if (!res.ok) {
				statusMessage = res.data.message ?? res.data.error ?? 'Publish to channel could not start.';
				return;
			}
			if (res.data.package) {
				deliveries = { ...deliveries, [comp.compId]: res.data.package };
			}
			if (res.data.record) {
				broadcastRecords = { ...broadcastRecords, [comp.compId]: res.data.record };
				statusMessage = `Publishing ${comp.title || comp.name}${channel ? ` to ${channel.name}` : ''} — ${res.data.record.message || formatBroadcastPhase(res.data.record.phase)}`;
			}
			ensureBroadcastPolling();
		} finally {
			publishingCompId = null;
		}
	}

	async function attachChannelDirectly(comp: CompPlanSummary) {
		if (!plan || !comp.plan || loading || attachingCompId || publishingCompId) return;
		const record = currentBroadcastRecord(comp);
		const { channel } = deliveryChannelStatus(record, broadcastChannels, selectedChannelId);
		const targetChannelId = channel?.id || record?.channelId || '';
		const targetChannelName = channel?.name || record?.channelName || targetChannelId;
		if (!targetChannelId) {
			statusMessage = 'Select a broadcast channel before attaching.';
			return;
		}
		attachingCompId = comp.compId;
		statusMessage = `Reconciling & attaching ${comp.title || comp.name} → ${targetChannelName}…`;
		try {
			const res = await showCompilerApi.attachBroadcastChannel({
				compId: comp.compId,
				channelId: targetChannelId,
				channelName: targetChannelName
			});
			if (!res.ok || !res.data.record) {
				statusMessage =
					res.data.message ??
					res.data.error ??
					'Channel attach did not confirm yet. You can retry without re-uploading.';
				const latest = await showCompilerApi.fetchBroadcastStatus({ compId: comp.compId });
				if (latest.ok && latest.data.records?.[comp.compId]) {
					broadcastRecords = {
						...broadcastRecords,
						[comp.compId]: latest.data.records[comp.compId]
					};
				}
				return;
			}
			broadcastRecords = { ...broadcastRecords, [comp.compId]: res.data.record };
			statusMessage =
				res.data.record.message || `Attached ${comp.title || comp.name} to ${targetChannelName}.`;
			ensureBroadcastPolling();
		} finally {
			attachingCompId = null;
		}
	}

	async function preparePackage(compId: string, digest?: string) {
		if (!plan) return;
		busyCompId = compId;
		statusMessage = '';
		try {
			const res = await stageLocalDelivery({
				compId,
				revision: plan.revision,
				expectedDigest: digest
			});
			if (!res.ok) {
				statusMessage = res.data.message ?? res.data.error ?? 'Prepare delivery refused.';
				return;
			}
			deliveries = { ...deliveries, [compId]: res.data };
			statusMessage = `Local delivery package prepared for ${compId} (${res.data.version.slice(0, 12)})`;
		} finally {
			busyCompId = null;
		}
	}

	function handleAgentUiCommand(event: Event): void {
		const cmd = (event as CustomEvent<AgentUiCommand>).detail;
		if (!cmd || !cmd.type) return;
		const p = cmd.payload ?? {};
		if (p.station && p.station !== 'master') return;
		if (cmd.type === 'refresh_station') {
			void refresh();
		} else if (cmd.type === 'select_item') {
			const targetId =
				typeof p.compId === 'string' ? p.compId : typeof p.itemId === 'string' ? p.itemId : '';
			if (targetId) {
				if (!plan) {
					pendingSelectCompId = targetId;
				} else {
					const match = (plan.comps ?? []).find((comp) => comp.compId === targetId);
					if (match) {
						pendingSelectCompId = null;
						if (previewingCompId && previewingCompId !== match.compId) {
							pauseAndReleaseMedia(qcVideoEl);
						}
						previewingCompId = match.compId;
					}
				}
			}
		} else if (cmd.type === 'close_drawers') {
			pendingSelectCompId = null;
			showNotesOpen = false;
			pauseAndReleaseMedia(qcVideoEl);
			previewingCompId = null;
		}
	}

	$effect(() => {
		const comps = plan?.comps ?? [];
		const activeComp =
			(previewingCompId ? comps.find((comp) => comp.compId === previewingCompId) : comps[0]) ??
			null;
		publishOperatorContext({
			station: 'master',
			subTab: activeTab,
			activeCompId: previewingCompId ?? comps[0]?.compId ?? null,
			selectedItemId: previewingCompId ?? null,
			selectedTitle: activeComp ? activeComp.title || activeComp.name : null,
			openDrawers: [
				...(previewingCompId ? ['master_preview'] : []),
				...(showNotesOpen ? ['master_show_notes'] : [])
			]
		});
	});

	onMount(() => {
		const onStorageRecovered = () => {
			if (storageReconnecting || !plan) void refresh();
		};
		window.addEventListener('agent-os:ui-command', handleAgentUiCommand);
		window.addEventListener(STUDIO_STORAGE_RECOVERED_EVENT, onStorageRecovered);
		window.dispatchEvent(
			new CustomEvent('agent-os:station-ready', { detail: { station: 'master' } })
		);
		void refresh();
		return () => {
			window.removeEventListener('agent-os:ui-command', handleAgentUiCommand);
			window.removeEventListener(STUDIO_STORAGE_RECOVERED_EVENT, onStorageRecovered);
			window.dispatchEvent(
				new CustomEvent('agent-os:station-unmounted', { detail: { station: 'master' } })
			);
			clearOperatorContext();
		};
	});
	onDestroy(() => {
		destroyed = true;
		clearStorageRetry();
		pauseAndReleaseMedia(qcVideoEl);
		stopUploadPolling();
		stopBroadcastPolling();
	});
</script>

<div class="master-shell" class:embedded>
	<h1 class="sr-only">Master and Deliver</h1>
	<WorkspaceHeader
		label="Master and Deliver sections"
		tabs={[
			{
				id: 'final-review',
				label: 'Final Review',
				...(plan?.comps.length ? { badge: plan.comps.length } : {})
			},
			{ id: 'splitsheets', label: 'Split Sheets' },
			{
				id: 'wheels',
				label: 'Broadcast & Sync',
				...(plan?.comps.filter((c) => c.matchesRender && c.broadcastMaster?.profileCurrent).length
					? {
							badge: plan.comps.filter((c) => c.matchesRender && c.broadcastMaster?.profileCurrent)
								.length
						}
					: {})
			}
		]}
		activeId={activeTab}
		onSelect={(id) => {
			if (id !== activeTab) {
				pauseAndReleaseMedia(qcVideoEl);
				previewingCompId = null;
			}
			activeTab = id as MasterTab;
			onNavigateStation?.('master', { tab: id });
		}}
	>
		{#snippet actions()}
			{#if activeTab !== 'splitsheets' && plan && plan.comps.length > 0}
				<button
					type="button"
					class="wh-btn"
					class:active={showNotesOpen}
					data-testid="master-show-notes-btn"
					data-oaei-target="master-show-notes-btn"
					aria-haspopup="dialog"
					aria-expanded={showNotesOpen}
					onclick={() => (showNotesOpen = true)}
				>
					<span>Show notes</span>
					{#if totalShowNotes > 0}
						<span class="notes-badge" aria-label={`${totalShowNotes} notes`}>{totalShowNotes}</span>
					{/if}
				</button>
			{/if}
			{#if showrunnerPlaylistsUrl}
				<!-- External Showrunner URL derived from connected Showrunner base URL -->
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
				<a class="wh-btn" href={showrunnerPlaylistsUrl} target="_blank" rel="noreferrer">
					Open {showrunnerName ?? 'Showrunner'}
				</a>
			{/if}
			{#if activeTab !== 'splitsheets'}
				<button type="button" class="wh-btn" onclick={() => void refresh()}>Refresh</button>
			{/if}
		{/snippet}
	</WorkspaceHeader>

	{#if statusMessage}
		<div class="status-banner" role="status">
			<span>{statusMessage}</span>
			<button
				type="button"
				class="status-dismiss"
				aria-label="Dismiss status message"
				onclick={() => (statusMessage = '')}
			>
				×
			</button>
		</div>
	{/if}

	{#if activeTab === 'wheels' && brandedSummary}
		{@const activeJob = brandedSummary.activeJob}
		{@const displayJob = activeJob ?? brandedSummary.lastJob}
		{@const doneCount = displayJob
			? displayJob.counts.uploaded + displayJob.counts.alreadySynced + displayJob.counts.skipped
			: brandedSummary.syncedCount}
		{@const pct =
			displayJob && displayJob.counts.total > 0
				? Math.round((doneCount / displayJob.counts.total) * 100)
				: brandedSummary.totalApprovedBranded > 0
					? Math.round((brandedSummary.syncedCount / brandedSummary.totalApprovedBranded) * 100)
					: 100}
		{@const isUploading = activeJob?.status === 'running'}
		{@const pendingSyncCount =
			brandedSummary.pendingUploadCount + brandedSummary.pendingRegistrationCount}
		{@const syncNotes = displayJob
			? displayJob.items.filter((i) =>
					['failed', 'registration_pending', 'skipped'].includes(i.phase)
				)
			: []}
		<section
			class="branded-sync-bar"
			aria-label="Showrunner Branded Library Upload"
			data-oaei-target="master-branded-sync-bar"
		>
			<div class="sync-head">
				<p class="sync-sub">
					<strong class="sync-title">Branded library</strong>
					<span class="sync-sep" aria-hidden="true">·</span>
					{#if !brandedSummary.connected}
						<span>Connect Showrunner in Settings to sync approved branded videos.</span>
					{:else if isUploading && activeJob}
						<span>
							Syncing to {brandedSummary.showrunnerName ?? 'Showrunner'}:
							{activeJob.counts.uploaded} uploaded, {activeJob.counts.alreadySynced} synced,
							{activeJob.counts.active} active, {activeJob.counts.queued} queued
							{#if activeJob.counts.registrationPending > 0}
								· {activeJob.counts.registrationPending} awaiting registration
							{/if}
							{#if activeJob.counts.failed > 0}· {activeJob.counts.failed} failed{/if}
							{#if activeJob.counts.skipped > 0}· {activeJob.counts.skipped} skipped{/if}
						</span>
					{:else if brandedSummary.error}
						<span>Library status unavailable. {brandedSummary.error}</span>
					{:else}
						<span>
							{brandedSummary.syncedCount} / {brandedSummary.totalApprovedBranded} synced to
							{brandedSummary.showrunnerName ?? 'Showrunner'}
							{#if brandedSummary.pendingUploadCount > 0}
								· {brandedSummary.pendingUploadCount} awaiting sync
							{/if}
							{#if brandedSummary.pendingRegistrationCount > 0}
								· {brandedSummary.pendingRegistrationCount} awaiting registration
							{/if}
							{#if brandedSummary.pendingApprovalCount > 0}
								· {brandedSummary.pendingApprovalCount} awaiting approval in Showrunner
							{/if}
							{#if brandedSummary.blockedCount > 0}
								· {brandedSummary.blockedCount} blocked, check the assignment and reviewed file
							{/if}
							{#if brandedSummary.missingContentDidCount > 0}
								· {brandedSummary.missingContentDidCount} missing a content DID
							{/if}
						</span>
					{/if}
				</p>
				<div class="sync-actions">
					{#if isUploading}
						<button type="button" class="btn-ghost" onclick={() => void cancelBrandedUpload()}>
							Cancel upload
						</button>
					{:else}
						<button
							type="button"
							class="btn-ghost"
							data-oaei-target="master-upload-branded-btn"
							disabled={!brandedSummary.connected ||
								Boolean(brandedSummary.error) ||
								brandedUploadBusy ||
								(pendingSyncCount === 0 && brandedSummary.syncedCount === 0)}
							onclick={() => void uploadAllApprovedBranded(pendingSyncCount === 0)}
						>
							{brandedUploadBusy
								? 'Starting…'
								: brandedSummary.pendingRegistrationCount > 0
									? 'Sync library and retry registration'
									: pendingSyncCount > 0
										? `Upload ${pendingSyncCount} approved`
										: 'Verify synced files'}
						</button>
					{/if}
				</div>
			</div>
			{#if isUploading}
				<div class="sync-progress-track" aria-hidden="true">
					<div class="sync-progress-fill" style:width={`${Math.min(100, Math.max(0, pct))}%`}></div>
				</div>
				{#if displayJob}
					<div class="sync-items">
						{#each displayJob.items
							.filter((i) => !['queued', 'already_synced'].includes(i.phase))
							.slice(0, 6) as item (item.sourceSha256)}
							<div class="sync-item-row" class:err={item.phase === 'failed'}>
								<span class="sync-item-title">{item.title} · {item.artist}</span>
								<span class="sync-item-state">
									{item.phase === 'uploading'
										? `uploading ${item.percent}%`
										: item.error
											? `failed: ${item.error}`
											: item.phase}
								</span>
							</div>
						{/each}
					</div>
				{/if}
			{:else if syncNotes.length > 0}
				<details class="sync-notes-details">
					<summary>
						{syncNotes.length} upload note{syncNotes.length === 1 ? '' : 's'} from last sync
					</summary>
					<div class="sync-items">
						{#each syncNotes as item (item.sourceSha256)}
							<div class="sync-item-row">
								<span class="sync-item-title">{item.title} · {item.artist}</span>
								<span class="sync-item-state">{item.error ?? item.message ?? item.phase}</span>
							</div>
						{/each}
					</div>
				</details>
			{/if}
		</section>
	{/if}

	{#if activeTab === 'splitsheets'}
		<div class="subview" data-oaei-target="master-splitsheets">
			<ShowrunnerWorkspace
				initialTab="splitsheets"
				{onNavigateStation}
				oaeiStation={null}
				embedded={true}
				hideTabs={true}
			/>
		</div>
	{:else if activeTab === 'final-review'}
		{#if storageReconnecting && !plan}
			<p class="empty" role="status">
				Reconnecting to {storageReconnectLabel ?? 'working storage'} — Final Review will load automatically…
			</p>
		{:else if loading}
			<p class="empty" role="status">Loading final review status…</p>
		{:else if !plan || plan.comps.length === 0}
			<div class="empty">
				<h2>Your first review starts in Show Compiler</h2>
				<p>Render a compilation to review the master and collect sign-off here.</p>
				<button type="button" class="btn-primary" onclick={() => onNavigateStation?.('compiler')}>
					Open Show Compiler
				</button>
			</div>
		{:else}
			<section
				class="final-review-shell"
				aria-label="Final Review and OCME Handoff"
				data-oaei-target="master-final-review"
			>
				<div class="review-grid">
					{#each plan.comps as comp (comp.compId)}
						{@const master = comp.broadcastMaster}
						{@const pub = currentBroadcastRecord(comp)}
						{@const signoff = getSignoff(comp)}
						{@const bothApproved =
							signoff.operatorDecision === 'approved' && signoff.curatorDecision === 'approved'}
						{@const review = masterReviewStatus(comp, bothApproved)}
						{@const issueCount =
							comp.technicalIssues.length + (comp.deliveryReadiness.issues?.length ?? 0)}
						<article
							class="review-card"
							data-oaei-target="master-review-card"
							data-oaei-item-id={comp.compId}
						>
							<header class="review-card-head">
								<div>
									<h3>{comp.compId} · {comp.title || comp.name}</h3>
									<p class="review-sub">
										{formatDuration(comp.runtimeSeconds)}
										{#if comp.plan?.digest}
											· Plan <code>#{comp.plan.digest.slice(0, 8)}</code>{/if}
										{#if master}
											· {master.integratedLufs.toFixed(1)} LUFS / {master.truePeakDbtp.toFixed(1)} dBTP{/if}
									</p>
								</div>
								<span
									class="review-pill"
									class:ok={bothApproved && review.current}
									class:ready={!bothApproved && review.current}
								>
									{review.label}
								</span>
							</header>

							<dl class="custody-facts">
								<div>
									<dt>Master Render</dt>
									<dd>
										{review.current
											? 'Verified current'
											: comp.matchesRender
												? 'Rendered (needs master)'
												: 'Pending render'}
									</dd>
								</div>
								<div>
									<dt>Broadcast Status</dt>
									<dd>
										{#if !pub}
											Local only
										{:else if pub.channelAttachStatus === 'failed'}
											{pub.channelAttachRetryable
												? 'Reconciling channel attach…'
												: 'Channel attach failed'}
										{:else}
											{pub.phase.replaceAll('_', ' ')}
										{/if}
									</dd>
								</div>
								<div>
									<dt>Show notes</dt>
									<dd>
										{#if issueCount === 0}
											None
										{:else}
											{issueCount} note{issueCount === 1 ? '' : 's'}
											{#if signoff.holdsCleared}· reviewed{/if}
										{/if}
									</dd>
								</div>
							</dl>

							{#if issueCount > 0}
								<details class="card-notes">
									<summary class="card-notes-summary">
										<span>Show notes ({issueCount})</span>
										<span class="card-notes-meta">{signoff.holdsCleared ? 'Reviewed' : 'View'}</span
										>
									</summary>
									<div class="card-notes-body">
										<ul>
											{#each comp.technicalIssues as issue, idx (`tech-${idx}`)}
												<li>
													<strong>{formatIssueCode(issue.code)}:</strong>
													{issue.message}
												</li>
											{/each}
											{#each comp.deliveryReadiness.issues ?? [] as issue, idx (`did-${idx}`)}
												<li>
													<strong>{formatIssueCode(issue.code)}:</strong>
													{issue.message}
												</li>
											{/each}
										</ul>
										<label class="hold-check">
											<input
												type="checkbox"
												checked={signoff.holdsCleared}
												onchange={(e) =>
													updateSignoff(comp, {
														holdsCleared: e.currentTarget.checked,
														holdsClearedAt: e.currentTarget.checked
															? new Date().toISOString()
															: null
													})}
											/>
											<span>Mark notes reviewed for OCME handoff</span>
										</label>
									</div>
								</details>
							{/if}

							<div class="signoff-grid">
								<div class="signoff-role">
									<label>
										<span>Operator</span>
										<input
											type="text"
											placeholder="Operator name"
											value={signoff.operatorName}
											oninput={(e) => updateSignoff(comp, { operatorName: e.currentTarget.value })}
										/>
									</label>
									<select
										aria-label={`Operator decision for ${comp.compId}`}
										value={signoff.operatorDecision}
										onchange={(e) =>
											updateSignoff(comp, {
												operatorDecision: e.currentTarget.value as SignoffDecision,
												operatorAt: new Date().toISOString()
											})}
									>
										<option value="pending">Pending</option>
										<option value="approved">Approved</option>
										<option value="needs_work">Needs work</option>
									</select>
								</div>
								<div class="signoff-role">
									<label>
										<span>Curator</span>
										<input
											type="text"
											placeholder="Curator name"
											value={signoff.curatorName}
											oninput={(e) => updateSignoff(comp, { curatorName: e.currentTarget.value })}
										/>
									</label>
									<select
										aria-label={`Curator decision for ${comp.compId}`}
										value={signoff.curatorDecision}
										onchange={(e) =>
											updateSignoff(comp, {
												curatorDecision: e.currentTarget.value as SignoffDecision,
												curatorAt: new Date().toISOString()
											})}
									>
										<option value="pending">Pending</option>
										<option value="approved">Approved</option>
										<option value="needs_work">Needs work</option>
									</select>
								</div>
							</div>

							<textarea
								class="signoff-notes"
								rows="2"
								placeholder="QC / mastering sign-off notes (included in OCME handoff JSON)…"
								value={signoff.notes}
								oninput={(e) => updateSignoff(comp, { notes: e.currentTarget.value })}></textarea>

							{#if previewingCompId === comp.compId && comp.matchesRender}
								<!-- svelte-ignore a11y_click_events_have_key_events -->
								<!-- svelte-ignore a11y_no_static_element_interactions -->
								<div
									class="qc-preview-box"
									onpointerenter={() => (qcStageHovered = true)}
									onpointerleave={() => (qcStageHovered = false)}
									onclick={() => {
										if (!qcVideoEl) return;
										if (qcVideoEl.paused) void qcVideoEl.play().catch(() => {});
										else qcVideoEl.pause();
									}}
								>
									<video
										bind:this={qcVideoEl}
										use:releaseMediaOnDestroy
										playsinline
										preload="metadata"
										src={`/api/local/show-compiler/media?comp=${encodeURIComponent(comp.compId)}&profile=broadcast${qcVideoRetryNonce > 0 ? `&r=${qcVideoRetryNonce}` : ''}`}
										onerror={() => {
											if (qcVideoRetryNonce < 3) {
												setTimeout(() => {
													qcVideoRetryNonce += 1;
												}, 2_500);
											}
										}}
										onloadedmetadata={(e) => {
											const d = e.currentTarget.duration;
											if (Number.isFinite(d) && d > 0) qcDuration = d;
										}}
										ontimeupdate={(e) => {
											qcCurrentTime = e.currentTarget.currentTime;
										}}
									>
										<track kind="captions" />
									</video>
									<VideoScrubOverlay
										currentTime={qcCurrentTime}
										duration={qcDuration || comp.runtimeSeconds || 0}
										hoverText={comp.title || comp.name}
										stageHovered={qcStageHovered}
										onSeek={(sec) => {
											if (!qcVideoEl) return;
											qcVideoEl.currentTime = sec;
											qcCurrentTime = sec;
										}}
									/>
								</div>
							{/if}

							<footer class="review-actions">
								{#if comp.matchesRender}
									<button
										type="button"
										class="btn-ghost"
										onclick={() => {
											if (previewingCompId === comp.compId) {
												pauseAndReleaseMedia(qcVideoEl);
												previewingCompId = null;
											} else {
												if (previewingCompId) pauseAndReleaseMedia(qcVideoEl);
												qcCurrentTime = 0;
												qcDuration = 0;
												previewingCompId = comp.compId;
											}
										}}
									>
										{previewingCompId === comp.compId ? 'Hide Master Preview' : 'Preview Master'}
									</button>
								{/if}
								<button
									type="button"
									class="btn-primary"
									onclick={() => downloadOcmeHandoffJson(comp)}
								>
									Download OCME Handoff JSON
								</button>
								<button
									type="button"
									class="btn-ghost"
									onclick={() => void copyOcmeHandoffJson(comp)}
								>
									Copy JSON
								</button>
								{#if comp.plan}
									<a
										class="btn-link"
										href={showCompilerApi.showrunnerCsvUrl(
											comp.compId,
											plan.revision,
											comp.plan.digest
										)}
									>
										Showrunner CSV
									</a>
								{/if}
								<button
									type="button"
									class="btn-ghost"
									onclick={() => onNavigateStation?.('compiler')}
								>
									Edit in Show Compiler
								</button>
							</footer>
						</article>
					{/each}
				</div>
			</section>
		{/if}
	{:else if storageReconnecting && !plan}
		<p class="empty" role="status">
			Reconnecting to {storageReconnectLabel ?? 'working storage'} — broadcast wheels will load automatically…
		</p>
	{:else if loading}
		<p class="empty" role="status">Loading broadcast wheels…</p>
	{:else if !plan || plan.comps.length === 0}
		<div class="empty">
			<h2>No masters to deliver yet</h2>
			<p>Create a master in <strong>Show Compiler</strong>, then check its delivery status here.</p>
			<button type="button" class="btn-primary" onclick={() => onNavigateStation?.('compiler')}>
				Open Show Compiler
			</button>
		</div>
	{:else}
		<section class="panel-grid" data-oaei-target="master-delivery-grid">
			<h2 class="sr-only">Broadcast Wheels and Delivery</h2>
			{#each plan.comps as comp (comp.compId)}
				{@const master = comp.broadcastMaster}
				{@const ready = Boolean(
					comp.matchesRender && master?.profileCurrent && comp.deliveryReadiness.ok
				)}
				{@const isMastered = Boolean(comp.matchesRender && master?.profileCurrent)}
				{@const pkg = deliveries[comp.compId]}
				{@const bcast = currentBroadcastRecord(comp)}
				{@const activePublish =
					publishingCompId === comp.compId ||
					attachingCompId === comp.compId ||
					isPublishActive(bcast)}
				{@const {
					isLive,
					needsAttachment,
					channel: targetChannel
				} = deliveryChannelStatus(bcast, broadcastChannels, selectedChannelId)}
				{@const attachFailed = bcast?.channelAttachStatus === 'failed'}
				<div
					class="delivery-card-slot"
					data-oaei-target="master-delivery-card"
					data-oaei-item-id={comp.compId}
				>
					<DeliveryPanel
						title={`${comp.compId} · ${comp.title || comp.name}`}
						status={isLive
							? 'Broadcast live'
							: attachFailed
								? 'Channel attach failed'
								: needsAttachment
									? 'Channel attachment needed'
									: activePublish
										? 'Publishing'
										: ready
											? 'Broadcast ready'
											: comp.matchesRender
												? 'Needs DID/master check'
												: 'Needs render'}
						statusTone={attachFailed || bcast?.phase === 'failed'
							? 'danger'
							: isLive
								? 'ok'
								: needsAttachment
									? 'warn'
									: activePublish
										? 'neutral'
										: ready
											? 'ok'
											: comp.matchesRender
												? 'warn'
												: 'neutral'}
						items={[
							{ label: 'Runtime', value: formatDuration(comp.runtimeSeconds) },
							{
								label: 'Broadcast master',
								value: master
									? `${master.integratedLufs.toFixed(1)} LUFS · ${master.truePeakDbtp.toFixed(1)} dBTP`
									: 'Not mastered'
							},
							{
								label: 'Delivery DIDs',
								value: comp.deliveryReadiness.ok
									? 'All registered works verified'
									: `${comp.deliveryReadiness.issues?.length ?? 1} metadata finding(s)`
							},
							...(bcast
								? [
										{
											label: 'Broadcaster',
											value: `${formatBroadcastPhase(bcast.phase)}${bcast.channelName ? ` · ${bcast.channelName}` : ''}`
										}
									]
								: []),
							...(pkg ? [{ label: 'Package version', value: pkg.version.slice(0, 16) }] : [])
						]}
						primaryLabel={!isMastered
							? 'Render in Show Compiler →'
							: isLive
								? 'Published to channel'
								: attachingCompId === comp.compId
									? 'Reconciling & attaching…'
									: activePublish
										? 'Publishing…'
										: needsAttachment
											? targetChannel || bcast?.channelId
												? 'Reconcile & Retry Channel Attach'
												: 'Select a channel'
											: !targetChannel
												? 'Select a channel'
												: bcast?.phase === 'failed'
													? 'Retry publish to channel'
													: 'Publish to channel'}
						disabled={isLive ||
							activePublish ||
							busyCompId === comp.compId ||
							(isMastered &&
								((!targetChannel && !(needsAttachment && bcast?.channelId)) ||
									loading ||
									Boolean(publishingCompId) ||
									Boolean(attachingCompId)))}
						onPrimary={() => {
							if (!isMastered) {
								onNavigateStation?.('compiler');
								return;
							}
							if (needsAttachment) {
								void attachChannelDirectly(comp);
								return;
							}
							void publishWheel(comp);
						}}
					>
						{#if isMastered && !activePublish}
							<div class="showrunner-only-row">
								<button
									type="button"
									class="btn-ghost"
									disabled={loading || Boolean(publishingCompId) || Boolean(attachingCompId)}
									onclick={() => void publishWheelToShowrunnerOnly(comp)}
								>
									Upload to Showrunner Only (Playlists)
								</button>
							</div>
						{/if}
						{#if isMastered && !isLive && broadcastChannels.length > 0}
							<div class="bcast-channel-row">
								<label for={`bcast-ch-${comp.compId}`}>Channel</label>
								{#if broadcastChannels.length === 1}
									<span class="bcast-channel-name">{targetChannel?.name}</span>
								{:else}
									<select
										id={`bcast-ch-${comp.compId}`}
										bind:value={selectedChannelId}
										disabled={activePublish ||
											Boolean(publishingCompId) ||
											Boolean(attachingCompId)}
									>
										<option value="" disabled>Select a channel</option>
										{#each broadcastChannels as ch (ch.id)}
											<option value={ch.id}>{ch.name}</option>
										{/each}
									</select>
								{/if}
							</div>
						{:else if isMastered && !isLive && !loading && !activePublish}
							<p class="bcast-note">
								No channel is available. Check the Showrunner connection and refresh.
							</p>
						{/if}
						{#if needsAttachment && !activePublish}
							<div class="bcast-progress" role="status">
								<span class="bcast-progress-label">
									Steps 1–4 complete (HLS ready) · Step 5 {attachFailed
										? 'failed'
										: 'pending channel attach'}
								</span>
								<p class="bcast-note">
									{bcast?.error ||
										'Wheel is already uploaded & HLS encoded. Click Reconcile & Retry Channel Attach — no re-upload needed.'}
								</p>
							</div>
						{/if}
						{#if activePublish}
							<div class="bcast-progress" role="status" aria-live="polite">
								<span class="bcast-progress-label">
									{bcast && isPublishActive(bcast)
										? publishStepLabel(bcast)
										: 'Preparing verified broadcast package…'}
								</span>
								<div class="sync-progress-track" aria-hidden="true">
									<div
										class="sync-progress-fill"
										style:width={`${Math.min(100, Math.max(6, bcast?.percent ?? 10))}%`}
									></div>
								</div>
								{#if bcast?.message}
									<p class="bcast-note">{bcast.message}</p>
								{/if}
							</div>
						{:else if bcast?.phase === 'failed' && (bcast.message || bcast.error)}
							<p class="bcast-note">
								Last publish stopped: {bcast.message || bcast.error}
							</p>
						{/if}
						{#if pkg}
							<div class="pkg-links">
								<div class="pkg-path-row">
									<input
										type="text"
										readonly
										value={pkg.masterPath}
										aria-label="Broadcast master path"
									/>
									<button
										type="button"
										class="btn-ghost"
										onclick={async () => {
											try {
												await navigator.clipboard.writeText(pkg.masterPath);
												statusMessage = `Copied master path for ${comp.compId}.`;
											} catch {
												statusMessage = 'Copy failed — select path manually.';
											}
										}}
									>
										Copy
									</button>
								</div>
								<div>
									<a href={pkg.playlistUrl}>Download CSV</a> ·
									<a href={pkg.cuesUrl}>Download Cue JSON</a>
								</div>
							</div>
						{:else if comp.plan}
							<div class="pkg-links">
								<div class="pkg-inline-actions">
									<a
										href={showCompilerApi.showrunnerCsvUrl(
											comp.compId,
											plan.revision,
											comp.plan.digest
										)}
									>
										Download CSV
									</a>
									{#if isMastered}
										<span aria-hidden="true">·</span>
										<button
											type="button"
											class="pkg-link-btn"
											disabled={busyCompId === comp.compId || activePublish}
											onclick={() => void preparePackage(comp.compId, comp.plan?.digest)}
										>
											{busyCompId === comp.compId
												? 'Preparing local copy…'
												: 'Stage local copy only'}
										</button>
									{/if}
								</div>
							</div>
						{/if}
					</DeliveryPanel>
				</div>
			{/each}
		</section>
	{/if}

	{#if showNotesOpen && plan}
		<dialog
			use:openModal
			class="notes-dialog"
			aria-labelledby="master-show-notes-title"
			data-testid="master-show-notes-dialog"
			oncancel={(e) => {
				e.preventDefault();
				showNotesOpen = false;
			}}
			onclick={(e) => {
				if (e.target === e.currentTarget) showNotesOpen = false;
			}}
		>
			<div class="notes-modal">
				<header class="notes-modal-head">
					<div>
						<h2 id="master-show-notes-title">Show notes</h2>
						<p class="notes-modal-sub">
							Editorial and technical notes across the {plan.comps.length} loaded wheel{plan.comps
								.length === 1
								? ''
								: 's'}. Draft options sharing candidate tracks appear here until trimmed.
						</p>
					</div>
					<button
						type="button"
						class="notes-close"
						aria-label="Close show notes"
						onclick={() => (showNotesOpen = false)}
					>
						×
					</button>
				</header>

				{#if totalShowNotes === 0}
					<p class="notes-empty">No show notes for the loaded wheels.</p>
				{:else}
					<div class="notes-sections">
						{#if programmingIssues.length > 0}
							<section class="notes-section" aria-label="Lineup notes">
								<h3>
									Lineup notes
									<span class="notes-section-count">{programmingIssues.length} · non-blocking</span>
								</h3>
								<ul class="notes-list">
									{#each programmingIssues as issue, idx (`${issue.code}-${idx}`)}
										<li class="notes-item">
											<div class="notes-item-head">
												<span class="notes-item-title">{formatIssueCode(issue.code)}</span>
												{#if issue.compIds && issue.compIds.length > 0}
													<span class="notes-item-tags">{issue.compIds.join(', ')}</span>
												{/if}
											</div>
											<p class="notes-item-msg">{issue.message}</p>
										</li>
									{/each}
								</ul>
							</section>
						{/if}

						{#if wheelIssueGroups.length > 0}
							<section class="notes-section" aria-label="Per-wheel notes">
								<h3>
									Per-wheel notes
									<span class="notes-section-count">{totalWheelNotes}</span>
								</h3>
								<div class="notes-wheel-groups">
									{#each wheelIssueGroups as group (group.compId)}
										<div class="notes-wheel-group">
											<h4>{group.compId} · {group.title}</h4>
											<ul class="notes-list">
												{#each group.issues as issue, idx (`${group.compId}-${issue.code}-${idx}`)}
													<li class="notes-item">
														<div class="notes-item-head">
															<span class="notes-item-title">{formatIssueCode(issue.code)}</span>
															<span class="notes-item-tags">{issue.kind}</span>
														</div>
														<p class="notes-item-msg">{issue.message}</p>
													</li>
												{/each}
											</ul>
										</div>
									{/each}
								</div>
							</section>
						{/if}
					</div>
				{/if}

				<footer class="notes-modal-foot">
					<button type="button" class="btn-ghost" onclick={() => (showNotesOpen = false)}>
						Close
					</button>
				</footer>
			</div>
		</dialog>
	{/if}
</div>

<style>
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
	.master-shell {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
	}
	.subview {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-height: 0;
		overflow: hidden;
	}
	.qc-preview-box {
		position: relative;
		border-radius: var(--radius-md);
		overflow: hidden;
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
		cursor: pointer;
	}
	.qc-preview-box video {
		display: block;
		width: 100%;
		max-height: 460px;
		object-fit: contain;
	}
	.pkg-path-row {
		display: flex;
		gap: var(--space-2);
		align-items: center;
	}
	.pkg-path-row input {
		flex: 1;
		min-width: 0;
	}
	.status-dismiss {
		border: 0;
		background: transparent;
		color: inherit;
		font-size: var(--text-base);
		line-height: 1;
		padding: 0 0.25rem;
		cursor: pointer;
	}
	.panel-grid {
		flex: 1;
		overflow-y: auto;
		padding: 1rem;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(360px, 1fr));
		gap: 0.85rem;
		align-content: start;
	}
	.delivery-card-slot {
		display: flex;
		min-width: 0;
	}
	.pkg-links {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		font-size: var(--text-xs);
	}
	.pkg-links input {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		color: var(--color-text-primary);
		padding: 0.3rem 0.45rem;
		font-size: var(--text-2xs);
	}
	.pkg-links a {
		color: var(--color-accent-interactive);
	}
	.empty h2 {
		font-size: var(--text-lg);
		font-weight: var(--weight-semibold);
		line-height: 1.3;
	}
	.empty p {
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		line-height: 1.55;
		margin: 0.6rem 0 1.2rem;
	}
	.empty {
		width: min(100% - 2rem, 34rem);
		margin: 2rem auto;
		padding: 1.5rem;
		max-width: 520px;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
	}
	.branded-sync-bar {
		margin: 0.65rem 1rem 0;
		padding: 0.5rem 0.85rem;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
	}
	.sync-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		flex-wrap: wrap;
	}
	.sync-title {
		font-weight: var(--weight-semibold);
		color: var(--color-text-primary);
	}
	.sync-sep {
		color: var(--color-text-muted);
	}
	.sync-sub {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.35rem;
		min-width: 0;
	}
	.sync-actions {
		display: flex;
		gap: 0.5rem;
		align-items: center;
		flex-shrink: 0;
	}
	.sync-progress-track {
		height: 3px;
		border-radius: var(--radius-full);
		background: var(--color-surface-inset);
		overflow: hidden;
	}
	.sync-progress-fill {
		height: 100%;
		background: var(--color-accent-interactive);
		transition: width var(--duration-slow) var(--ease-standard);
	}
	.sync-notes-details {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.sync-notes-details summary {
		cursor: pointer;
		user-select: none;
	}
	.sync-notes-details .sync-items {
		margin-top: 0.35rem;
	}
	.sync-items {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		font-size: var(--text-2xs);
	}
	.sync-item-row {
		display: flex;
		justify-content: space-between;
		gap: 0.75rem;
		color: var(--color-text-secondary);
	}
	.sync-item-row.err {
		color: var(--color-status-danger);
	}
	.sync-item-title {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.sync-item-state {
		flex-shrink: 0;
		font-variant-numeric: tabular-nums;
	}
	.bcast-channel-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		margin-bottom: 0.45rem;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.showrunner-only-row {
		display: flex;
		align-items: center;
		margin-bottom: 0.5rem;
	}
	.bcast-channel-name {
		color: var(--color-text-secondary);
		font-weight: var(--weight-medium);
	}
	.bcast-channel-row select {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		color: var(--color-text-primary);
		padding: 0.2rem 0.4rem;
		font-size: var(--text-2xs);
		max-width: 70%;
	}
	.bcast-progress {
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
		margin-bottom: 0.5rem;
	}
	.bcast-progress-label {
		font-size: var(--text-2xs);
		font-weight: var(--weight-medium);
		color: var(--color-text-secondary);
	}
	.pkg-inline-actions {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		flex-wrap: wrap;
	}
	.pkg-link-btn {
		border: 0;
		background: transparent;
		color: var(--color-text-muted);
		font-size: inherit;
		padding: 0;
		cursor: pointer;
		text-decoration: underline;
	}
	.pkg-link-btn:hover:not(:disabled) {
		color: var(--color-text-primary);
	}
	.pkg-link-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	.bcast-note {
		margin: 0 0 0.4rem;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		line-height: 1.4;
		word-break: break-word;
	}
	.notes-badge {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 16px;
		height: 16px;
		padding: 0 5px;
		border-radius: var(--radius-full);
		background: var(--color-surface-overlay);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		font-variant-numeric: tabular-nums;
		line-height: 1;
	}
	.final-review-shell {
		flex: 1;
		overflow-y: auto;
		padding: 1rem;
		display: flex;
		flex-direction: column;
		gap: 0.9rem;
	}
	.review-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 460px), 1fr));
		gap: 0.9rem;
	}
	.review-card {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		padding: 1rem;
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
	}
	.review-card-head {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		gap: 0.75rem;
	}
	.review-card-head > div {
		min-width: 0;
		flex: 1;
	}
	.review-card-head h3 {
		margin: 0;
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
	}
	.review-sub {
		margin: 0.2rem 0 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		font-variant-numeric: tabular-nums;
	}
	.review-pill {
		flex-shrink: 0;
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		padding: 0.2rem 0.55rem;
		border-radius: var(--radius-full);
		background: var(--color-surface-inset);
		color: var(--color-text-secondary);
		border: 1px solid var(--color-border-subtle);
	}
	.review-pill.ok {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok-border);
		color: var(--color-status-ok);
	}
	.review-pill.ready {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}
	.custody-facts {
		margin: 0;
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 0.5rem;
		padding: 0.6rem 0.75rem;
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-border-subtle);
	}
	.custody-facts dt {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
	}
	.custody-facts dd {
		margin: 0.15rem 0 0;
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		color: var(--color-text-primary);
	}
	.card-notes {
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-border-subtle);
		font-size: var(--text-xs);
	}
	.card-notes-summary {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		padding: 0.45rem 0.7rem;
		cursor: pointer;
		color: var(--color-text-secondary);
		font-weight: var(--weight-medium);
		list-style: none;
		user-select: none;
	}
	.card-notes-summary::-webkit-details-marker {
		display: none;
	}
	.card-notes-meta {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.card-notes-body {
		padding: 0 0.7rem 0.6rem;
		border-top: 1px solid var(--color-border-subtle);
		display: flex;
		flex-direction: column;
		gap: 0.45rem;
	}
	.card-notes-body ul {
		margin: 0.45rem 0 0;
		padding-left: 1.05rem;
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		color: var(--color-text-secondary);
		line-height: 1.45;
	}
	.card-notes-body strong {
		color: var(--color-text-primary);
		font-weight: var(--weight-medium);
	}
	.hold-check {
		display: inline-flex;
		align-items: center;
		gap: 0.45rem;
		cursor: pointer;
		color: var(--color-text-secondary);
		font-weight: var(--weight-medium);
	}
	.notes-dialog {
		padding: 0;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-xl);
		background: var(--color-surface-card);
		color: var(--color-text-primary);
		box-shadow: var(--shadow-lg);
		width: min(38rem, calc(100vw - var(--space-6)));
		max-height: calc(100vh - var(--space-8));
		margin: auto;
	}
	.notes-dialog::backdrop {
		background: var(--color-surface-scrim);
	}
	.notes-modal {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		padding: var(--space-5);
		max-height: calc(100vh - var(--space-8));
		box-sizing: border-box;
	}
	.notes-modal-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-3);
	}
	.notes-modal-head h2 {
		margin: 0;
		font-size: var(--text-lg);
		font-weight: var(--weight-semibold);
		color: var(--color-text-primary);
	}
	.notes-modal-sub {
		margin: var(--space-1) 0 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
		line-height: 1.45;
	}
	.notes-close {
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-inset);
		color: var(--color-text-secondary);
		border-radius: var(--radius-md);
		width: 28px;
		height: 28px;
		font-size: var(--text-base);
		line-height: 1;
		cursor: pointer;
		flex-shrink: 0;
	}
	.notes-close:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
	}
	.notes-close:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: 2px;
	}
	.notes-empty {
		margin: 0;
		padding: var(--space-4);
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-border-subtle);
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}
	.notes-sections {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		overflow-y: auto;
		min-height: 0;
		padding-right: var(--space-1);
	}
	.notes-section h3 {
		margin: 0 0 var(--space-2);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		color: var(--color-text-primary);
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}
	.notes-section-count {
		font-size: var(--text-2xs);
		font-weight: var(--weight-medium);
		color: var(--color-text-muted);
	}
	.notes-wheel-groups {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	.notes-wheel-group h4 {
		margin: 0 0 var(--space-1);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		color: var(--color-text-secondary);
	}
	.notes-list {
		margin: 0;
		padding: 0;
		list-style: none;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.notes-item {
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-border-subtle);
	}
	.notes-item-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		flex-wrap: wrap;
	}
	.notes-item-title {
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		color: var(--color-text-primary);
	}
	.notes-item-tags {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-full);
		padding: 0 0.45rem;
		line-height: 1.6;
	}
	.notes-item-msg {
		margin: var(--space-1) 0 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		line-height: 1.45;
	}
	.notes-modal-foot {
		display: flex;
		justify-content: flex-end;
		border-top: 1px solid var(--color-border-subtle);
		padding-top: var(--space-3);
	}
	.signoff-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.65rem;
	}
	.signoff-role {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}
	.signoff-role label {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
	}
	.signoff-role input,
	.signoff-role select,
	.signoff-notes {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		color: var(--color-text-primary);
		padding: 0.4rem 0.55rem;
		font-size: var(--text-xs);
		font-family: inherit;
	}
	.signoff-notes {
		resize: vertical;
		width: 100%;
		box-sizing: border-box;
	}
	.review-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.45rem;
		align-items: center;
	}
</style>
