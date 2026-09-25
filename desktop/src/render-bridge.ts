// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";

const ALLOWED_TRANSITIONS = new Set([
  "circleopen",
  "circleclose",
  "circlecrop",
  "dissolve",
  "smoothleft",
  "smoothright",
  "smoothup",
  "smoothdown",
  "fade",
  "fadeblack",
  "fadewhite",
  "wipeleft",
  "wiperight",
  "wipeup",
  "wipedown",
  "slideleft",
  "slideright",
  "slideup",
  "slidedown",
  "pixelize",
  "radial",
  "hblur",
]);

const FORBIDDEN_SEGMENTS = new Set([
  ".git",
  ".env",
  ".serena",
  ".ozzydev",
  ".svelte-kit",
  ".wrangler",
  "node_modules",
]);

function hasForbiddenShape(canonical: string): boolean {
  const segments = canonical.split(/[/\\]+/);
  for (const segment of segments) {
    if (FORBIDDEN_SEGMENTS.has(segment)) return true;
    const lower = segment.toLowerCase();
    if (lower === ".env" || lower.startsWith(".env.")) return true;
    if (lower.endsWith(".pem") || lower.endsWith(".key")) return true;
    if (lower === "id_rsa" || lower === "id_ed25519") return true;
    if (lower.endsWith(".sqlite") || lower.endsWith(".sqlite3")) return true;
  }
  return false;
}

export interface NativeRenderPolicy {
  outputRoots: string[];
  sourceRoots: string[];
}

function parseConfiguredSourceRoots(raw: string | undefined): string[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("source_media_roots_invalid");
  }
  if (
    !Array.isArray(parsed) ||
    parsed.some((root) =>
      typeof root !== "string" || !isAbsolute(root) || root.includes("\0")
    )
  ) {
    throw new Error("source_media_roots_invalid");
  }
  return [...new Set(parsed.map((root) => resolve(root)))];
}

export function createNativeRenderPolicy(
  workspaceRoot = Deno.cwd(),
): NativeRenderPolicy {
  const configuredArtifactRoot = Deno.env.get("MEDIA_STUDIO_ARTIFACT_ROOT");
  const artifactRoot =
    configuredArtifactRoot && isAbsolute(configuredArtifactRoot)
      ? resolve(configuredArtifactRoot)
      : resolve(workspaceRoot, ".media-studio", "artifacts");
  const tempRoot = resolve(Deno.env.get("TMPDIR") ?? "/tmp");
  const outputRoots = [
    artifactRoot,
    resolve(workspaceRoot, "showrunner-uploads"),
    tempRoot,
  ];
  const sourceRoots = [
    ...parseConfiguredSourceRoots(
      Deno.env.get("MEDIA_STUDIO_SOURCE_ROOTS_JSON"),
    ),
    ...outputRoots,
    resolve(workspaceRoot, "static"),
  ];
  return {
    outputRoots: [...new Set(outputRoots)],
    sourceRoots: [...new Set(sourceRoots)],
  };
}

function canonicalize(target: string): string {
  const absolute = resolve(target);
  try {
    return realpathSync(absolute);
  } catch {
    const suffix: string[] = [];
    let cursor = absolute;
    while (!existsSync(cursor)) {
      const parent = dirname(cursor);
      if (parent === cursor) return absolute;
      suffix.unshift(basename(cursor));
      cursor = parent;
    }
    return resolve(realpathSync(cursor), ...suffix);
  }
}

function containedRelative(
  candidate: string,
  roots: string[],
): { canonical: string; relativePath: string } | null {
  const canonical = canonicalize(candidate);
  for (const root of roots) {
    const relativePath = relative(canonicalize(root), canonical);
    if (
      relativePath === "" ||
      (relativePath !== ".." && !relativePath.startsWith(`..${sep}`) &&
        !isAbsolute(relativePath))
    ) {
      return { canonical, relativePath };
    }
  }
  return null;
}

function escapeDrawText(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "'\\''")
    .replace(/:/g, "\\:")
    .replace(/%/g, "\\%");
}

export interface NativeRenderRequest {
  compilationId: string;
  outputPath: string;
  encoder?: "mac-hardware-h264" | "prores" | "software-h264";
  loudnessNormalize?: boolean;
  targetLufs?: number;
  targetStandard?: "streaming" | "broadcast-tv";
  aspectRatio?: "16:9" | "9:16" | "1:1";
  reframeMode?: "center-crop" | "fit-pad";
  stationBug?: {
    filePath: string;
    position?: "top-right" | "top-left" | "bottom-right" | "bottom-left";
    height?: number;
  };
  segments: Array<{
    filePath: string;
    durationSeconds: number;
    title: string;
    artist?: string;
    handle?: string;
    isPremiere?: boolean;
    transitionToNext?: {
      type: string;
      durationSeconds: number;
    };
  }>;
}

export interface NativeRenderResponse {
  ok: boolean;
  compilationId: string;
  outputPath: string;
  byteLength: number;
  sha256: string;
  durationSeconds: number;
  encoderUsed: string;
  error?: string;
}

export async function executeNativeCompilation(
  req: NativeRenderRequest,
  fontFile?: string,
  policy: NativeRenderPolicy = createNativeRenderPolicy(),
): Promise<NativeRenderResponse> {
  if (!req.segments || req.segments.length === 0) {
    return {
      ok: false,
      compilationId: req.compilationId,
      outputPath: req.outputPath,
      byteLength: 0,
      sha256: "",
      durationSeconds: 0,
      encoderUsed: "none",
      error: "no_segments_provided",
    };
  }

  const absoluteOut = resolve(req.outputPath);
  if (!/\.(mp4|mov|mkv)$/i.test(absoluteOut)) {
    return {
      ok: false,
      compilationId: req.compilationId,
      outputPath: req.outputPath,
      byteLength: 0,
      sha256: "",
      durationSeconds: 0,
      encoderUsed: "none",
      error: "invalid_output_extension",
    };
  }

  const containedOutput = containedRelative(absoluteOut, policy.outputRoots);
  if (!containedOutput) {
    return {
      ok: false,
      compilationId: req.compilationId,
      outputPath: req.outputPath,
      byteLength: 0,
      sha256: "",
      durationSeconds: 0,
      encoderUsed: "none",
      error: "output_path_outside_allowed_roots",
    };
  }

  if (hasForbiddenShape(containedOutput.relativePath)) {
    return {
      ok: false,
      compilationId: req.compilationId,
      outputPath: req.outputPath,
      byteLength: 0,
      sha256: "",
      durationSeconds: 0,
      encoderUsed: "none",
      error: "output_path_forbidden_shape",
    };
  }

  const inputs: string[] = [];
  for (const seg of req.segments) {
    if (!existsSync(seg.filePath)) {
      return {
        ok: false,
        compilationId: req.compilationId,
        outputPath: req.outputPath,
        byteLength: 0,
        sha256: "",
        durationSeconds: 0,
        encoderUsed: "none",
        error: `segment_file_not_found: ${seg.filePath}`,
      };
    }
    const containedSource = containedRelative(seg.filePath, policy.sourceRoots);
    if (!containedSource) {
      return {
        ok: false,
        compilationId: req.compilationId,
        outputPath: req.outputPath,
        byteLength: 0,
        sha256: "",
        durationSeconds: 0,
        encoderUsed: "none",
        error: `segment_file_outside_allowed_roots: ${seg.filePath}`,
      };
    }
    if (hasForbiddenShape(containedSource.relativePath)) {
      return {
        ok: false,
        compilationId: req.compilationId,
        outputPath: req.outputPath,
        byteLength: 0,
        sha256: "",
        durationSeconds: 0,
        encoderUsed: "none",
        error: `segment_file_forbidden_shape: ${seg.filePath}`,
      };
    }
    if (
      typeof seg.durationSeconds !== "number" ||
      !Number.isFinite(seg.durationSeconds) || seg.durationSeconds <= 0
    ) {
      return {
        ok: false,
        compilationId: req.compilationId,
        outputPath: req.outputPath,
        byteLength: 0,
        sha256: "",
        durationSeconds: 0,
        encoderUsed: "none",
        error: `invalid_segment_duration: ${seg.durationSeconds}`,
      };
    }
    inputs.push(containedSource.canonical);
  }

  let bugInputIdx: number | null = null;
  if (req.stationBug?.filePath && existsSync(req.stationBug.filePath)) {
    const containedBug = containedRelative(
      req.stationBug.filePath,
      policy.sourceRoots,
    );
    if (!containedBug || hasForbiddenShape(containedBug.relativePath)) {
      return {
        ok: false,
        compilationId: req.compilationId,
        outputPath: req.outputPath,
        byteLength: 0,
        sha256: "",
        durationSeconds: 0,
        encoderUsed: "none",
        error:
          `station_bug_file_outside_allowed_roots: ${req.stationBug.filePath}`,
      };
    }
    bugInputIdx = inputs.length;
    inputs.push(containedBug.canonical);
  }

  const filters: string[] = [];
  let width = 1920;
  let height = 1080;
  if (req.aspectRatio === "9:16") {
    width = 1080;
    height = 1920;
  } else if (req.aspectRatio === "1:1") {
    width = 1080;
    height = 1080;
  }
  const frameRate = 24;
  const reframeMode = req.reframeMode ??
    (req.aspectRatio === "9:16" || req.aspectRatio === "1:1" ? "center-crop" : "fit-pad");

  // Segment normalization
  req.segments.forEach((seg, i) => {
    const scaleFilter = reframeMode === "center-crop"
      ? `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`
      : `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`;

    const vBase = [
      `trim=duration=${seg.durationSeconds}`,
      "setpts=PTS-STARTPTS",
      `fps=${frameRate}`,
      scaleFilter,
      "setsar=1",
      "format=yuv420p",
    ];

    if (fontFile && existsSync(fontFile)) {
      const headline = escapeDrawText(seg.title);
      const rawByline = `${seg.artist ?? ""} ${seg.handle ?? ""}`.trim();
      vBase.push(
        `drawtext=fontfile='${fontFile}':text='${headline}':fontcolor=white:fontsize=48:x=64:y=h-180:shadowcolor=black@0.65:shadowx=2:shadowy=2`,
      );
      if (rawByline) {
        const byline = escapeDrawText(rawByline);
        vBase.push(
          `drawtext=fontfile='${fontFile}':text='${byline}':fontcolor=white:fontsize=40:x=64:y=h-120:shadowcolor=black@0.65:shadowx=2:shadowy=2`,
        );
      }
    }

    filters.push(`[${i}:v]${vBase.join(",")}[v${i}]`);
    filters.push(
      `[${i}:a]atrim=duration=${seg.durationSeconds},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`,
    );
  });

  // Transitions
  let video = "v0";
  let audio = "a0";
  let compositeDuration = req.segments[0].durationSeconds;

  for (let i = 1; i < req.segments.length; i++) {
    const transition = req.segments[i - 1].transitionToNext ?? {
      type: "dissolve",
      durationSeconds: 0.75,
    };
    if (!ALLOWED_TRANSITIONS.has(transition.type)) {
      return {
        ok: false,
        compilationId: req.compilationId,
        outputPath: req.outputPath,
        byteLength: 0,
        sha256: "",
        durationSeconds: 0,
        encoderUsed: "none",
        error: `unsupported_transition_type: ${transition.type}`,
      };
    }
    if (
      typeof transition.durationSeconds !== "number" ||
      !Number.isFinite(transition.durationSeconds) ||
      transition.durationSeconds <= 0
    ) {
      return {
        ok: false,
        compilationId: req.compilationId,
        outputPath: req.outputPath,
        byteLength: 0,
        sha256: "",
        durationSeconds: 0,
        encoderUsed: "none",
        error: `invalid_transition_duration: ${transition.durationSeconds}`,
      };
    }
    const nextV = `vx${i}`;
    const nextA = `ax${i}`;
    const offset = Math.max(0, compositeDuration - transition.durationSeconds);

    filters.push(
      `[${video}][v${i}]xfade=transition=${transition.type}:duration=${transition.durationSeconds}:offset=${
        offset.toFixed(3)
      }[${nextV}]`,
    );
    filters.push(
      `[${audio}][a${i}]acrossfade=d=${transition.durationSeconds}:c1=tri:c2=tri[${nextA}]`,
    );

    video = nextV;
    audio = nextA;
    compositeDuration += req.segments[i].durationSeconds -
      transition.durationSeconds;
  }

  // Station bug overlay
  if (bugInputIdx !== null && req.stationBug) {
    const bugH = req.stationBug.height ?? 70;
    const bugPos = req.stationBug.position ?? "top-right";
    const overlayPos = bugPos === "top-left" ? "x=64:y=48" : "x=W-w-64:y=48";
    filters.push(`[${bugInputIdx}:v]scale=-1:${bugH}[scaled_bug]`);
    filters.push(`[${video}][scaled_bug]overlay=${overlayPos}[vbug]`);
    video = "vbug";
  }

  // Loudness normalization
  if (req.loudnessNormalize) {
    const targetI = req.targetLufs ?? (req.targetStandard === "broadcast-tv" ? -23 : -14);
    filters.push(`[${audio}]loudnorm=I=${targetI}:TP=-2:LRA=7[aloud]`);
    audio = "aloud";
  }

  // Apple Silicon VideoToolbox Hardware Codec selection
  const isDarwin = Deno.build.os === "darwin";
  let encoder = "libx264";
  let vcodecArgs = ["-c:v", "libx264", "-preset", "medium", "-crf", "18"];

  if (req.encoder === "mac-hardware-h264" && isDarwin) {
    encoder = "h264_videotoolbox";
    vcodecArgs = ["-c:v", "h264_videotoolbox", "-b:v", "14M"];
  } else if (req.encoder === "prores" && isDarwin) {
    encoder = "prores_videotoolbox";
    vcodecArgs = ["-c:v", "prores_videotoolbox", "-profile:v", "3"];
  }

  const ffmpegArgs = [
    "-nostdin",
    "-hide_banner",
    "-loglevel",
    "error",
  ];

  for (const input of inputs) {
    ffmpegArgs.push("-i", input);
  }

  ffmpegArgs.push(
    "-filter_complex",
    filters.join(";"),
    "-map",
    `[${video}]`,
    "-map",
    `[${audio}]`,
    ...vcodecArgs,
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-movflags",
    "+faststart",
    "-y",
    containedOutput.canonical,
  );

  const command = new Deno.Command("ffmpeg", {
    args: ffmpegArgs,
    stdout: "piped",
    stderr: "piped",
  });

  const child = command.spawn();
  const output = await child.output();

  if (!output.success) {
    const errorText = new TextDecoder().decode(output.stderr);
    return {
      ok: false,
      compilationId: req.compilationId,
      outputPath: req.outputPath,
      byteLength: 0,
      sha256: "",
      durationSeconds: 0,
      encoderUsed: encoder,
      error: `ffmpeg_execution_failed: ${errorText.slice(0, 500)}`,
    };
  }

  const stat = statSync(containedOutput.canonical);
  const file = await Deno.open(containedOutput.canonical, { read: true });
  const hash = createHash("sha256");
  const buf = new Uint8Array(64 * 1024);
  try {
    while (true) {
      const bytesRead = await file.read(buf);
      if (bytesRead === null || bytesRead === 0) break;
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    file.close();
  }
  const sha256 = hash.digest("hex");

  return {
    ok: true,
    compilationId: req.compilationId,
    outputPath: containedOutput.canonical,
    byteLength: stat.size,
    sha256: sha256,
    durationSeconds: parseFloat(compositeDuration.toFixed(3)),
    encoderUsed: encoder,
  };
}
