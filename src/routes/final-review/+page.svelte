<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { onMount, untrack } from 'svelte';
	import type { PageData } from './$types';
	import type {
		DeliveryContextValues,
		FinalRenderStatus,
		FinalReviewShow
	} from './+page.server';

	let { data }: { data: PageData } = $props();

	let render = $state<FinalRenderStatus>(untrack(() => data.render));
	let stalled = $state(false);
	let logTail = $state('');
	let renderError = $state('');
	let starting = $state(false);
	let pollTimer: ReturnType<typeof setInterval> | null = null;

	const inProgress = $derived(render.phase === 'rendering' || render.phase === 'mastering');

	let selectedId = $state(untrack(() => data.shows[0]?.id ?? ''));
	let form = $state<DeliveryContextValues>(untrack(initialForm));
	let deliveryBusy = $state<'deliver' | 'submit' | null>(null);
	let notice = $state<{ kind: 'ok' | 'error'; title: string; lines: string[] } | null>(null);

	function initialForm(): DeliveryContextValues {
		const base = data.delivery.context;
		const first = data.shows[0]?.id;
		const comp = first ? base.comps[first] : undefined;
		return {
			projectId: comp?.projectId ?? base.projectId,
			revision: comp?.revision ?? base.revision,
			expectedSha256: comp?.expectedSha256 ?? base.expectedSha256,
			playlistId: comp?.playlistId ?? base.playlistId,
			channelId: comp?.channelId ?? base.channelId
		};
	}

	const selectedShow = $derived(data.shows.find((show) => show.id === selectedId) ?? null);

	$effect(() => {
		if (data.shows.length > 0 && !data.shows.some((show) => show.id === selectedId)) {
			selectedId = data.shows[0]?.id ?? '';
		}
	});
	const envMissing = $derived(data.delivery.env.filter((row) => !row.present));
	const serviceMissing = $derived(
		envMissing.some(
			(row) => row.name === 'SHOWRUNNER_BASE_URL' || row.name === 'SHOWRUNNER_SERVICE_TOKEN'
		)
	);
	const registryMissing = $derived(
		envMissing.some((row) => row.name === 'REGISTRY_SYSTEM_TOKEN')
	);
	const channelEnvPresent = $derived(
		!envMissing.some((row) => row.name === 'CUBE_CHANNEL_ID')
	);

	const hasArtifact = $derived(
		Boolean(
			selectedShow?.artifacts.master.exists || selectedShow?.artifacts.render.exists
		)
	);
	const formReady = $derived(
		form.projectId.trim().length > 0 &&
			/^\d+$/u.test(form.revision.trim()) &&
			Number(form.revision) >= 1 &&
			form.expectedSha256.trim().length > 0
	);
	const canDeliver = $derived(
		Boolean(selectedShow) && hasArtifact && formReady && !serviceMissing && deliveryBusy === null
	);
	const canSubmit = $derived(
		canDeliver &&
			!registryMissing &&
			(channelEnvPresent || form.channelId.trim().length > 0) &&
			form.playlistId.trim().length > 0
	);

	onMount(() => {
		if (inProgress) startPolling();
		else void loadStatus();
		return () => stopPolling();
	});

	async function loadStatus(): Promise<void> {
		try {
			const response = await fetch('/api/local/final-render', {
				headers: { accept: 'application/json' }
			});
			const payload = (await response.json().catch(() => ({}))) as {
				status?: FinalRenderStatus;
				stalled?: boolean;
				logTail?: string;
				message?: string;
			};
			if (!response.ok || !payload.status) {
				renderError = payload.message ?? `Status read failed (HTTP ${response.status}).`;
				return;
			}
			const wasInProgress = render.phase === 'rendering' || render.phase === 'mastering';
			render = payload.status;
			if (wasInProgress && render.phase === 'done') void invalidateAll();
			stalled = payload.stalled === true;
			logTail = payload.logTail ?? '';
			renderError = '';
			if (render.phase !== 'rendering' && render.phase !== 'mastering') stopPolling();
		} catch (error) {
			renderError = error instanceof Error ? error.message : 'Status read failed.';
		}
	}

	function startPolling(): void {
		stopPolling();
		void loadStatus();
		pollTimer = setInterval(() => void loadStatus(), 2500);
	}

	function stopPolling(): void {
		if (pollTimer !== null) {
			clearInterval(pollTimer);
			pollTimer = null;
		}
	}

	async function startFinalRender(force = false): Promise<void> {
		starting = true;
		renderError = '';
		try {
			const response = await fetch(`/api/local/final-render${force ? '?force=1' : ''}`, {
				method: 'POST',
				headers: { accept: 'application/json' }
			});
			const payload = (await response.json().catch(() => ({}))) as {
				status?: FinalRenderStatus;
				message?: string;
			};
			if (!response.ok) {
				renderError = payload.message ?? `Render start refused (HTTP ${response.status}).`;
				return;
			}
			if (payload.status) render = payload.status;
			stalled = false;
			startPolling();
		} catch (error) {
			renderError = error instanceof Error ? error.message : 'Render start failed.';
		} finally {
			starting = false;
		}
	}

	function selectShow(id: string): void {
		selectedId = id;
		const base = data.delivery.context;
		const comp = base.comps[id];
		form = {
			projectId: comp?.projectId ?? base.projectId,
			revision: comp?.revision ?? base.revision,
			expectedSha256: comp?.expectedSha256 ?? base.expectedSha256,
			playlistId: comp?.playlistId ?? base.playlistId,
			channelId: comp?.channelId ?? base.channelId
		};
		notice = null;
	}

	async function submitDelivery(kind: 'deliver' | 'submit'): Promise<void> {
		const show = selectedShow;
		if (!show) return;
		deliveryBusy = kind;
		notice = null;
		try {
			const artifactPath = show.preferredArtifactPath;
			const base = {
				projectId: form.projectId.trim(),
				expectedRevision: Number(form.revision),
				expectedSha256: form.expectedSha256.trim(),
				artifactPath
			};
			const body =
				kind === 'deliver'
					? {
							...base,
							...(form.playlistId.trim()
								? { showrunnerPlaylistId: form.playlistId.trim() }
								: {})
						}
					: {
							...base,
							playlistId: form.playlistId.trim(),
							...(form.channelId.trim() ? { channelId: form.channelId.trim() } : {})
						};
			const endpoint =
				kind === 'deliver' ? data.delivery.deliverRoute : data.delivery.submitRoute;
			const response = await fetch(endpoint, {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				body: JSON.stringify(body)
			});
			const payload = (await response.json().catch(() => ({}))) as Record<string, any>;
			if (!response.ok) {
				const missing = Array.isArray(payload.missingEnv)
					? `Missing credentials: ${(payload.missingEnv as string[]).join(', ')}`
					: null;
				notice = {
					kind: 'error',
					title: String(payload.error ?? 'delivery_refused'),
					lines: [String(payload.message ?? 'The delivery lane refused.'), missing].filter(
						(line): line is string => Boolean(line)
					)
				};
				return;
			}
			if (kind === 'deliver') {
				notice = {
					kind: 'ok',
					title: 'Showrunner accepted the delivery',
					lines: [
						`idempotency key: ${payload.delivery?.idempotencyKey ?? 'unknown'}`,
						`upload: ${payload.delivery?.upload?.status ?? 'unknown'}`,
						`receipt: ${payload.delivery?.receipt?.stage ?? 'queued for encode'}`
					]
				};
			} else {
				notice = {
					kind: 'ok',
					title: 'Broadcaster submission accepted',
					lines: [
						`idempotency key: ${payload.idempotencyKey ?? 'unknown'}`,
						`broadcast: ${payload.receipt?.submission?.broadcastDid ?? 'unknown'}`,
						`channel: ${payload.receipt?.submission?.channelId ?? 'unknown'}`
					]
				};
			}
		} catch (error) {
			notice = {
				kind: 'error',
				title: 'delivery_request_failed',
				lines: [error instanceof Error ? error.message : 'The delivery request failed.']
			};
		} finally {
			deliveryBusy = null;
		}
	}

	function formatWhen(value: string | null | undefined): string {
		if (!value) return 'unknown';
		const date = new Date(value);
		if (Number.isNaN(date.getTime())) return 'unknown';
		return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
	}

	function formatBytes(bytes: number): string {
		if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
		if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
		return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
	}

	function formatDuration(seconds: number | null): string {
		if (seconds === null || !Number.isFinite(seconds)) return 'duration unknown';
		const total = Math.round(seconds);
		const hours = Math.floor(total / 3600);
		const minutes = Math.floor((total % 3600) / 60);
		const rest = total % 60;
		if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
		return `${minutes}:${String(rest).padStart(2, '0')}`;
	}

	function showArtifactState(show: FinalReviewShow): string {
		if (show.artifacts.master.exists && show.artifacts.render.exists) return 'rendered + mastered';
		if (show.artifacts.master.exists) return 'mastered';
		if (show.artifacts.render.exists) return 'rendered';
		return 'not rendered';
	}
</script>

<svelte:head>
	<title>Final Review · DJ Sets</title>
	<meta
		name="description"
		content="Review the rendered DJ Sets shows, the excluded and leftover media, and the final render, master and delivery gates."
	/>
</svelte:head>

<main class="final-review">
	<header class="page-header">
		<div>
			<p class="eyebrow">DJ Sets · Final Review</p>
			<h1>Final Review</h1>
			<p class="lede">
				The exact shows that will be broadcast, the media deliberately left out, and the
				render, master and delivery gates that stand between them and the channel.
			</p>
		</div>
		<a class="channel-link" href={data.delivery.channelHref}>Open channel studio →</a>
	</header>

	{#if !data.available}
		<section class="notice notice-warn" aria-live="polite">
			<h2>No review data yet</h2>
			<p>{data.reason ?? 'The compilation summary could not be read.'}</p>
			<p class="mono">{data.summaryPath}</p>
		</section>
	{/if}

	<section class="stats" aria-label="Review totals">
		<div class="stat">
			<span class="stat-value">{data.cleanClips}</span>
			<span class="stat-label">clean videos</span>
		</div>
		<div class="stat">
			<span class="stat-value">{data.shows.length}</span>
			<span class="stat-label">shows</span>
		</div>
		<div class="stat">
			<span class="stat-value">{data.premieres}</span>
			<span class="stat-label">premieres</span>
		</div>
		<div class="stat">
			<span class="stat-value">{data.flagged.length + data.skipped.length}</span>
			<span class="stat-label">flagged / excluded</span>
		</div>
		<div class="stat">
			<span class="stat-value">{data.leftover.length}</span>
			<span class="stat-label">leftover for another show</span>
		</div>
		<div class="stat">
			<span class="stat-value">{data.targetSeconds / 60}</span>
			<span class="stat-label">minutes per show</span>
		</div>
	</section>

	<section class="panel render-panel" aria-labelledby="render-heading">
		<div class="panel-head">
			<div>
				<h2 id="render-heading">Final Render &amp; Master</h2>
				<p class="panel-sub">
					Renders every show exactly, then runs the publication master. Success is written
					only after every file is probed for video, audio and duration.
				</p>
			</div>
			<span class="phase-pill {render.phase}">
				<span class="dot {render.phase}" aria-hidden="true"></span>
				{render.phase}
			</span>
		</div>

		<div class="render-meta">
			<span>comp: <strong>{render.comp ?? '—'}</strong></span>
			<span>started: <strong>{formatWhen(render.startedAt)}</strong></span>
			<span>updated: <strong>{formatWhen(render.updatedAt)}</strong></span>
			{#if render.finishedAt}<span>finished: <strong>{formatWhen(render.finishedAt)}</strong></span>{/if}
			{#if render.verified}<span class="ok-text">probe-verified</span>{/if}
		</div>

		{#if render.error}
			<p class="error-line" role="alert">{render.error}</p>
		{/if}
		{#if stalled}
			<p class="error-line" role="alert">
				The runner has not updated for six hours. Treat it as dead and restart with force.
			</p>
		{/if}
		{#if renderError}
			<p class="error-line" role="alert">{renderError}</p>
		{/if}

		<div class="actions">
			<button
				type="button"
				class="primary"
				onclick={() => startFinalRender(false)}
				disabled={starting || inProgress}
			>
				{starting ? 'Starting…' : inProgress ? 'Final render in progress…' : 'Final Render & Master'}
			</button>
			{#if stalled}
				<button
					type="button"
					class="secondary"
					onclick={() => startFinalRender(true)}
					disabled={starting}
				>
					Restart dead runner
				</button>
			{/if}
			<span class="hint">
				<code>npx tsx scripts/dj-sets-build-compilations-v2.mts --all</code>
				then
				<code>npx tsx scripts/dj-sets-master.mts --all --target publication</code>
			</span>
		</div>

		{#if render.verification}
			<details class="verification" open={!render.verification.ok}>
				<summary>
					Probe verification —
					{render.verification.ok ? 'all artifacts pass' : `${render.verification.failures.length} failure(s)`}
				</summary>
				<ul class="probe-list">
					{#each render.verification.artifacts as artifact (artifact.comp + artifact.kind)}
						<li class:probe-fail={!artifact.ok}>
							<span class="mono">{artifact.comp}</span>
							<span class="probe-kind">{artifact.kind}</span>
							<span>{artifact.ok ? 'ok' : artifact.problem}</span>
							<span class="probe-duration">{formatDuration(artifact.durationSeconds)}</span>
							<span class="probe-bytes">{formatBytes(artifact.bytes)}</span>
						</li>
					{/each}
				</ul>
			</details>
		{/if}

		{#if logTail}
			<details class="log">
				<summary>Runner log tail</summary>
				<pre>{logTail}</pre>
			</details>
		{/if}

		<p class="path-line">
			status <code>{data.statusPath}</code> · log <code>{data.logPath}</code>
		</p>
	</section>

	<section class="panel delivery-panel" aria-labelledby="delivery-heading">
		<div class="panel-head">
			<div>
				<h2 id="delivery-heading">Finalize &amp; Broadcast</h2>
				<p class="panel-sub">
					Finalize uploads the artifact and binds the encoded wheel to the Showrunner show
					playlist; Upload to broadcaster publishes that approved wheel. Both call the existing
					delivery lane — nothing is uploaded from this page, and no success is shown unless
					Showrunner returns a receipt.
				</p>
			</div>
			<a class="channel-link" href={data.delivery.channelHref}>Schedule in the channel studio →</a>
		</div>

		{#if envMissing.length > 0}
			<div class="notice notice-warn" role="status">
				<h3>Credentials gate</h3>
				<p>These names are not provisioned. The matching button stays disabled.</p>
				<ul class="env-list">
					{#each data.delivery.env as row (row.name)}
						<li class:missing={!row.present}>
							<code>{row.name}</code>
							<span>{row.present ? 'present' : 'missing'}</span>
							<span class="env-purpose">{row.purpose}</span>
						</li>
					{/each}
				</ul>
			</div>
		{/if}

		{#if data.shows.length > 0}
			<div class="show-picker" role="group" aria-label="Select a show">
				{#each data.shows as show (show.id)}
					<button
						type="button"
						class="show-tab"
						class:active={show.id === selectedId}
						aria-pressed={show.id === selectedId}
						onclick={() => selectShow(show.id)}
					>
						{show.title}
					</button>
				{/each}
			</div>
		{/if}

		{#if selectedShow}
			<p class="artifact-line">
				Artifact: <code>{selectedShow.preferredArtifactPath}</code>
				<span class="artifact-state">{showArtifactState(selectedShow)}</span>
			</p>
		{/if}

		<p class="form-help">
			Project ID, revision and draft SHA-256 come from the saved DJ Sets draft. The playlist ID
			comes from the Showrunner show. If
			<code>delivery-context.json</code> sits beside the compilation summary, these fields are
			prefilled from it.
		</p>

		<div class="form-grid">
			<label>
				<span>Project ID</span>
				<input bind:value={form.projectId} placeholder="saved DJ Sets draft id" autocomplete="off" />
			</label>
			<label>
				<span>Revision</span>
				<input bind:value={form.revision} placeholder="1" inputmode="numeric" autocomplete="off" />
			</label>
			<label>
				<span>Draft SHA-256</span>
				<input bind:value={form.expectedSha256} placeholder="64 hex characters" autocomplete="off" />
			</label>
			<label>
				<span>Showrunner playlist ID</span>
				<input bind:value={form.playlistId} placeholder="show playlist id" autocomplete="off" />
			</label>
			<label>
				<span>Channel ID <span class="optional">optional</span></span>
				<input bind:value={form.channelId} placeholder="defaults to CUBE_CHANNEL_ID" autocomplete="off" />
			</label>
		</div>

		<div class="actions">
			<button
				type="button"
				class="primary"
				onclick={() => submitDelivery('deliver')}
				disabled={!canDeliver}
				title={serviceMissing ? 'SHOWRUNNER_BASE_URL / SHOWRUNNER_SERVICE_TOKEN are required' : undefined}
			>
				{deliveryBusy === 'deliver' ? 'Finalizing…' : 'Finalize playlist with Showrunner'}
			</button>
			<button
				type="button"
				class="secondary"
				onclick={() => submitDelivery('submit')}
				disabled={!canSubmit}
				title={registryMissing ? 'REGISTRY_SYSTEM_TOKEN is required' : undefined}
			>
				{deliveryBusy === 'submit' ? 'Submitting…' : 'Upload to broadcaster'}
			</button>
		</div>

		{#if selectedShow && !hasArtifact}
			<p class="form-help">Render this show before delivery; no artifact exists yet.</p>
		{:else if !formReady}
			<p class="form-help">
				A saved draft project ID, revision and SHA-256 are required before delivery.
			</p>
		{/if}

		{#if notice}
			<div class="notice {notice.kind === 'ok' ? 'notice-ok' : 'notice-error'}" role="status">
				<h3>{notice.title}</h3>
				{#each notice.lines as line, index (index)}
					<p class="mono">{line}</p>
				{/each}
			</div>
		{/if}

		<details class="contract">
			<summary>Exact routes and environment</summary>
			<dl class="contract-list">
				<div><dt>Final render</dt><dd><code>POST /api/local/final-render</code></dd></div>
				<div><dt>Render status</dt><dd><code>GET /api/local/final-render</code></dd></div>
				<div>
					<dt>Finalize playlist</dt>
					<dd><code>POST {data.delivery.deliverRoute}</code> → Showrunner <code>{data.delivery.showrunnerUploadsRoute}</code></dd>
				</div>
				<div>
					<dt>Broadcast submit</dt>
					<dd><code>POST {data.delivery.submitRoute}</code> → Showrunner <code>{data.delivery.showrunnerSubmitRoute}</code></dd>
				</div>
				<div>
					<dt>Add wheel to channel</dt>
					<dd><code>POST {data.delivery.showrunnerAddToChannelRoute}</code> (showrunner-link)</dd>
				</div>
				<div><dt>Channel scheduling</dt><dd><a href={data.delivery.channelHref}>{data.delivery.channelHref}</a></dd></div>
				<div><dt>Environment</dt><dd><code>SHOWRUNNER_BASE_URL</code>, <code>SHOWRUNNER_SERVICE_TOKEN</code>, <code>REGISTRY_SYSTEM_TOKEN</code>, <code>CUBE_CHANNEL_ID</code></dd></div>
				<div><dt>Status file</dt><dd><code>.media-studio/artifacts/final-render-status.json</code></dd></div>
			</dl>
		</details>
	</section>

	<section class="shows" aria-labelledby="shows-heading">
		<div class="section-head">
			<h2 id="shows-heading">Shows</h2>
			<p>{data.shows.length} exact {data.targetSeconds / 60}-minute shows</p>
		</div>

		{#each data.shows as show (show.id)}
			<article class="show-card" aria-labelledby={'show-' + show.id}>
				<header class="show-head">
					<div>
						<h3 id={'show-' + show.id}>{show.title}</h3>
						<p class="show-meta">
							{show.clipCount} videos · {show.bumperCount} bumpers · branded intro
							{show.introSeconds === null ? '—' : `${show.introSeconds}s`} ·
							{show.premieres} premiere{show.premieres === 1 ? '' : 's'}
						</p>
					</div>
					<div class="badges">
						<span class="badge" class:badge-ok={show.exact}>{show.exact ? 'exact' : 'inexact'}</span>
						<span class="badge" class:badge-ok={show.noTrim}>{show.noTrim ? 'no trim' : 'trimmed'}</span>
						{#if show.totalFrames}<span class="badge mono">{show.totalFrames.toLocaleString('en-US')} frames</span>{/if}
						<span class="badge artifact-badge" class:badge-ok={show.artifacts.render.exists}>
							{show.artifacts.render.exists ? 'rendered' : 'not rendered'}
						</span>
						<span class="badge artifact-badge" class:badge-ok={show.artifacts.master.exists}>
							{show.artifacts.master.exists ? 'mastered' : 'not mastered'}
						</span>
					</div>
				</header>

				<div class="show-body">
					<ol class="clip-list">
						{#each show.clips as clip, index (show.id + '-' + index + '-' + clip.name)}
							<li class:premiere={clip.premiere}>
								<span class="clip-index">{index + 1}</span>
								<span class="clip-main">
									<span class="clip-name">
										{clip.name}
										{#if clip.premiere}<span class="badge badge-premiere">premiere</span>{/if}
									</span>
									<span class="clip-creator">{clip.creator}</span>
								</span>
								<span class="clip-uploaded">{clip.uploadedAtLabel}</span>
								<span class="clip-duration">{formatDuration(clip.durationSeconds)}</span>
							</li>
						{/each}
					</ol>

					<aside class="show-aside">
						<div class="aside-block">
							<h4>Bumpers</h4>
							{#if show.bumpers.length > 0}
								<ul class="chip-list">
									{#each show.bumpers as bumper (show.id + bumper)}
										<li class:chip-end={bumper === show.endBumper}>{bumper}</li>
									{/each}
								</ul>
							{:else}
								<p class="muted">No bumper segments recorded.</p>
							{/if}
						</div>
						<div class="aside-block">
							<h4>Bookends</h4>
							<p><span class="label">Branded intro</span> generated AIMVC · {show.introSeconds ?? '—'}s</p>
							<p><span class="label">TheBass end</span> <code>{show.endBumper ?? data.endBumper ?? '—'}</code></p>
							{#if show.premiereBumper}
								<p><span class="label">Premiere bumper</span> <code>{show.premiereBumper}</code></p>
							{/if}
						</div>
						<div class="aside-block">
							<h4>Artifacts</h4>
							<p>
								<span class="label">Render</span>
								<code>{formatBytes(show.artifacts.render.bytes)}</code>
								<span class="muted">{formatWhen(show.artifacts.render.modifiedAt)}</span>
							</p>
							<p>
								<span class="label">Master</span>
								<code>{formatBytes(show.artifacts.master.bytes)}</code>
								<span class="muted">{formatWhen(show.artifacts.master.modifiedAt)}</span>
							</p>
						</div>
					</aside>
				</div>
			</article>
		{/each}
	</section>

	<section class="split" aria-label="Excluded and leftover media">
		<div class="panel">
			<div class="panel-head">
				<div>
					<h2>Flagged / excluded</h2>
					<p class="panel-sub">Not in any show. Each row names the reason it was held out.</p>
				</div>
			</div>
			{#if data.flagged.length === 0}
				<p class="muted">Nothing flagged.</p>
			{:else}
				<ul class="flagged-list">
					{#each data.flagged as row (row.name)}
						<li>
							<div class="flagged-main">
								<span class="flagged-name">{row.name}</span>
								{#if row.premiere}<span class="badge badge-premiere">premiere</span>{/if}
								{#if row.excluded}<span class="badge badge-warn">excluded</span>{/if}
							</div>
							<span class="flagged-meta">
								{row.issues.length > 0 ? row.issues.join(', ') : 'excluded'} · uploaded
								{row.uploadedAtLabel}
							</span>
						</li>
					{/each}
				</ul>
			{/if}

			{#if data.skipped.length > 0}
				<h3 class="subhead">Excluded for length — never cut</h3>
				<ul class="leftover-list">
					{#each data.skipped as row (row.name)}
						<li><code>{row.name}</code><span>{formatDuration(row.durationSeconds)}</span></li>
					{/each}
				</ul>
			{/if}
		</div>

		<div class="panel">
			<div class="panel-head">
				<div>
					<h2>Leftover</h2>
					<p class="panel-sub">Under-filled bins held for another show. Nothing is discarded.</p>
				</div>
			</div>
			{#if data.leftover.length === 0}
				<p class="muted">No leftover media.</p>
			{:else}
				<ul class="leftover-list">
					{#each data.leftover as row (row.name)}
						<li><code>{row.name}</code><span>{formatDuration(row.durationSeconds)}</span></li>
					{/each}
				</ul>
			{/if}
		</div>
	</section>

	<footer class="review-footer">
		<p>
			Summary generated {formatWhen(data.generatedAt)} from
			<code>{data.summaryPath}</code>.
		</p>
	</footer>
</main>

<style>
	.final-review {
		display: flex;
		flex-direction: column;
		gap: 24px;
		width: 100%;
		max-width: 1240px;
		margin: 0 auto;
		padding: 32px 24px 96px;
		color: var(--color-text-primary);
	}

	.page-header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 24px;
	}

	.eyebrow {
		margin: 0 0 6px;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		letter-spacing: var(--tracking-wide);
		text-transform: uppercase;
	}

	h1 {
		margin: 0;
		font-family: var(--font-display);
		font-size: var(--text-4xl);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-tight);
	}

	.lede {
		max-width: 760px;
		margin: 8px 0 0;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		line-height: var(--leading-relaxed);
	}

	.channel-link {
		flex: none;
		padding: 9px 14px;
		border: 1px solid var(--color-accent-interactive-border);
		border-radius: var(--radius-md);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		text-decoration: none;
	}

	.channel-link:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: var(--focus-ring-offset);
	}

	.stats {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
		gap: 12px;
	}

	.stat,
	.panel,
	.show-card {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow-sm);
	}

	.stat {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 14px 16px;
	}

	.stat-value {
		font-family: var(--font-display);
		font-size: var(--text-2xl);
		font-weight: var(--weight-bold);
	}

	.stat-label {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		letter-spacing: var(--tracking-wide);
		text-transform: uppercase;
	}

	.panel,
	.show-card {
		padding: 18px;
	}

	.panel-head,
	.section-head,
	.show-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 18px;
	}

	h2,
	h3,
	h4 {
		margin: 0;
		font-weight: var(--weight-semibold);
	}

	h2 {
		font-size: var(--text-xl);
	}

	h3 {
		font-size: var(--text-lg);
	}

	h4 {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		letter-spacing: var(--tracking-wide);
		text-transform: uppercase;
	}

	.panel-sub,
	.show-meta,
	.section-head p {
		margin: 5px 0 0;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		line-height: var(--leading-normal);
	}

	.phase-pill {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		padding: 5px 10px;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-full);
		background: var(--color-surface-inset);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		letter-spacing: var(--tracking-wide);
		text-transform: uppercase;
		white-space: nowrap;
	}

	.dot {
		width: 7px;
		height: 7px;
		border-radius: var(--radius-full);
		background: var(--color-text-muted);
	}

	.dot.rendering,
	.dot.mastering {
		background: var(--color-status-warn);
	}

	.dot.done {
		background: var(--color-status-ok);
	}

	.dot.failed {
		background: var(--color-status-danger);
	}

	.render-meta {
		display: flex;
		flex-wrap: wrap;
		gap: 8px 18px;
		margin: 14px 0 0;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}

	.render-meta strong {
		color: var(--color-text-secondary);
		font-weight: var(--weight-medium);
	}

	.ok-text {
		color: var(--color-status-ok);
		font-weight: var(--weight-semibold);
	}

	.error-line {
		margin: 12px 0 0;
		color: var(--color-status-danger);
		font-size: var(--text-xs);
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px;
		margin-top: 16px;
	}

	button {
		min-height: 40px;
		padding: 8px 14px;
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
	}

	button:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: var(--focus-ring-offset);
	}

	button:disabled {
		cursor: not-allowed;
		opacity: 0.5;
	}

	.primary {
		border: 1px solid var(--color-accent-interactive-border);
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
	}

	.secondary {
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
	}

	.hint {
		color: var(--color-text-faint);
		font-size: var(--text-2xs);
	}

	code,
	.mono {
		font-family: var(--font-mono);
		font-size: var(--text-xs);
	}

	.verification,
	.log,
	.contract {
		margin-top: 14px;
		border-top: 1px solid var(--color-border-subtle);
		padding-top: 12px;
	}

	summary {
		cursor: pointer;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
	}

	.probe-list,
	.flagged-list,
	.leftover-list,
	.env-list,
	.chip-list {
		list-style: none;
		margin: 10px 0 0;
		padding: 0;
	}

	.probe-list li {
		display: grid;
		grid-template-columns: 90px 70px 1fr auto auto;
		gap: 10px;
		padding: 5px 0;
		border-bottom: 1px solid var(--color-border-subtle);
		font-size: var(--text-2xs);
	}

	.probe-fail {
		color: var(--color-status-danger);
	}

	.probe-kind,
	.probe-duration,
	.probe-bytes {
		color: var(--color-text-muted);
	}

	.log pre {
		max-height: 220px;
		margin: 10px 0 0;
		padding: 12px;
		overflow: auto;
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		color: var(--color-text-secondary);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}

	.path-line {
		margin: 12px 0 0;
		color: var(--color-text-faint);
		font-size: var(--text-2xs);
		overflow-wrap: anywhere;
	}

	.notice {
		padding: 14px;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface-inset);
	}

	.notice h2,
	.notice h3 {
		font-size: var(--text-base);
	}

	.notice p {
		margin: 6px 0 0;
		font-size: var(--text-xs);
		line-height: var(--leading-normal);
	}

	.notice-warn {
		border-color: var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
	}

	.notice-ok {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
	}

	.notice-error {
		border-color: var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
	}

	.env-list {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.env-list li {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		align-items: baseline;
		font-size: var(--text-2xs);
	}

	.env-list li span:first-of-type {
		color: var(--color-status-ok);
		font-weight: var(--weight-semibold);
	}

	.env-list li.missing span:first-of-type {
		color: var(--color-status-danger);
	}

	.env-purpose {
		color: var(--color-text-muted);
	}

	.show-picker {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-top: 14px;
	}

	.show-tab {
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-inset);
		color: var(--color-text-muted);
	}

	.show-tab.active {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}

	.artifact-line {
		margin: 12px 0 0;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		overflow-wrap: anywhere;
	}

	.artifact-state {
		margin-left: 8px;
		color: var(--color-text-secondary);
		font-weight: var(--weight-semibold);
	}

	.form-help {
		margin: 8px 0 0;
		color: var(--color-text-faint);
		font-size: var(--text-2xs);
		line-height: var(--leading-normal);
	}

	.form-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
		gap: 10px;
		margin-top: 14px;
	}

	label {
		display: flex;
		flex-direction: column;
		gap: 5px;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
	}

	input {
		min-height: 38px;
		padding: 7px 10px;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		font-family: var(--font-mono);
		font-size: var(--text-xs);
	}

	input:focus-visible {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		outline-offset: var(--focus-ring-offset);
	}

	.optional {
		color: var(--color-text-faint);
		font-weight: var(--weight-regular);
	}

	.contract-list {
		display: flex;
		flex-direction: column;
		gap: 7px;
		margin: 10px 0 0;
	}

	.contract-list > div {
		display: grid;
		grid-template-columns: 150px 1fr;
		gap: 12px;
	}

	.contract-list dt {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
	}

	.contract-list dd {
		margin: 0;
		font-size: var(--text-2xs);
		overflow-wrap: anywhere;
	}

	.shows {
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.section-head {
		align-items: baseline;
	}

	.show-card {
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.badges {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 5px;
	}

	.badge {
		display: inline-flex;
		align-items: center;
		padding: 2px 8px;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-full);
		background: var(--color-surface-inset);
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		letter-spacing: var(--tracking-wide);
		text-transform: uppercase;
		white-space: nowrap;
	}

	.badge-ok {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}

	.badge-warn {
		border-color: var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}

	.badge-premiere {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}

	.show-body {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 290px;
		gap: 18px;
	}

	.clip-list {
		display: flex;
		flex-direction: column;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.clip-list li {
		display: grid;
		grid-template-columns: 26px minmax(0, 1fr) 150px 64px;
		gap: 10px;
		align-items: baseline;
		padding: 8px 0;
		border-bottom: 1px solid var(--color-border-subtle);
	}

	.clip-list li:last-child {
		border-bottom: 0;
	}

	.clip-list li.premiere {
		background: var(--color-accent-interactive-soft);
		border-radius: var(--radius-sm);
		padding-inline: 8px;
	}

	.clip-index {
		color: var(--color-text-faint);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
	}

	.clip-main {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.clip-name {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		color: var(--color-text-primary);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		overflow-wrap: anywhere;
	}

	.clip-creator,
	.clip-uploaded,
	.clip-duration {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
	}

	.clip-uploaded {
		white-space: nowrap;
	}

	.clip-duration {
		font-family: var(--font-mono);
		text-align: right;
	}

	.show-aside {
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding-left: 16px;
		border-left: 1px solid var(--color-border-subtle);
	}

	.aside-block p {
		margin: 5px 0 0;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		line-height: var(--leading-normal);
	}

	.label {
		display: inline-block;
		min-width: 84px;
		color: var(--color-text-secondary);
		font-weight: var(--weight-semibold);
	}

	.chip-list {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}

	.chip-list li {
		padding: 2px 7px;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-full);
		background: var(--color-surface-inset);
		color: var(--color-text-muted);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
	}

	.chip-list li.chip-end {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
	}

	.split {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(360px, 1fr));
		gap: 14px;
	}

	.flagged-list {
		display: flex;
		flex-direction: column;
		gap: 0;
	}

	.flagged-list li {
		display: flex;
		flex-direction: column;
		gap: 3px;
		padding: 8px 0;
		border-bottom: 1px solid var(--color-border-subtle);
	}

	.flagged-main {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}

	.flagged-name {
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		overflow-wrap: anywhere;
	}

	.flagged-meta {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
	}

	.subhead {
		margin-top: 16px;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
	}

	.leftover-list {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.leftover-list li {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 12px;
		padding: 5px 0;
		border-bottom: 1px solid var(--color-border-subtle);
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
	}

	.leftover-list code {
		overflow-wrap: anywhere;
	}

	.muted {
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}

	.review-footer {
		color: var(--color-text-faint);
		font-size: var(--text-2xs);
	}

	@media (max-width: 900px) {
		.show-body {
			grid-template-columns: 1fr;
		}

		.show-aside {
			padding-left: 0;
			border-left: 0;
			border-top: 1px solid var(--color-border-subtle);
			padding-top: 12px;
		}

		.clip-list li {
			grid-template-columns: 24px minmax(0, 1fr) 110px 54px;
		}
	}

	@media (max-width: 640px) {
		.final-review {
			padding: 20px 14px 64px;
		}

		.page-header,
		.panel-head,
		.section-head,
		.show-head {
			flex-direction: column;
		}

		.badges {
			justify-content: flex-start;
		}

		.clip-list li {
			grid-template-columns: 20px minmax(0, 1fr) 54px;
		}

		.clip-uploaded {
			display: none;
		}
	}
</style>
