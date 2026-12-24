# Polaris never measured itself, and heatmaps stayed empty while switched on

**Found:** December 2026. **Fixed in:**
`dashboard/apps/web/src/lib/analytics-own-tracker.ts`,
`dashboard/apps/web/src/components/analytics/own-tracker.tsx`,
`dashboard/apps/web/src/app/(app)/analytics/recording-actions.ts`,
`dashboard/apps/web/src/app/(app)/analytics/turn-on-recording.tsx`.
**Guarded by:** `dashboard/apps/web/test/analytics/own-tracker.test.ts`,
`dashboard/apps/web/test/analytics/own-routes.test.ts`,
`dashboard/apps/web/test/analytics/turn-on-recording-action.test.ts`.

## What was seen

Analytics for Polaris itself showed "No heatmap data yet" with heatmaps switched
on, and Realtime showed 0 online while the owner was using Polaris.

## What it actually was

Three things stacked. No layout loaded the dashboard's own `/analytics.js`, so the
Polaris project only ever saw what the edge log could infer. The site's "accept
beats" switch was off, and while it is off `GET /api/analytics/collect` answers an
empty object (so the heatmap script is never loaded) and the heatmap endpoint
answers 204 without storing - while the screen happily showed heatmaps as on. And
"online" counts visits seen in the last five minutes, but the script only spoke on
arrival and on leaving, so a tab being read quietly dropped out after five.

## The fix

The signed-in layout loads the tracker for the Polaris project, with the key read
from (and the record created in) the database, on by default and managed in
Analytics like any project. Switching heatmaps or replay on now also starts
collecting, and a screen whose feature is on while collecting is off says so with
the button that fixes it. The script sends a quiet ping a minute while a tab is
visible. The sensitive screens (Vault, chat, mail, Polar, the account, sign-in) are
never collected for heatmaps or replay, by the script and again by the server.
