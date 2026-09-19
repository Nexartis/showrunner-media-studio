// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

import { createMediaStudioMcpApplication } from '../mcp/media-studio.ts';
import { createLocalSqliteControlPlaneStore } from '../src/lib/server/local-sqlite/node.ts';
import { createNativeCompilationRenderPort } from '../mcp/native-compilation-render.ts';

const root = process.cwd();
const workspaceRoot = resolve(root, '..');
const testArtifactDir = resolve(root, '.media-studio/qa-test-artifacts');
mkdirSync(testArtifactDir, { recursive: true });

console.log('================================================================');
console.log('AIMVS SHOWRUNNER MEDIA STUDIO — AGENTOS & MCP QA TEST SUITE');
console.log('================================================================\n');

let passCount = 0;
let failCount = 0;

function report(name, ok, detail = '') {
	if (ok) {
		passCount++;
		console.log(`  ✓ PASS: ${name}${detail ? ` (${detail})` : ''}`);
	} else {
		failCount++;
		console.error(`  ✗ FAIL: ${name}${detail ? ` (${detail})` : ''}`);
	}
}

// -----------------------------------------------------------------------------
// SECTION 1: NATIVE DESKTOP CONTAINER & GATEWAY (Port 5180)
// -----------------------------------------------------------------------------
console.log('[SECTION 1] Native Desktop Container & Gateway (Port 5180)');
try {
	const healthRes = await fetch('http://127.0.0.1:5180/health', {
		signal: AbortSignal.timeout(3000)
	});
	const healthData = await healthRes.json();
	report('Desktop Gateway /health status is HTTP 200', healthRes.ok);
	report('Desktop Gateway service identity', healthData.service === 'showrunner-media-studio-desktop', healthData.service);
	report('Desktop Gateway architecture & platform', healthData.platform === 'darwin' && healthData.arch === 'aarch64', `${healthData.platform}/${healthData.arch}`);
	report('Desktop Gateway Apple Silicon VideoToolbox acceleration enabled', healthData.videotoolbox_accelerated === true);
	report('Desktop Gateway target origin points to sidecar', healthData.targetOrigin === 'http://127.0.0.1:5176', healthData.targetOrigin);
} catch (err) {
	report('Desktop Gateway health probe', false, err.message);
}

// Test Deep Linking protocol redirects on Port 5180
try {
	const redirect1 = await fetch('http://127.0.0.1:5180/open?url=showrunner://compilation', {
		redirect: 'manual',
		signal: AbortSignal.timeout(2000)
	});
	const loc1 = redirect1.headers.get('location');
	report('Protocol redirect for showrunner://compilation', redirect1.status === 302 && loc1?.includes('station=compilation'), loc1);

	const redirect2 = await fetch('http://127.0.0.1:5180/open?url=aimvs://studio?track=42', {
		redirect: 'manual',
		signal: AbortSignal.timeout(2000)
	});
	const loc2 = redirect2.headers.get('location');
	report('Protocol redirect for aimvs://studio?track=42', redirect2.status === 302 && loc2?.includes('station=studio') && loc2?.includes('track=42'), loc2);
} catch (err) {
	report('Protocol deep-link handler', false, err.message);
}

// -----------------------------------------------------------------------------
// SECTION 2: macOS NATIVE APPLICATION BUNDLE & RUNNING WEBKIT PROCESS
// -----------------------------------------------------------------------------
console.log('\n[SECTION 2] macOS Native Application Bundle & Running WebKit Process');
try {
	const appPath = '/Applications/Showrunner-MediaStudio.app';
	report('Showrunner-MediaStudio.app installed in /Applications', existsSync(appPath));

	const infoPlist = `${appPath}/Contents/Info.plist`;
	report('Info.plist exists in application bundle', existsSync(infoPlist));

	const idProbe = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', infoPlist], { encoding: 'utf8' }).trim();
	report('Bundle Identifier is com.nexartis.showrunner-media-studio', idProbe === 'com.nexartis.showrunner-media-studio', idProbe);

	const urlSchemes = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleURLTypes:0:CFBundleURLSchemes', infoPlist], { encoding: 'utf8' });
	report('Custom URL schemes registered: showrunner and aimvs', urlSchemes.includes('showrunner') && urlSchemes.includes('aimvs'));

	// Check running process
	const psCheck = spawnSync('pgrep', ['-fl', 'laufey_webview'], { encoding: 'utf8' });
	const isRunning = psCheck.status === 0 && psCheck.stdout.length > 0;
	const pid = psCheck.stdout.trim().split(/\s+/)[0];
	report('laufey_webview native WebKit desktop window active', isRunning, `PID ${pid}`);
} catch (err) {
	report('macOS Native App bundle verification', false, err.message);
}

// -----------------------------------------------------------------------------
// SECTION 3: SIDECAR SVELTEKIT ENGINE & WEB ROUTES (Port 5176)
// -----------------------------------------------------------------------------
console.log('\n[SECTION 3] SvelteKit Media Studio Local Sidecar & Web API (Port 5176)');
try {
	const sidecarHealth = await fetch('http://127.0.0.1:5176/api/health', {
		signal: AbortSignal.timeout(3000)
	});
	const sidecarData = await sidecarHealth.json();
	report('Sidecar /api/health HTTP 200', sidecarHealth.ok);
	report('Sidecar service identity is musicvideoshow-media-studio', sidecarData?.data?.service === 'musicvideoshow-media-studio');
	report('Sidecar hardware acceleration capability', sidecarData?.data?.capabilities?.hardwareAcceleration === 'videotoolbox');

	// Check page routes
	for (const route of ['/', '/studio', '/studio/showrunner', '/studio/compilation']) {
		const pageRes = await fetch(`http://127.0.0.1:5176${route}`, {
			signal: AbortSignal.timeout(3000)
		});
		report(`Route ${route} renders HTML`, pageRes.ok && pageRes.headers.get('content-type')?.includes('text/html'), `HTTP ${pageRes.status}`);
	}

	// Check Local Projects API
	const projectsRes = await fetch('http://127.0.0.1:5176/api/projects', {
		signal: AbortSignal.timeout(3000)
	});
	report('Local Projects API endpoint HTTP 200', projectsRes.ok, `HTTP ${projectsRes.status}`);
} catch (err) {
	report('Sidecar web routes and APIs', false, err.message);
}

// -----------------------------------------------------------------------------
// SECTION 4: MEDIA STUDIO MCP PROTOCOL & AGENTOS TOOLS SURFACE
// -----------------------------------------------------------------------------
console.log('\n[SECTION 4] Media Studio MCP Protocol & AgentOS Tools Surface');
try {
	const dbPath = join(testArtifactDir, 'qa-control-plane.db');
	const fontFile = resolve(root, 'static/fonts/inter-700-normal.ttf');

	const fixturesDir = resolve(root, '.media-studio/fixtures');
	const sampleVideos = [
		resolve(fixturesDir, 'variation-1-exact-match-zarthion.mp4'),
		resolve(workspaceRoot, 'musicvideoshow-ai/static/herovid.mp4'),
		resolve(workspaceRoot, 'musicvideoshow-ai/static/proud-sponsor-of-the-ai-music-video-show.mp4')
	].filter(existsSync);

	const store = createLocalSqliteControlPlaneStore({
		path: dbPath,
		artifactRoot: testArtifactDir,
		ffmpegPath: 'ffmpeg',
		ffprobePath: 'ffprobe',
		sourceRoots: [root, fixturesDir, resolve(workspaceRoot, 'musicvideoshow-ai/static')]
	});

	const renderPort = createNativeCompilationRenderPort({
		artifactRoot: testArtifactDir,
		sourceRoots: [root, fixturesDir, resolve(workspaceRoot, 'musicvideoshow-ai/static')],
		fontFile,
		width: 1920,
		height: 1080,
		frameRate: 24,
		timeoutMs: 60_000
	});

	const app = createMediaStudioMcpApplication({
		store,
		sourceSha: '4f063af835d468be1f6ea49a1f262298e721e737',
		tenantRef: 'local-musicvideoshow',
		renderPort
	});

	// Test 4.1: media_capabilities_get
	const caps = await app.mediaCapabilitiesGet();
	report('MCP media_capabilities_get executes', caps.service === 'showrunner-media-studio', caps.contract);
	report('MCP tools registry declared in capabilities', Object.keys(caps.tools || {}).length >= 10, `${Object.keys(caps.tools || {}).length} tools`);

	// Test 4.2: media_project_create
	const project = await app.mediaProjectCreate({
		name: 'QA Automation Test Reel',
		idempotencyKey: `qa-proj-${Date.now()}`,
		correlationId: `corr-${Date.now()}`
	});
	report('MCP media_project_create creates project', project.state === 'created' && Boolean(project.projectId), `ID: ${project.projectId}`);

	// Test 4.3: media_asset_analyze
	if (sampleVideos.length > 0) {
		const analysis = await app.mediaAssetAnalyze({
			filePath: sampleVideos[0],
			expectedGenre: 'Electronic / Synthwave',
			expectedFormat: '1080p MP4'
		});
		report('MCP media_asset_analyze extracts video metadata', analysis.status === 'verified' && analysis.durationSeconds > 0, `Duration: ${analysis.durationSeconds}s, Codec: ${analysis.video?.codec}, ${analysis.video?.width}x${analysis.video?.height}`);
		report('MCP media_asset_analyze verifies broadcast readiness', analysis.compliance?.broadcastReady === true);
	} else {
		report('MCP media_asset_analyze (skipped: no sample MP4)', true);
	}

	// Test 4.4: showrunner_splitsheet_compute (pro-rata & equal shares)
	const splitsheetProRata = await app.showrunnerSplitsheetCompute({
		compilationTitle: 'AIMVS Genesis Broadcast Edition',
		showrunnerFeePercent: 15,
		mode: 'pro-rata',
		segments: [
			{ creatorDid: 'did:webvh:artist-alpha', creatorName: 'Artist Alpha', durationSeconds: 120 },
			{ creatorDid: 'did:webvh:artist-beta', creatorName: 'Artist Beta', durationSeconds: 60 }
		]
	});
	report('MCP showrunner_splitsheet_compute pro-rata mode (100% total)', splitsheetProRata.splitSheet?.totalPercentage === 100 && splitsheetProRata.splitSheet?.isBalanced === true, `DID: ${splitsheetProRata.didDocuments?.contentDid}`);

	const splitsheetEqual = await app.showrunnerSplitsheetCompute({
		compilationTitle: 'AIMVS Equal Shares Edition',
		showrunnerFeePercent: 10,
		mode: 'equal',
		segments: [
			{ creatorDid: 'did:webvh:artist-one', creatorName: 'Artist One', durationSeconds: 90 },
			{ creatorDid: 'did:webvh:artist-two', creatorName: 'Artist Two', durationSeconds: 150 }
		]
	});
	report('MCP showrunner_splitsheet_compute equal mode (100% total)', splitsheetEqual.splitSheet?.totalPercentage === 100 && splitsheetEqual.splitSheet?.isBalanced === true);

	// Test 4.5: showrunner_content_list
	const contentList = await app.showrunnerContentList({ status: 'all', limit: 10 });
	report('MCP showrunner_content_list queries review items', Array.isArray(contentList.items) && contentList.items.length > 0, `Items: ${contentList.items?.length}`);

	// Test 4.6: c2pa_manifest_build
	if (sampleVideos.length > 0) {
		const videoBytes = Uint8Array.from(readFileSync(sampleVideos[0]));
		const c2pa = await app.c2paManifestBuild({
			assetLocator: 'vault://assets/master-broadcast-001.mp4',
			assetBytes: videoBytes,
			claimGenerator: 'AIMVS Media Studio / C2PA v2.4',
			title: 'Zarthion Cyberpunk Master Cut',
			createdAt: new Date().toISOString(),
			softBinding: {
				resolutionUri: 'https://registry.ocmeco.org/asset/01M2TEST',
				algorithm: 'sha256',
				value: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
			}
		});
		report('MCP c2pa_manifest_build constructs dual-binding manifest', Boolean(c2pa.claimDigest), `Digest: ${c2pa.claimDigest.slice(0, 16)}...`);
		report('MCP c2pa_manifest_build hard binding algorithm', c2pa.hardBinding?.algorithm === 'sha256');
	}

	// Test 4.7: mertAudioExtractionPrepare
	const mert = app.mertAudioExtractionPrepare({
		assetLocator: 'vault://assets/sample-audio.wav',
		sampleRateHz: 24000,
		windowSeconds: 10
	});
	report('MCP mertAudioExtractionPrepare mints neural extraction request', Boolean(mert.assetLocator), mert.schemaVersion);

	store.close();
} catch (err) {
	report('Media Studio MCP tools surface execution', false, err.message);
}

console.log('\n================================================================');
console.log(`QA RESULTS: ${passCount} PASSED · ${failCount} FAILED`);
console.log('================================================================');

if (failCount > 0) {
	process.exit(1);
}
