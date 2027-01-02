# BUG-0541: encrypted chats show "waiting for this message" on every open

- Area: Chat; end-to-end encryption
- Status: Fixed, not exercised in a browser or on a phone
- Reported: 2026-12-31 (owner)
- Where: `dashboard/apps/web/src/lib/chat/e2ee/sealed-chat.ts`,
  `dashboard/apps/web/src/app/(app)/chat/message-list.tsx`

## Seen

Opening an encrypted chat showed the waiting line on messages already read
before their text appeared. The first call on a new device took about 10 s to
have audio.

## Cause

- Opened content lived only in memory, cleared when the chat screens unmounted
  and on any reload, so each open loaded the MLS device, registered it and read
  every message from the server again.
- The waiting words were drawn at once for any row not opened yet.
- A device registered and joined a group only when its chat or call was opened.

## Changed

- Opened messages are kept on the device, sealed at rest (`sealed-opened-store.ts`).
- Rows are opened newest first in batches; a placeholder waits 300 ms.
- A device with the account key joins its sealed conversations in the
  background (`sealed-warmup.ts`).
