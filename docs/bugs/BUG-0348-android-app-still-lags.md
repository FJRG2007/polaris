# BUG-0348: The Android app still lags - late taps, a chat that freezes, maps that stutter

- Area: Android app, phone layout of the dashboard
- Status: Partly fixed, measuring
- Reported: 2026-12-08 (after [BUG-0334](BUG-0334-android-app-slow-everywhere.md)
  shipped: taps still answer late, a conversation freezes and is slow to open,
  moving a map lags)
- Earlier: [BUG-0334](BUG-0334-android-app-slow-everywhere.md) - touch handlers,
  per-row scroll callbacks, looping decorations, the dialog blur and the shell's
  JavaScript. Those stay fixed; this is what was left.

## Seen

Taps that land a beat late, a conversation that stops responding while somebody
else in it is typing and opens slowly, and a map that drags behind the finger.
Nobody can attach the phone to a computer, so there were no numbers to go on.

## Cause

Confirmed by reading the code paths below; none of it has been profiled on a
device yet (see Not verified).

1. **Somebody typing redrew the whole conversation every 2.5 seconds.** The
   composer announces typing every `TYPING_EVERY_MS` (2500 ms,
   `dashboard/apps/web/src/app/(app)/chat/composer.tsx:121`, sent from `:1382`).
   Every typing frame that reached `ChannelView` built a new `typists` array
   (`channel-view.tsx`, the `frame.kind === "typing"` branch) just to move the
   person's timestamp, so the whole screen - message list, composer, side panels -
   re-rendered for as long as anyone in the channel kept typing. On a phone that
   is a long task every 2.5 s per typist, which is the freeze and the late taps
   in a busy chat.
2. **Dragging a map re-rendered it on every pointer move.** `tile-map.tsx` called
   `setPan` from `onPointerMove` (old line 184), so each move event recomputed
   every tile and marker in React - dozens of times a second while a finger was
   down.
3. **The WebView renderer had default priority and painted only what was on
   screen.** `HomeActivity.configure()`
   (`mobile/android/app/src/main/java/app/polaris/mobile/HomeActivity.java`) set
   neither a renderer priority nor offscreen pre-raster, so content scrolled into
   view had to be rastered on arrival. Cache mode and layer type are not set
   anywhere either; their defaults (`LOAD_DEFAULT`, hardware) are the right ones
   and were left alone.

Checked and not a cause:

- **Timers and frame loops.** Every `setInterval` and `requestAnimationFrame` in
  the shell and chat stops when its screen or condition ends; none runs idle.
- **`animate-ping` on the map's live marker.** It animates `transform` and
  `opacity` only, which the compositor runs off the main thread. Kept.
- **The Polar panel.** BUG-0334 cause 5 named a static import in
  `app-chrome.tsx:65`. That is stale: `components/polar/polar-state.tsx:42-78`
  loads `polar-panel` with `dynamic()` only when the panel opens (commit
  `5ccbd1d54d3`), and `app-chrome.tsx` imports only `PolarAside`, `PolarToggle`
  and `PolarProvider` from `polar-state`. Nothing to change.
- **Server-sent streams (BUG-0334 cause 6).** The four streams in
  `lib/shared-stream.ts` each hold one of a WebView's six HTTP/1.1 connections
  when the edge does not speak HTTP/2. Merging them into one stream is a server
  and client protocol change that every open tab and client version would have
  to follow; it is not done here. The new report records the protocol and the
  open streams, so the next report says whether this is happening at all.

## Changed

- **Typing.** `withTypist()` and `liveTypists()`
  (`dashboard/apps/web/src/app/(app)/chat/typing-everywhere.ts`) return the same
  array while the set of typists is unchanged and keep the per-person time in a
  ref (`typedAt` in `channel-view.tsx`), so a repeat frame causes no render; the
  list changes only when somebody starts, stops or expires.
- **Map drag.** `tile-map.tsx` moves a layer with a `translate3d` transform from
  one `requestAnimationFrame` per frame, and hands the drag to React (`setPan`)
  only past half a tile, on release, or before a zoom.
- **Native.** In `HomeActivity.configure()`:
  `setRendererPriorityPolicy(RENDERER_PRIORITY_IMPORTANT, true)` (API 26; the
  renderer keeps priority while the app is visible and steps down in the
  background), `setOffscreenPreRaster(true)` (API 23), and
  `setWebContentsDebuggingEnabled(true)` behind `BuildConfig.DEBUG` only, so a
  release build can never be inspected. Version 0.1.22 (versionCode 23), with
  en-US and es-ES changelogs.
- **Measurement.** `dashboard/apps/web/src/lib/phone-perf.ts`, active only under
  `<html data-phone-app>`, keeps a ring of the last 200 entries: long tasks, long
  animation frames with the script to blame, inputs slower than 100 ms (INP),
  frames dropped while a finger is down or the page scrolls (a frame loop that
  runs only during the gesture), requests slower than 1 s with their protocol,
  and the server-sent streams open right now with the document's protocol.
  Queries and origins are dropped; only paths are kept. Nothing leaves the phone
  until the person sends it.

## How to read a report

1. In the Android app: Settings -> App -> General -> Performance report -> Send
   report, after using the slow screen for a minute.
2. An administrator opens Telemetry, Polaris' own project, and finds the
   `PhoneAppPerformance` event: one summary line per kind (count, worst ms,
   frames dropped), each record as a breadcrumb, and the protocol as a tag.
3. Up to five reports per person every ten minutes
   (`dashboard/apps/web/src/app/api/mobile/perf-report/route.ts`); the body is
   validated against `phonePerfReportSchema` (`lib/phone-perf-report.ts`).

For a full trace, a debug build can now be inspected from `chrome://inspect` on
a computer with the phone on USB; release builds cannot.

## Verified

- `vitest --maxWorkers=1` on `test/chat/typing-everywhere.test.ts` and
  `test/lib/phone-perf.test.ts`: 17/17 pass (same array on a repeat frame, a new
  one on a new typist or an expiry; ring size, dropped-frame maths, path
  stripping, the report schema).
- `tsc --noEmit` for `apps/web`: clean.

## Not verified

- Not run on any phone. There is no Android device and no Android toolchain on
  the development machine, so the native changes have not been compiled; CI's
  mobile build is the first compile.
- Docker is not available on the development machine; the report route has not
  been exercised against a running Polaris, and no report has reached Telemetry
  yet.
- How much each fix helps is unmeasured until reports arrive from the app.

## If it happens again

Ask for a report from General settings first and read it in Telemetry before
changing anything: `task`/`frame` entries name the script, `input` entries the
event, `gesture` entries the screen and the frames lost, and `streams` with
`http/1.1` points back at BUG-0334 cause 6.
