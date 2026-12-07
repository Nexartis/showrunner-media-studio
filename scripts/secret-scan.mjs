import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const files = execFileSync(
	'git',
	['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
	{ encoding: 'utf8' }
)
	.split('\0')
	.filter(Boolean);

const signatures = [
	['private key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u],
	['GitHub token', /\bgh[opusr]_[A-Za-z0-9_]{30,}\b/u],
	['AWS access key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/u],
	['JWT', /\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/u],
	[
		'populated secret assignment',
		/(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret)\s*[:=]\s*["'](?!test-key\b|fixture\b|placeholder\b|example\b)[^"'\r\n]{16,}["']/iu
	]
];

const findings = [];
for (const file of files) {
	if (file === 'scripts/secret-scan.mjs') continue;
	let size;
	try {
		size = statSync(file).size;
	} catch {
		continue;
	}
	if (size > 2 * 1024 * 1024) continue;
	let contents;
	try {
		contents = readFileSync(file, 'utf8');
	} catch {
		continue;
	}
	if (contents.includes('\0')) continue;
	const isHistoricalHandoffPatch =
		file.startsWith('docs/workspace-handoffs/') && file.endsWith('.patch');
	for (const [label, pattern] of signatures) {
		if (isHistoricalHandoffPatch && label === 'populated secret assignment') continue;
		if (pattern.test(contents)) findings.push(`${file}: ${label}`);
	}
}

if (findings.length) {
	console.error(['FAIL secret scan', ...findings].join('\n'));
	process.exitCode = 1;
} else {
	console.log(`PASS secret scan (${files.length} candidate files)`);
}
