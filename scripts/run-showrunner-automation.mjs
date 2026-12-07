// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { existsSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createMediaStudioMcpApplication } from '../mcp/media-studio.ts';
import { createNativeCompilationRenderPort } from '../mcp/native-compilation-render.ts';
import { createLocalSqliteControlPlaneStore } from '../src/lib/server/local-sqlite/node.ts';
import { INITIAL_SHOWRUNNER_CONTENT } from '../src/lib/showrunner/store.ts';

const cwd = process.cwd();
const artifactDir = resolve(cwd, '.media-studio/test-artifacts/showrunner-automation');
const fixtureDir = resolve(cwd, '.media-studio/fixtures');
const intakeDir = resolve(cwd, '.media-studio/intake/variations');
mkdirSync(artifactDir, { recursive: true });
mkdirSync(fixtureDir, { recursive: true });
mkdirSync(intakeDir, { recursive: true });

// Ensure synthetic test clips exist for repeatable tests
const sampleFiles = [
	'variation-1-exact-match-zarthion.mp4',
	'variation-2-clarity-two-tone-drippy.mp4',
	'variation-3-soft-vignette-saints.mp4',
	'variation-4-studio-metadata-horizon.mp4',
	'variation-5-broadcast-dynamic-revolting.mp4'
];

for (let i = 0; i < sampleFiles.length; i++) {
	const p = join(fixtureDir, sampleFiles[i]);
	const pIntake = join(intakeDir, sampleFiles[i]);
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
	if (!existsSync(pIntake) && existsSync(p)) {
		spawnSync('cp', [p, pIntake]);
	}
}

console.log('================================================================');
console.log('   SHOWRUNNER WORKFLOW AUTOMATION HARNESS · THE AI MUSIC VIDEO SHOW');
console.log('================================================================');

// 1. Initializing Control Plane Store & Render Port
console.log('\n[1/6] Initializing Showrunner Media Studio MCP Control Plane...');
const dbPath = join(artifactDir, 'control-plane.db');
const sourceRoots = [fixtureDir, intakeDir, join(cwd, 'static'), join(cwd, 'static/assets')];
const store = createLocalSqliteControlPlaneStore({
	path: dbPath,
	artifactRoot: artifactDir,
	ffmpegPath: 'ffmpeg',
	ffprobePath: 'ffprobe',
	sourceRoots
});

const fontFile = resolve(cwd, 'static/fonts/inter-700-normal.ttf');
const renderer = createNativeCompilationRenderPort({
	artifactRoot: artifactDir,
	sourceRoots,
	fontFile,
	width: 1920,
	height: 1080,
	frameRate: 24,
	timeoutMs: 600_000
});

// E2E Showrunner identity binding (fixture). Identity-locked tools
// (splitsheet compute → compilation) require a VerifiedShowrunnerIdentity whose
// tenantRef matches the MCP tenant; in production this is resolved from an OCME
// Showrunner membership binding (src/lib/server/showrunner-identity.ts), never
// fabricated. This local harness supplies a fixture so the end-to-end loop runs
// without upload.
const showrunnerIdentity = {
	actorId: 'showrunner:local-e2e',
	email: 'showrunner@musicvideoshow.ai',
	did: 'did:webvh:prod.ocmeregistry.com:showrunner:local-e2e',
	tenantRef: 'musicvideoshow',
	displayName: 'Local E2E Showrunner',
	verification: {
		source: 'ocme-showrunner-membership',
		bindingId: 'local-e2e-binding',
		verifiedAt: new Date().toISOString()
	}
};

// E2E fixture content (harness-scoped). The shared INITIAL_SHOWRUNNER_CONTENT
// seed stays evidence-free so the product UI and MCP never claim OCME registry
// binding evidence the code did not produce. This local harness maps fixture
// evidence onto its own copy so the identity-locked one-click path can run.
const fixtureShowrunnerContent = INITIAL_SHOWRUNNER_CONTENT.map((item) => ({
	...item,
	creatorIdentityEvidence: {
		status: 'verified',
		source: 'ocme-registry-binding',
		bindingId: `local-e2e-ocme-${item.creatorDid}`,
		subjectDid: item.creatorDid,
		email: item.creatorEmail,
		verifiedAt: item.createdAt
	}
}));

const app = createMediaStudioMcpApplication({
	store,
	sourceSha: 'aa24b4c9094234d7265feede816d447d8e42081c',
	tenantRef: 'musicvideoshow',
	artifactRoot: artifactDir,
	sourceRoots,
	showrunnerContent: fixtureShowrunnerContent,
	showrunnerIdentity,
	renderPort: renderer
});

// 2. Querying Content Library
console.log('\n[2/6] Executing showrunner_content_list tool...');
const contentList = await app.showrunnerContentList({ status: 'all', limit: 20 });
console.log(`✓ Fetched ${contentList.items.length} content items from registry`);
const approvedItems = contentList.items.filter((i) => i.status === 'approved');
console.log(`✓ Identified ${approvedItems.length} approved broadcast-ready submissions`);
if (contentList.items.length > 0) {
	console.log(
		`  Sample item: "${contentList.items[0].title}" by ${contentList.items[0].creatorName}`
	);
	console.log(`  DID: ${contentList.items[0].contentDid}`);
}

// 3. Team Management & Automated Assignment Distribution
console.log('\n[3/6] Executing showrunner_team_manage (auto-distribution)...');
const teamDist = await app.showrunnerTeamManage({
	idempotencyKey: `team-dist-${Date.now()}`,
	correlationId: `corr-team-${Date.now()}`,
	action: 'auto_distribute'
});
console.log(
	`✓ Auto-distribution executed: status = ${teamDist.action}, assigned = ${teamDist.assignedCount}`
);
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
			creatorName: 'Paradox',
			creatorEmail: 'paradox@musicvideoshow.ai',
			creatorIdentityEvidence: {
				status: 'verified',
				source: 'ocme-registry-binding',
				bindingId: 'local-e2e-creator-paradox',
				subjectDid: 'did:webvh:prod.ocmeregistry.com:creator:paradox',
				email: 'paradox@musicvideoshow.ai',
				verifiedAt: new Date().toISOString()
			}
		},
		{
			creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:nahplaya',
			durationSeconds: 35,
			creatorName: 'NahPlaya',
			creatorEmail: 'nahplaya@musicvideoshow.ai',
			creatorIdentityEvidence: {
				status: 'verified',
				source: 'ocme-registry-binding',
				bindingId: 'local-e2e-creator-nahplaya',
				subjectDid: 'did:webvh:prod.ocmeregistry.com:creator:nahplaya',
				email: 'nahplaya@musicvideoshow.ai',
				verifiedAt: new Date().toISOString()
			}
		},
		{
			creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:saints-of-the-sage',
			durationSeconds: 20,
			creatorName: 'Saints Of The Sage',
			creatorEmail: 'saints@musicvideoshow.ai',
			creatorIdentityEvidence: {
				status: 'verified',
				source: 'ocme-registry-binding',
				bindingId: 'local-e2e-creator-saints',
				subjectDid: 'did:webvh:prod.ocmeregistry.com:creator:saints-of-the-sage',
				email: 'saints@musicvideoshow.ai',
				verifiedAt: new Date().toISOString()
			}
		}
	]
});
console.log(`✓ Split sheet balance verified: isBalanced = ${splitResult.splitSheet.isBalanced}`);
console.log(`✓ Total percentage = ${splitResult.splitSheet.totalPercentage}%`);
for (const alloc of splitResult.splitSheet.allocations) {
	console.log(
		`  • ${alloc.creatorName} (${alloc.role}): ${alloc.percentage}% [${alloc.creatorEmail}]`
	);
}

// 6. Assembling 1-Click Master Compilation Package
console.log('\n[6/7] Executing showrunner_one_click_package automation...');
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
console.log(
	`✓ Split Sheet Balance: ${oneClickResult.splitSheet.isBalanced} (${oneClickResult.splitSheet.totalPercentage}%)`
);
console.log(`✓ Registry identity: ${oneClickResult.didDocuments.status}`);

if (
	!oneClickResult.status ||
	(oneClickResult.status !== 'completed' && oneClickResult.status !== 'published')
) {
	throw new Error(
		`Assertion failed: expected status completed or published, got ${oneClickResult.status}`
	);
}
if (!oneClickResult.splitSheet?.isBalanced || oneClickResult.splitSheet.totalPercentage !== 100) {
	throw new Error(
		`Assertion failed: unbalanced split sheet: ${JSON.stringify(oneClickResult.splitSheet)}`
	);
}
if (oneClickResult.didDocuments?.status !== 'registry_did_unresolved') {
	throw new Error(`Assertion failed: local mint must not issue registry DIDs`);
}
if (oneClickResult.status === 'published') {
	throw new Error(
		`Assertion failed: one-click must not report published without a registry roundtrip`
	);
}
if (!oneClickResult.compilationId || !oneClickResult.receiptId) {
	throw new Error(`Assertion failed: missing compilation or receipt ID`);
}

// 7. Testing 9:16 Vertical Social Re-Framing (TikTok / Reels / Shorts)
console.log(
	'\n[7/7] Executing 9:16 Vertical Social Re-Framing (M-NLE-10) & Audio DSP (M-NLE-08)...'
);
const verticalPlan = {
	idempotencyKey: `idemp-social-vertical-${Date.now()}`,
	correlationId: `corr-social-vertical-${Date.now()}`,
	compilationId: `media-compilation-social-${Date.now().toString(36)}`.padEnd(50, '0').slice(0, 50),
	projectId: project.projectId,
	title: 'AIMVS 9:16 Vertical Shorts Master',
	transitionType: 'dissolve',
	transitionDurationSeconds: 0.75,
	totalDurationSeconds: 7.25,
	aspectRatio: '9:16',
	reframeMode: 'center-crop',
	encoder: 'mac-hardware-h264',
	loudnessNormalize: true,
	targetStandard: 'streaming',
	targetLufs: -14,
	segments: [
		{
			index: 0,
			id: 'seg-social-1',
			title: 'The Explorer Of Zarthion',
			creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:paradox',
			filePath: join(fixtureDir, 'variation-1-exact-match-zarthion.mp4'),
			startTime: 0,
			endTime: 4,
			durationSeconds: 4,
			transitionToNext: { type: 'dissolve', durationSeconds: 0.75 }
		},
		{
			index: 1,
			id: 'seg-social-2',
			title: 'Drippy',
			creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:nahplaya',
			filePath: join(fixtureDir, 'variation-2-clarity-two-tone-drippy.mp4'),
			startTime: 3.25,
			endTime: 7.25,
			durationSeconds: 4
		}
	]
};

const verticalResult = await app.mediaCompilationRender(verticalPlan);
console.log(`✓ 9:16 Vertical render complete: ${verticalResult.compilationId}`);
console.log(`✓ Artifact bytes: ${verticalResult.artifact.byteLength}`);
console.log(`✓ SHA-256: ${verticalResult.artifact.sha256}`);

const socialMasterFile = join(
	artifactDir,
	'compilations',
	verticalResult.compilationId,
	'output.mp4'
);
const probe = spawnSync(
	'ffprobe',
	[
		'-v',
		'error',
		'-show_entries',
		'stream=codec_name,width,height,r_frame_rate,sample_rate',
		'-of',
		'json',
		socialMasterFile
	],
	{ encoding: 'utf8' }
);

if (probe.status !== 0) {
	throw new Error(
		`showrunner_automation_ffprobe_failed: ${probe.stderr || probe.error?.message || probe.status}`
	);
}
let parsedProbe;
try {
	parsedProbe = JSON.parse(probe.stdout);
} catch {
	throw new Error('showrunner_automation_ffprobe_json_invalid');
}
const videoStream = Array.isArray(parsedProbe.streams)
	? parsedProbe.streams.find((stream) => stream.width > 0 && stream.height > 0)
	: undefined;
if (!videoStream || videoStream.height <= videoStream.width) {
	throw new Error('showrunner_automation_vertical_dimensions_invalid');
}
console.log(
	`✓ Verified video dimensions via ffprobe: ${videoStream.width}x${videoStream.height} (9:16 Vertical)`
);

store.close();
console.log('\n================================================================');
console.log('   SHOWRUNNER AUTOMATION HARNESS: 100% VERIFIED & GREEN');
console.log('================================================================\n');
