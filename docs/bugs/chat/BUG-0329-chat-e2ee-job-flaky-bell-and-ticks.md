# BUG-0329: The "chat E2EE / two browsers" CI job failed on most pull requests: the bell's menu "did not open", and a plain message stayed at one tick

- Area: Chat, notifications, CI
- Status: Fixed, watching
- Reported: 2026-12-07, from CI (dashboard-ci, "chat E2EE / two browsers")
- Where: `dashboard/apps/web/src/components/notification-bell.tsx`, `dashboard/apps/web/src/app/api/chat/stream/route.ts`, `dashboard/apps/web/test/e2e/chat-e2ee/device-trust.e2e.ts`

## What happened

Two failures, on different runs, blocked merges:

- `device-trust.e2e.ts`: `Error: the bell's menu did not open` from
  `phoneOnBell`, in any of its three scenarios (jobs 146292885814,
  146296035252).
- `receipts.e2e.ts`: `plain: Kai's ticks while Lea was elsewhere: none -> sent`
  (never `delivered`), and the next scenario timing out because Lea's phone was
  left in the wrong conversation by the first failure (job 146283851967).

## Cause

**The bell's menu had no accessible name on some page loads.** The trace of
the failing computer shows every press of the bell opening the menu
(`data-state="open"` on the trigger) and the menu never matching
`getByRole("menu", { name: "Notifications" })`. Radix names the menu with
`aria-labelledby` = the trigger's id from its own `useId()`. On those loads
the trigger kept the id the server rendered (`radix-_R_3f67viqbulb_`) while
the client computed another (`radix-_R_rphvsmivlb_`): React does not patch an
attribute that differs at hydration, so the menu pointed at an element that
does not exist. A screen reader got a nameless menu the same way. Passing runs
had both ids equal. Pressing the trigger again only closed it, so 30 seconds
of presses never "opened" it. Expanding each row (the previous change to the
test) was not the cause, but it marked every sign-in alert read on the way and
leaned on row positions, so it is gone too.

Where the server and client ids part is near the root of the tree (the last
characters of the two ids, the shallowest part of the path, already differ)
and is not identified here; the bell no longer depends on it.

**A plain message posted between a page load and its live stream subscribing
was never marked delivered.** The second tick of a plain message is said by
the stream when the message reaches an open connection, and by the page load
itself (`deliverEverywhere` in `app-chrome`). The stream only counts messages
posted after it subscribed, and the page load's pass runs before the browser
even opens the stream. In the test, Lea's phone had just loaded the other
conversation when Kai sent: Lea's phone told the server nothing about that
message for the whole 30-second budget (the job's own "What Lea's phone told
the server" list), so Kai's tick stayed at one. A reconnect after the network
drops has the same gap. Not a budget problem: no amount of waiting moves the
tick until something else happens.

## Fix

- The bell's menu is labeled by its own heading (`aria-labelledby` to the
  "Notifications" label inside it, both drawn in the same client render), not
  by the trigger's id.
- Each bell row carries `data-notice-id`. `phoneOnBell` asks the database for
  the one notice whose message names the phone and finds exactly that row by
  it, then opens it and checks the message and the Sessions link - no more
  opening the rows one by one. It still asserts one notice about the phone,
  titled as expected, and `toldOnce` still asserts no "New device added".
- The chat stream catches up deliveries once, right after it subscribes
  (`deliverEverywhere`), so nothing posted before the subscription is left at
  one tick.

Covered by `test/notifications/notice-open-in-place.test.tsx` (the menu keeps
its name with a drifted trigger id) and `test/chat/delivered-stream.test.ts`
(the stream catches up on connect), and by the E2EE job itself.

## If it happens again

Download the job's `chat-e2ee-1` artifact and open `trace-trust-*.zip`: compare
the bell trigger's `id` with the menu's `aria-labelledby`. For ticks, read the
"What Lea's phone told the server" list in the job log.

## Sealed messages (2026-12-26)

`sealed: Kai's ticks while Lea was elsewhere: none -> sent`. Lea's freshly
loaded phone did nothing about the sealed message, and nothing made it look
again: the stream's catch-up covers plain messages only, because a sealed one
needs the device to open it. The next message opened only itself, so the mark
stayed before the missed one. Why that frame was not acted on is not identified;
the test now lists what the phone's stream was handed.

Fix: the unread count also names the sealed messages no device has opened
(`sealedWaiting`), asked when the stream opens and on every recount, and the
asking tab opens them (`openWaiting`).
