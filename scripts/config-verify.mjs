#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * Media Studio configuration guard.
 *
 * Verifies every `wrangler*.jsonc` in this repository against the deployment
 * contract and refuses a Cloudflare deployment whose D1 binding is not
 * isolated per environment.
 *
 * Rules (measured against the files, never assumed):
 *
 *  1. Every `wrangler*.jsonc` parses. JSONC is parsed with a real scanner so
 *     `//` inside a URL is a string, not a comment.
 *  2. `local` and `dev` MAY share one `database_id`; that pair is an accepted
 *     local-development convenience.
 *  3. A `prod` environment MUST NOT share a `database_id` with `local`, with
 *     `dev`, or with another environment. Web, assets and generation are one
 *     Studio deployment with one ledger. Any other shared id is a hard
 *     deploy-time refusal, class `d1_database_id_shared`: deploying `prod`
 *     against the development database would mix operator data across
 *     environments.
 *  4. `release-manifest.json` lists exactly the Worker names declared by the
 *     wrangler configs, and its `service` name is reconciled with the
 *     `package.json` name (either identical, or recorded explicitly as
 *     `package_name`).
 *  5. Every environment of the web Worker (the config that declares the remote
 *     plane) carries the four remote-plane variables: `SENTINEL_API_URL`,
 *     `SENTINEL_JWKS_URL`, `SHOWRUNNER_BASE_URL`, `RIC_GATEWAY_URL`. A missing
 *     value refuses `required_vars_missing`.
 *  6. A `feature` deployment maps to the DEV plane and never to prod. A prod
 *     origin in a feature section refuses `feature_remote_plane_not_dev`.
 *
 * Modes:
 *
 *   --static            structural + parity verification. Never refuses on the
 *                       known prod-sharing gap; it REPORTS it. Safe for CI
 *                       where no production provisioning has happened.
 *   --env <env>         deploy gate for one environment. `--env prod` fails
 *                       closed (exit 3) on a shared production database.
 *   (no argument)       equivalent to `--env prod`.
 *
 * Exit: 0 ok · 1 findings · 2 usage/parse · 3 classified refusal.
 *
 * Usage:
 *   node scripts/config-verify.mjs --static [--json]
 *   node scripts/config-verify.mjs --env prod [--json]
 */
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCHEMA = 'media-studio-config-verify/v1';
export const CLASS_D1_SHARED = 'd1_database_id_shared';
export const CLASS_CONFIG_UNPARSABLE = 'config_unparsable';
export const CLASS_RELEASE_MANIFEST_DRIFT = 'release_manifest_drift';
export const CLASS_PACKAGE_RECONCILIATION_MISSING = 'package_reconciliation_missing';
export const CLASS_REQUIRED_VARS_MISSING = 'required_vars_missing';
export const CLASS_FEATURE_REMOTE_PLANE_NOT_DEV = 'feature_remote_plane_not_dev';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENV_ORDER = ['local', 'feature', 'dev', 'prod'];

/** The four variables that define the Studio's remote plane. */
const REQUIRED_REMOTE_VARS = [
	'SENTINEL_API_URL',
	'SENTINEL_JWKS_URL',
	'SHOWRUNNER_BASE_URL',
	'RIC_GATEWAY_URL'
];

/** The dev plane origins a `feature` deployment is allowed to use. */
const DEV_PLANE_ORIGINS = new Set([
	'https://dev-sentinel.ocmeregistry.com',
	'https://gateway-dev.theric.link',
	'https://dev.musicvideoshow.ai'
]);

/** Remove `//` and block comments outside string literals, then trailing commas. */
export function parseJsonc(text) {
	let out = '';
	let i = 0;
	let inString = false;
	let inLineComment = false;
	let inBlockComment = false;

	while (i < text.length) {
		const c = text[i];
		const next = text[i + 1];

		if (inLineComment) {
			if (c === '\n') {
				inLineComment = false;
				out += c;
			}
			i += 1;
			continue;
		}
		if (inBlockComment) {
			if (c === '*' && next === '/') {
				inBlockComment = false;
				i += 2;
				continue;
			}
			if (c === '\n') out += c;
			i += 1;
			continue;
		}
		if (inString) {
			out += c;
			if (c === '\\') {
				out += next ?? '';
				i += 2;
				continue;
			}
			if (c === '"') inString = false;
			i += 1;
			continue;
		}
		if (c === '"') {
			inString = true;
			out += c;
			i += 1;
			continue;
		}
		if (c === '/' && next === '/') {
			inLineComment = true;
			i += 2;
			continue;
		}
		if (c === '/' && next === '*') {
			inBlockComment = true;
			i += 2;
			continue;
		}
		out += c;
		i += 1;
	}

	// Trailing commas: only where the next non-space character closes a
	// container. A second string-aware pass keeps commas inside strings.
	let cleaned = '';
	inString = false;
	for (let j = 0; j < out.length; j += 1) {
		const c = out[j];
		if (inString) {
			cleaned += c;
			if (c === '\\') {
				cleaned += out[j + 1] ?? '';
				j += 1;
				continue;
			}
			if (c === '"') inString = false;
			continue;
		}
		if (c === '"') {
			inString = true;
			cleaned += c;
			continue;
		}
		if (c === ',') {
			let lookahead = j + 1;
			while (lookahead < out.length && /\s/u.test(out[lookahead])) lookahead += 1;
			if (out[lookahead] === '}' || out[lookahead] === ']') continue;
		}
		cleaned += c;
	}

	return JSON.parse(cleaned);
}

function readJson(filePath) {
	return parseJsonc(readFileSync(filePath, 'utf8'));
}

function wranglerFiles(root) {
	return readdirSync(root)
		.filter((name) => /^wrangler.*\.jsonc$/u.test(name))
		.sort();
}

/**
 * Flatten every D1 binding in a wrangler file into environment rows.
 * `env: null` is the top-level (local) configuration.
 */
function d1Rows(configPath, config) {
	const rows = [];
	const collect = (envName, section) => {
		for (const db of section?.d1_databases ?? []) {
			if (!db || typeof db !== 'object') continue;
			rows.push({
				env: envName,
				binding: String(db.binding ?? ''),
				name: String(db.database_name ?? ''),
				id: String(db.database_id ?? '')
					.trim()
					.toLowerCase(),
				config: configPath
			});
		}
	};
	collect('local', config);
	for (const [envName, section] of Object.entries(config.env ?? {})) {
		collect(envName, section);
	}
	return rows;
}

function workerNames(configPath, config) {
	const names = [{ env: 'local', name: String(config.name ?? ''), config: configPath }];
	for (const [envName, section] of Object.entries(config.env ?? {})) {
		if (section?.name) names.push({ env: envName, name: String(section.name), config: configPath });
	}
	return names;
}

/** The web Worker is the config that owns the remote-plane contract. */
function isRemotePlaneConfig(config) {
	const vars = config?.vars;
	return Boolean(vars && typeof vars === 'object' && typeof vars.SENTINEL_API_URL === 'string');
}

function envSections(config) {
	const sections = [{ env: 'local', vars: config.vars ?? {} }];
	for (const [envName, section] of Object.entries(config.env ?? {})) {
		sections.push({ env: envName, vars: section?.vars ?? {} });
	}
	return sections;
}

function urlOrigin(value) {
	try {
		return new URL(String(value)).origin;
	} catch {
		return null;
	}
}

/**
 * Required remote-plane variables + the feature→dev plane rule, per env.
 * Only configs that declare the remote-plane contract are checked, so the
 * generation/quality/assets Workers (which have no Sentinel surface) are not
 * asked for vars they do not own.
 */
function remotePlaneFindings(file, config) {
	const findings = [];
	if (!isRemotePlaneConfig(config)) return findings;
	for (const { env, vars } of envSections(config)) {
		const missing = REQUIRED_REMOTE_VARS.filter(
			(key) => typeof vars[key] !== 'string' || !vars[key].trim()
		);
		if (missing.length > 0) {
			findings.push({
				class: CLASS_REQUIRED_VARS_MISSING,
				severity: 'critical',
				file,
				env,
				variables: missing,
				message: `${env} is missing required remote-plane variable(s): ${missing.join(', ')}`
			});
		}

		const featureSection = env === 'feature' || vars.ENVIRONMENT === 'feature';
		if (!featureSection) continue;
		if (env === 'feature' && vars.ENVIRONMENT !== 'feature') {
			findings.push({
				class: CLASS_FEATURE_REMOTE_PLANE_NOT_DEV,
				severity: 'critical',
				file,
				env,
				message: 'env.feature must declare ENVIRONMENT=feature'
			});
		}
		for (const key of REQUIRED_REMOTE_VARS) {
			const value = vars[key];
			if (typeof value !== 'string' || !value.trim()) continue;
			const origin = urlOrigin(value);
			if (!origin || !DEV_PLANE_ORIGINS.has(origin)) {
				findings.push({
					class: CLASS_FEATURE_REMOTE_PLANE_NOT_DEV,
					severity: 'critical',
					file,
					env,
					variable: key,
					origin,
					message: `feature deployment ${key} origin ${origin ?? '(unparseable)'} is not on the dev plane; feature must never use prod`
				});
			}
		}
	}
	return findings;
}

/** Candidate shared ids for a prod row: local + dev from every config. */
function nonProdIds(rows) {
	const ids = new Set();
	for (const row of rows) {
		if (row.env === 'prod') continue;
		if (row.id) ids.add(row.id);
	}
	return ids;
}

// Only these three entry points are part of Studio's production ledger.
// Pin the entire membership. Two matching names alone must never authorize sharing.
const STUDIO_PROD_DB = 'a8134e87-07b3-41f2-8cfb-d9e1c3f8b466';
const STUDIO_LEDGER = new Map([
	['wrangler.jsonc', ['musicvideoshow-media-studio-prod', '.svelte-kit/cloudflare/_worker.js']],
	['wrangler.assets.jsonc', ['musicvideoshow-media-studio-assets-prod', 'workers/assets/index.ts']],
	[
		'wrangler.generation.jsonc',
		['musicvideoshow-media-studio-generation-prod', 'workers/generation/index.ts']
	]
]);

function hasStudioLedger(parsedConfigs, prodRows) {
	const members = prodRows.filter((row) => row.id === STUDIO_PROD_DB);
	if (members.length !== STUDIO_LEDGER.size) return false;
	return [...STUDIO_LEDGER].every(([file, [name, main]]) => {
		const config = parsedConfigs.find((item) => item.file === file)?.config;
		const prod = config?.env?.prod;
		const row = members.find((item) => item.config === file);
		return (
			config?.account_id === '80b6115de50fb9c334e34502dcab401d' &&
			prod?.name === name &&
			(prod.account_id ?? config.account_id) === config.account_id &&
			(prod.main ?? config.main) === main &&
			prod.vars?.ENVIRONMENT === 'prod' &&
			prod.d1_databases?.length === 1 &&
			row?.binding === 'STUDIO_DB' &&
			row.name === 'musicvideoshow-media-studio-prod-db'
		);
	});
}

export function verify({ root = REPO_ROOT, mode = 'static', env = null } = {}) {
	const findings = [];
	const configs = [];
	const parsedConfigs = [];
	const rows = [];
	const workers = [];

	const files = wranglerFiles(root);
	if (files.length === 0) {
		return {
			schema: SCHEMA,
			ok: false,
			class: CLASS_CONFIG_UNPARSABLE,
			message: 'no wrangler*.jsonc files found',
			configs,
			findings
		};
	}

	for (const file of files) {
		const configPath = join(root, file);
		let config;
		try {
			config = readJson(configPath);
		} catch (error) {
			findings.push({
				class: CLASS_CONFIG_UNPARSABLE,
				file,
				message: error instanceof Error ? error.message : String(error)
			});
			continue;
		}
		configs.push({ file, name: String(config.name ?? ''), envs: Object.keys(config.env ?? {}) });
		parsedConfigs.push({ file, config });
		rows.push(...d1Rows(file, config));
		workers.push(...workerNames(file, config));
	}

	for (const { file, config } of parsedConfigs) {
		findings.push(...remotePlaneFindings(file, config));
	}

	const parsingFailed = findings.some((f) => f.class === CLASS_CONFIG_UNPARSABLE);
	const shared = nonProdIds(rows);
	const prodRows = rows.filter((row) => row.env === 'prod');
	const prodSeen = new Map();
	const studioLedger = hasStudioLedger(parsedConfigs, prodRows);
	if (!studioLedger && parsedConfigs.some(({ file }) => STUDIO_LEDGER.has(file))) {
		findings.push({
			class: CLASS_D1_SHARED,
			severity: 'critical',
			env: 'prod',
			message: 'Studio requires its pinned production ledger on web, assets and generation only'
		});
	}
	for (const row of prodRows) {
		if (row.id && shared.has(row.id)) {
			findings.push({
				class: CLASS_D1_SHARED,
				severity: 'critical',
				file: row.config,
				binding: row.binding,
				env: 'prod',
				database_name: row.name,
				database_id: row.id,
				message: `prod binding ${row.binding || '(unnamed)'} reuses a local/dev database_id`
			});
		}
		if (row.id && prodSeen.has(row.id) && !(studioLedger && row.id === STUDIO_PROD_DB)) {
			findings.push({
				class: CLASS_D1_SHARED,
				severity: 'critical',
				file: row.config,
				binding: row.binding,
				env: 'prod',
				database_name: row.name,
				database_id: row.id,
				message: `two prod deployments share one database_id (also ${prodSeen.get(row.id)}.config)`
			});
		}
		if (row.id) prodSeen.set(row.id, { config: row.config, name: row.name });
	}
	const d1Blocked = findings.some((f) => f.class === CLASS_D1_SHARED);

	// release-manifest.json must name every declared Worker and reconcile the
	// package name. It is the deploy-facing manifest; silent drift here hides a
	// Worker from a release (the quality Worker was missing exactly this way).
	const manifestPath = join(root, 'release-manifest.json');
	let manifest = null;
	if (existsSync(manifestPath)) {
		try {
			manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
		} catch (error) {
			findings.push({
				class: CLASS_RELEASE_MANIFEST_DRIFT,
				file: 'release-manifest.json',
				message: `manifest is not valid JSON: ${error instanceof Error ? error.message : String(error)}`
			});
		}
	} else {
		findings.push({
			class: CLASS_RELEASE_MANIFEST_DRIFT,
			file: 'release-manifest.json',
			message: 'release-manifest.json is missing'
		});
	}

	const declaredWorkers = [
		...new Set(workers.filter((w) => w.env === 'local').map((w) => w.name))
	].sort();
	if (manifest && Array.isArray(manifest.workers)) {
		const listed = new Set(manifest.workers.map(String));
		for (const name of declaredWorkers) {
			if (name && !listed.has(name)) {
				findings.push({
					class: CLASS_RELEASE_MANIFEST_DRIFT,
					file: 'release-manifest.json',
					message: `worker ${name} is declared in wrangler config and missing from workers[]`
				});
			}
		}
		for (const name of listed) {
			if (!declaredWorkers.includes(name)) {
				findings.push({
					class: CLASS_RELEASE_MANIFEST_DRIFT,
					file: 'release-manifest.json',
					message: `workers[] lists ${name} but no wrangler config declares it`
				});
			}
		}
	}

	if (manifest) {
		const pkgPath = join(root, 'package.json');
		let pkgName = null;
		let pkgVersion = null;
		if (existsSync(pkgPath)) {
			try {
				const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
				pkgName = pkg.name ?? null;
				pkgVersion = typeof pkg.version === 'string' ? pkg.version.trim() : null;
			} catch {
				pkgName = null;
				pkgVersion = null;
			}
		}
		const service = typeof manifest.service === 'string' ? manifest.service : null;
		if (service && pkgName && service !== pkgName) {
			if (manifest.package_name !== pkgName) {
				findings.push({
					class: CLASS_PACKAGE_RECONCILIATION_MISSING,
					file: 'release-manifest.json',
					message: `service "${service}" differs from package.json name "${pkgName}"; record package_name: "${pkgName}"`
				});
			}
		}
		const manifestVersion =
			typeof manifest.version === 'string' ? manifest.version.trim() : null;
		if (manifestVersion && pkgVersion && manifestVersion !== pkgVersion) {
			findings.push({
				class: CLASS_RELEASE_MANIFEST_DRIFT,
				file: 'release-manifest.json',
				message: `release-manifest.json version "${manifestVersion}" differs from package.json version "${pkgVersion}"`
			});
		}
	}

	const structural = findings.filter(
		(f) =>
			f.class === CLASS_CONFIG_UNPARSABLE ||
			f.class === CLASS_RELEASE_MANIFEST_DRIFT ||
			f.class === CLASS_REQUIRED_VARS_MISSING ||
			f.class === CLASS_FEATURE_REMOTE_PLANE_NOT_DEV
	);
	const reconciliation = findings.filter((f) => f.class === CLASS_PACKAGE_RECONCILIATION_MISSING);
	const deployBlocked = d1Blocked;

	let ok;
	let refusal = null;
	if (parsingFailed) {
		ok = false;
		refusal = CLASS_CONFIG_UNPARSABLE;
	} else if (structural.length > 0 || reconciliation.length > 0) {
		ok = false;
		refusal = structural[0]?.class ?? CLASS_PACKAGE_RECONCILIATION_MISSING;
	} else if (mode === 'deploy') {
		// Only a prod deployment is refused by D1 sharing. `dev` and `local`
		// may share by contract, so their deploy gates stay green while the
		// prod gap is still reported.
		const blocked = env === 'prod' && deployBlocked;
		ok = !blocked;
		refusal = blocked ? CLASS_D1_SHARED : null;
	} else {
		ok = true;
	}

	return {
		schema: SCHEMA,
		mode,
		target: env,
		ok,
		class: refusal,
		configs,
		d1: {
			rows,
			local_dev_may_share: true,
			prod_must_be_distinct: true,
			prod_blocked: deployBlocked,
			block_class: deployBlocked ? CLASS_D1_SHARED : null
		},
		manifest: manifest
			? {
					service: manifest.service ?? null,
					package_name: manifest.package_name ?? null,
					workers: manifest.workers ?? []
				}
			: null,
		findings
	};
}

function print(result) {
	console.log(`config-verify · schema=${result.schema} · mode=${result.mode}`);
	if (result.target) console.log(`target=${result.target}`);
	for (const config of result.configs) {
		console.log(`config ${config.file} name=${config.name} envs=${config.envs.join(',') || '-'}`);
	}
	for (const row of result.d1.rows) {
		console.log(
			`d1 ${row.env.padEnd(5)} ${row.config} binding=${row.binding || '-'} name=${row.name || '-'} id=${row.id || '-'}`
		);
	}
	for (const finding of result.findings) {
		console.log(`FINDING [${finding.class}] ${finding.file}: ${finding.message}`);
	}
	if (result.d1.prod_blocked) {
		console.log(
			'PROD DEPLOY BLOCKED: d1_database_id_shared — provision a distinct prod database_id and re-run `node scripts/config-verify.mjs --env prod`.'
		);
	}
	if (result.ok) {
		console.log(
			result.mode === 'deploy'
				? 'CONFIG VERIFY: PASS (deploy gate)'
				: 'CONFIG VERIFY: PASS (static; prod deploy is reported separately)'
		);
	} else {
		console.log(`CONFIG VERIFY: FAIL (${result.class ?? 'findings'})`);
	}
}

function main(argv) {
	const json = argv.includes('--json');
	const staticMode = argv.includes('--static');
	const envIndex = argv.indexOf('--env');
	const targetEnv = envIndex >= 0 ? argv[envIndex + 1] : null;

	if (argv.includes('--help') || argv.includes('-h')) {
		console.log(
			'usage: node scripts/config-verify.mjs [--static] [--env <local|feature|dev|prod>] [--json]'
		);
		process.exit(0);
	}
	if (staticMode && targetEnv) {
		console.error('config-verify: --static and --env are mutually exclusive');
		process.exit(2);
	}
	if (targetEnv && !ENV_ORDER.includes(targetEnv)) {
		console.error(`config-verify: unknown env "${targetEnv}" (expected ${ENV_ORDER.join('|')})`);
		process.exit(2);
	}

	const mode = staticMode ? 'static' : 'deploy';
	const env = targetEnv ?? (staticMode ? null : 'prod');
	const result = verify({ mode, env: mode === 'deploy' ? env : null });

	if (json) console.log(JSON.stringify(result, null, 2));
	else print(result);

	if (result.ok) process.exit(0);
	if (result.class === CLASS_CONFIG_UNPARSABLE) process.exit(2);
	if (result.class === CLASS_D1_SHARED) process.exit(3);
	process.exit(1);
}

function isEntrypoint() {
	if (!process.argv[1]) return false;
	try {
		// Compare real paths: macOS `/tmp` is a symlink to `/private/tmp`, so a
		// lexical `resolve()` comparison silently skips `main()` on a copy.
		return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
	} catch {
		return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
	}
}

if (isEntrypoint()) main(process.argv.slice(2));
