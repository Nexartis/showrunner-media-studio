<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import PublishingDelivery from './PublishingDelivery.svelte';
	import type { PublishingLaunchEvidence, RecordedLaunchEvidence } from '$lib/publishing/delivery';
	import {
		publishingReadiness,
		type PublishingRelease,
		type PublishingReviewStatus
	} from '$lib/publishing/release';
	interface Props {
		onDraftStateChange?: (state: { dirty: boolean; busy: boolean }) => void;
	}
	let { onDraftStateChange }: Props = $props();
	interface Take {
		id: string;
		slot: number;
		model: string;
		state: 'quoted' | 'starting' | 'processing' | 'ready' | 'failed';
		credits?: number;
		expiresAt?: string;
		prompt?: string;
		preview?: string;
		sha256?: string;
	}
	interface ReleaseView {
		artworkGenerationAvailable: boolean;
		artworkTakes: Take[];

		record: { projectId: string; revision: number; sha256: string };
		release: PublishingRelease;
		verifiedAt: string;
		releaseSha256: string;
		launchEvidence: RecordedLaunchEvidence[];
		media: {
			albumArtwork: string;
			tracks: Array<{ order: number; audio: string; artwork: string }>;
		};
	}
	interface Summary {
		projectId: string;
		title: string;
		artist: string;
		revision: number;
		totalTracks: number;
		readyTracks: number;
	}
	const statuses: PublishingReviewStatus[] = ['pending', 'approved', 'rejected'];
	let releases = $state<Summary[]>([]);
	let loaded = $state<ReleaseView | null>(null);
	let release = $state<PublishingRelease | null>(null);
	let baseline = $state('');
	let packagePath = $state('');
	let releaseSelection = $state('');
	let selected = $state(0);
	let selectedTakeId = $state('');
	let artworkPrompt = $state('');
	let loading = $state(true);

	let busy = $state(false);
	let error = $state('');
	let message = $state('');
	const dirty = $derived(release !== null && JSON.stringify(release) !== baseline);
	const readiness = $derived(release ? publishingReadiness(release) : null);
	const track = $derived(release?.tracks.find((item) => item.order === selected));
	const trackMedia = $derived(loaded?.media.tracks.find((media) => media.order === track?.order));
	const currentCover = $derived(selected === 0 ? release?.albumArtwork : track?.artwork);
	const currentUrl = $derived(selected === 0 ? loaded?.media.albumArtwork : trackMedia?.artwork);
	const coverTitle = $derived(track?.title ?? release?.title ?? 'Album cover');
	const takes = $derived((loaded?.artworkTakes ?? []).filter((take) => take.slot === selected));
	const alternates = $derived(
		takes.filter((take) => take.preview && take.sha256 !== currentCover?.sha256)
	);
	const selectedTake = $derived(alternates.find((take) => take.id === selectedTakeId));
	const previewUrl = $derived(selectedTake?.preview ?? currentUrl);
	const inProgress = $derived(
		[...takes].reverse().find((take) => ['quoted', 'starting', 'processing'].includes(take.state))
	);
	const failed = $derived(takes.at(-1)?.state === 'failed');
	const approved = $derived(
		release
			? [release.albumArtwork, ...release.tracks.map((item) => item.artwork)].filter(
					(cover) => cover.review === 'approved'
				).length
			: 0
	);
	const reviewGroups = [
		['listening', 'Listening'],
		['metadata', 'Metadata'],
		['rights', 'Rights'],
		['explicit', 'Content flag']
	] as const;
	$effect(() => {
		onDraftStateChange?.({ dirty, busy });
	});
	async function request(body?: unknown, query = '') {
		const response = await fetch(
			'/api/local/publishing' + query,
			body === undefined
				? {}
				: {
						method: 'PUT',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify(body)
					}
		);
		const data = await response.json();
		if (!response.ok || data.ok === false)
			throw Error(data.message ?? data.error ?? 'Publishing review could not be loaded.');
		return data;
	}
	async function refreshList() {
		const data = await request();
		releases = data.releases;
	}
	function apply(data: ReleaseView) {
		loaded = data;
		releaseSelection = data.record.projectId;
		release = structuredClone(data.release);
		baseline = JSON.stringify(data.release);
		selectCover(0);
	}
	async function openRelease(projectId: string) {
		if (dirty && !window.confirm('Discard the unsaved release edits and open the saved review?')) {
			releaseSelection = loaded?.record.projectId ?? '';
			return;
		}
		busy = true;
		error = '';
		message = '';
		try {
			apply(await request(undefined, '?projectId=' + encodeURIComponent(projectId)));
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			releaseSelection = loaded?.record.projectId ?? '';
			busy = false;
		}
	}
	async function importPackage(event: SubmitEvent) {
		event.preventDefault();
		if (dirty && !window.confirm('Discard the unsaved release edits and import a package?')) return;
		busy = true;
		error = '';
		message = '';
		try {
			apply(await request({ action: 'import', packagePath, expectedRevision: 0 }));
			await refreshList();
			message = 'Package files matched their checksums. Review the album and each track below.';
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			busy = false;
		}
	}
	async function save() {
		if (!release || !loaded) return;
		busy = true;
		error = '';
		message = '';
		const focus = selected;
		try {
			apply(
				await request({
					action: 'review',
					projectId: loaded.record.projectId,
					expectedRevision: loaded.record.revision,
					release: structuredClone($state.snapshot(release))
				})
			);
			selectCover(focus);
			await refreshList();
			message = 'Release review saved.';
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			busy = false;
		}
	}
	function selectCover(slot: number) {
		selected = slot;
		selectedTakeId = '';
		const title =
			slot === 0 ? release?.title : release?.tracks.find((item) => item.order === slot)?.title;
		artworkPrompt =
			'Square cover for “' +
			(title ?? 'Solunaria') +
			'” by DJ Squircle. Refined painted sleeve, midnight teal and warm amber, coastal Solunaria at blue hour. ' +
			(slot === 0
				? 'A single paper lantern on a quiet terrace by the Pacific. '
				: 'Choose one memorable visual motif that suggests the title. ') +
			'Strong thumbnail composition, generous margins, no logos or extra lettering.';
		const savedQuote = loaded?.artworkTakes?.find(
			(take) => take.slot === slot && take.state === 'quoted'
		);
		if (savedQuote?.prompt) artworkPrompt = savedQuote.prompt;
	}
	async function artworkAction(action: string, extra: Record<string, unknown> = {}) {
		if (!loaded || dirty || busy) return false;
		const slot = selected;
		const prior = selectedTakeId;
		const prompt = artworkPrompt;
		const projectId = loaded.record.projectId;
		busy = true;
		error = '';
		message = '';
		try {
			const data = (await request({
				action,
				projectId,
				expectedRevision: loaded.record.revision,
				slot,
				...extra
			})) as ReleaseView;
			apply(data);
			selectCover(slot);
			artworkPrompt = prompt;
			selectedTakeId = prior;
			if (action === 'artwork-poll') {
				const take = data.artworkTakes?.find((item) => item.id === extra.takeId);
				if (take?.state === 'ready') selectedTakeId = take.id;
				else if (take?.state === 'processing') message = 'The take is still processing.';
			}
			if (action === 'artwork-approve') {
				if (slot < (release?.tracks.length ?? 0)) selectCover(slot + 1);
				message = 'Artwork approval saved.';
			}
			return true;
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
			// Start records the exact quote before contacting Aethr. Reload that state when
			// the response is uncertain so recovery never creates a second quote.
			if (action === 'artwork-generate') {
				try {
					apply(await request(undefined, '?projectId=' + encodeURIComponent(projectId)));
					selectCover(slot);
					artworkPrompt = prompt;
				} catch (refreshError) {
					error += refreshError instanceof Error ? ' ' + refreshError.message : '';
				}
			}
			return false;
		} finally {
			busy = false;
		}
	}
	async function recordLaunchEvidence(evidence: PublishingLaunchEvidence) {
		if (!loaded || dirty || busy) return false;
		const focus = selected;
		busy = true;
		error = '';
		message = '';
		try {
			apply(
				await request({
					action: 'record-launch-evidence',
					projectId: loaded.record.projectId,
					expectedRevision: loaded.record.revision,
					evidence
				})
			);
			selectCover(focus);
			message = 'Launch observation saved.';
			return true;
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
			return false;
		} finally {
			busy = false;
		}
	}
	function metadataChanged() {
		if (track) track.review.metadata = 'pending';
	}
	function albumChanged() {
		if (release) release.review.metadata = 'pending';
	}
	function duration(seconds: number) {
		const minutes = Math.floor(seconds / 60);
		return (
			Math.floor(minutes / 60) +
			':' +
			String(minutes % 60).padStart(2, '0') +
			':' +
			String(Math.floor(seconds % 60)).padStart(2, '0')
		);
	}
	function beforeUnload(event: BeforeUnloadEvent) {
		if (dirty || busy) {
			event.preventDefault();
			event.returnValue = '';
		}
	}
	onMount(() => {
		void (async () => {
			try {
				await refreshList();
				if (releases.length)
					apply(
						await request(undefined, '?projectId=' + encodeURIComponent(releases[0].projectId))
					);
			} catch (cause) {
				error = cause instanceof Error ? cause.message : String(cause);
			} finally {
				loading = false;
			}
		})();
		return () => untrack(() => onDraftStateChange?.({ dirty: false, busy: false }));
	});
</script>

<svelte:window onbeforeunload={beforeUnload} />
<section class="publishing" aria-label="Publishing workspace">
	<header class="heading">
		<div>
			<h1>Artwork review</h1>
			{#if release}<p>{release.title} · {release.artist}</p>{/if}
		</div>
		<div class="heading-actions">
			{#if loaded}<span class="subtle"
					>Revision {loaded.record.revision}{dirty ? ' · Unsaved details' : ' · Saved'}</span
				>{/if}
			{#if loaded}<a href="#release-delivery">Release delivery</a>{/if}
			<button onclick={save} disabled={!dirty || busy}>Save details</button>
		</div>
	</header>
	{#if error}<p role="alert" class="banner error">{error}</p>{/if}
	{#if message}<p role="status" class="banner">{message}</p>{/if}
	{#if loading}<p role="status">Loading covers…</p>{/if}
	{#if release && loaded && readiness && currentCover && previewUrl}
		<div class="workspace">
			<aside class="queue" aria-label="Artwork queue">
				<div class="queue-heading">
					<h2>Covers</h2>
					<span>{approved} / {release.tracks.length + 1} approved</span>
				</div>
				<progress aria-label="Approved artwork" value={approved} max={release.tracks.length + 1}
				></progress>
				<div class="queue-list">
					<button
						class:active={selected === 0}
						aria-current={selected === 0 ? 'true' : undefined}
						onclick={() => selectCover(0)}
						disabled={busy}
					>
						<img src={loaded.media.albumArtwork} alt="" /><span>Album cover</span>
						{#if release.albumArtwork.review === 'approved'}<span
								class="check"
								aria-label="Approved">✓</span
							>{/if}
					</button>
					{#each release.tracks as item, index (item.order)}
						<button
							class:active={selected === item.order}
							aria-current={selected === item.order ? 'true' : undefined}
							onclick={() => selectCover(item.order)}
							disabled={busy}
						>
							<img src={loaded.media.tracks[index].artwork} alt="" loading="lazy" />
							<span><small>{String(item.order).padStart(2, '0')}</small> {item.title}</span>
							{#if item.artwork.review === 'approved'}<span class="check" aria-label="Approved"
									>✓</span
								>{/if}
						</button>
					{/each}
				</div>
			</aside>
			<div class="review">
				<div class="stage">
					<a
						class="image-frame"
						href={previewUrl}
						target="_blank"
						rel="noopener noreferrer"
						aria-label={'Open full-size artwork for ' + coverTitle}
					>
						<img src={previewUrl} alt={coverTitle + (selectedTake ? ' artwork take' : ' cover')} />
					</a>
					<div class="decision">
						<div class="pager">
							<button
								onclick={() => selectCover(selected - 1)}
								disabled={busy || selected === 0}
								aria-label="Previous cover">←</button
							>
							<span>{selected + 1} / {release.tracks.length + 1}</span>
							<button
								onclick={() => selectCover(selected + 1)}
								disabled={busy || selected === release.tracks.length}
								aria-label="Next cover">→</button
							>
						</div>
						<p class="eyebrow">
							{selected === 0 ? 'Album cover' : 'Track ' + String(selected).padStart(2, '0')}
						</p>
						<h2>{coverTitle}</h2>
						<p
							class:check={!selectedTake && currentCover.review === 'approved'}
							class="cover-status"
						>
							{selectedTake
								? selectedTake.model + ' · saved take'
								: currentCover.review === 'approved'
									? 'Approved'
									: currentCover.review === 'rejected'
										? 'Changes requested'
										: 'Awaiting artwork approval'}
						</p>
						{#if alternates.length}
							<div class="takes" aria-label="Artwork takes">
								<button
									onclick={() => (selectedTakeId = '')}
									aria-pressed={!selectedTake}
									disabled={busy}>Current cover</button
								>
								{#each alternates as take, index (take.id)}
									<button
										onclick={() => (selectedTakeId = take.id)}
										aria-pressed={selectedTakeId === take.id}
										disabled={busy}
									>
										<img src={take.preview} alt="" />{take.model === 'Original cover'
											? 'Original'
											: 'Take ' + (index + 1)}
									</button>
								{/each}
							</div>
						{/if}
						<button
							class="primary"
							disabled={busy || dirty || (!selectedTake && currentCover.review === 'approved')}
							onclick={() =>
								artworkAction('artwork-approve', selectedTake ? { takeId: selectedTake.id } : {})}
						>
							{selectedTake
								? 'Approve and use take'
								: currentCover.review === 'approved'
									? 'Artwork approved'
									: selected < release.tracks.length
										? 'Approve and next'
										: 'Approve artwork'}
						</button>
						{#if dirty}<p class="subtle">Save your detail edits to continue artwork review.</p>{/if}
						<details class="generate" open={Boolean(inProgress)}>
							<summary>Generate a new take</summary>
							{#if !loaded.artworkGenerationAvailable}
								<p>AethrMusik artwork generation is unavailable on this Studio.</p>
							{:else if inProgress?.state === 'processing'}
								<p>{inProgress.model} is generating your cover.</p>
								<button
									disabled={busy || dirty}
									onclick={() => artworkAction('artwork-poll', { takeId: inProgress?.id })}
									>Check progress</button
								>
							{:else if inProgress?.state === 'starting'}
								<p>AethrMusik has not confirmed the submission yet. Retry uses the same quote.</p>
								<button
									disabled={busy || dirty}
									onclick={() =>
										artworkAction('artwork-generate', {
											takeId: inProgress?.id,
											credits: inProgress?.credits
										})}>Retry submission</button
								>
							{:else}
								<label for="cover-direction"
									>Direction<textarea
										id="cover-direction"
										rows="4"
										maxlength="2500"
										bind:value={artworkPrompt}
										disabled={busy}></textarea></label
								>
								{#if failed}<p>The previous take did not complete.</p>{/if}
								<div class="generate-actions">
									<button
										disabled={busy || dirty || artworkPrompt.trim().length < 10}
										onclick={() => artworkAction('artwork-quote', { prompt: artworkPrompt })}
										>{inProgress ? 'Refresh quote' : 'Get AethrMusik quote'}</button
									>
									{#if inProgress?.state === 'quoted' && artworkPrompt.trim() === inProgress.prompt}
										<button
											class="primary"
											disabled={busy || dirty}
											onclick={() =>
												artworkAction('artwork-generate', {
													takeId: inProgress?.id,
													credits: inProgress?.credits
												})}
										>
											Generate · {inProgress.credits} credits
										</button>
									{/if}
								</div>
							{/if}
						</details>
					</div>
				</div>
				{#key selected}
					{#if track && trackMedia}
						<details class="details">
							<summary>Track details and master</summary>
							<div class="details-body">
								<p>{track.artist} · {duration(track.audio.durationSeconds)}</p>
								<audio src={trackMedia.audio} controls preload="none"
									><track kind="captions" /></audio
								>
								<fieldset disabled={busy} oninput={metadataChanged}>
									<div class="field-grid">
										<label>Track title<input bind:value={track.title} /></label><label
											>Artist<input bind:value={track.artist} /></label
										><label>Genre<input bind:value={track.genre} /></label><label
											>Language<input
												bind:value={track.language}
												placeholder="Awaiting review"
											/></label
										>
									</div>
									<label
										>Tags<input
											value={track.tags.join(', ')}
											onchange={(event) => {
												if (track) {
													track.tags = event.currentTarget.value
														.split(',')
														.map((v) => v.trim())
														.filter(Boolean);
													metadataChanged();
												}
											}}
										/></label
									>
									<label
										>Description · English<textarea rows="3" bind:value={track.description.en}
										></textarea></label
									>
									<label
										>Description · Spanish<textarea rows="3" bind:value={track.description.es}
										></textarea></label
									>
									<div class="field-grid">
										<label
											>Content flag<select
												value={track.explicit === null
													? 'unknown'
													: track.explicit
														? 'explicit'
														: 'clean'}
												onchange={(event) => {
													if (track) {
														track.explicit =
															event.currentTarget.value === 'unknown'
																? null
																: event.currentTarget.value === 'explicit';
														track.review.explicit = 'pending';
														metadataChanged();
													}
												}}
												><option value="unknown">Awaiting review</option><option value="clean"
													>Clean</option
												><option value="explicit">Explicit</option></select
											></label
										><label
											>ISRC<input
												value={track.isrc ?? ''}
												onchange={(event) => {
													if (track) {
														track.isrc = event.currentTarget.value || null;
														metadataChanged();
													}
												}}
												placeholder="If already assigned"
											/></label
										>
									</div>
								</fieldset>
								<div class="review-grid">
									{#each reviewGroups as [key, label] (key)}<label
											>{label} review<select
												bind:value={track.review[key]}
												disabled={busy || (key === 'explicit' && track.explicit === null)}
												>{#each statuses as status (status)}<option value={status}>{status}</option
													>{/each}</select
											></label
										>{/each}<label
										>Artwork review<select bind:value={track.artwork.review} disabled={busy}
											>{#each statuses as status (status)}<option value={status}>{status}</option
												>{/each}</select
										></label
									>
								</div>
								<details class="custody">
									<summary>Master and artwork files</summary>
									<p>{track.audio.relativePath}</p>
									<p class="checksum">{track.audio.sha256}</p>
									<p>{track.artwork.relativePath}</p>
									<p class="subtle">
										Package checksums matched at import. Saving or downloading metadata checks the
										files again.
									</p>
								</details>
							</div>
						</details>
					{:else}
						<details class="details">
							<summary>Album details and release metadata</summary>
							<div class="details-body">
								<div class="album-fields">
									<label
										>Album title<input
											bind:value={release.title}
											oninput={albumChanged}
											disabled={busy}
										/></label
									>
									<label
										>Album artist<input
											bind:value={release.artist}
											oninput={albumChanged}
											disabled={busy}
										/></label
									>
									<label
										>Release date<input
											type="date"
											value={release.releaseDate ?? ''}
											onchange={(event) => {
												if (release) {
													release.releaseDate = event.currentTarget.value || null;
													albumChanged();
												}
											}}
											disabled={busy}
										/></label
									>
									<label
										>Album description · English<textarea
											rows="4"
											bind:value={release.description.en}
											oninput={albumChanged}
											disabled={busy}></textarea></label
									>
									<label
										>Album description · Spanish<textarea
											rows="4"
											bind:value={release.description.es}
											oninput={albumChanged}
											disabled={busy}></textarea></label
									>
									<label
										>Album metadata review<select
											bind:value={release.review.metadata}
											disabled={busy}
											>{#each statuses as status (status)}<option value={status}>{status}</option
												>{/each}</select
										></label
									>
									<label
										>Album artwork review<select
											bind:value={release.albumArtwork.review}
											disabled={busy}
											>{#each statuses as status (status)}<option value={status}>{status}</option
												>{/each}</select
										></label
									>
								</div>
							</div>
						</details>
					{/if}
				{/key}
			</div>
		</div>
		{#key loaded.record.projectId}
			<PublishingDelivery
				{release}
				projectId={loaded.record.projectId}
				revision={loaded.record.revision}
				releaseSha256={loaded.releaseSha256}
				evidence={loaded.launchEvidence}
				disabled={dirty || busy}
				onRecord={recordLaunchEvidence}
			/>
		{/key}
	{/if}
	<details class="package" open={!release && !loading}>
		<summary>Release packages</summary>
		<div class="package-body">
			{#if releases.length}
				<label
					>Saved release<select
						bind:value={releaseSelection}
						onchange={(event) => void openRelease(event.currentTarget.value)}
						disabled={busy}
					>
						{#each releases as summary (summary.projectId)}<option value={summary.projectId}
								>{summary.title}</option
							>{/each}
					</select></label
				>
			{/if}
			<form onsubmit={importPackage}>
				<label for="release-package">Release package manifest</label>
				<div class="import-controls">
					<input
						id="release-package"
						bind:value={packagePath}
						placeholder="Path to release-review.json"
						required
						disabled={busy}
					/>
					<button type="submit" disabled={busy || !packagePath.trim()}>Import package</button>
				</div>
			</form>
		</div>
	</details>
</section>

<style>
	.publishing {
		height: 100%;
		overflow: auto;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		padding: clamp(1rem, 2.5vw, 2.5rem);
	}
	.heading,
	.heading-actions,
	.queue-heading,
	.pager,
	.generate-actions,
	.import-controls {
		display: flex;
		align-items: center;
		gap: 0.65rem;
	}
	.heading,
	.queue-heading {
		justify-content: space-between;
	}
	.heading {
		align-items: flex-start;
		margin-bottom: 1.3rem;
	}
	h1,
	h2 {
		margin: 0;
		font-size: var(--text-2xl);
		line-height: 1.15;
	}
	p {
		margin: 0.45rem 0;
		line-height: 1.5;
	}
	.heading p,
	.subtle {
		color: var(--color-text-muted);
	}
	.eyebrow {
		color: var(--color-text-muted);
		text-transform: uppercase;
		letter-spacing: 0.12em;
		font-size: var(--text-xs);
		margin-top: 1.2rem;
	}
	.workspace {
		display: grid;
		grid-template-columns: minmax(10rem, 15rem) minmax(0, 1fr);
		gap: clamp(0.9rem, 2.5vw, 2rem);
		max-width: 100rem;
	}
	.queue {
		min-width: 0;
		border-right: 1px solid var(--color-border-subtle);
		padding-right: 0.8rem;
	}
	.queue-heading h2 {
		font-size: var(--text-base);
	}
	.queue-heading span,
	.pager span,
	small {
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}
	progress {
		width: 100%;
		margin: 0.55rem 0 0.75rem;
		accent-color: var(--color-accent-interactive);
	}
	.queue-list {
		display: grid;
		gap: 0.2rem;
		max-height: calc(100vh - 14rem);
		overflow: auto;
		scrollbar-width: thin;
	}
	.queue-list button {
		display: grid;
		grid-template-columns: 2.25rem minmax(0, 1fr) auto;
		gap: 0.55rem;
		align-items: center;
		text-align: left;
		min-height: 2.9rem;
		padding: 0.25rem 0.4rem;
	}
	.queue-list button:not(.active) {
		border-color: transparent;
		background: transparent;
	}
	.queue-list img,
	.takes img {
		width: 2.25rem;
		aspect-ratio: 1;
		object-fit: cover;
		border-radius: var(--radius-sm);
	}
	.queue-list .active,
	.takes button[aria-pressed='true'] {
		border-color: var(--color-accent-interactive);
	}
	.check {
		color: var(--color-status-ok);
	}
	.review,
	.decision {
		min-width: 0;
	}
	.stage {
		display: grid;
		grid-template-columns: minmax(0, 1.35fr) minmax(12rem, 0.65fr);
		gap: clamp(1rem, 3vw, 2.5rem);
		align-items: start;
	}
	.image-frame {
		display: block;
		width: 100%;
		max-width: 42rem;
		justify-self: center;
	}
	.image-frame img {
		display: block;
		width: 100%;
		aspect-ratio: 1;
		object-fit: contain;
		border-radius: var(--radius-md);
		background: var(--color-surface-raised);
	}
	.pager {
		justify-content: flex-end;
	}
	.cover-status {
		margin-bottom: 1rem;
		color: var(--color-text-muted);
	}
	.cover-status.check {
		color: var(--color-status-ok);
	}
	.takes {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
		margin: 0 0 0.9rem;
	}
	.takes button {
		display: flex;
		gap: 0.4rem;
		align-items: center;
	}
	.primary {
		background: var(--color-accent-interactive);
		color: var(--color-text-inverse);
		font-weight: 650;
	}
	button,
	input,
	textarea,
	select {
		font: inherit;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-sm);
		background: var(--color-surface-raised);
		color: var(--color-text-primary);
	}
	button {
		cursor: pointer;
		padding: 0.55rem 0.75rem;
		min-height: 2.25rem;
	}
	button:disabled {
		opacity: 0.52;
		cursor: default;
	}
	button:hover:not(:disabled) {
		border-color: var(--color-accent-interactive);
	}
	a,
	summary {
		color: var(--color-accent-interactive);
	}
	a:focus-visible,
	button:focus-visible,
	summary:focus-visible,
	input:focus-visible,
	select:focus-visible,
	textarea:focus-visible {
		outline: 2px solid var(--color-accent-interactive);
		outline-offset: 2px;
	}
	summary {
		cursor: pointer;
		font-weight: 600;
		line-height: 1.5;
	}
	.generate,
	.details,
	.package {
		margin-top: 1.2rem;
		padding-top: 0.85rem;
		border-top: 1px solid var(--color-border-subtle);
	}
	.details-body,
	.package-body,
	.album-fields {
		display: grid;
		gap: 0.75rem;
		padding-top: 0.85rem;
	}
	.generate label {
		margin-top: 0.65rem;
	}
	.generate-actions {
		flex-wrap: wrap;
	}
	.field-grid,
	.review-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.65rem;
	}
	fieldset {
		display: grid;
		gap: 0.65rem;
		border: 0;
		padding: 0;
		margin: 0;
		min-width: 0;
	}
	label {
		display: grid;
		gap: 0.35rem;
		font-size: var(--text-sm);
	}
	input,
	textarea,
	select {
		box-sizing: border-box;
		padding: 0.55rem;
		min-width: 0;
		width: 100%;
	}
	textarea {
		resize: vertical;
	}
	audio {
		width: 100%;
	}
	.checksum {
		overflow-wrap: anywhere;
		font-family: monospace;
	}
	.banner {
		padding: 0.65rem 0.8rem;
		background: var(--color-surface-raised);
		border-radius: var(--radius-sm);
	}
	.error {
		color: var(--color-status-danger);
	}
	.import-controls input {
		flex: 1;
	}
	.package {
		max-width: 48rem;
	}
	@media (max-width: 930px) {
		.stage {
			grid-template-columns: 1fr;
		}
		.image-frame {
			max-width: 32rem;
		}
		.pager {
			justify-content: flex-start;
		}
	}
	@media (max-width: 680px) {
		.heading {
			flex-wrap: wrap;
		}
		.workspace {
			display: flex;
			flex-direction: column;
		}
		.review {
			order: -1;
		}
		.queue {
			border: 0;
			padding-right: 0;
		}
		.queue-list {
			max-height: 15rem;
		}
		.queue-list button {
			min-height: 3rem;
		}
	}
</style>
