# BUG-0334: The Android app is slow everywhere - startup, scrolling, every tap

- Area: Android app, phone layout of the dashboard
- Status: Partly fixed, watching
- Reported: 2026-12-07 (owner: the UX/UI in the Android app is terrible and the
  performance makes it unusable; not the phone, every other app is fine; iOS not
  used yet)
- Earlier: [BUG-0216](BUG-0216-android-app-slow.md) - notification taps reloaded
  the page and the cookie flush ran on the main thread. Both stay fixed; they were
  not what made the app slow everywhere.

## Seen

Slow everywhere: starting the app, scrolling, taps, on every screen (owner's
answer, 2026-12-07). Whether the same Polaris is just as slow in the phone's own
Chrome: the owner does not remember.

## Cause

Confirmed in the code:

1. **Every touch on every screen waited for the page's main thread.** The shell's
   swipe-back gesture (`dashboard/packages/ui/src/shell/swipe-back.ts:480-481`
   before this change) put `touchmove` and `touchend` listeners on the
   **document** with `{ passive: false }`, for as long as the shell was mounted -
   on every screen, whether it had a back to swipe to or not. Chrome makes
   document-level touch listeners passive by default precisely because a blocking
   one makes the browser wait for the listener before it scrolls; an explicit
   `passive: false` opts back out of that. With a blocking `touchmove` on the
   document the browser cannot start any scroll until the main thread has run the
   listener, and with a blocking `touchend` it cannot turn a lift into a tap
   (click) until the main thread has run that one. On a desktop with a mouse no
   touch event ever fires, which is why it never showed there; on a mid-range
   phone, whose main thread is busy with the page much of the time, every scroll
   start and every tap queued behind whatever the page was doing. This is the one
   cause that matches "slow everywhere, scrolling and taps, only Polaris".
2. **Six hundred scroll callbacks in a conversation.** Every chat message row's
   swipe-to-reply (`dashboard/apps/web/src/app/(app)/chat/swipe-reply.ts:356-358`
   before) added a capturing `scroll` listener on the document plus `blur` and
   `visibilitychange` listeners for as long as it was mounted - three per row, so
   a conversation of 200 messages ran 600 callbacks on every scroll event,
   including the scroll of the message list itself.
3. **Decorations repainting forever.** Profile decorations loop without end
   (`dashboard/apps/web/src/app/globals.css`: `.profile-spin`, `.profile-twinkle`,
   `.profile-pulse`, `.profile-sheen`, `.profile-name-flow`, `.item-glint`). A
   turning ring is a transform on an SVG group, which Chromium paints again every
   frame instead of compositing, and a flowing name animates `background-position`,
   a repaint of the text every frame. A list draws one per face and name on
   screen (`components/avatar-decoration.tsx`, `lib/profile-style-css.ts`), so a
   member list or conversation sitting still kept the main thread painting - the
   same thread the touches in (1) were waiting on. Chrome's guidance: animations
   that need Paint "can appear janky on low-end phones or when performance-heavy
   tasks are running on the main thread".
4. **A blur behind every dialog.** The shared dialog overlay is a full-screen
   `backdrop-blur-[2px]` (`dashboard/packages/ui/src/components/dialog-surface.ts:10`),
   and on a phone sheets and dialogs are how most things open. A backdrop filter
   is a full-screen filter pass for every frame the overlay animates or anything
   moves under it.

Measured, not changed here:

5. **The shell's JavaScript.** The last production build on the development
   machine (2026-09-25, older than main) loads 1,401 KB of minified JavaScript for
   `/(app)/layout` alone (22 files) and 1,564 KB for the layouts plus Home and
   Chat. The shell mounts the whole desktop frame on a phone: the Polar panel
   (`components/polar/polar-panel.tsx`, 4,231 lines, statically imported by
   `components/app-chrome.tsx:65`), the command palette and guided tours, whose
   code is parsed at every cold start even though they are closed. That is a
   startup cost on a phone (parse and compile, then the code cache), not a cost on
   every tap. Splitting the Polar panel so its chat loads on first open is the
   next step; it touches 15 importers and was not done blind in this change.
6. **Live connections.** Every page holds four server-sent event streams
   (`/api/access/stream`, `/api/chat/stream`, `/api/mail/stream`, the
   notification stream - `lib/shared-stream.ts` and its subscribers). Over HTTP/2
   (a domain with a certificate, the normal case) that costs nothing extra. Over
   plain HTTP/1.1 - an address reached without TLS - the browser allows six
   connections per host, so four held streams leave two for every page load,
   fetch and server action, which reads as "an impressive delay on everything".
   Whether the owner's phone reaches Polaris that way was not checked.

Checked and not the cause:

- The native shell (`mobile/android/app/src/main/java/app/polaris/mobile/`):
  hardware acceleration is on (the default; nothing sets a software layer
  anywhere), the theme is not translucent, nothing is drawn over the WebView
  but a 3dp progress bar that is `gone` once a page finishes, and the cookie
  flush, session proof, update check and domain offer already run off the main
  thread. The bridge methods the page calls (`PageBridge`) are cheap, and the
  only `evaluateJavascript` calls are one-off events (resume, VPN, back), not
  per frame. `NoticeService` reads its stream on its own thread. Nothing native
  was changed, so the Android app's version is not bumped: the fixes are in the
  page, and every installed app gets them with the next Polaris update.
- Timers in the always-mounted shell are all minutes apart or run only while
  something is happening (a ring, a transfer, an invite).
- The viewport is `width=device-width` (no tap delay), as BUG-0216 found.
- iOS (`mobile/ios/Polaris/WebViewController.swift`): the same page with the
  same listeners. WebKit also has to wait on blocking touch handlers, so the
  same fix applies there through the page; the app sends
  `PolarisMobile/<version> (iOS)`, so the phone-app mark covers it too. No
  native iOS change.

## Changed

- `packages/ui/src/shell/swipe-back.ts`: the blocking `touchmove`/`touchend`
  listeners are on the document only while the screen has a back to swipe to (a
  drill-down screen with its back arrow, or an open dialog or sheet) - the same
  test the page already used to tell the phone app it has a back. Everywhere
  else the browser scrolls and taps without asking the page. The availability
  is taken at once when the shell mounts, then on every change as before.
- `app/(app)/chat/swipe-reply.ts`: a row's page-wide listeners (`scroll`,
  `blur`, `visibilitychange`) exist only while a finger is on that row.
- `lib/phone-app-mark.ts` + `app/layout.tsx`: an inline script in the head marks
  `<html data-phone-app>` when the User-Agent is one of Polaris's phone apps.
  Browsers, desktop and phone alike, are never marked.
- `app/globals.css`: inside the phone apps the looping decorations hold still
  (the sheen is not drawn) and the dialog overlay only darkens, without its
  full-screen blur. The small blurred pills and covers keep their blur, because
  text sits on them over photos and video and the blur is part of its contrast;
  the overlay carries no text and darkens the same in every theme. The
  decorations also hold still for anybody whose system asks for reduced motion.
  Nothing changes color, so every theme, contrast and text size reads as before.

## Verified

- `packages/ui/test/swipe-back.test.tsx`: no blocking touch listener on a screen
  with no back, both on a drill-down screen, both removed again after leaving
  it; every earlier gesture test passes unchanged.
- `apps/web/test/chat/swipe-reply.test.tsx`: no page-wide scroll listener while
  idle, one while a finger is down, removed on lift; the earlier swipe tests and
  `message-list-render-count` pass.
- `apps/web/test/mobile/phone-app-mark.test.ts`: the Android and iOS agents are
  marked, Chrome on the same phone and desktop Chrome are not; the inline script
  sets the attribute; every looping `profile-*` decoration in `globals.css` is
  held still under the mark (a new one added without it fails the test); the
  overlay rule matches the class the shared dialog overlay still uses.
- Typecheck of `packages/ui` and `apps/web`.

## Not verified

No phone was used: there is no device and no Android toolchain on the
development machine. Nothing here was measured on a phone - not the scroll and
tap latency before or after, not the paint cost of the decorations, not the
startup time. The causes above are read from the code and from Chrome's
documented behaviour, not from a trace. The connection count (6) was not
checked against the owner's address.

To confirm on the phone:

1. Build the app with WebView debugging on. A release build cannot be
   inspected: the app never calls `WebView.setWebContentsDebuggingEnabled`, and
   Chrome's WebView debugging page says debugging "must be enabled from within
   your application". A debug build (`./gradlew assembleDebug` in
   `mobile/android`) is debuggable; add
   `WebView.setWebContentsDebuggingEnabled(true)` in `HomeActivity.onCreate` if it
   is not inspectable.
2. Phone on USB with USB debugging on, the app open on Polaris; on a computer
   open `chrome://inspect/#devices` and click `inspect` under the app's WebView.
3. Performance panel, record, then in the app: scroll Home, open a conversation
   and scroll it, tap a few items. Stop.
4. Before this change the trace shows `touchmove`/`touchend` event handlers on the
   main thread at the start of each scroll and before each click, and a steady
   column of Paint for the decorations while nothing moves. After it, on Home
   there is no touch handler before a scroll or a click, and nothing paints while
   the screen sits still.
5. Also in that inspector: Network, with the `Protocol` column - `h2` means
   cause 6 does not apply; `http/1.1` means four of six connections are held.
6. Same check in the phone's Chrome on the same address: if Chrome was as slow
   before, the cause was the page, which this change addresses for both.

## Sources

- Chrome, "Making touch scrolling fast by default" (document-level touch
  listeners passive by default; the browser must wait for a blocking listener;
  `{passive: false}` is the "discouraged" opt-out):
  https://developer.chrome.com/blog/scrolling-intervention
- Chrome, "Avoid non-composited animations" (animations that need Style, Layout
  or Paint "can appear janky on low-end phones"):
  https://developer.chrome.com/docs/lighthouse/performance/non-composited-animations
- Chrome, "Remote debug WebViews" (debugging must be enabled by the app,
  `setWebContentsDebuggingEnabled`): https://developer.chrome.com/docs/devtools/remote-debugging/webviews

## If it happens again

Ask whether it is a screen with a back arrow (a conversation, a task, a folder):
those still hold a blocking touch listener, because the swipe back needs to claim
its moves. If those are the slow ones, the next step is making the gesture work
from passive listeners plus `touch-action`. If startup is what is slow, split the
shell's closed panels out of the first load (cause 5).
