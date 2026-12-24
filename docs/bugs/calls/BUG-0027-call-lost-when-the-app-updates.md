---
id: BUG-0027
title: A call is lost when Polaris desktop or the phone app updates, instead of carrying on
status: fixed-watching
area: calls / desktop / mobile
location: dashboard/apps/web/src/app/(app)/chat/call-resume.ts
related:
  - dashboard/apps/web/src/app/(app)/chat/call-session.tsx
  - dashboard/apps/web/src/lib/desktop-bridge.ts
  - dashboard/apps/web/src/lib/hard-navigation-guard.ts
  - clients/desktop/src/shared/relaunch.ts
  - clients/desktop/src/main/relaunch.ts
  - clients/desktop/src/main/updates.ts
  - clients/desktop/src/main/ipc.ts
  - mobile/android/app/src/main/java/app/polaris/mobile/SelfUpdate.java
  - mobile/android/app/src/main/java/app/polaris/mobile/InCall.java
reported: 2026-11-23
fixed: 2026-11-23
fix_commit: "fix(calls): an update of the desktop or phone app keeps you in the call"
---

## What was seen

On a call, Polaris desktop or the phone app updated, and afterwards the person
was no longer in the call. Nothing put them back.

Expected: a restart Polaris itself makes for an update puts the person back in
the same call, camera as it was, without ringing anybody. Somebody who quit
the app is not rejoined: a microphone never opens by itself.

## Cause (confirmed in code)

Walking back into a call after a reload (`call-resume.ts`) keeps its note in
the tab's `sessionStorage`. That survives a reload of the same tab, and nothing
else.

- **Desktop.** Restarting into an update (`autoUpdater.quitAndInstall()` on
  Windows and macOS, `app.relaunch()` + `app.quit()` for the AppImage) and the
  restart offered after a settings change (`app.relaunch()` + `app.exit(0)`)
  start a new process. The page's session storage goes with the old one, so
  the next start had no note and the call was simply gone. `app.exit(0)` does
  not even run `pagehide`, so no note was written at all.
- **Android.** A downloaded update installs itself the moment the person leaves
  the app (`SelfUpdate.installWhenLeaving`, from `onStop`). Installing over the
  app ends its process. Somebody who switched to another app mid-call had the
  update installed under them, and the call in the page ended with the process.
- **Server update** (the dashboard image replaced) was thought not to be
  affected. That was wrong: see "Recurrence 2026-12-24".
- **iPhone** has no self-update (installed from Xcode; App Store or TestFlight
  updates are the system's, not Polaris's). **TV** hosts no calls.

## Fix

- The page, inside the desktop app, hands the app its own call note whenever
  the call or the camera changes, and `null` when the call ends
  (`holdCallForRestart`, bridge `holdCall`). The main process keeps it in
  memory only, per window, and forgets it when the page goes.
- Only a restart the app makes itself writes those notes down, with why
  (`markRelaunch("update" | "relaunch")`, in `settings.json`): the update's
  restart closure (menu, notice, page button, update at start all go through
  it) and the settings restart. Quitting writes nothing. A restart called off
  because a push is running removes what was written.
- The next start reads it once and removes it; each page asks once
  (`relaunched`) and gets its own call back once, only within 90 s of the
  restart, only for the same viewer. The page then enters the call with the
  camera as it was and `placedAt` cleared, so nobody is rung.
- A plain browser tab is unchanged: none of this exists outside the app.
- Version skew: a page that does not know `holdCall` hands nothing, and an app
  without `relaunched` is asked nothing; both behave as before.
- Android: an update waits while a call is on (`InCall.now`, the audio mode a
  call holds), and installs the next time the person leaves without one. The
  launcher-icon switch, which also restarts the app, reuses the same check.

## Verified

- Desktop: `npm run typecheck`, the whole desktop suite
  (`npx vitest run --maxWorkers=2`), with new tests for the mark (once, its
  window, nothing else read as a restart), the main-process held calls, the IPC
  door (only a Polaris page, only a note, forgotten on navigation) and the
  settings file.
- Web: `test/chat/call-resume.test.ts` - rejoin after an update restart with
  the camera kept, no ringing, nothing after the call ended, nothing after a
  quit, nothing for another viewer, nothing past the window, an older app and
  a plain browser tab unchanged.

## Not verified

- No real desktop update was run through end to end (no packaged build or
  release here); the restart paths were read, not exercised.
- The Android change was not compiled: no JDK or Android SDK on this machine.
- That WebView keeps `MODE_IN_COMMUNICATION` for the whole of a background
  call is relied on as the launcher-icon switch already did, not measured.

## Recurrence 2026-12-24

### What was seen

The owner, about 00:05 local: an update took them out of the call they were in,
"again". Not known whether it was a browser tab or Polaris desktop.

Server facts: a dashboard image update through Settings > Update recreated
`polaris-web` at 2026-12-23 23:36:23 UTC. LiveKit (up since 12-16) and Traefik
were not restarted, so the media server never stopped carrying the room.

### Cause (confirmed in code and by test; not confirmed as what happened that night)

A tab still on the old build gets a full page load for any screen it goes to
after the update: Next's `fetchServerResponse` turns an RSC answer from another
build, or no usable answer, into one. `hard-navigation-guard` covered only a
refresh of the screen already open and left other addresses alone.

- New build answering: the call note was written for the old address, the new
  page was a plain navigation to a different one, so `takeCallNote` read it as
  leaving (`lost`). No rejoin, only a notice with a Rejoin button.
- Dashboard not answering yet (the recreate): the full load went to the edge's
  404 or the vacant page, which replaced Polaris and the call with it.

Ruled out by reading: the seat beat failing while the server is away (never
gives up, and ends nothing), the sweep (grace after start), an automatic reload
(a call holds it, including the one that ends an update in Settings).

### Fix

- The call note carries the build of the page that wrote it. A page on another
  build rejoins, whatever address the load landed on (`call-resume.ts`).
- During a call, a request for another screen that gets no usable answer while
  `/api/version` does not answer either is held and asked again, so nothing
  loads over the call until Polaris is back (`hard-navigation-guard.ts`).

- Review follow-ups: a load on a newer build rejoins only within the same
  20 s window as a same-address load, so coming back later does not pull the
  person into a call they left; the `/api/version` probe has a 5 s deadline
  and honors cancellation; a held request is asked once more after the probe
  answers.
- Shipped in #1857 (merged 2026-12-24, dashboard image published the same day).

### Verified

- `test/chat/call-resume.test.ts` and
  `test/chat/call-rides-out-router-refresh.test.ts` (through Next's own
  `fetchServerResponse`); the two new cases fail without the fix.
  `test/lib/keep-call.test.ts` still passes.

### Not verified

- No real update was run during a call, in a browser or the desktop app.
- The rejoin after a full load is a short gap in the call, not none.
- The tab that takes this update is on the build from before the fix, so the
  first update after installing it can still drop a call.
- A tab whose seat is refused (410) while a new server starts would also end
  the call; nothing in code was found that does that to a signed-in person.

## If it happens again

- Browser tab or Polaris desktop, and the desktop version.
- Whether anything was pressed (a link, a channel, a section) around the drop.
- What the screen showed: a notice offering Rejoin, "the call has ended", an
  error or vacant page, or a dashboard with no call and no word.
- From the browser console or network tab if still open: the last
  `/api/chat/meetings/<id>/seat` statuses (410 means the server refused the
  seat), and whether the page was loaded again.
- Server: the `polaris-web` recreate time, and the meeting's `endedAt` and
  each participant's `leftAt` around it (both set means the server closed the
  call; neither means the page lost it).
- Desktop: `settings.json` in the app's data folder right after a restart - a
  `relaunch` key means the app wrote the call down.
- Android: whether the person was on the call with the app in the background
  when the update installed.
