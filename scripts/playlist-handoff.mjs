#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * Validate the OCME playlist handoff emitted by the final review.
 *
 * Validate the local artifact before the operator's save, upload, and optional
 * publish calls. A recorded publication receipt can also be checked offline.
 *
 *   node scripts/playlist-handoff.mjs --handoff <file> [--json]
 *     [--publication-receipt <file> --playlist-id <saved id>]
 */
import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** @param {string} path */
function measureArtifact(path) {
	const descriptor = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
	try {
		const before = fstatSync(descriptor);
		if (!before.isFile()) throw new Error('wheel_file_not_regular');
		const digest = createHash('sha256');
		const buffer = Buffer.allocUnsafe(1024 * 1024);
		let total = 0;
		let bytes;
		while ((bytes = readSync(descriptor, buffer, 0, buffer.length, null)) > 0) {
			digest.update(buffer.subarray(0, bytes));
			total += bytes;
		}
		const after = fstatSync(descriptor);
		const current = statSync(path);
		if (
			total !== before.size || after.size !== before.size ||
			after.ino !== before.ino || after.dev !== before.dev ||
			after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs ||
			current.ino !== before.ino || current.dev !== before.dev || current.size !== before.size ||
			current.mtimeMs !== before.mtimeMs || current.ctimeMs !== before.ctimeMs
		) throw new Error('wheel_changed_during_verification');
		return { sha256: digest.digest('hex'), bytes: total };
	} finally {
		closeSync(descriptor);
	}
}

const broadcastDidPattern = /^did:webvh:(?:z?Qm[1-9A-HJ-NP-Za-km-z]{44}:)?(?:did|dev|prod)\.ocmeregistry\.com:broadcast:[A-Za-z0-9._-]+$/u;

/**
 * @param {any} receipt Showrunner MCP execute result
 * @param {string} playlistId Settled playlist ID from the save response
 * @param {string | undefined} channelId Channel from the publish request, if explicit
 */
function matchesPublicationReceipt(receipt, playlistId, channelId) {
	const result = receipt?.structuredContent;
	const envelope = result?.data;
	const data = envelope?.data;
	const broadcast = data?.broadcast;
	return receipt?.isError !== true && result?.status === 200 &&
		envelope?.success === true && envelope?.deferred === false &&
		data?.playlistId === playlistId &&
		typeof data?.channelId === 'string' && Boolean(data.channelId.trim()) &&
		(!channelId || data.channelId === channelId) &&
		(broadcast?.channelId === undefined || broadcast.channelId === data.channelId) &&
		typeof broadcast?.broadcastDid === 'string' &&
		broadcast.id === broadcast.broadcastDid &&
		broadcastDidPattern.test(broadcast.broadcastDid);
}

/**
 * @param {any} handoff
 * @param {{ uploadRoots?: string[], publicationReceipt?: unknown, playlistId?: string }} [options]
 * @returns {{ valid: boolean, errors: string[], warnings: string[] }}
 */
export function validateHandoff(handoff, options = {}) {
	/** @type {string[]} */
	const errors = [];
	/** @type {string[]} */
	const warnings = [];
	/** @param {string} message */
	const add = (message) => errors.push(message);
	if (!handoff || typeof handoff !== 'object')
		return { valid: false, errors: ['handoff_not_object'], warnings };
	if (handoff.schema !== 'aimvs-showrunner-playlist-handoff/v1') add('handoff_schema_invalid');
	const save = handoff.saveCompilation;
	if (!save || typeof save !== 'object') {
		add('save_compilation_missing');
	} else {
		if (typeof save.title !== 'string' || !save.title.trim()) add('playlist_title_required');
		if (save.status !== 'approved') add('playlist_status_not_approved');
		if (typeof save.publishToBroadcaster !== 'boolean') add('publish_flag_invalid');
		else if (save.publishToBroadcaster) add('inline_publish_unsupported');
		if (
			typeof save.idempotencyKey !== 'string' ||
			!save.idempotencyKey.startsWith('aimvs-wheel-')
		) {
			add('idempotency_key_invalid');
		}
		if (!Array.isArray(save.items) || save.items.length === 0) {
			add('playlist_items_required');
		} else {
			save.items.forEach(
				/** @param {any} item @param {number} index */
				(item, index) => {
					if (!item || typeof item.title !== 'string' || !item.title.trim())
						add(`item_${index}_title_required`);
					if (!item || typeof item.creatorName !== 'string' || !item.creatorName.trim()) {
						add(`item_${index}_creator_required`);
					}
					if (!item || item.order !== index + 1) add(`item_${index}_order_invalid`);
				}
			);
		}
	}
	const publish = handoff.publish;
	if (publish !== undefined) {
		const body = publish?.body;
		if (publish?.operation !== 'broadcast.publish_playlist' ||
			body?.playlistId !== '<from saveCompilation response>' ||
			Object.keys(body).some((key) => key !== 'playlistId' && key !== 'channelId') ||
			(body.channelId !== undefined && (typeof body.channelId !== 'string' || !body.channelId.trim())) ||
			typeof save?.idempotencyKey !== 'string' ||
			publish.idempotencyKey !== `${save.idempotencyKey}-publish` ||
			publish.confirm !== undefined || publish.dryRun !== undefined) {
			add('publish_descriptor_invalid');
		}
	}
	if (options.publicationReceipt !== undefined || options.playlistId !== undefined) {
		const playlistId = options.playlistId?.trim();
		if (!publish || !playlistId || playlistId === '<from saveCompilation response>' ||
			!matchesPublicationReceipt(options.publicationReceipt, playlistId, publish.body?.channelId)) {
			add('publication_receipt_invalid');
		}
	}
	const wheel = handoff.wheelUpload;
	if (!wheel || typeof wheel !== 'object') {
		add('wheel_upload_missing');
	} else {
		if (wheel.kind !== 'show_reel') add('wheel_kind_invalid');
		const localPath = wheel.localPath ?? wheel.filePath;
		const pathValid = typeof localPath === 'string' && Boolean(localPath.trim());
		if (!pathValid) add('wheel_file_required');
		else if (!existsSync(localPath)) add('wheel_file_missing');
		if (wheel.localPath !== undefined && wheel.filePath !== undefined && wheel.localPath !== wheel.filePath) {
			add('wheel_path_alias_mismatch');
		}
		const artifactDuration = handoff.compilation?.artifact?.totalDurationSeconds;
		if (wheel.localPath !== undefined || wheel.durationSeconds !== undefined) {
			if (!Number.isFinite(artifactDuration) || artifactDuration <= 0 ||
				!Number.isSafeInteger(wheel.durationSeconds) || wheel.durationSeconds <= 0 ||
				wheel.durationSeconds !== Math.max(1, Math.floor(artifactDuration))) {
				add('wheel_duration_invalid');
			}
		}
		if (
			typeof wheel.idempotencyKey !== 'string' ||
			!wheel.idempotencyKey.startsWith('aimvs-wheel-')
		) {
			add('wheel_idempotency_key_invalid');
		}
		if (!options.uploadRoots?.length) {
			add('showrunner_upload_roots_unconfigured');
		} else if (pathValid && existsSync(localPath)) {
			let actual;
			try {
				actual = realpathSync(resolve(localPath));
			} catch {
				add('wheel_path_unresolvable');
			}
			if (actual) {
				const inside = options.uploadRoots.some((root) => {
					let canonicalRoot;
					try {
						canonicalRoot = realpathSync(resolve(root));
					} catch {
						return false;
					}
					const rel = relative(canonicalRoot, actual);
					return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
				});
				if (!inside) add('wheel_outside_showrunner_upload_roots');
				const artifact = handoff.compilation?.artifact;
				if (!artifact || typeof artifact.sha256 !== 'string' ||
					!/^[a-f0-9]{64}$/u.test(artifact.sha256) ||
					!Number.isSafeInteger(artifact.byteLength) || artifact.byteLength <= 0 ||
					typeof artifact.outputPath !== 'string' || !artifact.outputPath.trim()) {
					add('wheel_artifact_evidence_invalid');
				} else if (inside) {
					try {
						if (realpathSync(resolve(artifact.outputPath)) !== actual) {
							add('wheel_artifact_path_mismatch');
						} else {
							const measured = measureArtifact(actual);
							if (realpathSync(resolve(localPath)) !== actual) add('wheel_changed_during_verification');
							if (measured.bytes !== artifact.byteLength) add('wheel_artifact_size_mismatch');
							if (measured.sha256 !== artifact.sha256) add('wheel_artifact_digest_mismatch');
						}
					} catch (error) {
						add(error instanceof Error && ['wheel_file_not_regular', 'wheel_changed_during_verification'].includes(error.message)
							? error.message : 'wheel_artifact_verification_failed');
					}
				}
			}
		}
	}
	return { valid: errors.length === 0, errors, warnings };
}

function main() {
	const args = process.argv.slice(2);
	const json = args.includes('--json');
	const handoffIndex = args.indexOf('--handoff');
	const path =
		handoffIndex >= 0 ? args[handoffIndex + 1] : args.find((arg) => !arg.startsWith('--'));
	if (!path) {
		console.error('usage: node scripts/playlist-handoff.mjs --handoff <file> [--json]');
		process.exit(2);
	}
	let handoff;
	try {
		handoff = JSON.parse(readFileSync(path, 'utf8'));
	} catch (error) {
		console.error(`handoff_read_failed: ${error instanceof Error ? error.message : String(error)}`);
		process.exit(2);
	}
	const uploadRoots = (process.env.SHOWRUNNER_UPLOAD_ROOTS ?? '')
		.split(':')
		.map((root) => root.trim())
		.filter(Boolean);
	const receiptIndex = args.indexOf('--publication-receipt');
	const playlistIndex = args.indexOf('--playlist-id');
	let publicationReceipt;
	if (receiptIndex >= 0 || playlistIndex >= 0) {
		const receiptPath = receiptIndex >= 0 ? args[receiptIndex + 1] : undefined;
		if (!receiptPath || playlistIndex < 0 || !args[playlistIndex + 1]) {
			console.error('publication_receipt_and_playlist_id_required');
			process.exit(2);
		}
		try {
			publicationReceipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
		} catch (error) {
			console.error(`publication_receipt_read_failed: ${error instanceof Error ? error.message : String(error)}`);
			process.exit(2);
		}
	}
	const result = validateHandoff(handoff, {
		uploadRoots,
		publicationReceipt,
		playlistId: playlistIndex >= 0 ? args[playlistIndex + 1] : undefined
	});
	if (json) console.log(JSON.stringify({ handoff: path, ...result }, null, 2));
	else {
		console.log(result.valid ? 'PLAYLIST HANDOFF READY' : 'PLAYLIST HANDOFF BLOCKED');
		for (const warning of result.warnings) console.log(`  warning: ${warning}`);
		for (const error of result.errors) console.log(`  error: ${error}`);
		if (result.valid) {
			console.log(receiptIndex >= 0
				? '  publication receipt verified'
				: '  next: save the playlist, upload/link the wheel, and wait for HLS readiness');
			if (receiptIndex < 0 && handoff.publish) console.log('  separate publish request present');
			console.log(
				'  live creation still requires SHOWRUNNER_STORAGE_STATE or SHOWRUNNER_COOKIE_HEADER.'
			);
		}
	}
	process.exit(result.valid ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
