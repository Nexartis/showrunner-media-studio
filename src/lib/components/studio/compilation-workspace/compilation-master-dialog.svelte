<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { Button } from '$lib/components/ui';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import { openModal } from '$lib/studio/modal-focus';

	interface WeeklyMasterItem {
		num: number;
		id: string;
		title: string;
		theme: string;
		durationSeconds: number;
		byteLength: number;
		sha256: string;
		outputPath: string;
		contentDid: string;
		splitSheet?: {
			allocations: Array<{ creatorName: string; percentage: number; role: string }>;
			isBalanced: boolean;
			totalPercentage?: number;
		};
	}

	interface Props {
		master: WeeklyMasterItem;
		onClose: () => void;
		onToast: (message: string) => void;
		onLoadInto: (master: WeeklyMasterItem) => void;
	}

	let { master, onClose, onToast, onLoadInto }: Props = $props();

	const splitAllocations = $derived(master.splitSheet?.allocations ?? []);
	const splitTotal = $derived.by(() => {
		if (typeof master.splitSheet?.totalPercentage === 'number')
			return master.splitSheet.totalPercentage;
		return splitAllocations.reduce((sum, allocation) => sum + allocation.percentage, 0);
	});
	const masterFileName = $derived(
		master.outputPath.split(/[\\/]/u).filter(Boolean).at(-1) ?? 'master.mp4'
	);
</script>

<!-- Master Screening Room Modal -->
<dialog
	class="modal-backdrop"
	use:openModal
	aria-label="Master Compilation Screening"
	oncancel={onClose}
	onclick={(e) => {
		if (e.target === e.currentTarget) onClose();
	}}
>
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<div
		class="modal-card master-screening-card"
		role="document"
		onclick={(e) => e.stopPropagation()}
	>
		<div class="modal-header">
			<div class="screening-title-wrap">
				<span class="screening-badge">COMPILATION {master.num}</span>
				<h2>{master.title}</h2>
			</div>
			<button class="close-btn" aria-label="Close master screening" onclick={onClose}
				><StudioIcon name="close" /></button
			>
		</div>
		<div class="modal-body screening-body">
			<!-- Broadcast Video Player -->
			<div class="screening-player-wrapper">
				<video
					controls
					autoplay
					class="screening-video"
					src="/api/compilation/stream?path={encodeURIComponent(master.outputPath)}"
				>
					<track kind="captions" />
				</video>
			</div>

			<div class="screening-meta-grid">
				<div class="meta-item">
					<span class="meta-label">THEME & CURATION</span>
					<p class="meta-val">{master.theme}</p>
				</div>
				<div class="meta-item">
					<span class="meta-label">BROADCAST MASTER METRICS</span>
					<div class="meta-tags">
						<span class="metric-tag">⏱️ {master.durationSeconds}s Total</span>
						<span class="metric-tag">💾 {(master.byteLength / (1024 * 1024)).toFixed(1)} MB</span>
					</div>
				</div>
				<div class="meta-item">
					<span class="meta-label">CONTENT DID</span>
					<code class="meta-code">{master.contentDid}</code>
				</div>
				<div class="meta-item">
					<span class="meta-label">SHA-256 FINGERPRINT</span>
					<code class="meta-code">{master.sha256}</code>
				</div>
				{#if master.splitSheet}
					<div class="meta-item full-width">
						<span class="meta-label"
							>W3C ROYALTY SPLIT ALLOCATIONS ({splitTotal}% TOTAL{master.splitSheet.isBalanced
								? ' · BALANCED'
								: ''})</span
						>
						<div class="splits-row">
							{#each splitAllocations as alloc (alloc.creatorName + (alloc.role ?? alloc.percentage))}
								<div class="split-pill">
									<span class="split-name">{alloc.creatorName}</span>
									<span class="split-pct">{alloc.percentage}%</span>
								</div>
							{/each}
						</div>
					</div>
				{/if}
			</div>
		</div>
		<div class="modal-footer">
			<Button variant="secondary" onclick={onClose}>Close</Button>
			<Button
				variant="secondary"
				onclick={() => {
					void navigator.clipboard.writeText(master.outputPath);
					onToast(`Copied master path (${masterFileName}) to clipboard`);
				}}
			>
				📋 Copy path
			</Button>
			<Button variant="primary" onclick={() => onLoadInto(master)}>🎬 Show master artifact</Button>
		</div>
	</div>
</dialog>

<style>
	/* Master Screening Room Modal */
	.master-screening-card {
		max-width: 900px;
		width: 90vw;
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-lg);
		box-shadow: 0 20px 40px rgba(0, 0, 0, 0.8);
		display: flex;
		flex-direction: column;
		max-height: 90vh;
	}

	.screening-title-wrap {
		display: flex;
		align-items: center;
		gap: 0.75rem;
	}

	.screening-badge {
		font-family: var(--font-mono);
		font-size: 0.7rem;
		font-weight: 700;
		color: var(--color-text-inverse);
		background: var(--color-brand-primary);
		padding: 2px 8px;
		border-radius: var(--radius-md);
		letter-spacing: 0.05em;
	}

	.screening-body {
		display: flex;
		flex-direction: column;
		gap: 1rem;
		padding: 1rem;
		overflow-y: auto;
	}

	.screening-player-wrapper {
		width: 100%;
		aspect-ratio: 16 / 9;
		background: var(--color-surface-sunken);
		border-radius: var(--radius-md);
		overflow: hidden;
		border: 1px solid var(--color-border-subtle);
	}

	.screening-video {
		width: 100%;
		height: 100%;
		object-fit: contain;
	}

	.screening-meta-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.75rem;
	}

	.screening-meta-grid .full-width {
		grid-column: 1 / -1;
	}

	.meta-item {
		display: flex;
		flex-direction: column;
		gap: 4px;
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		padding: 0.5rem 0.75rem;
	}

	.meta-label {
		font-family: var(--font-mono);
		font-size: 0.65rem;
		font-weight: 700;
		color: var(--color-text-muted);
		letter-spacing: 0.05em;
	}

	.meta-val {
		font-size: 0.8rem;
		color: var(--color-text-primary);
		margin: 0;
		line-height: 1.3;
	}

	.meta-tags {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.metric-tag {
		font-family: var(--font-mono);
		font-size: 0.7rem;
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		padding: 2px 6px;
		border-radius: 4px;
		color: var(--color-accent-interactive);
	}

	.meta-code {
		font-family: var(--font-mono);
		font-size: 0.68rem;
		color: var(--color-brand-primary);
		word-break: break-all;
	}

	.splits-row {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.split-pill {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		padding: 3px 8px;
		border-radius: var(--radius-md);
		font-size: 0.72rem;
	}

	.split-pill .split-name {
		color: var(--color-text-primary);
		font-weight: 500;
	}

	.split-pill .split-pct {
		font-family: var(--font-mono);
		color: var(--color-accent-interactive);
		font-weight: 700;
	}
</style>
