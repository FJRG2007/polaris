# BUG-0214: A call on a locked Android phone only rang, with no answer screen

- Area: Calls (Android app)
- Status: Fixed, watching
- Reported: 2026-12-01 (owner: with the phone locked an incoming call is broken and only rings; check how WhatsApp, Discord and Telegram do it)

## Seen

With the phone locked, an incoming Polaris call played the ringtone and showed
a notification, but the answer screen never came up over the lock screen.

## Cause

The ring already followed the standard shape: a `CallStyle.forIncomingCall`
notification with Answer and Decline, a full-screen intent to
`IncomingCallActivity` (`setShowWhenLocked`/`setTurnScreenOn`), and
`USE_FULL_SCREEN_INTENT` in the manifest
(`mobile/android/app/src/main/java/app/polaris/mobile/IncomingCall.java:88`).
What was missing is the Android 14 half: for apps targeting API 34 or later
the full-screen permission is no longer granted on install unless the store
accepts the app as a calling or alarm app, and the person can turn it off.
Without it Android drops the full-screen intent silently and the call is a
ringing heads-up notification, which on a locked phone is exactly "it only
rings". The app never called `NotificationManager.canUseFullScreenIntent()`
and never sent anybody to the page that grants it (nothing in
`mobile/android` referred to either before this change).

## Changed

- `IncomingCall.canShowOverLock` asks `canUseFullScreenIntent()` on
  Android 14+. A call that rings without the permission is remembered.
- `HomeActivity.askForLockScreenCalls` (on every return to the app, Android
  14+, only once notifications are allowed, never over another question):
  asks once, and again after a call rang without the permission, with a button
  to `Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT` for this package
  (the app's notification settings when a phone has no such page). New
  strings in `values` and `values-es`.
- Answering from the notification or the answer screen now opens the call in
  the page that is already running instead of reloading it (see BUG-0216), so
  the call is joined as soon as the phone is unlocked.

Not adopted: a self-managed `ConnectionService`. The call's audio is WebRTC
inside the WebView, which Telecom cannot route, and Telegram keeps its own
ConnectionService switched off on every device because vendors implement it
inconsistently. Answering still asks for the phone to be unlocked first,
because the call is the whole app, not a screen of its own.

## Verified

- CI builds, lints and unit-tests the Android app (`.github/workflows/mobile.yml`).

## Not verified

Not run on a real phone or an emulator (no Android toolchain on the
development machine). To check on the phone, Android 14 or later:
1. Settings > Apps > Polaris > "Full-screen notifications" off, open Polaris:
   the question appears; Allow lands on that switch.
2. Lock the phone and call it from another account: the answer screen lights
   the display over the lock screen.
3. Answer: after unlocking, the conversation opens and the call joins.

## Sources

- Android 14 behavior changes, "Secure full-screen Intent notifications":
  https://developer.android.com/about/versions/14/behavior-changes-14
- Full-screen intent limits (AOSP): https://source.android.com/docs/core/permissions/fsi-limits
- Signal: `CallNotificationBuilder.java` (CallStyle.forIncomingCall),
  `Megaphones.java` (asks when `canUseFullScreenIntent()` is false on API 34+),
  `TurnOnNotificationsBottomSheet.kt` (opens
  `ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT`), github.com/signalapp/Signal-Android
- Telegram: `VoIPService.java`, `isDeviceCompatibleWithConnectionServiceAPI()`
  returns false ("some non-Google devices don't implement the ConnectionService
  API correctly"), and the ring uses `setFullScreenIntent`, github.com/DrKLO/Telegram

## If it happens again

Ask for the Android version and whether "Full-screen notifications" is on for
Polaris; a phone maker's own lock (Xiaomi "Show on lock screen", Samsung
"Appear on top") can also block it.
