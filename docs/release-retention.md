# Release retention

Each product released from this repository keeps only the releases something
still reads: its newest published release, plus whatever an updater or a
download screen still reaches for. Everything older is deleted, with its tag,
by `.github/scripts/prune-releases.mjs`, which every release workflow calls
through `.github/workflows/prune-releases.yml` once its own release is out.

## The rules

- **Newest published release, by version.** Every updater picks the highest
  version, not the newest date, so this does too.
- **Newest release carrying each Downloads row.** The Downloads page offers a
  file from up to ten releases back when the newest one lacks it
  (`pickFileAcross` in `dashboard/packages/ui/src/downloads/account/app-releases.ts`).
  The release that is the newest to carry, say, the Intel Mac `.dmg` stays
  until a newer one carries it too. The rows are the `slots` in `PRODUCTS`, the
  same terms as `DESKTOP_ROWS`, `TERMINAL_ROWS` and `EXTENSION_ROWS` in
  `app-download-offers.tsx`. Change one and change the other.
- **One hour of grace.** A release superseded less than an hour ago stays.
  Dashboards hold the release list for two minutes and serve it stale while they
  refresh it, so a release deleted the moment its successor appeared is a
  Download button pointing at a 404 for whoever loaded the page just before.
  In practice the newest and the one before it both stay until the next run.
- **Drafts and prereleases are never deleted.** A draft newer than the newest
  published release is a release still building (the terminal publishes this
  way), and the published one stays until the draft is published and the hour
  has passed.
- **The repository's "Latest" release is never deleted.** The client workflows
  publish with `make_latest: false`, so GitHub picks it, and today it is an
  extension release. It stays even once newer extension releases exist.
- **Releases that are not versions are never looked at:** `app-catalog`,
  `device-plugins`, `device-addons`, `terminal-assets-v1`. Those are fixed
  addresses that clients download from directly.

A run deletes at most 100 releases, oldest first, one write a second, and stops
at the first rate-limit refusal. Whatever it leaves is picked up by the next run.
It never fails the release that called it.

Run it by hand from Actions -> Prune releases (a dry run by default), or locally:

```sh
GITHUB_REPOSITORY=owner/repo GH_TOKEN=... node .github/scripts/prune-releases.mjs --all --dry-run
```

## Per product

| Product | Tag | What reads old releases | Kept |
| --- | --- | --- | --- |
| Desktop | `desktop-v*` | See below | Newest, plus the newest with each installer |
| Extension | `extension-v*` | Nothing after the update | Newest, plus the newest with each browser's package |
| Terminal | `terminal-v*` | Nothing after the update | Newest, plus the newest with each installer |
| Android | `android-v*` | F-Droid reads the tags | Newest release. Every tag stays |
| CLI | `cli-v*` | Nothing | Newest |
| Companion | `companion-v*` | Nothing | Newest |
| Stream Deck | `streamdeck-v*` | Nothing | Newest |
| TV | `tv-v*` | Nothing | Newest |
| Host binaries | `dashboard-v*` | Nothing | Newest |
| UNAS plugin (retired) | `unifi-unas-v*` | Nothing | Newest |

### Desktop

- **Windows (Squirrel).** The app reads the release list
  (`clients/desktop/src/main/releases.ts`), picks the highest `desktop-v`
  version, and points Squirrel at that release's folder. Its `RELEASES` names
  only that release's full package (`polaris-desktop-<version>-full.nupkg`). No
  delta packages are built, so an install of any age updates from the newest
  full package alone and never reads an older release.
- **macOS (Squirrel.Mac).** The same, through the release's
  `RELEASES-darwin-<arch>.json`, which names the zip in that same release.
  The Mac builds are optional (BUG-0162), so a release can lack one
  architecture. The updater still only reads the newest release (and falls
  back to the release page), but the Downloads page offers the `.dmg` from the
  newest release that has one. That release is kept: today `desktop-v0.1.162`
  for the Intel Mac.
- **Linux.** An AppImage replaces itself from the newest release's AppImage and
  `SHA256SUMS`. A `.deb` is only pointed at the release page.
- The updater asks for one page of 100 releases. Pruning is what keeps the
  newest desktop release on that page.

### Extension

- A store copy is hosted by its store, not by GitHub. AMO signs the Firefox
  build unlisted at release time (`extension.yml`), and nothing is read back
  from GitHub afterwards.
- The install script's background job and the in-extension update check both
  take the newest `extension-v*` release. `/api/polaris/extension/firefox`
  serves the newest signed package.
- `POLARIS_EXTENSION_TAG` pins an install to one release, and a pinned install
  is never updated, so it does not read the release again. Reinstalling with a
  pin to a deleted version fails. Pin to the current one.
- The install scripts on `main` read only the first page of 100 releases, and
  pruning keeps the newest extension release on it.

### Android

- The app installed from GitHub lists the `android-v*` **tags**
  (`UpdateCheck.java`), takes the highest, and downloads `polaris-android.apk`
  from that release. Only the newest is read.
- Play and F-Droid copies are updated by their store. Play has its own copy of
  every bundle. F-Droid builds from the tag its recipe names
  (`mobile/android/fdroid/app.polaris.mobile.yml`) and watches tags for new
  versions, so **the tags are kept** and only the releases go.
- `mobile.yml` publishes when `android-v<versionName>` has no release. The
  version in the source is always the newest, so it never re-creates a deleted
  one.

### CLI, Companion, Stream Deck, TV

- The CLI install scripts and `plr update` take the newest `cli-v*` release.
  The scripts are served from `main`, not from a release.
- Companion imports a `.tgz` by hand from the newest release.
- The Stream Deck install script takes the newest `streamdeck-v*` release and
  has no pin.
- TV: the dashboard serves the newest `tv-v*` release that has `polaris-tv.apk`
  and `SHA256SUMS` (`apps/web/src/lib/tv/release.ts`). Every release since
  `tv-v3.3` has both.

### Terminal

The app lists the `terminal-v*` tags and tries the newest few until one has a
published release (`clients/terminal/app/src/autoupdate/github.rs`). While a
draft is being built, the published release before it is the one updates come
from. That is why drafts are left alone and the published release stays until
the draft is published.
