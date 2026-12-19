<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import { WorkspaceHeader } from '$lib/components/shared';
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import {
		discoverSignalResearchGaps,
		syncKnowledgeGraph,
		type SignalCreatorGapEntry
	} from '$lib/show-compiler/client';
	import { clearOperatorContext, publishOperatorContext } from '$lib/agent/telemetry';
	import type { AgentUiCommand } from '$lib/server/agent-os/types';
	import { formatDuration } from '$lib/show-compiler/client';
	import SignalFlipperReader from './signal/SignalFlipperReader.svelte';
	import SignalOntologyGraph from './signal/SignalOntologyGraph.svelte';
	import {
		renderEditorialHtml,
		type EntityKnowledgeCard,
		type FrontierItem,
		type HarvestedMediaItem,
		type HybridSearchHit,
		type PublishedIssueRecord,
		type ResearchTopicDetail,
		type ShowContextResponse,
		type ShowLineupEntry,
		type SignalSearchHit,
		type SignalWorkspaceTab
	} from './signal/signal-types';

	interface Props {
		embedded?: boolean;
		boundCompId?: string | null;
		initialTab?: 'research' | 'composer' | 'flipper' | 'magazine';
		onDraftStateChange?: (state: { dirty: boolean; busy: boolean }) => void;
		onNavigateStation?: (
			station: string,
			options?: { finalReview?: boolean; projectId?: string; tab?: string }
		) => void;
		onOpenCodrive?: (prefillPrompt?: string) => void;
	}

	let {
		embedded = false,
		boundCompId = null,
		initialTab = 'research',
		onDraftStateChange,
		onNavigateStation
	}: Props = $props();

	function normalizeTab(raw: Props['initialTab']): SignalWorkspaceTab {
		if (raw === 'research' || raw === 'composer' || raw === 'flipper') return raw;
		return 'composer';
	}

	let activeTab = $derived<SignalWorkspaceTab>(normalizeTab(initialTab));

	// Show-bound context state
	let loading = $state(true);
	let busy = $state(false);
	let statusTone = $state<'info' | 'ok' | 'warn' | 'error'>('info');
	let statusMessage = $state('');
	let ctx = $state<ShowContextResponse | null>(null);
	let selectedCompId = $state<string | null>(null);
	let selectedIssueNumber = $state<number | null>(null);
	let pendingSelectTaskId = $state<string | null>(null);
	let pendingSelectItemId = $state<string | null>(null);

	// Screen 1: Deep Research & Ontology state
	let researchSubView = $state<'dossier' | 'frontier' | 'ontology' | 'gaps'>('dossier');
	let catalogGaps = $state<SignalCreatorGapEntry[]>([]);
	let catalogGapsSummary = $state<{
		totalCreatorsEvaluated: number;
		unresearchedCount: number;
		researchedCount: number;
	} | null>(null);
	let loadingCatalogGaps = $state(false);
	let queueingGaps = $state(false);
	let syncingKnowledgeGraph = $state(false);
	let researchingGapCreator = $state<string | null>(null);
	let researchDepth = $state<'standard' | 'deep' | 'exhaustive'>('deep');
	let castFilter = $state<'all' | 'unresearched' | 'verified'>('all');
	let activeTopicId = $state<string | null>(null);
	let topicDetail = $state<ResearchTopicDetail | null>(null);
	let topicFrontier = $state<FrontierItem[]>([]);
	let topicMedia = $state<HarvestedMediaItem[]>([]);
	let runningTopicId = $state<string | null>(null);
	let deepeningFrontier = $state(false);
	let syncingBrandTopicId = $state<string | null>(null);

	// Hybrid search & manual topic state
	let searchQuery = $state('');
	let searchHits = $state<SignalSearchHit[]>([]);
	let hybridHits = $state<HybridSearchHit[]>([]);
	let showManualTopicForm = $state(false);
	let newTopicSubject = $state('');
	let newTopicWork = $state('');
	let newTopicHandle = $state('');

	// Ontology graph state
	let selectedEntityId = $state<string | null>(null);
	let entityCard = $state<EntityKnowledgeCard | null>(null);
	let loadingEntityCard = $state(false);

	// Screen 2: Edition Composer state
	let activeTaskId = $state<string | null>(null);
	let editorTitle = $state('');
	let editorDek = $state('');
	let editorBody = $state('');
	let articleDirty = $state(false);
	let composerLayout = $state<'split' | 'edit' | 'focus'>('split');
	let inspectorTab = $state<'research' | 'media' | 'voice'>('research');
	let showAnglesDrawer = $state(false);
	let editorTextarea = $state<HTMLTextAreaElement | null>(null);
	let rewriteBusy = $state(false);
	let rewriteProposal = $state<{
		original: string;
		rewritten: string;
		model: string;
		preset: string;
	} | null>(null);
	let savingEditionOrder = $state(false);

	// Screen 3: Flipper state
	let flipperSpreadIndex = $state(0);
	let latestPublication = $state<PublishedIssueRecord | null>(null);

	const workspace = $derived(ctx?.workspace ?? null);
	const tasks = $derived(workspace?.tasks ?? []);
	const activeTask = $derived(tasks.find((t) => t.id === activeTaskId) ?? tasks[0] ?? null);
	const activeShow = $derived(ctx?.activeShow ?? null);
	const lineup = $derived(ctx?.lineup ?? []);
	const cast = $derived(ctx?.cast ?? []);
	const coverage = $derived(ctx?.coverage ?? null);

	const filteredCast = $derived.by(() => {
		if (castFilter === 'unresearched') return cast.filter((c) => !c.sourceDocSlug);
		if (castFilter === 'verified') {
			return cast.filter((c) => c.topicStatus === 'draft_ready' || c.topicStatus === 'handed_off');
		}
		return cast;
	});

	const activeTrackForTask = $derived.by<ShowLineupEntry | null>(() => {
		if (!activeTask) return null;
		return (
			lineup.find(
				(l) =>
					l.artist.toLowerCase() === activeTask.subject.toLowerCase() ||
					(activeTask.featuredWork &&
						l.title.toLowerCase() === activeTask.featuredWork.toLowerCase())
			) ?? null
		);
	});

	const renderedArticlePreview = $derived(renderEditorialHtml(editorBody));
	const renderedDossierHtml = $derived(
		topicDetail?.doc?.body ? renderEditorialHtml(topicDetail.doc.body) : ''
	);

	// Dirty state + OAEI telemetry publishing
	$effect(() => {
		onDraftStateChange?.({ dirty: articleDirty, busy });
	});

	$effect(() => {
		const openDrawers: string[] = [];
		if (showManualTopicForm) openDrawers.push('manual_topic');
		if (showAnglesDrawer) openDrawers.push('angles');
		publishOperatorContext({
			station: 'signal',
			subTab: activeTab,
			activeCompId: activeShow?.compId ?? selectedCompId,
			activeIssueNumber: workspace?.issue.issueNumber ?? selectedIssueNumber,
			activeTopicId,
			activeSpreadId: activeTask?.id ?? null,
			flipperSpreadIndex,
			selectedItemId: activeTask?.id ?? activeTopicId ?? null,
			selectedTitle: activeTask?.article?.title ?? activeTask?.title ?? activeShow?.title ?? null,
			selectedArtist: topicDetail?.subject ?? activeTask?.subject ?? null,
			filter: castFilter,
			search: searchQuery || null,
			openDrawers,
			dirty: articleDirty
		});
	});

	// Follow Show Compiler active compilation changes automatically
	$effect(() => {
		if (boundCompId && boundCompId !== selectedCompId) {
			selectedCompId = boundCompId;
			void loadShowContext(boundCompId, null);
		}
	});

	function setNotice(message: string, tone: 'info' | 'ok' | 'warn' | 'error' = 'info') {
		statusMessage = message;
		statusTone = tone;
	}

	function selectWorkspaceTab(next: SignalWorkspaceTab) {
		activeTab = next;
		onNavigateStation?.('signal', { tab: next });
	}

	function syncEditorFromTask(taskId: string | null) {
		const t = tasks.find((row) => row.id === taskId) ?? tasks[0] ?? null;
		activeTaskId = t?.id ?? null;
		if (t?.article) {
			editorTitle = t.article.title;
			editorDek = t.article.dek;
			editorBody = t.article.body;
			showAnglesDrawer = false;
		} else if (t?.drafts?.[0]) {
			editorTitle = t.drafts[0].title;
			editorDek = t.drafts[0].dek;
			editorBody = t.drafts[0].body;
			showAnglesDrawer = true;
		} else {
			editorTitle = t?.title ?? '';
			editorDek = t?.featuredWork ?? '';
			editorBody = '';
			showAnglesDrawer = Boolean(t);
		}
		articleDirty = false;
		rewriteProposal = null;
		if (t && ctx) {
			const subjLower = t.subject.trim().toLowerCase();
			const matchedCast = ctx.cast.find((c) => c.artist.trim().toLowerCase() === subjLower);
			const matchedTopicId =
				matchedCast?.topicId ??
				ctx.topics.find((top) => top.subject.trim().toLowerCase() === subjLower)?.id ??
				null;
			if (matchedTopicId && matchedTopicId !== activeTopicId) {
				void openTopic(matchedTopicId);
			}
		}
	}

	async function loadShowContext(compId?: string | null, issueNum?: number | null) {
		loading = true;
		try {
			const params = new SvelteURLSearchParams();
			if (compId) params.set('compId', compId);
			if (issueNum) params.set('issue', String(issueNum));
			const res = await fetch(`/api/local/signal/show-context?${params.toString()}`, {
				cache: 'no-store'
			});
			const data = (await res.json()) as ShowContextResponse & { message?: string };
			if (!res.ok || !data.ok) {
				setNotice(data.message ?? 'Could not load SIGNAL show context.', 'error');
				return;
			}
			ctx = data;
			selectedCompId = data.activeShow?.compId ?? compId ?? null;
			selectedIssueNumber = data.workspace?.issue.issueNumber ?? issueNum ?? null;
			if (data.workspace?.publications?.[0]) {
				latestPublication = data.workspace.publications[0];
			}
			if (pendingSelectTaskId) {
				const targetTaskId = pendingSelectTaskId;
				pendingSelectTaskId = null;
				pendingSelectItemId = null;
				syncEditorFromTask(targetTaskId);
				if (!activeTopicId) {
					const fallbackTopic =
						data.cast.find((c) => c.topicId)?.topicId || data.topics[0]?.id || null;
					if (fallbackTopic) {
						await openTopic(fallbackTopic);
					}
				}
			} else if (pendingSelectItemId) {
				const targetItemId = pendingSelectItemId;
				pendingSelectItemId = null;
				const matchedTask = tasks.find((t) => t.id === targetItemId);
				if (matchedTask) {
					syncEditorFromTask(matchedTask.id);
					if (!activeTopicId) {
						const fallbackTopic =
							data.cast.find((c) => c.topicId)?.topicId || data.topics[0]?.id || null;
						if (fallbackTopic) {
							await openTopic(fallbackTopic);
						}
					}
				} else {
					const nextTask =
						(activeTaskId && data.workspace?.tasks.find((t) => t.id === activeTaskId)?.id) ||
						data.workspace?.tasks[0]?.id ||
						null;
					if (nextTask) {
						activeTaskId = nextTask;
					}
					await openTopic(targetItemId);
				}
			} else {
				// Keep or auto-select first topic
				const defaultTopic =
					(activeTopicId && data.topics.find((t) => t.id === activeTopicId)?.id) ||
					data.cast.find((c) => c.topicId)?.topicId ||
					data.topics[0]?.id ||
					null;
				if (defaultTopic) {
					await openTopic(defaultTopic);
				}
				// Keep or auto-select active editorial task
				const nextTask =
					(activeTaskId && data.workspace?.tasks.find((t) => t.id === activeTaskId)?.id) ||
					data.workspace?.tasks[0]?.id ||
					null;
				syncEditorFromTask(nextTask);
			}
		} catch (err) {
			setNotice(err instanceof Error ? err.message : 'Failed to reach SIGNAL runtime.', 'error');
		} finally {
			loading = false;
		}
	}

	async function openTopic(topicId: string) {
		activeTopicId = topicId;
		try {
			const res = await fetch(`/api/local/signal/topics/${encodeURIComponent(topicId)}`, {
				cache: 'no-store'
			});
			const data = (await res.json()) as {
				ok?: boolean;
				detail?: ResearchTopicDetail;
				frontier?: FrontierItem[];
				media?: HarvestedMediaItem[];
			};
			if (res.ok && data.ok && data.detail) {
				topicDetail = data.detail;
				topicFrontier = data.frontier ?? [];
				topicMedia = data.media ?? [];
			}
		} catch {
			// Ignore transient load error
		}
	}

	let selectedPendingCast = $state<ShowLineupEntry | null>(null);

	async function selectCastMember(member: ShowLineupEntry) {
		if (member.topicId) {
			selectedPendingCast = null;
			await openTopic(member.topicId);
			return;
		}
		selectedPendingCast = member;
		activeTopicId = null;
		topicDetail = null;
		topicFrontier = [];
		topicMedia = [];
	}

	async function runResearchForCastMember(member: ShowLineupEntry) {
		runningTopicId = member.topicId ?? member.cueId;
		setNotice(`Researching (${researchDepth}) for ${member.artist}…`, 'info');
		try {
			const res = await fetch('/api/local/signal/topics', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					subject: member.artist,
					featuredWork: member.title,
					topicKind: member.isPremiere ? 'premiere' : 'creator',
					seedHandles: member.handle ? [member.handle] : [],
					depth: researchDepth,
					compId: activeShow?.compId ?? null,
					showTitle: activeShow?.title ?? null,
					genre: member.genre,
					contentDid: member.contentDid,
					creatorDid: member.creatorDid,
					runNow: true
				})
			});
			const data = (await res.json()) as {
				ok?: boolean;
				detail?: ResearchTopicDetail;
				message?: string;
			};
			if (!res.ok || !data.ok || !data.detail) {
				setNotice(data.message ?? `Research failed for ${member.artist}.`, 'error');
				return;
			}
			topicDetail = data.detail;
			activeTopicId = data.detail.id;
			setNotice(
				`Compiled dossier for ${member.artist} (${data.detail.sources.length} sources, ${data.detail.extractedHandles.length} handles).`,
				'ok'
			);
			await loadShowContext(selectedCompId, selectedIssueNumber);
		} finally {
			runningTopicId = null;
		}
	}

	async function rerunActiveTopic() {
		if (!topicDetail) return;
		runningTopicId = topicDetail.id;
		setNotice(
			`Running recursive Research Monster (${researchDepth}) for ${topicDetail.subject}…`,
			'info'
		);
		try {
			const res = await fetch(`/api/local/signal/topics/${encodeURIComponent(topicDetail.id)}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					depth: researchDepth,
					compId: activeShow?.compId ?? null,
					showTitle: activeShow?.title ?? null
				})
			});
			const data = (await res.json()) as {
				ok?: boolean;
				detail?: ResearchTopicDetail;
				frontier?: FrontierItem[];
				message?: string;
			};
			if (!res.ok || !data.ok || !data.detail) {
				setNotice(data.message ?? 'Research Monster run failed.', 'error');
				return;
			}
			topicDetail = data.detail;
			topicFrontier = data.frontier ?? [];
			setNotice(
				`Updated ${data.detail.subject}: ${data.detail.sources.length} source(s), ${topicFrontier.length} frontier link(s).`,
				'ok'
			);
			await loadShowContext(selectedCompId, selectedIssueNumber);
		} finally {
			runningTopicId = null;
		}
	}

	async function deepenFrontier() {
		if (!topicDetail) return;
		deepeningFrontier = true;
		setNotice(`Deepening recursive frontier for ${topicDetail.subject}…`, 'info');
		try {
			const res = await fetch(
				`/api/local/signal/topics/${encodeURIComponent(topicDetail.id)}/deepen`,
				{
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						maxUrls: researchDepth === 'exhaustive' ? 6 : 4,
						compId: activeShow?.compId ?? null,
						showTitle: activeShow?.title ?? null
					})
				}
			);
			const data = (await res.json()) as {
				ok?: boolean;
				fetched?: number;
				queuedNext?: number;
				detail?: ResearchTopicDetail;
				frontier?: FrontierItem[];
				message?: string;
			};
			if (!res.ok || !data.ok) {
				setNotice(data.message ?? 'Frontier deepen failed.', 'error');
				return;
			}
			if (data.detail) topicDetail = data.detail;
			topicFrontier = data.frontier ?? [];
			setNotice(
				`Deepened frontier: captured ${data.fetched ?? 0} page(s), queued ${data.queuedNext ?? 0} next-hop URL(s).`,
				'ok'
			);
			await loadShowContext(selectedCompId, selectedIssueNumber);
		} finally {
			deepeningFrontier = false;
		}
	}

	async function verifyAndSyncToBrandReview(handle?: string, platform?: string) {
		if (!topicDetail) return;
		syncingBrandTopicId = topicDetail.id;
		try {
			const res = await fetch(
				`/api/local/signal/topics/${encodeURIComponent(topicDetail.id)}/sync-branding`,
				{
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ handle, platform })
				}
			);
			const data = (await res.json()) as {
				ok?: boolean;
				handle?: string;
				cascadedClips?: number;
				message?: string;
			};
			if (!res.ok || !data.ok) {
				setNotice(data.message ?? 'Could not sync handle to Brand Review.', 'error');
				return;
			}
			setNotice(
				`Verified ${data.handle} and synced across ${data.cascadedClips ?? 0} clip(s) in Brand & Label.`,
				'ok'
			);
			await loadShowContext(selectedCompId, selectedIssueNumber);
		} finally {
			syncingBrandTopicId = null;
		}
	}

	async function syncShowAndAssemble(runAll = false, switchToComposer = false) {
		if (!activeShow) {
			setNotice('Select a broadcast show in Show Compiler first.', 'warn');
			return;
		}
		busy = true;
		setNotice(
			runAll
				? `Autopilot assembling SIGNAL edition for "${activeShow.title}" (researching all unverified cast)…`
				: `Reconciling "${activeShow.title}" lineup into SIGNAL issue…`,
			'info'
		);
		try {
			const res = await fetch('/api/local/signal/issues/sync-show', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					compId: activeShow.compId,
					showTitle: activeShow.title,
					depth: researchDepth,
					autoResearch: true,
					runAll,
					tracks: lineup.map((t) => ({
						title: t.title,
						artist: t.artist,
						handle: t.handle,
						contentDid: t.contentDid,
						sourceSha256: t.sourceSha256,
						durationSeconds: t.durationSeconds,
						genre: t.genre,
						isPremiere: t.isPremiere,
						position: t.position - 1
					}))
				})
			});
			const data = (await res.json()) as {
				ok?: boolean;
				workspace?: ShowContextResponse['workspace'];
				researchedCount?: number;
				remainingUnresearched?: number;
				tasksCreated?: number;
				message?: string;
			};
			if (!res.ok || !data.ok) {
				setNotice(data.message ?? 'Show sync failed.', 'error');
				return;
			}
			const issueNum = data.workspace?.issue.issueNumber ?? selectedIssueNumber;
			// Generate drafts for any tasks lacking articles/drafts when assembling
			if (runAll && data.workspace?.tasks) {
				for (const t of data.workspace.tasks) {
					if (!t.article && (t.drafts?.length ?? 0) === 0) {
						await fetch(`/api/local/signal/tasks/${encodeURIComponent(t.id)}/drafts`, {
							method: 'POST'
						}).catch(() => null);
					}
				}
			}
			await loadShowContext(activeShow.compId, issueNum);
			const remNote =
				data.remainingUnresearched && data.remainingUnresearched > 0
					? ` · ${data.remainingUnresearched} cast left`
					: '';
			setNotice(
				`Bound "${activeShow.title}" → Issue #${issueNum}: ${data.researchedCount ?? 0} researched, ${data.tasksCreated ?? 0} new spread(s)${remNote}.`,
				'ok'
			);
			if (switchToComposer) selectWorkspaceTab('composer');
		} finally {
			busy = false;
		}
	}

	async function runHybridSearch() {
		const q = searchQuery.trim();
		if (!q) {
			searchHits = [];
			hybridHits = [];
			return;
		}
		try {
			const res = await fetch(`/api/local/signal/search?q=${encodeURIComponent(q)}`, {
				cache: 'no-store'
			});
			const data = (await res.json()) as {
				ok?: boolean;
				hits?: SignalSearchHit[];
				hybridHits?: HybridSearchHit[];
			};
			if (res.ok && data.ok) {
				searchHits = data.hits ?? [];
				hybridHits = data.hybridHits ?? [];
			}
		} catch {
			// ignore
		}
	}

	async function createManualTopic(e: SubmitEvent) {
		e.preventDefault();
		if (!newTopicSubject.trim()) return;
		busy = true;
		try {
			const res = await fetch('/api/local/signal/topics', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					subject: newTopicSubject.trim(),
					featuredWork: newTopicWork.trim(),
					seedHandles: newTopicHandle.trim() ? [newTopicHandle.trim()] : [],
					depth: researchDepth,
					compId: activeShow?.compId ?? null,
					showTitle: activeShow?.title ?? null,
					runNow: true
				})
			});
			const data = (await res.json()) as {
				ok?: boolean;
				detail?: ResearchTopicDetail;
				message?: string;
			};
			if (!res.ok || !data.ok) {
				setNotice(data.message ?? 'Could not create topic.', 'error');
				return;
			}
			newTopicSubject = '';
			newTopicWork = '';
			newTopicHandle = '';
			showManualTopicForm = false;
			if (data.detail) {
				topicDetail = data.detail;
				activeTopicId = data.detail.id;
			}
			setNotice(`Compiled a research dossier for "${data.detail?.subject ?? ''}".`, 'ok');
			await loadShowContext(selectedCompId, selectedIssueNumber);
		} finally {
			busy = false;
		}
	}

	async function loadCatalogGaps(queueTopN = 0) {
		if (queueTopN > 0) queueingGaps = true;
		else loadingCatalogGaps = true;
		try {
			const res = await discoverSignalResearchGaps({
				onlyShowrunnerCloud: true,
				minVideos: 1,
				limit: 30,
				queueTopN
			});
			catalogGaps = res.gaps ?? [];
			catalogGapsSummary = {
				totalCreatorsEvaluated: res.totalCreatorsEvaluated ?? 0,
				unresearchedCount: res.unresearchedCount ?? 0,
				researchedCount: res.researchedCount ?? 0
			};
			if (queueTopN > 0) {
				setNotice(
					res.queuedNowCount > 0
						? `Queued ${res.queuedNowCount} unresearched Showrunner creator(s) into SIGNAL research topics.`
						: 'All top Showrunner creators are already queued or researched in SIGNAL.',
					'ok'
				);
				await loadShowContext(selectedCompId, selectedIssueNumber);
			}
		} catch (err) {
			setNotice(
				err instanceof Error ? err.message : 'Could not scan Catalog Intelligence gaps.',
				'error'
			);
		} finally {
			loadingCatalogGaps = false;
			queueingGaps = false;
		}
	}

	async function handleSyncKnowledgeGraph() {
		syncingKnowledgeGraph = true;
		try {
			const res = await syncKnowledgeGraph({
				includeTextEmbeddings: true,
				includeVisualEmbeddings: true,
				projectToSignalOntology: true
			});
			setNotice(
				`Knowledge Graph synced in ${(res.elapsedMs / 1000).toFixed(1)}s (${res.signalEntitiesProjected} entities, ${res.signalRelationshipsLinked} edges, ${res.similarityEdgesWritten} similarity links).`,
				'ok'
			);
			await loadShowContext(selectedCompId, selectedIssueNumber);
		} catch (err) {
			setNotice(err instanceof Error ? err.message : 'Knowledge Graph sync failed.', 'error');
		} finally {
			syncingKnowledgeGraph = false;
		}
	}

	async function researchGapCreatorNow(gap: SignalCreatorGapEntry) {
		researchingGapCreator = gap.creatorName;
		try {
			const res = await fetch('/api/local/signal/topics', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					subject: gap.creatorName,
					featuredWork: gap.sampleTitles[0] ?? '',
					seedHandles: gap.handles,
					depth: researchDepth,
					compId: activeShow?.compId ?? null,
					showTitle: activeShow?.title ?? null,
					runNow: true
				})
			});
			const data = (await res.json()) as {
				ok?: boolean;
				detail?: ResearchTopicDetail;
				message?: string;
			};
			if (!res.ok || !data.ok) {
				setNotice(data.message ?? `Could not research "${gap.creatorName}".`, 'error');
				return;
			}
			if (data.detail) {
				topicDetail = data.detail;
				activeTopicId = data.detail.id;
				researchSubView = 'dossier';
			}
			setNotice(`Compiled a research dossier for "${gap.creatorName}".`, 'ok');
			await Promise.all([loadShowContext(selectedCompId, selectedIssueNumber), loadCatalogGaps(0)]);
		} finally {
			researchingGapCreator = null;
		}
	}

	async function loadEntityCard(entityId: string) {
		selectedEntityId = entityId;
		loadingEntityCard = true;
		try {
			const res = await fetch(`/api/local/signal/entities/${encodeURIComponent(entityId)}`, {
				cache: 'no-store'
			});
			const data = (await res.json()) as { ok?: boolean; card?: EntityKnowledgeCard };
			if (res.ok && data.ok && data.card) {
				entityCard = data.card;
			}
		} finally {
			loadingEntityCard = false;
		}
	}

	async function handleMergeDecision(
		proposalId: string,
		decision: 'approve' | 'reject' | 'reverse'
	) {
		busy = true;
		try {
			const res = await fetch('/api/local/signal/entities', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ proposalId, decision })
			});
			const data = (await res.json()) as { ok?: boolean; decision?: string; message?: string };
			if (!res.ok || !data.ok) {
				setNotice(data.message ?? 'Could not apply merge decision.', 'error');
				return;
			}
			setNotice(`Entity merge proposal ${data.decision}.`, 'ok');
			await loadShowContext(selectedCompId, selectedIssueNumber);
		} finally {
			busy = false;
		}
	}

	// Screen 2: Edition Composer actions
	async function generateThreeAngles() {
		if (!activeTask) return;
		busy = true;
		try {
			const res = await fetch(
				`/api/local/signal/tasks/${encodeURIComponent(activeTask.id)}/drafts`,
				{
					method: 'POST'
				}
			);
			const data = (await res.json()) as { ok?: boolean; message?: string };
			if (!res.ok || !data.ok) {
				setNotice(data.message ?? 'Draft generation failed.', 'error');
				return;
			}
			showAnglesDrawer = true;
			setNotice(`Generated 3 SIGNAL draft angles for "${activeTask.subject}".`, 'ok');
			await loadShowContext(selectedCompId, selectedIssueNumber);
		} finally {
			busy = false;
		}
	}

	async function promoteDraft(draftId: string) {
		busy = true;
		try {
			const res = await fetch(`/api/local/signal/drafts/${encodeURIComponent(draftId)}/select`, {
				method: 'POST'
			});
			const data = (await res.json()) as { ok?: boolean; message?: string };
			if (!res.ok || !data.ok) {
				setNotice(data.message ?? 'Could not promote draft.', 'error');
				return;
			}
			showAnglesDrawer = false;
			setNotice('Promoted draft into active spread canvas.', 'ok');
			await loadShowContext(selectedCompId, selectedIssueNumber);
		} finally {
			busy = false;
		}
	}

	async function saveActiveArticle(nextAction?: 'save' | 'review' | 'approve') {
		if (!activeTask?.article) {
			setNotice('Select a draft angle first to create the spread article.', 'warn');
			return;
		}
		busy = true;
		try {
			const res = await fetch(
				`/api/local/signal/articles/${encodeURIComponent(activeTask.article.id)}`,
				{
					method: 'PATCH',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						action: nextAction ?? 'save',
						title: editorTitle,
						dek: editorDek,
						body: editorBody
					})
				}
			);
			const data = (await res.json()) as { ok?: boolean; message?: string };
			if (!res.ok || !data.ok) {
				setNotice(data.message ?? 'Could not save spread article.', 'error');
				return;
			}
			articleDirty = false;
			setNotice(
				nextAction === 'approve'
					? `Approved spread "${editorTitle}" for SIGNAL Flipper publication.`
					: nextAction === 'review'
						? `Submitted "${editorTitle}" for editorial review.`
						: `Saved spread "${editorTitle}".`,
				'ok'
			);
			await loadShowContext(selectedCompId, selectedIssueNumber);
		} finally {
			busy = false;
		}
	}

	function insertMarkdownSnippet(prefix: string, suffix = '') {
		const el = editorTextarea;
		if (!el) {
			editorBody = `${editorBody}\n${prefix}${suffix}`;
			articleDirty = true;
			return;
		}
		const start = el.selectionStart ?? editorBody.length;
		const end = el.selectionEnd ?? editorBody.length;
		const selected = editorBody.slice(start, end);
		editorBody = `${editorBody.slice(0, start)}${prefix}${selected}${suffix}${editorBody.slice(end)}`;
		articleDirty = true;
	}

	async function triggerVoiceRewrite(
		preset: 'tighten' | 'remove_hype' | 'ground_citation' | 'punch_dek'
	) {
		const el = editorTextarea;
		const start = el?.selectionStart ?? 0;
		const end = el?.selectionEnd ?? 0;
		const targetText =
			preset === 'punch_dek'
				? editorDek || editorTitle
				: end > start
					? editorBody.slice(start, end)
					: editorBody;
		if (!targetText.trim()) {
			setNotice('Add or select editorial prose before running SIGNAL Voice rewrite.', 'warn');
			return;
		}
		rewriteBusy = true;
		try {
			const res = await fetch(
				`/api/local/signal/articles/${encodeURIComponent(activeTask?.article?.id ?? 'draft')}/rewrite`,
				{
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						text: targetText,
						preset,
						citations: (topicDetail?.sources ?? []).slice(0, 5).map((s) => ({
							label: s.label || s.domain,
							url: s.url
						}))
					})
				}
			);
			const data = (await res.json()) as {
				ok?: boolean;
				rewritten?: string;
				model?: string;
				message?: string;
			};
			if (!res.ok || !data.ok || !data.rewritten) {
				setNotice(data.message ?? 'SIGNAL Voice rewrite failed.', 'error');
				return;
			}
			rewriteProposal = {
				original: targetText,
				rewritten: data.rewritten,
				model: data.model ?? 'signal-voice',
				preset
			};
		} finally {
			rewriteBusy = false;
		}
	}

	function acceptRewriteProposal() {
		if (!rewriteProposal) return;
		if (rewriteProposal.preset === 'punch_dek') {
			editorDek = rewriteProposal.rewritten;
		} else {
			editorBody = editorBody.replace(rewriteProposal.original, rewriteProposal.rewritten);
		}
		articleDirty = true;
		rewriteProposal = null;
		setNotice('Applied SIGNAL Voice rewrite.', 'ok');
	}

	async function moveSpread(index: number, delta: -1 | 1) {
		if (!workspace) return;
		const target = index + delta;
		if (target < 0 || target >= tasks.length) return;
		const reordered = [...tasks];
		const [moved] = reordered.splice(index, 1);
		reordered.splice(target, 0, moved);
		savingEditionOrder = true;
		try {
			await fetch(`/api/local/signal/issues/${workspace.issue.issueNumber}/edition`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					spreads: reordered.map((t, idx) => ({
						taskId: t.id,
						editorialSection: t.editorialSection,
						sortOrder: idx
					}))
				})
			});
			await loadShowContext(selectedCompId, workspace.issue.issueNumber);
		} finally {
			savingEditionOrder = false;
		}
	}

	// Screen 3: Flipper & Publisher actions
	async function publishCurrentIssue() {
		if (!workspace) return;
		busy = true;
		setNotice(`Publishing SIGNAL Issue #${workspace.issue.issueNumber} Flipper bundle…`, 'info');
		try {
			const res = await fetch(`/api/local/signal/issues/${workspace.issue.issueNumber}/publish`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: '{}'
			});
			const data = (await res.json()) as {
				ok?: boolean;
				publication?: PublishedIssueRecord;
				message?: string;
			};
			if (!res.ok || !data.ok || !data.publication) {
				setNotice(data.message ?? 'Could not publish SIGNAL edition.', 'error');
				return;
			}
			latestPublication = data.publication;
			setNotice(
				`Published SIGNAL Issue ${data.publication.label} (${data.publication.articleCount} spreads) -> ${data.publication.htmlPath}`,
				'ok'
			);
			await loadShowContext(selectedCompId, workspace.issue.issueNumber);
		} finally {
			busy = false;
		}
	}

	async function openPublishedBundle(htmlPath: string) {
		if (!workspace) return;
		await fetch(`/api/local/signal/issues/${workspace.issue.issueNumber}/publish`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ action: 'open_bundle', path: htmlPath })
		}).catch(() => null);
	}

	async function copySocialSnippets() {
		if (!workspace) return;
		const lines = workspace.tasks
			.filter((t) => t.article)
			.map(
				(t) =>
					`[${t.editorialSection || 'SIGNAL'}] ${t.article!.title} — ${t.article!.dek || t.featuredWork}`
			);
		try {
			await navigator.clipboard.writeText(lines.join('\n\n'));
			setNotice(`Copied ${lines.length} social/newsletter snippet(s) to clipboard.`, 'ok');
		} catch {
			setNotice('Clipboard unavailable.', 'warn');
		}
	}

	function handleAgentUiCommand(event: Event) {
		const cmd = (event as CustomEvent<AgentUiCommand>).detail;
		if (!cmd) return;
		if (cmd.payload?.station && cmd.payload.station !== 'signal') return;
		const p = cmd.payload ?? {};
		if (cmd.type === 'refresh_station') {
			void loadShowContext(selectedCompId, selectedIssueNumber);
		} else if (cmd.type === 'select_item') {
			if (typeof p.compId === 'string' && p.compId) {
				selectedCompId = p.compId;
				void loadShowContext(p.compId, null);
			}
			if (typeof p.spreadIndex === 'number') {
				flipperSpreadIndex = p.spreadIndex;
			}
			if (typeof p.taskId === 'string' && p.taskId) {
				if (!ctx) {
					pendingSelectTaskId = p.taskId;
					pendingSelectItemId = null;
				} else {
					pendingSelectTaskId = null;
					syncEditorFromTask(p.taskId);
				}
			} else if (typeof p.topicId === 'string' && p.topicId) {
				void openTopic(p.topicId);
			} else if (typeof p.itemId === 'string' && p.itemId) {
				if (!ctx) {
					pendingSelectItemId = p.itemId;
					pendingSelectTaskId = null;
				} else {
					pendingSelectItemId = null;
					const matchedTask = tasks.find((t) => t.id === p.itemId);
					if (matchedTask) {
						syncEditorFromTask(matchedTask.id);
					} else {
						void openTopic(p.itemId);
					}
				}
			}
		} else if (cmd.type === 'set_filter') {
			const nextQuery =
				typeof p.search === 'string' ? p.search : typeof p.query === 'string' ? p.query : null;
			if (nextQuery !== null) {
				searchQuery = nextQuery;
				if (nextQuery.trim()) {
					void runHybridSearch();
				} else {
					searchHits = [];
					hybridHits = [];
				}
			}
			if (p.filter === 'all' || p.filter === 'unresearched' || p.filter === 'verified') {
				castFilter = p.filter;
			}
		} else if (cmd.type === 'open_drawer') {
			const drawer = typeof p.drawer === 'string' ? p.drawer : '';
			if (drawer === 'manual_topic') showManualTopicForm = true;
			else if (drawer === 'angles') showAnglesDrawer = true;
		} else if (cmd.type === 'close_drawers') {
			showManualTopicForm = false;
			showAnglesDrawer = false;
		}
	}

	onMount(() => {
		if (typeof window !== 'undefined') {
			window.addEventListener('agent-os:ui-command', handleAgentUiCommand);
			window.dispatchEvent(
				new CustomEvent('agent-os:station-ready', { detail: { station: 'signal' } })
			);
			const params = new URLSearchParams(window.location.search);
			const urlComp = params.get('compId')?.trim() || boundCompId;
			const urlIssue = params.get('issue') ? Number(params.get('issue')) : null;
			void loadShowContext(urlComp, urlIssue);
		}
		return () => {
			if (typeof window !== 'undefined') {
				window.removeEventListener('agent-os:ui-command', handleAgentUiCommand);
				window.dispatchEvent(
					new CustomEvent('agent-os:station-unmounted', { detail: { station: 'signal' } })
				);
				clearOperatorContext();
			}
		};
	});

	onDestroy(() => {
		onDraftStateChange?.({ dirty: false, busy: false });
	});
</script>

<div class="signal-shell" class:embedded>
	<h1 class="sr-only">Research and SIGNAL Studio</h1>

	<WorkspaceHeader
		label="Research and SIGNAL screens"
		tabs={[
			{
				id: 'research',
				label: 'Research',
				...(coverage?.unresearchedCreators ? { badge: coverage.unresearchedCreators } : {})
			},
			{
				id: 'composer',
				label: 'Composer',
				...(tasks.length > 0 ? { badge: tasks.length } : {})
			},
			{
				id: 'flipper',
				label: 'Flipper',
				...(coverage?.approvedSpreads
					? { badge: `${coverage.approvedSpreads}/${coverage.totalSpreads}` }
					: {})
			}
		]}
		activeId={activeTab}
		onSelect={(id) => selectWorkspaceTab(id as SignalWorkspaceTab)}
	>
		{#snippet center()}
			<div class="subnav-show-picker" data-oaei-target="signal-show-selector">
				<select
					class="wh-select show-select-inline"
					aria-label="Bound broadcast show"
					value={selectedCompId ?? ''}
					onchange={(e) => {
						const next = e.currentTarget.value || null;
						selectedCompId = next;
						void loadShowContext(next, null);
					}}
				>
					{#if !ctx?.shows.length}
						<option value="">No Show Compiler broadcasts yet</option>
					{/if}
					{#each ctx?.shows ?? [] as s (s.compId)}
						<option value={s.compId}>
							{s.compId} · {s.title} ({s.clipCount} clips · {formatDuration(s.runtimeSeconds)})
						</option>
					{/each}
				</select>
				{#if workspace}
					<span class="wh-meta-pill wh-center-opt">Issue #{workspace.issue.issueNumber}</span>
				{/if}
			</div>
		{/snippet}

		{#snippet actions()}
			{#if ctx?.lineupDiff.stale || (activeShow && !workspace?.issue.linkedShow)}
				<button
					type="button"
					class="wh-btn btn-reconcile"
					data-oaei-target="signal-reconcile-btn"
					disabled={busy}
					onclick={() => void syncShowAndAssemble(false, false)}
				>
					{workspace?.issue.linkedShow ? 'Reconcile' : 'Bind Show'}
				</button>
			{/if}
			<button
				type="button"
				class="wh-btn-primary"
				data-oaei-target="signal-autopilot-assemble-btn"
				disabled={busy || !activeShow}
				onclick={() => void syncShowAndAssemble(true, true)}
				title="Reconcile bound show lineup, run Research Monster on all unverified cast, and seed spreads"
			>
				{busy ? 'Assembling…' : 'Assemble issue'}
			</button>
			<button
				type="button"
				class="wh-icon-btn"
				disabled={busy}
				aria-label="Refresh SIGNAL workspace"
				title="Refresh SIGNAL workspace"
				onclick={() => void loadShowContext(selectedCompId, selectedIssueNumber)}
			>
				<StudioIcon name="refresh" size={14} />
			</button>
		{/snippet}
	</WorkspaceHeader>

	{#if statusMessage}
		<div class="signal-banner {statusTone}" role={statusTone === 'error' ? 'alert' : 'status'}>
			<span>{statusMessage}</span>
			<button
				type="button"
				class="banner-x"
				aria-label="Dismiss"
				onclick={() => (statusMessage = '')}
			>
				×
			</button>
		</div>
	{/if}

	{#if loading && !ctx}
		<div class="loading-pane" role="status">
			Hydrating bound show, ontology graph, and SIGNAL edition…
		</div>
	{:else if activeTab === 'research'}
		<!-- SCREEN 1: DEEP RESEARCH & ONTOLOGY DESK -->
		<div class="three-pane">
			<aside
				class="left-rail"
				aria-label="Show cast and corpus search"
				data-oaei-target="signal-cast-roster"
			>
				<form
					class="search-box"
					data-oaei-target="signal-corpus-search"
					onsubmit={(e) => {
						e.preventDefault();
						void runHybridSearch();
					}}
				>
					<input
						type="search"
						placeholder="Hybrid search corpus & vectors…"
						bind:value={searchQuery}
						oninput={() => {
							if (!searchQuery.trim()) {
								searchHits = [];
								hybridHits = [];
							}
						}}
					/>
					<button type="submit" class="btn-mini">Go</button>
				</form>

				{#if searchHits.length > 0 || hybridHits.length > 0}
					<div class="search-results">
						<div class="rail-head">
							<span>Hybrid Hits ({searchHits.length + hybridHits.length})</span>
							<button
								type="button"
								class="link-btn"
								onclick={() => {
									searchQuery = '';
									searchHits = [];
									hybridHits = [];
								}}
							>
								Clear
							</button>
						</div>
						{#each searchHits.slice(0, 6) as hit (hit.key)}
							<button
								type="button"
								class="hit-row"
								onclick={() => {
									const matched = ctx?.topics.find(
										(t) => t.sourceDocSlug === hit.slug || t.id === hit.id
									);
									if (matched) void openTopic(matched.id);
								}}
							>
								<strong>{hit.title}</strong>
								<span>{hit.excerpt.slice(0, 90)}</span>
							</button>
						{/each}
						{#each hybridHits.slice(0, 4) as h (h.chunkId)}
							<button
								type="button"
								class="hit-row"
								onclick={() => {
									if (h.topicId) void openTopic(h.topicId);
								}}
							>
								<strong>Vector ({Math.round(h.vectorScore * 100)}%)</strong>
								<span>{h.excerpt.slice(0, 90)}</span>
							</button>
						{/each}
					</div>
				{/if}

				<div class="rail-head">
					<span>Bound Show Cast ({filteredCast.length})</span>
					<button
						type="button"
						class="link-btn"
						onclick={() => (showManualTopicForm = !showManualTopicForm)}
					>
						{showManualTopicForm ? 'Cancel' : '+ Manual'}
					</button>
				</div>

				{#if coverage}
					<div class="rail-coverage-strip" data-oaei-target="signal-coverage-meter">
						<button
							type="button"
							class="metric-pill"
							onclick={() =>
								(castFilter = coverage.unresearchedCreators > 0 ? 'unresearched' : 'all')}
						>
							Research {coverage.researchedCreators}/{coverage.totalCreators}
						</button>
						<button
							type="button"
							class="metric-pill"
							onclick={() => (researchSubView = 'ontology')}
						>
							Graph {coverage.entityCount}
						</button>
						{#if coverage.pendingBrandSyncs > 0}
							<span class="metric-pill warn" data-oaei-target="signal-brand-sync-pill">
								{coverage.pendingBrandSyncs} sync(s)
							</span>
						{/if}
					</div>
				{/if}

				<div class="filter-row">
					{#each ['all', 'unresearched', 'verified'] as f (f)}
						<button
							type="button"
							class="tab-chip"
							class:active={castFilter === f}
							onclick={() => (castFilter = f as typeof castFilter)}
						>
							{f}
						</button>
					{/each}
				</div>

				{#if showManualTopicForm}
					<form class="manual-form" onsubmit={createManualTopic}>
						<input
							type="text"
							required
							placeholder="Creator / subject name"
							bind:value={newTopicSubject}
						/>
						<input type="text" placeholder="Featured work (optional)" bind:value={newTopicWork} />
						<input type="text" placeholder="Seed @handle (optional)" bind:value={newTopicHandle} />
						<button type="submit" class="btn-hub-primary" disabled={busy}>Run research</button>
					</form>
				{/if}

				<div class="cast-list">
					{#each filteredCast as member (member.cueId)}
						<button
							type="button"
							class="cast-row"
							class:active={member.topicId !== null && member.topicId === activeTopicId}
							data-oaei-target="signal-cast-row"
							data-oaei-item-id={member.topicId ?? member.cueId}
							onclick={() => void selectCastMember(member)}
						>
							<span class="cast-num">{String(member.position).padStart(2, '0')}</span>
							<div class="cast-meta">
								<strong>{member.artist}</strong>
								<span>{member.title}</span>
							</div>
							<span
								class="cast-dot"
								class:ok={member.topicStatus === 'draft_ready' ||
									member.topicStatus === 'handed_off'}
								class:warn={Boolean(member.sourceDocSlug) &&
									member.topicStatus === 'needs_operator'}
								title={member.topicStatus}
							></span>
						</button>
					{/each}
					{#if filteredCast.length === 0}
						<p class="empty-note">No cast entries match this filter.</p>
					{/if}
				</div>

				{#if coverage && coverage.unresearchedCreators > 0}
					<button
						type="button"
						class="btn-hub-primary full-w"
						disabled={busy}
						onclick={() => void syncShowAndAssemble(true, false)}
					>
						Research All Remaining ({coverage.unresearchedCreators})
					</button>
				{/if}
			</aside>

			<section class="center-stage">
				<div class="subview-bar">
					<div class="subview-tabs" role="tablist">
						<button
							type="button"
							role="tab"
							aria-selected={researchSubView === 'dossier'}
							class:active={researchSubView === 'dossier'}
							onclick={() => (researchSubView = 'dossier')}
						>
							Creator dossier
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={researchSubView === 'frontier'}
							class:active={researchSubView === 'frontier'}
							onclick={() => (researchSubView = 'frontier')}
						>
							Recursive Frontier ({topicFrontier.length})
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={researchSubView === 'ontology'}
							class:active={researchSubView === 'ontology'}
							onclick={() => (researchSubView = 'ontology')}
						>
							Entity Ontology ({ctx?.graph.entities.length ?? 0})
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={researchSubView === 'gaps'}
							class:active={researchSubView === 'gaps'}
							onclick={() => {
								researchSubView = 'gaps';
								if (catalogGaps.length === 0) void loadCatalogGaps(0);
							}}
						>
							Catalog Gaps{catalogGapsSummary ? ` (${catalogGapsSummary.unresearchedCount})` : ''}
						</button>
					</div>

					<div class="depth-controls" data-oaei-target="signal-depth-selector">
						<select aria-label="Research crawl depth" bind:value={researchDepth}>
							<option value="standard">Depth 1 · Standard</option>
							<option value="deep">Depth 2 · Deep Recursive</option>
							<option value="exhaustive">Depth 3 · Exhaustive</option>
						</select>
						{#if topicDetail}
							<button
								type="button"
								class="btn-hub-primary"
								data-oaei-target="signal-monster-wire"
								disabled={runningTopicId === topicDetail.id}
								onclick={() => void rerunActiveTopic()}
							>
								{runningTopicId === topicDetail.id ? 'Crawling…' : 'Run research'}
							</button>
						{/if}
					</div>
				</div>

				{#if researchSubView === 'gaps'}
					<div class="frontier-panel" data-oaei-target="signal-catalog-gaps">
						<header class="frontier-head">
							<div>
								<h3>Showrunner Catalog Research Gaps</h3>
								<p class="muted">
									Prolific Showrunner Cloud creators cross-referenced against SIGNAL dossiers,
									ranked by video depth &amp; broadcast airings.
									{#if catalogGapsSummary}
										· {catalogGapsSummary.unresearchedCount} unresearched / {catalogGapsSummary.totalCreatorsEvaluated}
										evaluated
									{/if}
								</p>
							</div>
							<div class="gap-head-actions">
								<button
									type="button"
									class="btn-hub-secondary"
									disabled={syncingKnowledgeGraph}
									onclick={() => void handleSyncKnowledgeGraph()}
								>
									{syncingKnowledgeGraph ? 'Syncing Graph…' : 'Sync Knowledge Graph'}
								</button>
								<button
									type="button"
									class="btn-hub-primary"
									disabled={queueingGaps || loadingCatalogGaps}
									onclick={() => void loadCatalogGaps(5)}
								>
									{queueingGaps ? 'Queueing…' : 'Queue Top 5 Gaps'}
								</button>
							</div>
						</header>
						{#if loadingCatalogGaps}
							<p class="empty-note">Scanning Showrunner Cloud catalog vs SIGNAL dossiers…</p>
						{:else if catalogGaps.length === 0}
							<p class="empty-note">No Showrunner creator gaps detected yet.</p>
						{:else}
							<ul class="gap-list">
								{#each catalogGaps as gap (gap.normalizedKey)}
									<li class="gap-row">
										<div class="gap-main">
											<div class="gap-title-line">
												<strong>{gap.creatorName}</strong>
												<span class="cat-badge">{gap.signalStatus.replace(/_/g, ' ')}</span>
												<span class="score-meta">Priority {gap.priorityScore}</span>
											</div>
											<p class="muted">
												{gap.showrunnerVideoCount} Showrunner video(s) · {gap.deepAnalyzedCount} deep-analyzed
												· {gap.totalBroadcastAirings} airing(s)
												{#if gap.detectedTools.length > 0}
													· Tools: {gap.detectedTools.join(', ')}{/if}
												{#if gap.languages.length > 0}
													· Lang: {gap.languages.join(', ').toUpperCase()}{/if}
											</p>
											{#if gap.sampleTitles.length > 0}
												<p class="gap-samples">Works: {gap.sampleTitles.slice(0, 3).join(' · ')}</p>
											{/if}
										</div>
										<div class="gap-actions">
											{#if gap.signalStatus === 'unresearched'}
												<button
													type="button"
													class="btn-hub-primary"
													disabled={researchingGapCreator === gap.creatorName}
													onclick={() => void researchGapCreatorNow(gap)}
												>
													{researchingGapCreator === gap.creatorName
														? 'Researching…'
														: 'Research Now'}
												</button>
											{:else if gap.signalTopicId}
												<button
													type="button"
													class="btn-hub-secondary"
													onclick={() => {
														if (gap.signalTopicId) void openTopic(gap.signalTopicId);
														researchSubView = 'dossier';
													}}
												>
													Open Topic
												</button>
											{/if}
										</div>
									</li>
								{/each}
							</ul>
						{/if}
					</div>
				{:else if researchSubView === 'ontology' && ctx}
					<SignalOntologyGraph
						graph={ctx.graph}
						{selectedEntityId}
						{entityCard}
						loadingCard={loadingEntityCard}
						onSelectEntity={(id) => void loadEntityCard(id)}
						onMergeDecision={(id, dec) => void handleMergeDecision(id, dec)}
					/>
				{:else if researchSubView === 'frontier'}
					<div class="frontier-panel" data-oaei-target="signal-frontier-queue">
						<header class="frontier-head">
							<div>
								<h3>Recursive Discovery Frontier</h3>
								<p class="muted">
									Outbound profile, interview, and reference URLs scored by relevance + depth
									priority.
								</p>
							</div>
							<button
								type="button"
								class="btn-hub-primary"
								disabled={deepeningFrontier ||
									!topicDetail ||
									topicFrontier.filter((f) => f.status === 'queued').length === 0}
								onclick={() => void deepenFrontier()}
							>
								{deepeningFrontier ? 'Deepening…' : 'Deepen Frontier Wave'}
							</button>
						</header>
						{#if topicFrontier.length === 0}
							<p class="empty-note">Run research at Depth 2 or 3 to discover related sources.</p>
						{:else}
							<ul class="frontier-list">
								{#each topicFrontier as item (item.id)}
									<li>
										<span class="depth-badge">d{item.depth}</span>
										<span class="cat-badge">{item.category}</span>
										<a href={item.url} target="_blank" rel="noopener noreferrer">{item.url}</a>
										<span class="score-meta"
											>{Math.round(item.priorityScore * 100)}% · {item.status}</span
										>
									</li>
								{/each}
							</ul>
						{/if}
					</div>
				{:else if topicDetail}
					<article class="dossier-reader">
						<header class="dossier-head">
							<div>
								<span class="kicker-tag">{topicDetail.topicKind} · {topicDetail.status}</span>
								<h2>{topicDetail.subject}</h2>
								{#if topicDetail.featuredWork}
									<p class="muted">Featured work: <strong>{topicDetail.featuredWork}</strong></p>
								{/if}
							</div>
							<div class="dossier-stats">
								<span>{topicDetail.sources.length} sources</span>
								<span>{topicDetail.claims.length} claims</span>
								<span>{topicDetail.extractedHandles.length} handles</span>
							</div>
						</header>

						{#if renderedDossierHtml}
							<div class="prose-body">
								<!-- eslint-disable-next-line svelte/no-at-html-tags -->
								{@html renderedDossierHtml}
							</div>
						{:else}
							<p class="empty-note">
								Click <strong>Run research</strong> above to build a profile with sources.
							</p>
						{/if}
					</article>
				{:else if selectedPendingCast}
					<div class="empty-stage">
						<span class="kicker-tag">UNRESEARCHED CAST · CUE #{selectedPendingCast.position}</span>
						<h3>{selectedPendingCast.artist}</h3>
						<p class="muted">
							Featured work: <strong>{selectedPendingCast.title}</strong>
							{#if selectedPendingCast.handle}
								· {selectedPendingCast.handle}{/if}
						</p>
						<p class="muted">
							No compiled SIGNAL dossier exists yet for this creator. Run research at
							<strong>{researchDepth}</strong> depth to extract verified handles, claims, media, and ontology
							entities.
						</p>
						<button
							type="button"
							class="btn-hub-primary"
							disabled={runningTopicId !== null}
							onclick={async () => {
								const target = selectedPendingCast;
								if (!target) return;
								selectedPendingCast = null;
								await runResearchForCastMember(target);
							}}
						>
							{runningTopicId === selectedPendingCast.cueId
								? 'Researching…'
								: `Run research (${researchDepth})`}
						</button>
					</div>
				{:else}
					<div class="empty-stage">
						<h3>Select a creator</h3>
						<p class="muted">
							Choose an artist from the cast to review their handles, sources and related creators.
						</p>
					</div>
				{/if}
			</section>

			<aside
				class="right-rail"
				aria-label="Provenance and Brand Review sync"
				data-oaei-target="signal-provenance-drawer"
			>
				<div class="rail-card">
					<h3>Verified Handles & Brand Sync</h3>
					{#if topicDetail && topicDetail.extractedHandles.length > 0}
						<div class="handle-stack">
							{#each topicDetail.extractedHandles as h (`${h.platform}:${h.handle}`)}
								<div class="handle-row">
									<div>
										<strong>{h.handle}</strong>
										<span class="muted">· {h.platform}</span>
									</div>
									<button
										type="button"
										class="btn-sync-brand"
										data-oaei-target="signal-verify-sync-branding-btn"
										disabled={syncingBrandTopicId === topicDetail.id}
										onclick={() => void verifyAndSyncToBrandReview(h.handle, h.platform)}
									>
										{syncingBrandTopicId === topicDetail.id ? 'Syncing…' : 'Verify & Sync'}
									</button>
								</div>
							{/each}
						</div>
						<button type="button" class="link-btn" onclick={() => onNavigateStation?.('branding')}>
							Open Brand & Label ↗
						</button>
					{:else}
						<p class="empty-note">No verified social handles extracted yet for this topic.</p>
					{/if}
				</div>

				{#if topicMedia.length > 0}
					<div class="rail-card">
						<h3>Harvested Media ({topicMedia.length})</h3>
						<div class="media-grid">
							{#each topicMedia.slice(0, 4) as med (med.id)}
								<img
									src={`/api/local/signal/media/${encodeURIComponent(med.id)}`}
									alt={med.altText}
								/>
							{/each}
						</div>
					</div>
				{/if}

				<div class="rail-card">
					<h3>Captured Sources ({topicDetail?.sources.length ?? 0})</h3>
					{#if topicDetail?.sources.length}
						<ul class="source-list">
							{#each topicDetail.sources as src (src.id)}
								<li>
									<span class="tier-pill">T{src.sourceTier}</span>
									<a href={src.url} target="_blank" rel="noopener noreferrer">
										{src.label || src.domain}
									</a>
								</li>
							{/each}
						</ul>
					{:else}
						<p class="empty-note">Sources appear here with tier badges after capture.</p>
					{/if}
				</div>

				{#if ctx?.adapters.length}
					<div class="rail-card">
						<h3>Desktop Adapters</h3>
						<ul class="adapter-list">
							{#each ctx.adapters as ad (ad.id)}
								<li>
									<span class="ad-dot {ad.status}"></span>
									<strong>{ad.label}</strong>
									<span class="muted">{ad.detail}</span>
								</li>
							{/each}
						</ul>
					</div>
				{/if}
			</aside>
		</div>
	{:else if activeTab === 'composer'}
		<!-- SCREEN 2: EDITION COMPOSER & SPREAD STUDIO -->
		<div class="three-pane" class:focus-mode={composerLayout === 'focus'}>
			{#if composerLayout !== 'focus'}
				<aside
					class="left-rail"
					aria-label="Spread floor sequencer"
					data-oaei-target="signal-spread-sequencer"
				>
					<div class="rail-head">
						<span>Issue Spreads ({tasks.length})</span>
						{#if savingEditionOrder}<span class="muted">Saving…</span>{/if}
					</div>
					<div class="cast-list">
						{#each tasks as task, idx (task.id)}
							<div
								class="spread-seq-row"
								class:active={activeTask?.id === task.id}
								data-oaei-target="signal-spread-card"
								data-oaei-item-id={task.id}
							>
								<button
									type="button"
									class="spread-seq-btn"
									onclick={() => syncEditorFromTask(task.id)}
								>
									<span class="cast-num">{String(idx + 1).padStart(2, '0')}</span>
									<div class="cast-meta">
										<strong>{task.article?.title || task.title}</strong>
										<span
											>{task.editorialSection || 'Feature'} · {task.article?.status ??
												task.stage}</span
										>
									</div>
								</button>
								<div class="seq-arrows">
									<button
										type="button"
										class="btn-mini"
										aria-label="Move spread up"
										disabled={idx === 0 || savingEditionOrder}
										onclick={() => void moveSpread(idx, -1)}
									>
										↑
									</button>
									<button
										type="button"
										class="btn-mini"
										aria-label="Move spread down"
										disabled={idx === tasks.length - 1 || savingEditionOrder}
										onclick={() => void moveSpread(idx, 1)}
									>
										↓
									</button>
								</div>
							</div>
						{/each}
					</div>
				</aside>
			{/if}

			<section class="center-stage" data-oaei-target="signal-editorial-canvas">
				<div class="subview-bar">
					<div class="format-bar">
						<button type="button" class="btn-mini" onclick={() => insertMarkdownSnippet('## ')}
							>H2</button
						>
						<button type="button" class="btn-mini" onclick={() => insertMarkdownSnippet('**', '**')}
							>B</button
						>
						<button type="button" class="btn-mini" onclick={() => insertMarkdownSnippet('*', '*')}
							>I</button
						>
						<button type="button" class="btn-mini" onclick={() => insertMarkdownSnippet('> ')}
							>Quote</button
						>
						<button
							type="button"
							class="btn-mini"
							onclick={() => insertMarkdownSnippet('[label](https://)')}>Link</button
						>
						<span class="bar-sep"></span>
						<button
							type="button"
							class="btn-mini"
							onclick={() => (showAnglesDrawer = !showAnglesDrawer)}
						>
							3 Angles ({activeTask?.drafts?.length ?? 0})
						</button>
						<button
							type="button"
							class="btn-mini"
							disabled={rewriteBusy}
							onclick={() => void triggerVoiceRewrite('tighten')}
						>
							{rewriteBusy ? 'Rewriting…' : 'Tighten Voice'}
						</button>
						<button
							type="button"
							class="btn-mini"
							disabled={rewriteBusy}
							onclick={() => void triggerVoiceRewrite('remove_hype')}
						>
							Remove Hype
						</button>
					</div>

					<div class="format-bar">
						<button
							type="button"
							class="btn-mini"
							aria-pressed={composerLayout === 'split'}
							onclick={() => (composerLayout = composerLayout === 'split' ? 'edit' : 'split')}
						>
							{composerLayout === 'split' ? 'Split On' : 'Side-by-Side'}
						</button>
						<button
							type="button"
							class="btn-mini"
							aria-pressed={composerLayout === 'focus'}
							onclick={() => (composerLayout = composerLayout === 'focus' ? 'split' : 'focus')}
						>
							{composerLayout === 'focus' ? 'Exit Focus' : 'Focus'}
						</button>
					</div>
				</div>

				{#if showAnglesDrawer && activeTask}
					<div class="angles-tray" data-oaei-target="signal-draft-angles-tray">
						<div class="rail-head">
							<strong>Editorial Draft Angles · {activeTask.subject}</strong>
							<button
								type="button"
								class="btn-mini"
								disabled={busy}
								onclick={() => void generateThreeAngles()}
							>
								{(activeTask.drafts?.length ?? 0) > 0 ? 'Regenerate 3 Angles' : 'Generate 3 Angles'}
							</button>
						</div>
						<div class="angles-grid">
							{#each activeTask.drafts ?? [] as d (d.id)}
								<div class="angle-card">
									<span class="kicker-tag">{d.variant}</span>
									<h4>{d.title}</h4>
									<p class="muted">{d.dek}</p>
									<button
										type="button"
										class="btn-hub"
										disabled={busy}
										onclick={() => void promoteDraft(d.id)}
									>
										Use this angle
									</button>
								</div>
							{/each}
						</div>
					</div>
				{/if}

				{#if rewriteProposal}
					<div class="rewrite-box" data-oaei-target="signal-rewrite-popover">
						<div class="rail-head">
							<strong>SIGNAL Voice Suggestion ({rewriteProposal.model})</strong>
							<div class="format-bar">
								<button type="button" class="btn-sync-brand" onclick={acceptRewriteProposal}
									>Accept</button
								>
								<button type="button" class="btn-mini" onclick={() => (rewriteProposal = null)}
									>Discard</button
								>
							</div>
						</div>
						<p class="rewrite-text">{rewriteProposal.rewritten}</p>
					</div>
				{/if}

				{#if activeTask}
					<div class="composer-inputs">
						<input
							class="headline-input"
							type="text"
							placeholder="Spread headline"
							bind:value={editorTitle}
							oninput={() => (articleDirty = true)}
						/>
						<input
							class="dek-input"
							type="text"
							placeholder="Subhead / dek"
							bind:value={editorDek}
							oninput={() => (articleDirty = true)}
						/>
					</div>

					<div class="editor-split" class:split={composerLayout === 'split'}>
						<textarea
							bind:this={editorTextarea}
							class="prose-textarea"
							placeholder="Compose grounded SIGNAL editorial prose…"
							bind:value={editorBody}
							oninput={() => (articleDirty = true)}></textarea>
						{#if composerLayout === 'split'}
							<div class="live-preview">
								<span class="kicker-tag">{activeTask.editorialSection || 'FEATURE'}</span>
								<h3>{editorTitle || 'Untitled Spread'}</h3>
								{#if editorDek}<p class="preview-dek">{editorDek}</p>{/if}
								<div class="prose-body">
									<!-- eslint-disable-next-line svelte/no-at-html-tags -->
									{@html renderedArticlePreview}
								</div>
							</div>
						{/if}
					</div>

					<footer class="composer-footer">
						{#if !activeTask.article}
							<div class="promote-hint-row">
								<span class="muted">
									Previewing draft angle — promote it to unlock Save &amp; Approve.
								</span>
								{#if activeTask.drafts?.[0]}
									{@const firstDraft = activeTask.drafts[0]}
									<button
										type="button"
										class="btn-hub-primary"
										disabled={busy}
										onclick={() => void promoteDraft(firstDraft.id)}
									>
										Promote Angle to Editable Spread
									</button>
								{:else}
									<button
										type="button"
										class="btn-hub-primary"
										disabled={busy}
										onclick={() => void generateThreeAngles()}
									>
										Generate Draft Angles
									</button>
								{/if}
							</div>
						{/if}
						<span class="muted">
							{editorBody.trim() ? editorBody.trim().split(/\s+/).length : 0} words
							{#if articleDirty}
								· Unsaved changes{/if}
						</span>
						<div class="format-bar">
							<button
								type="button"
								class="btn-hub"
								disabled={busy || !activeTask.article}
								onclick={() => void saveActiveArticle('save')}
							>
								Save Draft
							</button>
							<button
								type="button"
								class="btn-hub"
								disabled={busy || !activeTask.article}
								onclick={() => void saveActiveArticle('review')}
							>
								Submit Review
							</button>
							<button
								type="button"
								class="btn-sync-brand"
								data-oaei-target="signal-article-approve-btn"
								disabled={busy || !activeTask.article}
								onclick={() => void saveActiveArticle('approve')}
							>
								Approve Spread
							</button>
							<button
								type="button"
								class="btn-hub-primary"
								onclick={() => selectWorkspaceTab('flipper')}
							>
								Preview Flipper →
							</button>
						</div>
					</footer>
				{:else}
					<div class="empty-stage">
						<h3>Create your first spread</h3>
						<p class="muted">
							Choose a show and select <strong>Assemble issue</strong> to draft the cover, lineup and
							creator profiles.
						</p>
					</div>
				{/if}
			</section>

			{#if composerLayout !== 'focus'}
				<aside class="right-rail" aria-label="Editorial inspector">
					{#if coverage}
						<div class="rail-coverage-strip" data-oaei-target="signal-coverage-meter">
							<button
								type="button"
								class="metric-pill"
								onclick={() =>
									(castFilter = coverage.unresearchedCreators > 0 ? 'unresearched' : 'all')}
							>
								Research {coverage.researchedCreators}/{coverage.totalCreators}
							</button>
							<button
								type="button"
								class="metric-pill"
								onclick={() => (researchSubView = 'ontology')}
							>
								Graph {coverage.entityCount}
							</button>
							{#if coverage.pendingBrandSyncs > 0}
								<span class="metric-pill warn" data-oaei-target="signal-brand-sync-pill">
									{coverage.pendingBrandSyncs} sync(s)
								</span>
							{/if}
						</div>
					{/if}

					<div class="filter-row">
						{#each ['research', 'media', 'voice'] as tab (tab)}
							<button
								type="button"
								class="tab-chip"
								class:active={inspectorTab === tab}
								onclick={() => (inspectorTab = tab as typeof inspectorTab)}
							>
								{tab}
							</button>
						{/each}
					</div>

					{#if inspectorTab === 'research'}
						<div class="rail-card" data-oaei-target="signal-citation-inspector">
							<h3>Insert Grounded Citations</h3>
							{#if topicDetail?.claims.length}
								{#each topicDetail.claims.slice(0, 6) as claim (claim.id)}
									<div class="cite-card">
										<p>{claim.claimText}</p>
										<button
											type="button"
											class="btn-mini"
											onclick={() => {
												const cite = claim.sources[0]
													? ` ([${claim.sources[0].domain}](${claim.sources[0].url}))`
													: '';
												insertMarkdownSnippet(`\n> ${claim.claimText}${cite}\n`);
											}}
										>
											+ Insert Quote
										</button>
									</div>
								{/each}
							{:else}
								<p class="empty-note">
									Run research on this creator to populate clickable citations.
								</p>
							{/if}
						</div>
					{:else if inspectorTab === 'media'}
						<div class="rail-card">
							<h3>Bound Show Track Media</h3>
							{#if activeTrackForTask}
								{#if activeTrackForTask.thumbUrl}
									<img
										class="track-still"
										src={activeTrackForTask.thumbUrl}
										alt={activeTrackForTask.title}
									/>
								{/if}
								<p><strong>{activeTrackForTask.title}</strong> · {activeTrackForTask.artist}</p>
								<p class="muted">
									Cue #{activeTrackForTask.position} · {activeTrackForTask.timecode}
									{#if activeTrackForTask.bpm}
										· {activeTrackForTask.bpm} BPM{/if}
								</p>
								{#if activeTrackForTask.contentDid}
									<code class="did-mini">{activeTrackForTask.contentDid}</code>
								{/if}
								<button
									type="button"
									class="link-btn"
									onclick={() => onNavigateStation?.('compiler')}
								>
									Open Cue in Show Compiler ↗
								</button>
							{:else}
								<p class="empty-note">This spread is not bound to an individual video cue.</p>
							{/if}
						</div>
					{:else}
						<div class="rail-card" data-oaei-target="signal-quality-gate">
							<h3>SIGNAL Voice & Citation Gate</h3>
							{#if activeTask?.article?.latestQuality}
								{@const review = activeTask.article.latestQuality}
								<div class="score-row">
									<span class="hub-chip ok">Voice {review.voiceScore}/100</span>
									<span class="hub-chip">Cite {review.citationScore}/100</span>
								</div>
								{#if review.findings.length === 0}
									<p class="empty-note">Zero voice or citation issues found.</p>
								{:else}
									<ul class="source-list">
										{#each review.findings as f, idx (`${f.label}-${idx}`)}
											<li><strong>{f.label}:</strong> {f.detail}</li>
										{/each}
									</ul>
								{/if}
							{:else}
								<p class="empty-note">
									Save or submit this spread to run the SIGNAL voice & citation gate.
								</p>
							{/if}
						</div>
					{/if}
				</aside>
			{/if}
		</div>
	{:else}
		<!-- SCREEN 3: INTERACTIVE 2-PAGE SIGNAL FLIPPER & PUBLISHER -->
		<SignalFlipperReader
			{workspace}
			showTitle={activeShow?.title ?? null}
			{lineup}
			spreadIndex={flipperSpreadIndex}
			{busy}
			{latestPublication}
			onSpreadChange={(idx) => (flipperSpreadIndex = idx)}
			onEditSpread={(taskId) => {
				syncEditorFromTask(taskId);
				selectWorkspaceTab('composer');
			}}
			onApproveSpread={async (taskId) => {
				const t = tasks.find((row) => row.id === taskId);
				if (!t?.article) {
					syncEditorFromTask(taskId);
					selectWorkspaceTab('composer');
					return;
				}
				syncEditorFromTask(taskId);
				await saveActiveArticle('approve');
			}}
			onPublish={() => void publishCurrentIssue()}
			onOpenBundle={(p) => void openPublishedBundle(p)}
			onCopySocialPack={() => void copySocialSnippets()}
		/>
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
		container-type: inline-size;
		container-name: signal-shell;
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
	}
	.show-hub-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-4);
		background: var(--color-surface-sunken);
		border-bottom: 1px solid var(--color-border-subtle);
		flex-wrap: wrap;
	}
	.hub-left,
	.hub-metrics {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}
	.hub-select-wrap {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
	}
	.hub-kicker {
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wider);
		color: var(--color-accent-portfolio);
	}
	.depth-controls select {
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		padding: 0.3rem 0.6rem;
		font-size: var(--text-xs);
		max-width: 320px;
	}
	.hub-chip,
	.metric-pill {
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		padding: 0.22rem 0.6rem;
		border-radius: var(--radius-full);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-secondary);
		font-variant-numeric: tabular-nums;
	}
	.metric-pill {
		cursor: pointer;
	}
	.metric-pill:hover {
		border-color: var(--color-accent-interactive);
		color: var(--color-text-primary);
	}
	.hub-chip.signal {
		background: var(--color-accent-signal-soft);
		color: var(--color-accent-signal);
		border-color: var(--color-accent-signal);
	}
	.hub-chip.ok,
	.metric-pill.ok {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
		border-color: var(--color-status-ok);
	}
	.metric-pill.warn {
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
		border-color: var(--color-status-warn);
	}
	.btn-hub,
	.btn-hub-primary,
	.btn-reconcile,
	.btn-sync-brand,
	.btn-mini {
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		padding: 0.34rem 0.68rem;
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-card);
		color: var(--color-text-primary);
	}
	.btn-hub-primary {
		background: var(--color-accent-interactive);
		border-color: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
	}
	.btn-reconcile {
		background: var(--color-accent-portfolio);
		border-color: var(--color-accent-portfolio);
		color: var(--color-text-on-accent);
	}
	.btn-sync-brand {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok);
		color: var(--color-status-ok);
		padding: 0.25rem 0.55rem;
		font-size: var(--text-2xs);
	}
	.btn-mini {
		padding: 0.22rem 0.48rem;
		font-size: var(--text-2xs);
		border-radius: var(--radius-sm);
	}
	.btn-mini[aria-pressed='true'] {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}
	button:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
	.full-w {
		width: 100%;
	}
	.signal-banner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: 0.45rem var(--space-4);
		font-size: var(--text-xs);
		background: var(--color-surface-card);
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.signal-banner.ok {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}
	.signal-banner.warn {
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}
	.signal-banner.error {
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}
	.banner-x {
		background: none;
		border: 0;
		color: inherit;
		font-size: var(--text-base);
		cursor: pointer;
	}
	.loading-pane {
		margin: auto;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
	}
	.three-pane {
		flex: 1;
		min-height: 0;
		display: grid;
		grid-template-columns: 280px minmax(0, 1fr) 310px;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		overflow: hidden;
	}
	.three-pane.focus-mode {
		grid-template-columns: minmax(0, 1fr);
	}
	@container signal-shell (max-width: 1080px) {
		.three-pane {
			grid-template-columns: 1fr;
			overflow-y: auto;
		}
	}
	.subnav-show-picker {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
	}
	.show-select-inline {
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-strong);
		color: var(--color-text-primary);
		border-radius: var(--radius-md);
		padding: 0.28rem 0.55rem;
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		max-width: 280px;
	}
	.rail-coverage-strip {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
	}
	.promote-hint-row {
		width: 100%;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		padding: 0.45rem 0.65rem;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-status-warn-border);
		background: var(--color-status-warn-soft);
	}
	.left-rail {
		min-height: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		overflow: hidden;
	}
	.right-rail,
	.center-stage {
		min-height: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		overflow-y: auto;
	}
	.left-rail,
	.right-rail {
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		padding: var(--space-3);
	}
	.center-stage {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		padding: var(--space-4);
	}
	.search-box {
		display: flex;
		gap: var(--space-1);
	}
	.search-box input,
	.manual-form input,
	.headline-input,
	.dek-input,
	.prose-textarea {
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		padding: 0.4rem 0.6rem;
		font-size: var(--text-xs);
		font-family: inherit;
	}
	.search-box input {
		flex: 1;
		min-width: 0;
	}
	.rail-head {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
		color: var(--color-text-muted);
	}
	.link-btn {
		background: none;
		border: 0;
		padding: 0;
		color: var(--color-accent-interactive);
		font-size: var(--text-2xs);
		cursor: pointer;
	}
	.filter-row {
		display: flex;
		gap: var(--space-1);
	}
	.tab-chip {
		flex: 1;
		padding: 0.25rem 0.4rem;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-inset);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		text-transform: capitalize;
		cursor: pointer;
	}
	.tab-chip.active {
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		border-color: var(--color-accent-interactive);
		font-weight: var(--weight-semibold);
	}
	.manual-form {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-2);
		background: var(--color-surface-card);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
	}
	.cast-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		flex: 1;
		overflow-y: auto;
	}
	.cast-row,
	.hit-row,
	.spread-seq-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: 0.45rem 0.55rem;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-primary);
		text-align: left;
		cursor: pointer;
	}
	.hit-row {
		flex-direction: column;
		align-items: flex-start;
		gap: 0.15rem;
		font-size: var(--text-2xs);
	}
	.cast-row.active,
	.spread-seq-row.active {
		border-color: var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
	}
	.spread-seq-btn {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: var(--space-2);
		background: none;
		border: 0;
		padding: 0;
		color: inherit;
		text-align: left;
		cursor: pointer;
	}
	.seq-arrows {
		display: flex;
		gap: 0.2rem;
	}
	.cast-num {
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.cast-meta {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.cast-meta strong,
	.cast-meta span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.cast-meta strong {
		font-size: var(--text-xs);
	}
	.cast-meta span {
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
	}
	.cast-dot {
		width: 8px;
		height: 8px;
		border-radius: var(--radius-full);
		background: var(--color-border-strong);
		flex-shrink: 0;
	}
	.cast-dot.ok {
		background: var(--color-status-ok);
	}
	.cast-dot.warn {
		background: var(--color-status-warn);
	}
	.subview-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		flex-wrap: wrap;
		padding-bottom: var(--space-2);
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.subview-tabs,
	.depth-controls,
	.format-bar {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		flex-wrap: wrap;
	}
	.subview-tabs button {
		padding: 0.3rem 0.65rem;
		border-radius: var(--radius-md);
		border: 1px solid transparent;
		background: transparent;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
	}
	.subview-tabs button.active {
		background: var(--color-surface-inset);
		border-color: var(--color-border-strong);
		color: var(--color-text-primary);
	}
	.dossier-head {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		gap: var(--space-3);
		padding-bottom: var(--space-3);
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.dossier-head h2 {
		margin: 0.25rem 0;
		font-size: var(--text-xl);
	}
	.dossier-stats {
		display: flex;
		gap: var(--space-2);
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		font-variant-numeric: tabular-nums;
	}
	.kicker-tag {
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wider);
		color: var(--color-accent-portfolio);
	}
	.prose-body {
		font-size: var(--text-sm);
		line-height: 1.65;
		color: var(--color-text-primary);
	}
	.prose-body :global(a) {
		color: var(--color-accent-interactive);
	}
	.prose-body :global(blockquote) {
		margin: 0.7rem 0;
		padding: 0.45rem 0.8rem;
		border-left: 3px solid var(--color-accent-portfolio);
		background: var(--color-surface-inset);
		color: var(--color-text-secondary);
	}
	.rail-card {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		padding: var(--space-3);
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.rail-card h3 {
		margin: 0;
		font-size: var(--text-xs);
		font-weight: var(--weight-bold);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
		color: var(--color-text-secondary);
	}
	.handle-stack {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.handle-row {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-xs);
	}
	.media-grid {
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: var(--space-1);
	}
	.media-grid img,
	.track-still {
		width: 100%;
		border-radius: var(--radius-sm);
		aspect-ratio: 16 / 9;
		object-fit: cover;
		display: block;
		border: 1px solid var(--color-border-subtle);
	}
	.source-list,
	.adapter-list,
	.frontier-list {
		margin: 0;
		padding: 0;
		list-style: none;
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		font-size: var(--text-xs);
	}
	.source-list li,
	.frontier-list li {
		display: flex;
		align-items: center;
		gap: 0.4rem;
	}
	.source-list a,
	.frontier-list a {
		flex: 1;
		min-width: 0;
		color: var(--color-accent-interactive);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.tier-pill,
	.depth-badge,
	.cat-badge {
		font-size: var(--text-2xs);
		font-family: var(--font-mono);
		padding: 0.1rem 0.35rem;
		border-radius: var(--radius-sm);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		flex-shrink: 0;
	}
	.score-meta {
		margin-left: auto;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		flex-shrink: 0;
	}
	.adapter-list li {
		display: flex;
		flex-direction: column;
		gap: 0.1rem;
		padding-bottom: 0.3rem;
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.ad-dot {
		width: 7px;
		height: 7px;
		border-radius: var(--radius-full);
		display: inline-block;
		margin-right: 0.3rem;
	}
	.ad-dot.ready {
		background: var(--color-status-ok);
	}
	.ad-dot.fallback {
		background: var(--color-accent-interactive);
	}
	.ad-dot.unconfigured {
		background: var(--color-border-strong);
	}
	.frontier-head {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		gap: var(--space-3);
	}
	.frontier-head h3 {
		margin: 0;
		font-size: var(--text-md);
	}
	.angles-tray,
	.rewrite-box {
		padding: var(--space-3);
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-border-strong);
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.angles-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
		gap: var(--space-2);
	}
	.angle-card {
		padding: var(--space-2);
		border-radius: var(--radius-md);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}
	.angle-card h4 {
		margin: 0;
		font-size: var(--text-xs);
	}
	.rewrite-text {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-primary);
		line-height: 1.5;
	}
	.composer-inputs {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.headline-input {
		font-size: var(--text-lg);
		font-weight: var(--weight-bold);
	}
	.dek-input {
		font-style: italic;
	}
	.editor-split {
		flex: 1;
		min-height: 280px;
		display: grid;
		grid-template-columns: 1fr;
		gap: var(--space-3);
	}
	.editor-split.split {
		grid-template-columns: 1fr 1fr;
	}
	.prose-textarea {
		resize: none;
		width: 100%;
		height: 100%;
		min-height: 280px;
		line-height: 1.65;
		font-size: var(--text-sm);
	}
	.live-preview {
		padding: var(--space-4);
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-border-subtle);
		overflow-y: auto;
	}
	.live-preview h3 {
		margin: 0.25rem 0;
		font-size: var(--text-lg);
	}
	.preview-dek {
		margin: 0 0 var(--space-3);
		font-style: italic;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
	}
	.composer-footer {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
		padding-top: var(--space-2);
		border-top: 1px solid var(--color-border-subtle);
	}
	.bar-sep {
		width: 1px;
		height: 16px;
		background: var(--color-border-subtle);
		margin: 0 0.25rem;
	}
	.cite-card {
		padding: var(--space-2);
		border-radius: var(--radius-sm);
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-border-subtle);
		font-size: var(--text-2xs);
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}
	.cite-card p {
		margin: 0;
		color: var(--color-text-secondary);
	}
	.did-mini {
		font-size: var(--text-2xs);
		overflow-wrap: anywhere;
		color: var(--color-text-muted);
	}
	.score-row {
		display: flex;
		gap: var(--space-2);
	}
	.empty-stage {
		margin: auto;
		text-align: center;
		max-width: 420px;
	}
	.muted,
	.empty-note {
		color: var(--color-text-muted);
		font-size: var(--text-xs);
		margin: 0;
	}
	.gap-head-actions {
		display: flex;
		gap: var(--space-2);
		flex-shrink: 0;
	}
	.gap-list {
		list-style: none;
		margin: var(--space-3) 0 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.gap-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-3);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
	}
	.gap-main {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		min-width: 0;
	}
	.gap-title-line {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}
	.gap-samples {
		margin: 0;
		font-size: var(--text-caption);
		color: var(--color-text-secondary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.gap-actions {
		flex-shrink: 0;
	}
</style>
