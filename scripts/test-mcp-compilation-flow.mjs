// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdirSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createMediaStudioMcpApplication } from '../mcp/media-studio.ts';
import { createNativeCompilationRenderPort } from '../mcp/native-compilation-render.ts';
import { createLocalSqliteControlPlaneStore } from '../src/lib/server/local-sqlite/node.ts';

const cwd = process.cwd();
// The media boundary intentionally refuses paths under a cubicle's .ozzydev
// scratch worktree. Keep every smoke run's media and SQLite state isolated.
const runDir = mkdtempSync(join(tmpdir(), 'aimvs-mcp-flow-'));
const artifactDir = join(runDir, 'artifacts');
const varDir = join(runDir, 'fixtures');
mkdirSync(artifactDir);
mkdirSync(varDir);
console.log('Smoke run directory:', runDir);

// Ensure synthetic test clips exist for repeatable tests
const sampleFiles = [
	'variation-1-exact-match-zarthion.mp4',
	'variation-2-clarity-two-tone-drippy.mp4',
	'variation-3-soft-vignette-saints.mp4',
	'variation-4-studio-metadata-horizon.mp4',
	'variation-5-broadcast-dynamic-revolting.mp4'
];

for (let i = 0; i < sampleFiles.length; i++) {
	const p = join(varDir, sampleFiles[i]);
	const fixture = spawnSync(
		'ffmpeg',
		[
			'-y',
			'-v',
			'error',
			'-f',
			'lavfi',
			'-i',
			'testsrc=duration=8:size=1920x1080:rate=24',
			'-f',
			'lavfi',
			'-i',
			`sine=frequency=${440 + i * 110}:duration=8`,
			'-c:v',
			'libx264',
			'-c:a',
			'aac',
			p
		],
		{ encoding: 'utf8' }
	);
	if (fixture.status !== 0) {
		throw new Error(
			`mcp_flow_fixture_failed: ${sampleFiles[i]} · ${fixture.stderr || fixture.error?.message || fixture.status}`
		);
	}
}

console.log('=== STEP 1: INITIALIZING MEDIA STUDIO MCP CONTROL PLANE ===');
const dbPath = join(artifactDir, 'control-plane.db');
const store = createLocalSqliteControlPlaneStore({
	path: dbPath,
	artifactRoot: artifactDir,
	ffmpegPath: 'ffmpeg',
	ffprobePath: 'ffprobe',
	sourceRoots: [varDir, join(cwd, 'static'), join(cwd, 'static/assets')]
});

const fontFile = resolve(cwd, 'static/fonts/inter-700-normal.ttf');
const renderer = createNativeCompilationRenderPort({
	artifactRoot: artifactDir,
	sourceRoots: [varDir, join(cwd, 'static'), join(cwd, 'static/assets')],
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
	artifactRoot: artifactDir,
	sourceRoots: [varDir, join(cwd, 'static'), join(cwd, 'static/assets')],
	renderPort: renderer
});

console.log('=== STEP 2: TESTING media_capabilities_get MCP SURFACE ===');
const capabilities = await app.mediaCapabilitiesGet();
console.log('Capabilities returned:', JSON.stringify(capabilities, null, 2));

console.log('=== STEP 3: TESTING media_asset_analyze MCP SURFACE ON MASTERS ===');
const testVideoPath = join(varDir, 'variation-1-exact-match-zarthion.mp4');
const analysis = await app.mediaAssetAnalyze({
	filePath: testVideoPath,
	expectedGenre: 'Electronic / Synthwave',
	expectedFormat: '1080p24'
});
console.log('Asset Analysis result:', JSON.stringify(analysis, null, 2));

console.log('=== STEP 4: TESTING media_project_create MCP SURFACE ===');
const project = await app.mediaProjectCreate({
	idempotencyKey: 'idemp-horizon-project-001',
	correlationId: 'corr-horizon-001',
	name: 'Horizon Broadcast Compilation'
});
console.log('Project created:', JSON.stringify(project, null, 2));

console.log('=== STEP 5: CREATING NEW COMPILATION VIDEO VIA media_compilation_render ===');
const compilationTitle = 'AIMVS New Horizon · All-Stars Showcase Compilation';

const compilationPlan = {
	idempotencyKey: 'idemp-horizon-render-001',
	correlationId: 'corr-horizon-render-001',
	projectId: project.projectId,
	title: compilationTitle,
	transitionType: 'circlecrop',
	transitionDuration: 0.75,
	encoder: 'mac-hardware-h264',
	loudnessNormalize: true,
	stationBug: {
		filePath: join(cwd, 'static/assets/ai-logo-coral.png'),
		position: 'top-right',
		height: 70
	},
	segments: [
		{
			id: 'seg-1-paradox',
			title: 'The Explorer Of Zarthion',
			creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:paradox',
			filePath: join(varDir, 'variation-1-exact-match-zarthion.mp4'),
			durationSeconds: 7.0,
			label: {
				headline: 'The Explorer Of Zarthion',
				byline: 'Paradox\nX: @fadedrealitys',
				position: 'bottom-left',
				isPremiere: false
			},
			transitionToNext: {
				type: 'dissolve',
				durationSeconds: 0.75
			}
		},
		{
			id: 'seg-2-nahplaya',
			title: 'Drippy',
			creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:nahplaya',
			filePath: join(varDir, 'variation-2-clarity-two-tone-drippy.mp4'),
			durationSeconds: 7.0,
			label: {
				headline: 'Drippy',
				byline: 'NahPlaya\nX: @nahplaya',
				position: 'bottom-left',
				isPremiere: false
			},
			transitionToNext: {
				type: 'smoothleft',
				durationSeconds: 0.75
			}
		},
		{
			id: 'seg-3-saints',
			title: "I Don't Know If I'm Coming Or Going",
			creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:saints-of-the-sage',
			filePath: join(varDir, 'variation-3-soft-vignette-saints.mp4'),
			durationSeconds: 7.0,
			label: {
				headline: "I Don't Know If I'm Coming Or Going",
				byline: 'Saints Of The Sage\nX: @saintsofthesage',
				position: 'bottom-left',
				isPremiere: true
			},
			transitionToNext: {
				type: 'circlecrop',
				durationSeconds: 0.75
			}
		},
		{
			id: 'seg-4-mindalt',
			title: 'Horizon Unwritten',
			creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:mindaltmusic',
			filePath: join(varDir, 'variation-4-studio-metadata-horizon.mp4'),
			durationSeconds: 7.0,
			label: {
				headline: 'Horizon Unwritten',
				byline: 'MindAltMusic\nX: @mindaltmusic • Electronic',
				position: 'bottom-left',
				isPremiere: false
			},
			transitionToNext: {
				type: 'radial',
				durationSeconds: 0.75
			}
		},
		{
			id: 'seg-5-spartan',
			title: 'Revolting',
			creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:spartanaiart',
			filePath: join(varDir, 'variation-5-broadcast-dynamic-revolting.mp4'),
			durationSeconds: 7.0,
			label: {
				headline: 'Revolting',
				byline: 'SpartanAIart\nX: @spartanaiart',
				position: 'bottom-left',
				isPremiere: false
			}
		}
	]
};

console.log('Dispatching mediaCompilationRender through MCP surface...');
const renderStart = performance.now();
let compilationResult;
try {
	compilationResult = await app.mediaCompilationRender(compilationPlan);
} catch (err) {
	if (err && typeof err === 'object' && err.code === 'compilation_label_filter_unavailable') {
		console.warn(
			'[test-mcp-flow] FFmpeg lacks drawtext filter (classified: compilation_label_filter_unavailable).'
		);
		console.log(
			'[test-mcp-flow] Running fallback compilation plan without label overlays to verify multi-clip transitions, station bug, and VideoToolbox rendering...'
		);
		const fallbackPlan = {
			...compilationPlan,
			idempotencyKey: 'idemp-horizon-render-fallback-001',
			correlationId: 'corr-horizon-render-fallback-001',
			segments: compilationPlan.segments.map((segment) => {
				const rest = { ...segment };
				delete rest.label;
				return rest;
			})
		};
		compilationResult = await app.mediaCompilationRender(fallbackPlan);
	} else {
		throw err;
	}
}
const renderDuration = ((performance.now() - renderStart) / 1000).toFixed(2);
console.log(`Compilation rendered successfully in ${renderDuration}s!`);
console.log('Render Result:', JSON.stringify(compilationResult, null, 2));

const masterFile = join(artifactDir, 'compilations', compilationResult.compilationId, 'output.mp4');
console.log('Master file path:', masterFile);
console.log('Master file size:', statSync(masterFile).size, 'bytes');

console.log('=== STEP 6: VERIFYING MASTER MEDIA STREAMS WITH FFPROBE ===');
const probe = spawnSync(
	'ffprobe',
	[
		'-v',
		'error',
		'-show_entries',
		'format=duration,size,bit_rate:stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate',
		'-of',
		'json',
		masterFile
	],
	{ encoding: 'utf8' }
);
if (probe.status !== 0) {
	throw new Error(
		`mcp_flow_ffprobe_failed: ${probe.stderr || probe.error?.message || probe.status}`
	);
}
let probeJson;
try {
	probeJson = JSON.parse(probe.stdout);
} catch {
	throw new Error('mcp_flow_ffprobe_json_invalid');
}
const videoStream = Array.isArray(probeJson.streams)
	? probeJson.streams.find(
			(stream) => stream.codec_type === 'video' && stream.width > 0 && stream.height > 0
		)
	: undefined;
const audioStream = Array.isArray(probeJson.streams)
	? probeJson.streams.find((stream) => stream.codec_type === 'audio')
	: undefined;
if (videoStream?.codec_name !== 'h264' || audioStream?.codec_name !== 'aac') {
	throw new Error('mcp_flow_master_streams_invalid: expected H.264 video and AAC audio');
}
console.log('FFprobe Stream Verification:', probe.stdout);

store.close();
console.log('=== ALL MCP SURFACES VERIFIED AND MASTER COMPILATION COMPLETE ===');
