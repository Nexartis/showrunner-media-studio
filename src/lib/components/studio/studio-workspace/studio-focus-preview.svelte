<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import type { StudioProjectKind } from '$lib/local';
	import { releaseMediaOnDestroy } from '$lib/studio/media-cleanup';

	interface Props {
		candidateReady: boolean;
		qcPassed: boolean;
		hasDelivery: boolean;
		mediaUrl: string | undefined;
		projectKind: StudioProjectKind | undefined;
		clipNumber: number | undefined;
		durationSeconds: number;
		prompt: string;
		completionPercent: number;
		setPrompt: (value: string) => void;
	}

	let {
		candidateReady,
		qcPassed,
		hasDelivery,
		mediaUrl,
		projectKind,
		clipNumber,
		durationSeconds,
		prompt,
		completionPercent,
		setPrompt
	}: Props = $props();

	let videoError = $state(false);
	let videoRetry = $state(0);

	$effect(() => {
		void mediaUrl;
		videoError = false;
		videoRetry = 0;
	});
</script>

<div class="focus-preview" aria-label="Clip preview">
	{#if candidateReady && hasDelivery}
		{#if videoError}
			<div
				class="video-fallback"
				role="status"
				aria-label="Measured generation delivery candidate"
			>
				<p>Delivery candidate video could not be loaded or decoded.</p>
				<button
					type="button"
					class="video-retry-btn"
					onclick={() => {
						videoError = false;
						videoRetry += 1;
					}}
				>
					Retry preview
				</button>
			</div>
		{:else}
			{#key `${mediaUrl ?? ''}:${videoRetry}`}
				<video
					use:releaseMediaOnDestroy
					controls
					muted
					preload="metadata"
					src={mediaUrl}
					aria-label="Measured generation delivery candidate"
					onerror={() => {
						videoError = true;
					}}
				></video>
			{/key}
		{/if}
		<span>{qcPassed ? 'MEASURED DELIVERY · QC PASSED' : 'DELIVERY CANDIDATE · QC INCOMPLETE'}</span>
	{:else}
		<div class="preview-glow" aria-hidden="true"></div>
		<p>
			<strong>{projectKind === 'micro_drama' ? `CLIP ${clipNumber ?? 1}` : 'BUMPER'}</strong><span
				>{durationSeconds} seconds</span
			>
		</p>
	{/if}
</div>

<label class="main-prompt">
	<span>What happens in this clip?</span>
	<textarea
		rows="4"
		value={prompt}
		oninput={(event) => setPrompt(event.currentTarget.value)}
		placeholder="Describe one visible action and its clear end state."></textarea>
	<small
		>{completionPercent}% ready · Seedance works best with observable actions, not abstract
		adjectives.</small
	>
</label>

<style>
	.focus-preview {
		position: relative;
		display: grid;
		place-items: center;
		aspect-ratio: 16/9;
		overflow: hidden;
		border: 1px solid var(--color-border-strong);
		border-radius: 14px;
		background: radial-gradient(
			circle at 50% 45%,
			var(--color-brand-primary),
			var(--color-surface-bg) 34%,
			var(--color-surface-bg) 75%
		);
	}
	.focus-preview video {
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
	.video-fallback {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: var(--space-3);
		width: 100%;
		height: 100%;
		padding: var(--space-4);
		text-align: center;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		background: var(--color-surface-bg);
	}
	.video-fallback p {
		margin: 0;
	}
	.video-retry-btn {
		padding: var(--space-1) var(--space-3);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-raised);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
		cursor: pointer;
	}
	.focus-preview > span {
		position: absolute;
		left: 1rem;
		top: 0.75rem;
		font-size: 0.75rem;
		letter-spacing: 0.08em;
		pointer-events: none;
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
	textarea {
		width: 100%;
		min-height: 44px;
		border: 1px solid var(--color-border-strong);
		border-radius: 10px;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		padding: 0.75rem;
		font-size: 1rem;
		line-height: 1.5;
		resize: vertical;
	}
	.main-prompt small {
		color: var(--color-text-muted);
		font-size: 0.875rem;
		line-height: 1.5;
	}
	textarea:focus {
		border-color: var(--color-accent-signal);
		outline: 2px solid rgba(201, 255, 74, 0.12);
	}
	textarea:focus-visible {
		outline: 3px solid var(--color-accent-signal);
		outline-offset: 3px;
	}
</style>
