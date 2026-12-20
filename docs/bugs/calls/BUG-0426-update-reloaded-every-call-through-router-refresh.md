# BUG-0426: An update still took everybody out of a call, through the router's own full page load

- Area: Calls, Updates, Shell
- Status: Fixed, watching
- Reported: 2026-12-19 (owner)
- Where: `dashboard/apps/web/src/lib/hard-navigation-guard.ts`, `dashboard/apps/web/src/components/new-build-banner.tsx`

## Seen

After the fix for BUG-0410, updating Polaris from Settings still took everybody
in an ongoing call out of it, and put them back a few seconds later.

Production logs of one update (new web container up at 22:51:24Z):

- The media server was not restarted. At 22:52:26.6-.8Z all three participants
  left with `CLIENT_REQUEST_LEAVE` within 200 ms of each other, and at 22:52:31.9Z
  all three joined again with new participant ids.
- The edge's access log, for three clients on three different addresses: at
  22:52:26 each one's request for `GET /chat/c/<channel>?_rsc=...` ended, in the
  same second as its meeting stream and its media server websocket; at 22:52:27
  each one loaded `GET /chat/c/<channel>` in full (no `_rsc`), then rejoined
  through call-resume. Seat heartbeats were answered 204 throughout.

So every tab made an RSC request for the screen it was on and, in the same
second, loaded that screen in full: a page load nobody asked `safeToReload`
about, about 62 s after the new container started, in the middle of the window
where both containers answer.

## Cause

Next's App Router loads the page in full whenever an RSC request does not come
back as flight data from its own build. In `fetchServerResponse`
(`next/dist/client/components/router-reducer/fetch-server-response.js`, Next
15.5): a request that throws, an answer that is not `text/x-component` or not
2xx, and an answer whose build id (`b`) differs from the page's all return
`doMpaNavigation`, and the router then does `location.replace` / `assign`. During
an update every `router.refresh()` lands in one of those: the new container
answers with its own build id, or the old one drops the request on its way out.
That full load bypassed every hold added for BUG-0410 (`holdReload` in
`use-sfu-call.ts`, `reloadWhenSafe`, the banner's `inCall`), and unloading the
page left the media room.

What called `router.refresh()` for the three tabs at the same moment is not
visible in the logs. The likeliest is the access stream (`AccessWatcher`): any
write to an access table - an installed app's status, the policy templates the
new container syncs at boot - is published to every tab connected to that
container, and each answers with `router.refresh()` 400 ms later. Other callers
that refresh in place without anybody pressing anything: the chat lists on a
401/403 (`chat-context.tsx`), the locale stream, the time zone reporter. Which
one it was does not change the fix: all of them reach the same router path.

## Changed

- `lib/hard-navigation-guard.ts` wraps `fetch` once (installed by the shell's
  `NewBuildBanner`). While the page is held (`safeToReload()` refuses: a call, a
  recording, unsaved work, media playing), an RSC request for the screen the tab
  is already on (same pathname: a refresh, or a replace that only trims the
  query) that would have become a full page load - it failed, came back as
  something other than flight data, or carries another build id - is answered
  with an empty flight answer from the page's own build. The router keeps the
  screen it has; the call goes on.
- A refused build id is reported to `checkForNewBuild({ failed: true })`, so the
  update card shows at once and the update is taken by the banner once the call
  is over, as BUG-0410 left it.
- Nothing changes when the page is not held (the router's full load is then a
  free reload), for an answer from the page's own build, or for a request for
  another screen (somebody going somewhere; on a replaced build that has to be a
  full load).

## Tests

`test/chat/call-rides-out-router-refresh.test.ts` drives Next's own
`fetchServerResponse` through the guard: held, an answer from the new build, a
dropped request and an edge 502 keep the screen; this build's answer passes
through; not held, or another screen, the router still loads the page in full.
Without the guard the three held cases fail.

## Not covered

- Not exercised against a real rollover (no Docker on the development machine).
- A link or a channel pressed during a call after an update is still a full page
  load (the new build cannot be drawn by the old bundle); call-resume puts the
  caller back as before.
- The exact caller of that night's refresh is inferred, not observed. If it
  happens again, collect the browser console (Next logs "Failed to fetch RSC
  payload ... Falling back to browser navigation" for a dropped request) and the
  access log's requests to `/api/access/stream` around the reload.
