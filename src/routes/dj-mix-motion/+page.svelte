<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { releaseMediaOnDestroy } from '$lib/studio/media-cleanup';
	import { mediaStreamUrl, type DjMixMediaAsset } from '$lib/components/studio/dj-mix-editor';
	let assets = $state<DjMixMediaAsset[]>([]);
	let assetId = $state('');
	let frames = $state(288);
	let fps = $state<24 | 25 | 30>(24);
	let raster = $state('1920x1080');
	let move = $state('push-in');
	let centerX = $state(0.5),
		centerY = $state(0.5);
	let attribution = $state('');
	let busy = $state(false),
		loading = $state(true),
		message = $state('');
	let operationId = '';
	let result = $state<{
		asset: DjMixMediaAsset;
		durationSeconds: number;
		frames: number;
		fps: number;
	} | null>(null);
	let videoError = $state(false);
	let videoRetry = $state(0);

	$effect(() => {
		void result?.asset.filePath;
		videoError = false;
		videoRetry = 0;
	});
	const selected = $derived(assets.find((asset) => asset.id === assetId));
	const fullWidthPan = $derived(move === 'pan-right' || move === 'pan-left');
	onMount(async () => {
		try {
			const response = await fetch('/api/local/dj-mix/assets');
			const data = await response.json();
			if (!response.ok || !data.ok)
				throw Error(data.message ?? data.error ?? 'Media bin could not be loaded.');
			assets = data.assets.filter((asset: DjMixMediaAsset) => asset.kind === 'image');
			assetId = assets[0]?.id ?? '';
		} catch (error) {
			message = error instanceof Error ? error.message : String(error);
		} finally {
			loading = false;
		}
	});
	async function createMotion(event: SubmitEvent) {
		event.preventDefault();
		busy = true;
		message = '';
		result = null;
		operationId ||= crypto.randomUUID();
		const [width, height] = raster.split('x').map(Number);
		const movement = {
			startZoom: move === 'pull-back' ? 1.08 : 1,
			endZoom: move === 'push-in' ? 1.08 : 1,
			startX: centerX,
			endX: centerX,
			startY: centerY,
			endY: centerY
		};
		if (move === 'pan-right' || move === 'pan-left') {
			movement.startZoom = 1.12;
			movement.endZoom = 1.12;
			movement.startX = move === 'pan-right' ? 0 : 1;
			movement.endX = 1 - movement.startX;
		}
		try {
			const response = await fetch('/api/local/dj-mix/still-motion', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					assetId,
					operationId,
					frames,
					fps,
					width,
					height,
					movement,
					sourceAttribution: attribution
				})
			});
			const data = await response.json();
			if (!response.ok || !data.ok)
				throw Error(data.message ?? data.error ?? 'Motion rendering failed.');
			result = data;
			operationId = '';
		} catch (error) {
			message = error instanceof Error ? error.message : String(error);
		} finally {
			busy = false;
		}
	}
</script>

<svelte:head><title>Still motion · Showrunner Media Studio</title></svelte:head>
<main>
	<a href="/?station=dj-mix">← DJ mix workspace</a>
	<h1>Still motion</h1>
	<p>
		Create a local editorial camera move from an image in your media bin. Each clip retains its
		source attribution and exact movement settings.
	</p>
	<div class="workspace">
		<form onsubmit={createMotion}>
			<fieldset
				disabled={busy || loading}
				oninput={() => {
					operationId = '';
					result = null;
				}}
			>
				<label
					>Source image<select bind:value={assetId} required
						><option value="" disabled>Choose an image</option
						>{#each assets as asset (asset.id)}<option value={asset.id}>{asset.label}</option
							>{/each}</select
					></label
				>
				<div class="row">
					<label
						>Frames<input
							type="number"
							min="24"
							max={fps * 120}
							step="1"
							bind:value={frames}
							required
						/></label
					><label
						>Frames per second<select bind:value={fps}
							><option value={24}>24</option><option value={25}>25</option><option value={30}
								>30</option
							></select
						></label
					>
				</div>
				<p class="detail">{(frames / fps).toFixed(2)} seconds</p>
				<label
					>Output<select bind:value={raster}
						><option value="1920x1080">1920 × 1080</option><option value="1280x720"
							>1280 × 720</option
						><option value="960x540">960 × 540</option></select
					></label
				>
				<label
					>Camera move<select bind:value={move}
						><option value="push-in">Gentle push in</option><option value="pull-back"
							>Gentle pull back</option
						><option value="pan-right">Pan right</option><option value="pan-left">Pan left</option
						><option value="hold">Hold</option></select
					></label
				>
				<div class="row">
					<label
						>Focal point X<input
							type="number"
							min="0"
							max="1"
							step="0.05"
							bind:value={centerX}
							disabled={fullWidthPan}
							aria-describedby={fullWidthPan ? 'pan-focal-help' : undefined}
							required
						/></label
					><label
						>Focal point Y<input
							type="number"
							min="0"
							max="1"
							step="0.05"
							bind:value={centerY}
							required
						/></label
					>
				</div>
				{#if fullWidthPan}<p id="pan-focal-help" class="detail">
						Pan presets use the full horizontal path. Focal point Y still sets vertical framing.
					</p>{/if}
				<label
					>Source attribution<textarea
						bind:value={attribution}
						required
						maxlength="8000"
						rows="4"
						placeholder="Creator, source, tool and permission or license details"></textarea></label
				>
				<button type="submit" disabled={!assetId || !attribution.trim()}
					>{busy ? 'Rendering…' : 'Create motion clip'}</button
				>
			</fieldset>
		</form>
		<section class="preview" aria-label="Source and rendered clip">
			{#if result}
				{#if videoError}
					<div class="video-fallback" role="status">
						<p>Rendered motion clip could not be loaded or decoded for preview.</p>
						<button
							type="button"
							onclick={() => {
								videoError = false;
								videoRetry += 1;
							}}
						>
							Retry preview
						</button>
					</div>
				{:else}
					{#key `${result.asset.filePath}:${videoRetry}`}
						<video
							use:releaseMediaOnDestroy
							src={mediaStreamUrl(result.asset.filePath)}
							poster={selected ? mediaStreamUrl(selected.filePath) : undefined}
							controls
							onerror={() => {
								videoError = true;
							}}><track kind="captions" /></video
						>
					{/key}
				{/if}
				<p>
					{result.frames} frames at {result.fps} fps · {result.durationSeconds.toFixed(2)} seconds
				</p>
				<p>Saved to the media bin with its source and motion settings.</p>
			{:else if selected}<img src={mediaStreamUrl(selected.filePath)} alt={selected.label} />
			{:else}<p>
					{loading ? 'Loading media bin…' : 'Import an image in the DJ mix workspace to begin.'}
				</p>{/if}
		</section>
	</div>
	{#if message}<p role="alert">{message}</p>{/if}
</main>

<style>
	main {
		max-width: 1120px;
		margin: auto;
		padding: 2rem;
		color: var(--color-text-primary);
	}
	h1 {
		font-size: var(--text-2xl);
		margin: 1rem 0 0.5rem;
	}
	p {
		line-height: 1.5;
	}
	a {
		color: var(--color-accent-interactive);
	}
	.workspace {
		display: grid;
		grid-template-columns: minmax(260px, 360px) minmax(0, 1fr);
		gap: 2rem;
		margin-top: 1.5rem;
	}
	fieldset {
		border: 0;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 1rem;
	}
	label {
		display: grid;
		gap: 0.4rem;
		font-size: var(--text-sm);
	}
	input,
	select,
	textarea,
	button {
		font: inherit;
		border-radius: var(--radius-md);
		padding: 0.65rem;
	}
	input,
	select,
	textarea {
		width: 100%;
		min-width: 0;
		box-sizing: border-box;
		color: var(--color-text-primary);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-strong);
	}
	button {
		color: var(--color-text-primary);
		background: var(--color-surface-overlay);
		border: 1px solid var(--color-border-strong);
		cursor: pointer;
	}
	button:disabled,
	fieldset:disabled {
		opacity: 0.6;
		cursor: wait;
	}
	.row {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 1rem;
	}
	.detail {
		margin: -0.5rem 0 0;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
	}
	.preview {
		min-width: 0;
	}
	img,
	video {
		display: block;
		width: 100%;
		border-radius: var(--radius-lg);
		background: var(--color-surface-sunken);
	}
	.video-fallback {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: var(--space-3);
		min-height: 220px;
		padding: var(--space-4);
		border-radius: var(--radius-lg);
		border: 1px solid var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-text-primary);
		text-align: center;
	}
	.video-fallback p {
		margin: 0;
	}
	@media (max-width: 760px) {
		main {
			padding: 1rem;
		}
		.workspace {
			grid-template-columns: 1fr;
		}
	}
</style>
