---
id: BUG-0275
title: A mailbox could block at most a hundred senders, and the Blocked list read every filter to show them
status: fixed-watching
area: mail / blocked senders
location: dashboard/apps/web/src/lib/mailbox/blocking.ts
related:
  - dashboard/apps/web/src/lib/mailbox/blocked-arrival.ts
  - dashboard/apps/web/src/lib/mailbox/block-value.ts
  - dashboard/apps/web/src/app/(app)/mail/settings/blocked/blocked-view.tsx
  - dashboard/packages/db/prisma/migrations/20290203000000_mail_blocked_senders/migration.sql
reported: 2026-12-03
fixed: 2026-12-03
---

## What was seen

The owner asked what Settings > Blocked would do with a million blocked
senders: the screen listed every block in one column, with no search and no
paging.

## Cause

A block was one mail filter each (`blockSender` saved a filter "sender is X ->
trash", and the list was read back off the filters' shape). That had three
consequences:

- **A hard cap of 100.** `saveFilter` refuses a filter past
  `MAIL_FILTER_LIMITS.filters` (100), so the hundred-and-first block failed with
  "This mailbox has as many filters as it can hold" - and any block also used up
  room meant for real filters.
- **Every arrival walked every block.** Filters are evaluated one by one on each
  message that reaches the inbox, so blocks cost time on the hot path in
  proportion to how many there were.
- **The screen read all of them.** `listBlockedSenders` loaded every filter of
  the mailbox and filtered them in memory, with no search or paging.

## Fix

- Blocks get their own table, `MailBlockedSender` (address or whole domain,
  lowercase), with a unique index on `(accountId, value)` and indexes on the
  domain and name search columns. Those columns use the `"C"` collation so a
  prefix search (`LIKE 'abc%'`) walks the index.
- An arrival asks one indexed question: is the sender's address, or their
  domain or any domain above it, in the table (`blockedArrival`). A failed
  lookup is logged and lets the message through rather than stopping the sync.
  A block runs before the filters and ends the walk, as it did before.
- The Blocked screen reads one page of 50 (cursor-paged, newest first) with the
  total, searches the server by address, domain or name prefix, loads the next
  page as the end scrolls into view, selects and unblocks many at once (Polaris'
  own confirm dialog, optimistic with rollback), adds an address or a domain by
  typing, and imports/exports the list as CSV (`/api/mail/blocked`, streamed).
- Blocks saved as filters by an older Polaris move into the table the next time
  the Blocked screen opens (`adoptFilterBlocks`), with their caught count; until
  then they keep working as filters. Switched-off ones stay filters.
- A mailbox may hold up to 1,000,000 blocks; past that the add is refused in a
  translated sentence.

## Verified

- `test/mail/filters/blocked-list.test.ts`: page bounds (50 + 1 look-ahead, at
  most 200), prefix search on the three indexed columns and the matching count,
  cursor paging, add/import/unblock, the cap, adopting old filter blocks, and the
  arrival lookup (address + parent domains, failure lets mail through).
- `test/mail/filters/blocked-screen.test.tsx`: the screen with a million-row
  total, server search after typing stops, next page, bulk unblock with
  rollback, typed domain with real-time validation.
- `npm run build`, the web typecheck, and the mail and i18n test suites.

## Not verified

- The migration and the prefix-search query plan have not been run against a
  real Postgres on this machine (no Docker here). The `"C"` collation and index
  shape follow the Postgres documentation on `LIKE` with B-tree indexes.

## If it happens again

Collect the mailbox's block count (`SELECT count(*) FROM "MailBlockedSender"
WHERE "accountId" = ...`) and `EXPLAIN ANALYZE` of the list query with the
search that was slow.
