// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { readdirSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';

const baseDir = '/Users/aimvc-base-station/NEXARTIS/AIMVC-BaseStation';
const testDir = resolve(baseDir, '_WORKSPACE-DOCS/aimvs-test-run-20260917');
const showrunnerUploads = join(testDir, 'showrunner-uploads');
const variationsDir = join(testDir, 'variations');

const files = [
  { id: 1, name: '1-explorer-of-zarthion-paradox.mp4', variation: 'variation-1-exact-match-zarthion.mp4', artist: 'Paradox', title: 'The Explorer Of Zarthion', genre: 'Cyberpunk / Synthwave' },
  { id: 2, name: '2-drippy-nahplaya.mp4', variation: 'variation-2-clarity-two-tone-drippy.mp4', artist: 'NahPlaya', title: 'Drippy', genre: 'Hip-Hop / Bass' },
  { id: 3, name: '3-saints-of-the-sage.mp4', variation: 'variation-3-soft-vignette-saints.mp4', artist: 'Saints Of The Sage', title: "I Don't Know If I'm Coming Or Going", genre: 'Indie Rock / Cinematic' },
  { id: 4, name: '4-mindaltmusic-horizon-unwritten.mp4', variation: 'variation-4-studio-metadata-horizon.mp4', artist: 'MindAltMusic', title: 'Horizon Unwritten', genre: 'Synthpop / Ambient' },
  { id: 5, name: '5-spartanaiart-revolting.mp4', variation: 'variation-5-broadcast-dynamic-revolting.mp4', artist: 'SpartanAIart', title: 'Revolting', genre: 'Industrial / Metal' }
];

console.log('================ DEEP CONTENT ANALYSIS OF THIS WEEK\'S UPLOADS ================');

for (const f of files) {
  const fullPath = join(showrunnerUploads, f.name);
  const varPath = join(variationsDir, f.variation);
  
  // Audio loudness probe (EBU R128)
  const loudProbe = spawnSync('ffmpeg', [
    '-nostdin', '-hide_banner',
    '-i', fullPath,
    '-t', '30',
    '-filter_complex', 'ebur128=peak=true',
    '-f', 'null', '-'
  ], { encoding: 'utf8' });

  // Stream probe
  const probe = spawnSync('ffprobe', [
    '-v', 'quiet', '-print_format', 'json',
    '-show_format', '-show_streams', fullPath
  ], { encoding: 'utf8' });
  const data = JSON.parse(probe.stdout);
  const vStream = data.streams.find(s => s.codec_type === 'video');
  const aStream = data.streams.find(s => s.codec_type === 'audio');

  console.log(`\n------------------------------------------------------------`);
  console.log(`[ITEM ${f.id}] ${f.title} by ${f.artist}`);
  console.log(`Genre: ${f.genre}`);
  console.log(`File: ${f.name} (${(data.format.size / (1024*1024)).toFixed(1)} MB)`);
  console.log(`Full Duration: ${parseFloat(data.format.duration).toFixed(1)}s (~${Math.floor(data.format.duration/60)}m ${Math.floor(data.format.duration%60)}s)`);
  console.log(`Video: ${vStream.codec_name.toUpperCase()} ${vStream.width}x${vStream.height} @ ${vStream.r_frame_rate} fps, Bitrate: ${(vStream.bit_rate / 1000000).toFixed(1)} Mbps`);
  console.log(`Audio: ${aStream.codec_name.toUpperCase()} ${aStream.sample_rate} Hz, ${aStream.channels}ch`);
  console.log(`Broadcast 10s Variation: ${f.variation} (Available in .media-studio/intake/variations)`);
}
