// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');

describe('per-Worker startup proof workflow', () => {
	it.each([
		['web', 'Startup — web', 'dist-ci/web/'],
		['generation', 'Startup — generation', 'dist-ci/generation/'],
		['assets', 'Startup — assets', 'dist-ci/assets/'],
		['quality', 'Startup — quality', 'dist-ci/quality/']
	])('gives %s an independent status and uploaded proof', (worker, displayName, proofPath) => {
		const job = workflowJob(`startup-${worker}`);
		expect(job).toContain(`name: ${displayName}`);
		expect(job).toContain(`pnpm run deploy:dry-run:${worker}`);
		expect(job).toContain(`pnpm run check:startup:${worker}`);
		expect(job).toContain('uses: actions/upload-artifact@');
		expect(job).toContain(`name: startup-proof-${worker}`);
		expect(job).toContain(`path: ${proofPath}`);
		for (const other of ['web', 'generation', 'assets', 'quality'].filter(
			(name) => name !== worker
		)) {
			expect(job).not.toContain(`check:startup:${other}`);
		}
	});

	it('does not collapse startup checks into Worker contracts', () => {
		const aggregate = workflowJob('worker-contracts');
		expect(aggregate).not.toContain('check:startup:');
		expect(aggregate).not.toContain('deploy:dry-run:');
	});
});

function workflowJob(jobId: string): string {
	const startMarker = `\n  ${jobId}:\n`;
	const start = workflow.indexOf(startMarker);
	if (start < 0) throw new Error(`Missing workflow job ${jobId}`);
	const bodyStart = start + startMarker.length;
	const next = /\n {2}[a-z0-9-]+:\n/gu.exec(workflow.slice(bodyStart));
	return workflow.slice(bodyStart, next ? bodyStart + next.index : undefined);
}
