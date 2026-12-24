# BUG-0269: CI jobs ran for changes they do not check, and held runners from the ones that mattered

- Area: CI
- Status: Fixed, watching
- Reported: 2026-12-03 (main push 43c6873fc7, PR #1312: a soundboard fix)

## Seen

A merge that changed only the chat soundboard started "Polar Code end to end /
one Code session" (a 90-minute job), "Dashboard cache / warm the build caches"
and the whole rust-core matrix, none of which checks anything that merge
touched. With about seven or eight jobs running at once on the free runners,
every one of them pushed publishes and pull request checks further back. From
2026-11-29 to 12-03 rust-core ran 48 times on main pushes (about 39 hours of
wall-clock across its jobs' runs) and the cache warm-up 50 times since 11-24.

## Cause

Two classes, found across the workflows:

1. A job that runs unconditionally on a push to main. `polar-code-e2e.yml`'s
   `changes` job matched its paths only for pull requests and answered "run" for
   every other event, so every main push ran a session.
2. A lockfile treated as a dependency change. `dashboard/package-lock.json`
   records every workspace's own `version`, and the extension's version rule
   bumps it on nearly every pull request; `Cargo.lock` does the same for every
   crate, and device plugin and tunnel bumps move it often. Path filters and
   `changes` jobs that named either lockfile (rust-core, the cache warm-up, the
   publish's web, edge guard and vision images, ci.yml's daemons on main) ran
   for version bumps that install or build nothing new.

## Changed

- `.github/scripts/npm-lock-reaches.mjs` (new, tested by
  `npm-lock-reaches.test.mjs`): says whether a package-lock.json change between
  two commits changes the installed packages, or what named workspaces install,
  ignoring workspace versions. The npm counterpart of `lock-reaches.py`.
- `polar-code-e2e.yml`: a push runs the session only when its paths changed
  since the last green run on that branch; by hand it always runs.
- `dashboard-cache.yml`: a push warms only when the installed packages, the
  patches or the workflow changed; the daily run and a dispatch always warm.
- `rust-core.yml`: either lockfile counts only when it changes what the core
  crates reach (`lock-reaches.py`) or what the core-rs install reaches.
- `dashboard-publish.yml`: the web, edge guard and vision images count the
  lockfile only when the installed packages changed. `WEB_IMAGE_PATHS` in
  `update-service.ts` drops the lockfile to match, so the update card does not
  promise a build that never comes.
- `ci.yml`: on main, the daemons are checked for a Cargo.lock change only when
  it changes what each daemon reaches.

## Verified

- `node --test .github/scripts/npm-lock-reaches.test.mjs`: version-only change
  answers false, an added or moved dependency true, an unreadable lock true.
- The filters replayed against real main merges (table in the pull request).

## If it happens again

List the jobs that ran on the push, and for each one the paths its `changes`
job or trigger matched (`git diff --name-only <base> <sha>`). A lockfile in that
list is the first suspect: compare it with the scripts above before widening a
filter.
