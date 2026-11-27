/**
 * DJ Sets compilation editor server.
 *
 *   node scripts/dj-sets-editor-server.mjs <outDir> [port]
 *
 * Serves the v2 drafts with HTTP Range support, the editor page, and a small
 * JSON API for the catalog and the per-compilation order state.
 */
import http from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { extname, join, normalize, resolve, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const OUT = resolve(process.argv[2] || join(REPO, '.media-studio', 'artifacts', 'dj-sets-drafts-v2'));
const PORT = Number(process.argv[3] || 8089);

const TYPES = {
	'.mp4': 'video/mp4',
	'.m4v': 'video/mp4',
	'.mov': 'video/quicktime',
	'.html': 'text/html; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.json': 'application/json',
	'.jpg': 'image/jpeg',
	'.png': 'image/png',
	'.md': 'text/markdown; charset=utf-8'
};

function json(res, status, body) {
	res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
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
	let stat;
	try {
		stat = statSync(file);
	} catch {
		res.writeHead(404).end('not found');
		return;
	}
	if (stat.isDirectory()) {
		res.writeHead(302, { Location: `${file.endsWith(sep) ? file : `${file}/`}editor.html` }).end();
		return;
	}
	const type = TYPES[extname(file).toLowerCase()] || 'application/octet-stream';
	const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes' };
	const range = req.headers.range;
	if (range) {
		const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
		if (match) {
			let start;
			let end;
			if (match[1] === '') {
				const suffix = Number(match[2] || 0);
				start = Math.max(0, stat.size - suffix);
				end = stat.size - 1;
			} else {
				start = Number(match[1]);
				end = match[2] === '' ? stat.size - 1 : Math.min(Number(match[2]), stat.size - 1);
			}
			if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
				res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }).end();
				return;
			}
			res.writeHead(206, {
				...headers,
				'Content-Range': `bytes ${start}-${end}/${stat.size}`,
				'Content-Length': end - start + 1
			});
			if (req.method === 'HEAD') return res.end();
			createReadStream(file, { start, end }).pipe(res);
			return;
		}
	}
	res.writeHead(200, { ...headers, 'Content-Length': stat.size });
	if (req.method === 'HEAD') return res.end();
	createReadStream(file).pipe(res);
}

async function main() {
	http
		.createServer(async (req, res) => {
			try {
				const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
				const pathname = decodeURIComponent(url.pathname);

				if (pathname === '/api/catalog' && req.method === 'GET') {
					return json(res, 200, JSON.parse(await readFile(join(OUT, 'catalog-v2.json'), 'utf8')));
				}
				if (pathname === '/api/state' && req.method === 'GET') {
					return json(res, 200, JSON.parse(await readFile(join(OUT, 'state-v2.json'), 'utf8')));
				}
				if (pathname === '/api/state' && req.method === 'PUT') {
					const body = JSON.parse(await readBody(req));
					if (!body || !Array.isArray(body.comps)) return json(res, 400, { ok: false, error: 'invalid_state' });
					const next = {
						schema: 'aimvs-editor-state/v1',
						revision: Number(body.revision || 0) + 1,
						comps: body.comps.map((comp) => ({
							id: String(comp.id),
							name: String(comp.name),
							clipIds: Array.isArray(comp.clipIds) ? comp.clipIds.map(String) : []
						}))
					};
					await writeFile(join(OUT, 'state-v2.json'), `${JSON.stringify(next, null, 2)}\n`);
					return json(res, 200, { ok: true, revision: next.revision });
				}
				if (pathname === '/api/render' && req.method === 'POST') {
					const body = JSON.parse(await readBody(req));
					const compId = String(body?.compId || '');
					if (!/^comp-\d{2}$/u.test(compId)) return json(res, 400, { ok: false, error: 'invalid_comp' });
					const child = spawn('npx', ['tsx', join(REPO, 'scripts', 'dj-sets-render-state.mts'), '--comp', compId], {
						cwd: REPO,
						detached: true,
						stdio: 'ignore'
					});
					child.unref();
					return json(res, 202, { ok: true, started: true, compId });
				}

				const rel = pathname === '/' ? '/editor.html' : pathname;
				const file = resolve(join(OUT, normalize(rel)));
				if (file !== OUT && !file.startsWith(OUT + sep)) return res.writeHead(403).end('forbidden');
				return serveFile(req, res, file);
			} catch (error) {
				json(res, 500, { ok: false, error: error instanceof Error ? error.message : 'server_error' });
			}
		})
		.listen(PORT, '127.0.0.1', () => process.stdout.write(`editor on http://127.0.0.1:${PORT}/ serving ${OUT}\n`));
}

main();
