// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	approveArticle,
	createOrFindTopic,
	ensureSignalSchema,
	generateDraftsForTask,
	getIssueWorkspace,
	publishIssue,
	reviewArticleQuality,
	runTopicResearch,
	saveArticleRevision,
	searchSignalCorpus,
	selectDraft,
	SignalCoreError,
	syncShowToIssue
} from '../../packages/signal-core/src/index';
import { createBetterSqliteD1 } from '../../packages/signal-core/src/d1-sqlite';

describe('@nexartis/signal-core native embedded research & magazine pipeline', () => {
	let tempDir = '';

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), 'aimvs-signal-core-'));
	});

	afterEach(() => {
		if (tempDir) rmSync(tempDir, { recursive: true, force: true });
	});

	it('runs end-to-end: Research Monster -> FTS5 search -> Show sync -> Drafting -> Voice Gate -> Magazine Publish', async () => {
		const db = createBetterSqliteD1(join(tempDir, 'signal.sqlite'));
		try {
			await ensureSignalSchema(db);

			// 1. Research Monster topic creation + deduplication + dossier compile
			const first = await createOrFindTopic(db, {
				subject: 'Saints of the Sage',
				topicKind: 'new-creator',
				featuredWork: 'Desert Moon',
				seedHandles: ['X: @saintsofthesage'],
				seedUrls: ['https://musicvideoshow.ai/creators/saints-of-the-sage'],
				notes: 'Official broadcast submission from https://x.com/saintsofthesage'
			});
			expect(first.created).toBe(true);

			const dup = await createOrFindTopic(db, {
				subject: '  saints of the sage  ',
				featuredWork: 'Desert Moon'
			});
			expect(dup.created).toBe(false);
			expect(dup.topic.id).toBe(first.topic.id);

			const detail = await runTopicResearch(db, first.topic.id, {
				workspaceRoot: tempDir,
				skipNetwork: true
			});
			expect(detail.sourceDocSlug).toBe('creator-saints-of-the-sage');
			expect(detail.extractedHandles.some((h) => h.handle === 'X: @saintsofthesage')).toBe(true);
			expect(detail.doc?.body).toContain('Saints of the Sage');
			expect(existsSync(join(tempDir, 'content', 'creators', 'creator-saints-of-the-sage.md'))).toBe(
				true
			);

			// 2. FTS5 hybrid search finds the compiled dossier
			const hits = await searchSignalCorpus(db, { query: 'Saints of the Sage Desert Moon' });
			expect(hits.length).toBeGreaterThan(0);
			expect(hits[0].slug).toBe('creator-saints-of-the-sage');

			// 3. Sync a Show Compiler broadcast lineup into its companion SIGNAL Magazine Issue
			const synced = await syncShowToIssue(db, {
				compId: 'show-2026-12-03',
				showTitle: 'AIMVS Weekly Broadcast #12',
				broadcastDate: '2026-12-03',
				showrunnerName: 'AI Music Video Show',
				tracks: [
					{
						title: 'Desert Moon',
						artist: 'Saints of the Sage',
						handle: 'X: @saintsofthesage',
						contentDid: 'did:webvh:prod.ocmeregistry.com:content:upload-abc123',
						position: 0,
						isPremiere: true
					}
				]
			});
			expect(synced.workspace.issue.issueNumber).toBe(1);
			expect(synced.workspace.issue.linkedShow?.compId).toBe('show-2026-12-03');
			expect(synced.workspace.tasks.length).toBe(2); // Cover story + Creator spotlight

			const spotlightTask = synced.workspace.tasks.find((t) => t.subject === 'Saints of the Sage');
			expect(spotlightTask).toBeDefined();
			expect(spotlightTask?.sourceDocSlug).toBe('creator-saints-of-the-sage');

			// 4. Generate 3 SIGNAL draft variants & select one into the editorial article workspace
			const drafts = await generateDraftsForTask(db, spotlightTask!.id);
			expect(drafts.length).toBe(3);

			const article = await selectDraft(db, drafts[0].id);
			expect(article.revision).toBe(1);
			expect(article.status).toBe('draft');

			// 5. Voice gate blocks banned AI hype clichés
			const badRevision = await saveArticleRevision(db, article.id, {
				body: `${article.body}\n\nThis groundbreaking game-changer will revolutionize everything.`
			});
			expect(badRevision.revision).toBe(2);
			await expect(approveArticle(db, article.id)).rejects.toThrowError(SignalCoreError);

			// 6. Clean editorial revision passes quality review and approves cleanly
			await saveArticleRevision(db, article.id, {
				body: article.body
			});
			const quality = await reviewArticleQuality(db, article.id);
			expect(quality.voiceScore).toBeGreaterThanOrEqual(90);
			expect(quality.findings.filter((f) => f.severity === 'error')).toEqual([]);

			const approved = await approveArticle(db, article.id);
			expect(approved.status).toBe('approved');

			// 7. Publish & export full SIGNAL Magazine bundle (HTML + Markdown + JSON manifest)
			const pub = await publishIssue(db, 1, { workspaceRoot: tempDir, actor: 'laura' });
			expect(pub.articleCount).toBe(1);
			expect(existsSync(pub.htmlPath)).toBe(true);
			expect(existsSync(pub.markdownPath)).toBe(true);
			expect(existsSync(pub.manifestPath)).toBe(true);

			const html = readFileSync(pub.htmlPath, 'utf8');
			expect(html).toContain('SIGNAL MAGAZINE · ISSUE 001');
			expect(html).toContain('Saints of the Sage');

			const manifest = JSON.parse(readFileSync(pub.manifestPath, 'utf8')) as {
				schema: string;
				articles: unknown[];
			};
			expect(manifest.schema).toBe('nexartis-signal-publication/v1');
			expect(manifest.articles.length).toBe(1);

			const finalWs = await getIssueWorkspace(db, 1);
			expect(finalWs?.issue.status).toBe('published');
			expect(finalWs?.publications.length).toBe(1);
		} finally {
			db.close?.();
		}
	});
});
