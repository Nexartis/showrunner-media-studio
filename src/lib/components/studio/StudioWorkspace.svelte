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
		{#if !embedded}
			<header class="focus-header">
				<a class="focus-brand" href={resolve('/')} aria-label="Media Studio home">
					<span aria-hidden="true">🎬</span>
					<strong>Showrunner Media Studio</strong>
				</a>
				<div class="focus-actions">
					<a class="review-queue-link" href={resolve('/review')}>Review queue</a>
					<span class="save-state" class:error={saveState === 'error'}>
						{saveState === 'saved'
							? 'Saved'
							: saveState === 'saving'
								? 'Saving…'
								: saveState === 'error'
									? 'Not saved'
									: 'Opening…'}
					</span>
					<button
						class="share-button"
						type="button"
						onclick={collaborationReadyToShare ? shareWorkspace : retryCollaboration}
						disabled={shareBusy || collaborationState.status === 'connecting'}
						aria-label={collaborationReadyToShare
							? `Share this workspace with collaborators · ${collaborationState.collaboratorCount} here`
							: 'Connect shared editing'}
					>
						<span
							class="collaboration-dot"
							class:connected={collaborationReadyToShare}
							aria-hidden="true"
						></span>
						{collaborationActionLabel}
					</button>
				</div>
			</header>
		{:else}
			<div class="embedded-studio-toolbar">
				<div class="embedded-project-info">
					<span class="eyebrow">ACTIVE CLIP DRAFT:</span>
					<strong>{draft.projectName}</strong>
					<span class="kind-tag">{draft.projectKind}</span>
				</div>
				<div class="embedded-actions">
					<span class="save-state" class:error={saveState === 'error'}>
						{saveState === 'saved'
							? 'Saved'
							: saveState === 'saving'
								? 'Saving…'
								: saveState === 'error'
									? 'Not saved'
									: 'Opening…'}
					</span>
					<button
						type="button"
						class="btn-view-mode"
						onclick={() => (minimalInterface = false)}
						title="Switch to full production console"
					>
						🎛️ Full Console
					</button>
				</div>
			</div>
		{/if}

		<svelte:element this={embedded ? 'section' : 'main'} class="focus-main" aria-label="Clip studio">
			{#if shareMessage}<p class="share-message" aria-live="polite">{shareMessage}</p>{/if}

			<section class="focus-intro" aria-labelledby="studio-title">
				<div class="kind-switch" aria-label="What are you making?">
					<button
						type="button"
						disabled={!hydrated}
						aria-pressed={(draft.projectKind ?? 'bumper') === 'bumper'}
						class:active={(draft.projectKind ?? 'bumper') === 'bumper'}
						onclick={() => setProjectKind('bumper')}>Bumper</button
					>
					<button
						type="button"
						disabled={!hydrated}
						aria-pressed={draft.projectKind === 'micro_drama'}
						class:active={draft.projectKind === 'micro_drama'}
						onclick={() => setProjectKind('micro_drama')}>Micro-drama</button
					>
				</div>
				<h1 id="studio-title">Create your next clip</h1>
				<p>
					{draft.projectKind === 'micro_drama'
						? 'Build an episode one clear 30-second moment at a time.'
						: 'Make a short channel moment with one clear visual idea.'}
				</p>
			</section>

			{#if draft.projectKind === 'micro_drama'}
				<section class="episode-bar" aria-label="Episode clips">
					<div>
						<span>EPISODE</span>
						<input
							aria-label="Episode title"
							value={draft.episodeTitle ?? ''}
							oninput={(event) => setCollaborativeField('episodeTitle', event.currentTarget.value)}
							placeholder="Untitled micro-drama"
						/>
					</div>
					<nav aria-label="Clip sequence">
						{#each draft.clipSequence ?? [] as clip (clip.id)}
							<a
								class:active={clip.id === draft.id}
								aria-current={clip.id === draft.id ? 'page' : undefined}
								href={resolve(`/?project=${encodeURIComponent(clip.id)}`)}>Clip {clip.clipNumber}</a
							>
						{/each}
						<button type="button" onclick={addNextClip} disabled={busy || !hydrated}
							>+ Next clip</button
						>
					</nav>
				</section>
			{/if}

			<section class="creative-card">
				<div class="focus-preview" aria-label="Clip preview">
					{#if candidateReady && job?.deliveryArtifact}
						<video
							controls
							muted
							preload="metadata"
							src={job.deliveryArtifact.mediaUrl}
							aria-label="Measured generation delivery candidate"
						></video>
						<span>MEASURED DELIVERY · QC PASSED</span>
					{:else}
						<div class="preview-glow" aria-hidden="true"></div>
						<p>
							<strong
								>{draft.projectKind === 'micro_drama'
									? `CLIP ${draft.clipNumber ?? 1}`
									: 'BUMPER'}</strong
							><span>{draft.durationSeconds} seconds</span>
						</p>
					{/if}
				</div>

				<label class="main-prompt">
					<span>What happens in this clip?</span>
					<textarea
						rows="4"
						value={draft.prompt}
						oninput={(event) => setCollaborativeField('prompt', event.currentTarget.value)}
						placeholder="Describe one visible action and its clear end state."></textarea>
					<small
						>{promptComposition.analysis.completionPercent}% ready · Seedance works best with
						observable actions, not abstract adjectives.</small
					>
				</label>

				<section class="reference-tray" aria-labelledby="references-title">
					<div class="section-heading">
						<div>
							<h2 id="references-title">Characters & artwork</h2>
							<p>Add a character, logo, location, style, or prop.</p>
						</div>
						<span>{draft.references.length}/30</span>
					</div>
					<div class="upload-row">
						<label>
							<span>Use as</span>
							<select bind:value={referenceUse} aria-label="Reference purpose">
								<option value="character">Character</option>
								<option value="logo">Logo</option>
								<option value="location">Location</option>
								<option value="style">Style</option>
								<option value="prop">Prop</option>
								<option value="other">Other</option>
							</select>
						</label>
						<label class="upload-button">
							<input
								type="file"
								accept="image/png,image/jpeg,.png,.jpg,.jpeg"
								onchange={uploadReference}
								disabled={uploadBusy || draft.references.length >= 30}
							/>
							<span>{uploadBusy ? 'Uploading…' : 'Add PNG or JPEG'}</span>
						</label>
					</div>
					{#if draft.references.length > 0}
						<div class="reference-grid">
							{#each draft.references as reference (reference.id)}
								<article class="reference-tile">
									{#if reference.previewUrl}<img src={reference.previewUrl} alt="" />{:else}<div
											class="reference-placeholder"
										>
											{reference.kind}
										</div>{/if}
									<div>
										<strong>{reference.name}</strong>
										{#if reference.kind === 'image'}
											<label class="reference-role">
												<span>Use as</span>
												<select
													aria-label={`Use ${reference.name} as`}
													value={reference.use ?? 'other'}
													onchange={(event) =>
														setReferenceUse(
															reference.id,
															event.currentTarget.value as StudioReferenceUse
														)}
												>
													<option value="character">Character</option>
													<option value="logo">Logo</option>
													<option value="location">Location</option>
													<option value="style">Style</option>
													<option value="prop">Prop</option>
													<option value="other">Other</option>
												</select>
											</label>
										{:else}
											<span>{reference.kind}</span>
										{/if}
									</div>
									<details>
										<summary
											>{referenceRightsAreComplete(reference)
												? 'Rights cleared'
												: 'Confirm rights'}</summary
										>
										<label class="rights-basis">
											<span>Rights basis</span>
											<select
												aria-label={`Rights basis for ${reference.name}`}
												value={reference.rights.ownership}
												onchange={(event) =>
													setReferenceOwnership(
														reference.id,
														event.currentTarget.value as 'owned' | 'licensed' | 'pending'
													)}
											>
												<option value="pending">Choose…</option>
												<option value="owned">Owned by us</option>
												<option value="licensed">Licensed for use</option>
											</select>
										</label>
										<label class="rights-check">
											<input
												type="checkbox"
												checked={referenceRightsAreComplete(reference)}
												disabled={reference.rights.ownership === 'pending'}
												onchange={(event) =>
													setReferenceClearance(reference.id, event.currentTarget.checked)}
											/>
											<span
												>{reference.rights.ownership === 'licensed'
													? 'I confirm our license covers worldwide use and provider processing.'
													: 'I confirm we may use this owned image worldwide and send it to the provider.'}</span
											>
										</label>
										<button type="button" onclick={() => removeReference(reference.id)}
											>Remove</button
										>
									</details>
								</article>
							{/each}
						</div>
					{/if}
				</section>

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

				<section class="create-panel" aria-labelledby="create-title">
					<div class="section-heading">
						<div>
							<h2 id="create-title">Review & create</h2>
							<p>
								{briefReady
									? 'Your exact request is ready.'
									: 'Complete the highlighted direction and rights.'}
							</p>
						</div>
						<strong>{isFixtureMode ? '$0' : approvedSpendLabel}</strong>
					</div>
					{#if generationMode === 'live' && !generationAvailability?.realSpendLocked}
						<label
							>Maximum spend in USD<input
								type="number"
								min="0.01"
								max={generationAvailability?.spendCeilingUsd}
								step="0.01"
								bind:value={approvedMaxUsd}
							/></label
						>
					{/if}
					<label class="focus-approval"
						><input
							type="checkbox"
							aria-label={isFixtureMode
								? 'I approve one $0 fixture generation'
								: `I approve up to ${approvedSpendLabel} for one live generation`}
							checked={spendApproved}
							disabled={!generationReady || !promptComposition.analysis.ready}
							onchange={(event) => setSpendApproval(event.currentTarget.checked)}
						/><span
							>{isFixtureMode
								? 'Approve one $0 test generation'
								: `Approve up to ${approvedSpendLabel} for this exact request`}</span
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
				</section>

				{#if job}
					<section class="progress-card" aria-live="polite">
						<div><span>Current generation</span><GenerationStatus state={job.status} /></div>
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
						{#if showRecovery && isFixtureMode}<Button
								variant="secondary"
								size="sm"
								onclick={reconcileUnknown}
								disabled={busy}>Find original job</Button
							>{:else if !['ready_for_review', 'cancelled', 'failed', 'expired'].includes(job.status)}<Button
								variant="secondary"
								size="sm"
								onclick={checkProgress}
								disabled={busy}>Check progress</Button
							>{/if}{#if canCancel}<Button
								variant="ghost"
								size="sm"
								onclick={cancelJob}
								disabled={busy}>Cancel queued generation</Button
							>{/if}
					</section>
				{/if}
			</section>

			{#if candidateReady}
				<section class="review-flow" aria-label="Candidate review and handoff">
					<div>
						<h2>Quality check</h2>
						<Badge status={qcPassed ? 'success' : 'pending'}
							>{qcPassed ? 'Passed' : 'Waiting'}</Badge
						>
					</div>
					<ul>
						{#each qcChecks as check (check.label)}<li class:passed={check.passed}>
								<span>{check.passed ? '✓' : '·'}</span>{check.label}
							</li>{/each}
					</ul>
					<div class="review-actions">
						<Button
							variant="success"
							disabled={!qcPassed || busy}
							onclick={() => decideCandidate('approve')}>Approve exact candidate</Button
						><Button
							variant="danger"
							disabled={!qcPassed || busy}
							onclick={() => decideCandidate('reject')}>Reject</Button
						>
					</div>
					{#if reviewState === 'approved'}<div class="handoff-row">
							<Badge status="success">Approved</Badge><Button
								disabled={busy || handoffState === 'visible'}
								onclick={handoffToRic}
								>{handoffState === 'visible' ? 'Visible' : 'Hand off approved master'}</Button
							>
						</div>{/if}
				</section>
			{/if}

			<details class="system-details">
				<summary>Studio status</summary>
				<p>
					{persistenceMode === 'host-sqlite' ? 'Host SQLite journal' : 'Browser vault'} · restart recovery
					{recovery.submissionUnknown === 0 ? 'clear' : 'needs review'} · {generationMode ===
					'fixture'
						? 'fixture mode'
						: 'live mode'}
				</p>
				<button type="button" onclick={() => (minimalInterface = false)}
					>Open full production console</button
				>
			</details>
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
		{#if !embedded}
			<header class="topbar">
				<a class="brand" href={resolve('/')} aria-label="Media Studio home">
					<span class="brand-mark" aria-hidden="true">M</span>
					<span><strong>MEDIA STUDIO</strong><small>THE AI MUSIC VIDEO SHOW</small></span>
				</a>
				<div class="topbar-center" aria-label="Current project">
					<span class="eyebrow">ACTIVE PROJECT</span>
					<strong>{draft.projectName}</strong>
				</div>
				<div class="system-state">
					
					<span
						class="save-dot"
						class:saving={saveState === 'saving'}
						class:error={saveState === 'error'}
					></span>
					<span
						>{saveState === 'saved'
							? `Saved · ${persistenceMode === 'host-sqlite' ? 'Host SQLite' : 'Browser vault'}`
							: saveState === 'saving'
								? 'Saving…'
								: saveState === 'error'
									? 'Storage unavailable · generation locked'
									: 'Opening storage…'}</span
					>
				</div>
			</header>
		{:else}
			<div class="embedded-studio-toolbar">
				<div class="embedded-project-info">
					<span class="eyebrow">ACTIVE CLIP DRAFT:</span>
					<strong>{draft.projectName}</strong>
					<span class="kind-tag">{draft.projectKind}</span>
				</div>
				<div class="embedded-storage-status">
					<span
						class="save-dot"
						class:saving={saveState === 'saving'}
						class:error={saveState === 'error'}
					></span>
					<span
						>{saveState === 'saved'
							? `Saved · ${persistenceMode === 'host-sqlite' ? 'Host SQLite' : 'Browser vault'}`
							: saveState === 'saving'
								? 'Saving…'
								: saveState === 'error'
									? 'Storage unavailable · generation locked'
									: 'Opening storage…'}</span
					>
				</div>
				<div class="embedded-view-toggle">
					<button
						type="button"
						class="btn-view-mode"
						onclick={() => (minimalInterface = true)}
						title="Switch to streamlined focus view"
					>
						🎯 Focus View
					</button>
				</div>
			</div>
		{/if}

		<svelte:element this={embedded ? 'section' : 'main'} aria-label="Clip studio">
			<section
				class="collaboration-bar"
				class:connected={collaborationState.status === 'connected'}
				class:attention={['revoked', 'blocked'].includes(collaborationState.status)}
				aria-label="Shared proposal status"
				aria-live="polite"
			>
				<div>
					<span class="collaboration-dot" aria-hidden="true"></span>
					<strong
						>{collaborationState.status === 'connected'
							? 'Shared proposal connected'
							: collaborationState.status === 'connecting'
								? 'Connecting shared proposal'
								: collaborationState.status === 'offline'
									? 'Working offline'
									: collaborationState.status === 'revoked'
										? 'Shared access revoked'
										: 'Shared editing setup required'}</strong
					>
					<span>{collaborationState.detail}</span>
				</div>
				<span class="proposal-boundary"
					>Prompt + storyboard only · production truth stays locked</span
				>
				{#if ['offline', 'revoked', 'blocked'].includes(collaborationState.status)}
					<button type="button" onclick={retryCollaboration}>Try shared editing again</button>
				{/if}
			</section>

			<section class="page-intro" aria-labelledby="studio-title">
				<div>
					<p class="eyebrow accent">
						BUMPER WORKSPACE · {generationMode === 'live' ? 'LIVE MODE' : 'FIXTURE MODE'}
					</p>
					<h1 id="studio-title">Production control for every bumper</h1>
					<p>Shape the brief, prove the rights, generate once, and hand off an approved master.</p>
				</div>
				<div class="profile-chip">
					<span>CHANNEL PROFILE</span><strong>1080p · 16:9 · 24 fps · up to 30s</strong>
				</div>
			</section>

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

					<div class="tabs" role="tablist" aria-label="Brief sections">
						<button
							class:active={section === 'brief'}
							onclick={() => (section = 'brief')}
							role="tab"
							aria-selected={section === 'brief'}>Brief</button
						>
						<button
							class:active={section === 'direction'}
							onclick={() => (section = 'direction')}
							role="tab"
							aria-selected={section === 'direction'}>Prompt</button
						>
						<button
							class:active={section === 'references'}
							onclick={() => (section = 'references')}
							role="tab"
							aria-selected={section === 'references'}
							>Rights <span>{draft.references.length}</span></button
						>
						<button
							class:active={section === 'finishing'}
							onclick={() => (section = 'finishing')}
							role="tab"
							aria-selected={section === 'finishing'}
							>Finish <span>{draft.finishing?.overlays.length ?? 0}</span></button
						>
						<button
							class:active={section === 'compilation'}
							onclick={() => (section = 'compilation')}
							role="tab"
							aria-selected={section === 'compilation'}>Compilation</button
						>
					</div>

					{#if section === 'brief'}
						<div class="form-stack" role="tabpanel">
							<label>Project name<input bind:value={draft.projectName} /></label>
							<label>Bumper purpose<textarea rows="3" bind:value={draft.purpose}></textarea></label>
							<label
								>Creative brief<textarea rows="5" bind:value={draft.brief}></textarea><small
									>What must the audience feel and recognize?</small
								></label
							>
						</div>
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
						<div class="reference-stack" role="tabpanel">
							{#each draft.references as reference (reference.id)}
								<article class="reference-card">
									<div class="reference-title">
										<span class="file-type">{reference.kind}</span>
										<div>
											<strong>{reference.name}</strong><small>{reference.sourceLabel}</small>
										</div>
									</div>
									<div class="reference-meta">
										<span>{reference.rights.ownership}</span><span
											>{reference.rights.territory}</span
										>
									</div>
									<label
										>Rights basis<select
											aria-label={`Rights basis for ${reference.name}`}
											value={reference.rights.ownership}
											onchange={(event) =>
												setReferenceOwnership(
													reference.id,
													event.currentTarget.value as 'owned' | 'licensed' | 'pending'
												)}
										>
											<option value="pending">Choose…</option>
											<option value="owned">Owned by us</option>
											<option value="licensed">Licensed for use</option>
										</select></label
									>
									<label class="check-row"
										><input
											type="checkbox"
											checked={referenceRightsAreComplete(reference)}
											disabled={reference.rights.ownership === 'pending'}
											onchange={(event) =>
												setReferenceClearance(reference.id, event.currentTarget.checked)}
										/><span
											><strong>Worldwide use & provider processing cleared</strong><small
												>Trademark, likeness, voice, territory, and disclosure</small
											></span
										></label
									>
								</article>
							{/each}
							<Button variant="secondary" size="sm" onclick={addReferenceSlot}
								>+ Add reference slot</Button
							>
						</div>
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

				<section class="panel stage-panel" aria-labelledby="candidate-heading">
					<div class="panel-heading">
						<div>
							<span class="step-number">02</span>
							<h2 id="candidate-heading">Candidate monitor</h2>
						</div>
						{#if job}<GenerationStatus state={job.status} />{:else}<Badge
								>Awaiting {generationMode === 'fixture' ? 'fixture' : 'generation'}</Badge
							>{/if}
					</div>

					<div class="candidate-frame" aria-label="Generation candidate preview">
						{#if candidateReady && job?.deliveryArtifact}
							<video
								controls
								muted
								preload="metadata"
								src={job.deliveryArtifact.mediaUrl}
								aria-label="Measured generation delivery candidate"
							></video>
							<div class="timecode">
								<span>MEASURED DELIVERY · QC PASSED</span><span
									>{(job.deliveryArtifact.byteLength / 1_000_000).toFixed(1)} MB</span
								>
							</div>
						{:else}
							<div class="frame-grid"></div>
							<div class="signal signal-one"></div>
							<div class="signal signal-two"></div>
							<div class="channel-ident" aria-hidden="true">
								<span>THE AI</span><strong>MUSIC VIDEO</strong><span>CHANNEL</span>
							</div>
							<div class="timecode">
								<span>PREVIEW PLACEHOLDER</span><span>MEDIA NOT READY</span>
							</div>
						{/if}
					</div>

					{#if !candidateReady}
						<div class="transport" aria-label="Candidate controls">
							<button class="play" aria-label="Candidate preview locked" disabled
								>Preview locked</button
							>
						</div>
					{/if}

					<div class="spec-row" aria-label="Output specification">
						<label
							>Resolution<select
								value={draft.resolution}
								onchange={(event) => setCollaborativeField('resolution', event.currentTarget.value)}
								><option value="1080p">1080p · 10-bit raw</option></select
							></label
						>
						<label
							>Frame<select
								value={draft.aspectRatio}
								onchange={(event) =>
									setCollaborativeField('aspectRatio', event.currentTarget.value)}
								><option value="16:9">16:9 · landscape</option></select
							></label
						>
						<div class="duration-control">
							<div><span>Duration</span><output>{draft.durationSeconds} seconds</output></div>
							<input
								type="range"
								min={MIN_STUDIO_DURATION_SECONDS}
								max={MAX_STUDIO_DURATION_SECONDS}
								step="1"
								value={draft.durationSeconds}
								oninput={(event) => setDuration(Number(event.currentTarget.value))}
								aria-label="Bumper duration in seconds"
							/>
							<div class="duration-presets" aria-label="Duration presets">
								{#each [8, 12, 15, 20, 30] as seconds (seconds)}
									<button
										type="button"
										class:active={draft.durationSeconds === seconds}
										onclick={() => setDuration(seconds)}
										>{seconds === 30 ? 'MAX · 30s' : `${seconds}s`}</button
									>
								{/each}
							</div>
							<small>
								{draft.durationSeconds === 30
									? 'Maximum Seedance 2.5 bumper length selected.'
									: 'Every whole second from 8 through 30 is supported.'}
							</small>
						</div>
					</div>

					<div class="timeline" aria-label={`${draft.durationSeconds} second pacing map`}>
						{#if promptStages.length > 0}
							<div class="timeline-stages">
								{#each promptStages as stage, index (`${stage.startSeconds}-${stage.endSeconds}-${stage.direction}`)}
									<div
										class={`stage-tone-${(index % 3) + 1}`}
										style={`flex: ${Math.max(stage.endSeconds - stage.startSeconds, 1)}`}
									>
										<span>{stage.startSeconds}–{stage.endSeconds}s</span>
										<strong>{stage.direction}</strong>
									</div>
								{/each}
							</div>
						{:else}
							<p class="timeline-empty">
								Add consecutive timing ranges in Prompt to map the pacing.
							</p>
						{/if}
					</div>
				</section>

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

			<section class="review-grid" aria-label="Candidate review and handoff">
				<article class="panel review-card">
					<div class="panel-heading">
						<div>
							<span class="step-number">04</span>
							<h2>Quality control</h2>
						</div>
						<Badge status={qcPassed ? 'success' : 'pending'}
							>{qcPassed ? 'Passed' : 'Waiting'}</Badge
						>
					</div>
					<ul class="qc-list">
						{#each qcChecks as check (check.label)}<li class:passed={check.passed}>
								<span>{check.passed ? '✓' : '·'}</span>{check.label}
							</li>{/each}
					</ul>
					<p class="fine-print">
						Raw 1080p output is preserved; the delivery master is separately finished to the channel
						profile.
					</p>
				</article>

				<article class="panel review-card">
					<div class="panel-heading">
						<div>
							<span class="step-number">05</span>
							<h2>Human decision</h2>
						</div>
						<Badge
							status={reviewState === 'approved'
								? 'success'
								: reviewState === 'rejected'
									? 'error'
									: 'default'}
							>{reviewState === 'approved'
								? 'Approved'
								: reviewState === 'rejected'
									? 'Rejected'
									: 'Required'}</Badge
						>
					</div>
					<p>Review brand fit, rights, channel suitability, and the exact output digest.</p>
					<div class="decision-actions">
						<Button
							variant="success"
							disabled={!qcPassed || busy}
							onclick={() => decideCandidate('approve')}>Approve exact candidate</Button
						><Button
							variant="danger"
							disabled={!qcPassed || busy}
							onclick={() => decideCandidate('reject')}>Reject</Button
						>
					</div>
					<p class="fine-print">
						Any byte-changing edit invalidates this decision and creates a successor version.
					</p>
				</article>

				<article class="panel review-card ric-card">
					<div class="panel-heading">
						<div>
							<span class="step-number">06</span>
							<h2>RIC handoff</h2>
						</div>
						<Badge
							status={handoffState === 'visible'
								? 'success'
								: handoffState === 'error'
									? 'error'
									: 'default'}
							>{handoffState === 'visible'
								? 'Visible'
								: handoffState === 'sending'
									? 'Sending'
									: 'Not sent'}</Badge
						>
					</div>
					<p>Register the approved master as a team asset for Showrunner visibility.</p>
					<div class="handoff-path">
						<span>Studio custody</span><i>→</i><span>RIC</span><i>→</i><span>Showrunner</span>
					</div>
					<Button disabled={handoffState !== 'ready' || busy} onclick={handoffToRic}
						>{handoffState === 'sending'
							? 'Handing off…'
							: handoffState === 'visible'
								? 'Candidate visible'
								: 'Hand off approved master'}</Button
					>
					<p class="fine-print">Registration never schedules or airs the bumper.</p>
				</article>
			</section>

			<footer>
				<span><i></i> Foundation online · 127.0.0.1:5176</span><span
					>{generationMode === 'live'
						? generationAvailability?.realSpendLocked
							? 'Live mode · spend locked by server configuration'
							: `Live mode · explicit ${approvedSpendLabel} maximum required`
						: 'Fixture mode · real provider locked'} · {persistenceMode === 'host-sqlite'
						? 'host SQLite journal active'
						: persistenceMode === 'browser-indexeddb'
							? 'browser journal active'
							: 'journal unavailable'}</span
				>
			</footer>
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
			radial-gradient(circle at 72% 0%, rgba(119, 68, 255, 0.13), transparent 30rem), var(--color-surface-bg);
		font-family: Inter, ui-sans-serif, system-ui, sans-serif;
	}
	.topbar {
		min-height: 66px;
		display: grid;
		grid-template-columns: 1fr minmax(18rem, 0.8fr) 1fr;
		align-items: center;
		gap: 1.5rem;
		padding: 0.7rem clamp(1rem, 3vw, 2.5rem);
		border-bottom: 1px solid var(--color-surface-overlay);
		background: rgba(10, 10, 12, 0.92);
		position: sticky;
		top: 0;
		z-index: 20;
		backdrop-filter: blur(16px);
	}

	.embedded-studio-toolbar {
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 8px clamp(1rem, 2vw, 2rem);
		background: var(--color-surface-sunken);
		border-bottom: 1px solid var(--color-surface-raised);
		gap: 16px;
	}

	.embedded-project-info {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 13px;
	}

	.embedded-project-info .eyebrow {
		font-size: 10px;
		color: var(--color-text-faint);
		letter-spacing: 0.05em;
	}

	.kind-tag {
		font-size: 10px;
		font-weight: 700;
		background: rgba(56, 189, 248, 0.15);
		color: var(--color-accent-interactive);
		padding: 2px 6px;
		border-radius: 4px;
		text-transform: uppercase;
	}

	.embedded-storage-status {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 12px;
		color: var(--color-text-muted);
	}
	.brand {
		display: flex;
		align-items: center;
		gap: 0.72rem;
		text-decoration: none;
	}
	.brand-mark {
		display: grid;
		place-items: center;
		width: 2.35rem;
		height: 2.35rem;
		border-radius: 0.65rem;
		color: var(--color-surface-bg);
		background: var(--color-accent-signal);
		font-weight: 950;
		box-shadow: 0 0 2rem rgba(201, 255, 74, 0.18);
	}
	.brand strong,
	.brand small {
		display: block;
	}
	.brand strong {
		font-size: 0.82rem;
		letter-spacing: 0.16em;
	}
	.brand small {
		color: var(--color-text-muted);
		font-size: 0.58rem;
		letter-spacing: 0.12em;
		margin-top: 0.13rem;
	}
	.topbar-center {
		text-align: center;
		min-width: 0;
	}
	.topbar-center strong {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.82rem;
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
	.system-state {
		display: flex;
		justify-content: flex-end;
		align-items: center;
		gap: 0.6rem;
		color: var(--color-text-muted);
		font-size: 0.72rem;
	}
	.save-dot {
		width: 0.45rem;
		height: 0.45rem;
		border-radius: 50%;
		background: var(--color-status-ok);
		box-shadow: 0 0 0.8rem rgba(85, 217, 144, 0.6);
	}
	.save-dot.saving {
		background: var(--color-status-warn);
	}
	.save-dot.error {
		background: var(--color-status-danger);
	}
	main {
		width: min(100% - 2rem, 1560px);
		margin: 0 auto;
		padding: 1.7rem 0 2.5rem;
	}
	.collaboration-bar {
		display: flex;
		align-items: center;
		gap: 0.8rem;
		margin-bottom: 1rem;
		padding: 0.7rem 0.85rem;
		border: 1px solid var(--color-surface-raised);
		border-radius: 0.65rem;
		background: var(--color-surface-inset);
		color: var(--color-text-muted);
		font-size: 0.65rem;
	}
	.collaboration-bar > div {
		display: grid;
		grid-template-columns: auto 1fr;
		align-items: center;
		gap: 0.15rem 0.5rem;
		min-width: 0;
	}
	.collaboration-bar strong {
		color: var(--color-text-secondary);
	}
	.collaboration-bar > div > span:last-child {
		grid-column: 2;
	}
	.collaboration-dot {
		grid-row: 1 / 3;
		width: 0.48rem;
		height: 0.48rem;
		border-radius: 50%;
		background: var(--color-status-warn);
	}
	.collaboration-bar.connected .collaboration-dot {
		background: var(--color-status-ok);
		box-shadow: 0 0 0.7rem rgba(85, 217, 144, 0.5);
	}
	.collaboration-bar.attention .collaboration-dot {
		background: var(--color-status-danger);
	}
	.proposal-boundary {
		margin-left: auto;
		white-space: nowrap;
		color: var(--color-text-muted);
	}
	.collaboration-bar button,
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
	.collaboration-bar button:focus-visible,
	.conflict-cue button:focus-visible {
		outline: 2px solid var(--color-accent-signal);
		outline-offset: 2px;
	}
	.page-intro {
		display: flex;
		justify-content: space-between;
		align-items: flex-end;
		gap: 2rem;
		margin-bottom: 1.35rem;
	}
	h1 {
		margin: 0.25rem 0 0.2rem;
		font-size: clamp(1.55rem, 2.5vw, 2.45rem);
		letter-spacing: -0.035em;
	}
	.page-intro p:last-child {
		color: var(--color-text-muted);
		margin: 0;
		font-size: 0.88rem;
	}
	.profile-chip {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		padding: 0.72rem 0.9rem;
		border: 1px solid var(--color-surface-raised);
		border-radius: 0.65rem;
		background: var(--color-surface-inset);
	}
	.profile-chip span {
		color: var(--color-text-muted);
		font-size: 0.56rem;
		letter-spacing: 0.16em;
		font-weight: 800;
	}
	.profile-chip strong {
		font-size: 0.76rem;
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
	.stage-panel,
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
	.tabs {
		display: grid;
		grid-template-columns: repeat(5, 1fr);
		border-bottom: 1px solid var(--color-surface-overlay);
		margin-bottom: 1rem;
	}
	.tabs button {
		border: 0;
		border-bottom: 2px solid transparent;
		background: transparent;
		color: var(--color-text-muted);
		padding: 0.65rem 0.2rem;
		cursor: pointer;
		font-size: 0.7rem;
		font-weight: 700;
	}
	.tabs button.active {
		color: var(--color-text-primary);
		border-color: var(--color-accent-signal);
	}
	.tabs span {
		margin-left: 0.2rem;
		color: var(--color-accent-signal);
	}
	.form-stack,
	.reference-stack {
		display: flex;
		flex-direction: column;
		gap: 0.85rem;
	}
	.form-stack label,
	.spec-row label {
		display: flex;
		flex-direction: column;
		gap: 0.38rem;
		color: var(--color-text-muted);
		font-size: 0.66rem;
		font-weight: 750;
		letter-spacing: 0.03em;
	}
	.form-stack small {
		color: var(--color-text-faint);
		font-weight: 500;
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
	textarea,
	select {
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
	textarea:hover,
	select:hover {
		border-color: var(--color-border-strong);
	}
	input:focus,
	textarea:focus,
	select:focus {
		border-color: var(--color-accent-signal);
		outline: 2px solid rgba(201, 255, 74, 0.12);
	}
	.reference-card {
		padding: 0.75rem;
		background: var(--color-surface-bg);
		border: 1px solid var(--color-border-strong);
		border-radius: 0.65rem;
	}
	.reference-title {
		display: flex;
		gap: 0.65rem;
		align-items: center;
	}
	.reference-title strong,
	.reference-title small {
		display: block;
	}
	.reference-title strong {
		font-size: 0.73rem;
	}
	.reference-title small {
		color: var(--color-text-faint);
		font-size: 0.62rem;
		margin-top: 0.15rem;
	}
	.file-type {
		display: grid;
		place-items: center;
		min-width: 2.6rem;
		height: 2rem;
		border-radius: 0.4rem;
		background: var(--color-surface-overlay);
		color: var(--color-brand-accent);
		font-size: 0.55rem;
		text-transform: uppercase;
		font-weight: 900;
	}
	.reference-meta {
		display: flex;
		gap: 0.4rem;
		margin: 0.65rem 0;
	}
	.reference-meta span {
		padding: 0.18rem 0.35rem;
		background: var(--color-surface-card);
		color: var(--color-text-muted);
		border-radius: 0.25rem;
		font-size: 0.55rem;
		text-transform: uppercase;
	}
	.check-row,
	.spend-approval {
		display: flex;
		gap: 0.55rem;
		align-items: flex-start;
		cursor: pointer;
	}
	.check-row input,
	.spend-approval input {
		width: 1rem;
		height: 1rem;
		accent-color: var(--color-accent-signal);
		flex: none;
		margin-top: 0.08rem;
	}
	.check-row strong,
	.check-row small,
	.spend-approval strong,
	.spend-approval small {
		display: block;
	}
	.check-row strong {
		font-size: 0.65rem;
	}
	.check-row small,
	.spend-approval small {
		color: var(--color-text-muted);
		font-size: 0.57rem;
		line-height: 1.4;
		margin-top: 0.12rem;
	}
	.stage-panel {
		display: flex;
		flex-direction: column;
	}
	.candidate-frame {
		aspect-ratio: 16/9;
		min-height: 280px;
		position: relative;
		overflow: hidden;
		border: 1px solid var(--color-border-strong);
		border-radius: 0.55rem;
		background: radial-gradient(circle at 50% 42%, var(--color-brand-primary) 0, var(--color-surface-bg) 33%, var(--color-surface-bg) 72%);
		box-shadow: 0 1rem 3rem rgba(0, 0, 0, 0.35);
	}
	.candidate-frame video {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: contain;
		background: var(--color-surface-bg);
	}
	.frame-grid {
		position: absolute;
		inset: 0;
		opacity: 0.16;
		background-image:
			linear-gradient(rgba(255, 255, 255, 0.16) 1px, transparent 1px),
			linear-gradient(90deg, rgba(255, 255, 255, 0.16) 1px, transparent 1px);
		background-size: 10% 10%;
		mask-image: linear-gradient(to bottom, transparent, black 30%, black 70%, transparent);
	}
	.signal {
		position: absolute;
		left: 50%;
		top: 50%;
		border: 1px solid rgba(201, 255, 74, 0.42);
		border-radius: 50%;
		transform: translate(-50%, -50%);
	}
	.signal-one {
		width: 62%;
		aspect-ratio: 1;
		box-shadow:
			0 0 5rem rgba(154, 71, 255, 0.34),
			inset 0 0 3rem rgba(201, 255, 74, 0.09);
	}
	.signal-two {
		width: 38%;
		aspect-ratio: 1;
		border-color: rgba(205, 182, 255, 0.55);
	}
	.channel-ident {
		position: absolute;
		inset: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		text-align: center;
		text-shadow: 0 0 2rem rgba(255, 255, 255, 0.22);
	}
	.channel-ident span {
		font-size: clamp(0.58rem, 1vw, 0.78rem);
		letter-spacing: 0.42em;
		color: var(--color-accent-signal);
		font-weight: 900;
	}
	.channel-ident strong {
		font-size: clamp(1.15rem, 2.8vw, 2.45rem);
		line-height: 0.95;
		letter-spacing: -0.04em;
		margin: 0.3rem 0;
	}
	.timecode {
		position: absolute;
		left: 0.75rem;
		right: 0.75rem;
		bottom: 0.6rem;
		display: flex;
		justify-content: space-between;
		color: rgba(255, 255, 255, 0.6);
		font-size: 0.5rem;
		letter-spacing: 0.13em;
	}
	.transport {
		display: grid;
		grid-template-columns: 1fr;
		gap: 0.45rem;
		margin: 0.65rem 0;
	}
	.transport button {
		border: 1px solid var(--color-surface-raised);
		color: var(--color-text-muted);
		background: var(--color-surface-inset);
		border-radius: 0.4rem;
		min-height: 2rem;
		font-size: 0.62rem;
	}
	.transport .play {
		color: var(--color-text-primary);
		font-weight: 700;
	}
	.transport button:disabled {
		opacity: 0.45;
	}
	.spec-row {
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: 0.55rem;
	}
	.spec-row select {
		padding: 0.5rem;
		font-size: 0.66rem;
	}
	.duration-control {
		grid-column: 1 / -1;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		padding: 0.7rem;
		border: 1px solid var(--color-surface-raised);
		border-radius: 0.62rem;
		background: var(--color-surface-bg);
	}
	.duration-control > div:first-child {
		display: flex;
		justify-content: space-between;
		align-items: center;
		color: var(--color-text-muted);
		font-size: 0.62rem;
		font-weight: 750;
	}
	.duration-control output {
		color: var(--color-accent-signal);
		font-size: 0.72rem;
		font-weight: 850;
	}
	.duration-control input[type='range'] {
		height: 0.34rem;
		padding: 0;
		border: 0;
		accent-color: var(--color-accent-signal);
		cursor: pointer;
	}
	.duration-presets {
		display: flex;
		gap: 0.35rem;
		flex-wrap: wrap;
	}
	.duration-presets button {
		flex: 1 1 auto;
		min-width: 2.8rem;
		border: 1px solid var(--color-border-strong);
		border-radius: 0.36rem;
		background: var(--color-surface-inset);
		color: var(--color-text-secondary);
		padding: 0.34rem 0.42rem;
		font-size: 0.55rem;
		font-weight: 800;
		cursor: pointer;
	}
	.duration-presets button.active {
		border-color: rgba(201, 255, 74, 0.45);
		background: rgba(201, 255, 74, 0.09);
		color: var(--color-accent-signal);
	}
	.duration-control small {
		color: var(--color-text-muted);
		font-size: 0.54rem;
	}
	.timeline {
		margin-top: auto;
		padding-top: 0.85rem;
	}
	.timeline-stages {
		display: flex;
		gap: 0.18rem;
		min-height: 3.5rem;
	}
	.timeline-stages > div {
		display: flex;
		min-width: 0;
		flex-direction: column;
		justify-content: space-between;
		gap: 0.28rem;
		padding: 0.48rem;
		border-radius: 0.42rem;
		background: rgba(110, 55, 185, 0.18);
		border-top: 0.28rem solid var(--color-brand-primary);
	}
	.timeline-stages > div.stage-tone-1 {
		background: rgba(201, 255, 74, 0.07);
		border-color: var(--color-accent-signal);
	}
	.timeline-stages > div.stage-tone-3 {
		background: rgba(181, 141, 255, 0.11);
		border-color: var(--color-brand-accent);
	}
	.timeline-stages span {
		color: var(--color-text-secondary);
		font-size: 0.5rem;
		font-weight: 800;
	}
	.timeline-stages strong {
		display: -webkit-box;
		overflow: hidden;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		color: var(--color-text-secondary);
		font-size: 0.54rem;
		line-height: 1.35;
	}
	.timeline-empty {
		margin: 0;
		padding: 0.65rem;
		border: 1px dashed var(--color-border-strong);
		border-radius: 0.5rem;
		color: var(--color-text-muted);
		font-size: 0.58rem;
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
	.review-grid {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 0.8rem;
		margin-top: 0.8rem;
	}
	.review-card {
		padding: 1rem;
		min-height: 225px;
		display: flex;
		flex-direction: column;
	}
	.review-card > p {
		color: var(--color-text-muted);
		font-size: 0.7rem;
		line-height: 1.55;
	}
	.qc-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.42rem;
	}
	.qc-list li {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		color: var(--color-text-muted);
		font-size: 0.64rem;
	}
	.qc-list li span {
		display: grid;
		place-items: center;
		width: 1rem;
		height: 1rem;
		border: 1px solid var(--color-border-strong);
		border-radius: 50%;
	}
	.qc-list li.passed {
		color: var(--color-accent-signal);
	}
	.qc-list li.passed span {
		border-color: rgba(201, 255, 74, 0.4);
		background: rgba(201, 255, 74, 0.08);
	}
	.fine-print {
		margin-top: auto !important;
		color: var(--color-text-faint) !important;
		font-size: 0.58rem !important;
	}
	.decision-actions {
		display: flex;
		gap: 0.5rem;
		flex-wrap: wrap;
		margin-top: 0.6rem;
	}
	.handoff-path {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		margin: 0.7rem 0;
	}
	.handoff-path span {
		border: 1px solid var(--color-surface-raised);
		border-radius: 0.35rem;
		padding: 0.35rem 0.45rem;
		color: var(--color-text-secondary);
		background: var(--color-surface-bg);
		font-size: 0.58rem;
	}
	.handoff-path i {
		color: var(--color-accent-signal);
		font-style: normal;
	}
	.ric-card :global(button) {
		width: 100%;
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
		.review-grid {
			grid-template-columns: 1fr 1fr;
		}
		.ric-card {
			grid-column: 1 / -1;
		}
	}
	@media (max-width: 780px) {
		.topbar {
			grid-template-columns: 1fr auto;
		}
		.topbar-center {
			display: none;
		}
		.system-state > span:not(.save-dot) {
			display: none;
		}
		main {
			width: min(100% - 1rem, 1560px);
			padding-top: 1rem;
		}
		.collaboration-bar {
			align-items: flex-start;
			flex-wrap: wrap;
		}
		.proposal-boundary {
			width: 100%;
			margin-left: 1rem;
			white-space: normal;
		}
		.conflict-cue {
			align-items: flex-start;
			flex-direction: column;
		}
		.conflict-cue button {
			margin-left: 0;
		}
		.page-intro {
			align-items: flex-start;
			flex-direction: column;
			gap: 0.8rem;
		}
		.workspace-grid,
		.workspace-grid.direction-mode,
		.review-grid {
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
		.stage-panel,
		.launch-panel {
			min-height: auto;
		}
		.launch-panel {
			display: flex;
			flex-direction: column;
		}
		.ric-card {
			grid-column: auto;
		}
		.candidate-frame {
			min-height: 0;
		}
		.spec-row {
			grid-template-columns: 1fr;
		}
		.qc-list {
			grid-template-columns: 1fr;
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
	.embedded-actions {
		display: flex;
		align-items: center;
		gap: 0.8rem;
	}
	.embedded-view-toggle {
		margin-left: auto;
		display: flex;
		align-items: center;
	}
	.btn-view-mode {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-secondary);
		border-radius: var(--radius-md);
		padding: 4px 10px;
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		gap: 5px;
		transition:
			background var(--duration-base) var(--ease-standard),
			color var(--duration-base) var(--ease-standard);
	}
	.btn-view-mode:hover {
		background: var(--color-surface-overlay);
		color: var(--color-text-primary);
		border-color: var(--color-border-strong);
	}
	.focus-header {
		position: sticky;
		top: 0;
		z-index: 20;
		display: flex;
		align-items: center;
		justify-content: space-between;
		min-height: 64px;
		padding: 0.6rem max(1rem, calc((100vw - 880px) / 2));
		border-bottom: 1px solid var(--color-border-subtle);
		background: rgba(8, 8, 11, 0.94);
		backdrop-filter: blur(18px);
	}
	.focus-brand,
	.focus-actions {
		display: flex;
		align-items: center;
		gap: 0.7rem;
	}
	.focus-brand {
		color: inherit;
		font-size: 1rem;
		text-decoration: none;
	}
	.focus-brand > span {
		display: grid;
		place-items: center;
		width: 40px;
		height: 40px;
		border-radius: 12px;
		background: var(--color-accent-signal);
		color: var(--color-text-inverse);
		font-weight: 900;
	}
	.save-state {
		color: var(--color-status-ok);
		font-size: 0.875rem;
	}
	.save-state.error {
		color: var(--color-status-danger);
	}
	.review-queue-link,
	.share-button,
	.episode-bar button,
	.episode-bar a,
	.quiet-button,
	.system-details button,
	.reference-tile details button {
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
	.review-queue-link {
		display: inline-flex;
		align-items: center;
		min-height: 44px;
		box-sizing: border-box;
		text-decoration: none;
	}
	.review-queue-link.compact {
		min-height: 36px;
		padding: 0.45rem 0.7rem;
		font-size: 0.72rem;
	}
	.share-button {
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
	}
	.share-button .collaboration-dot {
		flex: 0 0 auto;
		background: var(--color-status-warn);
	}
	.share-button .collaboration-dot.connected {
		background: var(--color-status-ok);
		box-shadow: 0 0 0.7rem rgba(88, 217, 149, 0.38);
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
	.focus-intro {
		padding: 2rem 0 1.4rem;
		text-align: center;
	}
	.kind-switch {
		display: inline-grid;
		grid-template-columns: 1fr 1fr;
		padding: 4px;
		border: 1px solid var(--color-border-strong);
		border-radius: 14px;
		background: var(--color-surface-inset);
	}
	.kind-switch button {
		min-width: 132px;
		min-height: 44px;
		border: 0;
		border-radius: 10px;
		background: transparent;
		color: var(--color-text-muted);
		font-size: 0.94rem;
		font-weight: 750;
		cursor: pointer;
	}
	.kind-switch button.active {
		background: var(--color-text-primary);
		color: var(--color-text-inverse);
	}
	.focus-intro h1 {
		margin: 1.1rem 0 0.45rem;
		font-size: clamp(2rem, 6vw, 3.3rem);
		letter-spacing: -0.055em;
	}
	.focus-intro p {
		margin: 0;
		color: var(--color-text-muted);
		font-size: 1rem;
		line-height: 1.55;
	}
	.episode-bar,
	.creative-card,
	.review-flow {
		border: 1px solid var(--color-border-strong);
		border-radius: 18px;
		background: var(--color-surface-inset);
		box-shadow: 0 18px 70px rgba(0, 0, 0, 0.28);
	}
	.episode-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		margin-bottom: 1rem;
		padding: 0.85rem;
	}
	.episode-bar > div {
		min-width: 0;
	}
	.episode-bar > div > span {
		display: block;
		color: var(--color-text-muted);
		font-size: 0.75rem;
		font-weight: 800;
		letter-spacing: 0.1em;
	}
	.episode-bar input {
		border: 0;
		background: transparent;
		padding: 0.25rem 0;
		font-size: 1rem;
		font-weight: 750;
	}
	.episode-bar nav {
		display: flex;
		gap: 0.45rem;
		flex-wrap: wrap;
		justify-content: flex-end;
	}
	.episode-bar a {
		display: grid;
		place-items: center;
		min-width: 70px;
		text-decoration: none;
	}
	.episode-bar a.active {
		border-color: var(--color-accent-signal);
		color: var(--color-accent-signal);
	}
	.creative-card {
		padding: clamp(1rem, 3vw, 1.5rem);
	}
	.focus-preview {
		position: relative;
		display: grid;
		place-items: center;
		aspect-ratio: 16/9;
		overflow: hidden;
		border: 1px solid var(--color-border-strong);
		border-radius: 14px;
		background: radial-gradient(circle at 50% 45%, var(--color-brand-primary), var(--color-surface-bg) 34%, var(--color-surface-bg) 75%);
	}
	.focus-preview video {
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
	.focus-preview > span {
		position: absolute;
		left: 1rem;
		bottom: 0.75rem;
		font-size: 0.75rem;
		letter-spacing: 0.08em;
	}
	.preview-glow {
		position: absolute;
		width: 35%;
		aspect-ratio: 1;
		border: 1px solid rgba(201, 255, 74, 0.5);
		border-radius: 50%;
		box-shadow: 0 0 80px rgba(176, 85, 255, 0.45);
	}
	.focus-preview p {
		position: relative;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.35rem;
		margin: 0;
	}
	.focus-preview p strong {
		font-size: clamp(1.4rem, 5vw, 2.8rem);
		letter-spacing: 0.12em;
	}
	.focus-preview p span {
		color: var(--color-accent-signal);
		font-size: 0.9rem;
	}
	.main-prompt {
		display: flex;
		flex-direction: column;
		gap: 0.55rem;
		margin-top: 1.35rem;
	}
	.main-prompt > span {
		font-size: 1.25rem;
		font-weight: 800;
	}
	.focus-shell input,
	.focus-shell textarea,
	.focus-shell select {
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
	.focus-shell select:focus-visible,
	.focus-shell button:focus-visible,
	.focus-shell a:focus-visible,
	.focus-shell summary:focus-visible {
		outline: 3px solid var(--color-accent-signal);
		outline-offset: 3px;
	}
	.main-prompt small,
	.section-heading p,
	.direction-drawer small {
		color: var(--color-text-muted);
		font-size: 0.875rem;
		line-height: 1.5;
	}
	.reference-tray {
		margin-top: 1.5rem;
		padding-top: 1.3rem;
		border-top: 1px solid var(--color-border-subtle);
	}
	.section-heading {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
	}
	.section-heading h2,
	.section-heading p {
		margin: 0;
	}
	.section-heading h2 {
		font-size: 1.05rem;
	}
	.section-heading > span,
	.section-heading > strong {
		color: var(--color-accent-signal);
		font-size: 0.95rem;
	}
	.upload-row {
		display: grid;
		grid-template-columns: minmax(150px, 0.35fr) 1fr;
		gap: 0.65rem;
		margin-top: 0.8rem;
	}
	.upload-row > label:first-child,
	.drawer-fields label,
	.create-panel > label {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		color: var(--color-text-muted);
		font-size: 0.875rem;
		font-weight: 700;
	}
	.upload-button {
		position: relative;
		display: grid;
		place-items: end stretch;
		cursor: pointer;
	}
	.upload-button input {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		opacity: 0;
	}
	.upload-button span {
		display: grid;
		place-items: center;
		min-height: 48px;
		border: 1px dashed var(--color-border-strong);
		border-radius: 10px;
		color: var(--color-text-primary);
		font-size: 0.95rem;
		font-weight: 750;
	}
	.upload-button:focus-within span {
		outline: 3px solid var(--color-accent-signal);
		outline-offset: 3px;
	}
	.reference-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
		gap: 0.7rem;
		margin-top: 0.9rem;
	}
	.reference-tile {
		overflow: hidden;
		border: 1px solid var(--color-surface-raised);
		border-radius: 12px;
		background: var(--color-surface-sunken);
	}
	.reference-tile > img,
	.reference-placeholder {
		width: 100%;
		aspect-ratio: 16/10;
		object-fit: cover;
		background: var(--color-surface-raised);
	}
	.reference-placeholder {
		display: grid;
		place-items: center;
		color: var(--color-brand-accent);
		text-transform: uppercase;
	}
	.reference-tile > div:not(.reference-placeholder) {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		padding: 0.65rem;
	}
	.reference-tile strong {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.9rem;
	}
	.reference-tile span {
		color: var(--color-text-muted);
		font-size: 0.82rem;
		text-transform: capitalize;
	}
	.reference-role {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		align-items: center;
		gap: 0.5rem;
		margin-top: 0.35rem;
	}
	.reference-role select {
		min-height: 44px;
		padding-block: 0.45rem;
		font-size: 0.875rem;
	}
	.rights-basis {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		margin-bottom: 0.75rem;
		font-size: 0.875rem;
		font-weight: 700;
	}
	.reference-tile details {
		border-top: 1px solid var(--color-border-subtle);
		padding: 0.65rem;
	}
	.reference-tile summary {
		min-height: 44px;
		cursor: pointer;
		font-size: 0.875rem;
		font-weight: 700;
	}
	.rights-check,
	.focus-approval {
		display: flex !important;
		flex-direction: row !important;
		align-items: flex-start;
		gap: 0.7rem !important;
	}
	.rights-check input,
	.focus-approval input {
		width: 22px;
		height: 22px;
		min-height: 22px;
		flex: none;
		accent-color: var(--color-accent-signal);
	}
	.direction-drawer,
	.system-details {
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
	.create-panel,
	.progress-card {
		margin-top: 1rem;
		padding: 1rem;
		border: 1px solid rgba(201, 255, 74, 0.25);
		border-radius: 12px;
		background: rgba(201, 255, 74, 0.035);
	}
	.create-panel {
		display: flex;
		flex-direction: column;
		gap: 0.85rem;
	}
	.focus-approval {
		min-height: 44px;
		cursor: pointer;
	}
	.focus-approval span {
		font-size: 0.95rem;
		font-weight: 700;
	}
	.progress-card {
		display: flex;
		align-items: center;
		gap: 0.7rem;
		flex-wrap: wrap;
	}
	.progress-card > div {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		margin-right: auto;
	}
	.progress-card .generation-progress,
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
	.review-flow {
		margin-top: 1rem;
		padding: 1.2rem;
	}
	.review-flow > div:first-child,
	.handoff-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.8rem;
	}
	.review-flow h2 {
		margin: 0;
	}
	.review-flow ul {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.6rem;
		padding: 0;
		list-style: none;
	}
	.review-flow li {
		display: flex;
		gap: 0.45rem;
		color: var(--color-text-muted);
		font-size: 0.875rem;
	}
	.review-flow li.passed {
		color: var(--color-status-ok);
	}
	.review-actions {
		display: flex;
		gap: 0.7rem;
		flex-wrap: wrap;
		margin: 1rem 0;
	}
	.system-details {
		padding: 0.8rem 1rem;
		color: var(--color-text-muted);
		font-size: 0.875rem;
	}
	.system-details summary {
		min-height: 44px;
		color: var(--color-text-muted);
		font-weight: 700;
		cursor: pointer;
	}
	.focus-main > footer {
		color: var(--color-text-muted);
		font-size: 0.875rem;
	}
	@media (max-width: 680px) {
		.focus-header {
			padding-inline: 0.75rem;
		}
		.save-state {
			font-size: 0.78rem;
		}
		.focus-main {
			width: min(100% - 1rem, 880px);
		}
		.episode-bar,
		.episode-bar nav {
			align-items: flex-start;
			flex-direction: column;
		}
		.upload-row,
		.two-fields,
		.review-flow ul {
			grid-template-columns: 1fr;
		}
		.kind-switch {
			width: 100%;
		}
		.kind-switch button {
			min-width: 0;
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
