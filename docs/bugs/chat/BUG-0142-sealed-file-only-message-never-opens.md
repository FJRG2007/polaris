# BUG-0142: A sealed voice note or picture with no caption never opened

- Area: Chat (end-to-end encryption)
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: encrypted chats "do not work"; the two-browser CI run showed a late device reading a voice note as "This message could not be opened on this device")

## Seen

In a sealed DM or group, a voice note, a picture sent with no caption, or a
view-once photo showed "This message could not be opened on this device" on
every device that opened it from the server: the other member, a device that
signed in later, and the sender's own browser after a reload. Messages with
text, with or without files, opened normally. Run 46426508698 of "Chat E2EE in
two browsers" (scenario 7) showed it on the late device.

## Cause

The sealed content schema (`sealedContent` in
`dashboard/apps/web/src/lib/chat/e2ee/sealed-chat.ts`) reused the plain send
schema's `body`, which requires at least one character. Sealing wrote an empty
body beside the files, so opening the seal failed validation and returned
null. The sender only saw the message because its optimistic copy never went
through the decoder.

## Changed

- `dashboard/apps/web/src/lib/chat/e2ee/sealed-chat.ts`: `body` may be empty,
  and the object refuses a seal that has neither words nor files.

## Verified

- `dashboard/apps/web/test/chat/e2ee/sealed-files.test.ts`: a message with
  files and no words round-trips through seal and open.
- "Chat E2EE in two browsers", scenario 7 (voice note, view once) on the fix
  (run id in the commit that lands it).

## If it comes back

Collect the conversation id and the message id of a row that reads "could not
be opened", and whether it opens on the sender after a reload.
