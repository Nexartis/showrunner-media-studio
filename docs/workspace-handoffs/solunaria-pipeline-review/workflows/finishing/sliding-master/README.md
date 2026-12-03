# Solunaria sliding-window mastering

This run starts from the verified Final Cut Candidate and the saved project revision listed in `window-plan.json`. The window planner uses 20-second output cores with 12 frames of context on either side. Both settings are configurable. Core ranges are half-open, share a single 30 fps programme clock, and cover the whole film. The overlap is for context and protection. Each frame has one output owner.

## Treatment decisions

- Inspect every frame at low resolution for localized timing defects. Keep the saved join map and confirmed musical cues fenced. Analyze the original programme clock before touching picture cadence.
- For a one-frame hold in continuing motion, recover the missing position from clean surrounding frames using native ComfyUI RIFE. The API graph uses the checked RIFE 4.26 Heavy checkpoint. The runner takes only the in-pair midpoint and preserves both original anchors. A real cut, held composition or rhythmic accent stays on its authored frame. [ComfyUI interpolation implementation](https://github.com/Comfy-Org/ComfyUI/blob/master/comfy_extras/nodes_frame_interpolation.py) · [RIFE paper](https://arxiv.org/abs/2011.06294)
- Use temporally overlapped SeedVR2 where restoration adds useful detail. Clean original handles and a short conform blend soften the swap back to the underlying master. Two already reviewed SeedVR2 intervals enter this render. [ComfyUI SeedVR2 workflow](https://comfy.org/hub/workflows/upscale-video/)
- Retain the previously approved LTX bridges in the input editorial cut. An ambiguous longer defect or missing shot should instead be handled as a separately approved first/last-frame replacement from the real neighboring frames and its own story prompt. Check endpoint motion and identity before admitting such a clip. [LTX first/last-frame workflow](https://docs.ltx.io/open-source-model/integration-tools/comfy-ui)
- The entire picture runs through a 3840 × 2160 working raster and is resized once to 1920 × 1080 for delivery. Only the selected SeedVR2 regions get learned detail restoration. A resize alone does not reconstruct lost detail. Reattach the original AAC and chapters and verify them against the source. [FFmpeg filter reference](https://www.ffmpeg.org/ffmpeg-filters.html)

## Run artifacts

`window-plan.json` records complete programme coverage, authored joins and the three repair positions. `Comfy-RIFE-Exact-Repair.api.json` is the reusable Comfy API graph. `repairs.json` records each applied replacement, its frame bounds, provider job and content hash. Calculation, admission, render and verification scripts are alongside these records. The 120-second encoding shards are a resumable packaging choice independent of the 20-second editorial analysis window.

Patched shards composite on one continuous decoded picture span. The final verifier checks both sides of every replacement, the replacement midpoint, exact video packet cadence, complete media decode, chapter timing and titles, and the timestamp and payload hash of every soundtrack packet.
