from pathlib import Path
import json
repo=Path('musicvideoshow-media-studio');path='src/lib/components/studio/DjMixWorkspace.svelte';p=repo/path;old=p.read_text();new=old
new=new.replace('\tlet playGeneration = 0;', '\tlet playGeneration = 0;\n\tconst pendingVideoPlays = new WeakMap<HTMLVideoElement, Promise<void>>();')
start=new.index('\tfunction previewVideo(');end=new.index('\n\tfunction stopClock()',start)
new=new[:start]+'''\tasync function playPreviewVideo(node: HTMLVideoElement): Promise<void> {
		const pending = pendingVideoPlays.get(node);
		if (pending) return pending;
		if (!previewPlaying || !previewVideos.has(node) || !node.paused) return;
		const generation = playGeneration;
		const source = node.getAttribute('src');
		const regionId = previewVideos.get(node)?.region.id;
		const superseded = () =>
			!previewPlaying ||
			generation !== playGeneration ||
			!previewVideos.has(node) ||
			node.getAttribute('src') !== source ||
			previewVideos.get(node)?.region.id !== regionId;
		const operation = (async () => {
			try {
				syncVideo(node, true);
				await node.play();
				// A detached outgoing element may settle after its replacement is playing.
				if (!previewPlaying || !previewVideos.has(node)) node.pause();
			} catch (error) {
				if (!previewPlaying || generation !== playGeneration) return;
				if (error instanceof DOMException && error.name === 'AbortError' && superseded())
					return;
				pausePreview();
				previewError = 'Video playback could not continue. Check the source and try Play again.';
			}
		})();
		pendingVideoPlays.set(node, operation);
		try {
			await operation;
		} finally {
			if (pendingVideoPlays.get(node) === operation) pendingVideoPlays.delete(node);
		}
	}
	function previewVideo(
		node: HTMLVideoElement,
		initial: PreviewVisualLayer
	): { update: (layer: PreviewVisualLayer) => void; destroy: () => void } {
		previewVideos.set(node, initial);
		const ready = () => {
			if (!previewVideos.has(node)) return;
			if (previewPlaying) void playPreviewVideo(node);
			else syncVideo(node, true);
		};
		node.addEventListener('loadedmetadata', ready);
		node.addEventListener('canplay', ready);
		if (node.readyState) ready();
		return {
			update(layer) {
				previewVideos.set(node, layer);
				syncVideo(node);
			},
			destroy() {
				previewVideos.delete(node);
				node.pause();
				node.removeEventListener('loadedmetadata', ready);
				node.removeEventListener('canplay', ready);
			}
		};
	}'''+new[end:]
new=new.replace('''			for (const video of previewVideos.keys()) {
				syncVideo(video, true);
				await video.play();
				if (!previewPlaying || generation !== playGeneration || !previewVideos.has(video))
					video.pause();
			}''','''			for (const video of previewVideos.keys()) {
				await playPreviewVideo(video);
				if (!previewPlaying || generation !== playGeneration) return;
			}''')
assert new!=old
stage=Path('_WORKSPACE-DOCS/SOLUNARIA-VIDEO-MIX-01/audio-story-pipeline/preview-race');stage.mkdir(exist_ok=True);(stage/'DjMixWorkspace.svelte').write_text(new);(stage/'write.json').write_text(json.dumps({'category':'b','dry_run':False,'intent':'Fix DJ preview video handoff by deduplicating play promises and ignoring superseded source aborts while preserving real playback errors','mode':'direct','payload':{'kind':'batch_edit','edits':[{'path':path,'old_string':old,'new_string':new}]},'session_id':'codex-aimvs-dj-mix-production-20261120-n7c3a92e1','strategy':'auto','target':{'repo':str(repo.resolve()),'paths':[path]},'verify':{'ladder':'rungs_1_2'}},indent=2))
