#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Validate the OCME playlist handoff emitted by the final review.
 *
 * This is the mechanical preflight before a Showrunner operator runs the two
 * MCP calls. It never publishes and never needs a live session. The live
 * session remains the only external gate.
 *
 *   node scripts/playlist-handoff.mjs --handoff <file> [--json]
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * @param {any} handoff
 * @param {{ uploadRoots?: string[] }} [options]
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
	const wheel = handoff.wheelUpload;
	if (!wheel || typeof wheel !== 'object') {
		add('wheel_upload_missing');
	} else {
		if (wheel.kind !== 'show_reel') add('wheel_kind_invalid');
		if (typeof wheel.filePath !== 'string' || !wheel.filePath.trim()) add('wheel_file_required');
		else if (!existsSync(wheel.filePath)) add('wheel_file_missing');
		if (
			typeof wheel.idempotencyKey !== 'string' ||
			!wheel.idempotencyKey.startsWith('aimvs-wheel-')
		) {
			add('wheel_idempotency_key_invalid');
		}
		if (!options.uploadRoots?.length) {
			add('showrunner_upload_roots_unconfigured');
		} else if (wheel.filePath && existsSync(wheel.filePath)) {
			let actual;
			try {
				actual = realpathSync(resolve(wheel.filePath));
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
	const result = validateHandoff(handoff, { uploadRoots });
	if (json) console.log(JSON.stringify({ handoff: path, ...result }, null, 2));
	else {
		console.log(result.valid ? 'PLAYLIST HANDOFF READY' : 'PLAYLIST HANDOFF BLOCKED');
		for (const warning of result.warnings) console.log(`  warning: ${warning}`);
		for (const error of result.errors) console.log(`  error: ${error}`);
		if (result.valid) {
			console.log('  next: showrunner_save_compilation -> showrunner_upload_media (show_reel)');
			console.log(
				'  live creation still requires SHOWRUNNER_STORAGE_STATE or SHOWRUNNER_COOKIE_HEADER.'
			);
		}
	}
	process.exit(result.valid ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
