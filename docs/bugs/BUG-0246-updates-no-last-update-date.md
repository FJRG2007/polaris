# BUG-0246: The Updates page did not say when Polaris was last updated

- Area: Management; Updates
- Status: Fixed
- Reported: 2026-12-02 (owner)

## Seen

"En updates no sale la fecha de la última update." The Updates card showed the
running commit, the commit on offer, whether updates are allowed here and when
updates were last checked, but nothing said when the running build arrived, so
there was no telling whether the last update was this morning or a month ago.

## Cause

Nothing recorded the moment an update landed. `updates.lastInstalled`
(`lib/update-installed.ts`) holds the range the running build was installed
over, but it is settled by the first update check after the restart, which can
be hours later, and only when the build before it is known - so its time is not
the update's and most installs have none. The image's build time was not read
anywhere, and the published image's date (`publishedAt`) was fetched but never
shown.

## Changed

- `dashboard/apps/web/src/lib/update-running.ts` (new): one settings row,
  `updates.runningBuild` (`{ sha, since, from }`). Each dashboard notes its build
  at startup (`instrumentation-node.ts`) and again on the first read if the
  database was not answering then. `since` is when this process started - the
  restart an update is - so a late write still dates the build correctly. A
  restart of the same build keeps the row; a different build replaces it and
  names the one it replaced. Written with a conditional swap, so two containers
  starting together do not overwrite each other. No `.env` change; existing
  installs write the row on the first boot of this build.
- The first build to keep the row cannot name the build before it. It falls back
  to `updates.lastInstalled` when that range ends at the running build, and is
  otherwise said as "previous build not recorded", never guessed.
- Build date: the modification time of `.next/BUILD_ID`, which `next build`
  writes and the image carries (the standalone server runs with that directory as
  its working directory). When the compiled output has no stamp and the running
  build is exactly the published image, the registry's date for that image is
  used instead.
- `lib/update-service.ts`: every `UpdateStatus` served gains an optional
  `running: { since, from, builtAt }`, added as it is served and never kept with
  the cached answer. Optional, so an answer from an older build mid-rollover
  still reads.
- `admin/updates/updates-view.tsx`: new rows "Installed" (relative time, the
  build it replaced) and "Built"; "Published build" now carries its publish date;
  "Last checked" is relative too. Every date is a `<RelativeTime>`, so the full
  date on hover follows the reader's display preferences. The card still paints
  from the kept overview before the request answers.
- `admin/settings/fact-row.tsx`: a value can be an element; plain text keeps its
  hover title.
- `messages/{en-US,es-ES}/admin.json`: `settings.updates.installedAt`,
  `installedFrom`, `installedFromUnknown`, `notRecorded`, `builtAt`,
  `buildPublished`.

## Verified

- `test/updates/running-build.test.ts`: first boot recorded with no previous
  build; a restart keeps the date; a new build names the one it replaced; no
  write without a commit reference; a damaged row is ignored; the previous build
  taken from an earlier recorded install; the published date used only when it
  is this build; the build date read from `.next/BUILD_ID`.
- `test/admin/updates-card-dates.test.tsx`: the card renders each date as a
  relative time with its ISO value and hover title, "from <build>", "previous
  build not recorded", and "not recorded" for an answer without dates.
- Related update suites, the i18n guards and the web typecheck pass.
- Not exercised in a running container (no Docker on the development machine):
  the `.next/BUILD_ID` time inside the published image has not been read on a
  live install. A web build served from Docker's layer cache keeps the time of
  the build that compiled those same sources.

## If it happens again

Collect the `updates.runningBuild` and `updates.lastInstalled` rows from the
settings table, the running commit from the card, and `stat` of
`apps/web/.next/BUILD_ID` inside the dashboard container.
