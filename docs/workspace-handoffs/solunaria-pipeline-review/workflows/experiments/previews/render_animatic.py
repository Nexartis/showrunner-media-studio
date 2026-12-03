"""Render a silent, editorial still-image animatic; no generative scene motion."""
from pathlib import Path
import json
import subprocess

BASE = Path(__file__).resolve().parents[1]
OUT = BASE / 'previews'
FRAGMENTS = OUT / 'render-parts-v1'
FRAGMENTS.mkdir(parents=True, exist_ok=True)
SEQUENCE = [
    '01-sunset-arrival-v1', '06-percussion-strings-v1',
    '05-firefly-bicycle-v1', '04-terrace-compass-v1',
    '03-sideways-dance-v1', '02-moonlit-gathering-v1',
    '07-borrow-the-wind-v1', '08-lantern-farewell-v1',
]
FINAL = OUT / 'solunaria-visual-animatic-v1.mp4'
if FINAL.exists():
    raise SystemExit('Preview already exists; choose a new version before rendering.')

def run(args, log_name):
    with (OUT / log_name).open('w') as log:
        subprocess.run(args, stdout=log, stderr=subprocess.STDOUT, check=True)

clips = []
for i, seed in enumerate(SEQUENCE):
    clip = FRAGMENTS / f'{i+1:02d}.mp4'
    zoom = '1.015+0.035*on/215' if i % 2 == 0 else '1.05-0.035*on/215'
    vf = ("scale=3840:2160:force_original_aspect_ratio=increase,crop=3840:2160,"
          f"zoompan=z='{zoom}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=216:s=1920x1080:fps=24,"
          'setsar=1,format=yuv420p')
    run(['ffmpeg', '-hide_banner', '-y', '-filter_threads', '2',
         '-i', str(BASE / 'seeds' / f'{seed}.png'), '-vf', vf,
         '-frames:v', '216', '-an', '-c:v', 'libx264', '-preset', 'fast',
         '-crf', '20', '-threads', '2', '-movflags', '+faststart', str(clip)],
        f'render-part-{i+1:02d}.log')
    clips.append(clip)
    print(f'Rendered scene {i+1}/8: {seed}', flush=True)

args = ['ffmpeg', '-hide_banner', '-n', '-filter_complex_threads', '1']
for clip in clips:
    args += ['-i', str(clip)]
filters = [f'[{i}:v]settb=AVTB,setpts=PTS-STARTPTS[v{i}]' for i in range(8)]
last = 'v0'
for i in range(1, 8):
    current = f'x{i}'
    filters.append(f'[{last}][v{i}]xfade=transition=fade:duration=1:offset={8*i}[{current}]')
    last = current
filters.append(f'[{last}]fade=t=in:st=0:d=0.6,fade=t=out:st=64.2:d=0.8,format=yuv420p[final]')
args += ['-filter_complex', ';'.join(filters), '-map', '[final]', '-an', '-t', '65',
         '-r', '24', '-c:v', 'libx264', '-preset', 'fast', '-crf', '20',
         '-threads', '2', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
         '-metadata', 'title=Solunaria — silent visual animatic v1',
         '-metadata', 'comment=Eight generated still concepts with editorial zooms and dissolves. No audio, no generated scene motion, no track sync.', str(FINAL)]
run(args, 'render-final.log')
metadata = {
    'file': str(FINAL.relative_to(BASE)), 'type': 'silent still-image animatic',
    'durationSeconds': 65, 'width': 1920, 'height': 1080, 'frameRate': 24,
    'audio': False, 'sceneAnimation': False, 'timedToMusic': False,
    'method': 'gentle editorial zoom on each still; one-second cross-dissolves',
    'sequence': SEQUENCE, 'secondsPerSource': 9, 'crossDissolveSeconds': 1,
    'note': 'Review of visual progression only; durations are preview choices, not planned track lengths.'
}
(OUT / 'animatic-v1.json').write_text(json.dumps(metadata, indent=2, ensure_ascii=False)+'\n')
print(str(FINAL), flush=True)
