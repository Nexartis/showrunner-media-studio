<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';

	import { Badge, Button } from '$lib/components/ui';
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
		type StudioDraft
	} from '$lib/local';
	import GenerationStatus from './GenerationStatus.svelte';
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

	type Section = 'brief' | 'direction' | 'references';
	type SaveState = 'loading' | 'saved' | 'saving' | 'error';
	type ReviewState = 'not_started' | 'approved' | 'rejected';
	type HandoffState = 'not_ready' | 'ready' | 'sending' | 'visible' | 'error';

	function initialDraft(): StudioDraft {
		const initial = createFixtureDraft();
		const requestedProject = page.url.searchParams.get('project')?.trim();
		return requestedProject && /^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/.test(requestedProject)
			? { ...initial, id: requestedProject }
			: initial;
	}

	let section = $state<Section>('brief');
	let draft = $state<StudioDraft>(initialDraft());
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
		conflicts: []
	});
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
			approvedMaxUsd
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
			references: value.references
		});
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

	function setCollaborativeField(field: StudioProposalField, value: string): void {
		if (field === 'prompt') draft.prompt = value;
		else draft.timingBeats = value;
		collaboration?.proposal.set(field, value);
		collaborationState = collaboration?.state ?? collaborationState;
	}

	function setDuration(seconds: number): void {
		const duration = Math.round(seconds);
		if (duration < MIN_STUDIO_DURATION_SECONDS || duration > MAX_STUDIO_DURATION_SECONDS) return;
		draft.durationSeconds = duration;
		spendApproved = false;
		spendApprovalFingerprint = '';
		announcement = `${duration} second output selected. Review the pacing plan before generating.`;
	}

	function applyThirtySecondScaffold(): void {
		draft.durationSeconds = MAX_STUDIO_DURATION_SECONDS;
		draft.timingBeats =
			'0–6s signal wake and visual premise · 6–16s musical build with one clear state change · 16–25s channel reveal and identity lock · 25–30s final channel hold and audio ring-out';
		spendApproved = false;
		spendApprovalFingerprint = '';
		announcement = 'A four-stage 30 second pacing scaffold is ready for your direction.';
	}

	function enableAdvancedPrompt(): void {
		draft.advancedPromptOverride = promptComposition.prompt;
		draft.advancedPromptEnabled = true;
		spendApproved = false;
		spendApprovalFingerprint = '';
	}

	function disableAdvancedPrompt(): void {
		draft.advancedPromptEnabled = false;
		draft.advancedPromptOverride = '';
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
				await local.open();
				persistenceMode = local.mode;
				const openJournal = async () => {
					recovery = await local.recoverInterrupted(draft.id);
					const restored = await local.loadDraft(draft.id);
					if (!active) return;
					if (restored) {
						draft = restored;
						announcement = 'Your last local draft was restored.';
					} else {
						draft = await local.saveDraft(draft, 0);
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
					initial: { prompt: draft.prompt, storyboard: draft.timingBeats }
				});
				collaboration.onStateChange((state) => {
					if (active) collaborationState = state;
				});
				collaboration.proposal.onChange((proposal) => {
					if (!active) return;
					if (proposal.prompt !== draft.prompt) draft.prompt = proposal.prompt;
					if (proposal.storyboard !== draft.timingBeats) draft.timingBeats = proposal.storyboard;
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
							trademarkCleared: checked,
							likenessCleared: checked,
							voiceCleared: checked,
							providerDisclosureAllowed: checked
						}
					}
				: reference
		);
	}

	function addReferenceSlot(): void {
		const id = `ref-${Date.now()}`;
		draft.references = [
			...draft.references,
			{
				id,
				kind: 'image',
				name: 'New reference',
				sourceLabel: 'Add source and rights record',
				rights: {
					ownership: 'pending',
					territory: 'restricted',
					trademarkCleared: false,
					likenessCleared: false,
					voiceCleared: false,
					providerDisclosureAllowed: false
				}
			}
		];
		section = 'references';
		announcement = 'A reference slot was added. Generation is locked until rights are complete.';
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
			const response = await fetch(`/api/generations/${job.id}`);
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
		await store.claimNext(draft.id);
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
		await store.claimNext(draft.id);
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
	<title>Production control · AI Music Video Show Media Studio</title>
</svelte:head>

<div class="studio-shell">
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
			<Badge status="success">Local-first</Badge>
		</div>
	</header>

	<main>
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
			<span class="proposal-boundary">Prompt + storyboard only · production truth stays locked</span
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
										oninput={(event) => setCollaborativeField('prompt', event.currentTarget.value)}
									></textarea>
									<small>Who or what changes on screen, and what is the observable end state?</small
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
								<textarea rows="16" bind:value={draft.advancedPromptOverride}></textarea>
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
							<pre>{promptComposition.prompt}</pre>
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
				{:else}
					<div class="reference-stack" role="tabpanel">
						{#each draft.references as reference (reference.id)}
							<article class="reference-card">
								<div class="reference-title">
									<span class="file-type">{reference.kind}</span>
									<div><strong>{reference.name}</strong><small>{reference.sourceLabel}</small></div>
								</div>
								<div class="reference-meta">
									<span>{reference.rights.ownership}</span><span>{reference.rights.territory}</span>
								</div>
								<label class="check-row"
									><input
										type="checkbox"
										checked={referenceRightsAreComplete(reference)}
										onchange={(event) =>
											setReferenceClearance(reference.id, event.currentTarget.checked)}
									/><span
										><strong>Rights & provider use cleared</strong><small
											>Ownership, trademark, likeness, voice, territory, and disclosure</small
										></span
									></label
								>
							</article>
						{/each}
						<Button variant="secondary" size="sm" onclick={addReferenceSlot}
							>+ Add reference slot</Button
						>
					</div>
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
						<div class="timecode"><span>PREVIEW PLACEHOLDER</span><span>MEDIA NOT READY</span></div>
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
						>Resolution<select bind:value={draft.resolution}
							><option value="1080p">1080p · 10-bit raw</option></select
						></label
					>
					<label
						>Frame<select bind:value={draft.aspectRatio}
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
						<p class="timeline-empty">Add consecutive timing ranges in Prompt to map the pacing.</p>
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
					<pre>{promptComposition.prompt}</pre>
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
						><small>This approval covers this exact brief revision and output specification.</small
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
					<Badge status={qcPassed ? 'success' : 'pending'}>{qcPassed ? 'Passed' : 'Waiting'}</Badge>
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
	</main>

	<div class="sr-only" aria-live="polite">{announcement}</div>
</div>

<style>
	:global(body) {
		background: #08080a;
	}
	.studio-shell {
		min-height: 100vh;
		color: #f8f7fb;
		background:
			radial-gradient(circle at 72% 0%, rgba(119, 68, 255, 0.13), transparent 30rem), #08080a;
		font-family: Inter, ui-sans-serif, system-ui, sans-serif;
	}
	.topbar {
		min-height: 66px;
		display: grid;
		grid-template-columns: 1fr minmax(18rem, 0.8fr) 1fr;
		align-items: center;
		gap: 1.5rem;
		padding: 0.7rem clamp(1rem, 3vw, 2.5rem);
		border-bottom: 1px solid #25232b;
		background: rgba(10, 10, 12, 0.92);
		position: sticky;
		top: 0;
		z-index: 20;
		backdrop-filter: blur(16px);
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
		color: #08080a;
		background: #c9ff4a;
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
		color: #817e8a;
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
		color: #77737f;
		font-size: 0.6rem;
		font-weight: 800;
		letter-spacing: 0.16em;
	}
	.eyebrow.accent {
		color: #c9ff4a;
	}
	.system-state {
		display: flex;
		justify-content: flex-end;
		align-items: center;
		gap: 0.6rem;
		color: #a5a2ab;
		font-size: 0.72rem;
	}
	.save-dot {
		width: 0.45rem;
		height: 0.45rem;
		border-radius: 50%;
		background: #55d990;
		box-shadow: 0 0 0.8rem rgba(85, 217, 144, 0.6);
	}
	.save-dot.saving {
		background: #f4c95d;
	}
	.save-dot.error {
		background: #ff6b7a;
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
		border: 1px solid #34313a;
		border-radius: 0.65rem;
		background: #121116;
		color: #918d98;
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
		color: #d9d6de;
	}
	.collaboration-bar > div > span:last-child {
		grid-column: 2;
	}
	.collaboration-dot {
		grid-row: 1 / 3;
		width: 0.48rem;
		height: 0.48rem;
		border-radius: 50%;
		background: #f4c95d;
	}
	.collaboration-bar.connected .collaboration-dot {
		background: #55d990;
		box-shadow: 0 0 0.7rem rgba(85, 217, 144, 0.5);
	}
	.collaboration-bar.attention .collaboration-dot {
		background: #ff6b7a;
	}
	.proposal-boundary {
		margin-left: auto;
		white-space: nowrap;
		color: #918d98;
	}
	.collaboration-bar button,
	.conflict-cue button {
		border: 1px solid #4a4652;
		border-radius: 0.4rem;
		background: transparent;
		color: #d9d6de;
		padding: 0.42rem 0.6rem;
		font: inherit;
		font-weight: 750;
		cursor: pointer;
	}
	.collaboration-bar button:focus-visible,
	.conflict-cue button:focus-visible {
		outline: 2px solid #c9ff4a;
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
		color: #9995a1;
		margin: 0;
		font-size: 0.88rem;
	}
	.profile-chip {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		padding: 0.72rem 0.9rem;
		border: 1px solid #302e36;
		border-radius: 0.65rem;
		background: #121116;
	}
	.profile-chip span {
		color: #9a96a1;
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
		border: 1px solid #29272f;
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
		color: #c9ff4a;
		background: rgba(201, 255, 74, 0.08);
		border: 1px solid rgba(201, 255, 74, 0.16);
		font-size: 0.59rem;
		font-weight: 900;
	}
	.readiness {
		color: #77737f;
		font-size: 0.62rem;
		font-weight: 800;
		text-transform: uppercase;
		letter-spacing: 0.1em;
	}
	.readiness.ready {
		color: #55d990;
	}
	.tabs {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		border-bottom: 1px solid #29272f;
		margin-bottom: 1rem;
	}
	.tabs button {
		border: 0;
		border-bottom: 2px solid transparent;
		background: transparent;
		color: #77737f;
		padding: 0.65rem 0.2rem;
		cursor: pointer;
		font-size: 0.7rem;
		font-weight: 700;
	}
	.tabs button.active {
		color: #fff;
		border-color: #c9ff4a;
	}
	.tabs span {
		margin-left: 0.2rem;
		color: #c9ff4a;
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
		color: #aaa6b0;
		font-size: 0.66rem;
		font-weight: 750;
		letter-spacing: 0.03em;
	}
	.form-stack small {
		color: #66626d;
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
		color: #96919c;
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
		border: 1px solid #3d3945;
		border-radius: 999px;
		color: #c8c2ce;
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
		border: 1px solid #2e2b34;
		border-radius: 0.6rem;
		background: #0e0e11;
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
		color: #9a95a1;
		font-size: 0.56rem;
	}
	.meter-track {
		height: 0.38rem;
		overflow: hidden;
		border-radius: 999px;
		background: #242129;
	}
	.meter-track span {
		display: block;
		height: 100%;
		min-width: 0.2rem;
		border-radius: inherit;
		background: linear-gradient(90deg, #7538ce, #c9ff4a);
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
		border: 1px solid #2d2a33;
		border-radius: 0.65rem;
		background: rgba(11, 11, 14, 0.76);
		color: #aaa6b0;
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
		color: #c9ff4a;
		font-size: 0.56rem;
	}
	.prompt-field em {
		margin-left: auto;
		color: #c9ff4a;
		font-size: 0.5rem;
		font-style: normal;
		text-transform: uppercase;
		letter-spacing: 0.08em;
	}
	.prompt-field small,
	.stage-helper small {
		color: #716d77;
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
		border: 1px solid #494250;
		border-radius: 0.4rem;
		background: #18151d;
		color: #d9c9ef;
		padding: 0.4rem 0.55rem;
		font-size: 0.57rem;
		font-weight: 750;
		cursor: pointer;
	}
	.stage-helper button {
		white-space: nowrap;
		border-color: rgba(201, 255, 74, 0.28);
		color: #dfff8d;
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
		border: 1px solid #302d35;
		border-radius: 999px;
		color: #77727e;
		font-size: 0.52rem;
	}
	.prompt-checklist div.complete {
		border-color: rgba(85, 217, 144, 0.28);
		color: #a9e9c7;
	}
	.prompt-checklist div.invalid {
		border-color: rgba(255, 95, 116, 0.35);
		color: #ff9baa;
	}
	.prompt-issues {
		display: flex;
		flex-direction: column;
		gap: 0.28rem;
		padding: 0.62rem 0.7rem;
		border: 1px solid rgba(255, 95, 116, 0.35);
		border-radius: 0.55rem;
		background: rgba(255, 95, 116, 0.07);
		color: #ffb0bb;
		font-size: 0.57rem;
		line-height: 1.45;
	}
	.exact-prompt,
	.launch-request {
		border: 1px solid #302d35;
		border-radius: 0.6rem;
		background: #0c0c0f;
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
		color: #9a95a1;
		font-size: 0.54rem;
	}
	.exact-prompt summary > span:last-child,
	.launch-request summary > span:last-child {
		color: #a9e9c7;
		font-size: 0.56rem;
		font-weight: 800;
	}
	.exact-prompt summary > span.warning,
	.launch-request summary > span:not(.ready) {
		color: #f4c95d;
	}
	.exact-prompt pre,
	.launch-request pre {
		max-height: 16rem;
		margin: 0;
		padding: 0.75rem;
		overflow: auto;
		border-top: 1px solid #26232b;
		white-space: pre-wrap;
		color: #c9c4ce;
		font:
			0.58rem/1.55 ui-monospace,
			SFMono-Regular,
			Menlo,
			monospace;
	}
	.exact-prompt p {
		margin: 0;
		padding: 0 0.75rem 0.7rem;
		color: #6e6974;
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
		color: #f4d683;
		font-size: 0.68rem;
	}
	.conflict-cue span {
		color: #aaa6b0;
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
		border: 1px solid #33313a;
		border-radius: 0.55rem;
		background: #0d0d10;
		color: #f5f4f7;
		padding: 0.65rem 0.7rem;
		font-size: 0.76rem;
		line-height: 1.5;
		resize: vertical;
	}
	input:hover,
	textarea:hover,
	select:hover {
		border-color: #47444f;
	}
	input:focus,
	textarea:focus,
	select:focus {
		border-color: #a7d938;
		outline: 2px solid rgba(201, 255, 74, 0.12);
	}
	.reference-card {
		padding: 0.75rem;
		background: #0e0e11;
		border: 1px solid #2c2a32;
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
		color: #74707a;
		font-size: 0.62rem;
		margin-top: 0.15rem;
	}
	.file-type {
		display: grid;
		place-items: center;
		min-width: 2.6rem;
		height: 2rem;
		border-radius: 0.4rem;
		background: #27232d;
		color: #d4b8ff;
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
		background: #1c1b20;
		color: #8f8a96;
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
		accent-color: #c9ff4a;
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
		color: #77737f;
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
		border: 1px solid #3d3847;
		border-radius: 0.55rem;
		background: radial-gradient(circle at 50% 42%, #42178d 0, #150929 33%, #050508 72%);
		box-shadow: 0 1rem 3rem rgba(0, 0, 0, 0.35);
	}
	.candidate-frame video {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: contain;
		background: #050508;
	}
	.frame-grid {
		position: absolute;
		inset: 0;
		opacity: 0.16;
		background-image:
			linear-gradient(rgba(255, 255, 255, 0.16) 1px, transparent 1px),
			linear-gradient(90deg, rgba(255, 255, 255, 0.16) 1px, transparent 1px);
		background-size: 10% 10%;
		mask-image: linear-gradient(to bottom, transparent, #000 30%, #000 70%, transparent);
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
		color: #c9ff4a;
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
		border: 1px solid #302e36;
		color: #8f8b95;
		background: #111115;
		border-radius: 0.4rem;
		min-height: 2rem;
		font-size: 0.62rem;
	}
	.transport .play {
		color: #fff;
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
		border: 1px solid #302d35;
		border-radius: 0.62rem;
		background: #0e0e11;
	}
	.duration-control > div:first-child {
		display: flex;
		justify-content: space-between;
		align-items: center;
		color: #aaa6b0;
		font-size: 0.62rem;
		font-weight: 750;
	}
	.duration-control output {
		color: #dfff8d;
		font-size: 0.72rem;
		font-weight: 850;
	}
	.duration-control input[type='range'] {
		height: 0.34rem;
		padding: 0;
		border: 0;
		accent-color: #c9ff4a;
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
		border: 1px solid #38343f;
		border-radius: 0.36rem;
		background: #151419;
		color: #a7a2ac;
		padding: 0.34rem 0.42rem;
		font-size: 0.55rem;
		font-weight: 800;
		cursor: pointer;
	}
	.duration-presets button.active {
		border-color: rgba(201, 255, 74, 0.45);
		background: rgba(201, 255, 74, 0.09);
		color: #dcff8a;
	}
	.duration-control small {
		color: #9a95a1;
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
		border-top: 0.28rem solid #6e37b9;
	}
	.timeline-stages > div.stage-tone-1 {
		background: rgba(201, 255, 74, 0.07);
		border-color: #c9ff4a;
	}
	.timeline-stages > div.stage-tone-3 {
		background: rgba(181, 141, 255, 0.11);
		border-color: #b58dff;
	}
	.timeline-stages span {
		color: #a49faa;
		font-size: 0.5rem;
		font-weight: 800;
	}
	.timeline-stages strong {
		display: -webkit-box;
		overflow: hidden;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		color: #d2ced6;
		font-size: 0.54rem;
		line-height: 1.35;
	}
	.timeline-empty {
		margin: 0;
		padding: 0.65rem;
		border: 1px dashed #37333d;
		border-radius: 0.5rem;
		color: #7b7681;
		font-size: 0.58rem;
	}
	.mode-card {
		border: 1px solid #3d354a;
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
		color: #8c8792;
		font-size: 0.65rem;
		line-height: 1.5;
		margin: 0.6rem 0 0;
	}
	.mode-light {
		width: 0.52rem;
		height: 0.52rem;
		background: #c9ff4a;
		border-radius: 50%;
		box-shadow: 0 0 0.8rem #c9ff4a;
	}
	.quote {
		margin: 1rem 0;
		border-top: 1px solid #2b2931;
		border-bottom: 1px solid #2b2931;
	}
	.quote div {
		display: flex;
		justify-content: space-between;
		padding: 0.65rem 0;
		border-bottom: 1px solid #232129;
		font-size: 0.68rem;
	}
	.quote div:last-child {
		border: 0;
	}
	.quote span {
		color: #817d87;
	}
	.quote strong {
		font-size: 0.7rem;
	}
	.quote strong.locked {
		color: #f4c95d;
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
		background: #c9ff4a !important;
		color: #090a08 !important;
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
		border: 1px solid #36323d;
		border-radius: 0.6rem;
		background: #0d0d10;
	}
	.job-card > div {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
	}
	.job-card span {
		color: #918d98;
		font-size: 0.6rem;
	}
	.job-card code {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		color: #9e98a5;
		font-size: 0.57rem;
		padding: 0.45rem 0;
	}
	.warning-copy {
		color: #f0c76b;
		font-size: 0.62rem;
		line-height: 1.5;
	}
	.recovery-summary {
		margin-top: 0.8rem;
		display: flex;
		justify-content: space-between;
		color: #77737f;
		font-size: 0.6rem;
	}
	.recovery-summary strong {
		color: #a9a5ae;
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
		color: #8d8994;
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
		color: #77737f;
		font-size: 0.64rem;
	}
	.qc-list li span {
		display: grid;
		place-items: center;
		width: 1rem;
		height: 1rem;
		border: 1px solid #3c3942;
		border-radius: 50%;
	}
	.qc-list li.passed {
		color: #b9ed80;
	}
	.qc-list li.passed span {
		border-color: rgba(201, 255, 74, 0.4);
		background: rgba(201, 255, 74, 0.08);
	}
	.fine-print {
		margin-top: auto !important;
		color: #66626d !important;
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
		border: 1px solid #34313a;
		border-radius: 0.35rem;
		padding: 0.35rem 0.45rem;
		color: #b5b1bb;
		background: #0c0c0f;
		font-size: 0.58rem;
	}
	.handoff-path i {
		color: #c9ff4a;
		font-style: normal;
	}
	.ric-card :global(button) {
		width: 100%;
	}
	footer {
		display: flex;
		justify-content: space-between;
		align-items: center;
		color: #66626d;
		font-size: 0.6rem;
		padding: 1.2rem 0.2rem 0;
	}
	footer i {
		display: inline-block;
		width: 0.4rem;
		height: 0.4rem;
		background: #55d990;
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
</style>
