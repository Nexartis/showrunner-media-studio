import process from 'node:process';
import { spawnSync } from 'node:child_process';

const url = 'http://127.0.0.1:5176/api/health';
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
try {
	const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(1500) });
	const body = await response.json();
	checks.push(['loopback health', response.ok]);
	checks.push(['service identity', body?.data?.service === 'musicvideoshow-media-studio']);
	checks.push(['local runtime', body?.data?.runtime === 'local']);
} catch (error) {
	checks.push(['loopback health', false, error instanceof Error ? error.message : String(error)]);
}
for (const [name, passed, detail] of checks)
	console.log(`${passed ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
if (checks.some(([, passed]) => !passed)) process.exitCode = 1;
