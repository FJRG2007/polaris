# BUG-0216: The Android app felt unusable, with a long delay on everything

- Area: Android app
- Status: Partly fixed, watching
- Reported: 2026-12-01 (owner: on Android the app is unusable, everything takes long, an impressive delay)
- Recurred: 2026-12-07 as [BUG-0334](BUG-0334-android-app-slow-everywhere.md), which found the cause of the
  lag on every scroll and tap

## Seen

The Android app answered slowly everywhere: opening a notification, answering a
call, moving around.

## Cause

Confirmed in the code:

1. Every page opened from outside the page restarted the whole site. A tapped
   notification, an answered call or a link reaches the running app through
   `HomeActivity.onNewIntent`, which did `web.loadUrl(...)`
   (`mobile/android/app/src/main/java/app/polaris/mobile/HomeActivity.java:598`).
   That throws the running page away: every script parsed and run again, the
   session and every screen's data fetched again, and any call on the page
   dropped. On a phone that is seconds each time, and notifications are how
   the app is opened most of the time. The desktop app already opens such
   paths through the page's router (`onNavigate` in `call-holder.tsx`); the
   phone app had no such hook.
2. `onPageFinished` flushed the cookie jar on the main thread
   (`HomeActivity.java:232`). `CookieManager.flush()` blocks its caller on
   disk I/O, holding the first frames after each load.
3. App parts that fail to load on a phone link until a reload (BUG-0206) are
   handled by PR #1250 (retrying loader), not repeated here.

Checked and not the cause: the WebView is hardware accelerated (the default,
not turned off), the static build is cached by the service worker
(`public/sw.js`), the viewport is `width=device-width` (no tap delay), the
release build is minified and not debuggable, and the native bridge methods
the page calls are cheap.

## Changed

- `lib/mobile-bridge.ts` `onPhoneNavigate`: inside the phone app the page sets
  `window.__polarisMobileNavigate(path)`, which hands a same-origin path to the
  page's router (`navigateInApp`); mounted in `components/call-holder.tsx`
  beside the desktop's hook.
- `HomeActivity.open`: a page opened while the app is up goes through that hook,
  and is loaded as before only when the page has none (an older Polaris, a page
  still loading).
- `channel-view.tsx`: the call-answer mark (`?answer=1`) is acted on again on
  the same screen, which the in-place navigation makes possible.
- The cookie flush runs on a background thread.

## Verified

- `dashboard/apps/web/test/mobile/phone-navigate.test.ts` (paths only, absent in
  a browser, a newer hook survives an older release). Android build, lint and
  unit tests run in CI.

## Not verified

No profile was taken on a phone: there is no device or Android toolchain on the
development machine. Whatever else makes the page itself slow on a phone (the
page's own work, the network to the instance) is not measured here. To check on
the phone: with the app open, tap a message notification - the conversation
appears without the page reloading (no progress bar at the top); answer a call
from the notification while the app runs - it joins without a reload.
If it is still slow, the next step is a trace: Chrome's `chrome://inspect` on a
computer with the phone plugged in, which needs a build with WebView debugging.

## Sources

- Android, WebView `CookieManager.flush()` ("This call will block the caller
  until it is done and may perform I/O"):
  https://developer.android.com/reference/android/webkit/CookieManager#flush()
- Android, `WebView.evaluateJavascript`:
  https://developer.android.com/reference/android/webkit/WebView#evaluateJavascript(java.lang.String,%20android.webkit.ValueCallback%3Cjava.lang.String%3E)

## If it happens again

Ask which screen and whether it is slow only after tapping a notification or
everywhere, and whether the same Polaris is fast in the phone's browser: the
same in both points at the page or the network, the app alone at the WebView.
