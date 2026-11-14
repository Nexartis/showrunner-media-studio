<script lang="ts">
	import { onMount } from 'svelte';
	import { replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';

	import { page } from '$app/state';

	import { Badge, Button } from '$lib/components/ui';
	import { CONTENT_COLOR_SIGNAL } from '$lib/studio/content-colors';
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
	import GenerationStatus from './GenerationStatus.svelte';
	import FinishingWorkspace from './FinishingWorkspace.svelte';
	import CompilationWorkspace from './CompilationWorkspace.svelte';
	import StudioBriefTab from './studio-workspace/studio-brief-tab.svelte';
	import StudioBriefTabs from './studio-workspace/studio-brief-tabs.svelte';
	import StudioCollaborationBar from './studio-workspace/studio-collaboration-bar.svelte';
	import StudioConsoleFooter from './studio-workspace/studio-console-footer.svelte';
	import StudioConsoleTopbar from './studio-workspace/studio-console-topbar.svelte';
	import StudioCreatePanel from './studio-workspace/studio-create-panel.svelte';
	import StudioEpisodeBar from './studio-workspace/studio-episode-bar.svelte';
	import StudioFocusIntro from './studio-workspace/studio-focus-intro.svelte';
	import StudioFocusPreview from './studio-workspace/studio-focus-preview.svelte';
	import StudioGenerationProgress from './studio-workspace/studio-generation-progress.svelte';
	import StudioPageIntro from './studio-workspace/studio-page-intro.svelte';
	import StudioReferenceTray from './studio-workspace/studio-reference-tray.svelte';
	import StudioReviewFlow from './studio-workspace/studio-review-flow.svelte';
	import StudioReviewGrid from './studio-workspace/studio-review-grid.svelte';
	import StudioRightsTab from './studio-workspace/studio-rights-tab.svelte';
	import StudioShellHeader from './studio-workspace/studio-shell-header.svelte';
	import StudioStagePanel from './studio-workspace/studio-stage-panel.svelte';
	import StudioSystemStatus from './studio-workspace/studio-system-status.svelte';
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

	type Section = 'brief' | 'direction' | 'references' | 'finishing' | 'compilation';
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
	}

	let { embedded = false }: Props = $props();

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
	const qcPassed = $derived(candidateReady && rightsReady);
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

	function errorMessage(value: unknown): string {
		if (!value || typeof value !== 'object') return 'The Studio could not complete that action.';
		const candidate = value as {
			message?: string;
			error?: { message?: string };
			error_class?: string;
		};
		return (
			candidate.error?.message ?? candidate.message ?? candidate.error_class ?? 'Action failed.'
		);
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

	onMount(() => {
		let active = true;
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
					replaceState(resolve(`/?project=${encodeURIComponent(draft.id)}`), {});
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
					replaceState(resolve(`/?project=${encodeURIComponent(projectBody.projectId)}`), {});
				}
				await local.open();
				persistenceMode = local.mode;
				const openJournal = async () => {
					recovery = await local.recoverInterrupted(draft.id);
					const restored = await local.loadDraft(draft.id);
					if (!active) return;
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
					if (active) collaborationState = state;
				});
				collaboration.proposal.onChange((proposal) => {
					if (!active) return;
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
					if (proposal.episodeTitle !== draft.episodeTitle)
						draft.episodeTitle = proposal.episodeTitle;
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
					if (proposal.settingStyle !== draft.settingStyle)
						draft.settingStyle = proposal.settingStyle;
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
			} catch (error) {
				console.warn('studio.initialization.failed', error);
				persistenceMode = 'unavailable';
				saveState = 'error';
				announcement = 'Local recovery is unavailable. Generation stays locked.';
			}
		})();
		return () => {
			active = false;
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
			location.assign(`/?project=${encodeURIComponent(nextId)}`);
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
			if (!response.ok || !body.data?.job) throw new Error(errorMessage(body));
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
		if (!store || !qcPassed || !job || busy) return;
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
			if (!response.ok) throw new Error(errorMessage(await response.json()));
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
			if (!response.ok) throw new Error(errorMessage(await response.json()));
			await store.acknowledge(outbox.id);
			handoffState = 'visible';
			announcement =
				'Approved master is visible on the local RIC projection. It is not scheduled or aired.';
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

				<details class="direction-drawer">
					<summary
						><span
							><strong>Direct the details</strong><small
								>Camera, sound, timing, continuity, and exact prompt</small
							></span
						><span>Optional</span></summary
					>
					<div class="drawer-fields">
						<label
							>Project name<input
								value={draft.projectName}
								oninput={(event) => setCollaborativeField('projectName', event.currentTarget.value)}
							/></label
						>
						<label
							>Purpose<textarea
								rows="2"
								value={draft.purpose}
								oninput={(event) => setCollaborativeField('purpose', event.currentTarget.value)}
							></textarea></label
						>
						<label
							>Creative brief<textarea
								rows="3"
								value={draft.brief}
								oninput={(event) => setCollaborativeField('brief', event.currentTarget.value)}
							></textarea></label
						>
						{#if draft.projectKind === 'micro_drama'}
							<label
								>Episode continuity<textarea
									rows="4"
									value={draft.continuityNotes ?? ''}
									oninput={(event) =>
										setCollaborativeField('continuityNotes', event.currentTarget.value)}
									placeholder="Character identity, wardrobe, location, props, voices, and the prior end state."
								></textarea></label
							>
						{/if}
						<div class="two-fields">
							<label
								>Setting & style<textarea
									rows="3"
									value={draft.settingStyle ?? ''}
									oninput={(event) =>
										setCollaborativeField('settingStyle', event.currentTarget.value)}
								></textarea></label
							>
							<label
								>Camera & cuts<textarea
									rows="3"
									value={draft.cameraDirection ?? ''}
									oninput={(event) =>
										setCollaborativeField('cameraDirection', event.currentTarget.value)}
								></textarea></label
							>
						</div>
						<label
							>Sound & dialogue<textarea
								rows="3"
								value={draft.audioDirection ?? ''}
								oninput={(event) =>
									setCollaborativeField('audioDirection', event.currentTarget.value)}
							></textarea></label
						>
						<label
							>Stage plan<textarea
								rows="4"
								aria-label="Stage plan"
								value={draft.timingBeats}
								oninput={(event) => setCollaborativeField('storyboard', event.currentTarget.value)}
							></textarea></label
						>
						<button class="quiet-button" type="button" onclick={applyThirtySecondScaffold}
							>Build a 30s arc</button
						>
						<label
							>Keep consistent & exclude<textarea
								rows="3"
								value={draft.negativeConstraints}
								oninput={(event) =>
									setCollaborativeField('negativeConstraints', event.currentTarget.value)}
							></textarea></label
						>
						{#if draft.projectKind !== 'micro_drama'}
							<fieldset class="duration-field">
								<legend>Duration</legend>{#each [8, 12, 15, 20, 30] as seconds (seconds)}<button
										type="button"
										class:active={draft.durationSeconds === seconds}
										onclick={() => setDuration(seconds)}>{seconds}s</button
									>{/each}<span
									>{draft.durationSeconds === 30
										? 'Maximum Seedance 2.5 length.'
										: `${draft.durationSeconds} seconds selected.`}</span
								>
							</fieldset>
						{:else}<p class="locked-duration">
								Micro-drama clips are fixed at the maximum 30 seconds.
							</p>{/if}

						{#if !draft.advancedPromptEnabled}
							<button class="quiet-button" type="button" onclick={enableAdvancedPrompt}
								>Edit exact Seedance prompt</button
							>
						{:else}
							<label
								>Exact Seedance prompt<textarea
									rows="12"
									value={draft.advancedPromptOverride ?? ''}
									oninput={(event) =>
										setCollaborativeField('advancedPromptOverride', event.currentTarget.value)}
								></textarea></label
							>
							<button class="quiet-button" type="button" onclick={disableAdvancedPrompt}
								>Return to guided prompt</button
							>
						{/if}
						<details class="exact-prompt">
							<summary
								><span
									><strong>Exact request</strong><small
										>Seedance 2.5 · {draft.durationSeconds}s</small
									></span
								><span>{promptWordCount} words</span></summary
							>
							<div class="prompt-scroll">
								<pre>{promptComposition.prompt}</pre>
							</div>
						</details>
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
						><button
							type="button"
							onclick={() => {
								collaboration?.acknowledgeConflicts();
								collaborationState = collaboration?.state ?? collaborationState;
							}}>Reviewed</button
						>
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
					{qcPassed}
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

			<footer>
				<span><i></i> Foundation online</span><span
					>Sentinel · Kraken · RIC · Authority · Receipts</span
				>
			</footer>
			<p class="sr-only" aria-live="polite">{announcement}</p>
		</svelte:element>
	</div>
{:else}
	<div class="studio-shell">
		<StudioConsoleTopbar
			{embedded}
			projectName={draft.projectName}
			projectKind={draft.projectKind}
			{saveState}
			{persistenceMode}
			openFocus={() => (minimalInterface = true)}
		/>

		<svelte:element this={embedded ? 'section' : 'main'} aria-label="Clip studio">
			<StudioCollaborationBar
				status={collaborationState.status}
				detail={collaborationState.detail}
				{retryCollaboration}
			/>

			<StudioPageIntro {generationMode} />

			<div class="workspace-grid" class:direction-mode={section === 'direction'}>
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
						<div class="director-shell" role="tabpanel">
							<div class="director-intro">
								<div>
									<span class="eyebrow accent">SEEDANCE 2.5 DIRECTOR</span>
									<strong>Direct the shot, not a bag of keywords.</strong>
									<p>
										Start with one visible event. Add only the scene, camera, sound, and continuity
										decisions that change the result.
									</p>
								</div>
								<div class="capability-pills" aria-label="Seedance 2.5 capabilities">
									<span>8–30s bumper</span><span>Native audio</span><span>Approximate timing</span>
								</div>
							</div>

							<div class="prompt-meter" aria-label="Prompt readiness">
								<div>
									<strong>{promptComposition.analysis.completionPercent}% directed</strong>
									<span
										>{promptComposition.analysis.ready
											? 'Ready to review as one exact provider prompt'
											: 'Complete the highlighted direction before generation'}</span
									>
								</div>
								<div class="meter-track" aria-hidden="true">
									<span style={`width: ${promptComposition.analysis.completionPercent}%`}></span>
								</div>
							</div>

							{#if !draft.advancedPromptEnabled}
								<div class="prompt-fields">
									<label class="prompt-field primary-field">
										<span><b>1</b> Subject + visible action <em>Required</em></span>
										<textarea
											rows="4"
											value={draft.prompt}
											oninput={(event) =>
												setCollaborativeField('prompt', event.currentTarget.value)}></textarea>
										<small
											>Who or what changes on screen, and what is the observable end state?</small
										>
									</label>

									<div class="prompt-field-grid">
										<label class="prompt-field">
											<span><b>2</b> Setting + visual style</span>
											<textarea
												rows="3"
												value={draft.settingStyle ?? ''}
												oninput={(event) => (draft.settingStyle = event.currentTarget.value)}
											></textarea>
											<small
												>Environment, light, color, material, and only useful style choices.</small
											>
										</label>
										<label class="prompt-field">
											<span><b>3</b> Camera + cuts</span>
											<textarea
												rows="3"
												value={draft.cameraDirection ?? ''}
												oninput={(event) => (draft.cameraDirection = event.currentTarget.value)}
											></textarea>
											<small>Shot size, movement, transition, and final framing.</small>
										</label>
									</div>

									<label class="prompt-field">
										<span><b>4</b> Sound + dialogue</span>
										<textarea
											rows="3"
											value={draft.audioDirection ?? ''}
											oninput={(event) => (draft.audioDirection = event.currentTarget.value)}
										></textarea>
										<small>
											Use (music), &lt;sound or ambience&gt;, and {'{dialogue}'} only when the distinction
											matters.
										</small>
									</label>

									<label class="prompt-field stage-field">
										<span
											><b>5</b> Stage plan
											{#if draft.durationSeconds > 12}<em>Required above 12s</em>{/if}</span
										>
										<textarea
											rows="4"
											value={draft.timingBeats}
											oninput={(event) =>
												setCollaborativeField('storyboard', event.currentTarget.value)}></textarea>
										<div class="stage-helper">
											<small>
												Use consecutive ranges such as 0–8s. Give each stage one change and one
												visible end state; timing guides pacing rather than exact frames.
											</small>
											<button type="button" onclick={applyThirtySecondScaffold}
												>Build a 30s arc</button
											>
										</div>
									</label>

									<label class="prompt-field">
										<span><b>6</b> Keep consistent + exclude</span>
										<textarea rows="3" bind:value={draft.negativeConstraints}></textarea>
										<small>
											Lock identity, count, palette, prop ownership, screen direction, and anything
											that must not appear.
										</small>
									</label>
								</div>
							{:else}
								<div class="advanced-editor">
									<div>
										<span class="eyebrow">ADVANCED EXACT PROMPT</span>
										<strong>This text goes to Seedance without another rewrite.</strong>
									</div>
									<textarea
										rows="16"
										value={draft.advancedPromptOverride ?? ''}
										oninput={(event) =>
											setCollaborativeField('advancedPromptOverride', event.currentTarget.value)}
									></textarea>
									<button type="button" onclick={disableAdvancedPrompt}
										>Return to guided builder</button
									>
								</div>
							{/if}

							<div class="prompt-checklist" aria-label="Prompt quality checklist">
								{#each promptComposition.analysis.checklist as item (item.id)}
									<div
										class:complete={item.status === 'complete'}
										class:invalid={item.status === 'invalid'}
									>
										<span aria-hidden="true">{item.status === 'complete' ? '✓' : '·'}</span>
										<strong>{item.label}</strong>
									</div>
								{/each}
							</div>

							{#if promptComposition.analysis.issues.length > 0}
								<div class="prompt-issues" role="alert" aria-label="Prompt directions to correct">
									{#each promptComposition.analysis.issues as issue (`${issue.code}-${issue.stageIndex ?? 'all'}-${issue.message}`)}
										<span>{issue.message}</span>
									{/each}
								</div>
							{/if}

							<details class="exact-prompt">
								<summary>
									<span
										><strong>Exact Seedance request</strong><small
											>Review before approving spend</small
										></span
									>
									<span class:warning={promptWordCount > 1000}>{promptWordCount} words</span>
								</summary>
								<div class="prompt-scroll">
									<pre>{promptComposition.prompt}</pre>
								</div>
								<p>
									Output settings stay in the controls below; the prompt carries only creative
									direction. Aim below 1,000 English words.
								</p>
							</details>

							{#if !draft.advancedPromptEnabled}
								<button class="advanced-toggle" type="button" onclick={enableAdvancedPrompt}
									>Edit exact prompt instead</button
								>
							{/if}

							{#if collaborationState.conflicts.length > 0}
								<div class="conflict-cue" role="alert">
									<div>
										<strong>Merged wording needs a quick review</strong>
										<span
											>Offline and shared edits met in {collaborationState.conflicts.join(' and ')}.
											The merged proposal is saved; no production decision changed.</span
										>
									</div>
									<button
										type="button"
										onclick={() => {
											collaboration?.acknowledgeConflicts();
											collaborationState = collaboration?.state ?? collaborationState;
										}}>Review complete</button
									>
								</div>
							{/if}
						</div>
					{:else if section === 'references'}
						<StudioRightsTab
							references={draft.references}
							{setReferenceOwnership}
							{setReferenceClearance}
							{addReferenceSlot}
						/>
					{:else if section === 'compilation'}
						<CompilationWorkspace />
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

				<aside class="panel launch-panel" aria-labelledby="launch-heading">
					<div class="panel-heading">
						<div>
							<span class="step-number">03</span>
							<h2 id="launch-heading">Generate</h2>
						</div>
					</div>
					<div class="mode-card">
						<div>
							<span class="mode-light" class:locked={generationAvailability?.realSpendLocked}
							></span><strong
								>{generationMode === 'live'
									? 'Cloudflare live mode'
									: generationMode === 'fixture'
										? 'Fixture mode'
										: 'Reading generation mode'}</strong
							>
						</div>
						<Badge
							status={generationAvailability?.realSpendLocked && !isFixtureMode ? 'error' : 'info'}
							>{generationMode === 'live'
								? generationAvailability?.realSpendLocked
									? 'Misconfigured'
									: 'Server validated'
								: 'No credential'}</Badge
						>
						<p>
							{generationMode === 'live'
								? generationAvailability?.realSpendLocked
									? 'Live generation is locked. Server-side spend, pricing, storage, and queue configuration must all be ready.'
									: 'Submits this exact revision to the live provider workflow after explicit maximum-spend approval.'
								: 'Exercises the complete workflow without contacting a media provider.'}
						</p>
					</div>
					<div class="quote">
						<div>
							<span>{isFixtureMode ? 'Estimated spend' : 'Approved maximum'}</span><strong
								>{isFixtureMode ? '$0.00' : approvedSpendLabel}</strong
							>
						</div>
						<div>
							<span>Provider credential</span><strong
								>{generationMode === 'live' ? 'Validated at execution' : 'Not configured'}</strong
							>
						</div>
						<div>
							<span>Real API spend</span><strong
								class:locked={generationAvailability?.realSpendLocked || isFixtureMode}
								>{generationMode === 'live' && !generationAvailability?.realSpendLocked
									? 'Explicit approval required'
									: generationMode === 'live'
										? 'Locked · misconfigured'
										: 'Locked'}</strong
							>
						</div>
					</div>
					<details class="launch-request">
						<summary>
							<span
								><strong>Exact request</strong><small>Seedance 2.5 · {draft.durationSeconds}s</small
								></span
							>
							<span class:ready={promptComposition.analysis.ready}
								>{promptComposition.analysis.ready ? 'Ready' : 'Needs direction'}</span
							>
						</summary>
						<div class="prompt-scroll">
							<pre>{promptComposition.prompt}</pre>
						</div>
						<button type="button" onclick={() => (section = 'direction')}
							>Edit prompt direction</button
						>
					</details>
					{#if generationMode === 'live' && !generationAvailability?.realSpendLocked}
						<label class="live-spend-field" for="approved-max-usd">
							<span>Maximum approved spend · USD</span>
							<input
								id="approved-max-usd"
								type="number"
								min="0.01"
								max={generationAvailability?.spendCeilingUsd}
								step="0.01"
								bind:value={approvedMaxUsd}
							/>
							<small>This is a hard ceiling for this request, not a quoted final cost.</small>
						</label>
					{/if}
					<label class="spend-approval"
						><input
							type="checkbox"
							checked={spendApproved}
							disabled={!generationReady || !promptComposition.analysis.ready}
							onchange={(event) => setSpendApproval(event.currentTarget.checked)}
						/><span
							><strong
								>{isFixtureMode
									? 'I approve one $0 fixture generation'
									: `I approve up to ${approvedSpendLabel} for one live generation`}</strong
							><small
								>This approval covers this exact brief revision and output specification.</small
							></span
						></label
					>
					<Button
						size="lg"
						class="launch-button"
						disabled={!briefReady ||
							!spendApproved ||
							busy ||
							saveState !== 'saved' ||
							!generationReady}
						onclick={() => submitGeneration(false)}
						>{busy
							? 'Working…'
							: isFixtureMode
								? 'Create fixture candidate · $0'
								: generationAvailability?.realSpendLocked
									? 'Live generation locked'
									: 'Create live candidate'}</Button
					>
					{#if isFixtureMode}
						<Button
							variant="ghost"
							size="sm"
							disabled={!briefReady || !spendApproved || busy}
							onclick={() => submitGeneration(true)}>Test response-unknown recovery</Button
						>
					{/if}

					{#if job}
						<div class="job-card" aria-live="polite">
							<div><span>Current job</span><GenerationStatus state={job.status} /></div>
							<code>{job.id}</code>
							{#if hasActiveGenerationProgress(job)}
								<div class="generation-progress">
									<progress
										max="1"
										value={job.progress ?? 0}
										aria-label="Generation finishing progress"
									></progress>
									<span>{generationProgressCopy(job)}</span>
								</div>
							{/if}
							{#if showRecovery}<p class="warning-copy">
									The request may have reached the provider. The Studio will inspect it and will not
									retry automatically.
								</p>
								{#if isFixtureMode}<Button
										variant="secondary"
										size="sm"
										onclick={reconcileUnknown}
										disabled={busy}>Find original job</Button
									>{/if}
							{:else if !['ready_for_review', 'cancelled', 'failed', 'expired'].includes(job.status)}<Button
									variant="secondary"
									size="sm"
									onclick={checkProgress}
									disabled={busy}>Check progress</Button
								>{/if}
							{#if canCancel}<Button variant="ghost" size="sm" onclick={cancelJob} disabled={busy}
									>Cancel queued generation</Button
								>{/if}
						</div>
					{/if}
					<div class="recovery-summary">
						<span>Restart recovery</span><strong
							>{recovery.submissionUnknown === 0
								? 'Clear'
								: `${recovery.submissionUnknown} needs review`}</strong
						>
					</div>
				</aside>
			</div>

			<StudioReviewGrid
				{qcPassed}
				{qcChecks}
				{reviewState}
				{handoffState}
				{busy}
				{decideCandidate}
				{handoffToRic}
			/>

			<StudioConsoleFooter
				{generationMode}
				realSpendLocked={generationAvailability?.realSpendLocked}
				{approvedSpendLabel}
				{persistenceMode}
			/>
		</svelte:element>

		<div class="sr-only" aria-live="polite">{announcement}</div>
	</div>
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
	.eyebrow {
		color: var(--color-text-muted);
		font-size: 0.6rem;
		font-weight: 800;
		letter-spacing: 0.16em;
	}
	.eyebrow.accent {
		color: var(--color-accent-signal);
	}
	main {
		width: min(100% - 2rem, 1560px);
		margin: 0 auto;
		padding: 1.7rem 0 2.5rem;
	}
	.conflict-cue button {
		border: 1px solid var(--color-border-strong);
		border-radius: 0.4rem;
		background: transparent;
		color: var(--color-text-secondary);
		padding: 0.42rem 0.6rem;
		font: inherit;
		font-weight: 750;
		cursor: pointer;
	}
	.conflict-cue button:focus-visible {
		outline: 2px solid var(--color-accent-signal);
		outline-offset: 2px;
	}
	.workspace-grid {
		display: grid;
		grid-template-columns: minmax(250px, 0.9fr) minmax(480px, 1.55fr) minmax(270px, 0.9fr);
		gap: 0.8rem;
		align-items: stretch;
	}
	.workspace-grid.direction-mode {
		grid-template-columns: minmax(520px, 1.35fr) minmax(420px, 1.05fr) minmax(270px, 0.75fr);
	}
	.panel {
		min-width: 0;
		border: 1px solid var(--color-surface-overlay);
		border-radius: 0.8rem;
		background: linear-gradient(155deg, rgba(23, 22, 27, 0.98), rgba(14, 14, 17, 0.98));
		box-shadow: inset 0 1px rgba(255, 255, 255, 0.025);
	}
	.brief-panel,
	.launch-panel {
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
	.director-shell {
		display: flex;
		flex-direction: column;
		gap: 0.8rem;
	}
	.director-intro {
		display: flex;
		justify-content: space-between;
		gap: 1rem;
		padding: 0.9rem;
		border: 1px solid rgba(181, 141, 255, 0.24);
		border-radius: 0.7rem;
		background: linear-gradient(135deg, rgba(108, 54, 181, 0.16), rgba(201, 255, 74, 0.035));
	}
	.director-intro > div:first-child {
		display: flex;
		flex-direction: column;
		gap: 0.28rem;
	}
	.director-intro strong {
		font-size: 0.9rem;
	}
	.director-intro p {
		max-width: 42rem;
		margin: 0;
		color: var(--color-text-muted);
		font-size: 0.67rem;
		line-height: 1.5;
	}
	.capability-pills {
		display: flex;
		align-items: flex-start;
		justify-content: flex-end;
		gap: 0.35rem;
		flex-wrap: wrap;
	}
	.capability-pills span {
		white-space: nowrap;
		padding: 0.28rem 0.42rem;
		border: 1px solid var(--color-border-strong);
		border-radius: 999px;
		color: var(--color-text-secondary);
		background: rgba(8, 8, 10, 0.42);
		font-size: 0.55rem;
		font-weight: 750;
	}
	.prompt-meter {
		display: grid;
		grid-template-columns: auto minmax(120px, 0.7fr);
		align-items: center;
		gap: 0.85rem;
		padding: 0.65rem 0.75rem;
		border: 1px solid var(--color-border-strong);
		border-radius: 0.6rem;
		background: var(--color-surface-bg);
	}
	.prompt-meter > div:first-child {
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
	}
	.prompt-meter strong {
		font-size: 0.7rem;
	}
	.prompt-meter span {
		color: var(--color-text-muted);
		font-size: 0.56rem;
	}
	.meter-track {
		height: 0.38rem;
		overflow: hidden;
		border-radius: 999px;
		background: var(--color-surface-card);
	}
	.meter-track span {
		display: block;
		height: 100%;
		min-width: 0.2rem;
		border-radius: inherit;
		background: linear-gradient(90deg, var(--color-brand-primary), var(--color-accent-signal));
		transition: width 180ms ease;
	}
	.prompt-fields {
		display: flex;
		flex-direction: column;
		gap: 0.68rem;
	}
	.prompt-field-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.68rem;
	}
	.prompt-field {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		padding: 0.7rem;
		border: 1px solid var(--color-border-strong);
		border-radius: 0.65rem;
		background: rgba(11, 11, 14, 0.76);
		color: var(--color-text-muted);
		font-size: 0.65rem;
		font-weight: 700;
	}
	.prompt-field.primary-field {
		border-color: rgba(201, 255, 74, 0.22);
	}
	.prompt-field > span {
		display: flex;
		align-items: center;
		gap: 0.4rem;
	}
	.prompt-field b {
		display: grid;
		place-items: center;
		width: 1.3rem;
		height: 1.3rem;
		border-radius: 50%;
		background: rgba(201, 255, 74, 0.08);
		color: var(--color-accent-signal);
		font-size: 0.56rem;
	}
	.prompt-field em {
		margin-left: auto;
		color: var(--color-accent-signal);
		font-size: 0.5rem;
		font-style: normal;
		text-transform: uppercase;
		letter-spacing: 0.08em;
	}
	.prompt-field small,
	.stage-helper small {
		color: var(--color-text-muted);
		font-size: 0.56rem;
		font-weight: 500;
		line-height: 1.45;
	}
	.stage-helper {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
	}
	.stage-helper button,
	.advanced-toggle,
	.advanced-editor button,
	.launch-request button {
		border: 1px solid var(--color-border-strong);
		border-radius: 0.4rem;
		background: var(--color-surface-card);
		color: var(--color-brand-accent);
		padding: 0.4rem 0.55rem;
		font-size: 0.57rem;
		font-weight: 750;
		cursor: pointer;
	}
	.stage-helper button {
		white-space: nowrap;
		border-color: rgba(201, 255, 74, 0.28);
		color: var(--color-accent-signal);
	}
	.prompt-checklist {
		display: flex;
		gap: 0.35rem;
		flex-wrap: wrap;
	}
	.prompt-checklist div {
		display: flex;
		align-items: center;
		gap: 0.25rem;
		padding: 0.28rem 0.38rem;
		border: 1px solid var(--color-surface-raised);
		border-radius: 999px;
		color: var(--color-text-muted);
		font-size: 0.52rem;
	}
	.prompt-checklist div.complete {
		border-color: rgba(85, 217, 144, 0.28);
		color: var(--color-status-ok);
	}
	.prompt-checklist div.invalid {
		border-color: rgba(255, 95, 116, 0.35);
		color: var(--color-status-danger);
	}
	.prompt-issues {
		display: flex;
		flex-direction: column;
		gap: 0.28rem;
		padding: 0.62rem 0.7rem;
		border: 1px solid rgba(255, 95, 116, 0.35);
		border-radius: 0.55rem;
		background: rgba(255, 95, 116, 0.07);
		color: var(--color-status-danger);
		font-size: 0.57rem;
		line-height: 1.45;
	}
	.exact-prompt,
	.launch-request {
		border: 1px solid var(--color-surface-raised);
		border-radius: 0.6rem;
		background: var(--color-surface-bg);
		overflow: hidden;
	}
	.exact-prompt summary,
	.launch-request summary {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.7rem;
		padding: 0.65rem 0.72rem;
		cursor: pointer;
		list-style: none;
	}
	.exact-prompt summary span:first-child,
	.launch-request summary span:first-child {
		display: flex;
		flex-direction: column;
		gap: 0.08rem;
	}
	.exact-prompt summary strong,
	.launch-request summary strong {
		font-size: 0.67rem;
	}
	.exact-prompt summary small,
	.launch-request summary small {
		color: var(--color-text-muted);
		font-size: 0.54rem;
	}
	.exact-prompt summary > span:last-child,
	.launch-request summary > span:last-child {
		color: var(--color-status-ok);
		font-size: 0.56rem;
		font-weight: 800;
	}
	.exact-prompt summary > span.warning,
	.launch-request summary > span:not(.ready) {
		color: var(--color-status-warn);
	}
	.exact-prompt pre,
	.launch-request pre {
		margin: 0;
		padding: 0.75rem;
		overflow: visible;
		border-top: 1px solid var(--color-border-subtle);
		white-space: pre-wrap;
		color: var(--color-text-secondary);
		font:
			0.58rem/1.55 ui-monospace,
			SFMono-Regular,
			Menlo,
			monospace;
	}
	.prompt-scroll {
		max-width: 100%;
	}
	.exact-prompt p {
		margin: 0;
		padding: 0 0.75rem 0.7rem;
		color: var(--color-text-faint);
		font-size: 0.54rem;
		line-height: 1.45;
	}
	.advanced-toggle {
		align-self: flex-start;
	}
	.advanced-editor {
		display: flex;
		flex-direction: column;
		gap: 0.65rem;
		padding: 0.8rem;
		border: 1px solid rgba(181, 141, 255, 0.28);
		border-radius: 0.65rem;
		background: rgba(87, 42, 139, 0.08);
	}
	.advanced-editor > div {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
	}
	.advanced-editor strong {
		font-size: 0.7rem;
	}
	.advanced-editor button {
		align-self: flex-start;
	}
	.conflict-cue {
		display: flex;
		align-items: center;
		gap: 0.7rem;
		padding: 0.7rem;
		border: 1px solid rgba(244, 201, 93, 0.4);
		border-radius: 0.55rem;
		background: rgba(244, 201, 93, 0.08);
	}
	.conflict-cue div {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
	}
	.conflict-cue strong {
		color: var(--color-status-warn);
		font-size: 0.68rem;
	}
	.conflict-cue span {
		color: var(--color-text-muted);
		font-size: 0.6rem;
		line-height: 1.45;
	}
	.conflict-cue button {
		margin-left: auto;
		white-space: nowrap;
	}
	input,
	textarea {
		width: 100%;
		border: 1px solid var(--color-border-strong);
		border-radius: 0.55rem;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		padding: 0.65rem 0.7rem;
		font-size: 0.76rem;
		line-height: 1.5;
		resize: vertical;
	}
	input:hover,
	textarea:hover {
		border-color: var(--color-border-strong);
	}
	input:focus,
	textarea:focus {
		border-color: var(--color-accent-signal);
		outline: 2px solid rgba(201, 255, 74, 0.12);
	}
	.spend-approval {
		display: flex;
		gap: 0.55rem;
		align-items: flex-start;
		cursor: pointer;
	}
	.spend-approval input {
		width: 1rem;
		height: 1rem;
		accent-color: var(--color-accent-signal);
		flex: none;
		margin-top: 0.08rem;
	}
	.spend-approval strong,
	.spend-approval small {
		display: block;
	}
	.spend-approval small {
		color: var(--color-text-muted);
		font-size: 0.57rem;
		line-height: 1.4;
		margin-top: 0.12rem;
	}
	.mode-card {
		border: 1px solid var(--color-border-strong);
		border-radius: 0.65rem;
		background: linear-gradient(135deg, rgba(91, 51, 137, 0.18), rgba(13, 13, 16, 0.7));
		padding: 0.8rem;
	}
	.mode-card > div {
		display: flex;
		align-items: center;
		gap: 0.45rem;
	}
	.mode-card p {
		color: var(--color-text-muted);
		font-size: 0.65rem;
		line-height: 1.5;
		margin: 0.6rem 0 0;
	}
	.mode-light {
		width: 0.52rem;
		height: 0.52rem;
		background: var(--color-accent-signal);
		border-radius: 50%;
		box-shadow: 0 0 0.8rem var(--color-accent-signal);
	}
	.quote {
		margin: 1rem 0;
		border-top: 1px solid var(--color-border-subtle);
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.quote div {
		display: flex;
		justify-content: space-between;
		padding: 0.65rem 0;
		border-bottom: 1px solid var(--color-border-subtle);
		font-size: 0.68rem;
	}
	.quote div:last-child {
		border: 0;
	}
	.quote span {
		color: var(--color-text-muted);
	}
	.quote strong {
		font-size: 0.7rem;
	}
	.quote strong.locked {
		color: var(--color-status-warn);
	}
	.launch-request {
		margin: -0.25rem 0 0.8rem;
	}
	.launch-request pre {
		max-height: 9rem;
	}
	.launch-request button {
		margin: 0.55rem 0.65rem 0.65rem;
	}
	.spend-approval {
		padding: 0.75rem;
		border: 1px solid rgba(201, 255, 74, 0.18);
		border-radius: 0.6rem;
		background: rgba(201, 255, 74, 0.035);
		margin-bottom: 0.75rem;
	}
	.spend-approval strong {
		font-size: 0.68rem;
	}
	:global(.launch-button) {
		width: 100%;
		background: var(--color-accent-signal) !important;
		color: var(--color-text-inverse) !important;
		font-weight: 900 !important;
		border-radius: 0.55rem !important;
		box-shadow: 0 0.6rem 2rem rgba(201, 255, 74, 0.12);
	}
	.launch-panel > :global(button) {
		width: 100%;
		margin-top: 0.38rem;
	}
	.job-card {
		margin-top: 0.8rem;
		padding: 0.7rem;
		border: 1px solid var(--color-border-strong);
		border-radius: 0.6rem;
		background: var(--color-surface-bg);
	}
	.job-card > div {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
	}
	.job-card span {
		color: var(--color-text-muted);
		font-size: 0.6rem;
	}
	.job-card code {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		color: var(--color-text-muted);
		font-size: 0.57rem;
		padding: 0.45rem 0;
	}
	.warning-copy {
		color: var(--color-status-warn);
		font-size: 0.62rem;
		line-height: 1.5;
	}
	.recovery-summary {
		margin-top: 0.8rem;
		display: flex;
		justify-content: space-between;
		color: var(--color-text-muted);
		font-size: 0.6rem;
	}
	.recovery-summary strong {
		color: var(--color-text-secondary);
	}
	footer {
		display: flex;
		justify-content: space-between;
		align-items: center;
		color: var(--color-text-faint);
		font-size: 0.6rem;
		padding: 1.2rem 0.2rem 0;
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
	@media (max-width: 1150px) {
		.workspace-grid {
			grid-template-columns: minmax(250px, 0.85fr) minmax(470px, 1.4fr);
		}
		.workspace-grid.direction-mode {
			grid-template-columns: minmax(360px, 1fr) minmax(420px, 1fr);
		}
		.launch-panel {
			grid-column: 1 / -1;
			min-height: auto;
			display: grid;
			grid-template-columns: 1fr 1fr;
			gap: 0.8rem 1.2rem;
		}
		.launch-panel .panel-heading,
		.launch-panel .recovery-summary {
			grid-column: 1 / -1;
		}
	}
	@media (max-width: 780px) {
		main {
			width: min(100% - 1rem, 1560px);
			padding-top: 1rem;
		}
		.conflict-cue {
			align-items: flex-start;
			flex-direction: column;
		}
		.conflict-cue button {
			margin-left: 0;
		}
		.workspace-grid,
		.workspace-grid.direction-mode {
			grid-template-columns: 1fr;
		}
		.director-intro {
			align-items: flex-start;
			flex-direction: column;
		}
		.prompt-field-grid,
		.prompt-meter {
			grid-template-columns: 1fr;
		}
		.brief-panel,
		.launch-panel {
			min-height: auto;
		}
		.launch-panel {
			display: flex;
			flex-direction: column;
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
	.focus-shell input,
	.focus-shell textarea {
		width: 100%;
		min-height: 44px;
		border: 1px solid var(--color-border-strong);
		border-radius: 10px;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		padding: 0.75rem;
		font-size: 1rem;
		line-height: 1.5;
	}
	.focus-shell textarea {
		resize: vertical;
	}
	.focus-shell input:focus-visible,
	.focus-shell textarea:focus-visible,
	.focus-shell button:focus-visible,
	.focus-shell summary:focus-visible {
		outline: 3px solid var(--color-accent-signal);
		outline-offset: 3px;
	}
	.direction-drawer {
		margin-top: 1rem;
		border: 1px solid var(--color-surface-raised);
		border-radius: 12px;
		background: var(--color-surface-sunken);
	}
	.direction-drawer > summary {
		display: flex;
		align-items: center;
		justify-content: space-between;
		min-height: 64px;
		padding: 0.75rem 0.9rem;
		cursor: pointer;
		list-style: none;
	}
	.direction-drawer summary span:first-child {
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
	}
	.direction-drawer summary > span:last-child {
		color: var(--color-text-muted);
		font-size: 0.82rem;
	}
	.drawer-fields {
		display: flex;
		flex-direction: column;
		gap: 1rem;
		padding: 0 0.9rem 1rem;
	}
	.drawer-fields label {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		color: var(--color-text-muted);
		font-size: 0.875rem;
		font-weight: 700;
	}
	.two-fields {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.8rem;
	}
	.duration-field {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		flex-wrap: wrap;
		border: 0;
		padding: 0;
	}
	.duration-field legend {
		width: 100%;
		margin-bottom: 0.35rem;
		font-size: 0.875rem;
		font-weight: 700;
	}
	.duration-field button {
		min-width: 56px;
		min-height: 44px;
		border: 1px solid var(--color-border-strong);
		border-radius: 9px;
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		font-size: 0.9rem;
	}
	.duration-field button.active {
		border-color: var(--color-accent-signal);
		color: var(--color-accent-signal);
	}
	.duration-field span,
	.locked-duration {
		color: var(--color-text-muted);
		font-size: 0.875rem;
	}
	.quiet-button {
		min-height: 44px;
		border: 1px solid var(--color-border-strong);
		border-radius: 10px;
		background: var(--color-surface-card);
		color: var(--color-text-primary);
		padding: 0.65rem 0.9rem;
		font-size: 0.875rem;
		font-weight: 700;
		cursor: pointer;
	}
	.direction-drawer small {
		color: var(--color-text-muted);
		font-size: 0.875rem;
		line-height: 1.5;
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
	.job-card .generation-progress {
		display: grid;
		grid-template-columns: minmax(8rem, 1fr) auto;
		align-items: center;
		gap: 0.55rem;
		width: 100%;
	}
	.generation-progress progress {
		width: 100%;
		accent-color: var(--color-accent-signal);
	}
	.generation-progress span {
		color: var(--color-text-secondary);
		font-size: 0.72rem;
		white-space: nowrap;
	}
	.focus-main > footer {
		color: var(--color-text-muted);
		font-size: 0.875rem;
	}
	@media (max-width: 680px) {
		.focus-main {
			width: min(100% - 1rem, 880px);
		}
		.two-fields {
			grid-template-columns: 1fr;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.focus-shell * {
			scroll-behavior: auto !important;
			transition: none !important;
			animation: none !important;
		}
	}
</style>
