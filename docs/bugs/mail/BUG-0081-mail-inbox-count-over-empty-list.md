---
id: BUG-0081
title: Mail says "Inbox 1" and the inbox shows nothing new
status: fixed-watching
area: mail
location: dashboard/apps/web/src/lib/mailbox/sync.ts
related:
  - dashboard/apps/web/src/lib/mailbox/views.ts
  - dashboard/apps/web/test/mail/reply-to-old-conversation-is-recounted.test.ts
  - dashboard/apps/web/test/mail/thread-recount-batched.test.ts
reported: 2026-11-28
fixed: 2026-11-28
fix_commit:
---

## What was seen

Mail's rail showed "All mailboxes" > "Inbox 1" (one unread). Opening that inbox
showed no unread conversation at the top - nothing new to open.

## Cause

The two numbers are read differently. The rail counts unread messages in an
inbox (`unreadCounts` in `lib/mailbox/views.ts`). The list draws conversations,
ordered by and bold from the summary held on each conversation row
(`lastMessageAt`, `unreadCount`).

That summary is rewritten by `refreshThreads` (`lib/mailbox/sync.ts`) after every
sync page, every flag change, move and delete - but it only read the newest 500
conversations by the date the row already held. A reply arriving in an older
conversation left that row holding its old date and "nothing unread", so it was
never among the newest 500, so it was never recounted. The message was counted
by the rail; the conversation sat weeks down the list drawn as read.

Confirmed on production, read-only: the one unread inbox message
(`01a22432-cfb2-7d83-a921-7fb6c7057210`, arrived 2026-11-28) belongs to thread
`01a1df4f-7537-71a0-8edb-0135b6228bb3`, whose row said 1 message, 0 unread, last
2026-11-15, while it held 2 messages, 1 unread. That thread ranked 596th of the
account's 1412 by its held date. 44 conversations across two accounts were out
of step, every one of them outside the newest 500.

## Fix

`refreshThreads` now recounts, besides the newest 500, every other conversation
whose held message count, unread count or newest date disagrees with its
messages (`driftedThreadIds`: three aggregate reads, newest first, at most 500
per pass so a long backlog converges over a few passes). A conversation no
message points at any more is found the same way and deleted. A mailbox with
fewer than 500 conversations skips the extra reads entirely.

Existing installs repair themselves: the first sync pass after the update finds
the drifted rows and rewrites them. Nothing has to be run by hand.

## Verification

- `test/mail/reply-to-old-conversation-is-recounted.test.ts`: a reply to the
  501st conversation, a conversation read elsewhere outside the newest 500, and
  an emptied old conversation. Three of its four cases fail on the old code and
  pass on the new one.
- The 18 mail test files that reach `refreshThreads` pass, including
  `thread-recount-batched.test.ts` (one read when the mailbox fits a batch).

## Not verified

- Not exercised against Postgres or on lirio-0: no deployment has the fix yet.
  After the update, the thread above should read 2 messages, 1 unread (or 0 if
  read since) and the query below should answer 0.
- A star or important mark changed on an old message outside the newest 500
  with no count changing is still not reflected on the conversation row. The
  Starred view itself filters on messages, so it lists the right conversations.

## If it happens again

Count the drifted conversations per account (read-only):

```sql
select t."accountId", count(*) from "MailThread" t
where t."unreadCount" <> (select count(*) from "MailMessage" m where m."threadId" = t.id and not m.seen)
   or t."messageCount" <> (select count(*) from "MailMessage" m where m."threadId" = t.id)
group by 1;
```

Nonzero after a sync pass means a write path changes messages without calling
`refreshThreads`, or the backlog is larger than one batch per pass.
