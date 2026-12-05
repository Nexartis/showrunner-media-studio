<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import {
		finalReviewSchema,
		type CompilationDraft,
		type CompilationDraftClip,
		type FinalReview
	} from '$lib/compilation/draft';
	import {
		createBlankFinalReview,
		evaluateFinalReview,
		resolveAllHolds,
		type FinalReviewReadiness
	} from '$lib/compilation/final-review';
	import {
		MEDIA_COMPILATION_TRANSITIONS,
		type MediaCompilationTransitionType
	} from '$lib/media/compilation';
	import { resolve } from '$app/paths';
	import { Button } from '$lib/components/ui';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';

	interface FinalizeResult {
		ok: boolean;
		compilationId?: string;
		artifact?: {
			artifactUri?: string;
			outputPath: string;
			sha256: string;
			byteLength: number;
			totalDurationSeconds: number;
		};
		readiness?: FinalReviewReadiness;
		playlistHandoff?: unknown;
		handoffPath?: string;
		playlist?: { status: string; requires: string[]; message: string };
		error?: string;
		message?: string;
	}

	interface FinalWheelEvidence {
		projectId?: string | null;
		compilationId?: string | null;
		finalizedAt?: string | null;
		artifact?: {
			artifactUri?: string | null;
			sha256?: string | null;
			byteLength?: number | null;
			totalDurationSeconds?: number | null;
		} | null;
	}

	interface Props {
		open: boolean;
		draft: CompilationDraft;
		projectId: string;
		revision: number;
		finalReview: FinalReview | null;
		busy?: boolean;
		onClose: () => void;
		onApplyClips: (clips: CompilationDraftClip[]) => void;
		onSave: (review: FinalReview) => Promise<void>;
		onFinalize: (review: FinalReview) => Promise<FinalizeResult>;
	}

	let {
		open,
		draft,
		projectId,
		revision,
		finalReview,
		busy = false,
		onClose,
		onApplyClips,
		onSave,
		onFinalize
	}: Props = $props();

	const ROLES = ['operator', 'curator'] as const;
	const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
	let dialogEl = $state<HTMLDialogElement | null>(null);
	// The parent keys this component by project/revision/open, so these are
	// deliberate mount-time snapshots rather than live prop references.
	// svelte-ignore state_referenced_locally
	let localReview = $state<FinalReview | null>(
		finalReview ? clone(finalReview) : createBlankFinalReview(draft)
	);
	// svelte-ignore state_referenced_locally
	let localClips = $state<CompilationDraftClip[]>(clone(draft.clips));
	let actionBusy = $state(false);
	let error = $state('');
	let result = $state<FinalizeResult | null>(null);
	// The final-wheel evidence for this project, independent of the in-session
	// finalize result. Once a wheel exists the Open/Download control stays
	// available even if the result state was cleared by a remount.
	let persistedWheel = $state<FinalWheelEvidence | null>(null);

	const localDraft = $derived<CompilationDraft>({ ...draft, clips: localClips });
	const readiness = $derived(localReview ? evaluateFinalReview(localDraft, localReview) : null);
	const unresolvedHolds = $derived(
		localReview
			? localDraft.clips.flatMap((clip) =>
					(clip.holdReasons ?? [])
						.filter(
							(reason) =>
								!localReview?.holdResolutions.some(
									(row) => row.clipId === clip.id && row.reason === reason
								)
						)
						.map((reason) => ({ clip, reason }))
				)
			: []
	);

	$effect(() => {
		if (!open) {
			if (dialogEl?.open) dialogEl.close();
			return;
		}
		if (!dialogEl?.open) dialogEl?.showModal();
	});

	function close(): void {
		if (dialogEl?.open) dialogEl.close();
		onClose();
	}

	function patchReview(patch: Partial<FinalReview>): void {
		if (!localReview) return;
		localReview = { ...localReview, ...patch };
	}

	function patchApproval(
		role: 'operator' | 'curator',
		patch: Partial<FinalReview['operator']>
	): void {
		if (!localReview) return;
		const current = localReview[role];
		const next = { ...current, ...patch };
		if (patch.decision && patch.decision !== current.decision) {
			next.decidedAt = patch.decision === 'pending' ? null : new Date().toISOString();
		}
		localReview = { ...localReview, [role]: next };
	}

	function patchMastering(patch: Partial<FinalReview['audioMastering']>): void {
		if (!localReview) return;
		localReview = {
			...localReview,
			audioMastering: { ...localReview.audioMastering, ...patch }
		};
	}

	/**
	 * A delivery standard is a pair: the named standard and the numeric LUFS
	 * target the renderer reads. Writing only `targetStandard` left the render at
	 * -14 LUFS for a broadcast selection, so both move together here.
	 */
	function setDeliveryStandard(standard: 'streaming' | 'broadcast-tv'): void {
		patchMastering({
			targetStandard: standard,
			targetLufs: standard === 'broadcast-tv' ? -23 : -14
		});
	}

	function basename(value: string | undefined | null): string {
		if (!value) return '';
		const parts = value.split(/[\\/]/u).filter(Boolean);
		return parts.at(-1) ?? value;
	}

	function humanizeBytes(bytes: number): string {
		if (!Number.isFinite(bytes) || bytes < 0) return 'size unavailable';
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
		if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
		return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
	}

	const truePeak = $derived(localReview?.audioMastering.truePeakDbtp ?? -2);
	const truePeakValid = $derived(Number.isFinite(truePeak) && truePeak >= -6 && truePeak <= 0);
	const wheelPath = $derived(result?.artifact?.outputPath ?? '');
	const wheelName = $derived(basename(wheelPath) || 'master.mp4');
	const wheelStreamHref = $derived(
		wheelPath ? `/api/compilation/stream?path=${encodeURIComponent(wheelPath)}` : ''
	);
	const handoffName = $derived(basename(result?.handoffPath ?? ''));
	let copyStatus = $state('');

	/** The artifact route keys on compilationId; the compiled URI carries it. */
	function compilationIdFrom(uri: string | null | undefined): string | null {
		if (!uri) return null;
		return uri.match(/media-compilation-[a-f0-9]{32}/u)?.[0] ?? null;
	}

	function wheelArtifactHref(compilationId: string | null): string {
		return compilationId
			? `/api/compilation/final-wheel/artifact?compilationId=${encodeURIComponent(compilationId)}`
			: '';
	}

	const resultCompilationId = $derived(
		result?.compilationId ?? compilationIdFrom(result?.artifact?.artifactUri)
	);
	const resultWheelHref = $derived(wheelArtifactHref(resultCompilationId) || wheelStreamHref);
	const persistedCompilationId = $derived(
		persistedWheel?.compilationId ?? compilationIdFrom(persistedWheel?.artifact?.artifactUri)
	);
	const persistedWheelName = $derived(
		basename(persistedWheel?.artifact?.artifactUri) || 'master.mp4'
	);
	const persistedWheelHref = $derived(wheelArtifactHref(persistedCompilationId));

	const PLAYLIST_STATUS_LABEL: Record<string, string> = {
		handoff_ready: 'Handoff ready',
		pending: 'Pending',
		blocked: 'Blocked'
	};
	const PLAYLIST_REQUIREMENT_LABEL: Record<string, string> = {
		showrunner_session: 'Showrunner session'
	};

	function playlistStatusLabel(status: string | undefined): string {
		if (!status) return 'Unknown';
		return PLAYLIST_STATUS_LABEL[status] ?? status.replaceAll('_', ' ');
	}

	function playlistRequirementLabel(requirement: string): string {
		return PLAYLIST_REQUIREMENT_LABEL[requirement] ?? requirement.replaceAll('_', ' ');
	}

	const playlistRequirements = $derived(
		(result?.playlist?.requires ?? []).map(playlistRequirementLabel)
	);

	function blockedRequirementCopy(requirements: string[]): string {
		return requirements.length > 0
			? requirements.join(', ')
			: 'the operator to open a Showrunner session';
	}

	const playlistStatusDetail = $derived.by(() => {
		const status = result?.playlist?.status;
		if (playlistRequirements.length > 0) {
			return `requires ${playlistRequirements.join(', ')}`;
		}
		if (status === 'handoff_ready') return '';
		if (status === 'pending') return 'waiting on the Showrunner session';
		return 'open a Showrunner session to continue';
	});

	const handoffHeadline = $derived.by(() => {
		const status = result?.playlist?.status;
		if (status === 'handoff_ready') {
			return 'Master wheel rendered · OCME playlist handoff ready';
		}
		if (status === 'pending') {
			return playlistRequirements.length > 0
				? `Master wheel rendered · OCME playlist handoff pending · waiting on ${playlistRequirements.join(', ')}`
				: 'Master wheel rendered · OCME playlist handoff pending';
		}
		return `Master wheel rendered · OCME playlist handoff blocked · requires ${blockedRequirementCopy(playlistRequirements)}`;
	});

	$effect(() => {
		if (!open || !projectId) return;
		const controller = new AbortController();
		fetch(`/api/compilation/final-wheel/latest?projectId=${encodeURIComponent(projectId)}`, {
			signal: controller.signal
		})
			.then(async (response) => {
				const data = (await response.json()) as {
					ok?: boolean;
					wheel?: FinalWheelEvidence | null;
				};
				if (!response.ok || data.ok === false) throw new Error('final wheel lookup failed');
				persistedWheel = data.wheel ?? null;
			})
			.catch(() => {
				if (controller.signal.aborted) return;
				persistedWheel = null;
			});
		return () => controller.abort();
	});

	async function copyPath(value: string, label: string): Promise<void> {
		if (!value) return;
		try {
			await navigator.clipboard.writeText(value);
			copyStatus = `${label} path copied.`;
		} catch {
			copyStatus = `${label} path could not be copied; select and copy it manually.`;
		}
	}

	function patchPlaylist(patch: Partial<FinalReview['playlist']>): void {
		if (!localReview) return;
		localReview = { ...localReview, playlist: { ...localReview.playlist, ...patch } };
	}

	function updateTransition(
		index: number,
		patch: { type?: string; durationSeconds?: number }
	): void {
		const next = localClips.map((clip, clipIndex) => {
			if (clipIndex !== index) return clip;
			const current = clip.transitionToNext ?? {
				type: 'dissolve' as MediaCompilationTransitionType,
				durationSeconds: 0.75
			};
			return {
				...clip,
				transitionToNext: {
					type: (patch.type ?? current.type) as MediaCompilationTransitionType,
					durationSeconds: patch.durationSeconds ?? current.durationSeconds
				}
			};
		});
		localClips = next;
		onApplyClips(next);
	}

	function resolveHolds(role: 'operator' | 'curator'): void {
		if (!localReview) return;
		localReview = resolveAllHolds(localDraft, localReview, role);
	}

	function parsedReview(): FinalReview | null {
		if (!localReview) return null;
		const parsed = finalReviewSchema.safeParse(localReview);
		if (!parsed.success) {
			error = parsed.error.issues.map((issue) => issue.message).join('; ');
			return null;
		}
		error = '';
		return parsed.data;
	}

	async function save(): Promise<void> {
		const review = parsedReview();
		if (!review) return;
		actionBusy = true;
		try {
			onApplyClips(localClips);
			await onSave(review);
			localReview = review;
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			actionBusy = false;
		}
	}

	async function finalize(): Promise<void> {
		const review = parsedReview();
		if (!review) return;
		actionBusy = true;
		result = null;
		try {
			onApplyClips(localClips);
			await onSave(review);
			result = await onFinalize(review);
			if (!result.ok) error = result.message || result.error || 'Finalization refused.';
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			actionBusy = false;
		}
	}

	function copyHandoff(): void {
		if (!result?.playlistHandoff) return;
		void navigator.clipboard.writeText(JSON.stringify(result.playlistHandoff, null, 2));
	}
</script>

<dialog
	bind:this={dialogEl}
	class="final-review-dialog"
	aria-label="Final review and export approval"
	oncancel={close}
>
	<div class="final-review-shell">
		<header class="final-review-header">
			<div>
				<p class="eyebrow">FINAL REVIEW · PROJECT {projectId} · REVISION {revision}</p>
				<h2>Final Sign-off</h2>
				<p class="lede">
					Review transitions, overlays, mastering and the OCME playlist before the master wheel is
					exported. Nothing is published from this screen.
				</p>
			</div>
			<button class="close" type="button" aria-label="Close final review" onclick={close}>
				<StudioIcon name="close" />
			</button>
		</header>

		{#if readiness}
			<div
				class="verdict"
				class:ready={readiness.ready}
				class:blocked={!readiness.ready}
				role="status"
			>
				<strong>{readiness.ready ? 'READY FOR FINAL EXPORT' : 'BLOCKED'}</strong>
				<span>
					{readiness.unresolvedHoldCount} unresolved holds ·
					{readiness.operatorApproved ? 'operator approved' : 'operator pending'} ·
					{readiness.curatorApproved ? 'curator approved' : 'curator pending'}
				</span>
				{#if readiness.blockers.length}
					<ul>
						{#each readiness.blockers.slice(0, 6) as blocker (blocker.code + (blocker.clipId ?? '') + (blocker.reason ?? ''))}
							<li>{blocker.message}</li>
						{/each}
					</ul>
				{/if}
			</div>
		{/if}

		<div class="final-review-grid">
			<section class="card" aria-label="Approvals">
				<h3>1 · Final Sign-off</h3>
				<div class="approval-grid">
					{#each ROLES as role (role)}
						<label class="field">
							<span>{role === 'operator' ? 'Operator' : 'Curator'} name</span>
							<input
								aria-label={`${role} name`}
								value={localReview?.[role].reviewerName ?? ''}
								oninput={(event) =>
									patchApproval(role, { reviewerName: event.currentTarget.value })}
							/>
						</label>
						<label class="field">
							<span>Decision</span>
							<select
								aria-label={`${role} decision`}
								value={localReview?.[role].decision ?? 'pending'}
								onchange={(event) =>
									patchApproval(role, {
										decision: event.currentTarget.value as 'pending' | 'approved' | 'needs_work'
									})}
							>
								<option value="pending">Pending</option>
								<option value="approved">Approved</option>
								<option value="needs_work">Needs work</option>
							</select>
						</label>
						<label class="field wide">
							<span>Note</span>
							<textarea
								rows="2"
								value={localReview?.[role].note ?? ''}
								oninput={(event) => patchApproval(role, { note: event.currentTarget.value })}
							></textarea>
						</label>
					{/each}
				</div>
			</section>

			<section class="card" aria-label="Review holds">
				<h3>2 · Review Holds</h3>
				<p class="hint">
					Every source hold must be explicitly resolved. Resolving a hold records who cleared it; it
					never rewrites the source media.
				</p>
				{#if unresolvedHolds.length === 0}
					<p class="ok-line">All source holds are resolved.</p>
				{:else}
					<ul class="hold-list">
						{#each unresolvedHolds as row (row.clip.id + row.reason)}
							<li>
								<strong>{row.clip.title}</strong>
								<span>{row.reason}</span>
							</li>
						{/each}
					</ul>
					<div class="row-actions">
						<Button variant="secondary" size="sm" onclick={() => resolveHolds('operator')}>
							Resolve as Operator
						</Button>
						<Button variant="secondary" size="sm" onclick={() => resolveHolds('curator')}>
							Resolve as Curator
						</Button>
					</div>
				{/if}
			</section>

			<section class="card wide" aria-label="Transitions">
				<h3>3 · Transitions</h3>
				<p class="hint">Each boundary is explicit. The last clip never carries a transition.</p>
				<div class="transition-list">
					{#each localClips.slice(0, -1) as clip, index (clip.id)}
						<div class="transition-row">
							<span class="transition-name">
								{index + 1} · {clip.title} → {localClips[index + 1]?.title}
							</span>
							<select
								aria-label={`Transition after ${clip.title}`}
								value={clip.transitionToNext?.type ?? 'dissolve'}
								onchange={(event) => updateTransition(index, { type: event.currentTarget.value })}
							>
								{#each MEDIA_COMPILATION_TRANSITIONS as transition (transition)}
									<option value={transition}>{transition}</option>
								{/each}
							</select>
							<label class="inline-field">
								<span>seconds</span>
								<input
									type="number"
									aria-label={`Transition duration after ${clip.title} in seconds`}
									min="0.1"
									max="10"
									step="0.05"
									value={clip.transitionToNext?.durationSeconds ?? 0.75}
									oninput={(event) =>
										updateTransition(index, {
											durationSeconds: Number(event.currentTarget.value)
										})}
								/>
							</label>
						</div>
					{/each}
				</div>
			</section>

			<section class="card" aria-label="Overlays and mastering">
				<h3>4 · Overlays and audio</h3>
				<label class="field">
					<span>Overlay treatment</span>
					<select
						value={localReview?.overlays.mode ?? 'preserve-source'}
						onchange={(event) =>
							patchReview({
								overlays: {
									...(localReview?.overlays ?? {
										mode: 'preserve-source',
										position: 'bottom-left',
										showPremiere: true
									}),
									mode: event.currentTarget.value as 'preserve-source' | 'add-labels'
								}
							})}
					>
						<option value="preserve-source">Preserve source branding</option>
						<option value="add-labels">Add draft lower-third labels</option>
					</select>
				</label>
				<label class="field">
					<span>Label position</span>
					<select
						value={localReview?.overlays.position ?? 'bottom-left'}
						onchange={(event) =>
							patchReview({
								overlays: {
									...(localReview?.overlays ?? {
										mode: 'preserve-source',
										position: 'bottom-left',
										showPremiere: true
									}),
									position: event.currentTarget.value as
										'bottom-left' | 'center' | 'bottom-right' | 'top-left'
								}
							})}
					>
						<option value="bottom-left">Bottom left</option>
						<option value="center">Center</option>
						<option value="bottom-right">Bottom right</option>
						<option value="top-left">Top left</option>
					</select>
				</label>
				<label class="check-field">
					<input
						type="checkbox"
						checked={localReview?.overlays.showPremiere ?? true}
						onchange={(event) =>
							patchReview({
								overlays: {
									...(localReview?.overlays ?? {
										mode: 'preserve-source',
										position: 'bottom-left',
										showPremiere: true
									}),
									showPremiere: event.currentTarget.checked
								}
							})}
					/>
					<span>Keep premiere markers</span>
				</label>
				<label class="check-field">
					<input
						type="checkbox"
						checked={localReview?.audioMastering.loudnessNormalize ?? true}
						onchange={(event) => patchMastering({ loudnessNormalize: event.currentTarget.checked })}
					/>
					<span>Normalize loudness</span>
				</label>
				<div class="two-up">
					<label class="field">
						<span>Target LUFS</span>
						<input
							type="number"
							min="-30"
							max="-9"
							step="0.5"
							value={localReview?.audioMastering.targetLufs ?? -14}
							oninput={(event) => patchMastering({ targetLufs: Number(event.currentTarget.value) })}
						/>
					</label>
					<label class="field">
						<span>True peak dBTP</span>
						<input
							type="number"
							min="-6"
							max="0"
							step="0.1"
							aria-invalid={truePeakValid ? undefined : 'true'}
							aria-describedby="true-peak-hint"
							value={truePeak}
							oninput={(event) =>
								patchMastering({ truePeakDbtp: Number(event.currentTarget.value) })}
						/>
					</label>
				</div>
				<p id="true-peak-hint" class="hint" class:error-hint={!truePeakValid}>
					True peak must stay between -6 and 0 dBTP; the server renderer carries the true-peak
					limit.
				</p>
				<label class="field">
					<span>Delivery standard</span>
					<select
						value={localReview?.audioMastering.targetStandard ?? 'streaming'}
						onchange={(event) =>
							setDeliveryStandard(event.currentTarget.value as 'streaming' | 'broadcast-tv')}
					>
						<option value="streaming">Streaming (-14 LUFS)</option>
						<option value="broadcast-tv">Broadcast TV (-23 LUFS)</option>
					</select>
				</label>
				<label class="field">
					<span>Encoder</span>
					<select
						value={localReview?.audioMastering.encoder ?? 'mac-hardware-h264'}
						onchange={(event) =>
							patchMastering({
								encoder: event.currentTarget.value as
									'mac-hardware-h264' | 'software-h264' | 'prores'
							})}
					>
						<option value="mac-hardware-h264">Apple VideoToolbox H.264</option>
						<option value="software-h264">Software H.264</option>
						<option value="prores">ProRes</option>
					</select>
				</label>
			</section>

			<section class="card" aria-label="OCME playlist">
				<h3>5 · OCME playlist</h3>
				<label class="field">
					<span>Playlist title</span>
					<input
						value={localReview?.playlist.title ?? draft.title}
						oninput={(event) => patchPlaylist({ title: event.currentTarget.value })}
					/>
				</label>
				<label class="field">
					<span>Genre</span>
					<input
						value={localReview?.playlist.genre ?? 'AI Music Video'}
						oninput={(event) => patchPlaylist({ genre: event.currentTarget.value })}
					/>
				</label>
				<label class="field wide">
					<span>Description</span>
					<textarea
						rows="2"
						value={localReview?.playlist.description ?? ''}
						oninput={(event) => patchPlaylist({ description: event.currentTarget.value })}
					></textarea>
				</label>
				<label class="check-field">
					<input
						type="checkbox"
						checked={localReview?.playlist.publishToBroadcaster ?? false}
						onchange={(event) =>
							patchPlaylist({ publishToBroadcaster: event.currentTarget.checked })}
					/>
					<span>Request broadcaster publication in the OCME handoff (executed by Showrunner)</span>
				</label>
				<p class="hint">
					This records the request only. The master wheel is rendered locally; the handoff creates
					the OCME playlist with ordered items, and the master wheel is linked only after the
					playlist returns its id and DID.
				</p>
			</section>
		</div>

		{#if error}
			<p class="error" role="alert">{error}</p>
		{/if}
		{#if result?.ok}
			<div class="result" role="status">
				<strong>{handoffHeadline}</strong>
				<div class="artifact-identity">
					<span class="mono artifact-name">{wheelName}</span>
					<span class="mono">SHA-256 {result.artifact?.sha256}</span>
					{#if result.artifact?.byteLength != null}
						<span class="mono">{humanizeBytes(result.artifact.byteLength)}</span>
					{/if}
				</div>
				<div class="artifact-actions">
					{#if resultWheelHref}
						<a
							class="artifact-link"
							href={resolve(resultWheelHref as '/')}
							target="_blank"
							rel="noreferrer"
						>
							Open master wheel
						</a>
						<a class="artifact-link" href={resolve(resultWheelHref as '/')} download={wheelName}
							>Download wheel</a
						>
						<Button variant="ghost" size="sm" onclick={() => void copyPath(wheelPath, 'Master')}
							>Copy absolute path</Button
						>
					{:else}
						<span class="hint">The renderer returned no streamable artifact path.</span>
					{/if}
				</div>
				<p>
					Playlist status: <strong>{playlistStatusLabel(result.playlist?.status)}</strong
					>{#if playlistStatusDetail}
						· {playlistStatusDetail}{/if}
				</p>
				{#if result.handoffPath}
					<div class="artifact-actions">
						<Button variant="secondary" size="sm" onclick={copyHandoff}>
							Copy playlist handoff JSON
						</Button>
						<span class="mono artifact-name"
							>{handoffName || 'showrunner-playlist-handoff.json'}</span
						>
						<Button
							variant="ghost"
							size="sm"
							onclick={() => void copyPath(result?.handoffPath ?? '', 'Handoff')}>Copy path</Button
						>
					</div>
				{/if}
				{#if copyStatus}<span class="hint" role="status">{copyStatus}</span>{/if}
			</div>
		{:else if persistedWheelHref}
			<div class="result result-persisted" role="status">
				<strong>Master wheel available for this compilation</strong>
				<div class="artifact-identity">
					<span class="mono artifact-name">{persistedWheelName}</span>
					{#if persistedWheel?.artifact?.sha256}
						<span class="mono">SHA-256 {persistedWheel.artifact.sha256}</span>
					{/if}
					{#if persistedWheel?.finalizedAt}
						<span class="mono">{persistedWheel.finalizedAt.slice(0, 10)}</span>
					{/if}
				</div>
				<div class="artifact-actions">
					<a
						class="artifact-link"
						href={resolve(persistedWheelHref as '/')}
						target="_blank"
						rel="noreferrer"
					>
						Open master wheel
					</a>
					<a
						class="artifact-link"
						href={resolve(persistedWheelHref as '/')}
						download={persistedWheelName}>Download wheel</a
					>
				</div>
			</div>
		{/if}

		<footer class="final-review-footer">
			<Button variant="secondary" onclick={close}>Close</Button>
			<Button variant="secondary" onclick={save} disabled={busy || actionBusy}>Save review</Button>
			<Button
				variant="primary"
				onclick={finalize}
				disabled={busy || actionBusy || !readiness?.ready}
			>
				{actionBusy ? 'Finalizing...' : 'Finalize and prepare OCME handoff'}
			</Button>
		</footer>
	</div>
</dialog>

<style>
	.final-review-dialog {
		width: min(1120px, calc(100vw - 2rem));
		max-height: calc(100vh - 2rem);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-xl);
		background: var(--color-surface-card);
		color: var(--color-text-primary);
		padding: 0;
		box-shadow: var(--shadow-lg);
	}
	.final-review-dialog::backdrop {
		background: var(--color-surface-scrim);
	}
	.final-review-shell {
		display: grid;
		gap: 1rem;
		padding: 1.25rem;
	}
	.final-review-header,
	.final-review-footer,
	.row-actions {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 0.75rem;
	}
	.final-review-header h2 {
		margin: 0.15rem 0;
		font-size: var(--text-2xl);
	}
	.eyebrow,
	.hint {
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}
	.lede {
		color: var(--color-text-secondary);
		max-width: 70ch;
	}
	.close {
		background: transparent;
		border: 0;
		color: var(--color-text-muted);
		cursor: pointer;
	}
	.verdict {
		display: grid;
		gap: 0.35rem;
		padding: 0.8rem 0.9rem;
		border-radius: var(--radius-lg);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-sunken);
	}
	.verdict.ready {
		border-color: var(--color-status-ok-border);
	}
	.verdict.blocked {
		border-color: var(--color-status-warn-border);
	}
	.verdict ul {
		margin: 0;
		padding-left: 1rem;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
	}
	.final-review-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.8rem;
		overflow: auto;
		max-height: calc(100vh - 18rem);
	}
	.card {
		display: grid;
		gap: 0.55rem;
		padding: 0.85rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-raised);
	}
	.card.wide {
		grid-column: 1 / -1;
	}
	.card h3 {
		margin: 0;
		font-size: var(--text-md);
	}
	.approval-grid,
	.two-up {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.5rem;
	}
	.field {
		display: grid;
		gap: 0.25rem;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}
	.field.wide {
		grid-column: 1 / -1;
	}
	.field input,
	.field select,
	.field textarea,
	.transition-row select,
	.inline-field input {
		width: 100%;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		padding: 0.4rem 0.5rem;
		font: inherit;
	}
	.check-field,
	.inline-field {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}
	.inline-field input {
		width: 5rem;
	}
	.transition-list {
		display: grid;
		gap: 0.35rem;
	}
	.transition-row {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 10rem 7rem;
		gap: 0.5rem;
		align-items: center;
	}
	.transition-name {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.hold-list {
		margin: 0;
		padding: 0;
		list-style: none;
		display: grid;
		gap: 0.35rem;
	}
	.hold-list li {
		display: grid;
		gap: 0.15rem;
		padding: 0.45rem;
		border-radius: var(--radius-md);
		background: var(--color-status-warn-soft);
		font-size: var(--text-xs);
	}
	.ok-line {
		color: var(--color-status-ok);
		font-size: var(--text-sm);
	}
	.error {
		color: var(--color-status-danger);
		background: var(--color-status-danger-soft);
		border: 1px solid var(--color-status-danger-border);
		border-radius: var(--radius-md);
		padding: 0.5rem;
	}
	.result {
		display: grid;
		gap: 0.3rem;
		padding: 0.7rem;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		font-size: var(--text-sm);
	}
	.mono {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		word-break: break-all;
	}
	.artifact-identity,
	.artifact-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
	}
	.artifact-name {
		font-weight: var(--weight-semibold);
	}
	.artifact-link {
		display: inline-flex;
		align-items: center;
		min-height: 44px;
		padding: 0.35rem 0.8rem;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
		text-decoration: none;
	}
	.artifact-link:hover {
		border-color: var(--color-accent-interactive);
	}
	.error-hint {
		color: var(--color-status-danger);
	}
	.final-review-footer {
		justify-content: flex-end;
	}
	@media (max-width: 760px) {
		.final-review-grid,
		.approval-grid,
		.two-up {
			grid-template-columns: 1fr;
		}
		.transition-row {
			grid-template-columns: 1fr;
		}
	}
</style>
