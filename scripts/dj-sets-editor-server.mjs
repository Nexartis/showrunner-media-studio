/**
 * DJ Sets compilation editor server.
 *
 *   node scripts/dj-sets-editor-server.mjs <outDir> [port]
 *
 * Serves the v2 drafts with HTTP Range support, the editor + pop-out player
 * pages, and a small JSON API for the catalog, the per-compilation order
 * state, the v2 manifest and the review corrections.
 */
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { tsImport } from 'tsx/esm/api';

const { auditProgramming, compileProgram } = await tsImport('./dj-sets-program.mts', import.meta.url);
const { createShowrunnerLibrary, ShowrunnerLibraryError, showrunnerBrowserPreviewPath } =
	await tsImport('./dj-sets-showrunner-library.mts', import.meta.url);
import { createReadStream, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { prepareProgrammingInputs, replacementCatalog } from './dj-sets-data-cache.mjs';
import { loadStationEvidence } from './dj-sets-station-evidence.mjs';
import { archiveRenderJob, inspectRenderJob, listRenderJobs, recoverActiveJobs } from './dj-sets-job-evidence.mjs';
import { DJ_SETS_OPERATOR_ACTIONS } from './dj-sets-mcp.mjs';
import { BROADCAST_MASTER, DJ_SETS_FPS, targetFramesForMinutes } from './dj-sets-runtime.mjs';
import { assessDeliveryPackage, buildRegisteredTrackList, DeliveryPackageError, prepareDeliveryPackage, showrunnerPlaylistCsv } from './dj-sets-delivery-package.mjs';
import { spawn } from 'node:child_process';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const OUT = resolve(
	process.argv[2] || join(REPO, '.media-studio', 'artifacts', 'dj-sets-drafts-v2')
);
const PORT = Number(process.argv[3] || 8089);
const REVIEW_ONLY = process.env.DJ_SETS_REVIEW_ONLY === '1';
const APPROVAL_PENDING = process.env.DJ_SETS_APPROVAL_PENDING === '1';

const CATALOG_FILE = join(OUT, 'catalog-v2.json');
const STATE_FILE = join(OUT, 'state-v2.json');
const MANIFEST_FILE = join(OUT, 'manifest-v2.json');
const METADATA_FILE = join(dirname(OUT), 'showrunner-metadata.json');
const CORRECTIONS_FILE = join(OUT, 'corrections.json');
const EDITOR_PAGE = join(HERE, 'dj-sets-editor.html');
const PLAYER_PAGE = join(HERE, 'dj-sets-player.html');
const UI_ASSETS = new Map([
	['/dj-sets-ui.js', join(HERE, 'dj-sets-ui.js')],
	['/dj-sets-runtime.mjs', join(HERE, 'dj-sets-runtime.mjs')],
	['/dj-sets-ui.css', join(HERE, 'dj-sets-ui.css')],
	['/tokens.css', join(REPO, 'src/lib/styles/tokens.css')]
]);

const CORRECTIONS_SCHEMA = 'aimvs-dj-sets-corrections/v1';

const TYPES = {
	'.mp4': 'video/mp4',
	'.m4v': 'video/mp4',
	'.mov': 'video/quicktime',
	'.webm': 'video/webm',
	'.html': 'text/html; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.json': 'application/json',
	'.csv': 'text/csv; charset=utf-8',
	'.jpg': 'image/jpeg',
	'.png': 'image/png',
	'.md': 'text/markdown; charset=utf-8'
};

let catalogWrite = Promise.resolve();
const cloudLibrary = createShowrunnerLibrary({
	out: OUT,
	catalog: () => readJson(CATALOG_FILE),
	admit(item) {
		const result = catalogWrite.then(async () => {
			let catalog = await readJson(CATALOG_FILE);
			const existing = catalog.items.find((entry) => entry.id === item.id ||
				(entry.sha256 === item.sha256 && entry.contentDid === item.contentDid && realFile(entry.path) &&
					statSync(entry.path).mtimeMs === entry.mtimeMs));
			if (existing) {
				if (existing.id !== item.id) {
					const linked = { ...existing, cloudKey: item.cloudKey, bytes: statSync(existing.path).size,
						browserPreview: item.browserPreview };
					catalog = { ...catalog, items: catalog.items.map((entry) => entry.id === linked.id ? linked : entry) };
					item = linked;
				} else {
					catalog = { ...catalog, items: catalog.items.map((entry) => entry.id === item.id ? item : entry) };
				}
			} else {
				catalog = { ...catalog, items: [...catalog.items, item] };
			}
			const temporary = `${CATALOG_FILE}.${randomUUID()}.tmp`;
			try {
				await writeFile(temporary, JSON.stringify(catalog, null, 2) + '\n');
				await rename(temporary, CATALOG_FILE);
			} finally { await rm(temporary, { force: true }); }
			return item;
		});
		catalogWrite = result.catch(() => {});
		return result;
	}
});

function json(res, status, body) {
	res.writeHead(status, {
		'content-type': 'application/json; charset=utf-8',
		'cache-control': 'no-store'
	});
	res.end(JSON.stringify(body));
}

async function readBody(req) {
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > 2 * 1024 * 1024) throw new Error('body too large');
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString('utf8');
}

function serveFile(req, res, file) {
	let info;
	try { info = statSync(file); } catch { return res.writeHead(404).end('not found'); }
	if (!info.isFile()) return res.writeHead(404).end('not found');
	const type = TYPES[extname(file).toLowerCase()] || 'application/octet-stream';
	const headers = {
		'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache',
		'X-Content-Type-Options': 'nosniff'
	};
	let start = 0;
	let end = info.size - 1;
	let status = 200;
	if (req.headers.range) {
		const match = /^bytes=(\d*)-(\d*)$/u.exec(req.headers.range.trim());
		if (!match || (!match[1] && !match[2])) return res.writeHead(416, { 'Content-Range': `bytes */${info.size}` }).end();
		if (!match[1]) {
			const suffix = Number(match[2]);
			if (!Number.isSafeInteger(suffix) || suffix <= 0) return res.writeHead(416, { 'Content-Range': `bytes */${info.size}` }).end();
			start = Math.max(0, info.size - suffix);
		} else {
			start = Number(match[1]);
			end = match[2] ? Math.min(Number(match[2]), end) : end;
		}
		if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= info.size) {
			return res.writeHead(416, { 'Content-Range': `bytes */${info.size}` }).end();
		}
		status = 206;
		headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
	}
	res.writeHead(status, { ...headers, 'Content-Length': Math.max(0, end - start + 1) });
	if (req.method === 'HEAD' || info.size === 0) return res.end();
	const stream = createReadStream(file, { start, end });
	res.on('close', () => stream.destroy());
	stream.on('error', (error) => res.destroy(error));
	stream.pipe(res);
}

/** Catalog paths are the ONLY source media the server will stream. */
let catalogCache = { signature: '', paths: new Map(), previews: new Map(), shaByPath: new Map() };
const fileSignature = (info) => [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':');
function catalogPaths() {
	const stat = statSync(CATALOG_FILE);
	if (fileSignature(stat) !== catalogCache.signature) {
		const catalog = JSON.parse(readFileSync(CATALOG_FILE, 'utf8'));
		const paths = new Map();
		const previews = new Map();
		const shaByPath = new Map();
		for (const item of Array.isArray(catalog.items) ? catalog.items : []) {
			const path = typeof item.path === 'string' ? item.path : item.id;
			if (typeof path !== 'string' || !path) continue;
			if (typeof item.sha256 === 'string') shaByPath.set(item.id, item.sha256);
			try {
				paths.set(resolve(path), realpathSync(path));
			} catch {
				// unreadable catalog entries cannot be streamed anyway
			}
			const preview = item.browserPreview;
			const previewPath = preview ? showrunnerBrowserPreviewPath(OUT, item.cloudKey, item.sha256) : null;
			if (previewPath && preview.path === previewPath) previews.set(previewPath, preview);
		}
		catalogCache = { signature: fileSignature(stat), paths, previews, shaByPath };
	}
	return catalogCache;
}

function isCatalogMedia(requested) {
	const catalog = catalogPaths();
	const path = resolve(requested);
	const preview = catalog.previews.get(path);
	try {
		if (preview) {
			const info = lstatSync(path);
			return info.isFile() && info.size === preview.bytes && info.mtimeMs === preview.mtimeMs &&
				info.ctimeMs === preview.ctimeMs;
		}
		const admitted = catalog.paths.get(path);
		return Boolean(admitted && admitted === realpathSync(requested));
	} catch {
		return false;
	}
}

/** Digest of the catalog item a correction is keyed to (stamped at save). */
function catalogShaFor(itemId) {
	try {
		return catalogPaths().shaByPath.get(itemId);
	} catch {
		return undefined;
	}
}

/**
 * Review corrections — the contract the split-sheet + finalize flow reads.
 *
 * File: `<drafts dir>/corrections.json`, schema `aimvs-dj-sets-corrections/v1`.
 *
 *   { schema, revision, updatedAt,
 *     entries: { [catalog item id (source path)]: {
 *       sha256?, creatorName?, creatorDid?, contentDid?, label?, artist?, genre?, tags?,
 *       brandingLabel?, brandingCatalog?, brandingStation?, brandingCredits?,
 *       isrc?, bpm?, key?, note?,
 *       flaggedForReview?: boolean,
 *       review?: { state: 'sent_back'|'resolved', reason?, at },
 *       updatedAt } } }
 *
 * Overlay order for any consumer (split sheet, finalize, delivery):
 *   catalog item → analysis (U2 enrichment) → corrections (this file).
 * A split sheet MUST take `creatorName` / `creatorDid` from the correction when
 * present; `creator_did` flows into the Registry integer-share file and the DID
 * binding gate. Corrections are keyed by the source path and the server stamps
 * the catalog item's `sha256` at save time, so a digest change is visible: if
 * the item's sha256 differs from the recorded one, treat the correction as
 * stale (`did_doc_sha_mismatch`) instead of applying it silently to different
 * bytes.
 */
const CORRECTION_TEXT_LIMITS = {
	sha256: 64,
	creatorName: 300,
	creatorDid: 300,
	contentDid: 300,
	label: 200,
	artist: 300,
	genre: 120,
	brandingLabel: 200,
	brandingCatalog: 80,
	brandingStation: 120,
	brandingCredits: 500,
	isrc: 32,
	key: 32,
	note: 2000
};

function cleanText(value, max) {
	if (typeof value !== 'string') return undefined;
	const text = value.trim();
	return text ? text.slice(0, max) : '';
}

function cleanCorrection(value) {
	if (value === null) return null;
	if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
	const next = {};
	for (const [field, max] of Object.entries(CORRECTION_TEXT_LIMITS)) {
		if (field in value) {
			const text = cleanText(value[field], max);
			if (text !== undefined) next[field] = text;
		}
	}
	if ('tags' in value) {
		const tags = Array.isArray(value.tags)
			? value.tags
			: typeof value.tags === 'string'
				? value.tags.split(',')
				: [];
		next.tags = tags
			.map((tag) => (typeof tag === 'string' ? tag.trim().slice(0, 64) : ''))
			.filter(Boolean)
			.slice(0, 32);
	}
	if ('bpm' in value) {
		const bpm = Number(value.bpm);
		if (Number.isFinite(bpm) && bpm >= 20 && bpm <= 400) next.bpm = bpm;
	}
	if ('flaggedForReview' in value) next.flaggedForReview = value.flaggedForReview === true;
	if ('review' in value) {
		if (value.review === null) next.review = null;
		else if (value.review && typeof value.review === 'object') {
			const state = value.review.state === 'resolved' ? 'resolved' : 'sent_back';
			const reason = cleanText(value.review.reason, 500);
			next.review = {
				state,
				...(reason ? { reason } : {}),
				at: new Date().toISOString()
			};
		}
	}
	if (Object.keys(next).length === 0) return undefined;
	next.updatedAt = new Date().toISOString();
	return next;
}

async function readCorrections() {
	try {
		const parsed = JSON.parse(await readFile(CORRECTIONS_FILE, 'utf8'));
		return {
			schema: CORRECTIONS_SCHEMA,
			revision: Number(parsed?.revision) || 0,
			updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : null,
			entries: parsed?.entries && typeof parsed.entries === 'object' ? parsed.entries : {}
		};
	} catch (error) {
		if (error?.code === 'ENOENT') {
			return { schema: CORRECTIONS_SCHEMA, revision: 0, updatedAt: null, entries: {} };
		}
		throw error;
	}
}

async function writeCorrections(store) {
	const tmp = `${CORRECTIONS_FILE}.${randomUUID()}.tmp`;
	await writeFile(tmp, `${JSON.stringify(store, null, 2)}\n`);
	await rename(tmp, CORRECTIONS_FILE);
}


let correctionWrite = Promise.resolve();
function saveCorrections(body) {
	const operation = correctionWrite.then(async () => {
	const current = await readCorrections();
	const expected = Number(body.revision);
	if (!Number.isInteger(expected) || expected !== current.revision) {
		return { status: 409, body: {
			ok: false,
			error: 'corrections_revision_mismatch',
			revision: current.revision,
			entries: current.entries
		} };
	}
	const entries = { ...current.entries };
	for (const [itemId, value] of Object.entries(body.entries)) {
		if (typeof itemId !== 'string' || itemId.length === 0 || itemId.length > 4096) {
			return { status: 400, body: { ok: false, error: 'invalid_corrections' } };
		}
		const clean = cleanCorrection(value);
		if (clean === null) delete entries[itemId];
		else if (clean) {
			// The server owns the digest: it is the drift oracle, never
			// a client-supplied claim.
			const sha256 = catalogShaFor(itemId);
			delete clean.sha256;
			entries[itemId] = {
				...(entries[itemId] || {}),
				...clean,
				...(sha256 ? { sha256 } : {})
			};
		}
	}
	const next = {
		schema: CORRECTIONS_SCHEMA,
		revision: current.revision + 1,
		updatedAt: new Date().toISOString(),
		entries
	};
	await writeCorrections(next);
	return { status: 200, body: {
		ok: true,
		revision: next.revision,
		updatedAt: next.updatedAt,
		entries: next.entries
	} };
	});
	correctionWrite = operation.catch(() => {});
	return operation;
}

function compDraftPath(compId, review = false) {
	if (!/^comp-\d{2}$/u.test(compId)) return null;
	const root = review ? join(OUT, 'review-renders') : OUT;
	return join(root, compId, `dj-sets-${compId}-v2.mp4`);
}

// Bounded immutable file snapshots: replacements and in-place edits invalidate.
const jsonCache = new Map();
async function readJson(file) {
	let info;
	try { info = await stat(file); } catch (error) {
		if (error.code === 'ENOENT') { jsonCache.delete(file); return null; }
		throw error;
	}
	const signature = fileSignature(info);
	const cached = jsonCache.get(file);
	if (cached?.signature === signature) return cached.value;
	const value = JSON.parse(await readFile(file, 'utf8'));
	if (fileSignature(await stat(file)) === signature) {
		jsonCache.delete(file);
		jsonCache.set(file, { signature, value });
		if (jsonCache.size > 128) jsonCache.delete(jsonCache.keys().next().value);
	}
	return value;
}

const cleanTitle = (value) => (typeof value === 'string' ? value.trim().slice(0, 200) : '');

function normalizeComp(comp, catalog, { preview = false } = {}) {
	if (!comp || !/^comp-\d{2}$/u.test(comp.id) || typeof comp.name !== 'string') throw new Error('invalid_comp');
	const targetFrames = comp.targetMinutes === undefined ? undefined : targetFramesForMinutes(comp.targetMinutes);
	if (targetFrames === null) throw new Error('invalid_target_runtime');
	let lookup = catalogKinds.get(catalog);
	if (!lookup) {
		lookup = new Map(catalog.items.map(({ id, kind }) => [id, kind]));
		catalogKinds.set(catalog, lookup);
	}
	const items = comp.items ?? comp.clipIds?.map((id) => ({ id, kind: 'clip' }));
	if (!Array.isArray(items) || items.some((entry) => !entry ||
		!['clip', 'bumper'].includes(entry.kind) || lookup.get(entry.id) !== entry.kind ||
		(entry.role !== undefined && (entry.kind !== 'bumper' || !['intro', 'end', 'premiere'].includes(entry.role))))) {
		throw new Error('invalid_playlist_item');
	}
	const clipIds = items.filter(({ kind }) => kind === 'clip').map(({ id }) => id);
	if (new Set(clipIds).size !== clipIds.length) throw new Error('duplicate_program_video');
	const bookends = comp.bookends;
	const validStationCue = (id) => id === null || (typeof id === 'string' && lookup.get(id) === 'bumper');
	if (bookends !== undefined && (!bookends || typeof bookends !== 'object' || Array.isArray(bookends) ||
		!catalog.programmeMedia || !validStationCue(bookends.intro) || !validStationCue(bookends.end) ||
		(bookends.intro !== null && bookends.intro === bookends.end))) {
		throw new Error('invalid_station_bookends');
	}
	const choices = comp.premiereChoices;
	if (choices !== undefined && (!choices || typeof choices !== 'object' || Array.isArray(choices))) {
		throw new Error('invalid_premiere_choices');
	}
	const premiereChoices = Object.fromEntries(Object.entries(choices ?? {}).filter(([clipId]) => clipIds.includes(clipId)));
	if (Object.values(premiereChoices).some((id) => !catalog.programmeMedia?.premiereIds.includes(id))) {
		throw new Error('invalid_premiere_choice');
	}
	return {
		id: comp.id, name: comp.name, title: cleanTitle(comp.title), clipIds,
		...(targetFrames === undefined ? {} : { targetMinutes: targetFrames / (DJ_SETS_FPS * 60) }),
		...(comp.items ? { items: items.map(({ id, kind, role }) => ({ id, kind, ...(role ? { role } : {}) })) } : {}),
		...(comp.explicitStationCues === true || items.some(({ role }) => role) ? { explicitStationCues: true } : {
			...(Object.keys(premiereChoices).length ? { premiereChoices } : {}),
			...(bookends ? { bookends: { intro: bookends.intro, end: bookends.end } } : {})
		}),
		...(preview && comp.rotateBumpers === true ? { rotateBumpers: true } : {})
	};
}

let preparedInputs;
let preparedSources;
const catalogKinds = new WeakMap();
async function programmingInputs() {
	const [catalog, manifest, metadata] = await Promise.all(
		[CATALOG_FILE, MANIFEST_FILE, METADATA_FILE].map(readJson)
	);
	if (!preparedSources || catalog !== preparedSources.catalog || manifest !== preparedSources.manifest || metadata !== preparedSources.metadata) {
		const next = { catalog, manifest, metadata };
		preparedInputs = prepareProgrammingInputs(next);
		preparedSources = next;
	}
	return preparedInputs;
}

function currentPlan(comp, inputs) {
	if (comp.explicitStationCues && comp.items?.length === 0) {
		return { plan: null, refusal: { code: 'compilation_empty', message: 'Add a cue to start the timeline.', detail: {} } };
	}
	try {
		return { plan: compileProgram(comp, inputs), refusal: null };
	} catch (error) {
		return { plan: null, refusal: {
			code: error.code ?? 'compilation_plan_invalid',
			message: error.message,
			detail: error.detail ?? {}
		} };
	}
}

async function readRenderedPlan(compId, review = false) {
	const draft = compDraftPath(compId, review);
	if (!draft) return { rendered: false, plan: null };
	const dir = dirname(draft);
	// Removable-volume renders can be staged by a worker with volume access.
	// The editor exposes playback after the verified artifacts reach its workspace.
	if (review && !lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
		return { rendered: false, plan: null };
	}
	if (!realFile(draft)) return { rendered: false, plan: null };
	const [plan, evidence] = await Promise.all([
		readJson(join(dir, 'render-plan.json')), readJson(join(dir, 'compilation.json'))
	]);
	const stat = statSync(draft);
	const verified = plan?.digest && evidence?.planDigest === plan.digest &&
		evidence?.artifact?.bytes === stat.size && evidence.artifact.mtimeMs === stat.mtimeMs &&
		evidence.totalFrames === plan.totalFrames && evidence.targetFrames === plan.targetFrames;
	return {
		rendered: true,
		plan: verified ? plan : null,
		audioMix: verified ? (evidence.audioMix ?? {}) : {},
		artifact: verified ? { bytes: stat.size, mtimeMs: stat.mtimeMs } : null
	};
}

async function readMaster(compId, rendered, target = 'broadcast', review = false) {
	const { plan, artifact, audioMix } = rendered;
	const draft = compDraftPath(compId, review);
	if (!draft || !plan) return null;
	const suffix = target === 'publication' ? 'mastered' : 'mastered-broadcast';
	const master = join(dirname(draft), `dj-sets-${compId}-${suffix}.mp4`);
	if (!realFile(master)) return null;
	const report = await readJson(join(review ? join(OUT, 'review-renders') : OUT, `mastering-report-${target}-${compId}.json`));
	const entry = report?.comps?.find(({ comp }) => comp === compId);
	const masterStat = statSync(master);
	const targetLufs = target === 'publication' ? -14 : BROADCAST_MASTER.integratedLufs;
	const profileCurrent = target !== 'broadcast' || report?.profile === BROADCAST_MASTER.id;
	const peakCeiling = target === 'broadcast' && profileCurrent ? BROADCAST_MASTER.truePeakDbtp : -1;
	const binding = entry?.renderArtifact;
	const bound = binding && artifact && binding.planDigest === plan.digest &&
		binding.bytes === artifact.bytes && binding.mtimeMs === artifact.mtimeMs &&
		JSON.stringify(binding.audioMix) === JSON.stringify(audioMix) && entry.mtimeMs === masterStat.mtimeMs;
	if ((binding && !bound) || entry?.planDigest !== plan.digest || entry.output !== master ||
		masterStat.mtimeMs < statSync(draft).mtimeMs ||
		entry.bytes !== masterStat.size || !/^[a-f0-9]{64}$/u.test(entry.sha256) ||
		entry.frames !== plan.totalFrames || entry.fps !== plan.fps ||
		!Number.isFinite(entry.verified_i) || Math.abs(entry.verified_i - targetLufs) > 0.5 ||
		!Number.isFinite(entry.verified_tp) || entry.verified_tp > peakCeiling) return null;
	return {
		path: master, integratedLufs: entry.verified_i, truePeakDbtp: entry.verified_tp,
		bound: Boolean(bound), profileCurrent, videoMode: report.video, sha256: entry.sha256,
		bytes: masterStat.size, mtimeMs: masterStat.mtimeMs, dev: masterStat.dev, ino: masterStat.ino
	};
}

async function auditStateProgramming(state, inputs, plans = null) {
	const rows = state.comps.map((draft) => ({
		compId: draft.id,
		draft,
		...(plans?.get(draft.id) ?? currentPlan(draft, inputs))
	}));
	const provenance = await loadStationEvidence(inputs.catalog, state.comps, rows.map(({ plan }) => plan), readJson);
	const audit = auditProgramming(rows, { ...inputs, provenance });
	const planRefusals = rows.filter(({ refusal }) => refusal && refusal.code !== 'compilation_empty').map(({ compId, refusal }) => ({ compId, ...refusal }));
	return { ...audit, ok: audit.ok && !planRefusals.length, revision: state.revision, planRefusals };
}

const blockersFor = (audit, comps) => audit.issues.filter(({ compIds }) => compIds.some((id) => comps.includes(id)));

function sourceProblems(plan, catalog) {
	if (!plan) return [];
	const items = new Map(catalog.items.map((item) => [item.id, item]));
	const used = new Set(plan.segments.filter(({ kind }) => kind === 'clip' || kind === 'bumper').map(({ id }) => id));
	return [...used].flatMap((id) => {
		const item = items.get(id);
		if (item && Number.isFinite(item.durationSeconds) && item.durationSeconds > 0 && realFile(item.path)) return [];
		return [{ code: 'render_source_not_readable', id, message: `Replace the unreadable source: ${item?.name ?? id}.` }];
	});
}

async function planStatus() {
	const [state, inputs, corrected] = await Promise.all([readJson(STATE_FILE), programmingInputs(), readCorrections()]);
	const comps = await Promise.all(state.comps.map(async (comp) => {
		const { plan, refusal } = currentPlan(comp, inputs);
		const previous = await readRenderedPlan(comp.id);
		const { rendered, plan: renderedPlan } = previous;
		const [master, renderJob, reviewRender] = await Promise.all([
			readMaster(comp.id, previous), activeRender(comp.id), readRenderedPlan(comp.id, true)
		]);
		const reviewMaster = reviewRender.plan ? await readMaster(comp.id, reviewRender, 'broadcast', true) : null;
		const runtimeSeconds = plan ? plan.totalFrames / plan.fps : null;
		return {
			compId: comp.id, name: comp.name, title: cleanTitle(comp.title),
			runtimeSeconds, targetSeconds: runtimeSeconds, plan, refusal, rendered, renderedPlan,
			technicalIssues: sourceProblems(plan, inputs.catalog),
			deliveryReadiness: assessDeliveryPackage(plan, inputs.catalog, corrected.entries),
			renderJob,
			reviewRender: reviewRender.plan && {
				plan: reviewRender.plan, matchesCurrent: plan?.digest === reviewRender.plan.digest,
				master: reviewMaster?.profileCurrent ? {
					integratedLufs: reviewMaster.integratedLufs, truePeakDbtp: reviewMaster.truePeakDbtp, bound: reviewMaster.bound
				} : null
			},
			broadcastMaster: master && {
				integratedLufs: master.integratedLufs, truePeakDbtp: master.truePeakDbtp, profileCurrent: master.profileCurrent, bound: master.bound
			},
			matchesRender: Boolean(plan && plan.digest === renderedPlan?.digest),
			planned: Boolean(plan), exact: renderedPlan ? renderedPlan.totalFrames === renderedPlan.targetFrames : null,
			usedSeconds: plan?.sourceSeconds ?? (refusal?.detail.usedFrames ?? 0) / 30,
			fillSeconds: 0,
			over: false
		};
	}));
	const programming = await auditStateProgramming(state, inputs, new Map(comps.map(({ compId, plan, refusal }) => [compId, { plan, refusal }])));
	return { schema: 'aimvs-editor-plan-status/v1', revision: state.revision, fps: 30, reviewOnly: REVIEW_ONLY, approvalPending: APPROVAL_PENDING, comps, programming };
}

let stateWrite = Promise.resolve();
function queueStateWrite(write) {
	const operation = stateWrite.then(write);
	stateWrite = operation.catch(() => {});
	return operation;
}

async function writeState(current, comps) {
	const next = { ...current, revision: current.revision + 1, comps };
	const tmp = `${STATE_FILE}.${randomUUID()}.tmp`;
	try {
		await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`);
		await rename(tmp, STATE_FILE);
	} finally {
		await rm(tmp, { force: true });
	}
	return next.revision;
}

function createCompilation(body) {
	return queueStateWrite(async () => {
		const title = typeof body?.title === 'string' ? body.title.trim() : '';
		if (!title || title.length > 200 || !Number.isSafeInteger(body?.revision)) {
			return { status: 400, body: { ok: false, error: 'invalid_compilation_title_or_revision' } };
		}
		const current = await readJson(STATE_FILE);
		if (body.revision !== current.revision) {
			return { status: 409, body: { ok: false, error: 'state_revision_mismatch', revision: current.revision } };
		}
		const number = Math.max(0, ...current.comps.map(({ id }) => Number(id.slice(5)))) + 1;
		if (number > 99) {
			return { status: 409, body: { ok: false, error: 'compilation_capacity_exhausted', message: 'This lineup has reached its 99-compilation limit.' } };
		}
		const compilation = {
			id: `comp-${String(number).padStart(2, '0')}`, name: title, title,
			clipIds: [], items: [], explicitStationCues: true
		};
		const revision = await writeState(current, [...current.comps, compilation]);
		return { status: 201, body: { ok: true, revision, compilation } };
	});
}

function saveState(body) {
	return queueStateWrite(async () => {
		const [current, catalog] = await Promise.all([readJson(STATE_FILE), readJson(CATALOG_FILE)]);
		const autosave = Array.isArray(body.updates);
		if (!autosave && body.revision !== current.revision) {
			return { status: 409, body: { ok: false, error: 'state_revision_mismatch', revision: current.revision } };
		}
		let comps;
		let updatedIds;
		try {
			if (autosave) {
				if (!Number.isSafeInteger(body.revision) || !body.updates.length || body.updates.length > current.comps.length) {
					throw new Error('invalid_state_updates');
				}
				const saved = new Map(current.comps.map((comp) => [comp.id, comp]));
				const updates = new Map();
				const conflicts = [];
				for (const entry of body.updates) {
					const comp = normalizeComp(entry?.after, catalog);
					const before = saved.get(comp.id);
					if (!before || entry?.before?.id !== comp.id || updates.has(comp.id)) throw new Error('invalid_state_updates');
					if (JSON.stringify(entry.before) !== JSON.stringify(before)) conflicts.push({ id: comp.id, latest: before });
					updates.set(comp.id, comp);
				}
				if (conflicts.length) return { status: 409, body: { ok: false, error: 'state_edit_conflict', revision: current.revision, conflicts } };
				updatedIds = new Set(updates.keys());
				comps = current.comps.map((comp) => updates.get(comp.id) ?? comp);
			} else {
				comps = body.comps.map((comp) => normalizeComp(comp, catalog));
			}
			const key = (comp) => JSON.stringify([comp.items ?? comp.clipIds, comp.bookends]);
			const previous = new Map(current.comps.map((comp) => [comp.id, key(comp)]));
			const sources = new Map(catalog.items.map((item) => [item.id, item]));
			for (const comp of comps) {
				const order = comp.items ?? comp.clipIds;
				if (key(comp) === previous.get(comp.id)) continue;
				const bookends = Object.values(comp.bookends ?? {}).filter(Boolean);
				const ids = [...order.map((entry) => typeof entry === 'string' ? entry : entry.id), ...bookends];
				for (const id of ids) {
					const source = sources.get(id);
					if (!source || !realFile(source.path) || !Number.isFinite(source.durationSeconds) || source.durationSeconds <= 0) {
						throw new Error(`playlist_source_unreadable: ${source?.name ?? 'Unknown source'}`);
					}
				}
			}
			const previousIds = new Set(current.comps.map(({ id }) => id));
			if (comps.length !== previousIds.size || comps.some(({ id }) => !previousIds.delete(id))) {
				throw new Error('invalid_comp_set');
			}
			const clips = comps.flatMap(({ clipIds }) => clipIds);
			if (new Set(clips).size !== clips.length) throw new Error('duplicate_program_video');
		} catch (error) {
			return { status: 400, body: { ok: false, error: error.message } };
		}
		const revision = await writeState(current, comps);
		return { status: 200, body: { ok: true, revision,
			...(updatedIds ? { saved: comps.filter(({ id }) => updatedIds.has(id)) } : {}) } };
	});
}

// Carry authored gains with the source segment when edits move its programme clock.
function carryAudioMix(previous, plan) {
	const gains = new Map();
	const occurrences = new Map();
	const keyFor = (segment) => [segment.id, segment.kind, segment.role ?? '', segment.sourceStartFrame ?? 0, segment.frameCount].join(':');
	for (const segment of previous.plan?.segments ?? []) {
		const key = keyFor(segment);
		const occurrence = occurrences.get(key) ?? 0;
		occurrences.set(key, occurrence + 1);
		const gain = previous.audioMix?.[String(segment.startFrame)];
		if (Number.isFinite(gain) && gain >= -24 && gain <= 8) gains.set(key + ':' + occurrence, gain);
	}
	occurrences.clear();
	const gainByStartFrame = {};
	for (const segment of plan.segments) {
		const key = keyFor(segment);
		const occurrence = occurrences.get(key) ?? 0;
		occurrences.set(key, occurrence + 1);
		const gain = gains.get(key + ':' + occurrence);
		if (gain) gainByStartFrame[String(segment.startFrame)] = gain;
	}
	return { planDigest: plan.digest, gainByStartFrame };
}

const RENDER_JOB_SCHEMA = 'aimvs-render-job/v1';

function renderSteps(compId, { audio, video, target, digest, revision, review = false, reuseRender = false, reuseMaster = false }) {
	const steps = reuseRender ? [] : [
		{
			command: process.execPath,
			args: ['--import', 'tsx', join(REPO, 'scripts', 'dj-sets-render-state.mts'), '--comp', compId, '--plan-digest', digest, '--revision', String(revision), ...(review ? ['--review'] : [])],
			display: `npx tsx scripts/dj-sets-render-state.mts --comp ${compId}${review ? ' --review' : ''}`
		}
	];
	if ((audio || video) && !reuseMaster) {
		const mode = video ? 'reencode' : 'copy';
		steps.push({
			command: process.execPath,
			args: [
				'--import', 'tsx',
				join(REPO, 'scripts', 'dj-sets-master.mts'),
				'--comp',
				compId,
				'--plan-digest', digest,
				'--revision', String(revision),
				'--target',
				target,
				'--video',
				mode,
				...(review ? ['--review'] : [])
			],
			display: `npx tsx scripts/dj-sets-master.mts --comp ${compId} --target ${target} --video ${mode}${review ? ' --review' : ''}`
		});
	}
	return steps;
}

/**
 * Detached serial runner. One job runs every selected comp in order; a refusal
 * is written to the job log and the remaining comps still run. Exit is non-zero
 * if any failed. The runner identity lets a restarted editor recover the job.
 */
const JOB_RUNNER = `const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const job = JSON.parse(process.argv[1]);
const log = fs.openSync(job.logFile, 'a');
const write = (line) => fs.writeSync(log, line + '\\n');
write('# ' + job.schema + ' ' + job.at + ' comps=' + job.comps.join(',') + ' pid=' + process.pid);
const failed = [];
const failedRender = new Set();
for (const step of job.steps) {
	if (failedRender.has(step.compId)) continue;
	write('$ ' + step.display);
	const result = spawnSync(step.command, step.args, { cwd: job.cwd, stdio: ['ignore', log, log], env: process.env });
	if (result.status !== 0) {
		failed.push(step.compId);
		failedRender.add(step.compId);
		write('# refused ' + step.compId + ' exit=' + (result.status || 1));
	}
}
write('# done ' + new Date().toISOString() + (failed.length ? ' failed=' + failed.join(',') : ' ok'));
process.exit(failed.length ? 1 : 0);
`;

const activeRenders = new Map();

async function activeRender(compId) {
	const current = activeRenders.get(compId);
	if (!current) return null;
	if (current.local) return { log: current.log, status: 'running' };
	const evidence = await inspectRenderJob(join(OUT, current.log));
	if (evidence.status === 'running') return { log: current.log, status: 'running' };
	if (activeRenders.get(compId) === current) activeRenders.delete(compId);
	return null;
}

function runDetached(job, release) {
	const child = spawn(process.execPath, ['-e', JOB_RUNNER, JSON.stringify(job)], {
		cwd: job.cwd,
		detached: true,
		stdio: 'ignore',
		env: { ...process.env, DJ_SETS_OUT: OUT }
	});
	child.once('exit', release);
	child.once('error', (error) => {
		release();
		void writeFile(job.logFile, `# done ${new Date().toISOString()} failed=spawn_${error.code || 'unknown'}\n`).catch((failure) => console.error(failure));
	});
	child.unref();
}

async function main() {
	for (const [compId, log] of await recoverActiveJobs(OUT)) activeRenders.set(compId, { log, local: false });
	http
		.createServer(async (req, res) => {
			try {
				const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
				const pathname = decodeURIComponent(url.pathname);
				const method = req.method || 'GET';
				if (REVIEW_ONLY && !['GET', 'HEAD'].includes(method) && pathname !== '/api/plan') {
					return json(res, 403, { ok: false, error: 'proposal_read_only' });
				}
				const allowedHosts = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
				if (!allowedHosts.has(req.headers.host)) return json(res, 403, { ok: false, error: 'editor_host_mismatch' });
				const origin = req.headers.origin;
				if (!['GET', 'HEAD'].includes(method) && origin &&
					!new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]).has(origin)) {
					return json(res, 403, { ok: false, error: 'editor_origin_mismatch' });
				}

				// --- Pages --------------------------------------------------
				if (
					(method === 'GET' || method === 'HEAD') &&
					(pathname === '/' || pathname === '/editor' || pathname === '/editor.html')
				) {
					return serveFile(req, res, EDITOR_PAGE);
				}
				if (
					(method === 'GET' || method === 'HEAD') &&
					(pathname === '/player' || pathname === '/player.html')
				) {
					return serveFile(req, res, PLAYER_PAGE);
				}

				if (['GET', 'HEAD'].includes(method) && UI_ASSETS.has(pathname)) return serveFile(req, res, UI_ASSETS.get(pathname));

				// --- JSON API ----------------------------------------------
				if (pathname === '/api/showrunner-library' && method === 'GET') {
					const q = (url.searchParams.get('q') ?? '').trim();
					const kind = url.searchParams.get('kind') ?? '';
					const offset = Number(url.searchParams.get('offset') ?? 0);
					if (q.length > 300 || !['', 'clip', 'bumper'].includes(kind) || !Number.isSafeInteger(offset) || offset < 0) {
						return json(res, 400, { ok: false, error: 'showrunner_library_query_invalid' });
					}
					return json(res, 200, { ok: true,
						...(await cloudLibrary.list({ q, kind, offset, cacheOnly: url.searchParams.get('cache') === '1',
							published: url.searchParams.get('published') === '1' })) });
				}
				if (pathname === '/api/showrunner-library/download' && ['GET', 'POST'].includes(method)) {
					const key = url.searchParams.get('key') ?? '';
					if (!/^[a-f0-9]{64}$/u.test(key)) return json(res, 400, { ok: false, error: 'showrunner_library_key_invalid' });
					const job = method === 'POST' ? await cloudLibrary.start(key) : cloudLibrary.getJob(key);
					if (!job) return json(res, 404, { ok: false, error: 'showrunner_library_job_missing' });
					return json(res, 200, { ok: true, job });
				}
				if (pathname === '/api/catalog' && method === 'GET') {
					return json(res, 200, replacementCatalog(await programmingInputs()));
				}
				if (pathname === '/api/manifest' && method === 'GET') {
					try {
						return json(res, 200, await readJson(MANIFEST_FILE));
					} catch (error) {
						if (error?.code === 'ENOENT')
							return json(res, 404, { ok: false, error: 'manifest_missing' });
						throw error;
					}
				}
				if (pathname === '/api/state' && method === 'GET') {
					return json(res, 200, await readJson(STATE_FILE));
				}
				if (pathname === '/api/compilations' && method === 'POST') {
					let body;
					try {
						body = JSON.parse(await readBody(req));
					} catch {
						return json(res, 400, { ok: false, error: 'invalid_json' });
					}
					const result = await createCompilation(body);
					return json(res, result.status, result.body);
				}
				if (pathname === '/api/state' && method === 'PUT') {
					let body;
					try {
						body = JSON.parse(await readBody(req));
					} catch {
						return json(res, 400, { ok: false, error: 'invalid_json' });
					}
					if (!body || Array.isArray(body.comps) === Array.isArray(body.updates))
						return json(res, 400, { ok: false, error: 'invalid_state' });
					const result = await saveState(body);
					return json(res, result.status, result.body);
				}
				if (pathname === '/api/programming-audit' && method === 'GET') {
					const [state, inputs] = await Promise.all([readJson(STATE_FILE), programmingInputs()]);
					return json(res, 200, await auditStateProgramming(state, inputs));
				}
				if (pathname === '/api/operator-actions' && method === 'GET') {
					return json(res, 200, { schema: 'aimvs-dj-sets-operator-actions/v1', actions: DJ_SETS_OPERATOR_ACTIONS });
				}
				if (pathname === '/api/plan' && method === 'GET') {
					return json(res, 200, await planStatus());
				}
				if (pathname === '/api/plan' && method === 'POST') {
					let comp;
					let expectedRevision;
					let expectedCompilation;
					const [state, inputs, corrected] = await Promise.all([readJson(STATE_FILE), programmingInputs(), readCorrections()]);
					try {
						const body = JSON.parse(await readBody(req));
						comp = normalizeComp(body, inputs.catalog, { preview: true });
						expectedRevision = body.expectedRevision;
						expectedCompilation = body.expectedCompilation;
						if (expectedRevision !== undefined && !Number.isSafeInteger(expectedRevision)) throw new Error('preview_revision_invalid');
					} catch (error) {
						return json(res, 400, { ok: false, error: error.message });
					}
					if (expectedRevision !== undefined && expectedRevision !== state.revision &&
						(!expectedCompilation || JSON.stringify(expectedCompilation) !==
							JSON.stringify(state.comps.find(({ id }) => id === comp.id)))) {
						return json(res, 409, { ok: false, error: 'state_revision_mismatch', revision: state.revision });
					}
					const preview = currentPlan(comp, inputs);
					const replacing = state.comps.some(({ id }) => id === comp.id);
					const comps = replacing ? state.comps.map((saved) => saved.id === comp.id ? comp : saved) : [...state.comps, comp];
					const audit = await auditStateProgramming({ ...state, comps }, inputs, new Map([[comp.id, preview]]));
					const issues = blockersFor(audit, [comp.id]);
					return json(res, 200, {
						...preview, revision: state.revision,
						technicalIssues: sourceProblems(preview.plan, inputs.catalog),
						programming: { ok: !preview.refusal && issues.length === 0, issues },
						deliveryReadiness: assessDeliveryPackage(preview.plan, inputs.catalog, corrected.entries)
					});
				}
				if (pathname === '/api/corrections' && method === 'GET') {
					return json(res, 200, await readCorrections());
				}
				if (pathname === '/api/corrections' && method === 'PUT') {
					let body;
					try {
						body = JSON.parse(await readBody(req));
					} catch {
						return json(res, 400, { ok: false, error: 'invalid_json' });
					}
					if (
						!body ||
						typeof body !== 'object' ||
						!body.entries ||
						typeof body.entries !== 'object' ||
						Array.isArray(body.entries)
					) {
						return json(res, 400, { ok: false, error: 'invalid_corrections' });
					}
					const result = await saveCorrections(body);
					return json(res, result.status, result.body);
				}
				if (pathname === '/api/showrunner-playlist' && method === 'GET') {
					const compId = url.searchParams.get('compId');
					const revision = url.searchParams.get('revision');
					const digest = url.searchParams.get('digest');
					const format = url.searchParams.get('format') ?? 'json';
					if (!/^comp-\d{2}$/u.test(compId ?? '') || !/^\d+$/u.test(revision ?? '') ||
						!/^[a-f0-9]{64}$/u.test(digest ?? '') || !['json', 'csv'].includes(format)) {
						return json(res, 400, { ok: false, error: 'showrunner_playlist_request_invalid' });
					}
					const [state, inputs, corrected] = await Promise.all([readJson(STATE_FILE), programmingInputs(), readCorrections()]);
					if (Number(revision) !== state.revision) {
						return json(res, 409, { ok: false, error: 'state_revision_mismatch', revision: state.revision });
					}
					const comp = state.comps.find(({ id }) => id === compId);
					if (!comp) return json(res, 404, { ok: false, error: 'comp_not_in_state' });
					const { plan, refusal } = currentPlan(comp, inputs);
					if (!plan) return json(res, 422, { ok: false, error: refusal.code, message: refusal.message });
					if (plan.digest !== digest) return json(res, 409, { ok: false, error: 'delivery_plan_changed' });
					try {
						const selection = buildRegisteredTrackList(plan, inputs.catalog, corrected.entries);
						if (format === 'json') {
							let wheel = null;
							if (url.searchParams.get('handoff') === '1') {
								const production = await readRenderedPlan(compId);
								const review = await readRenderedPlan(compId, true);
								const exactProduction = production.plan?.digest === digest ? await readMaster(compId, production) : null;
								const exactReview = review.plan?.digest === digest ? await readMaster(compId, review, 'broadcast', true) : null;
								const master = exactProduction?.profileCurrent && exactProduction.bound ? exactProduction :
									exactReview?.profileCurrent && exactReview.bound ? exactReview : null;
								if (!master) return json(res, 409, { ok: false, error: 'delivery_master_not_current',
									message: 'Render the current saved order with the house mastering profile before preparing its handoff.' });
								wheel = { path: master.path, sha256: master.sha256, bytes: master.bytes,
									integratedLufs: master.integratedLufs, truePeakDbtp: master.truePeakDbtp };
							}
							return json(res, 200, {
								ok: true, schema: 'aimvs-showrunner-track-list/v1', compId, revision: state.revision,
								title: plan.title, correctionsRevision: corrected.revision, planDigest: plan.digest, fps: plan.fps,
								totalFrames: plan.totalFrames, ...selection, ...(wheel ? { wheel } : {})
							});
						}
						res.writeHead(200, {
							'content-type': 'text/csv; charset=utf-8',
							'content-disposition': `attachment; filename="${compId}-showrunner-playlist.csv"`,
							'cache-control': 'no-store'
						});
						return res.end(showrunnerPlaylistCsv(plan.title, selection.entries));
					} catch (error) {
						if (!(error instanceof DeliveryPackageError)) throw error;
						return json(res, 409, { ok: false, error: error.code, message: error.message });
					}
				}
				if (pathname === '/api/delivery-package' && method === 'POST') {
					let body;
					try { body = JSON.parse(await readBody(req)); } catch {
						return json(res, 400, { ok: false, error: 'invalid_json' });
					}
					if (!/^comp-\d{2}$/u.test(body?.compId) || !Number.isSafeInteger(body?.revision)) {
						return json(res, 400, { ok: false, error: 'delivery_package_request_invalid' });
					}
					const { compId, revision, expectedDigest } = body;
					if (expectedDigest !== undefined && !/^[a-f0-9]{64}$/u.test(expectedDigest)) {
						return json(res, 400, { ok: false, error: 'delivery_plan_digest_invalid' });
					}
					if (APPROVAL_PENDING) return json(res, 409, { ok: false, error: 'running_order_approval_pending' });
					const running = await activeRender(compId);
					if (running) return json(res, 409, { ok: false, error: 'render_already_running', ...running });
					const [state, inputs, corrected] = await Promise.all([readJson(STATE_FILE), programmingInputs(), readCorrections()]);
					if (state.revision !== revision) return json(res, 409, { ok: false, error: 'state_revision_mismatch', revision: state.revision });
					const comp = state.comps.find(({ id }) => id === compId);
					if (!comp) return json(res, 404, { ok: false, error: 'comp_not_in_state' });
					const current = currentPlan(comp, inputs);
					if (expectedDigest !== undefined && expectedDigest !== current.plan?.digest) {
						return json(res, 409, { ok: false, error: 'delivery_plan_changed' });
					}
					const rendered = await readRenderedPlan(compId);
					const master = await readMaster(compId, rendered);
					if (!current.plan?.productionMedia || current.plan.digest !== rendered.plan?.digest || !master?.profileCurrent) {
						return json(res, 409, { ok: false, error: 'delivery_master_not_current', message: 'Render and master the saved running order for broadcast first.' });
					}
					try {
						const issues = blockersFor(await auditStateProgramming(state, inputs), [compId]);
						if (issues.length) return json(res, 409, {
							ok: false, error: 'programming_audit_failed',
							message: 'Resolve the station programming findings before preparing this wheel.', issues
						});
						const result = await prepareDeliveryPackage({
							out: OUT, compId, revision, correctionsRevision: corrected.revision,
							plan: current.plan, catalog: inputs.catalog, corrections: corrected.entries, master
						});
						const [latestState, latestCorrections, latestInputs] = await Promise.all([
							readJson(STATE_FILE), readCorrections(), programmingInputs()
						]);
						if (latestState.revision !== revision || latestCorrections.revision !== corrected.revision ||
							latestInputs !== inputs) {
							return json(res, 409, { ok: false, error: 'delivery_revision_changed', revision: latestState.revision });
						}
						return json(res, 200, { ok: true, revision, planDigest: current.plan.digest, ...result });
					} catch (error) {
						if (!(error instanceof DeliveryPackageError)) throw error;
						return json(res, 409, { ok: false, error: error.code, message: error.message });
					}
				}
				if (pathname === '/api/render' && method === 'POST') {
					let body;
					try {
						body = JSON.parse(await readBody(req));
					} catch {
						return json(res, 400, { ok: false, error: 'invalid_json' });
					}
					const requested = Array.isArray(body?.comps)
						? body.comps
						: body?.compId
							? [body.compId]
							: [];
					const comps = [...new Set(requested.map((value) => String(value)))];
					if (!comps.length) return json(res, 400, { ok: false, error: 'render_comps_required' });
					const invalid = comps.filter((compId) => !compDraftPath(compId));
					if (invalid.length)
						return json(res, 400, { ok: false, error: 'invalid_comp', comps: invalid });
					const [state, inputs] = await Promise.all([readJson(STATE_FILE), programmingInputs()]);
					if (body.dryRun !== true && !Number.isSafeInteger(body.revision)) {
						return json(res, 400, { ok: false, error: 'render_revision_required' });
					}
					if (body.revision !== undefined && body.revision !== state.revision) {
						return json(res, 409, { ok: false, error: 'state_revision_mismatch' });
					}
					const known = new Map(state.comps.map((comp) => [comp.id, comp]));
					const unknown = comps.filter((compId) => !known.has(compId));
					if (unknown.length)
						return json(res, 400, { ok: false, error: 'comp_not_in_state', comps: unknown });
					const plans = new Map(comps.map((id) => [id, currentPlan(known.get(id), inputs)]));
					const refused = [...plans].filter(([, info]) => !info.plan).map(([compId, info]) =>
						({ compId, ...info.refusal }));
					if (refused.length) return json(res, 422, { ok: false, error: 'render_plan_refused', refused });
					const expected = body.expectedDigests;
					if (body.dryRun !== true || expected !== undefined) {
						if (!expected || comps.some((id) => !/^[a-f0-9]{64}$/u.test(expected[id]))) {
							return json(res, 400, { ok: false, error: 'render_plan_digest_required' });
						}
						const changed = comps.filter((id) => expected[id] !== plans.get(id).plan.digest);
						if (changed.length) return json(res, 409, { ok: false, error: 'render_plan_changed', comps: changed });
					}
					const review = body.purpose === 'review';
					if (body.purpose !== undefined && !['review', 'broadcast'].includes(body.purpose)) {
						return json(res, 400, { ok: false, error: 'render_purpose_invalid' });
					}
					const technicalIssues = comps.flatMap((compId) => sourceProblems(plans.get(compId).plan, inputs.catalog)
						.map((issue) => ({ ...issue, compId })));
					if (technicalIssues.length) return json(res, 422, {
						ok: false, error: 'render_source_preflight_failed',
						message: technicalIssues[0].message, issues: technicalIssues
					});
					const issues = blockersFor(await auditStateProgramming(state, inputs, plans), comps);
					if (!review && issues.length) return json(res, 409, {
						ok: false, error: 'programming_audit_failed',
						message: 'Resolve the station programming findings before rendering.', issues
					});
					const audio = body?.audio === true;
					const video = !review && body?.video === true;
					const target = !review && body?.target === 'publication' ? 'publication' : 'broadcast';
					const jobs = await Promise.all(comps.map(async (compId) => {
						const previous = await readRenderedPlan(compId, review);
						const plan = plans.get(compId).plan;
						const reuseRender = previous.plan?.digest === plan.digest;
						const master = reuseRender && (audio || video) ? await readMaster(compId, previous, target, review) : null;
						const reuseMaster = master?.bound && master.profileCurrent && (!video || master.videoMode === 'reencode');
						return {
							compId, audioMix: carryAudioMix(previous, plan),
							steps: renderSteps(compId, { audio, video, target, digest: plan.digest, revision: state.revision, review, reuseRender, reuseMaster }).map((step) => ({
								compId, command: step.command, args: step.args, display: step.display
							}))
						};
					}));
					if (body?.dryRun === true) {
						const { entries } = await readCorrections();
						const deliveryReadiness = Object.fromEntries(comps.map((id) =>
							[id, assessDeliveryPackage(plans.get(id).plan, inputs.catalog, entries)]));
						return json(res, 200, { ok: true, dryRun: true, revision: state.revision, deliveryReadiness, jobs });
					}
					if (jobs.every((entry) => entry.steps.length === 0)) return json(res, 200, { ok: true, started: false, current: true, comps });
					if (APPROVAL_PENDING && !review) return json(res, 409, { ok: false, error: 'running_order_approval_pending' });

					const selectedWork = jobs.filter(({ steps }) => steps.length > 0).map(({ compId }) => compId);
					await Promise.all(selectedWork.map(activeRender));
					const busy = selectedWork.filter((compId) => activeRenders.has(compId));
					if (busy.length) return json(res, 409, {
						ok: false, error: 'render_already_running', comps: busy,
						jobs: busy.map((compId) => ({ compId, log: activeRenders.get(compId).log }))
					});
					const reservation = { log: null, local: true };
					for (const compId of selectedWork) activeRenders.set(compId, reservation);
					const release = () => { for (const compId of selectedWork) activeRenders.delete(compId); };
					try {
					const at = new Date().toISOString();
					const stamp = at.replaceAll(/[:.]/gu, '-');
					const jobDir = join(OUT, 'render-jobs');
					await mkdir(jobDir, { recursive: true });
					const logFile = join(jobDir, `${stamp}-${randomUUID()}.log`);
					reservation.log = logFile.slice(OUT.length + 1);
					for (const entry of jobs) {
						const render = entry.steps.find((step) => step.args.includes(join(REPO, 'scripts', 'dj-sets-render-state.mts')));
						if (render && Object.keys(entry.audioMix.gainByStartFrame).length) {
							const mixPath = `${logFile}.${entry.compId}.mix.json`;
							await writeFile(mixPath, `${JSON.stringify(entry.audioMix)}\n`);
							render.args.push('--audio-mix', mixPath);
						}
					}
					const job = {
						schema: RENDER_JOB_SCHEMA,
						at,
						purpose: review ? 'review' : 'broadcast',
						comps,
						activeComps: selectedWork,
						audio,
						video,
						target,
						logFile,
						cwd: REPO,
						steps: jobs.flatMap((entry) => entry.steps)
					};
					await writeFile(`${logFile}.json`, `${JSON.stringify(job, null, 2)}\n`);
					runDetached(job, release);
					return json(res, 202, {
						ok: true,
						started: true,
						comps,
						audio,
						video,
						target,
						log: logFile.slice(OUT.length + 1)
					});
					} catch (error) {
						release();
						throw error;
					}
				}

				if (pathname === '/api/render-queue' && ['GET', 'DELETE'].includes(method)) {
					const pending = new Set([...activeRenders.values()].filter((job) => job.local && job.log).map(({ log }) => log));
					if (method === 'GET') return json(res, 200, { ok: true, jobs: await listRenderJobs(OUT, pending) });
					const path = url.searchParams.get('log') ?? '';
					if (!/^render-jobs\/[0-9T-Z-]+-[0-9a-f-]{36}\.log$/u.test(path)) {
						return json(res, 400, { ok: false, error: 'invalid_render_job' });
					}
					const logFile = join(OUT, path);
					if (!realFile(`${logFile}.json`)) return json(res, 404, { ok: false, error: 'render_job_missing' });
					if ((await inspectRenderJob(logFile, { pending: pending.has(path) })).status === 'running') {
						return json(res, 409, { ok: false, error: 'render_job_running',
							message: 'Wait for the running render to finish before removing it from the queue.' });
					}
					await archiveRenderJob(logFile);
					return json(res, 200, { ok: true, log: path });
				}

				if (method === 'GET' && pathname === '/api/render-job') {
					const path = url.searchParams.get('log') ?? '';
					if (!/^render-jobs\/[0-9T-Z-]+-[0-9a-f-]{36}\.log$/u.test(path)) {
						return json(res, 400, { ok: false, error: 'invalid_render_job' });
					}
					const logFile = join(OUT, path);
					if (!realFile(`${logFile}.json`)) return json(res, 404, { ok: false, error: 'render_job_missing' });
					const pending = [...activeRenders.values()].some((job) => job.local && job.log === path);
					return json(res, 200, { ok: true, ...(await inspectRenderJob(logFile, { pending })) });
				}

				// --- Media -------------------------------------------------
				if ((method === 'GET' || method === 'HEAD') && pathname === '/media') {
					const comp = url.searchParams.get('comp');
					if (comp) {
						const profile = url.searchParams.get('profile');
						const review = profile === 'review';
						const draft = compDraftPath(comp, review);
						if (!draft) return res.writeHead(400).end('invalid comp');
						if (review) {
							const rendered = await readRenderedPlan(comp, true);
							if (!rendered.plan) return res.writeHead(404).end('verified review render not available');
							const master = await readMaster(comp, rendered, 'broadcast', true);
							return serveFile(req, res, master?.profileCurrent ? master.path : draft);
						}
						if (profile === 'broadcast') {
							const master = await readMaster(comp, await readRenderedPlan(comp));
							if (!master) return res.writeHead(404).end('verified broadcast master not available');
							return serveFile(req, res, master.path);
						}
						if (!realFile(draft)) return res.writeHead(404).end('draft not rendered');
						return serveFile(req, res, draft);
					}
					const requested = url.searchParams.get('path');
					if (!requested) return res.writeHead(400).end('path or comp is required');
					if (!isCatalogMedia(requested))
						return res.writeHead(403).end('path is not in the catalog');
					if (!realFile(requested)) return res.writeHead(404).end('not found');
					return serveFile(req, res, requested);
				}

				// --- Drafts directory static (index-v2.html, preview-v2.html) ---
				if (pathname === '/showrunner-cache' || pathname.startsWith('/showrunner-cache/')) return res.writeHead(403).end('forbidden');
				const rel = pathname === '/' ? '/editor.html' : pathname;
				const file = resolve(join(OUT, normalize(rel)));
				if (file !== OUT && !file.startsWith(OUT + sep)) return res.writeHead(403).end('forbidden');
				let actual;
				try { actual = realpathSync(file); } catch { return res.writeHead(404).end('not found'); }
				const root = realpathSync(OUT);
				if (!actual.startsWith(root + sep)) return res.writeHead(403).end('forbidden');
				if (!['GET', 'HEAD'].includes(method)) return res.writeHead(405).end('method not allowed');
				return serveFile(req, res, actual);
			} catch (error) {
				if (error instanceof ShowrunnerLibraryError) {
					return json(res, error.status, { ok: false, error: error.code, message: error.message });
				}
				json(res, 500, {
					ok: false,
					error: error instanceof Error ? error.message : 'server_error'
				});
			}
		})
		.listen(PORT, '127.0.0.1', () =>
			process.stdout.write(`editor on http://127.0.0.1:${PORT}/ serving ${OUT}\n`)
		);
}

function realFile(file) {
	try {
		return statSync(realpathSync(file)).isFile();
	} catch {
		return false;
	}
}

main();
