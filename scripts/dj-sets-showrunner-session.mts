// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { resolveLocalShowrunnerSession } from '../src/lib/server/showrunner-live.ts';
import { ShowrunnerBrandedError } from '../src/lib/server/showrunner-branded.ts';

const sessionCookies = new Set(['access_token', 'refresh_token', 'remember_me']);

export function createDesktopShowrunnerSession(
	origin: string | (() => string | undefined) | undefined,
	fetchFn: typeof fetch
) {
	let active: { generation: string; origin: string; cookie: string } | undefined;
	let requestQueue = Promise.resolve();

	function resolveOrigin(): string | undefined {
		const raw = typeof origin === 'function' ? origin() : origin;
		return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
	}

	function connect() {
		const source = resolveLocalShowrunnerSession(resolveOrigin());
		if (!source.ok) {
			active = undefined;
			throw new ShowrunnerBrandedError(source.code, 401, source.message);
		}
		const launchOrigin = new URL(source.baseUrl).origin;
		if (!active || active.cookie !== source.cookie || active.origin !== launchOrigin) {
			active = { generation: randomUUID(), origin: launchOrigin, cookie: source.cookie };
		}
		const connection = active;
		const storage = process.env.SHOWRUNNER_STORAGE_STATE?.trim();
		const statePath = !process.env.SHOWRUNNER_COOKIE_HEADER?.trim() && storage && isAbsolute(storage) ? storage : null;

		const request: typeof fetch = (input, init) => {
			const url = input instanceof Request ? new URL(input.url) : new URL(input);
			if (url.origin !== launchOrigin) return fetchFn(input, init);
			const result = requestQueue.then(async () => {
				const now = connect();
				if (now.generation !== connection.generation) throw new ShowrunnerBrandedError(
					'showrunner_session_changed', 401, 'The Showrunner session changed. Search the private library again.');
				const before = statePath ? await readFile(statePath, 'utf8') : null;
				const headers = new Headers(init?.headers);
				headers.set('cookie', connection.cookie);
				const response = await fetchFn(input, { ...init, headers });
				const rotation = response.headers.getSetCookie().filter((cookie) =>
					sessionCookies.has(cookie.slice(0, cookie.indexOf('='))));
				if (statePath && before && rotation.length) {
					await saveRotation(statePath, before, url.hostname, rotation);
					const updated = resolveLocalShowrunnerSession(resolveOrigin());
					if (updated.ok) connection.cookie = updated.cookie;
					else active = undefined;
				}
				return response;
			});
			requestQueue = result.then(() => {}, () => {});
			return result;
		};

		return { baseUrl: source.baseUrl, generation: connection.generation, fetchFn: request,
			cachePath: statePath ? join(dirname(statePath), 'private-library-snapshot.json') : null,
			fingerprint: () => createHash('sha256').update(connection.cookie).digest('hex') };
	}

	return { connect };
}

async function saveRotation(path: string, original: string, host: string, updates: string[]) {
	const info = await lstat(path);
	const changed = () => new ShowrunnerBrandedError('showrunner_session_changed', 401,
		'The local Showrunner session changed during renewal. Reconnect and try again.');
	if (!info.isFile() || info.mode & 0o077 || await readFile(path, 'utf8') !== original) throw changed();
	const state = JSON.parse(original) as { cookies: Array<{ name: string; domain: string }> };
	for (const update of updates) {
		const [pair, ...attributes] = update.split(';');
		const delimiter = pair.indexOf('=');
		const name = pair.slice(0, delimiter);
		const value = pair.slice(delimiter + 1);
		if (/[^\x21-\x7e]/u.test(value)) throw changed();
		const maxAge = attributes.find((attribute) => /^\s*max-age=/iu.test(attribute));
		const lifetime = maxAge ? Number(maxAge.split('=')[1]) : undefined;
		const expired = lifetime !== undefined && Number.isFinite(lifetime) && lifetime <= 0;
		state.cookies = state.cookies.filter((cookie) => cookie.name !== name);
		if (value && !expired) {
			state.cookies.push(Object.assign({ name, domain: host }, { value, path: '/', secure: true, httpOnly: true,
				...(lifetime && Number.isFinite(lifetime) ? { expires: Date.now() / 1000 + lifetime } : {}) }));
		}
	}
	const temporary = path + '.' + randomUUID() + '.tmp';
	try {
		await writeFile(temporary, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
		if (await readFile(path, 'utf8') !== original) throw changed();
		await rename(temporary, path);
	} finally {
		await rm(temporary, { force: true });
	}
}
