# Analytics listed browsers called `;v=` and "Android WebView"

**Found:** December 2026. **Fixed in:**
`dashboard/packages/core/src/user-agent.ts`,
`dashboard/apps/web/src/lib/analytics-page-request.ts`,
`dashboard/apps/web/src/lib/analytics-ingest.ts`.
**Guarded by:** `dashboard/packages/core/test/user-agent.test.ts`,
`dashboard/apps/web/test/analytics/page-request.test.ts`.

## What was seen

Two rows in Polaris' own browser breakdown: `;v=`, and "Android WebView" from
somebody who only used the Polaris phone app.

## What it actually was

`sec-ch-ua` was split on commas and each part read for its first non-empty quoted
string. An empty brand, or a brand holding a comma, left the text between two
quotes - `;v=` - as the first match.

Android sends a service worker's fetches with the WebView's bare user-agent. A
page load passed on by `sw.js` reached the access log without the app's marker,
and the edge ingest recorded it as another visitor. WebView offers no way to set
that agent, so the ingest puts the marker back when the same address asked the
same host with exactly that agent marked.

## Not repaired

A visit stores the parsed browser, never the user-agent, so rows already written
cannot be re-labeled. They leave with the retention window.
