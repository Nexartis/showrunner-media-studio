<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import CreatorUploadPlan from './CreatorUploadPlan.svelte';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';

	type IngestNotice = { code: string; message: string };

	interface Props {
		ingestTitle: string;
		ingestArtist: string;
		ingestCreatorEmail: string;
		ingestCreatorDid: string;
		ingestGenre: string;
		ingestFile: File | null;
		uploadPlan: string | null;
		intakeBusy: boolean;
		ingestAnalysisNotice: IngestNotice | null;
		intakeNotice: IngestNotice | null;
		onAnalyze: () => void;
		onFinalize: () => void;
	}

	let {
		ingestTitle = $bindable(''),
		ingestArtist = $bindable(''),
		ingestCreatorEmail = $bindable(''),
		ingestCreatorDid = $bindable(''),
		ingestGenre = $bindable('Cyberpunk / Synthwave'),
		ingestFile = $bindable<File | null>(null),
		uploadPlan,
		intakeBusy,
		ingestAnalysisNotice,
		intakeNotice,
		onAnalyze,
		onFinalize
	}: Props = $props();
</script>

<section class="panel-section">
	<div class="panel-header-row">
		<h2 class="panel-heading">Intake & Video Analysis Workstation</h2>
		<span class="panel-subheading">
			Select the source media file and declare metadata. The local intake custody route streams the
			file, measures it with ffprobe, and returns real custody evidence; declared metadata stays
			unverified.
		</span>
	</div>

	<div class="ingest-grid">
		<div class="ingest-form-card">
			<h3 class="card-subtitle">Source Metadata</h3>
			<div class="form-group">
				<label for="work-title">Work Title</label>
				<input
					id="work-title"
					type="text"
					class="text-input"
					placeholder="e.g. Neon Horizon"
					bind:value={ingestTitle}
				/>
			</div>
			<div class="form-group">
				<label for="artist-name">Artist / Creator Name</label>
				<input
					id="artist-name"
					type="text"
					class="text-input"
					placeholder="e.g. CyberDreamer"
					bind:value={ingestArtist}
				/>
			</div>
			<div class="form-group">
				<label for="creator-email">Declared Creator Email (Unverified)</label>
				<input
					id="creator-email"
					type="email"
					class="text-input"
					placeholder="creator@example.com"
					bind:value={ingestCreatorEmail}
				/>
			</div>
			<div class="form-group">
				<label for="creator-did">Declared Creator DID (optional, unverified)</label>
				<input
					id="creator-did"
					type="text"
					class="text-input mono"
					placeholder="did:webvh:…:creator:…"
					bind:value={ingestCreatorDid}
				/>
			</div>
			<div class="form-group">
				<label for="source-file">Source Media File (video/mp4 or video/quicktime)</label>
				<input
					id="source-file"
					type="file"
					class="text-input file-input"
					accept="video/mp4,video/quicktime,.mp4,.mov"
					onchange={(event) => {
						const input = event.currentTarget;
						ingestFile = input.files?.[0] ?? null;
					}}
				/>
				{#if ingestFile}
					<span class="file-summary mono">
						{ingestFile.name} · {(ingestFile.size / (1024 * 1024)).toFixed(1)} MB
					</span>
				{:else}
					<span class="file-summary">
						No file selected. Admission is refused without a source file.
					</span>
				{/if}
			</div>
			<div class="form-group">
				<label for="genre-select">Musical Genre / Aesthetic</label>
				<select id="genre-select" class="select-input" bind:value={ingestGenre}>
					<option value="Cyberpunk / Synthwave">Cyberpunk / Synthwave</option>
					<option value="Hip-Hop / Bass">Hip-Hop / Bass</option>
					<option value="Indie Rock / Cinematic">Indie Rock / Cinematic</option>
					<option value="Electronic / Ambient">Electronic / Ambient</option>
					<option value="Industrial / Metal">Industrial / Metal</option>
				</select>
			</div>

			<div class="ingest-actions">
				<button
					type="button"
					class="btn-flow-primary"
					disabled={intakeBusy ||
						!ingestFile ||
						!ingestTitle.trim() ||
						!ingestArtist.trim() ||
						!ingestCreatorEmail.trim().includes('@') ||
						(Boolean(ingestCreatorDid.trim()) && !ingestCreatorDid.trim().startsWith('did:'))}
					title={!ingestFile
						? 'Select a video file first'
						: !ingestTitle.trim() || !ingestArtist.trim()
							? 'Enter both title and artist'
							: !ingestCreatorEmail.trim().includes('@') || (Boolean(ingestCreatorDid.trim()) && !ingestCreatorDid.trim().startsWith('did:'))
								? 'Check the email and any supplied creator DID'
								: 'Admit file to local custody and run ffprobe QC'}
					onclick={onFinalize}
				>
					<StudioIcon name="check" size={14} />
					<span>{intakeBusy ? 'Admitting source…' : 'Admit source to local custody'}</span>
				</button>
				<button
					type="button"
					class="btn-flow-secondary"
					disabled={intakeBusy}
					onclick={onAnalyze}
				>
					<StudioIcon name="search" size={14} />
					<span>How technical QC works</span>
				</button>
			</div>

			{#if intakeNotice}
				{@const noticeTone =
					intakeNotice.code === 'intake_source_admitted'
						? 'ok'
						: intakeNotice.code === 'intake_uploading'
							? 'info'
							: 'warn'}
				<div
					class="ingest-notice {noticeTone}"
					role={noticeTone === 'warn' ? 'alert' : 'status'}
				>
					<span class="ingest-notice-code mono">{intakeNotice.code}</span>
					<p>{intakeNotice.message}</p>
				</div>
			{/if}
		</div>

		<div class="ingest-analysis-card">
			<h3 class="card-subtitle">Quality & Broadcast Compliance</h3>
			{#if uploadPlan}
				{#key uploadPlan}<CreatorUploadPlan plan={uploadPlan} />{/key}
			{/if}
			{#if ingestAnalysisNotice}
				<div class="analysis-unavailable" role="alert">
					<span class="analysis-unavailable-code mono">{ingestAnalysisNotice.code}</span>
					<p>{ingestAnalysisNotice.message}</p>
				</div>
			{:else}
				<div class="empty-analysis-state">
					<span class="empty-icon" aria-hidden="true">
						<StudioIcon name="video" size={28} />
					</span>
					<p>
						No technical measurements have been taken. Select a source and admit it; the custody
						route returns measured ffprobe evidence or a classified refusal — never invented
						results.
					</p>
				</div>
			{/if}
		</div>
	</div>
</section>

<style>
	.ingest-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: var(--space-5);
	}

	@media (max-width: 1080px) {
		.ingest-grid {
			grid-template-columns: 1fr;
		}
	}

	.ingest-form-card,
	.ingest-analysis-card {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		padding: var(--space-4);
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.card-subtitle {
		font-size: 14px;
		font-weight: 700;
		color: var(--color-text-primary);
		margin: 0;
	}

	.form-group {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.form-group label {
		font-size: 11px;
		font-weight: 600;
		color: var(--color-text-muted);
	}

	.file-input {
		padding: 6px;
	}

	.file-summary {
		font-size: 11px;
		color: var(--color-text-muted);
		word-break: break-all;
	}

	.text-input {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
		padding: 8px 12px;
	}

	.select-input {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		padding: 8px 12px;
	}

	.ingest-actions {
		display: flex;
		gap: 10px;
		margin-top: 10px;
		flex-wrap: wrap;
	}

	.analysis-unavailable,
	.ingest-notice {
		display: flex;
		flex-direction: column;
		gap: 6px;
		background: var(--color-status-warn-soft);
		border: 1px solid var(--color-status-warn-border);
		border-radius: var(--radius-md);
		padding: 12px;
	}

	.ingest-notice.ok {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok-border);
	}

	.ingest-notice.ok .ingest-notice-code {
		color: var(--color-status-ok);
	}

	.ingest-notice.info {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
	}

	.ingest-notice.info .ingest-notice-code {
		color: var(--color-accent-interactive);
	}

	.analysis-unavailable p,
	.ingest-notice p {
		margin: 0;
		font-size: 12px;
		color: var(--color-text-secondary);
	}

	.analysis-unavailable-code,
	.ingest-notice-code {
		font-size: 11px;
		font-weight: 700;
		color: var(--color-status-warn);
	}

	.empty-analysis-state {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		height: 180px;
		color: var(--color-text-muted);
		text-align: center;
		gap: 8px;
	}

	.empty-icon {
		font-size: 32px;
	}
</style>
