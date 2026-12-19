// SPDX-License-Identifier: MIT
// node scripts/studio-tour.mjs /path/to/12s-1600x900-ident.mp4
import sharp from 'sharp';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const chapters = [
	[
		'SHOWRUNNER MEDIA STUDIO',
		'Turn submissions',
		'into a show.',
		'A production desk for music video teams.'
	],
	[
		'01   /   INBOX & SYNC',
		'Start with',
		'new arrivals.',
		'Check the source and preview each video.'
	],
	[
		'02   /   BRAND & LABEL',
		'Get the',
		'credit right.',
		'Verify the creator before rendering a label.'
	],
	['03   /   SHOW COMPILER', 'Shape the', 'running order.', 'Sequence clips and check the timing.'],
	[
		'04   /   MASTER & DELIVER',
		'Review the',
		'final cut.',
		'Check the master and splits before delivery.'
	],
	[
		'SHOWRUNNER MEDIA STUDIO',
		'Your team',
		'calls the cut.',
		'Open the inbox to start your next show.'
	]
];
const out = spawn(
	'ffmpeg',
	[
		'-loglevel',
		'error',
		'-stream_loop',
		'1',
		'-i',
		process.argv[2],
		'-f',
		'rawvideo',
		'-r',
		'24',
		'-s',
		'1600x900',
		'-pix_fmt',
		'rgba',
		'-i',
		'pipe:0',
		'-filter_complex',
		'[0:v][1:v]overlay=shortest=1:format=auto,format=yuv420p',
		'-t',
		'24',
		'-an',
		'-c:v',
		'libx264',
		'-crf',
		'18',
		'-preset',
		'fast',
		'-movflags',
		'+faststart',
		'-y',
		'static/assets/studio-tour.mp4'
	],
	{ stdio: ['pipe', 'inherit', 'inherit'] }
);
const finish = once(out, 'exit');
const colors = ['#84e2ff', '#a6e8ff', '#ffabcf', '#d6afff', '#b7fbd4', '#86e7ff'];
const t = (x, y, size, copy, color = '#fff', weight = 500, ls = 0) =>
	`<text x="${x}" y="${y}" fill="${color}" font-family="Helvetica Neue,Arial,sans-serif" font-weight="${weight}" font-size="${size}" letter-spacing="${ls}">${copy.replaceAll('&', '&amp;')}</text>`;
const rect = (x, y, w, h, c, r = 10, a = 1) =>
	`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${c}" opacity="${a}"/>`;
const group = (x, y, a, g) => `<g opacity="${a}" transform="translate(${x} ${y})">${g}</g>`;
const ease = (x) => 1 - (1 - Math.min(1, Math.max(0, x))) ** 3;
const wave = (x, y, n, c, u) =>
	Array.from({ length: n }, (_, j) => {
		const h = 10 + Math.abs(32 * Math.sin(j * 0.55 - u * 4) + 19 * Math.sin(j * 0.17 + u * 9));
		return rect(x + j * 7, y - h / 2, 4, h, c, 2, 0.8);
	}).join('');
function scene(k, u, c) {
	let body = '';
	const titles = ['Celestial Drift', 'Afterglow', 'Solar Tide'];
	if (k === 1 || k === 4) {
		const left = k === 1 ? titles : ['Master preview', 'Creator splits', 'Final sign-off'];
		const right = k === 1 ? ['03:42', '02:56', '04:18'] : ['Checked', 'Reviewed', 'Pending'];
		body = left
			.map((a, i) => {
				const b = ease(5 * u - i * 0.46);
				const shade = k === 4 && i === 2 ? '#ffd194' : colors[1 + i];
				return group(
					(1 - b) * 50,
					i * 91,
					b,
					rect(0, 0, 480, 79, '#242434', 13, 0.98) +
						rect(13, 13, 66, 53, shade, 6, 0.21) +
						(k === 1 ? wave(22, 40, 7, shade, u) : t(33, 49, 26, i === 2 ? '…' : '✓', shade, 600)) +
						t(100, 48, 23, a, '#fff', 600) +
						t(362, 47, 19, right[i], shade, 500)
				);
			})
			.join('');
	}
	if (k === 2) {
		body = rect(0, 0, 480, 262, 'url(#shot)', 12, 0.96);
		for (let j = 0; j < 20; j++)
			body += `<path d="M 0 ${50 + 8 * j} Q ${295 + u * 180} ${-145 + j * 18}, 480 ${140 + j * 6}" stroke="#ffdef6" stroke-width="1" fill="none" opacity=".34"/>`;
		body += rect(396, 20, 60, 34, '#141525', 5, 0.84) + t(406, 44, 18, 'CH 1', '#fff', 700);
		const a = ease((u - 0.15) * 4);
		body += group(
			21,
			126 + 26 * (1 - a),
			a,
			rect(0, 0, 342, 109, '#0b0a17', 5, 0.94) +
				rect(0, 0, 6, 109, c, 2) +
				t(22, 45, 32, titles[0], '#fff', 700) +
				t(23, 81, 22, 'Studio demo   /   @example', c)
		);
	}
	if (k === 3) {
		body =
			t(0, 32, 25, '01    ' + titles[0]) +
			t(383, 32, 24, '03:42', c, 600) +
			rect(0, 60, 480, 2, '#9498ae', 1, 0.5);
		for (let i = 0; i < 30; i++) body += rect(i * 16, 77, 2, i % 5 ? 8 : 16, '#a0a6b4', 1);
		let x = 0;
		for (const [j, w] of [160, 125, 191].entries()) {
			body +=
				rect(x, 103, w, 105, colors[j + 1], 6, 0.93) +
				wave(x + 10, 154, Math.floor((w - 15) / 7), '#242139', 0.55);
			x += w + 2;
		}
		const cursor = 45 + u * 370;
		body +=
			rect(0, 218, 240, 35, '#6654a1', 5) +
			rect(cursor - 2, 77, 4, 190, '#fff', 2) +
			rect(cursor - 8, 72, 16, 16, '#fff', 4);
	}
	if (!body) return '';
	return group(
		858 + 36 * (1 - ease(u * 3)),
		245,
		ease(u * 4),
		rect(-1, -1, 562, 407, '#cdc7ff', 26, 0.48) +
			rect(0, 0, 560, 405, '#0b0c18', 25, 0.95) +
			t(
				40,
				55,
				19,
				['', 'NEW SUBMISSIONS', 'LABEL PREVIEW', 'RUNNING ORDER', 'REVIEW CHECKLIST'][k],
				c,
				700,
				2
			) +
			t(427, 55, 16, 'DEMO', '#c2c5d8', 600, 2) +
			group(40, 99, 1, body)
	);
}
for (let i = 0; i < 576; i++) {
	const k = Math.floor(i / 96),
		u = (i % 96) / 96,
		c = colors[k],
		[section, a, b, d] = chapters[k];
	const opacity = (k === 0 ? 1 : ease(u * 8)) * (k === 5 ? 1 : ease((1 - u) * 10));
	const svg = `<svg width="1600" height="900" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="shade"><stop stop-color="#050611" stop-opacity=".97"/><stop offset=".46" stop-color="#050611" stop-opacity=".78"/><stop offset=".85" stop-color="#050611" stop-opacity=".04"/></linearGradient><linearGradient id="shot" x2="1" y2="1"><stop stop-color="#433893"/><stop offset=".55" stop-color="#a23e86"/><stop offset="1" stop-color="#f79a70"/></linearGradient></defs>
 ${rect(0, 0, 1600, 900, 'url(#shade)', 0)}
 ${group(0, 0, opacity, group(112, 305 + 30 * (1 - ease(u * 4)), 1, rect(0, -18, 40, 4, c, 2) + t(60, -8, 23, section, c, 700, 3) + t(-4, 105, 88, a, '#fafaff', 700, -3) + t(-4, 203, 88, b, '#fafaff', 700, -3) + t(0, 278, 30, d, '#e3e3f0', 400)) + scene(k, u, c))}
 ${Array.from({ length: 6 }, (_, j) => rect(112 + j * 81, 770, 70, 5, '#b0b7cc', 2, 0.36) + rect(112 + j * 81, 770, j === k ? u * 70 : j < k ? 70 : 0, 5, c, 2)).join('')}
 </svg>`;
	const frame = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer();
	if (!out.stdin.write(frame)) await once(out.stdin, 'drain');
}
out.stdin.end();
const [code] = await finish;
if (code) throw Error('Video encoder failed');
