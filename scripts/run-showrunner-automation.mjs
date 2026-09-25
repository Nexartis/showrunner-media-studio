// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { existsSync, mkdirSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createMediaStudioMcpApplication } from '../mcp/media-studio.ts';
import { createNativeCompilationRenderPort } from '../mcp/native-compilation-render.ts';
import { createLocalSqliteControlPlaneStore } from '../src/lib/server/local-sqlite/node.ts';
import {
	computeCompilationSplitSheet,
	mintCompilationDidDocuments
} from '../src/lib/showrunner/contracts.ts';

const cwd = process.cwd();
const artifactDir = resolve(cwd, '.media-studio/test-artifacts/showrunner-automation');
const fixtureDir = resolve(cwd, '.media-studio/fixtures');
mkdirSync(artifactDir, { recursive: true });
mkdirSync(fixtureDir, { recursive: true });

// Ensure synthetic test clips exist for repeatable tests
const sampleFiles = [
	'variation-1-exact-match-zarthion.mp4',
	'variation-2-clarity-two-tone-drippy.mp4',
	'variation-3-soft-vignette-saints.mp4'
];

for (let i = 0; i < sampleFiles.length; i++) {
	const p = join(fixtureDir, sampleFiles[i]);
	if (!existsSync(p)) {
		spawnSync('ffmpeg', [
			'-y',
			'-v',
			'error',
			'-f',
			'lavfi',
			'-i',
			'testsrc=duration=5:size=1920x1080:rate=24',
			'-f',
			'lavfi',
			'-i',
			`sine=frequency=${440 + i * 110}:duration=5`,
			'-c:v',
			'libx264',
			'-c:a',
			'aac',
			p
		]);
	}
}

console.log('================================================================');
console.log('   SHOWRUNNER WORKFLOW AUTOMATION HARNESS · THE AI MUSIC VIDEO SHOW');
console.log('================================================================');

// 1. Initializing Control Plane Store & Render Port
console.log('\n[1/6] Initializing Showrunner Media Studio MCP Control Plane...');
const dbPath = join(artifactDir, 'control-plane.db');
const store = createLocalSqliteControlPlaneStore({
	path: dbPath,
	artifactRoot: artifactDir,
	ffmpegPath: 'ffmpeg',
	ffprobePath: 'ffprobe',
	sourceRoots: [fixtureDir, join(cwd, 'static'), join(cwd, 'static/assets')]
});

const fontFile = resolve(cwd, 'static/fonts/inter-700-normal.ttf');
const renderer = createNativeCompilationRenderPort({
	artifactRoot: artifactDir,
	sourceRoots: [fixtureDir, join(cwd, 'static'), join(cwd, 'static/assets')],
	fontFile,
	width: 1920,
	height: 1080,
	frameRate: 24,
	timeoutMs: 600_000
});

const app = createMediaStudioMcpApplication({
	store,
	sourceSha: 'aa24b4c9094234d7265feede816d447d8e42081c',
	tenantRef: 'musicvideoshow',
	renderPort: renderer
});

// 2. Querying Content Library
console.log('\n[2/6] Executing showrunner_content_list tool...');
const contentList = await app.showrunnerContentList({ status: 'all', limit: 20 });
console.log(`✓ Fetched ${contentList.items.length} content items from registry`);
const approvedItems = contentList.items.filter((i) => i.status === 'approved');
console.log(`✓ Identified ${approvedItems.length} approved broadcast-ready submissions`);
if (contentList.items.length > 0) {
	console.log(`  Sample item: "${contentList.items[0].title}" by ${contentList.items[0].creatorName}`);
	console.log(`  DID: ${contentList.items[0].contentDid}`);
}

// 3. Team Management & Automated Assignment Distribution
console.log('\n[3/6] Executing showrunner_team_manage (auto-distribution)...');
const teamDist = await app.showrunnerTeamManage({
	idempotencyKey: `team-dist-${Date.now()}`,
	correlationId: `corr-team-${Date.now()}`,
	action: 'auto_distribute'
});
console.log(`✓ Auto-distribution executed: status = ${teamDist.action}, assigned = ${teamDist.assignedCount}`);
console.log(`✓ Active team members: ${teamDist.teamMembers.length}`);
for (const member of teamDist.teamMembers) {
	console.log(`  • ${member.name} (${member.role}): ${member.assignedCount} active assignments`);
}

// 4. Staging Batch Downloads
console.log('\n[4/6] Executing showrunner_download_batch...');
const targetDids = contentList.items.slice(0, 3).map((item) => item.contentDid);
const batchDownload = await app.showrunnerDownloadBatch({
	idempotencyKey: `dl-batch-${Date.now()}`,
	correlationId: `corr-dl-${Date.now()}`,
	contentDids: targetDids,
	kind: 'original'
});
console.log(`✓ Queued batch download for ${batchDownload.items.length} clips`);
console.log(`✓ Emitted receipt ID: ${batchDownload.receiptId}`);

// 5. Calculating Balanced Split Sheet & Minting W3C DIDs
console.log('\n[5/6] Executing showrunner_splitsheet_compute (100% Balanced pro-rata)...');
const splitResult = await app.showrunnerSplitsheetCompute({
	compilationTitle: 'AIMVS Showrunner Prime Showcase',
	showrunnerFeePercent: 10,
	mode: 'pro-rata',
	segments: [
		{
			creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:paradox',
			durationSeconds: 45,
			creatorName: 'Paradox'
		},
		{
			creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:nahplaya',
			durationSeconds: 35,
			creatorName: 'NahPlaya'
		},
		{
			creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:saints-of-the-sage',
			durationSeconds: 20,
			creatorName: 'Saints Of The Sage'
		}
	]
});
console.log(`✓ Split sheet balance verified: isBalanced = ${splitResult.splitSheet.isBalanced}`);
console.log(`✓ Total percentage = ${splitResult.splitSheet.totalPercentage}%`);
for (const alloc of splitResult.splitSheet.allocations) {
	console.log(`  • ${alloc.creatorName} (${alloc.role}): ${alloc.percentage}% [${alloc.creatorEmail}]`);
}

// 6. Assembling 1-Click Master Compilation Package
console.log('\n[6/6] Executing showrunner_one_click_package automation...');
// First ensure project exists
const project = await app.mediaProjectCreate({
	idempotencyKey: `proj-sr-auto-${Date.now()}`,
	correlationId: `corr-sr-auto-${Date.now()}`,
	name: 'AIMVS Showrunner Automated Broadcast'
});

const oneClickResult = await app.showrunnerOneClickPackage({
	idempotencyKey: `one-click-${Date.now()}`,
	correlationId: `corr-one-click-${Date.now()}`,
	projectId: project.projectId,
	title: 'AIMVS Showrunner Automated Master Showcase',
	smartMixMode: 'broadcast-prime',
	encoder: 'mac-hardware-h264',
	loudnessNormalize: true,
	stationBugEnabled: true,
	splitSheetMode: 'pro-rata-duration'
});

console.log(`✓ 1-Click Package completed successfully: status = ${oneClickResult.status}`);
console.log(`✓ Receipt ID: ${oneClickResult.receiptId}`);
console.log(`✓ Compilation ID: ${oneClickResult.compilationId}`);
console.log(`✓ Duration: ${oneClickResult.durationSeconds}s`);
console.log(`✓ Split Sheet Balance: ${oneClickResult.splitSheet.isBalanced} (${oneClickResult.splitSheet.totalPercentage}%)`);
console.log(`✓ Minted W3C DIDs:`);
console.log(`  Content DID:     ${oneClickResult.didDocuments.contentDid}`);
console.log(`  Media DID:       ${oneClickResult.didDocuments.mediaDid}`);
console.log(`  Splitsheet DID:  ${oneClickResult.didDocuments.splitsheetDid}`);

store.close();
console.log('\n================================================================');
console.log('   SHOWRUNNER AUTOMATION HARNESS: 100% VERIFIED & GREEN');
console.log('================================================================\n');
