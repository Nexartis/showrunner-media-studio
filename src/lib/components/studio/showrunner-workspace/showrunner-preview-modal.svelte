<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { openModal } from '$lib/studio/modal-focus';
	import { releaseMediaOnDestroy } from '$lib/studio/media-cleanup';
	import type { ShowrunnerContentItem } from '$lib/showrunner/contracts';

	interface Props {
		open: boolean;
		item: ShowrunnerContentItem | null;
		onClose: () => void;
		onQueueDownload: (item: ShowrunnerContentItem) => void;
		onOpenBrandReview?: () => void;
	}

	let { open, item, onClose, onQueueDownload, onOpenBrandReview }: Props = $props();

	let videoError = $state(false);
	let videoRetryNonce = $state(0);

	$effect(() => {
		void open;
		void item?.sourceFilePath;
		videoError = false;
		videoRetryNonce = 0;
	});

	const STATUS_LABELS: Record<ShowrunnerContentItem['status'], string> = {
		draft: 'Draft',
		pending_review: 'Pending review',
		approved: 'Approved',
		rejected: 'Rejected',
		published: 'Archived (Showrunner)',
		unknown: 'Status unknown'
	};

	function statusLabel(status: string): string {
		return STATUS_LABELS[status as ShowrunnerContentItem['status']] ?? status.replaceAll('_', ' ');
	}

	function formatDuration(seconds: number): string {
		if (!seconds || seconds <= 0) return '—';
		const mins = Math.floor(seconds / 60);
		const secs = Math.floor(seconds % 60)
			.toString()
			.padStart(2, '0');
		return `${mins}:${secs}`;
	}
</script>

{#if open && item}
	{@const content = item}
	<dialog
		class="modal-dialog"
		aria-labelledby="showrunner-preview-title"
		use:openModal
		oncancel={(e) => {
			e.preventDefault();
			onClose();
		}}
		onclick={(e) => {
			if (e.target === e.currentTarget) onClose();
		}}
	>
		<div class="modal-header">
			<h3 class="modal-title" id="showrunner-preview-title">{content.title}</h3>
			<button type="button" class="btn-close" aria-label="Close preview" onclick={onClose}>
				<span aria-hidden="true">✕</span>
			</button>
		</div>
		<div class="modal-body">
			{#if content.sourceFilePath}
				<div class="modal-video-preview">
					{#if videoError}
						<div class="video-fallback" role="status">
							<p>
								Preview playback unavailable. The local video stream could not be loaded or decoded.
							</p>
							<button
								type="button"
								class="btn-flow-secondary"
								onclick={() => {
									videoError = false;
									videoRetryNonce += 1;
								}}
							>
								Retry preview
							</button>
						</div>
					{:else}
						{#key `${content.sourceFilePath}:${videoRetryNonce}`}
							<video
								use:releaseMediaOnDestroy
								controls
								autoplay
								playsinline
								preload="auto"
								src="/api/compilation/stream?path={encodeURIComponent(content.sourceFilePath)}"
								class="modal-video-player"
								onerror={() => {
									videoError = true;
								}}
							>
								<track kind="captions" />
							</video>
						{/key}
					{/if}
				</div>
			{:else}
				<div class="video-remote-notice" role="status">
					<span
						>This video is still on your Showrunner site. Download it locally to stream and brand
						it.</span
					>
				</div>
			{/if}

			<div class="preview-meta-grid">
				<div class="meta-item">
					<span class="meta-label">ARTIST / CREATOR</span>
					<span class="meta-value">{content.creatorName}</span>
					{#if content.creatorEmail}
						<span class="meta-sub">{content.creatorEmail}</span>
					{/if}
				</div>
				<div class="meta-item">
					<span class="meta-label">GENRE</span>
					<span class="meta-value">{content.genre || 'Unclassified'}</span>
				</div>
				<div class="meta-item">
					<span class="meta-label">DURATION</span>
					<span class="meta-value">{formatDuration(content.durationSeconds)}</span>
				</div>
				<div class="meta-item">
					<span class="meta-label">STATUS</span>
					<span class="meta-value">{statusLabel(content.status)}</span>
				</div>
			</div>

			<details class="did-details">
				<summary>Technical identifiers</summary>
				<div class="did-box">
					<div class="did-row">
						<span class="did-badge">CONTENT DID</span>
						<span class="did-string mono">{content.contentDid}</span>
					</div>
					<div class="did-row">
						<span class="did-badge">MEDIA DID</span>
						<span class="did-string mono">{content.mediaDid}</span>
					</div>
				</div>
			</details>

			<div class="modal-actions-bar">
				<span class="dismiss-hint">Press Esc or click outside to return to deck</span>
				<div class="modal-actions-buttons">
					{#if !content.sourceFilePath}
						<button
							type="button"
							class="btn-flow-secondary"
							onclick={() => onQueueDownload(content)}
						>
							Download Video
						</button>
					{:else if onOpenBrandReview}
						<button
							type="button"
							class="btn-flow-secondary"
							onclick={() => {
								onClose();
								onOpenBrandReview();
							}}
						>
							Brand &amp; Label →
						</button>
					{/if}
					<button type="button" class="btn-flow-primary" onclick={onClose}> Done </button>
				</div>
			</div>
		</div>
	</dialog>
{/if}

<style>
	.modal-dialog {
		display: flex;
		flex-direction: column;
		background: var(--color-surface-bg);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-xl);
		width: 780px;
		max-width: 92vw;
		max-height: 90vh;
		padding: 0;
		color: var(--color-text-secondary);
		box-shadow: var(--shadow-lg);
		overflow: hidden;
	}

	.modal-dialog:not([open]) {
		display: none;
	}

	.modal-dialog .modal-body {
		overflow-y: auto;
		min-height: 0;
	}

	.modal-dialog::backdrop {
		background: var(--color-surface-scrim);
	}

	@media (prefers-reduced-transparency: no-preference) {
		.modal-dialog::backdrop {
			backdrop-filter: blur(4px);
		}
	}

	.modal-title {
		font-size: 15px;
		font-weight: 800;
		color: var(--color-text-primary);
		margin: 0;
	}

	.preview-meta-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 10px;
	}

	.meta-item {
		display: flex;
		flex-direction: column;
		gap: 2px;
		background: var(--color-surface-inset);
		padding: 8px 12px;
		border-radius: 6px;
	}

	.meta-label {
		font-size: 9px;
		font-weight: 700;
		color: var(--color-text-muted);
	}

	.meta-value {
		font-size: 12px;
		font-weight: 600;
		color: var(--color-text-primary);
	}

	.did-box {
		display: flex;
		flex-direction: column;
		gap: 8px;
		background: var(--color-surface-inset);
		padding: 10px;
		border-radius: 6px;
	}

	.did-row {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.did-badge {
		font-size: 9px;
		font-weight: 700;
		color: var(--color-text-muted);
	}

	.did-string {
		font-size: 11px;
		color: var(--color-accent-interactive);
		word-break: break-all;
	}

	.modal-video-preview {
		margin-bottom: 16px;
		border-radius: 8px;
		overflow: hidden;
		background: var(--color-surface-bg);
		border: 1px solid var(--color-surface-raised);
		aspect-ratio: 16 / 9;
		max-height: 440px;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.modal-video-player {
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
		padding: var(--space-4);
		text-align: center;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
	}

	.video-fallback p {
		margin: 0;
		max-width: 36ch;
	}

	.video-remote-notice {
		padding: 14px 16px;
		border-radius: var(--radius-lg);
		background: var(--color-surface-inset);
		border: 1px dashed var(--color-border-strong);
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.meta-sub {
		font-size: 11px;
		color: var(--color-text-muted);
	}

	.did-details {
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-inset);
		padding: 6px 10px;
	}

	.did-details summary {
		cursor: pointer;
		font-size: 11px;
		font-weight: 600;
		color: var(--color-text-muted);
		user-select: none;
	}

	.did-details[open] .did-box {
		margin-top: 8px;
		padding: 6px 0 2px;
	}

	.modal-actions-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		flex-wrap: wrap;
	}

	.dismiss-hint {
		font-size: 11px;
		color: var(--color-text-muted);
	}

	.modal-actions-buttons {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}
</style>
