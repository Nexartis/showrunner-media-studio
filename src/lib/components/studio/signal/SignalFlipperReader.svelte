<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import {
		renderEditorialHtml,
		type PublishedIssueRecord,
		type ShowLineupEntry,
		type SignalIssueWorkspace
	} from './signal-types';

	interface Props {
		workspace: SignalIssueWorkspace | null;
		showTitle: string | null;
		lineup: ShowLineupEntry[];
		spreadIndex: number;
		busy?: boolean;
		latestPublication: PublishedIssueRecord | null;
		onSpreadChange: (idx: number) => void;
		onEditSpread: (taskId: string) => void;
		onApproveSpread?: (taskId: string) => void;
		onPublish: () => void;
		onOpenBundle: (htmlPath: string) => void;
		onCopySocialPack: () => void;
	}

	let {
		workspace,
		showTitle,
		lineup,
		spreadIndex,
		busy = false,
		latestPublication,
		onSpreadChange,
		onEditSpread,
		onApproveSpread,
		onPublish,
		onOpenBundle,
		onCopySocialPack
	}: Props = $props();

	function escapeHtml(raw: string): string {
		return raw
			.replaceAll('&', '&amp;')
			.replaceAll('<', '&lt;')
			.replaceAll('>', '&gt;')
			.replaceAll('"', '&quot;')
			.replaceAll("'", '&#39;');
	}

	let singlePage = $state(false);

	interface FlipperSpread {
		kind: 'cover' | 'lineup' | 'article' | 'colophon';
		taskId?: string;
		section: string;
		kicker: string;
		title: string;
		dek: string;
		bodyHtml: string;
		thumbUrl?: string;
		handle?: string;
		contentDid?: string;
		approved?: boolean;
	}

	const spreads = $derived.by<FlipperSpread[]>(() => {
		if (!workspace) return [];
		const label = String(workspace.issue.issueNumber).padStart(3, '0');
		const list: FlipperSpread[] = [];
		const heroTrack = lineup.find((t) => t.isPremiere) ?? lineup[0];

		list.push({
			kind: 'cover',
			section: 'Cover',
			kicker: `SIGNAL MAGAZINE · ISSUE ${label}`,
			title: workspace.issue.title,
			dek:
				workspace.issue.mission ||
				(showTitle ? `Companion digital edition for ${showTitle}` : 'Independent AI Music Video Broadcast Edition'),
			bodyHtml: `<p><strong>Featured Broadcast:</strong> ${escapeHtml(showTitle || workspace.issue.linkedShow?.showTitle || 'Standalone Edition')}</p><p>${lineup.length} scheduled music videos · ${workspace.tasks.length} editorial spreads.</p>`,
			thumbUrl: heroTrack?.thumbUrl,
			approved: true
		});

		if (lineup.length > 0) {
			const rows = lineup
				.map(
					(t) =>
						`<li><strong>${String(t.position).padStart(2, '0')} · ${escapeHtml(t.timecode)}</strong> — <em>${escapeHtml(t.title)}</em> by ${escapeHtml(t.artist)}${t.handle ? ` (<code>${escapeHtml(t.handle)}</code>)` : ''}${t.isPremiere ? ' · <strong>PREMIERE</strong>' : ''}</li>`
				)
				.join('');
			list.push({
				kind: 'lineup',
				section: 'Lineup Guide',
				kicker: 'BROADCAST RUNNING ORDER',
				title: showTitle || 'Tonight’s Broadcast Guide',
				dek: `${lineup.length} curated works with verified creator attribution and OCME provenance.`,
				bodyHtml: `<ul>${rows}</ul>`,
				approved: true
			});
		}

		for (const task of workspace.tasks) {
			const matchedTrack = lineup.find(
				(l) =>
					l.artist.toLowerCase() === task.subject.toLowerCase() ||
					(task.featuredWork && l.title.toLowerCase() === task.featuredWork.toLowerCase())
			);
			const body = task.article?.body || task.drafts?.[0]?.body || '_Draft not yet composed._';
			list.push({
				kind: 'article',
				taskId: task.id,
				section: task.editorialSection || 'Feature',
				kicker: `${task.editorialSection || 'FEATURE'} · ${task.subject.toUpperCase()}`,
				title: task.article?.title || task.title,
				dek: task.article?.dek || task.drafts?.[0]?.dek || task.featuredWork || '',
				bodyHtml: renderEditorialHtml(body),
				thumbUrl: matchedTrack?.thumbUrl,
				handle: matchedTrack?.handle || matchedTrack?.monsterHandle,
				contentDid: matchedTrack?.contentDid,
				approved: Boolean(
					task.article && (task.article.status === 'approved' || task.article.status === 'published')
				)
			});
		}

		const didRows = lineup
			.filter((t) => t.contentDid)
			.map(
				(t) =>
					`<li><strong>${escapeHtml(t.title)}</strong> (${escapeHtml(t.artist)}) — <code>${escapeHtml(t.contentDid)}</code></li>`
			)
			.join('');
		list.push({
			kind: 'colophon',
			section: 'Colophon',
			kicker: 'PROVENANCE & CREDITS',
			title: `SIGNAL Issue ${label} Colophon`,
			dek: 'Verified OCME content identifiers & attribution ledger.',
			bodyHtml: didRows
				? `<ul>${didRows}</ul>`
				: '<p>Compiled natively inside Showrunner Media Studio Desktop.</p>',
			approved: true
		});

		return list;
	});

	const safeIdx = $derived(Math.max(0, Math.min(spreads.length - 1, spreadIndex)));
	const currentSpread = $derived(spreads[safeIdx] ?? null);
	const approvedArticleCount = $derived(
		workspace?.tasks.filter(
			(t) => t.article && (t.article.status === 'approved' || t.article.status === 'published')
		).length ?? 0
	);
	const totalArticleCount = $derived(workspace?.tasks.length ?? 0);

	function handleKeydown(e: KeyboardEvent) {
		if (document.querySelector('dialog[open]')) return;
		const target = e.target as HTMLElement | null;
		const tag = target?.tagName ?? '';
		if (
			tag === 'INPUT' ||
			tag === 'TEXTAREA' ||
			tag === 'SELECT' ||
			target?.isContentEditable ||
			target?.closest('[role="tablist"]')
		) {
			return;
		}
		if (e.key === 'ArrowRight') {
			e.preventDefault();
			onSpreadChange(Math.min(spreads.length - 1, safeIdx + 1));
		} else if (e.key === 'ArrowLeft') {
			e.preventDefault();
			onSpreadChange(Math.max(0, safeIdx - 1));
		}
	}
</script>

<svelte:window onkeydown={handleKeydown} />

<div class="flipper-layout">
	<section class="flipper-stage" data-oaei-target="signal-flipper-stage">
		<div class="flipper-bar">
			<div class="flipper-nav">
				<button
					type="button"
					class="btn-ctrl"
					disabled={safeIdx <= 0}
					onclick={() => onSpreadChange(safeIdx - 1)}
				>
					← Prev spread
				</button>
				<span class="spread-counter">
					Spread {spreads.length > 0 ? safeIdx + 1 : 0} / {spreads.length}
				</span>
				<button
					type="button"
					class="btn-ctrl"
					disabled={safeIdx >= spreads.length - 1}
					onclick={() => onSpreadChange(safeIdx + 1)}
				>
					Next spread →
				</button>
			</div>
			<div class="flipper-tools">
				{#if currentSpread?.taskId}
					<button
						type="button"
						class="btn-ctrl accent"
						onclick={() => onEditSpread(currentSpread.taskId!)}
					>
						Edit this spread
					</button>
				{/if}
				<button
					type="button"
					class="btn-ctrl"
					aria-pressed={singlePage}
					onclick={() => (singlePage = !singlePage)}
				>
					{singlePage ? '2-Page Spread' : '1-Page Focus'}
				</button>
				{#if currentSpread?.taskId && !currentSpread.approved && onApproveSpread}
					<button
						type="button"
						class="btn-ctrl accent"
						disabled={busy}
						onclick={() => onApproveSpread(currentSpread.taskId!)}
					>
						Approve Spread
					</button>
				{/if}
			</div>
		</div>

		{#if currentSpread}
			<article class="spread-book" class:single={singlePage}>
				<div class="book-page left-page">
					<span class="spread-kicker">{currentSpread.kicker}</span>
					<h2>{currentSpread.title}</h2>
					{#if currentSpread.dek}
						<p class="spread-dek">{currentSpread.dek}</p>
					{/if}
					{#if currentSpread.thumbUrl}
						<div class="spread-art">
							<img src={currentSpread.thumbUrl} alt={currentSpread.title} />
						</div>
					{/if}
					<footer class="page-foot">
						<span>
							{#if currentSpread.handle}<code>{currentSpread.handle}</code>{/if}
							{#if currentSpread.contentDid} · <code>{currentSpread.contentDid.slice(0, 26)}</code>{/if}
						</span>
						<span>Page {safeIdx * 2 + 1}</span>
					</footer>
				</div>

				<div class="book-page right-page">
					<div class="spread-status-row">
						<span class="spread-badge" class:ok={currentSpread.approved}>
							{currentSpread.approved ? 'Ready for Edition' : 'Draft Preview'}
						</span>
						<span class="page-num-top">Page {safeIdx * 2 + 2}</span>
					</div>
					<div class="editorial-prose">
						<!-- eslint-disable-next-line svelte/no-at-html-tags -->
						{@html currentSpread.bodyHtml}
					</div>
				</div>
			</article>

			<nav class="filmstrip" aria-label="SIGNAL spread filmstrip" data-oaei-target="signal-flipper-filmstrip">
				{#each spreads as sp, idx (`${sp.section}-${idx}`)}
					<button
						type="button"
						class="strip-pill"
						class:active={idx === safeIdx}
						onclick={() => onSpreadChange(idx)}
					>
						<span>{String(idx + 1).padStart(2, '0')}</span>
						<strong>{sp.section}</strong>
					</button>
				{/each}
			</nav>
		{:else}
			<div class="empty-flipper">
				<h3>No Edition Loaded</h3>
				<p>Sync a show from the Show Editorial Hub bar above to auto-assemble a SIGNAL edition.</p>
			</div>
		{/if}
	</section>

	<aside class="publish-desk" aria-label="Edition release and export">
		<div class="desk-card" data-oaei-target="signal-publish-checklist">
			<h3>Edition Readiness</h3>
			<ul class="check-list">
				<li class:ok={approvedArticleCount > 0}>
					{approvedArticleCount} of {totalArticleCount} article spread(s) approved
				</li>
				<li class:ok={lineup.length > 0}>
					{lineup.length} show track(s) bound with timecodes & provenance
				</li>
				<li class:ok={Boolean(workspace?.issue)}>
					Issue #{workspace?.issue.issueNumber ?? '—'} · Status: {workspace?.issue.status ?? 'draft'}
				</li>
			</ul>
		</div>

		<div class="desk-card" data-oaei-target="signal-export-channels">
			<h3>Publish & Export</h3>
			<button
				type="button"
				class="btn-publish"
				data-oaei-target="signal-publish-btn"
				disabled={busy || !workspace || approvedArticleCount === 0}
				title={approvedArticleCount === 0 ? 'Approve at least one article spread in Edition Composer first' : 'Publish interactive Flipper HTML, Markdown, and OCME manifest'}
				onclick={onPublish}
			>
				{busy ? 'Publishing Edition…' : 'Publish SIGNAL Flipper Edition'}
			</button>
			{#if workspace && approvedArticleCount === 0}
				<p class="publish-blocker-hint">
					Approve at least 1 article spread to unlock publication.
				</p>
			{/if}

			<div class="export-stack">
				<button type="button" class="btn-ctrl" onclick={() => window.print()}>
					Print / Save PDF
				</button>
				<button
					type="button"
					class="btn-ctrl"
					disabled={!workspace}
					onclick={onCopySocialPack}
				>
					Copy Social / Newsletter Snippets
				</button>
				{#if latestPublication}
					<button
						type="button"
						class="btn-ctrl accent"
						data-oaei-target="signal-publish-receipt"
						onclick={() => onOpenBundle(latestPublication.htmlPath)}
					>
						Open Published Flipper HTML
					</button>
				{/if}
			</div>

			{#if latestPublication}
				<div class="receipt-box">
					<strong>Latest Publication</strong>
					<p>Issue {latestPublication.label} · {latestPublication.articleCount} spreads</p>
					<code>{latestPublication.htmlPath}</code>
				</div>
			{/if}
		</div>
	</aside>
</div>

<style>
	.flipper-layout {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 310px;
		gap: var(--space-4);
		min-height: 0;
		flex: 1;
		padding: var(--space-4);
		overflow: hidden;
	}
	@media (max-width: 1080px) {
		.flipper-layout {
			grid-template-columns: 1fr;
			overflow-y: auto;
		}
	}
	.flipper-stage {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		min-height: 0;
	}
	.flipper-bar {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}
	.flipper-nav,
	.flipper-tools {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}
	.spread-counter {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		font-variant-numeric: tabular-nums;
	}
	.btn-ctrl {
		padding: 0.38rem 0.7rem;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-card);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		cursor: pointer;
	}
	.btn-ctrl:hover:not(:disabled) {
		background: var(--color-surface-raised);
		border-color: var(--color-accent-interactive);
	}
	.btn-ctrl:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
	.btn-ctrl.accent {
		background: var(--color-accent-interactive-soft);
		border-color: var(--color-accent-interactive-border);
		color: var(--color-accent-interactive);
	}
	.spread-book {
		flex: 1;
		min-height: 300px;
		display: grid;
		grid-template-columns: 1fr 1fr;
		border-radius: var(--radius-xl);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-card);
		overflow: hidden;
		box-shadow: var(--shadow-card);
	}
	.spread-book.single {
		display: block;
		overflow-y: auto;
	}
	.spread-book.single .book-page {
		overflow: visible;
		border-right: 0;
	}
	.publish-blocker-hint {
		margin: 0;
		font-size: var(--text-2xs);
		color: var(--color-status-warn);
	}
	@media print {
		.flipper-layout {
			display: block !important;
			padding: 0 !important;
			overflow: visible !important;
		}
		.flipper-bar,
		.filmstrip,
		.publish-desk {
			display: none !important;
		}
		.spread-book {
			display: block !important;
			min-height: 0 !important;
			border: 0 !important;
			box-shadow: none;
			overflow: visible !important;
		}
		.book-page {
			overflow: visible !important;
			border: 0 !important;
			break-after: page;
		}
	}
	.book-page {
		padding: var(--space-6);
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		min-height: 0;
		overflow-y: auto;
	}
	.left-page {
		border-right: 1px solid var(--color-border-strong);
		background: var(--color-surface-sunken);
	}
	.right-page {
		background: var(--color-surface-card);
	}
	.spread-kicker {
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wider);
		color: var(--color-accent-portfolio);
		text-transform: uppercase;
	}
	.left-page h2 {
		margin: 0;
		font-size: var(--text-2xl);
		line-height: 1.15;
		color: var(--color-text-primary);
	}
	.spread-dek {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		font-style: italic;
		line-height: 1.5;
	}
	.spread-art {
		border-radius: var(--radius-lg);
		overflow: hidden;
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-inset);
		aspect-ratio: 16 / 9;
	}
	.spread-art img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}
	.page-foot {
		margin-top: auto;
		padding-top: var(--space-3);
		border-top: 1px solid var(--color-border-subtle);
		display: flex;
		justify-content: space-between;
		gap: var(--space-2);
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.spread-status-row {
		display: flex;
		justify-content: space-between;
		align-items: center;
	}
	.spread-badge {
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		padding: 0.15rem 0.55rem;
		border-radius: var(--radius-full);
		background: var(--color-status-warn-soft);
		color: var(--color-status-warn);
	}
	.spread-badge.ok {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}
	.page-num-top {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.editorial-prose {
		font-size: var(--text-sm);
		line-height: 1.65;
		color: var(--color-text-primary);
	}
	.editorial-prose :global(h2),
	.editorial-prose :global(h3),
	.editorial-prose :global(h4) {
		margin: 1rem 0 0.4rem;
		color: var(--color-text-primary);
	}
	.editorial-prose :global(a) {
		color: var(--color-accent-interactive);
	}
	.editorial-prose :global(blockquote) {
		margin: 0.75rem 0;
		padding: 0.5rem 0.9rem;
		border-left: 3px solid var(--color-accent-portfolio);
		background: var(--color-surface-inset);
		color: var(--color-text-secondary);
		font-style: italic;
	}
	.filmstrip {
		display: flex;
		gap: var(--space-2);
		overflow-x: auto;
		padding-bottom: 2px;
	}
	.strip-pill {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		padding: 0.3rem 0.7rem;
		border-radius: var(--radius-full);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-inset);
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		white-space: nowrap;
		cursor: pointer;
	}
	.strip-pill.active {
		background: var(--color-accent-portfolio);
		border-color: var(--color-accent-portfolio);
		color: var(--color-text-on-accent);
	}
	.publish-desk {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		overflow-y: auto;
	}
	.desk-card {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		padding: var(--space-4);
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	.desk-card h3 {
		margin: 0;
		font-size: var(--text-sm);
		font-weight: var(--weight-bold);
	}
	.check-list {
		margin: 0;
		padding-left: 1.1rem;
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}
	.check-list li.ok {
		color: var(--color-status-ok);
	}
	.btn-publish {
		width: 100%;
		padding: 0.6rem 0.85rem;
		border-radius: var(--radius-md);
		border: 0;
		background: var(--color-accent-portfolio);
		color: var(--color-text-on-accent);
		font-size: var(--text-xs);
		font-weight: var(--weight-bold);
		cursor: pointer;
	}
	.btn-publish:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
	.export-stack {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.receipt-box {
		padding: var(--space-3);
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-border-subtle);
		font-size: var(--text-2xs);
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
	}
	.receipt-box p {
		margin: 0;
		color: var(--color-text-secondary);
	}
	.receipt-box code {
		overflow-wrap: anywhere;
		color: var(--color-accent-interactive);
	}
	.empty-flipper {
		margin: auto;
		text-align: center;
		color: var(--color-text-muted);
	}
</style>
