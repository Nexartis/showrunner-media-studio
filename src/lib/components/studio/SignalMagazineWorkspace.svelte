<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { onMount } from 'svelte';
	import type {
		PublishedIssueRecord,
		ResearchTopic,
		ResearchTopicDetail,
		SignalArticle,
		SignalDraft,
		SignalEditorialTask,
		SignalIssueSummary,
		SignalIssueWorkspace,
		SignalSearchHit
	} from '@nexartis/signal-core';

	interface Props {
		embedded?: boolean;
		boundCompId?: string | null;
		initialTab?: 'research' | 'composer' | 'flipper' | 'magazine';
		onDraftStateChange?: (state: { dirty: boolean; busy: boolean }) => void;
		onNavigateStation?: (
			station: string,
			options?: { finalReview?: boolean; projectId?: string; tab?: string }
		) => void;
	}

	let {
		embedded = false,
		boundCompId = null,
		initialTab = 'magazine',
		onDraftStateChange,
		onNavigateStation
	}: Props = $props();

	$effect(() => {
		void boundCompId;
		void initialTab;
		onDraftStateChange?.({ dirty: articleDirty, busy });
	});

	interface ShowTrackRef {
		id: string;
		kind?: string;
		role?: string;
		label?: string;
		title?: string;
		artist?: string;
		creatorName?: string;
		handle?: string;
		contentDid?: string;
		sourceSha256?: string;
		durationSeconds?: number;
		genre?: string;
	}

	interface ShowCompSummary {
		id: string;
		name?: string;
		title?: string;
		clipIds?: string[];
		items?: ShowTrackRef[];
	}

	interface CatalogSummaryItem {
		id: string;
		label?: string;
		title?: string;
		artist?: string;
		creatorName?: string;
		brandingCredits?: string;
		contentDid?: string;
		sha256?: string;
		durationSeconds?: number;
		genre?: string;
	}

	type DeskMode = 'magazine' | 'research';

	let mode = $state<DeskMode>('magazine');
	let loading = $state(true);
	let busy = $state(false);
	let toast = $state('');
	let toastTimer: ReturnType<typeof setTimeout> | null = null;
	let error = $state('');

	let signalMode = $state<'embedded' | 'remote'>('embedded');
	let exaConfigured = $state(false);
	let counts = $state({
		topics: 0,
		verifiedDocs: 0,
		totalDocs: 0,
		issues: 0,
		publishedIssues: 0
	});

	// Magazine / Show-linked Editorial state
	let shows = $state<ShowCompSummary[]>([]);
	let showCatalogById = $state<Map<string, CatalogSummaryItem>>(new Map());
	let issues = $state<SignalIssueSummary[]>([]);
	let selectedIssueNumber = $state<number | null>(null);
	let workspace = $state<SignalIssueWorkspace | null>(null);
	let selectedTaskId = $state('');
	let editorPreview = $state(false);
	let draftTitle = $state('');
	let draftDek = $state('');
	let draftBody = $state('');
	let articleDirty = $state(false);
	let syncingShowId = $state('');
	let publishing = $state(false);
	let newIssueTitle = $state('');
	let showCreateIssue = $state(false);

	// Research Monster Desk state
	let topics = $state<ResearchTopic[]>([]);
	let searchQuery = $state('');
	let searchHits = $state<SignalSearchHit[]>([]);
	let topicFilter = $state<'all' | 'verified' | 'review' | 'open'>('all');
	let selectedTopicId = $state('');
	let topicDetail = $state<ResearchTopicDetail | null>(null);
	let newTopicSubject = $state('');
	let newTopicWork = $state('');
	let runningTopicId = $state('');

	const activeTask = $derived<SignalEditorialTask | null>(
		workspace?.tasks.find((t) => t.id === selectedTaskId) ?? workspace?.tasks[0] ?? null
	);

	const filteredTopics = $derived.by(() => {
		const q = searchQuery.trim().toLowerCase();
		return topics.filter((t) => {
			if (topicFilter === 'verified' && t.status !== 'draft_ready' && t.status !== 'handed_off') {
				return false;
			}
			if (topicFilter === 'review' && t.status !== 'needs_operator') return false;
			if (topicFilter === 'open' && t.status !== 'open' && t.status !== 'running') return false;
			if (!q) return true;
			return `${t.subject} ${t.featuredWork} ${t.seedHandles.join(' ')}`.toLowerCase().includes(q);
		});
	});

	const issueByCompId = $derived(
		new Map(
			issues
				.filter((i) => i.linkedShow?.compId)
				.map((i) => [i.linkedShow!.compId, i] as [string, SignalIssueSummary])
		)
	);

	function showToast(msg: string): void {
		toast = msg;
		if (toastTimer) clearTimeout(toastTimer);
		toastTimer = setTimeout(() => {
			toast = '';
		}, 4200);
	}

	function stageBadgeClass(stage: string): string {
		if (stage === 'published' || stage === 'approved' || stage === 'draft_ready') return 'ok';
		if (stage === 'review' || stage === 'drafting' || stage === 'needs_operator' || stage === 'running') {
			return 'warn';
		}
		return 'neutral';
	}

	function syncEditorFields(article: SignalArticle | null | undefined): void {
		draftTitle = article?.title ?? '';
		draftDek = article?.dek ?? '';
		draftBody = article?.body ?? '';
		articleDirty = false;
	}

	async function loadOverview(): Promise<void> {
		loading = true;
		error = '';
		try {
			const [overviewRes, showsRes] = await Promise.all([
				fetch('/api/local/signal/overview'),
				fetch('/api/local/show-compiler/state').catch(() => null)
			]);
			const overview = (await overviewRes.json()) as {
				ok?: boolean;
				mode?: 'embedded' | 'remote';
				exaConfigured?: boolean;
				counts?: typeof counts;
				topics?: ResearchTopic[];
				issues?: SignalIssueSummary[];
				message?: string;
			};
			if (!overviewRes.ok || !overview.ok) {
				throw new Error(overview.message ?? 'SIGNAL desk unavailable');
			}
			signalMode = overview.mode ?? 'embedded';
			exaConfigured = Boolean(overview.exaConfigured);
			if (overview.counts) counts = overview.counts;
			topics = overview.topics ?? [];
			issues = overview.issues ?? [];

			if (showsRes?.ok) {
				const showData = (await showsRes.json()) as {
					data?: { comps?: ShowCompSummary[]; catalog?: CatalogSummaryItem[] };
					comps?: ShowCompSummary[];
					catalog?: CatalogSummaryItem[];
				};
				shows = showData.data?.comps ?? showData.comps ?? [];
				const cat = showData.data?.catalog ?? showData.catalog ?? [];
				showCatalogById = new Map(cat.map((c) => [c.id, c]));
			}

			// Honor URL params (?topic=... or ?issue=...) when deep-linked from Brand & Label / Show Compiler
			if (typeof window !== 'undefined') {
				const params = new URLSearchParams(window.location.search);
				const topicParam = params.get('topic');
				const issueParam = Number(params.get('issue') || 0);
				if (topicParam && topics.some((t) => t.id === topicParam)) {
					mode = 'research';
					selectedTopicId = topicParam;
				}
				if (issueParam > 0 && issues.some((i) => i.issueNumber === issueParam)) {
					mode = 'magazine';
					selectedIssueNumber = issueParam;
				}
			}

			if (!selectedIssueNumber && issues.length > 0) {
				selectedIssueNumber = issues[0].issueNumber;
			}
			if (selectedIssueNumber) {
				await loadIssueWorkspace(selectedIssueNumber);
			}
			if (!selectedTopicId && topics.length > 0) {
				selectedTopicId = topics[0].id;
			}
			if (selectedTopicId) {
				await loadTopicDetail(selectedTopicId);
			}
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			loading = false;
		}
	}

	async function loadIssueWorkspace(issueNumber: number): Promise<void> {
		selectedIssueNumber = issueNumber;
		try {
			const res = await fetch(`/api/local/signal/issues/${issueNumber}`);
			const data = (await res.json()) as {
				ok?: boolean;
				workspace?: SignalIssueWorkspace;
				message?: string;
			};
			if (!res.ok || !data.ok || !data.workspace) {
				throw new Error(data.message ?? 'Could not load issue');
			}
			workspace = data.workspace;
			const nextTask =
				data.workspace.tasks.find((t) => t.id === selectedTaskId) ??
				data.workspace.tasks[0] ??
				null;
			selectedTaskId = nextTask?.id ?? '';
			syncEditorFields(nextTask?.article);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		}
	}

	function selectTask(task: SignalEditorialTask): void {
		selectedTaskId = task.id;
		editorPreview = false;
		syncEditorFields(task.article);
	}

	async function syncShowToMagazine(show: ShowCompSummary): Promise<void> {
		syncingShowId = show.id;
		error = '';
		try {
			const rawRefs: ShowTrackRef[] =
				Array.isArray(show.items) && show.items.length > 0
					? show.items
					: (show.clipIds ?? []).map((id) => ({ id, kind: 'clip' }));
			const tracks = rawRefs.map((ref, position) => {
				const cat = showCatalogById.get(ref.id);
				return {
					title: ref.title || ref.label || cat?.label || cat?.title || `Track ${position + 1}`,
					artist: ref.artist || ref.creatorName || cat?.artist || cat?.creatorName || '',
					handle: ref.handle || cat?.brandingCredits,
					contentDid: ref.contentDid || cat?.contentDid,
					sourceSha256: ref.sourceSha256 || cat?.sha256,
					durationSeconds: ref.durationSeconds || cat?.durationSeconds,
					genre: ref.genre || cat?.genre,
					isPremiere: ref.role === 'premiere' || ref.kind === 'premiere',
					position
				};
			});
			const res = await fetch('/api/local/signal/issues/sync-show', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					compId: show.id,
					showTitle: show.title || show.name || show.id,
					tracks,
					autoResearch: true
				})
			});
			const data = (await res.json()) as {
				ok?: boolean;
				workspace?: SignalIssueWorkspace;
				tasksCreated?: number;
				researchedCount?: number;
				message?: string;
			};
			if (!res.ok || !data.ok || !data.workspace) {
				throw new Error(data.message ?? 'Show sync failed');
			}
			workspace = data.workspace;
			selectedIssueNumber = data.workspace.issue.issueNumber;
			selectedTaskId = data.workspace.tasks[0]?.id ?? '';
			syncEditorFields(data.workspace.tasks[0]?.article);
			await loadOverview();
			showToast(
				`Synced "${show.name || show.id}" → Issue ${data.workspace.issue.label} (${data.tasksCreated ?? 0} article(s) seeded, ${data.researchedCount ?? 0} creator(s) researched).`
			);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			syncingShowId = '';
		}
	}

	async function createStandaloneIssue(): Promise<void> {
		if (!newIssueTitle.trim()) return;
		busy = true;
		error = '';
		try {
			const res = await fetch('/api/local/signal/issues', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: newIssueTitle.trim() })
			});
			const data = (await res.json()) as {
				ok?: boolean;
				issue?: SignalIssueSummary;
				message?: string;
			};
			if (!res.ok || !data.ok || !data.issue) {
				throw new Error(data.message ?? 'Could not create issue');
			}
			newIssueTitle = '';
			showCreateIssue = false;
			selectedIssueNumber = data.issue.issueNumber;
			await loadOverview();
			showToast(`Created SIGNAL Issue ${data.issue.label}.`);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			busy = false;
		}
	}

	async function generateDrafts(task: SignalEditorialTask): Promise<void> {
		busy = true;
		error = '';
		try {
			const res = await fetch(`/api/local/signal/tasks/${encodeURIComponent(task.id)}/drafts`, {
				method: 'POST'
			});
			const data = (await res.json()) as { ok?: boolean; drafts?: SignalDraft[]; message?: string };
			if (!res.ok || !data.ok) throw new Error(data.message ?? 'Draft generation failed');
			if (selectedIssueNumber) await loadIssueWorkspace(selectedIssueNumber);
			showToast(`Generated ${data.drafts?.length ?? 3} SIGNAL draft angles for "${task.subject}".`);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			busy = false;
		}
	}

	async function selectDraftIntoEditor(draft: SignalDraft): Promise<void> {
		busy = true;
		error = '';
		try {
			const res = await fetch(`/api/local/signal/drafts/${encodeURIComponent(draft.id)}/select`, {
				method: 'POST'
			});
			const data = (await res.json()) as { ok?: boolean; article?: SignalArticle; message?: string };
			if (!res.ok || !data.ok) throw new Error(data.message ?? 'Could not select draft');
			if (selectedIssueNumber) await loadIssueWorkspace(selectedIssueNumber);
			syncEditorFields(data.article);
			showToast(`Loaded "${draft.variant}" draft into editor.`);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			busy = false;
		}
	}

	async function saveArticle(): Promise<void> {
		if (!activeTask?.article) return;
		busy = true;
		error = '';
		try {
			const res = await fetch(`/api/local/signal/articles/${encodeURIComponent(activeTask.article.id)}`, {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: draftTitle, dek: draftDek, body: draftBody })
			});
			const data = (await res.json()) as { ok?: boolean; article?: SignalArticle; message?: string };
			if (!res.ok || !data.ok) throw new Error(data.message ?? 'Save failed');
			articleDirty = false;
			if (selectedIssueNumber) await loadIssueWorkspace(selectedIssueNumber);
			showToast(`Saved revision ${data.article?.revision ?? ''}.`);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			busy = false;
		}
	}

	async function runArticleAction(action: 'quality' | 'submit' | 'approve' | 'reopen'): Promise<void> {
		if (!activeTask?.article) return;
		if (articleDirty) await saveArticle();
		busy = true;
		error = '';
		try {
			const res = await fetch(`/api/local/signal/articles/${encodeURIComponent(activeTask.article.id)}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action })
			});
			const data = (await res.json()) as { ok?: boolean; message?: string };
			if (!res.ok || !data.ok) throw new Error(data.message ?? `Action ${action} refused`);
			if (selectedIssueNumber) await loadIssueWorkspace(selectedIssueNumber);
			const labels: Record<typeof action, string> = {
				quality: 'Voice & citation check updated.',
				submit: 'Submitted article for review.',
				approve: 'Article approved for magazine publication.',
				reopen: 'Article reopened for editing.'
			};
			showToast(labels[action]);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			busy = false;
		}
	}

	async function publishCurrentIssue(): Promise<void> {
		if (!workspace) return;
		publishing = true;
		error = '';
		try {
			const res = await fetch(`/api/local/signal/issues/${workspace.issue.issueNumber}/publish`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'publish' })
			});
			const data = (await res.json()) as {
				ok?: boolean;
				publication?: PublishedIssueRecord;
				workspace?: SignalIssueWorkspace;
				message?: string;
			};
			if (!res.ok || !data.ok) throw new Error(data.message ?? 'Publish refused');
			if (data.workspace) workspace = data.workspace;
			await loadOverview();
			showToast(
				`Published SIGNAL Issue ${data.publication?.label} (${data.publication?.articleCount ?? 0} article(s)) — HTML, Markdown & JSON bundle exported.`
			);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			publishing = false;
		}
	}

	async function openPublicationArtifact(issueNumber: number, path: string): Promise<void> {
		try {
			const res = await fetch(`/api/local/signal/issues/${issueNumber}/publish`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'open_bundle', path })
			});
			if (!res.ok) throw new Error('Could not open publication file');
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		}
	}

	// Research Monster actions
	async function loadTopicDetail(topicId: string): Promise<void> {
		selectedTopicId = topicId;
		try {
			const res = await fetch(`/api/local/signal/topics/${encodeURIComponent(topicId)}`);
			const data = (await res.json()) as { ok?: boolean; detail?: ResearchTopicDetail };
			if (res.ok && data.ok && data.detail) {
				topicDetail = data.detail;
			}
		} catch {
			// Keep previous detail
		}
	}

	async function runCorpusSearch(): Promise<void> {
		const q = searchQuery.trim();
		if (!q) {
			searchHits = [];
			return;
		}
		try {
			const res = await fetch(`/api/local/signal/topics?q=${encodeURIComponent(q)}`);
			const data = (await res.json()) as { ok?: boolean; hits?: SignalSearchHit[] };
			if (res.ok && data.ok) searchHits = data.hits ?? [];
		} catch {
			searchHits = [];
		}
	}

	async function createAndResearchTopic(): Promise<void> {
		if (!newTopicSubject.trim()) return;
		busy = true;
		error = '';
		try {
			const res = await fetch('/api/local/signal/topics', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					subject: newTopicSubject.trim(),
					featuredWork: newTopicWork.trim(),
					topicKind: 'creator',
					runNow: true
				})
			});
			const data = (await res.json()) as {
				ok?: boolean;
				detail?: ResearchTopicDetail;
				message?: string;
			};
			if (!res.ok || !data.ok) throw new Error(data.message ?? 'Research Monster failed');
			newTopicSubject = '';
			newTopicWork = '';
			if (data.detail) {
				selectedTopicId = data.detail.id;
				topicDetail = data.detail;
			}
			await loadOverview();
			showToast(`Compiled SIGNAL dossier for "${data.detail?.subject ?? 'creator'}".`);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			busy = false;
		}
	}

	async function rerunResearch(topicId: string): Promise<void> {
		runningTopicId = topicId;
		error = '';
		try {
			const res = await fetch(`/api/local/signal/topics/${encodeURIComponent(topicId)}`, {
				method: 'POST'
			});
			const data = (await res.json()) as {
				ok?: boolean;
				detail?: ResearchTopicDetail;
				message?: string;
			};
			if (!res.ok || !data.ok) throw new Error(data.message ?? 'Research run failed');
			if (data.detail) topicDetail = data.detail;
			await loadOverview();
			showToast(
				`Research Monster updated "${data.detail?.subject ?? ''}" (${data.detail?.sources.length ?? 0} source(s)).`
			);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			runningTopicId = '';
		}
	}

	function copyText(text: string): void {
		if (typeof navigator !== 'undefined' && navigator.clipboard) {
			void navigator.clipboard.writeText(text);
			showToast(`Copied "${text}".`);
		}
	}

	function formatStatusLabel(status: string): string {
		const map: Record<string, string> = {
			needs_operator: 'Needs Review',
			needs_review: 'Needs Review',
			draft_ready: 'Draft Ready',
			verified: 'Verified',
			approved: 'Approved',
			published: 'Published',
			in_review: 'In Review',
			draft: 'Draft',
			open: 'Open'
		};
		const key = status.toLowerCase();
		if (map[key]) return map[key];
		return status
			.replace(/[_-]+/gu, ' ')
			.replace(/\b\w/gu, (ch) => ch.toUpperCase());
	}

	onMount(() => {
		void loadOverview();
	});
</script>

<div class="signal-shell" class:embedded>
	<h1 class="sr-only">Research and SIGNAL Magazine</h1>

	<div class="signal-toolbar">
		<div class="toolbar-left">
			<div class="mode-tabs" role="tablist" aria-label="SIGNAL workspace mode">
				<button
					type="button"
					role="tab"
					aria-selected={mode === 'magazine'}
					class:active={mode === 'magazine'}
					onclick={() => (mode = 'magazine')}
				>
					Show &amp; Broadcast Magazine
				</button>
				<button
					type="button"
					role="tab"
					aria-selected={mode === 'research'}
					class:active={mode === 'research'}
					onclick={() => (mode = 'research')}
				>
					Research Monster ({counts.topics})
				</button>
			</div>
			<span class="status-pill ok">
				SIGNAL {signalMode === 'embedded' ? 'Native Embedded' : 'Remote'} · {counts.totalDocs} dossier{counts.totalDocs === 1 ? '' : 's'} · {counts.issues} issue{counts.issues === 1 ? '' : 's'}
			</span>
			{#if exaConfigured}
				<span class="toolbar-note">Exa neural search active</span>
			{:else}
				<span class="toolbar-note">Public web capture active</span>
			{/if}
		</div>

		<div class="toolbar-right">
			{#if onNavigateStation}
				<button type="button" class="btn-ghost" onclick={() => onNavigateStation('compiler')}>
					Show Compiler
				</button>
				<button type="button" class="btn-ghost" onclick={() => onNavigateStation('branding')}>
					Brand &amp; Label
				</button>
			{/if}
			<button type="button" class="btn-ghost" onclick={() => void loadOverview()} disabled={loading}>
				Refresh
			</button>
		</div>
	</div>

	{#if toast}
		<div class="banner info" role="status">{toast}</div>
	{/if}
	{#if error}
		<div class="banner danger" role="alert">{error}</div>
	{/if}

	{#if loading}
		<div class="empty-card" role="status">Loading SIGNAL Research &amp; Magazine Desk…</div>
	{:else if mode === 'magazine'}
		<div class="studio-split">
			<!-- Left Rail: Shows/Broadcasts + Linked SIGNAL Magazine Issues + Issue Articles -->
			<aside class="rail-pane" aria-label="Shows and Magazine Issues">
				<div class="rail-section">
					<div class="rail-head">
						<h2>Shows &amp; Broadcasts</h2>
						<button
							type="button"
							class="btn-mini"
							onclick={() => (showCreateIssue = !showCreateIssue)}
						>
							{showCreateIssue ? 'Cancel' : '+ New Issue'}
						</button>
					</div>

					{#if showCreateIssue}
						<div class="inline-form">
							<input
								type="text"
								bind:value={newIssueTitle}
								placeholder="e.g. SIGNAL · Weekly Broadcast #12"
								aria-label="New magazine issue title"
							/>
							<button
								type="button"
								class="btn-primary"
								disabled={busy || !newIssueTitle.trim()}
								onclick={() => void createStandaloneIssue()}
							>
								Create
							</button>
						</div>
					{/if}

					{#if shows.length > 0}
						<ul class="compact-list">
							{#each shows as show (show.id)}
								{@const linked = issueByCompId.get(show.id)}
								<li
									class="list-item"
									class:active={linked && linked.issueNumber === selectedIssueNumber}
								>
									<div class="item-main">
										<span class="item-title">{show.title || show.name || show.id}</span>
										<span class="item-sub">
											{show.items?.length ?? show.clipIds?.length ?? 0} clips
											{#if linked}
												· Issue {linked.label} ({linked.status})
											{/if}
										</span>
									</div>
									<div class="item-actions">
										{#if linked}
											<button
												type="button"
												class="btn-mini"
												onclick={() => void loadIssueWorkspace(linked.issueNumber)}
											>
												Open
											</button>
										{/if}
										<button
											type="button"
											class="btn-mini"
											disabled={syncingShowId === show.id}
											onclick={() => void syncShowToMagazine(show)}
										>
											{syncingShowId === show.id ? 'Syncing…' : linked ? 'Re-sync' : 'Sync → Issue'}
										</button>
									</div>
								</li>
							{/each}
						</ul>
					{:else}
						<p class="muted-copy">
							Build a show in Show Compiler to sync its lineup directly into a companion SIGNAL
							magazine issue, or create a standalone issue above.
						</p>
					{/if}
				</div>

				{#if issues.length > 0}
					<div class="rail-section">
						<div class="rail-head">
							<h2>Magazine Issues</h2>
						</div>
						<ul class="compact-list">
							{#each issues as iss (iss.issueNumber)}
								<li class="list-item" class:active={iss.issueNumber === selectedIssueNumber}>
									<button
										type="button"
										class="item-btn"
										onclick={() => void loadIssueWorkspace(iss.issueNumber)}
									>
										<span class="item-title">Issue {iss.label} · {iss.title}</span>
										<span class="item-sub">
											{iss.approvedTopics + iss.publishedTopics}/{iss.topicCount} approved · {iss.status}
										</span>
									</button>
								</li>
							{/each}
						</ul>
					</div>
				{/if}

				{#if workspace}
					<div class="rail-section grow">
						<div class="rail-head">
							<h2>Issue {workspace.issue.label} Articles</h2>
							<span class="count-tag">{workspace.tasks.length}</span>
						</div>
						<ul class="compact-list">
							{#each workspace.tasks as task (task.id)}
								<li class="list-item" class:active={activeTask?.id === task.id}>
									<button type="button" class="item-btn" onclick={() => selectTask(task)}>
										<div class="item-top-row">
											<span class="section-kicker">{task.editorialSection || 'Feature'}</span>
											<span class="badge {stageBadgeClass(task.stage)}">{task.stage}</span>
										</div>
										<span class="item-title">{task.title}</span>
										<span class="item-sub">
											{task.sourceCount} source{task.sourceCount === 1 ? '' : 's'} · {task.draftCount} draft{task.draftCount === 1 ? '' : 's'}
										</span>
									</button>
								</li>
							{/each}
						</ul>
					</div>
				{/if}
			</aside>

			<!-- Main Editorial Stage -->
			<section class="stage-pane" aria-label="Editorial Article Studio">
				{#if !workspace}
					<div class="empty-card">
						<h2>Link a Show to Start Its SIGNAL Magazine Issue</h2>
						<p>
							Click <strong>Sync → Issue</strong> on any show in the left rail (or open a show in
							<strong>Show Compiler</strong> and click <strong>SIGNAL Magazine</strong>) to
							automatically seed the broadcast cover story, creator spotlights, and Research Monster
							dossiers.
						</p>
					</div>
				{:else}
					<div class="issue-header-card">
						<div class="issue-header-info">
							<span class="section-kicker">
								SIGNAL MAGAZINE · ISSUE {workspace.issue.label}
								{#if workspace.issue.linkedShow}
									· {workspace.issue.linkedShow.showTitle} ({workspace.issue.linkedShow.broadcastDate})
								{/if}
							</span>
							<h2>{workspace.issue.title}</h2>
							<p>{workspace.issue.mission}</p>
						</div>
						<div class="issue-header-actions">
							<button
								type="button"
								class="btn-primary"
								disabled={publishing || workspace.issue.approvedTopics + workspace.issue.publishedTopics === 0}
								onclick={() => void publishCurrentIssue()}
							>
								{publishing ? 'Publishing…' : 'Publish & Export Magazine'}
							</button>
						</div>
					</div>

					{#if workspace.publications.length > 0}
						{@const latestPub = workspace.publications[0]}
						<div class="pub-strip" role="status">
							<span>
								<strong>Published Edition Ready</strong> · {latestPub.articleCount} article(s) ·
								{latestPub.publishedAt.slice(0, 10)}
							</span>
							<div class="pub-actions">
								<button
									type="button"
									class="btn-mini"
									onclick={() =>
										void openPublicationArtifact(workspace!.issue.issueNumber, latestPub.htmlPath)}
								>
									Open Magazine HTML
								</button>
								<button
									type="button"
									class="btn-mini"
									onclick={() =>
										void openPublicationArtifact(workspace!.issue.issueNumber, latestPub.bundleDir)}
								>
									Open Export Folder
								</button>
							</div>
						</div>
					{/if}

					{#if activeTask}
						<div class="editor-card">
							<div class="card-head">
								<div>
									<span class="section-kicker">{activeTask.editorialSection || 'Feature'}</span>
									<h3>{activeTask.title}</h3>
									<span class="item-sub">
										Dossier: {activeTask.sourceDocSlug ?? 'Unlinked'} · {activeTask.sourceCount} cited source(s) · Stage: <strong>{activeTask.stage}</strong>
									</span>
								</div>
								<div class="card-actions">
									<button
										type="button"
										class="btn-ghost"
										disabled={busy}
										onclick={() => void generateDrafts(activeTask)}
									>
										{busy ? 'Working…' : activeTask.drafts?.length ? 'Regenerate 3 Drafts' : 'Generate 3 Drafts'}
									</button>
								</div>
							</div>

							{#if activeTask.drafts && activeTask.drafts.length > 0 && !activeTask.article}
								<div class="draft-grid">
									{#each activeTask.drafts.slice(0, 3) as draft (draft.id)}
										<div class="draft-card">
											<span class="badge neutral">{draft.variant}</span>
											<h4>{draft.title}</h4>
											<p class="draft-angle">{draft.angle}</p>
											<p class="draft-dek">{draft.dek}</p>
											<button
												type="button"
												class="btn-primary"
												disabled={busy}
												onclick={() => void selectDraftIntoEditor(draft)}
											>
												Select into Editor
											</button>
										</div>
									{/each}
								</div>
							{:else if activeTask.article}
								<div class="article-editor">
									<div class="editor-bar">
										<div class="mode-tabs">
											<button
												type="button"
												class:active={!editorPreview}
												onclick={() => (editorPreview = false)}
											>
												Edit
											</button>
											<button
												type="button"
												class:active={editorPreview}
												onclick={() => (editorPreview = true)}
											>
												Preview
											</button>
										</div>
										<div class="editor-stats">
											<span>Rev {activeTask.article.revision}</span>
											<span>{activeTask.article.wordCount} words</span>
											<span class="badge {stageBadgeClass(activeTask.article.status)}">
												{formatStatusLabel(activeTask.article.status)}
											</span>
										</div>
									</div>

									{#if editorPreview}
										<div class="article-preview">
											<h1>{draftTitle}</h1>
											{#if draftDek}
												<p class="preview-dek">{draftDek}</p>
											{/if}
											<pre class="preview-body">{draftBody}</pre>
										</div>
									{:else}
										<label class="field">
											<span>Headline</span>
											<input
												type="text"
												value={draftTitle}
												oninput={(e) => {
													draftTitle = e.currentTarget.value;
													articleDirty = true;
												}}
											/>
										</label>
										<label class="field">
											<span>Subhead / Dek</span>
											<input
												type="text"
												value={draftDek}
												oninput={(e) => {
													draftDek = e.currentTarget.value;
													articleDirty = true;
												}}
											/>
										</label>
										<label class="field">
											<span>Article Body (Markdown)</span>
											<textarea
												rows={14}
												value={draftBody}
												oninput={(e) => {
													draftBody = e.currentTarget.value;
													articleDirty = true;
												}}
											></textarea>
										</label>
									{/if}

									{#if activeTask.article.latestQuality}
										{@const q = activeTask.article.latestQuality}
										<div class="quality-panel">
											<div class="quality-scores">
												<span class="badge {q.voiceScore >= 85 ? 'ok' : 'warn'}">
													Voice {q.voiceScore}/100
												</span>
												<span class="badge {q.citationScore >= 60 ? 'ok' : 'warn'}">
													Citation {q.citationScore}/100
												</span>
											</div>
											{#if q.findings.length > 0}
												<ul class="findings-list">
													{#each q.findings as finding, fIdx (`${fIdx}:${finding.label}`)}
														<li>
															<strong>{finding.label}:</strong> {finding.detail}
														</li>
													{/each}
												</ul>
											{:else}
												<p class="muted-copy">SIGNAL editorial voice &amp; citation check clean.</p>
											{/if}
										</div>
									{/if}

									<div class="editor-actions">
										<button
											type="button"
											class="btn-ghost"
											disabled={busy || !articleDirty}
											onclick={() => void saveArticle()}
										>
											Save Revision
										</button>
										<button
											type="button"
											class="btn-ghost"
											disabled={busy}
											onclick={() => void runArticleAction('quality')}
										>
											Voice &amp; Citation Check
										</button>
										{#if activeTask.article.status === 'draft'}
											<button
												type="button"
												class="btn-ghost"
												disabled={busy}
												onclick={() => void runArticleAction('submit')}
											>
												Submit for Review
											</button>
										{/if}
										{#if activeTask.article.status !== 'approved' && activeTask.article.status !== 'published'}
											<button
												type="button"
												class="btn-primary"
												disabled={busy}
												onclick={() => void runArticleAction('approve')}
											>
												Approve Article
											</button>
										{:else}
											<button
												type="button"
												class="btn-ghost"
												disabled={busy}
												onclick={() => void runArticleAction('reopen')}
											>
												Reopen Draft
											</button>
										{/if}
									</div>
								</div>
							{:else}
								<p class="muted-copy">
									Click <strong>Generate 3 Drafts</strong> to synthesize grounded creator-first,
									work-first, and digest editorial drafts directly from this show's lineup and
									compiled SIGNAL creator dossier.
								</p>
							{/if}
						</div>
					{/if}
				{/if}
			</section>
		</div>
	{:else}
		<!-- Mode 2: Embedded Research Monster & Creator Dossiers -->
		<div class="studio-split">
			<aside class="rail-pane" aria-label="Research Monster Topics">
				<div class="rail-section">
					<div class="rail-head">
						<h2>Research a Creator</h2>
					</div>
					<div class="research-add-form">
						<input
							type="text"
							bind:value={newTopicSubject}
							placeholder="Artist or creator name…"
							aria-label="Creator name"
						/>
						<input
							type="text"
							bind:value={newTopicWork}
							placeholder="Featured track / video (optional)"
							aria-label="Featured work"
						/>
						<button
							type="button"
							class="btn-primary"
							disabled={busy || !newTopicSubject.trim()}
							onclick={() => void createAndResearchTopic()}
						>
							{busy ? 'Researching…' : 'Run Research Monster'}
						</button>
					</div>
				</div>

				<div class="rail-section grow">
					<div class="search-row">
						<input
							type="search"
							bind:value={searchQuery}
							placeholder="Search dossiers & handles…"
							aria-label="Search SIGNAL dossiers"
							oninput={() => void runCorpusSearch()}
						/>
					</div>

					<div class="filter-pills">
						{#each [['all', 'All'], ['verified', 'Verified'], ['review', 'Needs review'], ['open', 'Open']] as [id, label] (id)}
							<button
								type="button"
								class="filter-pill"
								class:active={topicFilter === id}
								onclick={() => (topicFilter = id as typeof topicFilter)}
							>
								{label}
							</button>
						{/each}
					</div>

					{#if searchHits.length > 0 && searchQuery.trim()}
						<div class="search-hits">
							<span class="section-kicker">Corpus Matches ({searchHits.length})</span>
							<ul class="compact-list">
								{#each searchHits as hit (hit.key)}
									<li class="list-item">
										<div class="item-main">
											<span class="item-title">{hit.title}</span>
											<span class="item-sub">{hit.excerpt.slice(0, 120)}</span>
										</div>
									</li>
								{/each}
							</ul>
						</div>
					{/if}

					<ul class="compact-list">
						{#each filteredTopics as topic (topic.id)}
							<li class="list-item" class:active={selectedTopicId === topic.id}>
								<button
									type="button"
									class="item-btn"
									onclick={() => void loadTopicDetail(topic.id)}
								>
									<div class="item-top-row">
										<span class="item-title">{topic.subject}</span>
										<span class="badge {stageBadgeClass(topic.status)}">{formatStatusLabel(topic.status)}</span>
									</div>
									<span class="item-sub">
										{topic.featuredWork || topic.topicKind} · {topic.sourceCount ?? 0} source(s)
									</span>
								</button>
							</li>
						{/each}
					</ul>
				</div>
			</aside>

			<section class="stage-pane" aria-label="Creator Dossier">
				{#if !topicDetail}
					<div class="empty-card">
						<h2>SIGNAL Research Monster Ready</h2>
						<p>
							Auto-Pilot automatically researches new creators as uploads arrive, or enter any
							artist on the left to capture sources, extract verified handles, and compile a SIGNAL
							dossier right now.
						</p>
					</div>
				{:else}
					<div class="editor-card">
						<div class="card-head">
							<div>
								<span class="section-kicker">{topicDetail.topicKind} · {topicDetail.id}</span>
								<h2>{topicDetail.subject}</h2>
								{#if topicDetail.featuredWork}
									<p class="item-sub">Featured work: {topicDetail.featuredWork}</p>
								{/if}
							</div>
							<div class="card-actions">
								<span class="badge {stageBadgeClass(topicDetail.status)}">{formatStatusLabel(topicDetail.status)}</span>
								<button
									type="button"
									class="btn-primary"
									disabled={runningTopicId === topicDetail.id}
									onclick={() => void rerunResearch(topicDetail!.id)}
								>
									{runningTopicId === topicDetail.id ? 'Capturing…' : 'Re-run Research Monster'}
								</button>
							</div>
						</div>

						{#if topicDetail.extractedHandles.length > 0}
							<div class="handle-row">
								<span class="section-kicker">Verified Handles:</span>
								{#each topicDetail.extractedHandles as h, hIdx (`${hIdx}:${h.platform}:${h.handle}`)}
									<button
										type="button"
										class="handle-chip"
										onclick={() => copyText(h.handle)}
										title="Copy handle"
									>
										{h.handle}
									</button>
								{/each}
							</div>
						{/if}

						{#if topicDetail.claims.length > 0}
							<div class="dossier-section">
								<h3>Claims &amp; Evidence ({topicDetail.claims.length})</h3>
								<ul class="claims-list">
									{#each topicDetail.claims as claim (claim.id)}
										<li>
											<span>{claim.claimText}</span>
											{#if claim.sources.length > 0}
												<span class="claim-sources">
													{#each claim.sources as s (s.id)}
														<a href={s.url} target="_blank" rel="noopener noreferrer">{s.domain}</a>
													{/each}
												</span>
											{/if}
										</li>
									{/each}
								</ul>
							</div>
						{/if}

						{#if topicDetail.sources.length > 0}
							<div class="dossier-section">
								<h3>Captured Sources ({topicDetail.sources.length})</h3>
								<ul class="sources-list">
									{#each topicDetail.sources as s (s.id)}
										<li>
											<span class="badge neutral">Tier {s.sourceTier}</span>
											<a href={s.url} target="_blank" rel="noopener noreferrer">{s.label || s.url}</a>
										</li>
									{/each}
								</ul>
							</div>
						{/if}

						{#if topicDetail.doc}
							<div class="dossier-section">
								<h3>Compiled Dossier ({topicDetail.doc.sourcePath})</h3>
								<pre class="dossier-body">{topicDetail.doc.body}</pre>
							</div>
						{/if}
					</div>
				{/if}
			</section>
		</div>
	{/if}
</div>

<style>
	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}
	.signal-shell {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
	}
	.signal-toolbar {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
		padding: 0.55rem 1rem;
		border-bottom: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
	}
	.toolbar-left,
	.toolbar-right {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
	}
	.mode-tabs {
		display: inline-flex;
		padding: 0.15rem;
		border-radius: var(--radius-md);
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-subtle);
		gap: 0.15rem;
	}
	.mode-tabs button {
		font: inherit;
		font-size: var(--text-xs);
		padding: 0.28rem 0.65rem;
		border: 0;
		border-radius: var(--radius-sm);
		background: transparent;
		color: var(--color-text-secondary);
		cursor: pointer;
	}
	.mode-tabs button.active {
		background: var(--color-accent-interactive);
		color: var(--color-surface-bg);
		font-weight: 600;
	}
	.status-pill {
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		padding: 0.22rem 0.55rem;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
	}
	.status-pill.ok {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok-border);
		color: var(--color-status-ok);
	}
	.toolbar-note {
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
	}
	.banner {
		padding: 0.45rem 1rem;
		font-size: var(--text-xs);
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.banner.info {
		background: var(--color-accent-interactive-soft);
		color: var(--color-text-primary);
	}
	.banner.danger {
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}
	.studio-split {
		flex: 1;
		min-height: 0;
		display: grid;
		grid-template-columns: 350px minmax(0, 1fr);
		gap: 0.75rem;
		padding: 0.75rem 1rem;
		overflow: hidden;
	}
	.rail-pane {
		min-height: 0;
		display: flex;
		flex-direction: column;
		gap: 0.65rem;
		overflow-y: auto;
	}
	.rail-section {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		padding: 0.7rem;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}
	.rail-section.grow {
		flex: 1;
		min-height: 0;
	}
	.rail-head {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
	}
	.rail-head h2 {
		margin: 0;
		font-size: var(--text-xs);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
		color: var(--color-text-secondary);
	}
	.count-tag {
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
	}
	.stage-pane {
		min-height: 0;
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		overflow-y: auto;
	}
	.issue-header-card,
	.editor-card,
	.empty-card {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		padding: 0.9rem 1rem;
		display: flex;
		flex-direction: column;
		gap: 0.7rem;
	}
	.issue-header-card {
		flex-direction: row;
		justify-content: space-between;
		align-items: center;
		flex-wrap: wrap;
	}
	.issue-header-info h2,
	.card-head h2,
	.card-head h3,
	.empty-card h2 {
		margin: 0.15rem 0;
		font-size: var(--text-lg);
	}
	.issue-header-info p,
	.empty-card p,
	.muted-copy {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}
	.pub-strip {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
		padding: 0.55rem 0.9rem;
		border-radius: var(--radius-md);
		background: var(--color-status-ok-soft);
		border: 1px solid var(--color-status-ok-border);
		color: var(--color-status-ok);
		font-size: var(--text-xs);
	}
	.pub-actions,
	.card-actions,
	.editor-actions,
	.item-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem;
	}
	.card-head {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: flex-start;
		gap: 0.65rem;
		padding-bottom: 0.6rem;
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.section-kicker {
		font-size: var(--text-2xs);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
		color: var(--color-accent-interactive);
		font-weight: 600;
	}
	.compact-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}
	.list-item {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.45rem;
		padding: 0.45rem 0.55rem;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-raised);
	}
	.list-item.active {
		border-color: var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
	}
	.item-btn {
		width: 100%;
		text-align: left;
		background: transparent;
		border: 0;
		padding: 0;
		color: inherit;
		font: inherit;
		cursor: pointer;
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
	}
	.item-main {
		display: flex;
		flex-direction: column;
		gap: 0.12rem;
		min-width: 0;
	}
	.item-top-row {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.35rem;
	}
	.item-title {
		font-size: var(--text-xs);
		font-weight: 600;
		color: var(--color-text-primary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.item-sub {
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
	}
	.badge {
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		padding: 0.12rem 0.45rem;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		text-transform: capitalize;
	}
	.badge.ok {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok-border);
		color: var(--color-status-ok);
	}
	.badge.warn {
		background: var(--color-status-warn-soft);
		border-color: var(--color-status-warn-border);
		color: var(--color-status-warn);
	}
	.badge.neutral {
		background: var(--color-surface-bg);
		color: var(--color-text-secondary);
	}
	.btn-ghost,
	.btn-primary,
	.btn-mini {
		font: inherit;
		font-size: var(--text-xs);
		border-radius: var(--radius-sm);
		padding: 0.34rem 0.65rem;
		cursor: pointer;
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-raised);
		color: var(--color-text-primary);
	}
	.btn-primary {
		background: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive);
		color: var(--color-surface-bg);
		font-weight: 600;
	}
	.btn-mini {
		font-size: var(--text-2xs);
		padding: 0.2rem 0.48rem;
	}
	button:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
	.inline-form,
	.research-add-form {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
	}
	.inline-form input,
	.research-add-form input,
	.search-row input,
	.field input,
	.field textarea {
		width: 100%;
		font: inherit;
		font-size: var(--text-xs);
		padding: 0.42rem 0.55rem;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		box-sizing: border-box;
	}
	.field {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
	}
	.field span {
		font-size: var(--text-2xs);
		font-weight: 600;
		color: var(--color-text-secondary);
	}
	.field textarea {
		font-family: var(--font-mono);
		line-height: 1.5;
		resize: vertical;
	}
	.draft-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
		gap: 0.65rem;
	}
	.draft-card {
		padding: 0.75rem;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-raised);
		display: flex;
		flex-direction: column;
		gap: 0.45rem;
	}
	.draft-card h4 {
		margin: 0;
		font-size: var(--text-sm);
	}
	.draft-angle,
	.draft-dek {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}
	.article-editor {
		display: flex;
		flex-direction: column;
		gap: 0.65rem;
	}
	.editor-bar {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 0.5rem;
	}
	.editor-stats {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}
	.article-preview {
		padding: 1rem;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-bg);
	}
	.article-preview h1 {
		margin: 0 0 0.4rem;
		font-size: var(--text-xl);
	}
	.preview-dek {
		margin: 0 0 1rem;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		font-style: italic;
	}
	.preview-body,
	.dossier-body {
		margin: 0;
		white-space: pre-wrap;
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		line-height: 1.55;
		color: var(--color-text-primary);
		background: var(--color-surface-raised);
		padding: 0.75rem;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		overflow-x: auto;
	}
	.quality-panel {
		padding: 0.65rem 0.8rem;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-raised);
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
	}
	.quality-scores {
		display: flex;
		gap: 0.45rem;
	}
	.findings-list,
	.claims-list,
	.sources-list {
		margin: 0;
		padding-left: 1.1rem;
		font-size: var(--text-xs);
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
	}
	.sources-list {
		list-style: none;
		padding-left: 0;
	}
	.sources-list li {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}
	.sources-list a,
	.claim-sources a {
		color: var(--color-accent-interactive);
	}
	.claim-sources {
		margin-left: 0.4rem;
		display: inline-flex;
		gap: 0.35rem;
	}
	.filter-pills {
		display: flex;
		flex-wrap: wrap;
		gap: 0.3rem;
	}
	.filter-pill {
		font: inherit;
		font-size: var(--text-2xs);
		padding: 0.18rem 0.5rem;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-bg);
		color: var(--color-text-secondary);
		cursor: pointer;
	}
	.filter-pill.active {
		background: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		font-weight: var(--weight-semibold);
	}
	.handle-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem;
	}
	.handle-chip {
		font: inherit;
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		padding: 0.22rem 0.55rem;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
		cursor: pointer;
	}
	.dossier-section {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
	}
	.dossier-section h3 {
		margin: 0;
		font-size: var(--text-xs);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
		color: var(--color-text-secondary);
	}
</style>
