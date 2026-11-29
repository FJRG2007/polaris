# BUG-0121: One product's CI holds back another product's release

- Area: CI (`.github/workflows`)
- Status: Fixed, watching
- Reported: 2026-11-29 (owner)

## Seen

No dashboard update was offered for hours at a time, and the terminal kept not
releasing. "Publish dashboard image" runs on main showed as cancelled or failed
one after another.

## Cause

Measured over main from 2026-11-25 20:32 to 2026-11-29 20:09 UTC (110 publish
runs from pushes):

- 23 published, 37 failed, 48 cancelled, 2 still running.
- Of the cancelled, 41 were waiting runs replaced by a newer push (the queue
  working as designed: the newest commit publishes next) and 7 were running
  publishes stopped by hand with the owner's token. None was cancelled by a
  concurrency group while running.
- Of the 37 failures, 8 were an image that failed to build. The rest were
  suites, and each one also blocked images it does not cover. `tag` was skipped whenever any part of `dashboard-ci` failed, so a red web test also held back the camera relay, vision, face and
  the other sidecars, and a red test in the extension or the Stream Deck plugin
  held back everything. `rust-ci` ran the whole Cargo workspace, so a
  `polaris-stream100` (device plugin) manifest test and its `cargo fmt` diff
  held back the host daemon, the tunnel daemon and, through the tunnel, the
  dashboard (runs 46048139969, 45915529251 and others).
- From a push to its image being published: median 348 minutes, p90 1271, and
  one gap of 21.5 hours between successful publishes.
- The terminal auto-release only tagged the commit main pointed at when the
  terminal run finished; all 25 recent decisions ended with "main moved on",
  so nothing was released. A waiting terminal run replaced by a newer push
  also let a terminal change fall between two runs that each compared only
  with the push before.
- Companion, Stream Deck and device plugins shared one queue between main and
  branch dispatches, so a dispatch on a branch could replace a release waiting
  on main. Mobile and TV had no queue at all, so two main runs could release
  the same version at once.

## Fix

- `dashboard-ci.yml` has three scopes: `checks` and `web` gate the dashboard
  image, `apps` (extension, companion, Stream Deck, site) runs in its own run on
  main and gates no image. Every check still runs.
- `dashboard-publish.yml` calls the two dashboard scopes separately and calls
  `ci.yml` once per daemon, scoped to that daemon's crate. `tag` always runs
  (unless cancelled) and names each image whose own gates passed; `held-back`
  turns the run red when an image built but was not tagged.
- `ci.yml` also runs on main for the whole workspace, in its own run.
- Concurrency groups carry the workflow name and scope, so a called suite and a
  standalone run never queue behind or replace each other.
- `terminal.yml` compares main with its last green run; the auto-release tags
  the commit that passed instead of waiting for main to stop moving.
- Companion, Stream Deck, device plugins, the dashboard cache, mobile, TV and
  desktop: one queue per product and ref, main and tags never cancelled.
