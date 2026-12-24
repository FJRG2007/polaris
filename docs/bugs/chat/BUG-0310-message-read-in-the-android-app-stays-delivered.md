# BUG-0310 - A message read in the Android app stays "Delivered" on the sender's open page

- Reported: 2026-12-04 (owner: a message read in the Android app stayed at one tick on the sender's web page, never delivered and never read, until it was reloaded)
- Area: Chat - read receipts
- Status: Fixed, watching (the e2e case runs a Pixel 7 page with `hasFocus()` forced false; not exercised on a real Android device)

## What was seen

Lea reads a message in the Android app, which is a WebView of the web app. Kai, who
sent it, has the conversation open in a browser and never reloads: his tick never
reached "Read", in a sealed conversation and in a plain one alike.

## Cause

`test/e2e/chat-e2ee/receipts.e2e.ts` reproduced it (run 47445656847, job
145461188270): "the app opens it from cold, with no window focus" ended at
`sent -> delivered` in both the plain and the sealed conversation. What Lea's phone
told the server shows why: on opening the plain conversation it marked read up to
the message it already held from before (`01a243a2-6d9d`, sent 00:37:28), not the
message the test had just sent (`01a243a3-7008`, sent 00:38:34) and that was on her
screen. Nothing was marked after that.

1. `useAttention` (`components/use-attention.ts`) counts a tab as read only while it
   is visible and `document.hasFocus()` is true. The Android WebView reports no focus
   while somebody reads it, so every message landing in an open conversation there
   stayed unread, the presence report said nobody was looking, games paused and a
   view-once file stayed hidden.
2. Opening a conversation is exempt from that check, but the exemption was spent on
   the first mark, and the first mark is made on this device's copy of the
   conversation (`chatCache.cachedMessagesNow`). The server's window lands a moment
   later with the newer messages, and those had to prove attention: on the phone,
   never.
3. A sealed row opens in `useOpenedSealed`, inside the list. A read held back at a
   row still opening (`sealedUnreadHere`) waited for the next message or scroll,
   because a row's words landing changes nothing the conversation holds.

The first two cases of each conversation in that run failed in the test itself: on a
phone the conversation list is not shown beside a conversation, so `switchChat`
could not click it.

## Fix

1. On a phone or tablet (`isHandheld`), being shown is enough: `attending()` takes a
   `handheld` flag, and `attendingNow()` is the one place every caller asks (read
   marking, the presence report, desktop notices, the browser's attention report,
   game away, the view-once viewer, the passkey prompt).
2. The opening stays exempt until the server's own window has been marked through
   (`passOnOpening` in `channel-view.tsx`), and starts again on a new conversation;
   marking a message unread ends it.
3. `onSealedOpened` (`lib/chat/e2ee/sealed-chat.ts`) tells the conversation when
   sealed rows open on this page for the first time, late ones included, and the read
   they held back goes out then.
4. `switchChat` goes back to the list first when the list is not shown, as a person
   does on a phone.
