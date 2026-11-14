<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { Button } from '$lib/components/ui';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import { openModal } from '$lib/studio/modal-focus';

	interface Props {
		exportedPlanJson: string;
		onClose: () => void;
		onToast: (message: string) => void;
	}

	let { exportedPlanJson, onClose, onToast }: Props = $props();
</script>

<!-- Export Plan Modal -->
<dialog
	class="modal-backdrop"
	use:openModal
	aria-label="Export Plan Preview"
	oncancel={onClose}
	onclick={(e) => {
		if (e.target === e.currentTarget) onClose();
	}}
>
	<div class="modal-card" role="document">
		<div class="modal-header">
			<h2>Deterministic RenderPlan Preview</h2>
			<button class="close-btn" aria-label="Close plan preview" onclick={onClose}
				><StudioIcon name="close" /></button
			>
		</div>
		<div class="modal-body">
			<p class="modal-description">
				Inspection only. Copying this plan does not execute it or clear any review hold.
			</p>
			<pre class="json-code"><code>{exportedPlanJson}</code></pre>
		</div>
		<div class="modal-footer">
			<Button variant="secondary" onclick={onClose}>Cancel</Button>
			<Button
				variant="primary"
				onclick={() => {
					void navigator.clipboard.writeText(exportedPlanJson);
					onToast('RenderPlan JSON copied. Nothing was executed and no hold was cleared.');
				}}
			>
				📋 Copy plan JSON
			</Button>
		</div>
	</div>
</dialog>

<style>
	.modal-description {
		font-size: 0.8rem;
		color: var(--color-text-muted);
		margin-top: 0;
		line-height: 1.4;
	}

	.json-code {
		background: var(--color-surface-bg);
		border: 1px solid var(--color-surface-overlay);
		border-radius: 6px;
		padding: 12px;
		font-family: var(--font-mono);
		font-size: 0.75rem;
		color: var(--color-accent-interactive);
		max-height: 300px;
		overflow-y: auto;
	}
</style>
