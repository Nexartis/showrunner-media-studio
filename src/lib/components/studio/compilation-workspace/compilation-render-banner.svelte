<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { Button } from '$lib/components/ui';

	interface RenderResult {
		ok: boolean;
		artifactUri?: string;
		outputPath?: string;
		sha256: string;
		encoder?: string;
	}

	interface Props {
		isRendering: boolean;
		renderStage: string;
		renderProgress: number;
		renderResult: RenderResult | null;
		renderError: string;
		onCopyPath: () => void;
	}

	let { isRendering, renderStage, renderProgress, renderResult, renderError, onCopyPath }: Props =
		$props();

	const artifactRef = $derived(renderResult?.artifactUri ?? renderResult?.outputPath ?? '');
	const artifactName = $derived(artifactRef.split(/[\\/]/u).filter(Boolean).at(-1) ?? artifactRef);
</script>

<!-- Render Live Progress Banner -->
{#if isRendering || renderStage}
	<div class="render-status-panel" class:success={renderResult?.ok} class:error={renderError}>
		<div class="progress-bar-container">
			<div class="progress-fill" style="width: {renderProgress}%;"></div>
		</div>
		<div class="render-stage-text">
			<span>{renderStage}</span>
			{#if renderResult?.ok}
				<span class="mono-badge"
					>{renderResult.sha256.slice(0, 16)}...{renderResult.encoder
						? ` (${renderResult.encoder})`
						: ''}</span
				>
			{/if}
		</div>
		{#if renderResult?.ok}
			<div class="render-completed-actions">
				{#if artifactRef}
					<span class="output-file-tag" title={artifactRef}>📁 {artifactName}</span>
					<Button size="sm" variant="primary" onclick={onCopyPath}>📋 Copy artifact path</Button>
				{:else}
					<span class="output-file-tag">Artifact URI unavailable for this render.</span>
				{/if}
			</div>
		{/if}
	</div>
{/if}

<style>
	/* Render Progress Panel */
	.render-status-panel {
		background: var(--color-surface-card);
		border: 1px solid var(--color-surface-overlay);
		border-radius: 8px;
		padding: 10px 14px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.render-status-panel.success {
		border-color: var(--color-status-ok);
		background: var(--color-status-ok-soft);
	}

	.render-status-panel.error {
		border-color: var(--color-status-danger);
		background: var(--color-status-danger-soft);
	}

	.progress-bar-container {
		width: 100%;
		height: 6px;
		background: var(--color-surface-overlay);
		border-radius: 3px;
		overflow: hidden;
	}

	.progress-fill {
		height: 100%;
		background: var(--color-accent-interactive);
		transition: width 0.25s ease;
	}

	.render-stage-text {
		display: flex;
		justify-content: space-between;
		font-size: 0.8rem;
		color: var(--color-text-primary);
	}

	.mono-badge {
		font-family: var(--font-mono);
		color: var(--color-status-ok);
		font-size: 0.75rem;
	}

	.render-completed-actions {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 10px;
		margin-top: 4px;
	}

	.output-file-tag {
		font-family: var(--font-mono);
		font-size: 0.75rem;
		color: var(--color-text-secondary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
</style>
