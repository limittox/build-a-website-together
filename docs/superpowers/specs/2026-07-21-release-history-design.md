# Interactive Release History Design

## Summary

Add a view-only archive for previously published generated websites. A visitor can select a completed prompt in the existing History panel, interact with that exact saved release, and return to the current live release without changing what other visitors see.

This first version deliberately does not restore old source, make an old release current, create branches, or let prompts edit the release being previewed.

## Product Decisions

- Historical browsing is read-only and never changes the global current release.
- The archive is served from `https://history.yathuarul.xyz`, separate from both the immutable control plane and the current generated site.
- A browser previews one archived release at a time; selecting another history item switches that browser's archive selection.
- Existing retained release artifacts become browsable immediately.
- The newest 100 releases are eligible for retention, subject to a 5 GB aggregate storage ceiling.
- The initial seed release and current live release are never removed by history pruning.
- Job metadata remains visible after its artifact expires, with an explicit `Expired` state.
- The prompt composer is disabled while an old release is displayed because prompts always apply to the current canonical source, not the archived build.
- Restoring or continuing from an old generation is deferred until source snapshots can be restored atomically with the built release.

## Goals

1. Let visitors revisit and interact with recent generated websites.
2. Make it impossible to confuse historical browsing with changing the live site.
3. Keep historical generated code outside the control-plane origin.
4. Bound disk use while retaining substantially more history than the current deployment.
5. Preserve the existing automatic publication and queue behavior.

## Non-goals

- Restoring an old release as the global live site.
- Editing or prompting from an archived generation.
- Saving historical editable source trees.
- Branching, forks, accounts, private collections, names, tags, or favorites.
- Guaranteed permanent links after an artifact has expired.
- Screenshots or thumbnails of releases.

## Architecture

### 1. Archive origin

Add `history.yathuarul.xyz` as a third public origin. Porkbun must contain an `A` record for `history` pointing to `139.99.155.137`. Caddy obtains and renews its HTTPS certificate and proxies the hostname to the existing generated-site server.

The application receives `HISTORY_SITE_URL=https://history.yathuarul.xyz` and `HISTORY_DOMAIN=history.yathuarul.xyz`. The generated-site server only honors historical release selection on that configured hostname. The live hostname always resolves requests against `current-release.json`, even if a visitor supplies archive query parameters or cookies.

### 2. Selecting an archived release

The archive entry URL is:

```text
https://history.yathuarul.xyz/?release=<release-id>
```

On a valid archive request, the server verifies that the release ID matches the existing restricted ID format and that its retained directory exists. It then sets an `HttpOnly`, `Secure`, `SameSite=Lax`, path-wide `archive_release` cookie and serves that release's `index.html`.

Subsequent asset, route, and fetch requests on the archive origin use the cookie to resolve against the same release. This is required because generated builds may contain root-relative asset URLs that do not preserve query parameters. The cookie is isolated from `live.yathuarul.xyz`, so opening history never changes the visitor's normal live-site view.

An invalid or expired selector returns a small archive-specific 404 page. It must not silently fall back to the current release because that would make an expired generation look valid.

All existing release path-containment, real-path, symlink, and regular-file checks remain in effect for archive requests.

### 3. History API

Add a read-only `GET /api/history` endpoint on the control plane. It returns up to the newest 100 completed jobs in reverse chronological order:

```json
{
  "currentReleaseId": "release-id",
  "historySiteUrl": "https://history.yathuarul.xyz",
  "items": [
    {
      "jobId": "job-id",
      "releaseId": "release-id",
      "prompt": "visitor prompt",
      "status": "published",
      "publishedAt": "2026-07-21T00:00:00.000Z",
      "available": true,
      "current": false
    }
  ]
}
```

Only jobs with a completed publication status and release ID appear. `available` is calculated from retained release directories instead of inferred from job age, so the UI remains accurate after pruning or manual cleanup. Build logs and server paths are never returned.

The existing queue state endpoint and server-sent events remain unchanged. The browser refreshes history when it receives a state-change event.

### 4. Retention

Replace count-only pruning with two simultaneous bounds:

- `MAX_RELEASES=100`
- `MAX_RELEASE_STORAGE_BYTES=5000000000`

After every publication, releases are sorted newest first. The publisher always keeps `initial` and the current release, then retains the newest remaining releases while both limits permit. The protected releases count toward the 100-release limit. Older directories are removed. A pruning failure is logged but does not roll back an otherwise successful publication.

The current production footprint is small enough for this policy: 18 releases currently use about 672 KB, and the VPS has about 34 GB free. The byte ceiling still protects the host if future generated sites approach the per-release 100 MB maximum.

Expired job metadata remains in the durable job store. This preserves the timeline while making artifact availability explicit.

## Control-Plane Experience

### History panel

Rename the panel heading from `Recent prompts` to `Generations`. Each completed item shows:

- prompt text;
- publication time;
- `Live`, `Published`, `Published error`, or `Expired` status;
- a `View` affordance when the artifact is available.

The current release has a distinct `Live` marker. Expired entries remain readable but cannot be opened.

### Preview mode

Selecting an available generation switches the existing iframe to the archive URL. The control plane displays a persistent banner above the composer containing:

- `Viewing an older generation`;
- the publication time and shortened prompt;
- `Back to live`.

While preview mode is active:

- the prompt input and build button are disabled;
- helper text says `Return to live before prompting a new change`;
- server-sent queue updates continue in the background;
- a newly published live release does not replace the archived iframe.

`Back to live` exits preview mode and loads the newest `currentReleaseId`, including any release that became current while history was open.

## Data Flow

1. A build publishes exactly as it does today and updates the current release pointer.
2. Retention pruning applies count and aggregate-byte limits.
3. The control plane emits its existing state-change event.
4. Browsers refresh queue state and `GET /api/history`.
5. A visitor selects an available history item.
6. The iframe navigates to the archive origin with the selected release ID.
7. The archive server validates the ID, records it in the archive-only cookie, and serves the retained release.
8. Asset requests use the same archive cookie and therefore the same release directory.
9. Returning to live points the iframe back to `PUBLIC_SITE_URL` with the newest release cache buster.

No operation in this flow writes `current-release.json`, canonical source, queue state, or job status.

## Error Handling

- Missing archive DNS or certificate: show an iframe load failure message while leaving the control plane and live site operational.
- Invalid release selector: return HTTP 404 with the archive-expired page and clear the archive cookie.
- Release pruned between API refresh and navigation: return the same archive-expired page; the next history refresh marks it expired.
- Missing history API: keep queue controls functional and show `History is temporarily unavailable` inside the panel.
- Retention scan or deletion failure: log it and complete publication; retry naturally on the next publication.
- Live publication during preview: update queue/history metadata but preserve the selected iframe until the visitor chooses `Back to live`.

## Security Boundary

- Historical generated code stays on `history.yathuarul.xyz`, outside `build.yathuarul.xyz`.
- The archive origin receives no OpenRouter key, control cookies, Docker access, source snapshots, or filesystem paths.
- Release IDs are treated as untrusted input and validated against both the ID format and retained directory set.
- The archive cookie is host-only, `HttpOnly`, `Secure`, and `SameSite=Lax`.
- The live origin ignores archive selectors and cookies.
- Existing sandbox restrictions on the control-plane iframe continue to apply.
- Generated files are served only after the existing real-path and regular-file containment checks.

## Configuration and Deployment

Add these settings:

| Variable | Production value | Purpose |
| --- | --- | --- |
| `HISTORY_SITE_URL` | `https://history.yathuarul.xyz` | Browser-visible archive origin |
| `HISTORY_DOMAIN` | `history.yathuarul.xyz` | Hostname allowed to select archived releases |
| `MAX_RELEASES` | `100` | Maximum retained generated releases |
| `MAX_RELEASE_STORAGE_BYTES` | `5000000000` | Aggregate release storage ceiling |

Update Caddy, Compose, the deployment script, example environment files, and README. Redeployment must force-recreate Caddy as it does today so the new hostname configuration is loaded.

## Verification

Automated verification covers:

- publishing two distinct releases and serving each historical artifact;
- archive assets resolving from the selected release via the archive cookie;
- the live hostname ignoring archive selectors;
- invalid and expired release IDs returning the archive 404 page;
- `/api/history` marking retained and expired artifacts correctly;
- preview mode surviving server-sent publication events;
- `Back to live` loading the newest release;
- the composer remaining disabled in preview mode;
- count pruning retaining at most 100 releases;
- byte pruning respecting the 5 GB aggregate ceiling;
- pruning never deleting `initial` or the current release;
- existing FIFO, automatic publication, failure publication, and secret-isolation smoke checks.

Production acceptance verifies:

- HTTPS on `history.yathuarul.xyz`;
- an existing retained generation opens interactively;
- its JavaScript and CSS come from the selected historical release;
- `live.yathuarul.xyz` remains current throughout the preview;
- a new prompt publishes while an archive preview remains selected;
- no stale build containers, build volumes, or job workspaces remain.

## Future Extension

A later `Continue from here` feature must snapshot editable source alongside every publication. Restoring would enqueue a normal global job that atomically promotes both the selected source snapshot and a new release. It must not merely repoint the visible release while leaving canonical source on a different generation.
