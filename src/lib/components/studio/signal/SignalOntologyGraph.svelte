<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { SvelteMap } from 'svelte/reactivity';
	import type {
		EntityKnowledgeCard,
		OntologyGraphData,
		SignalEntityNode
	} from './signal-types';

	interface Props {
		graph: OntologyGraphData;
		selectedEntityId: string | null;
		entityCard: EntityKnowledgeCard | null;
		loadingCard?: boolean;
		onSelectEntity: (entityId: string) => void;
		onMergeDecision: (proposalId: string, decision: 'approve' | 'reject' | 'reverse') => void;
	}

	let {
		graph,
		selectedEntityId,
		entityCard,
		loadingCard = false,
		onSelectEntity,
		onMergeDecision
	}: Props = $props();

	let typeFilter = $state<string>('all');

	const filteredEntities = $derived(
		typeFilter === 'all'
			? graph.entities
			: graph.entities.filter((e) => e.entityType === typeFilter)
	);

	const typeCounts = $derived.by(() => {
		const counts: Record<string, number> = { all: graph.entities.length };
		for (const e of graph.entities) {
			counts[e.entityType] = (counts[e.entityType] ?? 0) + 1;
		}
		return counts;
	});

	const GRAPH_NODE_CAP = 32;
	const hiddenEntityCount = $derived(Math.max(0, filteredEntities.length - GRAPH_NODE_CAP));

	// Radial SVG layout with generous margins so labels never clip off left/right edges
	const positionedNodes = $derived.by(() => {
		const slice = filteredEntities.slice(0, GRAPH_NODE_CAP);
		const cx = 320;
		const cy = 190;
		const inner = slice.filter((e) => e.entityType === 'show' || e.entityType === 'creator');
		const outer = slice.filter((e) => e.entityType !== 'show' && e.entityType !== 'creator');
		const map = new SvelteMap<string, { x: number; y: number; entity: SignalEntityNode }>();

		inner.forEach((e, idx) => {
			const angle = (idx / Math.max(1, inner.length)) * Math.PI * 2 - Math.PI / 2;
			const r = inner.length === 1 ? 0 : 78;
			map.set(e.id, { x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r, entity: e });
		});
		outer.forEach((e, idx) => {
			const angle = (idx / Math.max(1, outer.length)) * Math.PI * 2 - Math.PI / 3;
			const rx = 225;
			const ry = 138;
			map.set(e.id, { x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry, entity: e });
		});
		return map;
	});

	const visibleEdges = $derived(
		graph.relationships.filter(
			(r) => positionedNodes.has(r.sourceEntityId) && positionedNodes.has(r.targetEntityId)
		)
	);

	const pendingProposals = $derived(graph.proposals.filter((p) => p.status === 'pending'));
</script>

<div class="ontology-shell" data-oaei-target="signal-ontology-graph">
	<div class="ontology-toolbar">
		<div class="filter-pills" role="group" aria-label="Filter ontology entity types">
			{#each ['all', 'creator', 'work', 'tool', 'show', 'network', 'genre'] as kind (kind)}
				<button
					type="button"
					class="pill-btn"
					class:active={typeFilter === kind}
					onclick={() => (typeFilter = kind)}
				>
					{kind === 'all' ? `All (${typeCounts.all ?? 0})` : `${kind} (${typeCounts[kind] ?? 0})`}
				</button>
			{/each}
		</div>
		<span class="onto-stats">
			{graph.entities.length} entities · {graph.relationships.length} links
			{#if hiddenEntityCount > 0}
				· +{hiddenEntityCount} more (filter to inspect)
			{/if}
		</span>
	</div>

	<div class="ontology-grid">
		<div class="graph-stage">
			{#if positionedNodes.size === 0}
				<div class="empty-graph">
					<p>No ontology entities projected yet.</p>
					<p class="muted">Run Research Monster on any show cast member to populate creators, works, AI tools, and networks.</p>
				</div>
			{:else}
				<svg viewBox="0 0 640 380" class="onto-svg" role="img" aria-label="SIGNAL Entity Ontology Graph">
					{#each visibleEdges as edge (edge.id)}
						{@const src = positionedNodes.get(edge.sourceEntityId)}
						{@const tgt = positionedNodes.get(edge.targetEntityId)}
						{#if src && tgt}
							<line
								x1={src.x}
								y1={src.y}
								x2={tgt.x}
								y2={tgt.y}
								class="onto-edge"
								class:highlighted={selectedEntityId === edge.sourceEntityId ||
									selectedEntityId === edge.targetEntityId}
							/>
						{/if}
					{/each}
					{#each [...positionedNodes.values()] as node (node.entity.id)}
						{@const shortLabel = node.entity.canonicalName.slice(0, 18)}
						{@const pillW = Math.max(46, shortLabel.length * 5.8 + 10)}
						<g
							class="onto-node type-{node.entity.entityType}"
							class:selected={selectedEntityId === node.entity.id}
							transform={`translate(${node.x.toFixed(1)}, ${node.y.toFixed(1)})`}
							role="button"
							tabindex="0"
							aria-label={`${node.entity.canonicalName} (${node.entity.entityType})`}
							onclick={() => onSelectEntity(node.entity.id)}
							onkeydown={(e) => {
								if (e.key === 'Enter' || e.key === ' ') {
									e.preventDefault();
									onSelectEntity(node.entity.id);
								}
							}}
						>
							<circle r={node.entity.entityType === 'creator' || node.entity.entityType === 'show' ? 10 : 7} />
							<rect
								class="label-pill"
								x={(-pillW / 2).toFixed(1)}
								y="13"
								width={pillW.toFixed(1)}
								height="14"
								rx="4"
							/>
							<text y="23" text-anchor="middle">
								{shortLabel}
							</text>
						</g>
					{/each}
				</svg>
			{/if}

			{#if pendingProposals.length > 0}
				<div class="merge-box" data-oaei-target="signal-entity-merge-card">
					<h4>Pending Entity Merge Proposals ({pendingProposals.length})</h4>
					{#each pendingProposals as prop (prop.id)}
						<div class="merge-row">
							<div class="merge-copy">
								<strong>{prop.winnerName}</strong> ← <span>{prop.loserName}</span>
								<p>{prop.rationale}</p>
							</div>
							<div class="merge-btns">
								<button
									type="button"
									class="btn-approve"
									onclick={() => onMergeDecision(prop.id, 'approve')}
								>
									Approve merge
								</button>
								<button
									type="button"
									class="btn-subtle"
									onclick={() => onMergeDecision(prop.id, 'reject')}
								>
									Reject
								</button>
							</div>
						</div>
					{/each}
				</div>
			{/if}
		</div>

		<aside class="entity-card-pane" aria-label="Entity knowledge card">
			{#if loadingCard}
				<p class="muted" role="status">Loading entity knowledge card…</p>
			{:else if entityCard}
				<header class="card-head">
					<span class="type-tag">{entityCard.entity.entityType}</span>
					<h3>{entityCard.entity.canonicalName}</h3>
					{#if entityCard.entity.primaryHandle}
						<span class="handle-pill">
							{entityCard.entity.primaryHandle} · {entityCard.entity.primaryPlatform}
						</span>
					{/if}
				</header>

				{#if entityCard.entity.aliases.length > 0}
					<div class="card-sec">
						<h4>Aliases & Handles</h4>
						<div class="chip-wrap">
							{#each entityCard.entity.aliases as alias (alias)}
								<span class="mini-chip">{alias}</span>
							{/each}
						</div>
					</div>
				{/if}

				{#if entityCard.relationships.length > 0}
					<div class="card-sec">
						<h4>Ontology Links ({entityCard.relationships.length})</h4>
						<ul class="rel-list">
							{#each entityCard.relationships.slice(0, 10) as rel (rel.id)}
								{@const isOut = rel.sourceEntityId === entityCard.entity.id}
								<li>
									<span class="rel-verb">{rel.relationshipType.replaceAll('_', ' ')}</span>
									<button
										type="button"
										class="rel-target"
										onclick={() => onSelectEntity(isOut ? rel.targetEntityId : rel.sourceEntityId)}
									>
										{isOut ? rel.targetName : rel.sourceName}
									</button>
								</li>
							{/each}
						</ul>
					</div>
				{/if}

				{#if entityCard.claims.length > 0}
					<div class="card-sec">
						<h4>Grounded Claims ({entityCard.claims.length})</h4>
						<ul class="claim-list">
							{#each entityCard.claims.slice(0, 6) as c (c.id)}
								<li>
									<span class="claim-dot" class:ok={c.verified}></span>
									<span>{c.claimText}</span>
								</li>
							{/each}
						</ul>
					</div>
				{/if}

				{#if entityCard.appearances.length > 0}
					<div class="card-sec">
						<h4>Issue Appearances</h4>
						<ul class="rel-list">
							{#each entityCard.appearances as app (`${app.issueNumber}-${app.featuredWork}`)}
								<li>Issue #{app.issueNumber} · {app.featuredWork || app.compId || 'Featured'}</li>
							{/each}
						</ul>
					</div>
				{/if}
			{:else}
				<div class="empty-card">
					<h4>Select an Entity Node</h4>
					<p class="muted">
						Click any creator, work, show, or AI tool in the graph to inspect its canonical aliases, ontology edges, grounded claims, and show appearances.
					</p>
				</div>
			{/if}
		</aside>
	</div>
</div>

<style>
	.ontology-shell {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		min-height: 0;
		flex: 1;
	}
	.ontology-toolbar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		flex-wrap: wrap;
	}
	.filter-pills {
		display: flex;
		gap: var(--space-1);
		flex-wrap: wrap;
	}
	.pill-btn {
		background: var(--color-surface-inset);
		color: var(--color-text-secondary);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-full);
		padding: 0.25rem 0.65rem;
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		text-transform: capitalize;
		cursor: pointer;
	}
	.pill-btn.active {
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		border-color: var(--color-accent-interactive);
	}
	.onto-stats {
		font-size: var(--text-xs);
		color: var(--color-text-muted);
		font-variant-numeric: tabular-nums;
	}
	.ontology-grid {
		display: grid;
		grid-template-columns: minmax(0, 1.3fr) minmax(260px, 0.9fr);
		gap: var(--space-3);
		min-height: 0;
		flex: 1;
	}
	@media (max-width: 960px) {
		.ontology-grid {
			grid-template-columns: 1fr;
		}
	}
	.graph-stage {
		background: var(--color-surface-sunken);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		padding: var(--space-3);
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	.onto-svg {
		width: 100%;
		min-height: 360px;
		flex: 1;
		display: block;
	}
	.onto-edge {
		stroke: var(--color-border-strong);
		stroke-width: 1;
		opacity: 0.45;
	}
	.onto-edge.highlighted {
		stroke: var(--color-accent-interactive);
		stroke-width: 1.8;
		opacity: 0.95;
	}
	.onto-node {
		cursor: pointer;
	}
	.onto-node circle {
		fill: var(--color-surface-raised);
		stroke: var(--color-accent-interactive);
		stroke-width: 1.5;
	}
	.onto-node.type-creator circle {
		fill: var(--color-accent-interactive-soft);
		stroke: var(--color-accent-interactive);
	}
	.onto-node.type-show circle {
		fill: var(--color-accent-signal-soft);
		stroke: var(--color-accent-signal);
	}
	.onto-node.type-tool circle {
		fill: var(--color-surface-tint-violet);
		stroke: var(--color-brand-primary);
	}
	.onto-node.type-work circle {
		fill: var(--color-status-warn-soft);
		stroke: var(--color-status-warn);
	}
	.onto-node.type-network circle {
		fill: var(--color-status-ok-soft);
		stroke: var(--color-status-ok);
	}
	.onto-node.type-genre circle {
		fill: var(--color-surface-overlay);
		stroke: var(--color-text-muted);
	}
	.onto-node.selected circle {
		stroke-width: 3;
		fill: var(--color-accent-interactive);
	}
	.label-pill {
		fill: var(--color-surface-bg);
		stroke: var(--color-border-subtle);
		stroke-width: 0.75;
		opacity: 0.88;
		pointer-events: none;
	}
	.onto-node text {
		fill: var(--color-text-secondary);
		font-size: 9.5px;
		font-family: var(--font-sans);
		pointer-events: none;
	}
	.onto-node.selected text {
		fill: var(--color-text-primary);
		font-weight: 700;
	}
	.merge-box {
		border-top: 1px solid var(--color-border-subtle);
		padding-top: var(--space-2);
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.merge-box h4 {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-status-warn);
	}
	.merge-row {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2);
		border-radius: var(--radius-md);
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
	}
	.merge-copy p {
		margin: 0.15rem 0 0;
		font-size: var(--text-2xs);
		color: var(--color-text-secondary);
	}
	.merge-btns {
		display: flex;
		gap: var(--space-1);
		flex-shrink: 0;
	}
	.btn-approve,
	.btn-subtle {
		padding: 0.3rem 0.6rem;
		border-radius: var(--radius-sm);
		font-size: var(--text-2xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
	}
	.btn-approve {
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
		border: 1px solid var(--color-status-ok);
	}
	.btn-subtle {
		background: var(--color-surface-inset);
		color: var(--color-text-secondary);
		border: 1px solid var(--color-border-subtle);
	}
	.entity-card-pane {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		padding: var(--space-4);
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	.card-head {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
	}
	.card-head h3 {
		margin: 0;
		font-size: var(--text-md);
		font-weight: var(--weight-bold);
	}
	.type-tag {
		align-self: flex-start;
		font-size: var(--text-2xs);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
		padding: 0.15rem 0.5rem;
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive-soft);
		color: var(--color-accent-interactive);
		font-weight: var(--weight-semibold);
	}
	.handle-pill {
		font-size: var(--text-xs);
		color: var(--color-status-ok);
		font-family: var(--font-mono);
	}
	.card-sec h4 {
		margin: 0 0 0.35rem;
		font-size: var(--text-2xs);
		text-transform: uppercase;
		letter-spacing: var(--tracking-wide);
		color: var(--color-text-muted);
	}
	.chip-wrap {
		display: flex;
		flex-wrap: wrap;
		gap: 0.3rem;
	}
	.mini-chip {
		font-size: var(--text-2xs);
		padding: 0.15rem 0.45rem;
		border-radius: var(--radius-full);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-secondary);
	}
	.rel-list,
	.claim-list {
		margin: 0;
		padding: 0;
		list-style: none;
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		font-size: var(--text-xs);
	}
	.rel-list li {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		flex-wrap: wrap;
	}
	.rel-verb {
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		text-transform: uppercase;
	}
	.rel-target {
		background: none;
		border: 0;
		padding: 0;
		color: var(--color-accent-interactive);
		cursor: pointer;
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		text-align: left;
	}
	.rel-target:hover {
		text-decoration: underline;
	}
	.claim-list li {
		display: flex;
		align-items: flex-start;
		gap: 0.45rem;
		color: var(--color-text-secondary);
		line-height: 1.45;
	}
	.claim-dot {
		width: 6px;
		height: 6px;
		border-radius: var(--radius-full);
		background: var(--color-status-warn);
		margin-top: 0.4rem;
		flex-shrink: 0;
	}
	.claim-dot.ok {
		background: var(--color-status-ok);
	}
	.empty-graph,
	.empty-card {
		padding: var(--space-5);
		text-align: center;
	}
	.muted {
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}
</style>
