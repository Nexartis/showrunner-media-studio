# Long-form DJ Sets render (chunked + resumable)

Scope: `mcp/native-dj-mix-render.ts`, `mcp/dj-mix-render-chunks.ts`, and the
`POST /api/local/dj-mix/render` route.

## Behaviour

- Full exports render with `MEDIA_STUDIO_RENDER_CHUNK_SECONDS` (default 300)
  as container segments (`-f segment`, forced GOP at the chunk boundary).
  A bounded proof (`durationLimitSeconds`) stays a single pass.
- Encoder threads are automatic (`-threads 0`). The previous `-threads 1`
  ceiling is gone, and the watchdog default is 6 h instead of 1 h.
- Resume state lives at
  `<artifact-root>/dj-mixes/.render-chunks-<renderId>/`:
  `chunk-NNNNN.mp4` segments plus `chunk-state.json`. A segment is trusted
  only when it exists, is non-empty and probes as positive duration; the first
  unusable index ends the completed prefix and its file is deleted.
- A killed render resumes at the **measured** end of the last good segment
  (never an assumed frame boundary), so there is no gap or duplicated frame.
- On success the segments are concat-copied (`-c copy`, identical encoder
  params) into the delivery file, then the chunk state is removed.
- A gapped or missing segment sequence refuses `render_chunk_segments_gapped` /
  `render_chunk_segments_missing`; a partial concat is never shipped.

The frame partition comes from `src/lib/dj-mix/render-chunks.ts`
(`planRenderChunks` / `createRenderManifest` / `markChunkComplete`).

## Evidence

- `tests/unit/dj-mix-render-chunks.test.ts` — fresh/resume/tampered-state/gap
  behaviour against real ffmpeg segments.
- `tests/unit/dj-mix-render.test.ts` — a real 2 s render with
  `chunkSeconds: 1` produces a playable artifact and leaves no chunk state.
