# Clip safety analysis (local-first)

Scope: `src/lib/server/analysis/*`, the curation scan (`GET /api/local/curation`),
and the DJ Sets render/finalize path. Analysis evidence lives in
`<artifact-root>/analysis/<sha256>.json` with frames under
`<artifact-root>/analysis/frames/<sha256>/`.

## What runs

1. **Technical** — `ffprobe` duration/resolution/fps/codecs/audio channels;
   optional full-file black-frame detection (`blackFrames: true`, opt-in because
   it decodes the whole clip).
2. **Safety** — a pinned ONNX vision model classifies real frames extracted at
   25% / 50% / 75% of the clip. The worst frame wins; explicit frames are never
   averaged away.
3. **Record** — technical + safety are stored together, keyed by the **content
   digest**. Two paths holding the same bytes share one verdict; changed bytes
   can never inherit an old verdict.

`clear | needs_review | blocked` is the policy status. Defaults: a configured
block category (`sexual`, `gore`) at confidence ≥ 0.9 blocks; a provider block
always blocks; a provider clear survives at ≥ 0.5; everything else is
`needs_review`. A curator override is a separate, logged decision (see
`applyPolicy` thresholds).

## Local model

- Model: `onnx-community/nsfw_image_detection-ONNX` (ViT-base, 2-class),
  quantised (`q8`), pinned to revision `1ceb3c7fe1e9f3f2507e6df577437f23a9149fd5`.
- Runtime: `@huggingface/transformers` (ONNX Runtime). Inference is on this
  machine; frames never leave the desk.
- Provision once (downloads ~97 MB into the cache):
  `node scripts/dj-sets-fetch-safety-model.mjs --check <frame.jpg>`
- A missing model **refuses loudly** (`analysis_classifier_unavailable`) during
  a request; it never downloads mid-scan. Set
  `MEDIA_STUDIO_SAFETY_ALLOW_DOWNLOAD=1` only for an explicit provisioning run.
- The loaded model is cached per process and shared across curation scans.

## Coverage and limits (do not over-claim)

Local coverage is **sexual content only**. A local `clear` verdict names
`gore_not_modelled_locally` in `reasons`. Gore needs the hosted fallback or a
curator decision. The hosted fallback is consulted **only** when the local model
is unavailable (missing model, inference failure); a malformed verdict or policy
error is never retried elsewhere.

## Configuration

| Variable | Meaning |
| :-- | :-- |
| `MEDIA_STUDIO_SAFETY_PROVIDER` | `local` (default) · `hosted` · `off` |
| `MEDIA_STUDIO_SAFETY_MODEL_DIR` | model cache dir (default `.media-studio/models`) |
| `MEDIA_STUDIO_SAFETY_ALLOW_DOWNLOAD` | `1` allows a download during a request; default `0` |
| `MEDIA_STUDIO_SAFETY_ENDPOINT` | hosted classifier URL (POST `{frames}` → verdict) |

## Refusal classes

`analysis_frames_empty` · `analysis_frames_invalid` · `analysis_probe_failed` ·
`analysis_probe_invalid` · `analysis_poster_failed` · `analysis_blackdetect_failed` ·
`analysis_classifier_unavailable` · `analysis_classifier_inference_failed` ·
`analysis_verdict_invalid` · `analysis_hosted_unconfigured` · `analysis_hosted_failed` ·
`analysis_record_invalid` · `analysis_clip_sha_invalid`.

A per-item analysis failure during a curation scan surfaces as a
`curation_analysis_failed` warning and leaves the item at `safety: unknown`; it
never becomes `clear`.
