<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	type IngestNotice = { code: string; message: string };

	interface Props {
		ingestTitle: string;
		ingestArtist: string;
		ingestCreatorEmail: string;
		ingestCreatorDid: string;
		ingestGenre: string;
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
			Declare source metadata for the local intake workflow. Technical QC and durable admission
			require the local intake API; this build neither measures nor persists a submission.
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
				<label for="creator-did">Declared Creator DID (Unverified)</label>
				<input
					id="creator-did"
					type="text"
					class="text-input mono"
					placeholder="did:webvh:…:creator:…"
					bind:value={ingestCreatorDid}
				/>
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
					disabled={!ingestTitle.trim() || !ingestArtist.trim()}
					onclick={onAnalyze}
				>
					🔍 Analyze Technical Quality
				</button>
				<button
					type="button"
					class="btn-flow-secondary green"
					disabled={!ingestCreatorEmail.trim().includes('@') ||
						!ingestCreatorDid.trim().startsWith('did:')}
					onclick={onFinalize}
				>
					✓ Admit into Showrunner Library
				</button>
			</div>

			{#if intakeNotice}
				<div class="ingest-notice" role="alert">
					<span class="ingest-notice-code mono">{intakeNotice.code}</span>
					<p>{intakeNotice.message}</p>
				</div>
			{/if}
		</div>

		<div class="ingest-analysis-card">
			<h3 class="card-subtitle">Quality & Broadcast Compliance</h3>
			{#if ingestAnalysisNotice}
				<div class="analysis-unavailable" role="alert">
					<span class="analysis-unavailable-code mono">{ingestAnalysisNotice.code}</span>
					<p>{ingestAnalysisNotice.message}</p>
				</div>
			{:else}
				<div class="empty-analysis-state">
					<span class="empty-icon">📹</span>
					<p>
						No technical measurements have been taken. This build has no probe service, so it will
						never present invented resolution, framerate, or loudness results.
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
		gap: 20px;
	}

	.ingest-form-card,
	.ingest-analysis-card {
		background: var(--color-surface-bg);
		border: 1px solid var(--color-surface-raised);
		border-radius: 8px;
		padding: 16px;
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

	.text-input {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-surface-raised);
		border-radius: 6px;
		color: var(--color-text-primary);
		font-size: 12px;
		padding: 8px 12px;
	}

	.select-input {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-surface-raised);
		border-radius: 6px;
		color: var(--color-text-secondary);
		font-size: 12px;
		padding: 8px 12px;
	}

	.ingest-actions {
		display: flex;
		gap: 10px;
		margin-top: 10px;
	}

	.analysis-unavailable,
	.ingest-notice {
		display: flex;
		flex-direction: column;
		gap: 6px;
		background: var(--color-status-warn-soft);
		border: 1px solid var(--color-status-warn-border);
		border-radius: 6px;
		padding: 12px;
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
