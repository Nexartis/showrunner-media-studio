// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Canonical SIGNAL 2.0 Editorial & Show-Linked Magazine Production Engine.
// Connects every Show Compiler episode/broadcast directly to a companion SIGNAL
// Magazine Issue, auto-seeds creator spotlights + episode cover story from the
// verified show lineup & Research Monster dossiers, enforces SIGNAL voice &
// citation quality gates, and publishes styled HTML + Markdown + JSON release bundles.

import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { callSignalLlm, type SignalProviderEnv } from './adapters.ts';
import { countWords, getSignalDoc, normalizeSubjectKey, slugify } from './corpus.ts';
import { createOrFindTopic } from './research-engine.ts';
import { DEFAULT_SIGNAL_VOICE_MODEL } from './schema.ts';
import {
	SignalCoreError,
	type DraftVariant,
	type PipelineStage,
	type PublishedIssueRecord,
	type ShowBroadcastInput,
	type ShowBroadcastLink,
	type SignalArticle,
	type SignalDatabase,
	type SignalDraft,
	type SignalEditorialTask,
	type SignalIssueSummary,
	type SignalIssueWorkspace,
	type SignalQualityFinding,
	type SignalQualityReview,
	type SignalVoiceModel
} from './types.ts';

function nowIso(): string {
	return new Date().toISOString();
}

function escapeHtml(text: string): string {
	return String(text || '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

function markdownToSimpleHtml(md: string): string {
	const blocks = String(md || '')
		.trim()
		.split(/\n\s*\n/);
	return blocks
		.map((block) => {
			const trimmed = block.trim();
			if (!trimmed) return '';
			if (trimmed.startsWith('### ')) {
				return `<h3>${inlineMarkdown(trimmed.slice(4))}</h3>`;
			}
			if (trimmed.startsWith('## ')) {
				return `<h2>${inlineMarkdown(trimmed.slice(3))}</h2>`;
			}
			if (trimmed.startsWith('# ')) {
				return `<h1>${inlineMarkdown(trimmed.slice(2))}</h1>`;
			}
			const lines = trimmed.split('\n');
			if (lines.every((l) => /^[-*]\s+/.test(l.trim()))) {
				const items = lines
					.map((l) => `<li>${inlineMarkdown(l.trim().replace(/^[-*]\s+/, ''))}</li>`)
					.join('');
				return `<ul>${items}</ul>`;
			}
			return `<p>${inlineMarkdown(trimmed).replace(/\n/g, '<br />')}</p>`;
		})
		.join('\n');
}

function inlineMarkdown(text: string): string {
	let html = escapeHtml(text);
	html = html.replace(
		/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
		'<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
	);
	html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
	html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');
	return html;
}

function stripMarkdownToPlain(md: string): string {
	return String(md || '')
		.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
		.replace(/^#{1,6}\s+/gm, '')
		.replace(/[*_`>]/g, '')
		.replace(/\s+\n/g, '\n')
		.trim();
}

function occurrences(text: string, phrase: string): number {
	if (!phrase) return 0;
	return text.toLowerCase().split(phrase.toLowerCase()).length - 1;
}

export async function getActiveVoiceModel(db: SignalDatabase): Promise<SignalVoiceModel> {
	const row = await db
		.prepare('SELECT model_json FROM voice_models WHERE active = 1 ORDER BY version DESC LIMIT 1')
		.first<{ model_json: string }>();
	if (!row?.model_json) return DEFAULT_SIGNAL_VOICE_MODEL;
	try {
		return JSON.parse(row.model_json) as SignalVoiceModel;
	} catch {
		return DEFAULT_SIGNAL_VOICE_MODEL;
	}
}

/**
 * Canonical SIGNAL 2.0 Voice & Citation Quality Evaluator.
 * Matches nexartis-research-flipper/src/lib/server/editorial/quality.js.
 */
export function evaluateSignalArticle(
	article: { plainText: string; wordCount: number },
	model: SignalVoiceModel,
	sourceCount = 0
): { voiceScore: number; citationScore: number; findings: SignalQualityFinding[] } {
	const text = String(article.plainText || '').trim();
	const findings: SignalQualityFinding[] = [];
	const banned = Array.isArray(model.vocabulary?.banned) ? model.vocabulary.banned : [];

	for (const phrase of banned) {
		const count = occurrences(text, phrase);
		if (count) {
			findings.push({
				kind: 'voice',
				severity: 'error',
				label: `Remove "${phrase}"`,
				detail: `${count} banned-phrase occurrence${count === 1 ? '' : 's'}`
			});
		}
	}

	const exclamations = (text.match(/!/g) || []).length;
	if (exclamations) {
		findings.push({
			kind: 'voice',
			severity: 'warning',
			label: 'Review exclamation marks',
			detail: `${exclamations} found; SIGNAL shows enthusiasm through attention.`
		});
	}

	const paragraphs = text.split(/\n\s*\n/).filter(Boolean);
	const longParagraphs = paragraphs.filter((p) => p.split(/\s+/).length > 110).length;
	if (longParagraphs) {
		findings.push({
			kind: 'structure',
			severity: 'warning',
			label: 'Create more breathing room',
			detail: `${longParagraphs} paragraph${longParagraphs === 1 ? '' : 's'} exceed 110 words.`
		});
	}

	if (article.wordCount < 120) {
		findings.push({
			kind: 'structure',
			severity: 'info',
			label: 'Confirm intended depth',
			detail: `${article.wordCount} words is concise for a feature article.`
		});
	}

	const citationUrls = (text.match(/https?:\/\/[^\s)]+/g) || []).length;
	const effectiveSources = Math.max(Number(sourceCount), citationUrls);
	if (effectiveSources < 2) {
		findings.push({
			kind: 'evidence',
			severity: 'warning',
			label: 'Strengthen the evidence pack',
			detail: `${effectiveSources} attributable source${effectiveSources === 1 ? '' : 's'} linked; target at least 2.`
		});
	}
	if (!citationUrls && Number(sourceCount) > 0) {
		findings.push({
			kind: 'evidence',
			severity: 'info',
			label: 'Verify publication citations',
			detail: 'Research sources exist, but no URLs appear directly in the article text.'
		});
	}

	const voicePenalty = findings
		.filter((f) => f.kind !== 'evidence')
		.reduce(
			(sum, f) => sum + (f.severity === 'error' ? 18 : f.severity === 'warning' ? 8 : 3),
			0
		);
	const citationScore = Math.min(
		100,
		Math.round((Math.min(effectiveSources, 4) / 4) * 80 + Math.min(citationUrls, 2) * 10)
	);

	return {
		voiceScore: Math.max(0, 100 - voicePenalty),
		citationScore,
		findings
	};
}

async function recordPipelineEvent(
	db: SignalDatabase,
	event: {
		taskId: string;
		draftId?: string | null;
		articleId?: string | null;
		eventType: string;
		actor: string;
		fromStage?: string | null;
		toStage?: string | null;
		details?: Record<string, unknown>;
	}
): Promise<void> {
	await db
		.prepare(
			`INSERT INTO pipeline_events (
				task_id, draft_id, article_id, event_type, actor, from_stage, to_stage, details, created_at
			 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
		)
		.bind(
			event.taskId,
			event.draftId ?? null,
			event.articleId ?? null,
			event.eventType,
			event.actor,
			event.fromStage ?? null,
			event.toStage ?? null,
			JSON.stringify(event.details ?? {}),
			nowIso()
		)
		.run();
}

export async function listIssues(db: SignalDatabase): Promise<SignalIssueSummary[]> {
	const { results: issues } = await db
		.prepare('SELECT * FROM issue_workspaces ORDER BY issue_number DESC')
		.all<{
			issue_number: number;
			title: string;
			mission: string;
			status: SignalIssueSummary['status'];
			published_at: string | null;
			created_at: string;
			updated_at: string;
		}>();

	const summaries: SignalIssueSummary[] = [];
	for (const row of issues ?? []) {
		const counts = await db
			.prepare(
				`SELECT
					COUNT(*) AS topic_count,
					SUM(CASE WHEN stage = 'approved' THEN 1 ELSE 0 END) AS approved_topics,
					SUM(CASE WHEN stage = 'published' THEN 1 ELSE 0 END) AS published_topics,
					SUM(CASE WHEN stage IN ('research', 'analysis', 'drafting', 'review') THEN 1 ELSE 0 END) AS open_topics
				 FROM pipeline_tasks WHERE issue_number = ?`
			)
			.bind(row.issue_number)
			.first<{
				topic_count: number;
				approved_topics: number | null;
				published_topics: number | null;
				open_topics: number | null;
			}>();

		const linkRow = await db
			.prepare('SELECT * FROM show_broadcast_links WHERE issue_number = ? LIMIT 1')
			.bind(row.issue_number)
			.first<{
				comp_id: string;
				issue_number: number;
				show_title: string;
				broadcast_date: string;
				showrunner_name: string;
				track_count: number;
				synced_at: string;
				published_bundle_path: string | null;
			}>();

		const linkedShow: ShowBroadcastLink | null = linkRow
			? {
					compId: linkRow.comp_id,
					issueNumber: Number(linkRow.issue_number),
					showTitle: linkRow.show_title,
					broadcastDate: linkRow.broadcast_date,
					showrunnerName: linkRow.showrunner_name,
					trackCount: Number(linkRow.track_count ?? 0),
					syncedAt: linkRow.synced_at,
					publishedBundlePath: linkRow.published_bundle_path
				}
			: null;

		summaries.push({
			issueNumber: Number(row.issue_number),
			label: String(row.issue_number).padStart(3, '0'),
			title: row.title,
			mission: row.mission,
			status: row.status,
			publishedAt: row.published_at,
			topicCount: Number(counts?.topic_count ?? 0),
			approvedTopics: Number(counts?.approved_topics ?? 0),
			publishedTopics: Number(counts?.published_topics ?? 0),
			openTopics: Number(counts?.open_topics ?? 0),
			linkedShow,
			createdAt: row.created_at,
			updatedAt: row.updated_at
		});
	}
	return summaries;
}

export async function createIssue(
	db: SignalDatabase,
	input: { title: string; mission?: string; issueNumber?: number }
): Promise<SignalIssueSummary> {
	const title = String(input.title || '').trim();
	if (!title) {
		throw new SignalCoreError(400, 'issue_title_required', 'Issue title is required.');
	}
	let issueNumber = Number(input.issueNumber ?? 0);
	if (!Number.isInteger(issueNumber) || issueNumber < 1) {
		const maxRow = await db
			.prepare('SELECT COALESCE(MAX(issue_number), 0) AS max_num FROM issue_workspaces')
			.first<{ max_num: number }>();
		issueNumber = Number(maxRow?.max_num ?? 0) + 1;
	}
	const now = nowIso();
	await db
		.prepare(
			`INSERT INTO issue_workspaces (issue_number, title, mission, status, created_at, updated_at)
			 VALUES (?, ?, ?, 'active', ?, ?)
			 ON CONFLICT(issue_number) DO UPDATE SET
			   title = excluded.title,
			   mission = CASE WHEN excluded.mission != '' THEN excluded.mission ELSE issue_workspaces.mission END,
			   updated_at = excluded.updated_at`
		)
		.bind(issueNumber, title, String(input.mission || '').trim(), now, now)
		.run();

	const all = await listIssues(db);
	return all.find((i) => i.issueNumber === issueNumber)!;
}

export async function getArticleDetail(
	db: SignalDatabase,
	articleId: string
): Promise<SignalArticle | null> {
	const row = await db
		.prepare('SELECT * FROM articles WHERE id = ?')
		.bind(articleId)
		.first<{
			id: string;
			task_id: string;
			title: string;
			dek: string;
			body: string;
			plain_text: string;
			status: SignalArticle['status'];
			revision: number;
			word_count: number;
			created_at: string;
			updated_at: string;
			approved_at: string | null;
			published_at: string | null;
		}>();
	if (!row) return null;

	const qRow = await db
		.prepare(
			`SELECT * FROM article_quality_reviews
			 WHERE article_id = ?
			 ORDER BY article_revision DESC, created_at DESC LIMIT 1`
		)
		.bind(row.id)
		.first<{
			id: number;
			article_id: string;
			article_revision: number;
			voice_score: number;
			citation_score: number;
			findings_json: string;
			actor: string;
			created_at: string;
		}>();

	const latestQuality: SignalQualityReview | null = qRow
		? {
				id: qRow.id,
				articleId: qRow.article_id,
				articleRevision: Number(qRow.article_revision),
				voiceScore: Number(qRow.voice_score),
				citationScore: Number(qRow.citation_score),
				findings: JSON.parse(qRow.findings_json || '[]') as SignalQualityFinding[],
				actor: qRow.actor,
				createdAt: qRow.created_at
			}
		: null;

	return {
		id: row.id,
		taskId: row.task_id,
		title: row.title,
		dek: row.dek,
		body: row.body,
		plainText: row.plain_text,
		status: row.status,
		revision: Number(row.revision ?? 1),
		wordCount: Number(row.word_count ?? 0),
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		approvedAt: row.approved_at,
		publishedAt: row.published_at,
		latestQuality
	};
}

async function listDraftsForTask(db: SignalDatabase, taskId: string): Promise<SignalDraft[]> {
	const { results } = await db
		.prepare('SELECT * FROM drafts WHERE task_id = ? ORDER BY version DESC, variant ASC')
		.bind(taskId)
		.all<{
			id: string;
			task_id: string;
			variant: DraftVariant;
			angle: string;
			title: string;
			dek: string;
			body: string;
			status: SignalDraft['status'];
			version: number;
			generated_at: string;
			selected_at: string | null;
			approved_at: string | null;
		}>();

	return (results ?? []).map((r) => ({
		id: r.id,
		taskId: r.task_id,
		variant: r.variant,
		angle: r.angle,
		title: r.title,
		dek: r.dek,
		body: r.body,
		status: r.status,
		version: Number(r.version ?? 1),
		generatedAt: r.generated_at,
		selectedAt: r.selected_at,
		approvedAt: r.approved_at
	}));
}

export async function getIssueWorkspace(
	db: SignalDatabase,
	issueNumber: number
): Promise<SignalIssueWorkspace | null> {
	const issues = await listIssues(db);
	const issue = issues.find((i) => i.issueNumber === issueNumber);
	if (!issue) return null;

	const { results: taskRows } = await db
		.prepare(
			`SELECT t.*,
				COALESCE(rd.research_status, 'unverified') AS research_status,
				(SELECT COUNT(*) FROM drafts d WHERE d.task_id = t.id) AS draft_count,
				(SELECT COUNT(*) FROM research_claims c WHERE c.doc_slug = t.source_doc_slug) AS claim_count,
				(SELECT COUNT(DISTINCT cs.source_id)
					FROM research_claims c
					JOIN research_claim_sources cs ON cs.claim_id = c.id
					WHERE c.doc_slug = t.source_doc_slug) AS source_count
			 FROM pipeline_tasks t
			 LEFT JOIN research_documents rd ON rd.doc_slug = t.source_doc_slug
			 WHERE t.issue_number = ?
			 ORDER BY t.sort_order ASC, t.created_at ASC`
		)
		.bind(issueNumber)
		.all<{
			id: string;
			issue_number: number;
			topic_slug: string;
			title: string;
			subject: string;
			featured_work: string;
			topic_kind: 'new-creator' | 'premiere';
			editorial_section: string;
			core_rank: number | null;
			stage: PipelineStage;
			source_doc_slug: string | null;
			selected_draft_id: string | null;
			current_article_id: string | null;
			sort_order: number;
			claim_count: number;
			source_count: number;
			draft_count: number;
			research_status: string;
			created_at: string;
			updated_at: string;
		}>();

	const tasks: SignalEditorialTask[] = [];
	for (const r of taskRows ?? []) {
		const drafts = await listDraftsForTask(db, r.id);
		const article = r.current_article_id ? await getArticleDetail(db, r.current_article_id) : null;
		const doc = r.source_doc_slug ? await getSignalDoc(db, r.source_doc_slug) : null;
		tasks.push({
			id: r.id,
			issueNumber: Number(r.issue_number),
			topicSlug: r.topic_slug,
			title: r.title,
			subject: r.subject,
			featuredWork: r.featured_work,
			topicKind: r.topic_kind,
			editorialSection: r.editorial_section,
			coreRank: r.core_rank !== null ? Number(r.core_rank) : null,
			stage: r.stage,
			sourceDocSlug: r.source_doc_slug,
			selectedDraftId: r.selected_draft_id,
			currentArticleId: r.current_article_id,
			sortOrder: Number(r.sort_order ?? 0),
			claimCount: Number(r.claim_count ?? 0),
			sourceCount: Number(r.source_count ?? 0),
			draftCount: Number(r.draft_count ?? 0),
			researchStatus: r.research_status,
			createdAt: r.created_at,
			updatedAt: r.updated_at,
			drafts,
			article,
			doc
		});
	}

	const { results: pubRows } = await db
		.prepare('SELECT * FROM issue_publications WHERE issue_number = ? ORDER BY id DESC')
		.bind(issueNumber)
		.all<{
			issue_number: number;
			comp_id: string | null;
			title: string;
			bundle_dir: string;
			html_path: string;
			markdown_path: string;
			manifest_path: string;
			article_count: number;
			actor: string;
			published_at: string;
		}>();

	const publications: PublishedIssueRecord[] = (pubRows ?? []).map((p) => ({
		issueNumber: Number(p.issue_number),
		label: String(p.issue_number).padStart(3, '0'),
		title: p.title,
		publishedAt: p.published_at,
		actor: p.actor,
		bundleDir: p.bundle_dir,
		htmlPath: p.html_path,
		markdownPath: p.markdown_path,
		manifestPath: p.manifest_path,
		articleCount: Number(p.article_count ?? 0),
		compId: p.comp_id
	}));

	return { issue, tasks, publications };
}

/**
 * Link a Show Compiler episode / broadcast directly to a SIGNAL Magazine Issue.
 * Creates or updates the issue, seeds the Episode Cover Story + Creator Spotlight
 * editorial tasks, and ensures every featured creator has a Research Monster topic.
 */
export async function syncShowToIssue(
	db: SignalDatabase,
	input: ShowBroadcastInput
): Promise<{ workspace: SignalIssueWorkspace; topicsCreated: number; tasksCreated: number }> {
	const compId = String(input.compId || '').trim();
	if (!compId) {
		throw new SignalCoreError(400, 'comp_id_required', 'Show compilation id is required.');
	}
	const showTitle = String(input.showTitle || compId).trim();
	const broadcastDate = String(input.broadcastDate || new Date().toISOString().slice(0, 10)).trim();
	const showrunnerName = String(input.showrunnerName || 'Showrunner').trim();
	const actor = input.actor || 'showrunner-operator';
	const now = nowIso();

	// 1. Find existing linked issue or mint the next issue number
	const existingLink = await db
		.prepare('SELECT * FROM show_broadcast_links WHERE comp_id = ?')
		.bind(compId)
		.first<{ issue_number: number }>();

	let issueNumber: number;
	if (existingLink?.issue_number) {
		issueNumber = Number(existingLink.issue_number);
		await db
			.prepare('UPDATE issue_workspaces SET title = ?, updated_at = ? WHERE issue_number = ?')
			.bind(`SIGNAL · ${showTitle}`, now, issueNumber)
			.run();
	} else {
		const created = await createIssue(db, {
			title: `SIGNAL · ${showTitle}`,
			mission: `Companion SIGNAL magazine edition for broadcast "${showTitle}" (${broadcastDate}) on ${showrunnerName}.`
		});
		issueNumber = created.issueNumber;
	}

	await db
		.prepare(
			`INSERT INTO show_broadcast_links (
				comp_id, issue_number, show_title, broadcast_date, showrunner_name, track_count, lineup_json, synced_at
			 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(comp_id) DO UPDATE SET
			   show_title = excluded.show_title,
			   broadcast_date = excluded.broadcast_date,
			   showrunner_name = excluded.showrunner_name,
			   track_count = excluded.track_count,
			   lineup_json = excluded.lineup_json,
			   synced_at = excluded.synced_at`
		)
		.bind(
			compId,
			issueNumber,
			showTitle,
			broadcastDate,
			showrunnerName,
			input.tracks.length,
			JSON.stringify(input.tracks),
			now
		)
		.run();

	let topicsCreated = 0;
	let tasksCreated = 0;

	// 2. Ensure Episode Cover / Broadcast Overview article exists
	const coverSlug = `issue-${issueNumber}-broadcast-${slugify(compId)}`;
	const existingCover = await db
		.prepare('SELECT id FROM pipeline_tasks WHERE topic_slug = ?')
		.bind(coverSlug)
		.first<{ id: string }>();

	if (!existingCover) {
		const taskId = `tsk_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
		await db
			.prepare(
				`INSERT INTO pipeline_tasks (
					id, issue_number, topic_slug, title, subject, featured_work, topic_kind, stage,
					editorial_section, core_rank, sort_order, created_at, updated_at
				 ) VALUES (?, ?, ?, ?, ?, ?, 'premiere', 'research', 'Broadcast Cover', 1, 0, ?, ?)`
			)
			.bind(
				taskId,
				issueNumber,
				coverSlug,
				`${showTitle} — Broadcast Lineup & Curatorial Notes`,
				showTitle,
				`${input.tracks.length} Featured Works (${broadcastDate})`,
				now,
				now
			)
			.run();
		await recordPipelineEvent(db, {
			taskId,
			eventType: 'task.seeded',
			actor,
			toStage: 'research',
			details: { compId, section: 'Broadcast Cover' }
		});
		tasksCreated += 1;
	}

	// 3. Ensure each unique artist / featured track in the show lineup has:
	//    (a) a Research Monster topic (deduplicated)
	//    (b) a companion Creator Spotlight / Premiere editorial task linked to its dossier
	const seenArtists = new Set<string>();
	let sortOrder = 1;
	for (const track of input.tracks) {
		const artist = String(track.artist || '').trim();
		if (!artist || artist.toLowerCase() === 'bumper' || artist.toLowerCase() === 'aimvs') continue;
		const key = normalizeSubjectKey(artist);
		if (!key || seenArtists.has(key)) continue;
		seenArtists.add(key);

		const seedUrls = input.showrunnerBaseUrl ? [input.showrunnerBaseUrl] : [];
		const seedHandles = track.handle ? [track.handle] : [];
		const { topic, created } = await createOrFindTopic(db, {
			subject: artist,
			topicKind: track.isPremiere ? 'premiere' : 'new-creator',
			featuredWork: track.title,
			seedHandles,
			seedUrls,
			notes: `Featured in broadcast "${showTitle}" (${broadcastDate}) — Track #${track.position + 1}: "${track.title}"${track.handle ? ` (${track.handle})` : ''}.`
		});
		if (created) topicsCreated += 1;

		const taskSlug = `issue-${issueNumber}-${slugify(artist)}`;
		const existingTask = await db
			.prepare('SELECT id, source_doc_slug FROM pipeline_tasks WHERE topic_slug = ?')
			.bind(taskSlug)
			.first<{ id: string; source_doc_slug: string | null }>();

		if (!existingTask) {
			const taskId = `tsk_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
			await db
				.prepare(
					`INSERT INTO pipeline_tasks (
						id, issue_number, topic_slug, title, subject, featured_work, topic_kind, stage,
						source_doc_slug, editorial_section, core_rank, sort_order, created_at, updated_at
					 ) VALUES (?, ?, ?, ?, ?, ?, ?, 'research', ?, ?, ?, ?, ?, ?)`
				)
				.bind(
					taskId,
					issueNumber,
					taskSlug,
					`${artist}: "${track.title}"`,
					artist,
					track.title,
					track.isPremiere ? 'premiere' : 'new-creator',
					topic.sourceDocSlug,
					track.isPremiere ? 'World Premiere' : 'Creator Spotlight',
					sortOrder <= 3 ? sortOrder + 1 : null,
					sortOrder,
					now,
					now
				)
				.run();
			await recordPipelineEvent(db, {
				taskId,
				eventType: 'task.seeded',
				actor,
				toStage: 'research',
				details: { compId, contentDid: track.contentDid ?? null, topicId: topic.id }
			});
			tasksCreated += 1;
		} else if (!existingTask.source_doc_slug && topic.sourceDocSlug) {
			await db
				.prepare('UPDATE pipeline_tasks SET source_doc_slug = ?, updated_at = ? WHERE id = ?')
				.bind(topic.sourceDocSlug, now, existingTask.id)
				.run();
		}
		sortOrder += 1;
	}

	const workspace = await getIssueWorkspace(db, issueNumber);
	return { workspace: workspace!, topicsCreated, tasksCreated };
}

export async function generateDraftsForTask(
	db: SignalDatabase,
	taskId: string,
	actor = 'signal-editorial'
): Promise<SignalDraft[]> {
	const task = await db
		.prepare('SELECT * FROM pipeline_tasks WHERE id = ?')
		.bind(taskId)
		.first<{
			id: string;
			issue_number: number;
			title: string;
			subject: string;
			featured_work: string;
			editorial_section: string;
			stage: PipelineStage;
			source_doc_slug: string | null;
		}>();
	if (!task) {
		throw new SignalCoreError(404, 'task_not_found', `Editorial task ${taskId} not found.`);
	}

	const doc = task.source_doc_slug ? await getSignalDoc(db, task.source_doc_slug) : null;
	const linkRow = await db
		.prepare('SELECT * FROM show_broadcast_links WHERE issue_number = ? LIMIT 1')
		.bind(task.issue_number)
		.first<{
			show_title: string;
			broadcast_date: string;
			showrunner_name: string;
			lineup_json: string;
		}>();

	const { results: srcRows } = task.source_doc_slug
		? await db
				.prepare(
					`SELECT DISTINCT s.label, s.url FROM research_claims c
					 JOIN research_claim_sources cs ON cs.claim_id = c.id
					 JOIN research_sources s ON s.id = cs.source_id
					 WHERE c.doc_slug = ?
					 LIMIT 6`
				)
				.bind(task.source_doc_slug)
				.all<{ label: string; url: string }>()
		: { results: [] };

	const sources = srcRows ?? [];
	const sourceMd = sources.length
		? `\n\n### Sources & Verification\n\n${sources.map((s) => `- [${s.label || s.url}](${s.url})`).join('\n')}`
		: '\n\n### Sources & Verification\n\n- Showrunner broadcast submission record (verified on intake)';

	const showContext = linkRow
		? `Featured in **${linkRow.show_title}** (${linkRow.broadcast_date}) on ${linkRow.showrunner_name}.`
		: `Prepared for SIGNAL Magazine Issue ${String(task.issue_number).padStart(3, '0')}.`;

	const isCover = task.editorial_section === 'Broadcast Cover';
	let lineupList = '';
	if (isCover && linkRow?.lineup_json) {
		try {
			const tracks = JSON.parse(linkRow.lineup_json) as Array<{
				title: string;
				artist: string;
				handle?: string;
			}>;
			lineupList = tracks
				.map(
					(t, i) =>
						`${i + 1}. **${t.title}** — ${t.artist}${t.handle ? ` (${t.handle})` : ''}`
				)
				.join('\n');
		} catch {
			lineupList = '';
		}
	}

	const dossierFacts = doc?.body
		? doc.body
				.split('\n')
				.filter((l) => l.startsWith('- ') && !l.includes('Updated:'))
				.slice(0, 6)
				.join('\n')
		: '';

	const maxVerRow = await db
		.prepare('SELECT COALESCE(MAX(version), 0) AS max_ver FROM drafts WHERE task_id = ?')
		.bind(taskId)
		.first<{ max_ver: number }>();
	const nextVersion = Number(maxVerRow?.max_ver ?? 0) + 1;
	const now = nowIso();

	const variants: Array<{ variant: DraftVariant; angle: string; title: string; dek: string; body: string }> =
		isCover
			? [
					{
						variant: 'work-first',
						angle: 'Broadcast program guide and editorial overview',
						title: `${task.subject}: Inside This Week's Broadcast Lineup`,
						dek: `${showContext} A curated guide to the independent AI music video creators on air.`,
						body: [
							`${showContext}`,
							'',
							`This edition brings together independent audiovisual artists working across generative cinema, synthetic vocal production, and experimental pacing. Every piece in the running order cleared curator technical QC, attribution verification, and broadcast finishing before entering the show master.`,
							'',
							lineupList ? `## Broadcast Running Order\n\n${lineupList}` : '',
							'',
							`## Editorial Focus`,
							'',
							`Across this lineup, creators are moving past short visual loops toward sustained narrative tension, deliberate rhythm edits, and clear artistic identity. Use the creator spotlights in this issue to inspect each artist's verified attribution, tools, and visual craft.${sourceMd}`
						]
							.filter(Boolean)
							.join('\n')
					},
					{
						variant: 'creator-first',
						angle: 'Artist-centered community editorial',
						title: `The Creators Behind ${task.subject}`,
						dek: `How independent directors and musicians shaped this broadcast edition.`,
						body: [
							`${showContext}`,
							'',
							`Behind every broadcast frame is an independent creator balancing music direction, visual coherence, and audience attribution. This companion issue documents the artists featured in ${task.subject} with verified social handles and source-grounded dossiers.`,
							'',
							lineupList ? `## Featured Roster\n\n${lineupList}` : '',
							sourceMd
						]
							.filter(Boolean)
							.join('\n')
					},
					{
						variant: 'digest',
						angle: 'Concise show notes & social companion',
						title: `${task.subject} — Show Notes & Credits`,
						dek: `Quick-reference credits, handles, and broadcast notes for Issue ${String(task.issue_number).padStart(3, '0')}.`,
						body: [
							`${showContext}`,
							'',
							lineupList ? `## Tracklist & Attribution\n\n${lineupList}` : '',
							sourceMd
						]
							.filter(Boolean)
							.join('\n')
					}
				]
			: [
					{
						variant: 'creator-first',
						angle: 'Creator profile anchored in verified attribution & craft',
						title: `${task.subject} Brings "${task.featured_work}" to the Broadcast Stage`,
						dek: `${showContext} Inside the artist's visual language, verified attribution, and production craft.`,
						body: [
							`${showContext}`,
							'',
							`In "${task.featured_work}", **${task.subject}** pairs rhythmic editing with cohesive visual worldbuilding designed to hold up on full-frame broadcast monitors. Rather than leaning on novelty effects, the piece prioritizes pacing, tonal continuity, and unmistakable creator authorship.`,
							'',
							dossierFacts ? `## Verified Dossier Notes\n\n${dossierFacts}` : '',
							'',
							`## Why It Made the Lineup`,
							'',
							`During curator review, "${task.featured_work}" stood out for its balance of musical structure and visual restraint. Viewers can follow ${task.subject} directly through the verified attribution shown in the broadcast lower-third credits.${sourceMd}`
						]
							.filter(Boolean)
							.join('\n')
					},
					{
						variant: 'work-first',
						angle: 'Close reading of the featured music video',
						title: `Inside "${task.featured_work}" by ${task.subject}`,
						dek: `How pacing, frame composition, and sound design come together in this broadcast selection.`,
						body: [
							`"${task.featured_work}" opens with an immediate visual thesis and maintains discipline from the first attribution cue through the closing fade. ${showContext}`,
							'',
							`For **${task.subject}**, the piece serves as both a standalone music video and a clear statement of visual identity within the independent AI cinema community.`,
							'',
							dossierFacts ? `## Research & Attribution Context\n\n${dossierFacts}` : '',
							sourceMd
						]
							.filter(Boolean)
							.join('\n')
					},
					{
						variant: 'digest',
						angle: 'Short spotlight card for magazine sidebar & social',
						title: `Spotlight: ${task.subject} — "${task.featured_work}"`,
						dek: `Broadcast spotlight and verified credits for ${task.subject}.`,
						body: [
							`**${task.subject}** joins the lineup with **"${task.featured_work}"**. ${showContext}`,
							'',
							dossierFacts || `Verified during curator review and prepared for SIGNAL Issue ${String(task.issue_number).padStart(3, '0')}.`,
							sourceMd
						].join('\n')
					}
				];

	for (const v of variants) {
		await db
			.prepare(
				`INSERT INTO drafts (id, task_id, variant, angle, title, dek, body, status, version, generated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?)`
			)
			.bind(
				`drf_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
				taskId,
				v.variant,
				v.angle,
				v.title,
				v.dek,
				v.body,
				nextVersion,
				now
			)
			.run();
	}

	const nextStage: PipelineStage =
		task.stage === 'research' || task.stage === 'analysis' ? 'drafting' : task.stage;
	await db
		.prepare('UPDATE pipeline_tasks SET stage = ?, updated_at = ? WHERE id = ?')
		.bind(nextStage, now, taskId)
		.run();

	await recordPipelineEvent(db, {
		taskId,
		eventType: 'drafts.generated',
		actor,
		fromStage: task.stage,
		toStage: nextStage,
		details: { version: nextVersion, variants: variants.map((v) => v.variant) }
	});

	return listDraftsForTask(db, taskId);
}

export async function selectDraft(
	db: SignalDatabase,
	draftId: string,
	actor = 'dashboard-operator'
): Promise<SignalArticle> {
	const draft = await db
		.prepare('SELECT * FROM drafts WHERE id = ?')
		.bind(draftId)
		.first<{
			id: string;
			task_id: string;
			title: string;
			dek: string;
			body: string;
		}>();
	if (!draft) {
		throw new SignalCoreError(404, 'draft_not_found', `Draft ${draftId} not found.`);
	}
	const now = nowIso();
	await db
		.prepare("UPDATE drafts SET status = 'superseded' WHERE task_id = ? AND id != ?")
		.bind(draft.task_id, draftId)
		.run();
	await db
		.prepare("UPDATE drafts SET status = 'selected', selected_at = ? WHERE id = ?")
		.bind(now, draftId)
		.run();

	const existing = await db
		.prepare('SELECT id, revision FROM articles WHERE task_id = ?')
		.bind(draft.task_id)
		.first<{ id: string; revision: number }>();

	const plain = stripMarkdownToPlain(draft.body);
	const wc = countWords(plain);
	let articleId: string;
	let revision: number;

	if (existing) {
		articleId = existing.id;
		revision = Number(existing.revision ?? 1) + 1;
		await db
			.prepare(
				`UPDATE articles
				 SET title = ?, dek = ?, body = ?, plain_text = ?, status = 'draft',
				     revision = ?, word_count = ?, updated_at = ?
				 WHERE id = ?`
			)
			.bind(draft.title, draft.dek, draft.body, plain, revision, wc, now, articleId)
			.run();
	} else {
		articleId = `art_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
		revision = 1;
		await db
			.prepare(
				`INSERT INTO articles (
					id, task_id, title, dek, body, plain_text, status, revision, word_count, created_at, updated_at
				 ) VALUES (?, ?, ?, ?, ?, ?, 'draft', 1, ?, ?, ?)`
			)
			.bind(articleId, draft.task_id, draft.title, draft.dek, draft.body, plain, wc, now, now)
			.run();
	}

	await db
		.prepare(
			`INSERT INTO article_revisions (article_id, revision, title, dek, body, actor, note, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, 'Selected draft', ?)`
		)
		.bind(articleId, revision, draft.title, draft.dek, draft.body, actor, now)
		.run();

	await db
		.prepare(
			`UPDATE pipeline_tasks
			 SET selected_draft_id = ?, current_article_id = ?, stage = 'drafting', updated_at = ?
			 WHERE id = ?`
		)
		.bind(draftId, articleId, now, draft.task_id)
		.run();

	await recordPipelineEvent(db, {
		taskId: draft.task_id,
		draftId,
		articleId,
		eventType: 'draft.selected',
		actor,
		toStage: 'drafting'
	});

	return (await getArticleDetail(db, articleId))!;
}

export async function saveArticleRevision(
	db: SignalDatabase,
	articleId: string,
	patch: { title?: string; dek?: string; body?: string; actor?: string; note?: string }
): Promise<SignalArticle> {
	const existing = await getArticleDetail(db, articleId);
	if (!existing) {
		throw new SignalCoreError(404, 'article_not_found', `Article ${articleId} not found.`);
	}
	const title = patch.title !== undefined ? patch.title.trim() : existing.title;
	const dek = patch.dek !== undefined ? patch.dek.trim() : existing.dek;
	const body = patch.body !== undefined ? patch.body : existing.body;
	const plain = stripMarkdownToPlain(body);
	const wc = countWords(plain);
	const nextRev = existing.revision + 1;
	const now = nowIso();
	const actor = patch.actor || 'dashboard-operator';

	await db
		.prepare(
			`UPDATE articles
			 SET title = ?, dek = ?, body = ?, plain_text = ?, revision = ?, word_count = ?, updated_at = ?
			 WHERE id = ?`
		)
		.bind(title, dek, body, plain, nextRev, wc, now, articleId)
		.run();

	await db
		.prepare(
			`INSERT INTO article_revisions (article_id, revision, title, dek, body, actor, note, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
		)
		.bind(articleId, nextRev, title, dek, body, actor, patch.note || 'Operator edit', now)
		.run();

	return (await getArticleDetail(db, articleId))!;
}

export async function reviewArticleQuality(
	db: SignalDatabase,
	articleId: string,
	actor = 'dashboard-operator'
): Promise<SignalQualityReview> {
	const article = await getArticleDetail(db, articleId);
	if (!article) {
		throw new SignalCoreError(404, 'article_not_found', `Article ${articleId} not found.`);
	}
	const model = await getActiveVoiceModel(db);
	const coverage = await db
		.prepare(
			`SELECT COUNT(DISTINCT cs.source_id) AS source_count
			 FROM pipeline_tasks t
			 LEFT JOIN research_claims c ON c.doc_slug = t.source_doc_slug
			 LEFT JOIN research_claim_sources cs ON cs.claim_id = c.id
			 WHERE t.id = ?`
		)
		.bind(article.taskId)
		.first<{ source_count: number }>();

	const result = evaluateSignalArticle(article, model, Number(coverage?.source_count ?? 0));
	const now = nowIso();
	const inserted = await db
		.prepare(
			`INSERT INTO article_quality_reviews (
				article_id, article_revision, voice_score, citation_score, findings_json, actor, created_at
			 ) VALUES (?, ?, ?, ?, ?, ?, ?)`
		)
		.bind(
			article.id,
			article.revision,
			result.voiceScore,
			result.citationScore,
			JSON.stringify(result.findings),
			actor,
			now
		)
		.run();

	return {
		id: inserted.meta.last_row_id,
		articleId: article.id,
		articleRevision: article.revision,
		...result,
		actor,
		createdAt: now
	};
}

export async function submitArticleForReview(
	db: SignalDatabase,
	articleId: string,
	actor = 'dashboard-operator'
): Promise<SignalArticle> {
	const article = await getArticleDetail(db, articleId);
	if (!article) {
		throw new SignalCoreError(404, 'article_not_found', `Article ${articleId} not found.`);
	}
	await reviewArticleQuality(db, articleId, actor);
	const now = nowIso();
	await db
		.prepare("UPDATE articles SET status = 'review', updated_at = ? WHERE id = ?")
		.bind(now, articleId)
		.run();
	await db
		.prepare("UPDATE pipeline_tasks SET stage = 'review', updated_at = ? WHERE id = ?")
		.bind(now, article.taskId)
		.run();
	await recordPipelineEvent(db, {
		taskId: article.taskId,
		articleId,
		eventType: 'article.submitted',
		actor,
		fromStage: 'drafting',
		toStage: 'review'
	});
	return (await getArticleDetail(db, articleId))!;
}

export async function approveArticle(
	db: SignalDatabase,
	articleId: string,
	actor = 'dashboard-operator'
): Promise<SignalArticle> {
	const article = await getArticleDetail(db, articleId);
	if (!article) {
		throw new SignalCoreError(404, 'article_not_found', `Article ${articleId} not found.`);
	}
	const quality = await reviewArticleQuality(db, articleId, actor);
	const voiceErrors = quality.findings.filter((f) => f.kind === 'voice' && f.severity === 'error');
	if (voiceErrors.length > 0) {
		throw new SignalCoreError(
			422,
			'voice_gate_refused',
			`Resolve voice findings before approving: ${voiceErrors.map((f) => f.label).join(', ')}`,
			{ findings: voiceErrors }
		);
	}
	const now = nowIso();
	await db
		.prepare("UPDATE articles SET status = 'approved', approved_at = ?, updated_at = ? WHERE id = ?")
		.bind(now, now, articleId)
		.run();
	await db
		.prepare("UPDATE pipeline_tasks SET stage = 'approved', updated_at = ? WHERE id = ?")
		.bind(now, article.taskId)
		.run();
	await recordPipelineEvent(db, {
		taskId: article.taskId,
		articleId,
		eventType: 'article.approved',
		actor,
		toStage: 'approved'
	});
	return (await getArticleDetail(db, articleId))!;
}

export async function reopenArticle(
	db: SignalDatabase,
	articleId: string,
	actor = 'dashboard-operator'
): Promise<SignalArticle> {
	const article = await getArticleDetail(db, articleId);
	if (!article) {
		throw new SignalCoreError(404, 'article_not_found', `Article ${articleId} not found.`);
	}
	const now = nowIso();
	await db
		.prepare("UPDATE articles SET status = 'draft', approved_at = NULL, updated_at = ? WHERE id = ?")
		.bind(now, articleId)
		.run();
	await db
		.prepare("UPDATE pipeline_tasks SET stage = 'drafting', updated_at = ? WHERE id = ?")
		.bind(now, article.taskId)
		.run();
	await recordPipelineEvent(db, {
		taskId: article.taskId,
		articleId,
		eventType: 'article.reopened',
		actor,
		toStage: 'drafting'
	});
	return (await getArticleDetail(db, articleId))!;
}

/**
 * Publish a SIGNAL Magazine Issue and export a complete release bundle:
 * - magazine.html (print-ready styled edition)
 * - issue.md (portable markdown edition)
 * - manifest.json (structured metadata + show lineup + OCME/contentDid provenance + social snippets)
 */
export async function publishIssue(
	db: SignalDatabase,
	issueNumber: number,
	opts: { workspaceRoot: string; actor?: string }
): Promise<PublishedIssueRecord> {
	const workspace = await getIssueWorkspace(db, issueNumber);
	if (!workspace) {
		throw new SignalCoreError(404, 'issue_not_found', `SIGNAL issue ${issueNumber} not found.`);
	}
	const publishable = workspace.tasks.filter(
		(t) => t.article && (t.article.status === 'approved' || t.article.status === 'published')
	);
	if (publishable.length === 0) {
		throw new SignalCoreError(
			422,
			'no_approved_articles',
			'Approve at least one article in this issue before publishing the magazine edition.'
		);
	}

	const actor = opts.actor || 'dashboard-operator';
	const now = nowIso();
	const label = String(issueNumber).padStart(3, '0');
	const bundleDir = join(opts.workspaceRoot, 'publications', `issue-${label}`);
	await mkdir(bundleDir, { recursive: true });

	const htmlPath = join(bundleDir, `signal-issue-${label}.html`);
	const markdownPath = join(bundleDir, `signal-issue-${label}.md`);
	const manifestPath = join(bundleDir, 'manifest.json');

	// Build portable Markdown edition
	const mdSections = [
		`# ${workspace.issue.title}`,
		'',
		`> Issue ${label} · Published ${now.slice(0, 10)}${workspace.issue.linkedShow ? ` · Companion to ${workspace.issue.linkedShow.showTitle} (${workspace.issue.linkedShow.broadcastDate})` : ''}`,
		'',
		workspace.issue.mission || '',
		'',
		'---',
		'',
		...publishable.map((t) =>
			[
				`## ${t.editorialSection ? `[${t.editorialSection}] ` : ''}${t.article!.title}`,
				'',
				t.article!.dek ? `*${t.article!.dek}*` : '',
				'',
				t.article!.body,
				'',
				'---',
				''
			].join('\n')
		)
	];
	await writeFile(markdownPath, mdSections.join('\n'), 'utf8');

	// Build self-contained interactive 2-page SIGNAL Magazine Flipper HTML edition (with print layout)
	const flipperSpreads = [
		{
			kicker: `SIGNAL MAGAZINE · ISSUE ${label}${workspace.issue.linkedShow ? ` · ${workspace.issue.linkedShow.showrunnerName}` : ''}`,
			title: workspace.issue.title,
			dek: workspace.issue.mission || `Published ${now.slice(0, 10)}`,
			bodyHtml: workspace.issue.linkedShow
				? `<p><strong>Companion Broadcast:</strong> ${escapeHtml(workspace.issue.linkedShow.showTitle)} · ${workspace.issue.linkedShow.trackCount} featured tracks · ${escapeHtml(workspace.issue.linkedShow.broadcastDate)}</p><p>Flip through spreads with your keyboard <code>&larr;</code> / <code>&rarr;</code> arrows or the issue filmstrip below.</p>`
				: `<p>Flip through spreads with your keyboard <code>&larr;</code> / <code>&rarr;</code> arrows or the issue filmstrip below.</p>`,
			section: 'Cover'
		},
		...publishable.map((t) => ({
			kicker: t.editorialSection || 'Feature',
			title: t.article!.title,
			dek: t.article!.dek || '',
			bodyHtml: markdownToSimpleHtml(t.article!.body),
			section: t.editorialSection || 'Feature'
		}))
	];

	const htmlSpreads = flipperSpreads
		.map(
			(s, idx) => `
		<section class="spread" data-spread="${idx}" ${idx === 0 ? 'data-active="true"' : ''}>
			<div class="page page-left">
				<div class="kicker">${escapeHtml(s.kicker)}</div>
				<h2>${escapeHtml(s.title)}</h2>
				${s.dek ? `<p class="dek">${escapeHtml(s.dek)}</p>` : ''}
				<div class="page-num">Page ${idx * 2 + 1}</div>
			</div>
			<div class="page page-right">
				<div class="story-body">${s.bodyHtml}</div>
				<div class="page-num">Page ${idx * 2 + 2}</div>
			</div>
		</section>`
		)
		.join('\n');

	const htmlFilmstrip = flipperSpreads
		.map(
			(s, idx) =>
				`<button type="button" class="strip-btn${idx === 0 ? ' active' : ''}" data-jump="${idx}">${String(idx + 1).padStart(2, '0')} · ${escapeHtml(s.section)}</button>`
		)
		.join('');

	const htmlDoc = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(workspace.issue.title)} — SIGNAL Issue ${label}</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font-family: Georgia, 'Times New Roman', serif; background: #0d0d10; color: #171717; min-height: 100vh; display: flex; flex-direction: column; }
  .topbar { display: flex; align-items: center; justify-content: space-between; padding: 0.75rem 1.25rem; background: #141418; color: #f4f4f5; border-bottom: 1px solid #27272a; font-family: -apple-system, BlinkMacSystemFont, sans-serif; font-size: 0.82rem; }
  .brand { font-weight: 700; letter-spacing: 0.14em; color: #ff582d; text-transform: uppercase; }
  .nav-btns { display: flex; gap: 0.5rem; align-items: center; }
  .nav-btns button { background: #27272a; color: #f4f4f5; border: 1px solid #3f3f46; border-radius: 6px; padding: 0.35rem 0.7rem; cursor: pointer; font-size: 0.78rem; }
  .nav-btns button:hover { background: #3f3f46; }
  main { flex: 1; display: flex; align-items: center; justify-content: center; padding: 1.5rem; }
  .spread { display: none; width: min(1120px, 100%); min-height: 620px; grid-template-columns: 1fr 1fr; background: #faf9f6; border-radius: 10px; overflow: hidden; box-shadow: 0 24px 60px rgba(0,0,0,0.55); }
  .spread[data-active="true"] { display: grid; }
  .page { padding: 2.5rem 2.25rem; display: flex; flex-direction: column; position: relative; }
  .page-left { border-right: 1px solid #e5e1d8; background: linear-gradient(90deg, #faf9f6 94%, #ece7dd 100%); }
  .page-right { background: linear-gradient(90deg, #f0ece3 0%, #faf9f6 6%); overflow-y: auto; max-height: 74vh; }
  .kicker { font-family: -apple-system, BlinkMacSystemFont, sans-serif; font-size: 0.72rem; letter-spacing: 0.16em; text-transform: uppercase; color: #ff582d; font-weight: 700; }
  .page h2 { margin: 0.65rem 0; font-size: 2rem; line-height: 1.15; color: #111114; }
  .dek { font-size: 1.08rem; color: #52525b; font-style: italic; line-height: 1.5; margin: 0.25rem 0 0; }
  .story-body { font-size: 0.98rem; line-height: 1.68; color: #1f1f23; }
  .story-body h2, .story-body h3 { font-family: -apple-system, BlinkMacSystemFont, sans-serif; font-size: 1rem; margin-top: 1.25rem; }
  .story-body a { color: #0284c7; }
  .page-num { margin-top: auto; padding-top: 1.5rem; font-family: -apple-system, BlinkMacSystemFont, sans-serif; font-size: 0.7rem; color: #71717a; letter-spacing: 0.08em; text-transform: uppercase; }
  .filmstrip { display: flex; gap: 0.4rem; overflow-x: auto; padding: 0.75rem 1.25rem; background: #141418; border-top: 1px solid #27272a; font-family: -apple-system, BlinkMacSystemFont, sans-serif; }
  .strip-btn { background: #1f1f23; color: #a1a1aa; border: 1px solid #27272a; border-radius: 999px; padding: 0.3rem 0.75rem; font-size: 0.74rem; cursor: pointer; white-space: nowrap; }
  .strip-btn.active { background: #ff582d; color: #09090b; border-color: #ff582d; font-weight: 700; }
  @media (max-width: 820px) { .spread { grid-template-columns: 1fr; } .page-right { max-height: none; } }
  @media print { body { background: #fff; } .topbar, .filmstrip { display: none; } main { display: block; padding: 0; } .spread { display: grid !important; box-shadow: none; break-after: page; margin-bottom: 1rem; } .page-right { max-height: none; } }
</style>
</head>
<body>
  <header class="topbar">
    <div class="brand">SIGNAL · ISSUE ${label}</div>
    <div>${escapeHtml(workspace.issue.title)}</div>
    <div class="nav-btns">
      <button type="button" id="prevBtn">&larr; Prev</button>
      <span id="counter">1 / ${flipperSpreads.length}</span>
      <button type="button" id="nextBtn">Next &rarr;</button>
      <button type="button" onclick="window.print()">Print / PDF</button>
    </div>
  </header>
  <main>${htmlSpreads}</main>
  <nav class="filmstrip" aria-label="Issue spreads">${htmlFilmstrip}</nav>
  <script>
    (function(){
      var spreads = Array.from(document.querySelectorAll('.spread'));
      var btns = Array.from(document.querySelectorAll('.strip-btn'));
      var counter = document.getElementById('counter');
      var idx = 0;
      function show(n){
        idx = Math.max(0, Math.min(spreads.length - 1, n));
        spreads.forEach(function(el, i){ if (i === idx) el.setAttribute('data-active','true'); else el.removeAttribute('data-active'); });
        btns.forEach(function(b, i){ b.classList.toggle('active', i === idx); });
        if (counter) counter.textContent = (idx + 1) + ' / ' + spreads.length;
      }
      document.getElementById('prevBtn').addEventListener('click', function(){ show(idx - 1); });
      document.getElementById('nextBtn').addEventListener('click', function(){ show(idx + 1); });
      btns.forEach(function(b){ b.addEventListener('click', function(){ show(Number(b.getAttribute('data-jump'))); }); });
      window.addEventListener('keydown', function(e){
        if (e.key === 'ArrowRight') show(idx + 1);
        else if (e.key === 'ArrowLeft') show(idx - 1);
      });
    })();
  </script>
</body>
</html>`;
	await writeFile(htmlPath, htmlDoc, 'utf8');

	// Build structured JSON manifest (for OctoPublish / web / newsletter / social automation)
	const manifest = {
		schema: 'nexartis-signal-publication/v1',
		issueNumber,
		label,
		title: workspace.issue.title,
		mission: workspace.issue.mission,
		publishedAt: now,
		publishedBy: actor,
		linkedShow: workspace.issue.linkedShow,
		articles: publishable.map((t) => ({
			taskId: t.id,
			articleId: t.article!.id,
			section: t.editorialSection,
			subject: t.subject,
			featuredWork: t.featuredWork,
			title: t.article!.title,
			dek: t.article!.dek,
			wordCount: t.article!.wordCount,
			sourceDocSlug: t.sourceDocSlug,
			socialPost: `${t.article!.title} — ${t.article!.dek || t.featuredWork}`.slice(0, 260)
		})),
		artifacts: { htmlPath, markdownPath, manifestPath }
	};
	await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

	// Update DB state to published
	await db
		.prepare(
			"UPDATE issue_workspaces SET status = 'published', published_at = ?, published_by = ?, updated_at = ? WHERE issue_number = ?"
		)
		.bind(now, actor, now, issueNumber)
		.run();

	for (const t of publishable) {
		await db
			.prepare(
				"UPDATE articles SET status = 'published', published_at = ?, updated_at = ? WHERE id = ?"
			)
			.bind(now, now, t.article!.id)
			.run();
		await db
			.prepare("UPDATE pipeline_tasks SET stage = 'published', updated_at = ? WHERE id = ?")
			.bind(now, t.id)
			.run();
	}

	if (workspace.issue.linkedShow) {
		await db
			.prepare('UPDATE show_broadcast_links SET published_bundle_path = ? WHERE comp_id = ?')
			.bind(bundleDir, workspace.issue.linkedShow.compId)
			.run();
	}

	await db
		.prepare(
			`INSERT INTO issue_publications (
				issue_number, comp_id, title, bundle_dir, html_path, markdown_path, manifest_path, article_count, actor, published_at
			 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
		)
		.bind(
			issueNumber,
			workspace.issue.linkedShow?.compId ?? null,
			workspace.issue.title,
			bundleDir,
			htmlPath,
			markdownPath,
			manifestPath,
			publishable.length,
			actor,
			now
		)
		.run();

	return {
		issueNumber,
		label,
		title: workspace.issue.title,
		publishedAt: now,
		actor,
		bundleDir,
		htmlPath,
		markdownPath,
		manifestPath,
		articleCount: publishable.length,
		compId: workspace.issue.linkedShow?.compId ?? null
	};
}

/**
 * Reorder spreads and assign sections/templates for a SIGNAL Magazine issue,
 * persisting directly into `issue_workspaces.edition_json` and `pipeline_tasks`.
 */
export async function updateIssueEdition(
	db: SignalDatabase,
	issueNumber: number,
	input: {
		spreads: Array<{
			taskId: string;
			editorialSection?: string;
			spreadTemplate?: string;
			sortOrder: number;
		}>;
		title?: string;
		mission?: string;
	}
): Promise<SignalIssueWorkspace | null> {
	const now = nowIso();
	for (const s of input.spreads) {
		await db
			.prepare(
				`UPDATE pipeline_tasks
				 SET sort_order = ?,
				     editorial_section = COALESCE(?, editorial_section),
				     spread_template = COALESCE(?, spread_template),
				     updated_at = ?
				 WHERE id = ? AND issue_number = ?`
			)
			.bind(
				s.sortOrder,
				s.editorialSection ?? null,
				s.spreadTemplate ?? null,
				now,
				s.taskId,
				issueNumber
			)
			.run();
	}
	await db
		.prepare(
			`UPDATE issue_workspaces
			 SET edition_json = ?,
			     title = COALESCE(?, title),
			     mission = COALESCE(?, mission),
			     updated_at = ?
			 WHERE issue_number = ?`
		)
		.bind(
			JSON.stringify({ spreads: input.spreads, updatedAt: now }),
			input.title?.trim() || null,
			input.mission !== undefined ? input.mission : null,
			now,
			issueNumber
		)
		.run();
	return getIssueWorkspace(db, issueNumber);
}

/**
 * Voice-aware SIGNAL editorial rewrite: uses configured LLM (OpenRouter / Anthropic / OpenAI)
 * when keyed, and falls back deterministically (stripping banned hype phrases & tightening cadence)
 * when running 100% offline.
 */
export async function rewriteArticleSelection(
	env: SignalProviderEnv,
	input: {
		text: string;
		preset: 'tighten' | 'remove_hype' | 'ground_citation' | 'punch_dek';
		context?: string;
		citations?: Array<{ label: string; url: string }>;
		publicationName?: string;
	}
): Promise<{ rewritten: string; model: string }> {
	const banned = DEFAULT_SIGNAL_VOICE_MODEL.vocabulary.banned;
	const instructionMap: Record<typeof input.preset, string> = {
		tighten: 'Tighten this passage to crisp SIGNAL editorial cadence. Cut filler, preserve every factual detail and markdown link.',
		remove_hype: `Remove promotional hype and banned AI buzzwords (${banned.join(', ')}). Keep tone direct, craft-focused, and factual.`,
		ground_citation: 'Rewrite this passage so claims are anchored to the supplied source citations using inline markdown links.',
		punch_dek: 'Rewrite this as a sharp, intriguing 1-sentence magazine dek (under 24 words) with zero buzzwords.'
	};
	const citationBlock = input.citations?.length
		? `\nAvailable verified sources:\n${input.citations.map((c) => `- [${c.label}](${c.url})`).join('\n')}`
		: '';
	const publication = input.publicationName?.trim() || 'Showrunner';

	const llm = await callSignalLlm(
		env,
		`You are the senior copy editor for SIGNAL Magazine (${publication}). Return ONLY the rewritten text without preamble or quotes.`,
		`${instructionMap[input.preset]}${citationBlock}\n\nText to rewrite:\n${input.text}`
	);
	if (llm?.text) {
		return { rewritten: llm.text, model: llm.model };
	}

	// Deterministic offline SIGNAL voice tightening
	let cleaned = input.text.trim();
	for (const phrase of banned) {
		cleaned = cleaned.replace(new RegExp(`\\b${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), 'distinctive');
	}
	cleaned = cleaned
		.replace(/\b(in order to)\b/gi, 'to')
		.replace(/\b(very|really|extremely|incredibly|truly)\s+/gi, '')
		.replace(/\s{2,}/g, ' ')
		.trim();
	if (input.preset === 'ground_citation' && input.citations?.[0] && !cleaned.includes('](')) {
		cleaned = `${cleaned} ([${input.citations[0].label}](${input.citations[0].url}))`;
	}
	return { rewritten: cleaned, model: 'signal-voice-offline' };
}
