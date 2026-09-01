# Seedance 2.5 provider contract

- Status: implemented development adapter contract
- Model: `dreamina-seedance-2-5-260628`
- Evidence refreshed: 2026-09-01T02:23:04Z
- Provider region: BytePlus ModelArk `ap-southeast-1`

## Boundary

The generation core is provider-neutral. Seedance, BytePlus, model IDs, API
paths, and provider status/error strings stay in
`src/lib/server/providers/seedance/`. The adapter performs one paid submission,
polls for completion, and never silently retries, downgrades, changes models,
or invokes a fallback provider.

The data-plane base URL is
`https://ark.ap-southeast.bytepluses.com/api/v3`. The API uses a bearer API key
and the following operations:

| Intent               | Method and path                           |
| -------------------- | ----------------------------------------- |
| Submit               | `POST /contents/generations/tasks`        |
| Inspect              | `GET /contents/generations/tasks/{id}`    |
| Request cancellation | `DELETE /contents/generations/tasks/{id}` |

Provider callbacks are disabled. The official callback documentation does not
define authentication, replay protection, or signature verification.

## Supported v1 request modes

- Text-to-video.
- Opening-frame and opening/closing-frame generation.
- Explicit reference creation using images, video, and/or audio.
- Explicit video editing.
- Explicit video extension.

The product does not use the provider's `auto` task classifier. Explicit
`reference`, `edit`, and `extend` hints move some validation before queue
admission. The provider may still fail asynchronously with
`InvalidParameter.TaskTypeConstraint` or
`InvalidParameter.TaskTypeMismatch` when its prompt classifier disagrees.

Editing requires at least one 4–30 second reference video, `ratio=adaptive`,
and `duration=-1`. Extension requires at least one reference video and
`ratio=adaptive`. Keyframe generation also requires `ratio=adaptive`.

## Media constraints

The model accepts up to 50 reference assets: 30 images, 10 videos, and 10 audio
clips. Video and audio reference durations must each total no more than 30
seconds.

Images support JPEG, PNG, WebP, BMP, TIFF, GIF, HEIC, and HEIF. Each dimension
must be 300–6000 px, width/height must be 0.4–2.5, and each image must be
smaller than 30 MB.

Reference videos support MP4 or MOV with H.264/H.265 video and AAC/MP3 audio.
They must be 300–6000 px per dimension, contain 407,696–8,295,044 pixels, run
at 24–60 fps, and be no larger than 200 MB. Non-editing references may be 2–30
seconds; editing references must be 4–30 seconds.

Audio supports WAV or MP3, 2–30 seconds, no larger than 15 MB per clip.
Audio-only reference generation is supported. Real-person likeness inputs are
outside Studio v1 and fail adapter preflight.

## Output contract

Seedance 2.5 supports 480p 8-bit, 720p 8-bit, and **1080p 10-bit** output at 24
fps. The old 720p-only assumption is invalid. It does not support 4K, draft
mode, offline/flex service, explicit frame-count control, seed control, or
fixed-camera control.

For a 16:9 bumper, 1080p is 1920×1080. Other official 1080p dimensions are:

| Ratio | Dimensions |
| ----- | ---------- |
| 4:3   | 1664×1248  |
| 1:1   | 1440×1440  |
| 3:4   | 1248×1664  |
| 9:16  | 1080×1920  |
| 21:9  | 2206×946   |

The resolution documentation says 1080p uses 10-bit H.265/HEVC. Separately,
the MOV documentation says MOV uses H.264, YUV 4:4:4, and PCM. The adapter does
not invent a reconciliation: a live 1080p MP4 canary must prove HEVC and
10-bit, while a MOV canary records its actual codec, pixel format, bit depth,
and audio codec. Raw output remains immutable; a separately identified H.264
8-bit browser proxy and delivery derivative provide broad playback.

## Submission and recovery

Before POST, the host persists the immutable request, actor and authority
evidence, rights and budget snapshots, local attempt identifier, and request
digest. The adapter issues exactly one POST.

- A valid 2xx response with an ID is accepted.
- A complete 4xx response is rejected.
- Transport loss, timeout, malformed 2xx, or 5xx becomes
  `submission_unknown`.

There is no documented provider idempotency key. `safety_identifier` is a
stable privacy-preserving end-user identifier and must not be repurposed.
Unknown submissions are never repeated automatically. They require provider
console/list reconciliation and either manual task attachment or an explicit
operator-approved resubmission that acknowledges duplicate-spend risk.

The official tutorial polls every 30 seconds. Studio uses that baseline with
deterministic ±10% jitter, honors `Retry-After`, and backs transient GET errors
off to at most 120 seconds. Task states are `queued`, `running`, `cancelled`,
`succeeded`, `failed`, and `expired`. Provider task records are queryable for
only seven days.

## Cancellation

The DELETE operation is polymorphic. It cancels a queued task, cannot cancel a
running task, and deletes succeeded, failed, or expired records. Cancelled
records disappear automatically after 24 hours.

Studio therefore exposes `requestCancellation`, never a generic delete. It
checks that the task is queued, records `cancel_requested`, performs one
DELETE, then inspects again. A disappeared record becomes
`cancellation_unknown`; Studio cannot prove whether the task was cancelled or
finished immediately before DELETE. Terminal records are never deleted for
cleanup.

## Output custody

Successful video and last-frame URLs expire after 24 hours and allow at most
100 downloads. Provider success becomes `succeeded_pending_ingest`, not
`ready_for_review`.

Custody performs one immediate streaming GET without a preceding HEAD request.
It requires HTTPS on port 443, no URL credentials, an allowlisted provider
hostname, and public DNS results. Every redirect is revalidated. IP literals,
localhost, private/link-local/reserved addresses, unsupported media types,
missing or invalid content lengths, and content above the internal 512 MiB
ceiling are rejected. The declared length drives a bounded `FixedLengthStream`
into R2, so the Worker neither buffers large media nor uploads an
indeterminate-length stream. Signed URLs are redacted from errors and
operational records.

The ingest owner must stream-hash SHA-256, enforce the byte ceiling during the
read, verify container magic, and probe codec, pixel format, bit depth,
dimensions, frame rate, duration, and audio. Only verified bytes in Studio
custody may advance to review.

The documented Seedance task response and the Studio fixture do not expose a
signed C2PA manifest. Studio therefore does not mint or imply one. If the live
output response includes `ETag`, `Content-Digest`, `Digest`, or `Last-Modified`,
the R2 custody marker preserves those exact values as unsigned HTTP-origin
evidence; credentials, signed URLs, and unrelated headers are never copied.
Byte-changing local finishing creates a separately hashed unsigned derivative
manifest binding the immutable provider/fixture ingredient hash to the delivery
successor hash and the exact finishing-manifest hash.

## Usage and cost evidence

Successful task responses return `usage.completion_tokens` and
`usage.total_tokens`; video input tokens are reported as zero, so the values
must match. Studio persists those tokens with an effective-dated rate-card
snapshot. Calculated dollars are an estimate until billing reconciliation.

At evidence refresh time, official list rates were USD 10.70/M tokens without
video input and USD 6.40/M with video for 480p/720p; 1080p was USD 11.70/M and
USD 7.00/M respectively. A temporary 28% 1080p discount expires on
2026-09-17T06:00:00Z and must never be a permanent constant. BytePlus states
that only successfully generated videos are charged.

## Official sources

- [ByteDance Seedance 2.5 launch](https://seed.bytedance.com/en/blog/one-take-creation-flexible-referencing-introducing-seedance-2-5)
- [Seedance 2.5 tutorial and task constraints](https://docs.byteplus.com/en/docs/ModelArk/2607688)
- [Model list, output contract, and rate limits](https://docs.byteplus.com/en/docs/ModelArk/1330310)
- [Create task](https://docs.byteplus.com/en/docs/ModelArk/1520757)
- [Retrieve task](https://docs.byteplus.com/en/docs/ModelArk/1521309)
- [List tasks](https://docs.byteplus.com/en/docs/ModelArk/1521675)
- [Cancel or delete task](https://docs.byteplus.com/en/docs/ModelArk/1521720)
- [Authentication](https://docs.byteplus.com/en/docs/ModelArk/1298459)
- [Error codes](https://docs.byteplus.com/en/docs/ModelArk/1299023)
- [Pricing](https://docs.byteplus.com/en/docs/ModelArk/1544106)
- [Activation and billing](https://docs.byteplus.com/en/docs/ModelArk/2637911)
- [Portrait/reference rules](https://docs.byteplus.com/en/docs/ModelArk/2608626)

## Open upstream ambiguities

- 1080p HEVC and MOV H.264 descriptions are not reconciled.
- Create has no idempotency token.
- Cancellation and destructive deletion share one unguarded operation.
- Callback authenticity is undocumented.
- The HTTP error envelope and output byte maximum are not formally specified.

These are contract canaries and explicit operator states, not silent fallback
opportunities.
