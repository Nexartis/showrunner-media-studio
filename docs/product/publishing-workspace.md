# Publishing workspace

<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

The Publishing workspace prepares an album for review and assisted publication.
Open it from the Studio station selector. Choose a local release package inside
the configured media roots, then review the album, ordered songs and artwork.
The import verifies each declared media file's size and SHA-256 before saving a
separate immutable publishing draft. That evidence establishes file custody.
Listening, artwork, metadata, explicit-content and rights reviews have their own
states.

## Review and save

The release editor retains the album's ordered items, bilingual descriptions,
artist credit and source references. Review decisions remain pending until an
operator records them. Album and per-track metadata edits reset their metadata
approval. An explicit-content review requires an explicit or clean value.
Save uses the current revision. A conflict asks the
operator to load the newer draft while retaining the local edits for review.
An identical retried save reuses the saved revision.

Publishing drafts use `showrunner-publishing-draft/v1` in their own projects.
They cannot replace a DJ mix or compilation draft. The generic draft endpoint
also refuses managed publishing schemas, so imports and reviews go through the
typed publishing endpoint.

## Release delivery

The destination selector exposes AethrMusik, SoundCloud and Mixcloud. The
handoff binds the saved release revision and the digest of its public metadata
and media hashes. Studio rechecks the approved cover and master bytes on
export. A concurrent save, a failed review or a changed file blocks export.
The destination projection omits private paths, source references and secrets.

| Destination | Album and tracks                                          | Continuous mix                 | Full video                                             |
| ----------- | --------------------------------------------------------- | ------------------------------ | ------------------------------------------------------ |
| AethrMusik  | Guided uploader with saved review and observed visibility | Separate release assets        | Teaser countdown; regular replay after channel playout |
| SoundCloud  | Prepare each upload and the ordered collection            | Separate audio upload          | Link to the external replay                            |
| Mixcloud    | Prepare individual eligible tracks                        | Show master and timed sections | Link to the external replay; Live archives audio       |

SoundCloud documents track upload, user OAuth 2.1 with PKCE and ordered
collections. Artist Pro can schedule private tracks in SoundCloud; its help
center excludes albums and playlists from scheduling. Verify account upload
quota and organization of album metadata before enabling an adapter.
[SoundCloud API guide](https://developers.soundcloud.com/docs),
[SoundCloud scheduled releases](https://help.soundcloud.com/hc/en-us/articles/360055603414-Schedule-a-Release-Date).

Mixcloud documents show upload with artwork and timed sections. Individual
tracks use the desktop upload flow documented by Mixcloud. Scheduled show
publishing is a Pro desktop workflow. On-demand archives from Mixcloud Live
are audio.
[Mixcloud API guide](https://www.mixcloud.com/developers/),
[Mixcloud uploads](https://help.mixcloud.com/hc/en-us/articles/360005918580-How-do-I-upload-on-Mixcloud),
[Mixcloud scheduling](https://help.mixcloud.com/hc/en-us/articles/360013678339-How-do-I-schedule-an-upload-with-Mixcloud-Pro),
[Mixcloud Live archive](https://help.mixcloud.com/hc/en-us/articles/360015083739-How-do-I-save-my-Mixcloud-Live-stream-archive).

Studio currently exports a track-release handoff. DJ mix and video options
show the applicable provider workflow. Connecting provider accounts and
sending audio are separate from preparation.

## Assisted AethrMusik handoff

Export the prepared metadata from the selected saved release, review the
destination account and use AethrMusik's visible album uploader. The exported
metadata contains album and track publishing fields. Local source paths,
generation evidence and file-review internals remain in the private project.
Album and per-track artwork are reviewed independently.

The first workspace provides preparation and local review. Provider upload,
processing, public playback and release receipts require their own destination
integration or an observed assisted workflow. The connected account's actual
capabilities determine the final upload options.

## Record a channel-first launch

Use **Release delivery → Channel-first launch** to record each provider
observation with its canonical link and time.

1. Record the private album and the teaser countdown as separate objects.
   Preserve the premiere instant and the countdown link when replacing art.
   Reload the countdown to check the crop and save the thumbnail checksum.
2. Confirm actual channel playout of the film with its master checksum.
   After the album is made public, record signed-out access to the same album.
3. Check that the original teaser caption links to the working album. Record
   the end of the scheduled screening on the same channel.
4. Check the separate public replay and record the same film master checksum.

Each check is an operator observation bound to a saved release revision.
The workspace labels observations from an earlier release when metadata or
the reviewed media changes. Studio saves evidence only. Provider actions
remain in the authorized platform workflow. An identical submission can be
retried without duplicating the check. Thumbnail rechecks retain the same
countdown and append revision history.

## API and custody

`GET /api/local/publishing` lists the current tenant's release drafts.
`GET /api/local/publishing?projectId=…` reads a saved release and its media
verification. `PUT` with `action: "import"` requires `packagePath` and
`expectedRevision`. `PUT` with `action: "review"` requires `projectId`,
`expectedRevision` and the edited `release`.
`GET /api/local/publishing?projectId=…&export=metadata` returns the saved release's
public metadata projection. `GET ?projectId=…&export=handoff&revision=…&destination=…`
returns the ready destination handoff for the exact revision. `PUT` with
`action: "record-launch-evidence"` records an observation with `projectId`,
`expectedRevision` and a typed `evidence` object.

The MCP tools `media_publishing_list`, `media_publishing_get`,
`media_publishing_destination`, `media_publishing_prepare_handoff` and
`media_publishing_record_launch_check` use the same tenant-scoped release
service as the UI. Provider actions stay in the authorized platform workflow.

These routes require the trusted loopback sidecar operator and tenant. Package
paths and referenced files stay inside configured media roots. Relative package
paths are resolved against the package directory and cannot escape it. A changed
media hash, size, path or immutable master binding refuses the operation. Errors
carry a classified code and an operator-facing message.

## Hosted Showrunner boundary

The local Studio owns creative review and file custody. Hosted Showrunner Link
resolves its own authenticated actor and site and owns destination account
connections and publication commands. Registry site distribution remains a
separate visibility fact. A provider adapter should bind each upload to the connected account,
destination, saved revision, delivery item and asset digest. Keep the
provider item ID across retries. If an upload result is uncertain, reconcile
the remote item before attempting another write. Record processing and public
playback as separate observations.

The first SoundCloud adapter can stage private tracks, verify the returned
account and track IDs, and create the collection in saved track order.
The first Mixcloud adapter can prepare the show from the verified mix
master, cover and timed tracklist, then confirm the resulting show key.
Check rights and account capabilities before using either transport.
Keep provider credentials in the authenticated account service.

Channel programming continues through its existing approved playlist, wheel
upload and HLS readiness flow. A public platform URL does not establish channel
playout. A post-premiere film release must bind the exact film revision to the
observed broadcaster event.

## Verification

The publishing regression suites exercise actual temporary media bytes and an
isolated SQLite store. They cover schema validation, ordered releases, file
drift, tenant isolation, immutable master custody, revision conflicts, restarts,
the generic draft boundary, real calendar dates, approval invalidation and
path-free metadata export. The API suite also covers local operator and
same-origin read and mutation checks.

## Artwork review and alternate takes

Publishing opens on the release’s album cover with a queue for every track cover.
Approve the current cover and move forward, or select a different item from the
queue. Artwork approval is saved immediately on its own revision. Expand the
album or track details to review the metadata, master audio and other approval
states.

Expand **Generate a new take** to edit the direction and request an AethrMusik
quote. The local runtime uses its configured Aethr client for the release artist.
The quote carries the actual credit cost. Generation begins only after choosing
the priced action. An uncertain submission retains the original quote for
recovery. Check progress to retrieve a completed image into the release package.
Completed takes are review candidates. Approve a take to make it the selected
cover. The original and other ready takes remain available for comparison.

The loopback publishing endpoint uses revision-fenced artwork quote, generation,
poll and approval actions. These do not change the release’s audio, publish to
AethrMusik, or transmit the existing covers.
