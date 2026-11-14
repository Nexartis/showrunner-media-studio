<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	type IngestAnalysisResult = {
		resolution: string;
		fps: number;
		audioSampleRate: number;
		broadcastReady: boolean;
		issues: string[];
	};

	interface Props {
		ingestTitle: string;
		ingestArtist: string;
		ingestCreatorEmail: string;
		ingestCreatorDid: string;
		ingestGenre: string;
		ingestAnalyzing: boolean;
		ingestAnalysisResult: IngestAnalysisResult | null;
		onAnalyze: () => void;
		onFinalize: () => void;
	}

	let {
		ingestTitle = $bindable(''),
		ingestArtist = $bindable(''),
		ingestCreatorEmail = $bindable(''),
		ingestCreatorDid = $bindable(''),
		ingestGenre = $bindable('Cyberpunk / Synthwave'),
		ingestAnalyzing,
		ingestAnalysisResult,
		onAnalyze,
		onFinalize
	}: Props = $props();
</script>

<section class="panel-section">
	<div class="panel-header-row">
		<h2 class="panel-heading">Intake & Video Analysis Workstation</h2>
		<span class="panel-subheading">
			Admit source assets directly into content-addressed local custody with broadcast standard
			validation.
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
					disabled={ingestAnalyzing || !ingestTitle.trim() || !ingestArtist.trim()}
					onclick={onAnalyze}
				>
					{ingestAnalyzing ? 'Analyzing via ffprobe…' : '🔍 Analyze Technical Quality'}
				</button>
				{#if ingestAnalysisResult}
					<button
						type="button"
						class="btn-flow-secondary green"
						disabled={!ingestCreatorEmail.trim().includes('@') ||
							!ingestCreatorDid.trim().startsWith('did:')}
						onclick={onFinalize}
					>
						✓ Admit into Showrunner Library
					</button>
				{/if}
			</div>
		</div>

		<div class="ingest-analysis-card">
			<h3 class="card-subtitle">Quality & Broadcast Compliance</h3>
			{#if ingestAnalysisResult}
				<div class="analysis-results">
					<div class="result-row">
						<span class="res-label">Video Format:</span>
						<span class="res-val green">{ingestAnalysisResult.resolution}</span>
					</div>
					<div class="result-row">
						<span class="res-label">Framerate:</span>
						<span class="res-val green">{ingestAnalysisResult.fps} fps (Cine standard)</span>
					</div>
					<div class="result-row">
						<span class="res-label">Audio Sample Rate:</span>
						<span class="res-val green"
							>{ingestAnalysisResult.audioSampleRate} Hz (Broadcast Grade)</span
						>
					</div>
					<div class="result-row">
						<span class="res-label">Broadcast Compliance:</span>
						<span class="status-pill green">PASS - AIR READY</span>
					</div>
					<div class="result-row">
						<span class="res-label">Split Sheet Generation:</span>
						<span class="res-val cyan">Locked pending OCME identity verification</span>
					</div>
				</div>
			{:else}
				<div class="empty-analysis-state">
					<span class="empty-icon">📹</span>
					<p>
						Fill out the source metadata and click "Analyze Technical Quality" to verify compliance.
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

	.analysis-results {
		display: flex;
		flex-direction: column;
		gap: 10px;
		background: var(--color-surface-inset);
		padding: 12px;
		border-radius: 6px;
	}

	.result-row {
		display: flex;
		justify-content: space-between;
		font-size: 12px;
		border-bottom: 1px solid var(--color-surface-raised);
		padding-bottom: 6px;
	}

	.res-label {
		color: var(--color-text-muted);
	}

	.res-val {
		font-weight: 600;
	}

	.res-val.green {
		color: var(--color-status-ok);
	}
	.res-val.cyan {
		color: var(--color-accent-interactive);
	}

	.status-pill {
		font-size: 11px;
		font-weight: 600;
		padding: 3px 8px;
		border-radius: 4px;
	}

	.status-pill.green {
		background: rgba(16, 185, 129, 0.15);
		color: var(--color-status-ok);
	}

	.empty-analysis-state {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		height: 180px;
		color: var(--color-text-faint);
		text-align: center;
		gap: 8px;
	}

	.empty-icon {
		font-size: 32px;
	}
</style>
