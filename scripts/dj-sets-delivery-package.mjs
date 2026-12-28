// SPDX-License-Identifier: MIT
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, link, lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { compositeClock } from './dj-sets-runtime.mjs';

const didPattern = /^did:[a-z0-9-]+:[^\s]+$/u;
const forbiddenApexDid = /^did:webvh:(?:www\.)?ocmeregistry\.com:/iu;
/** @param {string} value */
const isValidDid = (value) => didPattern.test(value) && !forbiddenApexDid.test(value);
/** @param {unknown} value */
const clean = (value) => (typeof value === 'string' ? value.trim() : '');
/** @param {unknown} value */
const csvField = (value) => {
	const text = String(value);
	// Preserve literal text when the operator also opens the CSV in a spreadsheet.
	const safe = /^[=+@\-\t\r]/u.test(text) ? "'" + text : text;
	return '"' + safe.replaceAll('"', '""') + '"';
};

export class DeliveryPackageError extends Error {
	/** @param {string} code @param {string} message */
	constructor(code, message) {
		super(message);
		this.code = code;
	}
}

/** @param {any} plan @param {any} catalog @param {Record<string, any>} corrections */
function buildCueSheet(plan, catalog, corrections) {
	const { startFrames, totalFrames } = compositeClock(plan);
	const items = new Map(catalog.items.map((/** @type {any} */ item) => [item.id, item]));
	let order = 0;
	/** @type {any[]} */
	const issues = [];
	const cues = plan.segments.map((/** @type {any} */ seg, /** @type {number} */ index) => {
		const { id, kind, role, frameCount, sourceStartFrame, premiereClipId } = seg;
		const startFrame = startFrames[index];
		const item = items.get(id);
		const correction =
			Object.hasOwn(corrections, id) && corrections[id]?.sha256 === item?.sha256 && item?.sha256
				? corrections[id]
				: null;
		/** @param {string} key */
		const value = (key) => clean(correction?.[key]) || clean(item?.[key]);
		const cue = {
			kind,
			role,
			title: value('title') || value('name') || role || kind,
			startFrame,
			frameCount,
			startSeconds: startFrame / plan.fps,
			durationSeconds: frameCount / plan.fps,
			...(sourceStartFrame === undefined ? {} : { sourceStartFrame })
		};
		if (kind !== 'clip') return cue;
		const contentDid = value('contentDid');
		const creatorDid = value('creatorDid');
		const mediaDid = value('mediaDid');
		const splitSheetDid = value('splitSheetDid');
		const splitSheetId = value('splitSheetId') || splitSheetDid;
		const splitAllocationVersionId = value('splitAllocationVersionId');
		const compiledContentHash = value('compiledContentHash');
		const compiledMediaHash = value('compiledMediaHash');
		const sourceType = value('sourceType');
		const originAttribution =
			correction?.originAttribution ?? item?.originAttribution ?? undefined;
		const creatorName = value('creatorName') || value('artist');
		const missing = [
			...(!isValidDid(contentDid) ? ['content DID'] : []),
			...(!isValidDid(creatorDid) ? ['creator DID'] : []),
			...(!creatorName ? ['creator name'] : []),
			...(correction?.review?.state === 'sent_back' ? ['review'] : [])
		];
		if (missing.length) {
			issues.push({
				code: 'delivery_clip_identity_unresolved',
				id,
				order: order + 1,
				title: cue.title,
				missing,
				message: 'Resolve ' + missing.join(', ') + ' for ' + cue.title + '.'
			});
		}
		return {
			...cue,
			order: ++order,
			contentDid,
			creatorDid,
			...(mediaDid ? { mediaDid } : {}),
			...(splitSheetDid ? { splitSheetDid } : {}),
			...(splitSheetId ? { splitSheetId } : {}),
			...(splitAllocationVersionId ? { splitAllocationVersionId } : {}),
			...(compiledContentHash ? { compiledContentHash } : {}),
			...(compiledMediaHash ? { compiledMediaHash } : {}),
			...(sourceType ? { sourceType } : {}),
			...(originAttribution !== undefined ? { originAttribution } : {}),
			creatorName,
			handle: value('handle'),
			genre: value('genre'),
			premiere: plan.premiereClipIds.includes(id) || Boolean(premiereClipId)
		};
	});
	if (order === 0) {
		issues.push({
			code: 'delivery_empty_playlist',
			message: 'The wheel has no music videos.'
		});
	}
	return { cues, issues, totalFrames };
}

/** @param {any} plan @param {any} catalog @param {Record<string, any>} corrections */
export function assessDeliveryPackage(plan, catalog, corrections) {
	if (!plan) {
		return {
			ok: false,
			advisoryCount: 1,
			issues: [
				{
					code: 'delivery_plan_missing',
					message: 'Add at least one cue to compile a broadcast plan.'
				}
			]
		};
	}
	const { issues } = buildCueSheet(plan, catalog, corrections);
	// Editorial/attribution findings are strictly advisory — never block a curator's approved wheel.
	return { ok: true, advisoryCount: issues.length, issues };
}

/** @param {any} plan @param {any} catalog @param {Record<string, any>} corrections */
export function buildRegisteredTrackList(plan, catalog, corrections) {
	if (!plan) {
		throw new DeliveryPackageError(
			'delivery_plan_missing',
			'A compiled programme plan is required.'
		);
	}
	const { cues, issues, totalFrames } = buildCueSheet(plan, catalog, corrections);
	const omittedByOrder = new Map(
		issues
			.filter((issue) => issue.code === 'delivery_clip_identity_unresolved' && issue.missing?.includes('content DID'))
			.map((issue) => [issue.order, issue])
	);
	const tracks = cues.filter((/** @type {any} */ entry) => entry.order !== undefined);
	const entries = tracks
		.filter((/** @type {any} */ entry) => !omittedByOrder.has(entry.order))
		.map((/** @type {any} */ entry, /** @type {number} */ index) => ({
			...entry,
			programmeOrder: entry.order,
			order: index + 1
		}));
	const omitted = tracks
		.filter((/** @type {any} */ entry) => omittedByOrder.has(entry.order))
		.map((/** @type {any} */ entry) => ({
			programmeOrder: entry.order,
			title: entry.title,
			creatorName: entry.creatorName,
			startFrame: entry.startFrame,
			frameCount: entry.frameCount,
			missing: omittedByOrder.get(entry.order).missing
		}));
	return { totalFrames, entries, omitted, advisories: issues, timecodedProgramme: cues };
}

/** @param {string} title @param {any[]} entries */
export function showrunnerPlaylistCsv(title, entries) {
	return (
		[
			'Order,Playlist,Handle,Title,Creator',
			...entries.map((entry) =>
				[entry.order, title, entry.handle, entry.title, entry.creatorName].map(csvField).join(',')
			)
		].join('\r\n') + '\r\n'
	);
}

/** @param {string} file */
async function hash(file) {
	const digest = createHash('sha256');
	for await (const bytes of createReadStream(file)) digest.update(bytes);
	return digest.digest('hex');
}

/** @param {import('node:fs').Stats} info @param {any} master */
function exactMaster(info, master) {
	return (
		info.isFile() &&
		info.dev === master.dev &&
		info.ino === master.ino &&
		info.size === master.bytes &&
		info.mtimeMs === master.mtimeMs
	);
}

/** @param {import('node:fs').Stats} before @param {import('node:fs').Stats} after */
function unchangedDuringRecheck(before, after) {
	return (
		after.isFile() &&
		after.dev === before.dev &&
		after.ino === before.ino &&
		after.size === before.size &&
		after.mtimeMs === before.mtimeMs &&
		after.ctimeMs === before.ctimeMs
	);
}

/** @typedef {{ compId: string; correctionsRevision: number; plan: any; catalog: any; corrections: Record<string, any>; master: any }} DeliveryInputs */

/** @param {DeliveryInputs} params */
export function deliveryVersionBasis({ compId, correctionsRevision, plan, catalog, corrections, master }) {
	const { cues, issues, totalFrames } = buildCueSheet(plan, catalog, corrections);
	const entries = cues.filter((/** @type {any} */ entry) => entry.order !== undefined);
	// Exclude editorRevision from the content-addressed version hash so editing
	// an unrelated compilation does not force re-copying a multi-GB master.
	return {
		schema: 'aimvs-dj-sets-delivery/v1',
		compId,
		title: plan.title,
		correctionsRevision,
		planDigest: plan.digest,
		fps: plan.fps,
		targetFrames: totalFrames,
		advisories: issues,
		master: {
			sha256: master.sha256,
			bytes: master.bytes,
			integratedLufs: master.integratedLufs,
			truePeakDbtp: master.truePeakDbtp
		},
		entries,
		timecodedProgramme: cues
	};
}

/** @param {DeliveryInputs & { out: string; revision: number }} params */
export async function prepareDeliveryPackage(params) {
	const { out, compId, revision, plan, master } = params;
	const versionBasis = deliveryVersionBasis(params);
	const proof = { ...versionBasis, editorRevision: revision };
	const versionBasisJson = JSON.stringify(versionBasis);
	const version = createHash('sha256').update(versionBasisJson).digest('hex');
	const collection = join(out, 'delivery-versions', compId);
	const destination = join(collection, version);
	const filename = `dj-sets-${compId}-${version.slice(0, 12)}-broadcast.mp4`;
	const masterPath = join(destination, filename);
	const playlistCsv = showrunnerPlaylistCsv(plan.title, versionBasis.entries);
	const cueJson = JSON.stringify({ ...proof, version, master: { ...proof.master, filename } }, null, 2) + '\n';
	const result = {
		version,
		masterPath,
		playlistUrl: `/delivery-versions/${compId}/${version}/showrunner-import.csv`,
		cuesUrl: `/delivery-versions/${compId}/${version}/cues.json`
	};

	/** @param {string} raw @param {string} candidate @param {string} expectedName */
	function matchesProof(raw, candidate, expectedName) {
		try {
			const { editorRevision } = JSON.parse(raw);
			if (!Number.isSafeInteger(editorRevision) || editorRevision < 0) return false;
			// Legacy directories were keyed by the original proof, including the
			// editor revision in its original field order. Never trust names from disk.
			const { schema, compId, title, ...details } = versionBasis;
			const saved = candidate === version
				? { ...versionBasis, editorRevision }
				: { schema, compId, title, editorRevision, ...details };
			if (candidate !== version && createHash('sha256').update(JSON.stringify(saved)).digest('hex') !== candidate) {
				return false;
			}
			const expected = { ...saved, version: candidate, master: { ...saved.master, filename: expectedName } };
			return raw === JSON.stringify(expected, null, 2) + '\n';
		} catch {
			return false;
		}
	}

	/** @param {string} directory @param {string} candidate @param {string} expectedName */
	async function verifiedPackage(directory, candidate, expectedName) {
		const cuesPath = join(directory, 'cues.json');
		const csvPath = join(directory, 'showrunner-import.csv');
		const file = join(directory, expectedName);
		if (!(await lstat(directory)).isDirectory()) return false;
		const [info, cuesInfo, csvInfo] = await Promise.all([lstat(file), lstat(cuesPath), lstat(csvPath)]);
		if (!info.isFile() || info.size !== master.bytes || !cuesInfo.isFile() || !csvInfo.isFile()) return false;
		const [savedCues, savedCsv] = await Promise.all([readFile(cuesPath, 'utf8'), readFile(csvPath, 'utf8')]);
		if (savedCsv !== playlistCsv || !matchesProof(savedCues, candidate, expectedName)) return false;
		if (!(master.bound && exactMaster(info, master)) && (await hash(file)) !== master.sha256) return false;
		return unchangedDuringRecheck(info, await lstat(file));
	}

	async function verifyExisting() {
		try {
			await lstat(destination);
		} catch (error) {
			if (/** @type {NodeJS.ErrnoException} */ (error)?.code === 'ENOENT') return false;
			throw error;
		}
		if (!(await verifiedPackage(destination, version, filename))) {
			throw new DeliveryPackageError(
				'delivery_package_conflict',
				'The existing version differs from its master or cue sheet.'
			);
		}
		return true;
	}

	async function findReusablePriorVersion() {
		let entriesList;
		try {
			entriesList = await readdir(collection);
		} catch {
			return null;
		}
		for (const priorVersion of entriesList) {
			if (!/^[a-f0-9]{64}$/u.test(priorVersion) || priorVersion === version) continue;
			const priorDir = join(collection, priorVersion);
			const priorFilename = `dj-sets-${compId}-${priorVersion.slice(0, 12)}-broadcast.mp4`;
			try {
				if (!(await verifiedPackage(priorDir, priorVersion, priorFilename))) continue;
			} catch {
				// A missing or unreadable old copy cannot satisfy this request.
				continue;
			}
			if (!exactMaster(await stat(master.path), master)) {
				throw new DeliveryPackageError(
					'delivery_master_changed',
					'The broadcast master changed before its version was prepared.'
				);
			}
			return {
				version: priorVersion,
				masterPath: join(priorDir, priorFilename),
				playlistUrl: `/delivery-versions/${compId}/${priorVersion}/showrunner-import.csv`,
				cuesUrl: `/delivery-versions/${compId}/${priorVersion}/cues.json`
			};
		}
		return null;
	}
	if (await verifyExisting()) return result;
	const reused = await findReusablePriorVersion();
	if (reused) return reused;

	await mkdir(collection, { recursive: true });
	const scratch = join(collection, '.stage-' + randomUUID());
	await mkdir(scratch);
	try {
		const stagedMaster = join(scratch, filename);
		const sourceBefore = await stat(master.path);
		if (!exactMaster(sourceBefore, master)) {
			throw new DeliveryPackageError(
				'delivery_master_changed',
				'The broadcast master changed before its version was prepared.'
			);
		}
		let copied = false;
		try {
			await link(master.path, stagedMaster);
		} catch (error) {
			const errCode = /** @type {NodeJS.ErrnoException} */ (error)?.code ?? '';
			if (!['ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EPERM'].includes(errCode)) throw error;
			console.info('delivery_copy_required: the render volume does not permit a hard link.');
			await copyFile(master.path, stagedMaster, constants.COPYFILE_EXCL);
			copied = true;
		}
		const staged = await stat(stagedMaster);
		const identityMatches = copied ? staged.isFile() && staged.size === master.bytes : exactMaster(staged, master);
		const stagedDigest = identityMatches && (copied || !master.bound) ? await hash(stagedMaster) : null;
		if (!identityMatches || (stagedDigest !== null && stagedDigest !== master.sha256)) {
			console.warn(
				'delivery_master_changed_stage',
				JSON.stringify({ copied, identityMatches, stagedSize: staged.size, masterBytes: master.bytes, digestMismatch: stagedDigest !== null && stagedDigest !== master.sha256 })
			);
			throw new DeliveryPackageError(
				'delivery_master_changed',
				'The broadcast master changed while its version was being prepared.'
			);
		}
		const [sourceAfter, stagedAfter] = await Promise.all([stat(master.path), stat(stagedMaster)]);
		const sourceUnchanged = exactMaster(sourceAfter, master);
		const stagedInodeMatches =
			stagedAfter.dev === staged.dev &&
			stagedAfter.ino === staged.ino &&
			stagedAfter.size === staged.size;
		let sourceCtimeMatches = !copied || sourceAfter.ctimeMs === sourceBefore.ctimeMs;
		let stagedTimestampMatches =
			stagedAfter.mtimeMs === staged.mtimeMs && stagedAfter.ctimeMs === staged.ctimeMs;
		if (copied && sourceUnchanged && stagedInodeMatches && (!sourceCtimeMatches || !stagedTimestampMatches)) {
			// SMB attribute caches can report timestamp drift during a copy. Rehash each
			// affected file, including ctime-only changes, and require a stable recheck.
			console.warn(
				'delivery_smb_stat_drift',
				JSON.stringify({
					sourceCtimeChanged: !sourceCtimeMatches,
					stagedMtimeChanged: stagedAfter.mtimeMs !== staged.mtimeMs,
					stagedCtimeChanged: stagedAfter.ctimeMs !== staged.ctimeMs
				})
			);
			const sourceVerified = sourceCtimeMatches || (await hash(master.path)) === master.sha256;
			const stagedVerified = stagedTimestampMatches || (await hash(stagedMaster)) === master.sha256;
			const [sourceFinal, stagedFinal] = await Promise.all([stat(master.path), stat(stagedMaster)]);
			sourceCtimeMatches = sourceVerified && unchangedDuringRecheck(sourceAfter, sourceFinal);
			stagedTimestampMatches = stagedVerified && unchangedDuringRecheck(stagedAfter, stagedFinal);
		}
		if (!sourceUnchanged || !sourceCtimeMatches || !stagedInodeMatches || !stagedTimestampMatches) {
			console.warn(
				'delivery_master_changed_post',
				JSON.stringify({ copied, sourceUnchanged, sourceCtimeMatches, stagedInodeMatches, stagedTimestampMatches })
			);
			throw new DeliveryPackageError(
				'delivery_master_changed',
				'The broadcast master changed while its version was being prepared.'
			);
		}
		await Promise.all([
			writeFile(join(scratch, 'cues.json'), cueJson),
			writeFile(join(scratch, 'showrunner-import.csv'), playlistCsv)
		]);
		try {
			await rename(scratch, destination);
		} catch (error) {
			const errCode = /** @type {NodeJS.ErrnoException} */ (error)?.code ?? '';
			if (!['EEXIST', 'ENOTEMPTY'].includes(errCode) || !(await verifyExisting())) throw error;
		}
		return result;
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}
}
