// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Validate evidence from the workspace signer before exposing a release artifact.
// A successful process exit can also describe a dry run or an advisory check.
export function verifySigningResult(result, artifact, identity, mode) {
	const required = ['codesign', 'codesign-verify'];
	if (artifact.endsWith('.app')) required.push('codesign-nested');
	if (mode === 'distribution') required.push('notarize', 'staple', 'staple-validate', 'spctl-assess');
	if (
		!['distribution', 'sign-only'].includes(mode) ||
		!/^Developer ID Application: .+ \([A-Z0-9]{10}\)$/u.test(identity) ||
		result?.ok !== true || result.dryRun || result.mode !== 'sign' ||
		result.artifact !== resolve(artifact) || result.identity !== identity ||
		!Array.isArray(result.steps) ||
		!required.every(name => {
			const entries = result.steps.filter(s => s.step === name);
			return entries.length === 1 && entries[0].status === 'ok' && !entries[0].advisory;
		})
	) throw new Error('ms_package_signing_evidence_invalid');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	const [artifact, identity, mode] = process.argv.slice(2);
	verifySigningResult(JSON.parse(readFileSync(0, 'utf8')), artifact, identity, mode);
}
