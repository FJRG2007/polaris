# BUG-0314: "Waiting for this message" rows and the waiting notice stay on a new device

- Area: Chat (end-to-end encryption)
- Status: Fixed, waiting for the owner's check after Update
- Reported: 2026-12-06, by the owner on the Android app
- Where: `dashboard/apps/web/src/lib/chat/e2ee/sealed-chat.ts`, `dashboard/apps/web/src/app/(app)/chat/opened-sealed.ts`

## What happened

After the update with #1373 and #1377, a phone signed in with no chat key
opened most of a conversation's earlier messages, but some rows stayed on
"Waiting for this message" and the bar asking to open Polaris on another device
(`chatKeyNotice.waitingBody`) did not go away.

## Causes found in the code

1. **A stuck row was asked for once.** A waiting row asks the account's devices
   for its epoch's key when it is first read, and once more when it turns stuck
   after `STUCK_AFTER_MS`. After that nothing asked again on that page. Only a
   device with the conversation's live stream open answers that ask, so a
   holder that came back after that minute never heard of the row, and the row
   waited for good.
2. **Old versions stayed waiting.** Waiting rows are kept by version
   (`id@editedAt`). A row edited while it waited opened, or kept waiting, under
   its new version. The old entry stayed, and so did one for a row deleted while
   it waited. Either one keeps `sealedWaitingIn` true, and with it the notice,
   for the rest of the page with nothing on screen waiting.

## Fix

- Rows that stay stuck are asked for again every `STUCK_AFTER_MS` while the
  page is open. The server is still told only once per conversation and page.
- Opening or waiting at one version forgets the other versions of the same
  row. `settleWaiting` lets a surface drop the rows it holds that were deleted
  or now stand at another version. It never touches rows the surface does not
  hold.

## Not proven

The phone's own state was not inspected. The code does not show why that
phone never adopted the account key, which is what keeps the bar on the
"waiting" text rather than gone. A hand-over that kept the key on the same page
reaches the chat through `onAccountKeyKept`, and that path looks correct. If
the bar comes back after Update with no row waiting, that is the next lead.
