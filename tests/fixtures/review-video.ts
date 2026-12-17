// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { mkdirSync, copyFileSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';

export function reviewVideo(source: string) {
	execFileSync('ffmpeg', [
		'-v',
		'error',
		'-y',
		'-f',
		'lavfi',
		'-i',
		'color=c=navy:s=320x180:r=24',
		'-f',
		'lavfi',
		'-i',
		'sine=frequency=440',
		'-t',
		'1',
		'-c:v',
		'libx264',
		'-threads',
		'1',
		'-pix_fmt',
		'yuv420p',
		'-c:a',
		'aac',
		source
	]);
	const dir = join(dirname(source), '_branded_fixture');
	mkdirSync(dir, { recursive: true });
	const preview = join(dir, basename(source, '.mp4') + '__collection-standard.mp4');
	copyFileSync(source, preview);
	return preview;
}
