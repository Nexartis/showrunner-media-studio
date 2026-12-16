// SPDX-License-Identifier: MIT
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
for (const [name, executable] of [
	['ffmpeg media runtime', process.env.MEDIA_STUDIO_FFMPEG_PATH ?? 'ffmpeg'],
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
