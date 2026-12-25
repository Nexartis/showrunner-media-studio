// SPDX-License-Identifier: MIT
import { existsSync } from 'node:fs';
import process from 'node:process';
import { spawnSync } from 'node:child_process';

const candidateOrigins = [
	process.env.MEDIA_STUDIO_ORIGIN,
	process.env.MEDIA_STUDIO_PORT ? `http://127.0.0.1:${process.env.MEDIA_STUDIO_PORT}` : null,
	process.env.MEDIA_STUDIO_PORT ? `http://localhost:${process.env.MEDIA_STUDIO_PORT}` : null,
	'http://127.0.0.1:5191',
	'http://localhost:5191',
	'http://127.0.0.1:5180',
	'http://localhost:5180',
	'http://localhost:5173',
	'http://127.0.0.1:5173',
	'http://localhost:5176',
	'http://127.0.0.1:5176'
].filter(Boolean);

const checks = [];
const ffmpegExecutable = process.env.MEDIA_STUDIO_FFMPEG_PATH ?? 'ffmpeg';
for (const [name, executable] of [
	['ffmpeg media runtime', ffmpegExecutable],
	['ffprobe media runtime', process.env.MEDIA_STUDIO_FFPROBE_PATH ?? 'ffprobe']
]) {
	const probe = spawnSync(executable, ['-version'], { encoding: 'utf8' });
	checks.push([
		name,
		probe.status === 0,
		probe.error?.code === 'ENOENT'
			? `local_media_dependency_missing:${executable}`
			: probe.status === 0
				? undefined
				: `local_media_dependency_unusable:${executable}`
	]);
}

const filtersProbe = spawnSync(ffmpegExecutable, ['-hide_banner', '-filters'], {
	encoding: 'utf8',
	timeout: 5000
});
const hasDrawtext =
	filtersProbe.status === 0 && /\bdrawtext\b/u.test(filtersProbe.stdout ?? '');
checks.push([
	'ffmpeg drawtext filter',
	hasDrawtext,
	hasDrawtext
		? undefined
		: `local_media_dependency_drawtext_missing:${ffmpegExecutable} (branding overlays require libfreetype/drawtext)`
]);

if (process.platform === 'linux') {
	const webkitCandidates = [
		'/usr/lib/libwebkit2gtk-4.1.so.0',
		'/usr/lib64/libwebkit2gtk-4.1.so.0',
		'/usr/lib/x86_64-linux-gnu/libwebkit2gtk-4.1.so.0',
		'/usr/lib/aarch64-linux-gnu/libwebkit2gtk-4.1.so.0'
	];
	let hasWebkit = webkitCandidates.some((p) => existsSync(p));
	if (!hasWebkit) {
		const ld = spawnSync('ldconfig', ['-p'], { encoding: 'utf8', timeout: 5000 });
		if (ld.status === 0 && /libwebkit2gtk-4\.1\.so/u.test(ld.stdout ?? '')) {
			hasWebkit = true;
		}
	}
	if (!hasWebkit) {
		const pc = spawnSync('pkg-config', ['--exists', 'webkit2gtk-4.1'], {
			stdio: 'ignore',
			timeout: 5000
		});
		if (pc.status === 0) hasWebkit = true;
	}
	checks.push([
		'linux webkit2gtk-4.1 runtime',
		hasWebkit,
		hasWebkit
			? undefined
			: 'linux_webkit2gtk_4_1_missing (install webkit2gtk-4.1 gtk3 on Arch/Omarchy or libwebkit2gtk-4.1-0 on Debian/Ubuntu)'
	]);
}

let healthResponse = null;
let healthBody = null;
let healthError = null;

for (const origin of candidateOrigins) {
	try {
		const res = await fetch(`${origin}/api/health`, {
			redirect: 'error',
			signal: AbortSignal.timeout(1500)
		});
		if (res.ok) {
			const parsed = await res.json().catch(() => null);
			const svc = parsed?.data?.service;
			if (svc === 'musicvideoshow-media-studio' || svc === 'showrunner-media-studio') {
				healthResponse = res;
				healthBody = parsed;
				break;
			}
		}
	} catch (err) {
		healthError = err;
	}
}

if (healthResponse && healthBody) {
	checks.push(['loopback health', healthResponse.ok]);
	checks.push([
		'service identity',
		healthBody?.data?.service === 'musicvideoshow-media-studio' ||
			healthBody?.data?.service === 'showrunner-media-studio',
		healthBody?.data?.service ? `service=${healthBody.data.service}` : 'service_identity_missing'
	]);
	checks.push(['local runtime', healthBody?.data?.runtime === 'local']);
	// A working API can still serve a broken SvelteKit page. Probe the same origin.
	try {
		const page = await fetch(new URL('/', healthResponse.url), {
			headers: { accept: 'text/html' },
			redirect: 'error',
			signal: AbortSignal.timeout(15_000)
		});
		const html = /^text\/html(?:;|$)/i.test(page.headers.get('content-type') ?? '');
		checks.push([
			'Studio page',
			page.status === 200 && html,
			`HTTP ${page.status}${html ? '' : ' (expected HTML)'}`
		]);
		await page.body?.cancel();
	} catch (err) {
		checks.push(['Studio page', false, err instanceof Error ? err.message : String(err)]);
	}
} else {
	checks.push([
		'loopback health',
		false,
		healthError instanceof Error ? healthError.message : String(healthError)
	]);
}
const failed = checks.some(([, passed]) => !passed);
if (process.argv.includes('--json')) {
	console.log(
		JSON.stringify(
			{
				ok: !failed,
				checks: checks.map(([name, passed, detail]) => ({
					name,
					passed,
					...(detail ? { detail } : {})
				}))
			},
			null,
			2
		)
	);
} else {
	for (const [name, passed, detail] of checks)
		console.log(`${passed ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}
if (failed) process.exitCode = 1;
