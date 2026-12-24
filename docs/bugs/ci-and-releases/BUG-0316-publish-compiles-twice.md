# BUG-0316: Every dashboard publish compiles the dashboard twice, and checks the Minecraft worlds for nothing

- Area: CI
- Status: Fixed
- Reported: 2026-12-06, by the owner reading a publish of an install-only change
- Where: `.github/workflows/dashboard-publish.yml`, `dashboard/docker/Dockerfile`, `dashboard/services/agent-session/Dockerfile`, `dashboard/apps/web/src/lib/agents/session-runtime.ts`

## What happened

The `web` job of "Publish dashboard image" took about 50 minutes, and half of
it was "Export the app bundles": 23 minutes in run 47648395021, 26 in run
47642166159. That step is meant to only write out a stage the image build has
just made. It passed every build argument of the image except
`POLARIS_CORE_RS_REQUIRED=1`, which the `builder` stage declares, so BuildKit
saw a different `builder`, missed every layer of it, and ran the whole
`npm run build` again. It had been like that since 2026-11-23, when the image
build gained the argument (56e4138bfc) and the export did not.

The same job also ran "Publish the Minecraft worlds" on every dashboard
publish, whatever changed. It only checked that each world was already in the
registry (seconds), but it is work for the optional Game servers app done on
pushes that never touched a world - the owner saw it on a change to the
installer.

The build log also printed Next.js's telemetry notice: nothing in the image
build, the runtime or the agent session turned any tool's telemetry off.

## Fix

- "Export the app bundles" passes `POLARIS_CORE_RS_REQUIRED=1` like the image
  build, so it reuses the image's `builder` layers instead of compiling again.
- The `changes` job has a `worlds` output, true only when something under
  `dashboard/resources/minecraft-worlds/` (or the workflow) changed;
  "Publish the Minecraft worlds" runs only then.
- `DO_NOT_TRACK`, `DISABLE_ERROR_REPORTING`, `DISABLE_TELEMETRY`,
  `NEXT_TELEMETRY_DISABLED`, `VERCEL_TELEMETRY_DISABLED`,
  `ASTRO_TELEMETRY_DISABLED`, `WRANGLER_SEND_METRICS=false` and
  `GH_TELEMETRY=false` are set in the dashboard image's build and runtime
  stages, in the agent session image, in every agent session's environment
  (also on enrolled servers, where no Polaris image runs) and in the publish
  workflow.

## Verify

The first publish after the fix: the `web` job's "Export the app bundles"
finishes in a minute or two, "Publish the Minecraft worlds" is skipped, and the
build log has no "Next.js now collects completely anonymous telemetry" line.
