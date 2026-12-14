# BUG-0390: Deleted mail, or an emptied trash, comes back for a second and goes again

- Area: Mail
- Status: Fixed, watching
- Reported: 2026-12-14 (owner, again after #1576)
- Where: `dashboard/apps/web/src/lib/mailbox/sync.ts` (`fetchSince`, `storeMessages`),
  `dashboard/apps/web/src/lib/mailbox/removed-uids.ts` (`isRemoved`),
  `dashboard/apps/web/src/lib/mailbox/trash.ts` (`emptyFolderOfRole`, `emptyEveryFolderOfRole`)

## Seen

Deleting messages, or emptying the trash: the rows vanish, are back for about
a second, and vanish again. #1576 changed the screen's pending-changes ledger
and did not change this in production.

## Cause

The screen was drawing what the server said. The server's own rows came back.

- A sync pass checked the uids Polaris had just moved or deleted
  (`removed-uids`) once, at the top of `storeMessages`, and then read the
  previews from the mail server and threaded and wrote each row. A delete that
  landed in between removed the row, and the pass wrote it again. The pass then
  announced itself, every open list was asked for again and showed the row,
  and the next pass found the message gone from the server and dropped it.
- The window was hit routinely because of how a pass asks what arrived:
  `UID FETCH <uidNext>:*`. RFC 3501 6.4.8 says `N:*` always includes the
  newest message, even when N is past every uid. So every pass with nothing new
  read the newest message again and rewrote its row - the message at the top
  of the list, the one most often opened and deleted. Opening it marks it read,
  the inbox listener hears the flag change and starts exactly such a pass.
- Emptying the trash remembered only the uids held here. A message that had
  just landed in the trash and was on its way into a row in a running pass was
  not remembered, and was written into the emptied trash.
- #1576 could not catch it: the first list asked after the delete was
  confirmed correctly lacked the row, so the ledger let go, and the row the
  pass wrote back came after that.
- Separate trash bug found on the way: emptying several mailboxes at once
  answered "emptied" when one of them failed, so the screen settled an empty
  list the next answer contradicted.

## Changed

- `fetchSince` keeps only uids at or past the cursor, so a quiet pass reads and
  writes nothing.
- `storeMessages` asks `isRemoved` for each message right before writing it,
  and again right after; a row written for a uid removed meanwhile is deleted
  before anything is announced or any rule runs on it. Every mutation that
  takes mail out of a folder (trash, delete, archive, spam, not spam, restore,
  move and drag, empty, the trash sweep) already records the uid before
  deleting the row, so this one guard covers all of them.
- `emptyFolderOfRole` remembers every uid the server listed before the delete,
  not only the held ones.
- `emptyEveryFolderOfRole` tries every mailbox and then throws the first
  refusal, so the screen puts the rows back and says why.

## Verified

- New flow test `dashboard/apps/web/test/mail/flows/deleted-mail-does-not-flash-back.test.ts`:
  the real sync, mail actions and `imapflow` against an in-process IMAP server
  (`test/mail/fixtures/fake-imap-server.ts`, per-session views and `N:*` per
  RFC 3501), an in-memory database (`test/mail/fixtures/memory-prisma.ts`), and
  the real pending-changes ledger asked for a list on every server announcement.
  On main all three tests fail: the deleted message is drawn again after the
  list had dropped it, a message is written into the emptied trash, and a
  refused empty answers as done. With the change they pass.
- `test/mail` passes (169 files).

Not verified: the browser screen itself (the list is modelled with the real
ledger, not rendered), real providers' timing, and a deployment.

## If it happens again

In production the rewritten newest row is visible read-only: with no new mail,
`"MailMessage"."updatedAt"` of a folder's highest uid kept matching
`"MailFolder"."lastSyncAt"` on every pass before this change, and stops moving
after it. A row resurrected and dropped again leaves no row behind, so collect
the time of the delete and the server log around it.
