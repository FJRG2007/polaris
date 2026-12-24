# BUG-0238: Opening a conversation loaded the call screen and the password lock up front

- Area: Chat, performance (Android app)
- Status: Fixed, watching
- Reported: 2026-12-01 (owner: the Android app is slow in general, chat especially)
- Location: dashboard/apps/web/src/app/(app)/chat/channel-view.tsx,
  dashboard/apps/web/src/lib/chat/e2ee/account-key-client.ts

## Seen

CI's route table (`next build`) gave `/chat/c/[channelId]` 1.65 MB of first-load
JavaScript against 332 kB for `/chat`: a phone downloaded, parsed and compiled
about 1.3 MB more before the first message of a conversation was drawn.

## Cause (measured)

A static estimate of the client graph (esbuild, split at dynamic imports, gzip;
`scratchpad/client-graph.mjs` in the session that found it) of `channel-view.tsx`
against `chat-shell.tsx` named two pieces nothing on first paint uses:

- `@serenity-kit/opaque`, ~411 KiB minified, through
  `lib/chat/e2ee/account-key-client.ts`, which imported
  `@polaris/chat-crypto/password-lock` statically for the two functions that
  open or seal the account key with a password.
- `CallRoom` (`call-room.tsx` and what only it imports: soundboard, annotation,
  call menus, activity panel), imported statically by `channel-view.tsx` and
  drawn only while this browser is in a call. The call session itself
  (`CallProvider`, LiveKit) is the app shell's and unaffected.

## Changed

- `account-key-client.ts` loads the password lock on first use
  (`openPasswordLock()`); only its types stay static.
- `channel-view.tsx` loads `CallRoom` through `next/dynamic`, and fetches it once
  the conversation is drawn and the page is idle (`usePreloadCallRoom`, a
  1.5 s timer where `requestIdleCallback` does not exist), wherever calls are
  allowed and on. Joining does not wait for it: by the time somebody presses
  Join the chunk is normally in the cache, and joining also waits on the media
  server's round trip.

- `sign-in-client.ts` fetches the password lock as a password sign-in starts
  (`preloadPasswordLock()`). Loaded on first use alone, it was fetched only once
  the session existed, by the background work that opens the account key from
  the password envelope - on a page already moving to the dashboard. That
  navigation cut the work off: a new device signed in and never received the
  key, and every sealed message there waited forever (the "late device" cases
  of `sealed-chat.e2e.ts` 7a and 7b, run 46842768868). Fetched while the
  password is stretched, it is in hand before the key needs it, as it was when
  it was static.

## Measured

Static estimate of the conversation screen's own graph, gzip: 1409 KiB before,
1226 KiB after (4382 to 3857 KiB minified). The estimate overcounts against
Next's route table (it does not model the shared framework chunks), so the CI
route table is the number to compare. First Load JS of `/chat/c/[channelId]`
in CI's `next build`: 1.66 MB on main at cb74e94f06 (run 46838023058), 1.47 MB
on this branch at 186149e452 (run 46842768868).

## Not verified

On a real phone; the call screen appearing without delay after Join on a slow
network.
