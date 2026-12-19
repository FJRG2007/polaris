# BUG-0207: Chat slow on iOS, the back arrow slow, and a bounce back to Chat

- Area: Chat, navigation
- Status: Partly fixed (back arrow and opening a conversation); the bounce not reproduced
- Reported: 2026-12-01 (owner, iOS)

## Seen

After a reload, going to another app (Apps, for example) sent the owner back to
Chat, which lagged a lot. In a conversation, the back arrow to the DM list was
very slow.

## Causes

1. **Back arrow and opening a conversation (confirmed from the route tree).** The
   arrow is a `<Link href="/chat">`; every Chat page is `force-dynamic` and Chat
   had no `loading.tsx` of its own, so Next kept the old screen and the old
   address until the server's answer for the next page arrived. The list is
   drawn by the layout (`ChatShell`) and only needs the address to change, but
   it waited for a full round trip, with nothing on screen saying the tap was
   taken.
2. **Bounce back to Chat: not reproduced, cause not confirmed.** Chat is the
   owner's start app, so anything that lands on `/` lands on Chat. Checked: the
   edge log (2026-11-30 23:03 to 2026-12-01 13:47 UTC) holds no login bounce or
   redirect chain in that window; Chat's `router.replace` calls only run while a
   conversation is mounted; the service worker never redirects a navigation.
   Candidates left: a failed session read (`getSession` turns any error into
   "signed out", then `/oauth/login`, then `/`, then Chat); the phone tab bar
   reordering itself once app usage is read after the first paint, so a tap
   lands on another tab; the left-edge swipe being both Safari's history back and
   the page's own swipe-back.
3. General Chat slowness on iOS was not profiled.

## Changed

- `dashboard/apps/web/src/app/(app)/chat/loading.tsx` (new): Chat's own loading
  boundary. The navigation commits at once, the shell swaps the list and the
  conversation immediately, and the pane shows the conversation skeleton (an
  empty busy pane for other Chat screens).
- Test: `dashboard/apps/web/test/chat/chat-loading.test.tsx`.

## Verified

Unit test only. Not measured on a phone (no device, no local dev server), so no
before/after timing is claimed.

## If it returns

For the bounce: the time, the address tapped and the one landed on, and the
server log lines around it (`/oauth/login`, `/`). For the lag: a Safari Web
Inspector timeline of Chat, or the time from tap to the list appearing.
