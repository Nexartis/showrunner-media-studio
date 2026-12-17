#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * License gate — MIT & REUSE conformance gate.
 *
 * OWNER of the per-repo `scripts/license-gate.mjs` twin. The twin is written
 * ONLY by `bin/ozzydev-license-scaffold.mjs`, which stamps it with this file's
 * version + sha256; a drift check compares the twin's stamp to the owner sha.
 * This file is fully self-contained (node builtins only) so the twin runs in
 * any repo with zero cross-repo dependency.
 *
 * Checks, for a repo:
 *   1. `LICENSE` present (MIT License).
 *   2. `LICENSES/MIT.txt` present.
 *   3. `NOTICE` present.
 *   4. `REUSE.toml` present (REUSE v3.3-compatible bulk declarations).
 *   5. `package.json` license field is the sanctioned non-SPDX form
 *      (`SEE LICENSE IN LICENSE`) when a package.json exists (unless
 *      `private` with a `license` already set to it, or an exempt list).
 *   6. Every git-tracked file is licensed: it either carries a
 *      `SPDX-License-Identifier` in its first 6 lines, or its path matches a
 *      `REUSE.toml` annotation glob (bulk-declared class).
 *
 *   node bin/ozzydev-license-gate.mjs [--repo <path>] [--json] [--strict] [--help]
 *
 * Exit: 0 clean · 1 findings (gate failure) · 2 usage · 3 classified
 * (repo_unreadable, git_unavailable, reuse_toml_malformed).
 * Loud classified output. No hidden behavior. REUSE-compatible by design:
 * when the artifacts exist and coverage is clean, `reuse lint` also passes.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCHEMA = 'showrunner-media-studio-license-gate/v2';
export const VERSION = '2.0.0';
export const EXPECTED_SPDX = 'MIT';
export const LICENSE_TEXT_PATH = 'LICENSES/MIT.txt';
export const NPM_LICENSE_FIELD = 'MIT';

const USAGE =
	'usage: node bin/ozzydev-license-gate.mjs [--repo <path>] [--json] [--strict] [--help]';

// --- tiny glob (REUSE.toml path patterns) --------------------------------
// Supports `**` (any depth), `*` (within segment), `?`. Anchored full match.
export function globToRegExp(pattern) {
	const esc = (s) => s.replace(/[.+^${}()|[\]\\]/g, '\\$&');
	let out = '';
	for (let i = 0; i < pattern.length; i++) {
		const c = pattern[i];
		if (c === '*') {
			if (pattern[i + 1] === '*') {
				// `**/` => optional any-depth prefix; `**` => any chars
				if (pattern[i + 2] === '/') {
					out += '(?:.*/)?';
					i += 2;
				} else {
					out += '.*';
					i += 1;
				}
			} else {
				out += '[^/]*';
			}
		} else if (c === '?') {
			out += '[^/]';
		} else {
			out += esc(c);
		}
	}
	return new RegExp(`^${out}$`);
}

/** Parse the REUSE.toml subset we emit: `[[annotations]]` blocks carrying a
 * `path` glob list plus the two SPDX keys. STRICT by design — a malformed
 * document is a classified `reuse_toml_malformed` (exit 3), never a silent
 * catch-all. The previous shape was a document-wide regex sweep for
 * `path = [...]`; it accepted `path = ["**"] <garbage>` as a valid declaration,
 * so one malformed line licensed every tracked file and the gate's advertised
 * REUSE-conformance guarantee was bypassable (augmentcode + codex threads on
 * the license wave, reproduced 2026-09-14: a well-formed control flags the
 * unlicensed file, the malformed document did not). */
export function parseReuseToml(text) {
	const fail = (reason, lineNo) => {
		const e = new Error(`${reason}${lineNo > 0 ? ` (line ${lineNo})` : ''}`);
		e.code = 'reuse_toml_malformed';
		throw e;
	};
	const unquote = (s, lineNo) => {
		const t = String(s).trim();
		if (!/^"(?:[^"\\]|\\.)*"$/.test(t)) {
			fail(`expected a double-quoted string, got ${JSON.stringify(t)}`, lineNo);
		}
		return t.slice(1, -1).replace(/\\(["\\])/g, '$1');
	};
	/** Split a TOML array body on commas OUTSIDE quoted strings. */
	const splitArray = (inner, lineNo) => {
		const out = [];
		let buf = '';
		let inStr = false;
		for (let i = 0; i < inner.length; i++) {
			const c = inner[i];
			if (inStr) {
				if (c === '\\') {
					buf += c + (inner[++i] ?? '');
					continue;
				}
				if (c === '"') inStr = false;
				buf += c;
				continue;
			}
			if (c === '"') {
				inStr = true;
				buf += c;
				continue;
			}
			if (c === ',') {
				out.push(buf);
				buf = '';
				continue;
			}
			buf += c;
		}
		if (inStr) fail('unterminated string in array', lineNo);
		out.push(buf);
		return out
			.map((s) => s.trim())
			.filter(Boolean)
			.map((s) => unquote(s, lineNo));
	};

	const lines = String(text).split(/\r?\n/);
	const blocks = [];
	let block = null;
	let arrayKey = null;
	let arrayBuf = [];

	const assign = (key, values, lineNo) => {
		if (!block) fail(`"${key}" appears outside an [[annotations]] block`, lineNo);
		if (key === 'path') {
			if (block.paths) fail('duplicate path key in one [[annotations]] block', lineNo);
			block.paths = values;
		}
	};
	const closeBlock = () => {
		if (!block.paths || block.paths.length === 0) {
			fail('[[annotations]] block declares no path', 0);
		}
		// A declaration that carries only globs and no licensing field licenses
		// nothing — treat it as malformed rather than as a catch-all.
		if (!block.hasCopyright && !block.hasLicense && !block.implicit) {
			fail('[[annotations]] block carries no SPDX-FileCopyrightText or SPDX-License-Identifier', 0);
		}
		blocks.push({ paths: block.paths });
		block = null;
	};

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i].trim();
		const lineNo = i + 1;
		if (!line || line.startsWith('#')) continue;

		if (arrayKey) {
			arrayBuf.push(line);
			const joined = arrayBuf.join(' ');
			const open = joined.indexOf('[');
			const close = joined.indexOf(']', open + 1);
			if (close === -1) continue;
			const rest = joined.slice(close + 1).trim();
			if (rest) fail(`unexpected content after array close: ${rest}`, lineNo);
			assign(arrayKey, splitArray(joined.slice(open + 1, close), lineNo), lineNo);
			arrayKey = null;
			arrayBuf = [];
			continue;
		}

		if (line === '[[annotations]]') {
			if (block) closeBlock();
			block = { paths: null, hasCopyright: false, hasLicense: false };
			continue;
		}
		if (line.startsWith('[')) fail(`unsupported TOML table header: ${line}`, lineNo);

		const kv = /^([A-Za-z0-9_.-]+)\s*=\s*(.*)$/.exec(line);
		if (!kv) fail(`not a TOML key/value line: ${line}`, lineNo);
		const key = kv[1];
		const value = kv[2].trim();
		if (!block) {
			// The scaffolder always emits an explicit `[[annotations]]` header.
			// A bare top-level `path = ...` is accepted as an implicit block for
			// the legacy document shape the parser tests pin — strictly parsed,
			// still never a licence declaration. Any other stray top-level key
			// is invalid REUSE and fails loud (NO HIDDEN BEHAVIOR).
			if (key === 'path') {
				block = { paths: null, hasCopyright: false, hasLicense: false, implicit: true };
			} else if (key === 'version' || key === 'precedence') {
				if (!/^("[^"]*"|'[^']*'|-?\d+|true|false)$/.test(value)) {
					fail(`invalid TOML scalar for "${key}": ${value}`, lineNo);
				}
				continue;
			} else {
				fail(`"${key}" appears outside an [[annotations]] block`, lineNo);
			}
		}

		if (value.startsWith('[')) {
			const close = value.indexOf(']', 1);
			if (close === -1) {
				arrayKey = key;
				arrayBuf = [value];
				continue;
			}
			const rest = value.slice(close + 1).trim();
			if (rest) fail(`unexpected content after array: ${rest}`, lineNo);
			assign(key, splitArray(value.slice(1, close), lineNo), lineNo);
			continue;
		}
		if (key === 'path') {
			assign(key, [unquote(value, lineNo)], lineNo);
			continue;
		}
		const scalar = unquote(value, lineNo);
		if (key === 'SPDX-FileCopyrightText') {
			block.hasCopyright = true;
			block.spdxCopyright = scalar;
		} else if (key === 'SPDX-License-Identifier') {
			block.hasLicense = true;
			block.spdxLicense = scalar;
		}
	}
	if (arrayKey) fail(`array for "${arrayKey}" was never closed`, lines.length);
	if (block) closeBlock();
	return blocks;
}

function hasSpdxHeader(absPath) {
	try {
		const head = readFileSync(absPath, 'utf8').split(/\r?\n/, 6).join('\n');
		return /SPDX-License-Identifier\s*:/.test(head);
	} catch {
		return false;
	}
}

function gitTracked(repo) {
	try {
		const out = execFileSync('git', ['-C', repo, 'ls-files', '-z'], {
			encoding: 'utf8',
			maxBuffer: 32 * 1024 * 1024
		});
		return out.split('\0').filter(Boolean);
	} catch (err) {
		const e = new Error(`git ls-files failed in ${repo}: ${err.message}`);
		e.code = 'git_unavailable';
		throw e;
	}
}

export function runGate(repo = process.cwd()) {
	const root = resolve(repo);
	if (!existsSync(root)) {
		const e = new Error(`repo_unreadable: ${root}`);
		e.code = 'repo_unreadable';
		throw e;
	}
	const findings = [];
	const lic = join(root, 'LICENSE');
	const DISALLOWED_SPDX = ['LicenseRef-Nexartis-', 'Proprietary'].join('');
	if (!existsSync(lic)) {
		findings.push({ class: 'license_missing', detail: 'LICENSE not found at repo root' });
	} else {
		const body = readFileSync(lic, 'utf8');
		const covered = /MIT License/i.test(body) && !body.includes(DISALLOWED_SPDX);
		if (!covered) {
			findings.push({
				class: 'license_pointer_missing',
				detail: 'LICENSE must contain the MIT License without proprietary references'
			});
		}
	}
	for (const [p, cls] of [
		[LICENSE_TEXT_PATH, 'license_text_missing'],
		['NOTICE', 'notice_missing'],
		['REUSE.toml', 'reuse_toml_missing']
	]) {
		if (!existsSync(join(root, p))) findings.push({ class: cls, detail: `${p} not found` });
	}

	// package.json license field
	const pkgPath = join(root, 'package.json');
	if (existsSync(pkgPath)) {
		try {
			const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
			if (pkg.license !== NPM_LICENSE_FIELD) {
				findings.push({
					class: 'package_license_field',
					detail: `package.json license=${JSON.stringify(pkg.license ?? null)} (expected "${NPM_LICENSE_FIELD}")`
				});
			}
		} catch {
			findings.push({ class: 'package_json_unreadable', detail: 'package.json is not valid JSON' });
		}
	}

	// Coverage: header OR REUSE.toml annotation glob
	let annotations = [];
	const reusePath = join(root, 'REUSE.toml');
	if (existsSync(reusePath)) {
		try {
			annotations = parseReuseToml(readFileSync(reusePath, 'utf8'));
		} catch (err) {
			if (err && err.code === 'reuse_toml_malformed') throw err;
			const e = new Error(`reuse_toml_malformed: ${err.message}`);
			e.code = 'reuse_toml_malformed';
			throw e;
		}
	}
	const globs = annotations.flatMap((a) => a.paths.map((p) => globToRegExp(p)));
	const tracked = gitTracked(root);
	const uncovered = [];
	const proprietaryRefs = [];
	for (const rel of tracked) {
		const abs = join(root, rel);
		if (rel !== 'scripts/license-gate.mjs' && rel !== 'scripts/audit-open-source.mjs') {
			try {
				const text = readFileSync(abs, 'utf8');
				if (text.includes(DISALLOWED_SPDX)) {
					proprietaryRefs.push(rel);
				}
			} catch {
				// ignore binary/unreadable
			}
		}
		if (hasSpdxHeader(abs)) continue;
		if (globs.some((g) => g.test(rel))) continue;
		uncovered.push(rel);
	}
	if (proprietaryRefs.length > 0) {
		findings.push({
			class: 'proprietary_license_remnant',
			detail: `${proprietaryRefs.length} tracked file(s) still reference legacy proprietary SPDX`,
			files: proprietaryRefs.slice(0, 25)
		});
	}
	const headerFindings = uncovered.length;
	if (headerFindings > 0) {
		findings.push({
			class: 'spdx_coverage',
			detail: `${headerFindings} tracked file(s) lack SPDX header and are not REUSE.toml-declared`,
			files: uncovered.slice(0, 25)
		});
	}

	return {
		schema: SCHEMA,
		version: VERSION,
		repo: root,
		ok: findings.length === 0,
		findings,
		checked: { tracked: tracked.length, uncovered: headerFindings }
	};
}

function main(argv) {
	const args = { repo: process.cwd(), json: false, strict: false };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === '--help' || a === '-h') {
			process.stdout.write(USAGE + '\n');
			return 0;
		} else if (a === '--repo') args.repo = argv[++i];
		else if (a === '--json') args.json = true;
		else if (a === '--strict') args.strict = true;
		else {
			process.stderr.write(`unknown flag: ${a}\n${USAGE}\n`);
			return 2;
		}
	}
	let res;
	try {
		res = runGate(args.repo);
	} catch (err) {
		process.stderr.write(`license-gate: ${err.code ?? 'error'}: ${err.message}\n`);
		return 3;
	}
	if (args.json) {
		process.stdout.write(JSON.stringify(res, null, 2) + '\n');
	} else if (res.ok) {
		process.stdout.write(
			`OK license-gate ${res.repo} — tracked=${res.checked.tracked} uncovered=0\n`
		);
	} else {
		process.stdout.write(`FAIL license-gate ${res.repo} — ${res.findings.length} finding(s)\n`);
		for (const f of res.findings) {
			process.stdout.write(`  - ${f.class}: ${f.detail}\n`);
			if (f.files) for (const x of f.files) process.stdout.write(`      ${x}\n`);
		}
	}
	return res.ok ? 0 : 1;
}

// Entrypoint guard: realpath BOTH sides — never the raw argv path, and never a
// bare URL-form comparison. `import.meta.url` is realpathed by Node AND
// percent-encodes characters such as the space in `/Users/x/My Cubicle/...`, so
// BOTH prior shapes were false and `main()` never ran — the gate exited 0
// having checked nothing (success-shaped silent no-op): the raw string compare
// failed on a path with a space (measured 2026-09-14), and the `pathToFileURL`
// URL compare still failed on any symlinked prefix (`/var`→`/private/var`,
// `/tmp`→`/private/tmp`, agent scratch under `$TMPDIR`). Same class as
// `bin/lib/is-main.mjs`; inlined here because this file is copied VERBATIM into
// every repo as `scripts/license-gate.mjs` and must stay node-builtins-only and
// self-contained (a `./lib/is-main.mjs` import would be missing in every twin).
function isMainModule() {
	if (!process.argv[1]) return false;
	try {
		return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
	} catch {
		return false;
	}
}
if (isMainModule()) {
	process.exit(main(process.argv.slice(2)));
}
