<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';

	import { page } from '$app/state';

	import { CONTENT_COLOR_SIGNAL } from '$lib/studio/content-colors';
	import { errorMessage } from '$lib/studio/shared';
	import {
		createDefaultFinishingProfile,
		normalizeFinishingProfile,
		type FinishingProfile
	} from '$lib/finishing';
	import {
		StudioCollaborationController,
		type StudioCollaborationState,
		type StudioProposalField
	} from '$lib/collaboration';
	import {
		ResilientStudioStore,
		createFixtureDraft,
		draftIsReady,
		hasDurableOutboxClaim,
		referenceRightsAreComplete,
		type RecoverySummary,
		type StudioPersistenceMode,
		type StudioDraft,
		type StudioClipLink,
		type StudioReferenceUse
	} from '$lib/local';
	import FinishingWorkspace from './FinishingWorkspace.svelte';
	import StudioBriefTab from './studio-workspace/studio-brief-tab.svelte';
	import StudioBriefTabs from './studio-workspace/studio-brief-tabs.svelte';
	import StudioCollaborationBar from './studio-workspace/studio-collaboration-bar.svelte';
	import StudioConsoleFooter from './studio-workspace/studio-console-footer.svelte';
	import StudioConsoleTopbar from './studio-workspace/studio-console-topbar.svelte';
	import StudioCreatePanel from './studio-workspace/studio-create-panel.svelte';
	import StudioDirectionDrawer from './studio-workspace/studio-direction-drawer.svelte';
	import StudioDirectionEditor from './studio-workspace/studio-direction-editor.svelte';
	import StudioEpisodeBar from './studio-workspace/studio-episode-bar.svelte';
	import StudioFocusIntro from './studio-workspace/studio-focus-intro.svelte';
	import StudioFocusPreview from './studio-workspace/studio-focus-preview.svelte';
	import StudioGenerationProgress from './studio-workspace/studio-generation-progress.svelte';
	import StudioLaunchPanel from './studio-workspace/studio-launch-panel.svelte';
	import StudioPageIntro from './studio-workspace/studio-page-intro.svelte';
	import StudioReferenceTray from './studio-workspace/studio-reference-tray.svelte';
	import StudioReviewFlow from './studio-workspace/studio-review-flow.svelte';
	import StudioReviewGrid from './studio-workspace/studio-review-grid.svelte';
	import StudioRightsTab from './studio-workspace/studio-rights-tab.svelte';
	import StudioShellHeader from './studio-workspace/studio-shell-header.svelte';
	import StudioStagePanel from './studio-workspace/studio-stage-panel.svelte';
	import StudioSystemStatus from './studio-workspace/studio-system-status.svelte';
	import EnvironmentSwitcher from './auth/EnvironmentSwitcher.svelte';
	import type { DeploymentStudioEnv, SelectedStudioEnv } from './auth/types';
	import {
		composeStudioPrompt,
		MAX_STUDIO_DURATION_SECONDS,
		MIN_STUDIO_DURATION_SECONDS,
		parseApproximatePromptStagePlan
	} from './prompt-composer';
	import {
		buildGenerationSubmission,
		generationApprovalFingerprint,
		type GenerationAvailability,
		type StudioGenerationJob,
		type StudioGenerationMode
	} from './generation-mode';

	type Section = 'brief' | 'direction' | 'references' | 'finishing';
	type SaveState = 'loading' | 'saved' | 'saving' | 'error';
	type ReviewState = 'not_started' | 'approved' | 'rejected';
	type HandoffState = 'not_ready' | 'ready' | 'sending' | 'visible' | 'error';
	const generationTerminalStates = new Set([
		'ready_for_review',
		'approved',
		'rejected',
		'cancelled',
		'failed',
		'expired',
		'quarantined',
		'ingest_failed'
	]);

	function generationProgressCopy(value: StudioGenerationJob): string {
		const percent = Math.round(Math.min(1, Math.max(0, value.progress ?? 0)) * 100);
		if (value.etaSeconds === undefined || percent >= 100) return `${percent}% complete`;
		return `${percent}% complete · about ${Math.max(1, Math.ceil(value.etaSeconds))}s remaining`;
	}

	function hasActiveGenerationProgress(value: StudioGenerationJob): boolean {
		return value.progress !== undefined && !generationTerminalStates.has(value.status);
	}

	function initialDraft(): StudioDraft {
		const initial = createFixtureDraft();
		const requestedProject = page.url.searchParams.get('project')?.trim();
		if (!requestedProject || !/^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/.test(requestedProject))
			return initial;
		return {
			...initial,
			id: requestedProject,
			clipSequence: [{ id: requestedProject, clipNumber: 1, title: 'Midnight signal' }]
		};
	}

	function normalizeDraft(value: StudioDraft): StudioDraft {
		const projectKind = value.projectKind ?? 'bumper';
		const clipNumber = value.clipNumber ?? 1;
		return {
			...value,
			projectKind,
			episodeId: value.episodeId ?? '',
			episodeTitle: value.episodeTitle ?? '',
			clipNumber,
			continuityNotes: value.continuityNotes ?? '',
			clipSequence: value.clipSequence ?? [{ id: value.id, clipNumber, title: value.projectName }],
			durationSeconds: projectKind === 'micro_drama' ? 30 : value.durationSeconds,
			finishing: normalizeFinishingProfile(value.finishing ?? createDefaultFinishingProfile()),
			references: value.references.map((reference) => ({
				...reference,
				use: reference.use ?? (reference.kind === 'image' ? 'style' : 'other')
			}))
		};
	}

	interface Props {
		embedded?: boolean;
		/** Environment plane from the layout load; the badge is SSR from this. */
		studioEnv?: SelectedStudioEnv;
		deploymentEnv?: DeploymentStudioEnv;
		authenticated?: boolean;
		userEmail?: string | null;
		onBumperRegistered?: (payload: { jobId: string; title: string; sha256: string }) => void;
	}

	let {
		embedded = false,
		studioEnv = 'local',
		deploymentEnv = studioEnv,
		authenticated = studioEnv === 'local',
		userEmail = null,
		onBumperRegistered
	}: Props = $props();

	let switcherOpen = $state(false);

	let draft = $state<StudioDraft>(initialDraft());
	let section = $state<Section>('brief');
	let saveState = $state<SaveState>('loading');
	let spendApproved = $state(false);
	let spendApprovalFingerprint = $state('');
	let approvedMaxUsd = $state(1.25);
	let busy = $state(false);
	let generationMode = $state<StudioGenerationMode | 'loading'>('loading');
	let generationAvailability = $state<GenerationAvailability | null>(null);
	let job = $state<StudioGenerationJob | null>(null);
	let reviewState = $state<ReviewState>('not_started');
	let handoffState = $state<HandoffState>('not_ready');
	let announcement = $state('Opening the local production journal.');
	let recovery = $state<RecoverySummary>({
		pending: 0,
		submissionUnknown: 0,
		acknowledged: 0,
		failed: 0
	});
	let hydrated = $state(false);
	let persistenceMode = $state<StudioPersistenceMode>('opening');
	let store: ResilientStudioStore | null = null;
	let collaboration: StudioCollaborationController | null = null;
	let collaborationState = $state<StudioCollaborationState>({
		status: 'connecting',
		detail: 'Connecting to the shared proposal room.',
		conflicts: [],
		collaboratorCount: 1
	});
	let referenceUse = $state<StudioReferenceUse>('character');
	let uploadBusy = $state(false);
	let shareBusy = $state(false);
	let shareMessage = $state('');
	let minimalInterface = $state(true);
	let lastBumperDuration = $state(MIN_STUDIO_DURATION_SECONDS);
	let lastSavedFingerprint = '';
	type RuntimeStatus = 'checking' | 'online' | 'unavailable';
	let runtimeStatus = $state<RuntimeStatus>('checking');
	let runtimeOrigin = $state('this runtime');

	async function probeRuntime(): Promise<void> {
		runtimeOrigin = typeof window === 'undefined' ? 'this runtime' : window.location.host;
		try {
			const response = await fetch('/api/health', { headers: { accept: 'application/json' } });
			const body = (await response.json()) as { data?: { status?: string } };
			runtimeStatus = response.ok && body.data?.status === 'ok' ? 'online' : 'unavailable';
		} catch {
			runtimeStatus = 'unavailable';
		}
	}

	const parsedPromptStagePlan = $derived(parseApproximatePromptStagePlan(draft.timingBeats));
	const promptComposition = $derived(
		composeStudioPrompt({
			durationSeconds: draft.durationSeconds,
			subjectAction: draft.prompt,
			settingStyle: draft.settingStyle ?? '',
			camera: draft.cameraDirection ?? '',
			audio: draft.audioDirection ?? '',
			stagePlan: parsedPromptStagePlan.stages,
			unparsedStageSegments: parsedPromptStagePlan.unparsedSegments,
			consistencyExclusions: draft.negativeConstraints,
			advancedOverride: {
				enabled: draft.advancedPromptEnabled === true,
				prompt: draft.advancedPromptOverride ?? ''
			}
		})
	);
	const promptWordCount = $derived(
		promptComposition.prompt.trim() ? promptComposition.prompt.trim().split(/\s+/u).length : 0
	);
	const promptStages = $derived(parsedPromptStagePlan.stages);
	const generationFingerprint = $derived(
		generationApprovalFingerprint({
			mode: generationMode,
			prompt: promptComposition.prompt,
			durationSeconds: draft.durationSeconds,
			resolution: draft.resolution,
			aspectRatio: draft.aspectRatio,
			approvedMaxUsd,
			creativeSnapshot: {
				episodeId: draft.episodeId,
				clipNumber: draft.clipNumber,
				continuityNotes: draft.continuityNotes,
				finishing: draft.finishing,
				references: draft.references
					.map((reference) => ({
						id: reference.id,
						assetId: reference.assetId,
						projectId: reference.projectId,
						sha256: reference.sha256,
						use: reference.use,
						rights: reference.rights
					}))
					.sort((left, right) => left.id.localeCompare(right.id))
			}
		})
	);
	const rightsReady = $derived(draft.references.every(referenceRightsAreComplete));
	const briefReady = $derived(draftIsReady(draft) && promptComposition.analysis.ready);
	const candidateReady = $derived(
		job?.status === 'ready_for_review' &&
			job.deliveryArtifact !== undefined &&
			job.quality?.status === 'passed'
	);
	const canCancel = $derived(job?.status === 'queued');
	const showRecovery = $derived(job?.status === 'submission_unknown');
	const isFixtureMode = $derived(generationMode === 'fixture');
	const liveSpendReady = $derived(
		generationMode === 'live' &&
			generationAvailability?.realSpendLocked === false &&
			Number.isFinite(approvedMaxUsd) &&
			approvedMaxUsd > 0 &&
			(generationAvailability.spendCeilingUsd === undefined ||
				approvedMaxUsd <= generationAvailability.spendCeilingUsd)
	);
	const generationReady = $derived(isFixtureMode || liveSpendReady);
	const collaborationReadyToShare = $derived(collaborationState.status === 'connected');
	const collaborationActionLabel = $derived(
		shareBusy
			? 'Preparing…'
			: collaborationState.status === 'connected'
				? `Share · ${collaborationState.collaboratorCount}`
				: collaborationState.status === 'connecting'
					? 'Connecting…'
					: 'Connect to share'
	);
	const approvedSpendLabel = $derived(
		Number.isFinite(approvedMaxUsd) ? `$${approvedMaxUsd.toFixed(2)}` : 'Enter an amount'
	);

	const qcChecks = $derived([
		{
			label: '1920 × 1080 · 24 fps measured',
			passed:
				job?.deliveryArtifact?.probe.width === 1920 &&
				job.deliveryArtifact.probe.height === 1080 &&
				job.deliveryArtifact.probe.framesPerSecond === 24
		},
		{
			label: `${draft.durationSeconds}s duration measured`,
			passed: job?.deliveryArtifact?.probe.durationSeconds === draft.durationSeconds
		},
		{
			label: 'Audio loudness and true peak measured',
			passed:
				job?.deliveryArtifact?.probe.loudnessLufs !== undefined &&
				job.deliveryArtifact.probe.truePeakDbtp !== undefined
		},
		{ label: 'Delivery QC evidence passed', passed: job?.quality?.status === 'passed' },
		{ label: 'Reference rights snapshot complete', passed: rightsReady }
	]);

	// The single review/approval gate: measured delivery evidence plus every
	// probe/QC/rights row rendered beneath it. `qcChecks` is the source of truth
	// so the badge, the approve button, and the stage panels cannot disagree.
	const allQcChecksPassed = $derived(candidateReady && qcChecks.every((check) => check.passed));

	function editableFingerprint(value: StudioDraft): string {
		return JSON.stringify({
			projectKind: value.projectKind,
			episodeId: value.episodeId,
			episodeTitle: value.episodeTitle,
			clipNumber: value.clipNumber,
			continuityNotes: value.continuityNotes,
			clipSequence: value.clipSequence,
			projectName: value.projectName,
			purpose: value.purpose,
			brief: value.brief,
			prompt: value.prompt,
			settingStyle: value.settingStyle,
			cameraDirection: value.cameraDirection,
			audioDirection: value.audioDirection,
			negativeConstraints: value.negativeConstraints,
			timingBeats: value.timingBeats,
			advancedPromptEnabled: value.advancedPromptEnabled,
			advancedPromptOverride: value.advancedPromptOverride,
			resolution: value.resolution,
			aspectRatio: value.aspectRatio,
			durationSeconds: value.durationSeconds,
			references: value.references,
			finishing: value.finishing
		});
	}

	function setFinishingProfile(profile: FinishingProfile): void {
		draft.finishing = normalizeFinishingProfile(profile);
		spendApproved = false;
		spendApprovalFingerprint = '';
		announcement = 'Finishing changed. Review and approve the exact request again.';
	}

	type CreativeField = Exclude<StudioProposalField, 'references'>;

	function setCollaborativeField(field: CreativeField, value: string): void {
		if (field === 'storyboard') draft.timingBeats = value;
		else if (field === 'projectKind')
			draft.projectKind = value === 'micro_drama' ? 'micro_drama' : 'bumper';
		else if (field === 'episodeId') draft.episodeId = value;
		else if (field === 'episodeTitle') draft.episodeTitle = value;
		else if (field === 'clipNumber') draft.clipNumber = Number(value) || 1;
		else if (field === 'clipSequence') {
			try {
				const sequence = JSON.parse(value) as StudioClipLink[];
				if (Array.isArray(sequence)) draft.clipSequence = sequence;
			} catch {
				// Ignore an incomplete remote sequence until a valid collaborative update arrives.
			}
		} else if (field === 'projectName') draft.projectName = value;
		else if (field === 'purpose') draft.purpose = value;
		else if (field === 'brief') draft.brief = value;
		else if (field === 'prompt') draft.prompt = value;
		else if (field === 'durationSeconds') {
			const duration = Number(value);
			if (
				Number.isSafeInteger(duration) &&
				duration >= MIN_STUDIO_DURATION_SECONDS &&
				duration <= MAX_STUDIO_DURATION_SECONDS
			) {
				draft.durationSeconds = duration;
			}
		} else if (field === 'resolution') {
			if (value === '1080p') draft.resolution = value;
		} else if (field === 'aspectRatio') {
			if (value === '16:9') draft.aspectRatio = value;
		} else if (field === 'settingStyle') draft.settingStyle = value;
		else if (field === 'cameraDirection') draft.cameraDirection = value;
		else if (field === 'audioDirection') draft.audioDirection = value;
		else if (field === 'negativeConstraints') draft.negativeConstraints = value;
		else if (field === 'continuityNotes') draft.continuityNotes = value;
		else if (field === 'advancedPromptEnabled') draft.advancedPromptEnabled = value === 'true';
		else if (field === 'advancedPromptOverride') draft.advancedPromptOverride = value;
		collaboration?.proposal.set(field, value);
		collaborationState = collaboration?.state ?? collaborationState;
	}

	function setProjectKind(kind: 'bumper' | 'micro_drama'): void {
		if (draft.projectKind === kind) return;
		if (kind === 'bumper') {
			const restoredDuration = lastBumperDuration;
			setCollaborativeField('durationSeconds', String(restoredDuration));
			setCollaborativeField('projectKind', kind);
			spendApproved = false;
			spendApprovalFingerprint = '';
			announcement = 'Bumper mode selected. Review the exact request again before generating.';
			return;
		}

		lastBumperDuration = draft.durationSeconds;
		const episodeId = draft.episodeId || `episode-${Date.now()}`;
		const episodeTitle = draft.episodeTitle || 'Untitled micro-drama';
		const clipSequence: StudioClipLink[] = draft.clipSequence?.length
			? draft.clipSequence
			: [{ id: draft.id, clipNumber: 1, title: `${episodeTitle} · Clip 1` }];
		const dramaFields: Array<[CreativeField, string]> = [
			['projectKind', 'micro_drama'],
			['episodeId', episodeId],
			['episodeTitle', episodeTitle],
			['clipNumber', String(draft.clipNumber ?? 1)],
			['clipSequence', JSON.stringify(clipSequence)],
			['durationSeconds', String(MAX_STUDIO_DURATION_SECONDS)]
		];
		for (const [field, value] of dramaFields) setCollaborativeField(field, value);
		spendApproved = false;
		spendApprovalFingerprint = '';
		announcement =
			'Micro-drama mode selected. Your direction, references, exact prompt, and prior candidate were preserved.';
	}

	function setDuration(seconds: number): void {
		const duration = Math.round(seconds);
		if (duration < MIN_STUDIO_DURATION_SECONDS || duration > MAX_STUDIO_DURATION_SECONDS) return;
		if (draft.projectKind === 'bumper') lastBumperDuration = duration;
		setCollaborativeField('durationSeconds', String(duration));
		spendApproved = false;
		spendApprovalFingerprint = '';
		announcement = `${duration} second output selected. Review the pacing plan before generating.`;
	}

	function applyThirtySecondScaffold(): void {
		setCollaborativeField('durationSeconds', String(MAX_STUDIO_DURATION_SECONDS));
		setCollaborativeField(
			'storyboard',
			draft.projectKind === 'micro_drama'
				? '0–6s establish the character and immediate goal · 6–16s tension rises through one observable action · 16–25s one decisive turn changes the situation · 25–30s hold a clear consequence for the next clip'
				: '0–6s signal wake and visual premise · 6–16s musical build with one clear state change · 16–25s channel reveal and identity lock · 25–30s final channel hold and audio ring-out'
		);
		spendApproved = false;
		spendApprovalFingerprint = '';
		announcement = 'A four-stage 30 second pacing scaffold is ready for your direction.';
	}

	function enableAdvancedPrompt(): void {
		setCollaborativeField('advancedPromptOverride', promptComposition.prompt);
		setCollaborativeField('advancedPromptEnabled', 'true');
		spendApproved = false;
		spendApprovalFingerprint = '';
	}

	function disableAdvancedPrompt(): void {
		setCollaborativeField('advancedPromptEnabled', 'false');
		setCollaborativeField('advancedPromptOverride', '');
		spendApproved = false;
		spendApprovalFingerprint = '';
	}

	function setSpendApproval(checked: boolean): void {
		spendApproved = checked;
		spendApprovalFingerprint = checked ? generationFingerprint : '';
	}

	function setDraftField(
		field: 'settingStyle' | 'cameraDirection' | 'audioDirection' | 'negativeConstraints',
		value: string
	): void {
		draft[field] = value;
	}

	function acknowledgeConflicts(): void {
		collaboration?.acknowledgeConflicts();
		collaborationState = collaboration?.state ?? collaborationState;
	}

	async function retryCollaboration(): Promise<void> {
		if (!collaboration) return;
		await collaboration.open();
	}

	async function restoreLatestGeneration(projectId: string): Promise<StudioGenerationJob | null> {
		const response = await fetch(`/api/generations?projectId=${encodeURIComponent(projectId)}`);
		const body = (await response.json()) as { data?: GenerationAvailability };
		if (
			!response.ok ||
			(body.data?.mode !== 'fixture' && body.data?.mode !== 'live') ||
			!Array.isArray(body.data.jobs)
		) {
			throw new Error('Durable generation recovery is unavailable.');
		}
		generationAvailability = body.data;
		generationMode = body.data.mode;
		if (
			body.data.mode === 'live' &&
			body.data.spendCeilingUsd !== undefined &&
			body.data.spendCeilingUsd > 0
		) {
			approvedMaxUsd = Math.min(approvedMaxUsd, body.data.spendCeilingUsd);
		}
		const restored = body.data.jobs[0] ?? null;
		job = restored;
		reviewState = restored?.reviewState ?? 'not_started';
		handoffState = restored?.handoffState ?? 'not_ready';
		return restored;
	}

	let sessionActive = false;

	async function openCollaboration(): Promise<void> {
		collaboration?.destroy();
		collaboration = new StudioCollaborationController({
			projectId: draft.id,
			initial: {
				projectKind: draft.projectKind,
				episodeId: draft.episodeId,
				episodeTitle: draft.episodeTitle,
				clipNumber: String(draft.clipNumber ?? 1),
				clipSequence: JSON.stringify(draft.clipSequence ?? []),
				projectName: draft.projectName,
				purpose: draft.purpose,
				brief: draft.brief,
				prompt: draft.prompt,
				durationSeconds: String(draft.durationSeconds),
				resolution: draft.resolution,
				aspectRatio: draft.aspectRatio,
				settingStyle: draft.settingStyle,
				cameraDirection: draft.cameraDirection,
				audioDirection: draft.audioDirection,
				storyboard: draft.timingBeats,
				negativeConstraints: draft.negativeConstraints,
				continuityNotes: draft.continuityNotes,
				advancedPromptEnabled: String(draft.advancedPromptEnabled === true),
				advancedPromptOverride: draft.advancedPromptOverride ?? '',
				references: draft.references
			},
			presence: { userId: 'local-operator', name: 'You', color: CONTENT_COLOR_SIGNAL }
		});
		collaboration.onStateChange((state) => {
			if (sessionActive) collaborationState = state;
		});
		collaboration.proposal.onChange((proposal) => {
			if (!sessionActive) return;
			if (proposal.projectKind === 'bumper' || proposal.projectKind === 'micro_drama') {
				draft.projectKind = proposal.projectKind;
			}
			const remoteDuration = Number(proposal.durationSeconds);
			if (
				Number.isSafeInteger(remoteDuration) &&
				remoteDuration >= MIN_STUDIO_DURATION_SECONDS &&
				remoteDuration <= MAX_STUDIO_DURATION_SECONDS
			) {
				draft.durationSeconds =
					proposal.projectKind === 'micro_drama' ? MAX_STUDIO_DURATION_SECONDS : remoteDuration;
				if (proposal.projectKind === 'bumper') lastBumperDuration = remoteDuration;
			}
			if (proposal.resolution === '1080p') draft.resolution = proposal.resolution;
			if (proposal.aspectRatio === '16:9') draft.aspectRatio = proposal.aspectRatio;
			if (proposal.episodeId !== draft.episodeId) draft.episodeId = proposal.episodeId;
			if (proposal.episodeTitle !== draft.episodeTitle) draft.episodeTitle = proposal.episodeTitle;
			const remoteClipNumber = Number(proposal.clipNumber);
			if (Number.isSafeInteger(remoteClipNumber) && remoteClipNumber > 0)
				draft.clipNumber = remoteClipNumber;
			try {
				const remoteSequence = JSON.parse(proposal.clipSequence) as StudioClipLink[];
				if (Array.isArray(remoteSequence) && remoteSequence.length > 0)
					draft.clipSequence = remoteSequence;
			} catch {
				// Keep the last valid episode graph while another collaborator is editing.
			}
			if (proposal.projectName !== draft.projectName) draft.projectName = proposal.projectName;
			if (proposal.purpose !== draft.purpose) draft.purpose = proposal.purpose;
			if (proposal.brief !== draft.brief) draft.brief = proposal.brief;
			if (proposal.prompt !== draft.prompt) draft.prompt = proposal.prompt;
			if (proposal.settingStyle !== draft.settingStyle) draft.settingStyle = proposal.settingStyle;
			if (proposal.cameraDirection !== draft.cameraDirection)
				draft.cameraDirection = proposal.cameraDirection;
			if (proposal.audioDirection !== draft.audioDirection)
				draft.audioDirection = proposal.audioDirection;
			if (proposal.storyboard !== draft.timingBeats) draft.timingBeats = proposal.storyboard;
			if (proposal.negativeConstraints !== draft.negativeConstraints)
				draft.negativeConstraints = proposal.negativeConstraints;
			if (proposal.continuityNotes !== draft.continuityNotes)
				draft.continuityNotes = proposal.continuityNotes;
			draft.advancedPromptEnabled = proposal.advancedPromptEnabled === 'true';
			if (proposal.advancedPromptOverride !== draft.advancedPromptOverride)
				draft.advancedPromptOverride = proposal.advancedPromptOverride;
			if (JSON.stringify(proposal.references) !== JSON.stringify(draft.references))
				draft.references = proposal.references;
			collaborationState = collaboration?.state ?? collaborationState;
		});
		await collaboration.open();
	}

	function activateDraft(nextDraft: StudioDraft): void {
		draft = normalizeDraft(nextDraft);
		section = 'brief';
		saveState = 'saved';
		hydrated = true;
		reviewState = 'not_started';
		handoffState = 'not_ready';
		job = null;
		recovery = { pending: 0, submissionUnknown: 0, acknowledged: 0, failed: 0 };
		spendApproved = false;
		spendApprovalFingerprint = '';
		if (draft.projectKind === 'bumper') lastBumperDuration = draft.durationSeconds;
		lastSavedFingerprint = editableFingerprint(draft);
		announcement = `Clip ${draft.clipNumber ?? 1} is ready for direction.`;
		void openCollaboration();
	}

	onMount(() => {
		sessionActive = true;
		void probeRuntime();
		const local = new ResilientStudioStore();
		store = local;
		void (async () => {
			try {
				const requestedProject = page.url.searchParams.get('project')?.trim() ?? '';
				const invite = page.url.searchParams.get('invite');
				if (invite) {
					const response = await fetch(
						`/api/projects/${encodeURIComponent(draft.id)}/share/accept`,
						{
							method: 'POST',
							headers: { 'content-type': 'application/json' },
							body: JSON.stringify({ token: invite })
						}
					);
					if (!response.ok) throw new Error('This collaboration invite is invalid or expired.');
					if (!embedded)
						void goto(resolve(`/?project=${encodeURIComponent(draft.id)}`), {
							state: {},
							replace: true,
							shallow: true
						});
				}
				const projectResponse = requestedProject
					? await fetch(`/api/projects?projectId=${encodeURIComponent(requestedProject)}`)
					: await fetch('/api/projects', { method: 'POST' });
				if (!projectResponse.ok) {
					const projectBody = (await projectResponse.json()) as { message?: string };
					throw new Error(projectBody.message ?? 'This workspace is unavailable.');
				}
				const projectBody = (await projectResponse.json()) as { projectId?: string };
				if (!projectBody.projectId) throw new Error('This workspace has no project identity.');
				if (!requestedProject) {
					draft.id = projectBody.projectId;
					draft.clipSequence = draft.clipSequence?.length
						? draft.clipSequence.map((clip, index) =>
								index === 0 ? { ...clip, id: projectBody.projectId! } : clip
							)
						: [
								{
									id: projectBody.projectId,
									clipNumber: draft.clipNumber ?? 1,
									title: draft.projectName
								}
							];
					if (!embedded)
						void goto(resolve(`/?project=${encodeURIComponent(projectBody.projectId)}`), {
							state: {},
							replace: true,
							shallow: true
						});
				}
				await local.open();
				persistenceMode = local.mode;
				const openJournal = async () => {
					recovery = await local.recoverInterrupted(draft.id);
					const restored = await local.loadDraft(draft.id);
					if (!sessionActive) return;
					if (restored) {
						draft = normalizeDraft(restored);
						announcement = 'Your last local draft was restored.';
					} else {
						draft = normalizeDraft(
							await local.saveDraft(
								JSON.parse(JSON.stringify(normalizeDraft(draft))) as StudioDraft,
								0
							)
						);
						announcement = 'A production brief is ready in your local journal.';
					}
				};
				try {
					await openJournal();
				} catch (browserJournalError) {
					if (local.mode !== 'browser-indexeddb') throw browserJournalError;
					console.warn('studio.browser-journal.failed', browserJournalError);
					await local.openHostFallback(browserJournalError);
					persistenceMode = local.mode;
					await openJournal();
				}
				if (draft.projectKind === 'bumper') lastBumperDuration = draft.durationSeconds;
				const restoredJob = await restoreLatestGeneration(draft.id);
				if (restoredJob) {
					const generationLabel = generationMode === 'fixture' ? 'fixture' : 'live generation';
					announcement = restoredJob.reviewState
						? `Restored ${restoredJob.status.replaceAll('_', ' ')} ${generationLabel} and its review state.`
						: `Restored ${restoredJob.status.replaceAll('_', ' ')} ${generationLabel}. Review and handoff remain not approved.`;
				} else if (generationMode === 'live' && generationAvailability?.realSpendLocked) {
					announcement =
						'Live generation is locked because server-side spend or generation services are not configured.';
				}
				lastSavedFingerprint = editableFingerprint(draft);
				saveState = 'saved';
				hydrated = true;
				await openCollaboration();
			} catch (error) {
				console.warn('studio.initialization.failed', error);
				persistenceMode = 'unavailable';
				saveState = 'error';
				announcement = 'Local recovery is unavailable. Generation stays locked.';
			}
		})();
		return () => {
			sessionActive = false;
			collaboration?.destroy();
			collaboration = null;
			local.close();
		};
	});

	$effect(() => {
		const fingerprint = editableFingerprint(draft);
		if (!hydrated || !store || fingerprint === lastSavedFingerprint) return;
		saveState = 'saving';
		const snapshot = JSON.parse(JSON.stringify(draft)) as StudioDraft;
		const expectedRevision = draft.revision;
		const timer = setTimeout(() => {
			void (async () => {
				try {
					const stored = await store!.saveDraft(snapshot, expectedRevision);
					draft.revision = stored.revision;
					draft.updatedAt = stored.updatedAt;
					lastSavedFingerprint = fingerprint;
					saveState = 'saved';
				} catch {
					saveState = 'error';
					announcement = 'This draft changed elsewhere. Reload before generating.';
				}
			})();
		}, 350);
		return () => clearTimeout(timer);
	});

	$effect(() => {
		if (
			spendApproved &&
			spendApprovalFingerprint &&
			spendApprovalFingerprint !== generationFingerprint
		) {
			spendApproved = false;
			spendApprovalFingerprint = '';
			announcement =
				'Prompt, output, generation mode, or spend maximum changed. Review and approve the exact request again.';
		}
	});

	function setReferenceClearance(referenceId: string, checked: boolean): void {
		draft.references = draft.references.map((reference) =>
			reference.id === referenceId
				? {
						...reference,
						rights: {
							...reference.rights,
							territory: checked ? 'worldwide' : 'restricted',
							trademarkCleared: checked,
							likenessCleared: checked,
							voiceCleared: checked,
							providerDisclosureAllowed: checked
						}
					}
				: reference
		);
		const updated = draft.references.find((reference) => reference.id === referenceId);
		if (updated) collaboration?.proposal.setReference(updated);
	}

	function setReferenceOwnership(
		referenceId: string,
		ownership: 'owned' | 'licensed' | 'pending'
	): void {
		draft.references = draft.references.map((reference) =>
			reference.id === referenceId
				? { ...reference, rights: { ...reference.rights, ownership } }
				: reference
		);
		const updated = draft.references.find((reference) => reference.id === referenceId);
		if (updated) collaboration?.proposal.setReference(updated);
		announcement = 'Reference rights basis updated. Review and approve the exact request again.';
	}

	function setReferenceUse(referenceId: string, use: StudioReferenceUse): void {
		draft.references = draft.references.map((reference) =>
			reference.id === referenceId ? { ...reference, use } : reference
		);
		const updated = draft.references.find((reference) => reference.id === referenceId);
		if (updated) collaboration?.proposal.setReference(updated);
		announcement = 'Reference purpose updated. Review and approve the exact request again.';
	}

	async function uploadReference(event: Event): Promise<void> {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		if (!file || uploadBusy) return;
		uploadBusy = true;
		try {
			const form = new FormData();
			form.set('file', file);
			const response = await fetch(`/api/projects/${encodeURIComponent(draft.id)}/references`, {
				method: 'POST',
				body: form
			});
			const body = (await response.json()) as {
				asset?: {
					assetId: string;
					sha256: string;
					byteLength: number;
					mediaType: 'image/png' | 'image/jpeg';
					width: number;
					height: number;
					previewUrl: string;
				};
				message?: string;
			};
			if (!response.ok || !body.asset) throw new Error(body.message ?? 'Image upload failed.');
			const safeName =
				file.name.replace(/[^\p{L}\p{N}._ -]/gu, '').slice(0, 120) || 'Reference image';
			const reference = {
				id: body.asset.assetId,
				assetId: body.asset.assetId,
				projectId: draft.id,
				kind: 'image' as const,
				use: referenceUse,
				name: safeName,
				sourceLabel: 'Uploaded to this project',
				mediaType: body.asset.mediaType,
				sha256: body.asset.sha256,
				byteLength: body.asset.byteLength,
				width: body.asset.width,
				height: body.asset.height,
				previewUrl: body.asset.previewUrl,
				rights: {
					ownership: 'pending' as const,
					territory: 'restricted' as const,
					trademarkCleared: false,
					likenessCleared: false,
					voiceCleared: false,
					providerDisclosureAllowed: false
				}
			};
			draft.references = [
				...draft.references.filter((item) => item.id !== reference.id),
				reference
			];
			collaboration?.proposal.setReference(reference);
			announcement = `${safeName} uploaded. Confirm its rights before generation.`;
		} catch (error) {
			announcement = error instanceof Error ? error.message : 'Image upload failed.';
		} finally {
			uploadBusy = false;
			input.value = '';
		}
	}

	function removeReference(referenceId: string): void {
		draft.references = draft.references.filter((reference) => reference.id !== referenceId);
		collaboration?.proposal.removeReference(referenceId);
		announcement = 'Reference removed from this creative draft.';
	}

	function addReferenceSlot(): void {
		const reference = {
			id: `ref-${Date.now()}`,
			kind: 'image' as const,
			use: 'other' as const,
			name: 'New reference',
			sourceLabel: 'Add source and rights record',
			rights: {
				ownership: 'pending' as const,
				territory: 'restricted' as const,
				trademarkCleared: false,
				likenessCleared: false,
				voiceCleared: false,
				providerDisclosureAllowed: false
			}
		};
		draft.references = [...draft.references, reference];
		collaboration?.proposal.setReference(reference);
		section = 'references';
	}

	async function shareWorkspace(): Promise<void> {
		if (shareBusy) return;
		if (!collaborationReadyToShare) {
			shareMessage = 'Connect shared editing before inviting collaborators.';
			announcement = shareMessage;
			return;
		}
		shareBusy = true;
		shareMessage = '';
		try {
			const response = await fetch(`/api/projects/${encodeURIComponent(draft.id)}/share`, {
				method: 'POST'
			});
			const body = (await response.json()) as {
				url?: string;
				localOnly?: boolean;
				message?: string;
			};
			if (!response.ok || !body.url)
				throw new Error(body.message ?? 'A share link could not be created.');
			await navigator.clipboard.writeText(body.url);
			shareMessage = body.localOnly
				? 'Connected-sidecar link copied · collaborators must be able to reach this sidecar'
				: 'Private editor invite copied · valid for 24 hours';
			announcement = shareMessage;
		} catch (error) {
			shareMessage = error instanceof Error ? error.message : 'A share link could not be created.';
		} finally {
			shareBusy = false;
		}
	}

	async function addNextClip(): Promise<void> {
		if (!store || busy || draft.projectKind !== 'micro_drama') return;
		busy = true;
		try {
			const episodeId = (draft.episodeId || `micro-${Date.now()}`).slice(0, 48).replace(/-+$/u, '');
			const nextNumber = Math.max(draft.clipNumber ?? 1, draft.clipSequence?.length ?? 1) + 1;
			const linkResponse = await fetch(
				`/api/projects/${encodeURIComponent(draft.id)}/linked-clips`,
				{
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ episodeId, clipNumber: nextNumber })
				}
			);
			const linkBody = (await linkResponse.json()) as { projectId?: string; message?: string };
			if (!linkResponse.ok)
				throw new Error(linkBody.message ?? 'The shared clip could not be added.');
			if (!linkBody.projectId) throw new Error('The shared clip has no project identity.');
			const nextId = linkBody.projectId;
			const sequence = [
				...(draft.clipSequence ?? [
					{ id: draft.id, clipNumber: draft.clipNumber ?? 1, title: draft.projectName }
				]),
				{ id: nextId, clipNumber: nextNumber, title: `Clip ${nextNumber}` }
			];
			draft.clipSequence = sequence;
			draft.episodeId = episodeId;
			collaboration?.proposal.set('episodeId', episodeId);
			collaboration?.proposal.set('clipSequence', JSON.stringify(sequence));
			hydrated = false;
			await store.saveDraft(JSON.parse(JSON.stringify(draft)) as StudioDraft, draft.revision);
			const now = new Date().toISOString();
			const nextDraft: StudioDraft = {
				...draft,
				id: nextId,
				revision: 0,
				clipNumber: nextNumber,
				clipSequence: sequence,
				projectName: `${draft.episodeTitle || 'Micro-drama'} · Clip ${nextNumber}`,
				purpose: `Continue ${draft.episodeTitle || 'the micro-drama'} in clip ${nextNumber}.`,
				prompt:
					'Continue from the prior end state with one visible dramatic change and a clear new end state.',
				timingBeats:
					'0–8s establish the carried end state · 8–20s one dramatic change · 20–27s consequence · 27–30s clean end state for the next clip',
				advancedPromptEnabled: false,
				advancedPromptOverride: '',
				durationSeconds: 30,
				createdAt: now,
				updatedAt: now
			};
			await store.saveDraft(JSON.parse(JSON.stringify(nextDraft)) as StudioDraft, 0);
			activateDraft(nextDraft);
			if (!embedded) await goto(resolve(`/?project=${encodeURIComponent(nextId)}` as '/'));
			busy = false;
		} catch (error) {
			hydrated = true;
			announcement = error instanceof Error ? error.message : 'The next clip could not be created.';
			busy = false;
		}
	}

	async function submitGeneration(simulateUnknown = false): Promise<void> {
		if (
			!store ||
			!briefReady ||
			!spendApproved ||
			busy ||
			generationMode === 'loading' ||
			!generationReady
		)
			return;
		if (spendApprovalFingerprint !== generationFingerprint) {
			spendApproved = false;
			spendApprovalFingerprint = '';
			announcement = 'The exact request changed. Review and approve it again before generation.';
			return;
		}
		const mode = generationMode;
		busy = true;
		reviewState = 'not_started';
		handoffState = 'not_ready';
		let outboxId: string | null = null;
		try {
			const submission = await buildGenerationSubmission({
				mode,
				draft,
				referencesRightsComplete: rightsReady,
				approvedMaxUsd,
				simulateUnknown: mode === 'fixture' && simulateUnknown
			});
			const outbox = await store.enqueue({
				idempotencyKey: `generation:${mode}:${draft.id}:r${draft.revision}:${mode === 'fixture' && simulateUnknown ? 'unknown' : approvedMaxUsd}`,
				projectId: draft.id,
				kind: 'generation.submit',
				payload: {
					revision: draft.revision,
					mode,
					...(mode === 'fixture' ? { simulateUnknown } : { approvedMaxUsd })
				}
			});
			outboxId = outbox.id;
			const claimed = await store.claimNext(draft.id);
			if (!hasDurableOutboxClaim(outbox, claimed)) {
				await restoreLatestGeneration(draft.id);
				recovery = await store.recoverInterrupted(draft.id);
				announcement =
					outbox.state === 'submission_unknown'
						? 'The original submission is still uncertain. No second request was sent.'
						: 'The durable submission already exists. No duplicate request was sent.';
				return;
			}
			announcement =
				mode === 'fixture' && simulateUnknown
					? 'Submitting once and simulating a lost response.'
					: mode === 'fixture'
						? 'Submitting one zero-cost fixture generation.'
						: `Submitting one live generation with a ${approvedSpendLabel} maximum.`;
			const response = await fetch('/api/generations', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(submission)
			});
			const body = (await response.json()) as {
				data?: { job?: StudioGenerationJob };
				message?: string;
				error?: { message?: string };
			};
			if (!response.ok || !body.data?.job)
				throw new Error(errorMessage(body, 'The Studio could not complete that action.'));
			job = body.data.job;
			if (job.status === 'submission_unknown') {
				await store.markSubmissionUnknown(
					outbox.id,
					mode === 'fixture'
						? 'Fixture response intentionally unobserved.'
						: 'Live provider submission response is unknown.'
				);
				announcement = 'Response unknown. No automatic retry will occur.';
			} else {
				await store.acknowledge(outbox.id, job.id);
				announcement = `${mode === 'fixture' ? 'Fixture' : 'Live generation'} admitted. Check progress when you are ready.`;
			}
			recovery = await store.recoverInterrupted(draft.id);
		} catch (error) {
			if (outboxId) {
				await store.markFailed(
					outboxId,
					error instanceof Error ? error.message : 'generation_failed'
				);
			}
			announcement = error instanceof Error ? error.message : 'Generation submission failed.';
		} finally {
			busy = false;
		}
	}

	async function checkProgress(): Promise<void> {
		if (!job || busy) return;
		busy = true;
		try {
			let settled = false;
			const processing = fetch(`/api/generations/${job.id}`);
			void processing.then(
				() => {
					settled = true;
				},
				() => {
					settled = true;
				}
			);
			while (isFixtureMode && !settled) {
				await new Promise((resolveDelay) => setTimeout(resolveDelay, 400));
				if (settled) break;
				const progressResponse = await fetch(
					`/api/generations?projectId=${encodeURIComponent(draft.id)}`
				);
				const progressBody = (await progressResponse.json()) as {
					data?: { jobs?: StudioGenerationJob[] };
				};
				const activeJob = progressBody.data?.jobs?.find((candidate) => candidate.id === job?.id);
				if (progressResponse.ok && activeJob) job = activeJob;
			}
			const response = await processing;
			const body = (await response.json()) as { data?: { job?: StudioGenerationJob } };
			if (!response.ok || !body.data?.job) throw new Error('Generation status could not be read.');
			job = body.data.job;
			announcement =
				job.status === 'ready_for_review'
					? 'Candidate secured locally and ready for review.'
					: `Generation advanced to ${job.status.replaceAll('_', ' ')}.`;
		} catch (error) {
			announcement = error instanceof Error ? error.message : 'Status check failed.';
		} finally {
			busy = false;
		}
	}

	async function cancelJob(): Promise<void> {
		if (!job || !canCancel || busy) return;
		busy = true;
		try {
			const response = await fetch(`/api/generations/${job.id}`, { method: 'DELETE' });
			const body = (await response.json()) as { data?: { job?: StudioGenerationJob } };
			if (!response.ok || !body.data?.job)
				throw new Error('This generation can no longer be cancelled.');
			job = body.data.job;
			announcement = 'Queued generation cancelled.';
		} catch (error) {
			announcement = error instanceof Error ? error.message : 'Cancellation failed.';
		} finally {
			busy = false;
		}
	}

	async function reconcileUnknown(): Promise<void> {
		if (!job || !showRecovery || busy || !isFixtureMode) return;
		busy = true;
		try {
			const response = await fetch('/api/generations/recovery', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ jobId: job.id, observation: 'accepted' })
			});
			const body = (await response.json()) as { data?: { job?: StudioGenerationJob } };
			if (!response.ok || !body.data?.job)
				throw new Error('Recovery did not find the original job.');
			job = body.data.job;
			announcement = 'The original fixture was linked. No second submission was made.';
		} catch (error) {
			announcement = error instanceof Error ? error.message : 'Recovery failed.';
		} finally {
			busy = false;
		}
	}

	async function decideCandidate(decision: 'approve' | 'reject'): Promise<void> {
		if (!store || !allQcChecksPassed || !job || busy) return;
		busy = true;
		const outputSha256 = job.deliveryArtifact?.sha256;
		if (!outputSha256) {
			busy = false;
			announcement = 'Measured delivery evidence is required before review.';
			return;
		}
		const outbox = await store.enqueue({
			idempotencyKey: `review:${job.id}:${decision}`,
			projectId: draft.id,
			kind: decision === 'approve' ? 'candidate.approve' : 'candidate.reject',
			payload: { jobId: job.id, outputSha256 }
		});
		const claimed = await store.claimNext(draft.id);
		if (!hasDurableOutboxClaim(outbox, claimed)) {
			recovery = await store.recoverInterrupted(draft.id);
			announcement = 'The durable submission already exists. No duplicate request was sent.';
			busy = false;
			return;
		}
		try {
			const response = await fetch('/api/approvals', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					jobId: job.id,
					choice: {
						requestId: `approval:${outputSha256}`,
						kind: 'option',
						selection: [decision]
					}
				})
			});
			if (!response.ok)
				throw new Error(
					errorMessage(await response.json(), 'The Studio could not complete that action.')
				);
			await store.acknowledge(outbox.id);
			reviewState = decision === 'approve' ? 'approved' : 'rejected';
			handoffState = decision === 'approve' ? 'ready' : 'not_ready';
			announcement =
				decision === 'approve'
					? 'Exact candidate output approved. RIC handoff is now available.'
					: 'Candidate rejected. The brief remains editable.';
		} catch (error) {
			await store.markFailed(outbox.id, error instanceof Error ? error.message : 'review_failed');
			announcement = error instanceof Error ? error.message : 'Review could not be recorded.';
		} finally {
			busy = false;
		}
	}

	async function handoffToRic(): Promise<void> {
		if (!store || !job || reviewState !== 'approved' || busy) return;
		busy = true;
		handoffState = 'sending';
		const outputSha256 = job.deliveryArtifact?.sha256;
		if (!outputSha256) {
			busy = false;
			handoffState = 'error';
			announcement = 'Measured delivery evidence is required before handoff.';
			return;
		}
		const outbox = await store.enqueue({
			idempotencyKey: `ric:${job.id}:${outputSha256}`,
			projectId: draft.id,
			kind: 'ric.handoff',
			payload: { jobId: job.id, outputSha256 }
		});
		const claimed = await store.claimNext(draft.id);
		if (!hasDurableOutboxClaim(outbox, claimed)) {
			recovery = await store.recoverInterrupted(draft.id);
			announcement = 'The durable submission already exists. No duplicate request was sent.';
			handoffState = 'ready';
			busy = false;
			return;
		}
		try {
			const response = await fetch('/api/register', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ jobId: job.id })
			});
			if (!response.ok)
				throw new Error(
					errorMessage(await response.json(), 'The Studio could not complete that action.')
				);
			await store.acknowledge(outbox.id);
			handoffState = 'visible';
			announcement =
				'Approved master is visible on the local RIC projection and bridged to Show Compiler bumpers.';
			onBumperRegistered?.({
				jobId: job.id,
				title: draft.projectName || draft.id,
				sha256: outputSha256
			});
		} catch (error) {
			await store.markFailed(outbox.id, error instanceof Error ? error.message : 'handoff_failed');
			handoffState = 'error';
			announcement = error instanceof Error ? error.message : 'RIC handoff failed.';
		} finally {
			busy = false;
		}
	}
</script>

<svelte:head>
	{#if !embedded}
		<title>Production Control · Showrunner Media Studio</title>
	{/if}
</svelte:head>

{#if minimalInterface}
	<div class="focus-shell" class:embedded>
		<StudioShellHeader
			{embedded}
			projectName={draft.projectName}
			projectKind={draft.projectKind}
			{saveState}
			{shareBusy}
			collaborationStatus={collaborationState.status}
			collaboratorCount={collaborationState.collaboratorCount}
			{collaborationReadyToShare}
			{collaborationActionLabel}
			{shareWorkspace}
			{retryCollaboration}
			openConsole={() => (minimalInterface = false)}
			{studioEnv}
			{deploymentEnv}
			{authenticated}
			{userEmail}
			onSwitch={() => (switcherOpen = true)}
		/>

		<svelte:element
			this={embedded ? 'section' : 'main'}
			class="focus-main"
			aria-label="Clip studio"
		>
			{#if shareMessage}<p class="share-message" aria-live="polite">{shareMessage}</p>{/if}

			<StudioFocusIntro projectKind={draft.projectKind} {hydrated} {setProjectKind} />

			{#if draft.projectKind === 'micro_drama'}
				<StudioEpisodeBar
					episodeTitle={draft.episodeTitle ?? ''}
					clips={draft.clipSequence ?? []}
					currentId={draft.id}
					{busy}
					{hydrated}
					setEpisodeTitle={(value) => setCollaborativeField('episodeTitle', value)}
					{addNextClip}
				/>
			{/if}

			<section class="creative-card">
				<StudioFocusPreview
					{candidateReady}
					qcPassed={allQcChecksPassed}
					hasDelivery={Boolean(job?.deliveryArtifact)}
					mediaUrl={job?.deliveryArtifact?.mediaUrl}
					projectKind={draft.projectKind}
					clipNumber={draft.clipNumber}
					durationSeconds={draft.durationSeconds}
					prompt={draft.prompt}
					completionPercent={promptComposition.analysis.completionPercent}
					setPrompt={(value) => setCollaborativeField('prompt', value)}
				/>

				<StudioReferenceTray
					references={draft.references}
					bind:referenceUse
					{uploadBusy}
					{uploadReference}
					{setReferenceUse}
					{setReferenceOwnership}
					{setReferenceClearance}
					{removeReference}
				/>

				<StudioDirectionDrawer
					{draft}
					prompt={promptComposition.prompt}
					{promptWordCount}
					{setCollaborativeField}
					{setDuration}
					{applyThirtySecondScaffold}
					{enableAdvancedPrompt}
					{disableAdvancedPrompt}
				/>

				<details class="focus-finishing-drawer">
					<summary>
						<span>Overlays &amp; delivery finishing</span>
						<span class="focus-drawer-meta">
							Optional · {draft.finishing?.overlays.length ?? 0}
							{(draft.finishing?.overlays.length ?? 0) === 1 ? ' layer' : ' layers'}
						</span>
					</summary>
					<div class="focus-finishing-body">
						<FinishingWorkspace
							profile={draft.finishing ?? createDefaultFinishingProfile()}
							durationSeconds={draft.durationSeconds}
							logoAssets={draft.references
								.filter(
									(reference) =>
										reference.kind === 'image' && reference.use === 'logo' && reference.assetId
								)
								.map((reference) => ({
									assetId: reference.assetId!,
									name: reference.name,
									previewUrl: reference.previewUrl
								}))}
							onchange={setFinishingProfile}
						/>
					</div>
				</details>

				{#if promptComposition.analysis.issues.length > 0}
					<div class="focus-issues" role="alert" aria-label="Prompt directions to correct">
						{#each promptComposition.analysis.issues as issue (`${issue.code}-${issue.stageIndex ?? 'all'}-${issue.message}`)}<span
								>{issue.message}</span
							>{/each}
					</div>
				{/if}
				{#if collaborationState.conflicts.length > 0}
					<div class="focus-issues" role="alert">
						<span
							>Shared edits merged in {collaborationState.conflicts.join(', ')}. Please review them.</span
						><button type="button" onclick={acknowledgeConflicts}>Reviewed</button>
					</div>
				{/if}

				<StudioCreatePanel
					{briefReady}
					{isFixtureMode}
					{approvedSpendLabel}
					bind:approvedMaxUsd
					liveSpendUnlocked={generationMode === 'live' && !generationAvailability?.realSpendLocked}
					spendCeilingUsd={generationAvailability?.spendCeilingUsd}
					{spendApproved}
					{generationReady}
					promptReady={promptComposition.analysis.ready}
					{busy}
					{saveState}
					realSpendLocked={generationAvailability?.realSpendLocked}
					{setSpendApproval}
					submitGeneration={() => submitGeneration(false)}
				/>

				{#if job}
					<StudioGenerationProgress
						jobStatus={job.status}
						activeProgress={hasActiveGenerationProgress(job)}
						progressValue={job.progress ?? 0}
						progressCopy={generationProgressCopy(job)}
						{showRecovery}
						{isFixtureMode}
						{canCancel}
						{busy}
						{reconcileUnknown}
						{checkProgress}
						{cancelJob}
					/>
				{/if}
			</section>

			{#if candidateReady}
				<StudioReviewFlow
					qcPassed={allQcChecksPassed}
					{qcChecks}
					{busy}
					{reviewState}
					{handoffState}
					{decideCandidate}
					{handoffToRic}
				/>
			{/if}

			<StudioSystemStatus
				{persistenceMode}
				recoverySubmissionUnknown={recovery.submissionUnknown}
				{generationMode}
				openConsole={() => (minimalInterface = false)}
			/>

			{#if !embedded}
				<footer>
					<span
						><i class:offline={runtimeStatus === 'unavailable'}></i>
						{runtimeStatus === 'online'
							? 'Runtime checked'
							: runtimeStatus === 'checking'
								? 'Checking runtime'
								: 'Runtime status unavailable'}</span
					>
					<span>{runtimeOrigin}</span>
				</footer>
			{/if}
			<p class="sr-only" aria-live="polite">{announcement}</p>
		</svelte:element>
	</div>
{:else}
	<div class="studio-shell" class:embedded>
		<StudioConsoleTopbar
			{embedded}
			projectName={draft.projectName}
			projectKind={draft.projectKind}
			{saveState}
			{persistenceMode}
			openFocus={() => (minimalInterface = true)}
			{studioEnv}
			{deploymentEnv}
			{authenticated}
			{userEmail}
			onSwitchEnvironment={() => (switcherOpen = true)}
		/>

		<svelte:element this={embedded ? 'section' : 'main'} class="console-main" aria-label="Clip studio">
			<StudioCollaborationBar
				status={collaborationState.status}
				detail={collaborationState.detail}
				{retryCollaboration}
			/>

			<StudioPageIntro {generationMode} projectKind={draft.projectKind} />

			<div
				class="workspace-grid"
				class:direction-mode={section === 'direction' || section === 'finishing'}
			>
				<section class="panel brief-panel" aria-labelledby="brief-heading">
					<div class="panel-heading">
						<div>
							<span class="step-number">01</span>
							<h2 id="brief-heading">Creative brief</h2>
						</div>
						<span class:ready={briefReady} class="readiness"
							>{briefReady ? 'Ready' : 'Incomplete'}</span
						>
					</div>

					<StudioBriefTabs
						bind:section
						referenceCount={draft.references.length}
						overlayCount={draft.finishing?.overlays.length ?? 0}
					/>

					{#if section === 'brief'}
						<StudioBriefTab
							bind:projectName={draft.projectName}
							bind:purpose={draft.purpose}
							bind:brief={draft.brief}
						/>
					{:else if section === 'direction'}
						<StudioDirectionEditor
							{draft}
							prompt={promptComposition.prompt}
							{promptWordCount}
							analysis={promptComposition.analysis}
							conflicts={collaborationState.conflicts}
							{setCollaborativeField}
							{setDraftField}
							{applyThirtySecondScaffold}
							{enableAdvancedPrompt}
							{disableAdvancedPrompt}
							{acknowledgeConflicts}
						/>
					{:else if section === 'references'}
						<StudioRightsTab
							references={draft.references}
							{setReferenceOwnership}
							{setReferenceClearance}
							{addReferenceSlot}
						/>
					{:else}
						<FinishingWorkspace
							profile={draft.finishing ?? createDefaultFinishingProfile()}
							durationSeconds={draft.durationSeconds}
							logoAssets={draft.references
								.filter(
									(reference) =>
										reference.kind === 'image' && reference.use === 'logo' && reference.assetId
								)
								.map((reference) => ({
									assetId: reference.assetId!,
									name: reference.name,
									previewUrl: reference.previewUrl
								}))}
							onchange={setFinishingProfile}
						/>
					{/if}
				</section>

				<StudioStagePanel
					jobStatus={job?.status ?? null}
					{generationMode}
					{candidateReady}
					qcPassed={allQcChecksPassed}
					hasDelivery={Boolean(job?.deliveryArtifact)}
					mediaUrl={job?.deliveryArtifact?.mediaUrl}
					byteLength={job?.deliveryArtifact?.byteLength}
					resolution={draft.resolution}
					aspectRatio={draft.aspectRatio}
					durationSeconds={draft.durationSeconds}
					stages={promptStages}
					{setCollaborativeField}
					{setDuration}
				/>

				<StudioLaunchPanel
					{job}
					{generationMode}
					realSpendLocked={generationAvailability?.realSpendLocked}
					spendCeilingUsd={generationAvailability?.spendCeilingUsd}
					{isFixtureMode}
					{approvedSpendLabel}
					promptReady={promptComposition.analysis.ready}
					prompt={promptComposition.prompt}
					durationSeconds={draft.durationSeconds}
					{generationReady}
					{briefReady}
					{spendApproved}
					{busy}
					{saveState}
					activeProgress={job ? hasActiveGenerationProgress(job) : false}
					progressCopy={job ? generationProgressCopy(job) : ''}
					{showRecovery}
					{canCancel}
					recoveryUnknown={recovery.submissionUnknown}
					bind:approvedMaxUsd
					{setSpendApproval}
					{submitGeneration}
					{checkProgress}
					{cancelJob}
					{reconcileUnknown}
					openDirection={() => (section = 'direction')}
				/>
			</div>

			<StudioReviewGrid
				qcPassed={allQcChecksPassed}
				{qcChecks}
				{reviewState}
				{handoffState}
				{busy}
				{decideCandidate}
				{handoffToRic}
			/>

			{#if !embedded}
				<StudioConsoleFooter
					{generationMode}
					realSpendLocked={generationAvailability?.realSpendLocked}
					{approvedSpendLabel}
					{persistenceMode}
					{runtimeStatus}
					{runtimeOrigin}
				/>
			{/if}
		</svelte:element>

		<div class="sr-only" aria-live="polite">{announcement}</div>
	</div>
{/if}

{#if studioEnv !== 'local'}
	<EnvironmentSwitcher
		open={switcherOpen}
		current={studioEnv === 'prod' ? 'prod' : 'dev'}
		{deploymentEnv}
		{authenticated}
		onClose={() => (switcherOpen = false)}
	/>
{/if}

<style>
	:global(body) {
		background: var(--color-surface-bg);
	}
	.studio-shell {
		min-height: 100vh;
		color: var(--color-text-primary);
		background:
			radial-gradient(circle at 72% 0%, rgba(119, 68, 255, 0.13), transparent 30rem),
			var(--color-surface-bg);
		font-family: Inter, ui-sans-serif, system-ui, sans-serif;
	}
	.studio-shell.embedded {
		min-height: auto;
		background: transparent;
	}
	.console-main {
		width: min(100% - 2rem, 1560px);
		margin: 0 auto;
		padding: 1.7rem 0 2.5rem;
	}
	.workspace-grid {
		display: grid;
		grid-template-columns: minmax(250px, 0.9fr) minmax(460px, 1.5fr) minmax(260px, 0.9fr);
		gap: 0.8rem;
		align-items: stretch;
	}
	.workspace-grid.direction-mode {
		grid-template-columns: minmax(420px, 1.3fr) minmax(360px, 1.05fr) minmax(250px, 0.75fr);
	}
	.panel {
		min-width: 0;
		border: 1px solid var(--color-surface-overlay);
		border-radius: 0.8rem;
		background: linear-gradient(155deg, rgba(23, 22, 27, 0.98), rgba(14, 14, 17, 0.98));
		box-shadow: inset 0 1px rgba(255, 255, 255, 0.025);
	}
	.brief-panel {
		min-height: 610px;
		padding: 1.05rem;
	}
	.panel-heading {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.7rem;
		margin-bottom: 1rem;
	}
	.panel-heading > div {
		display: flex;
		align-items: center;
		gap: 0.62rem;
	}
	h2 {
		font-size: 0.88rem;
		margin: 0;
		letter-spacing: 0.01em;
	}
	.step-number {
		display: grid;
		place-items: center;
		width: 1.6rem;
		height: 1.6rem;
		border-radius: 0.45rem;
		color: var(--color-accent-signal);
		background: rgba(201, 255, 74, 0.08);
		border: 1px solid rgba(201, 255, 74, 0.16);
		font-size: 0.59rem;
		font-weight: 900;
	}
	.readiness {
		color: var(--color-text-muted);
		font-size: 0.62rem;
		font-weight: 800;
		text-transform: uppercase;
		letter-spacing: 0.1em;
	}
	.readiness.ready {
		color: var(--color-status-ok);
	}
	.studio-shell :global(.launch-button),
	.focus-shell :global(.launch-button) {
		width: 100%;
		background: var(--color-accent-signal);
		color: var(--color-text-inverse);
		font-weight: 900;
		border-radius: 0.55rem;
		box-shadow: 0 0.6rem 2rem rgba(201, 255, 74, 0.12);
	}
	footer {
		display: flex;
		justify-content: space-between;
		align-items: center;
		color: var(--color-text-faint);
		font-size: 0.6rem;
		padding: 1.2rem 0.2rem 0;
	}
	footer i.offline {
		background: var(--color-status-warn);
	}
	footer i {
		display: inline-block;
		width: 0.4rem;
		height: 0.4rem;
		background: var(--color-status-ok);
		border-radius: 50%;
		margin-right: 0.35rem;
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
	@media (max-width: 1200px) {
		.workspace-grid {
			grid-template-columns: minmax(250px, 0.85fr) minmax(440px, 1.4fr);
		}
		.workspace-grid.direction-mode {
			grid-template-columns: minmax(360px, 1fr) minmax(380px, 1fr);
		}
	}
	@media (max-width: 780px) {
		.console-main {
			width: min(100% - 1rem, 1560px);
			padding-top: 1rem;
		}
		.workspace-grid,
		.workspace-grid.direction-mode {
			grid-template-columns: 1fr;
		}
		.brief-panel {
			min-height: auto;
		}
		footer {
			flex-direction: column;
			align-items: flex-start;
			gap: 0.4rem;
		}
	}
	.focus-shell {
		min-height: 100vh;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		font-family: Inter, ui-sans-serif, system-ui, sans-serif;
	}
	.focus-shell.embedded {
		min-height: auto;
		background: transparent;
	}
	.focus-main {
		width: min(100% - 2rem, 880px);
		margin: 0 auto;
		padding: 1.25rem 0 3rem;
	}
	.focus-finishing-drawer {
		margin-top: 0.85rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-xl);
		background: var(--color-surface-card);
		overflow: hidden;
	}
	.focus-finishing-drawer > summary {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: 0.75rem 1rem;
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		color: var(--color-text-primary);
		cursor: pointer;
	}
	.focus-drawer-meta {
		color: var(--color-text-muted);
		font-weight: var(--weight-medium);
	}
	.focus-finishing-body {
		padding: 0 0.75rem 0.75rem;
	}
	.share-message {
		margin: 0 0 0.7rem;
		color: var(--color-text-muted);
		font-size: 0.875rem;
	}
	.creative-card {
		border: 1px solid var(--color-border-strong);
		border-radius: 18px;
		background: var(--color-surface-inset);
		box-shadow: 0 18px 70px rgba(0, 0, 0, 0.28);
		padding: clamp(1rem, 3vw, 1.5rem);
	}
	.focus-issues {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		margin-top: 0.8rem;
		padding: 0.8rem;
		border: 1px solid rgba(255, 114, 132, 0.55);
		border-radius: 10px;
		background: rgba(255, 86, 108, 0.08);
		color: var(--color-status-danger);
		font-size: 0.875rem;
		line-height: 1.45;
	}
	.focus-main > footer {
		color: var(--color-text-muted);
		font-size: 0.875rem;
	}
	@media (max-width: 680px) {
		.focus-main {
			width: min(100% - 1rem, 880px);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.focus-shell :global(*) {
			scroll-behavior: auto !important;
			transition: none !important;
			animation: none !important;
		}
	}
</style>
