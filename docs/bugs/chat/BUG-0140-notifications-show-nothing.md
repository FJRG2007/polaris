# BUG-0140: Pressing a notification showed nothing of what it said

- Area: Notifications (bell, history, home widget)
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: "when I click one it doesn't show me the information, it sends me to some page and tells me nothing")

## Seen

A press on a notice in the bell, the history or the home widget followed its
link. The bell never drew the message at all, the history clamped it to two
lines, and several producers linked to a list page (the Watch overview, every
connection, every protected resource, every webhook, every run) that did not say
which record the notice was about.

## Cause

The rows were links, not notices: the press navigated instead of opening the
notice, and the structured facts producers already stored in `metadata` were
never read back. Some producers linked to the list instead of the record.

## Fix

- A press opens the notice in place (`components/notifications/notice-detail.tsx`):
  the whole message, the readable facts from its metadata
  (`lib/notifications/notice-details.ts`, allowlisted keys only), the exact time,
  and an "Open ..." that names the record (`lib/notifications/notice-target.ts`).
  Opening it marks it read. Old rows with no metadata still open.
- `/account/notifications?notice=<id>` opens one notice; the home widget links there.
- Producers now link the record: alarms (`?alarm=` on the server/service page,
  marked), linked services (`?provider=`), failed backups (the resource),
  switched-off webhooks (`?webhook=`, marked), runs paused for credit (the run),
  Places device accounts (`?account=`).
