# BUG-0318: A new device's sign-in alert comes back as "reads your encrypted chats", with a "New device added" notice under it

- Area: Chat, notifications
- Status: Fixed
- Reported: 2026-12-06, by the owner, after BUG-0313 shipped
- Where: `dashboard/apps/web/src/lib/chat/e2ee/device-handover.ts`, `dashboard/apps/web/src/lib/chat/e2ee/mls-delivery.ts`, `dashboard/apps/web/src/components/device-key-handover.tsx`, `dashboard/apps/web/src/lib/notifications/security-events.ts`

## What happened

Every new sign-in already raises an alert on the bell. After that, the same
device being handed the account key rewrote that alert to "... It reads your
encrypted chats and files ..." and put it back to unread, and joining the
sealed chats could rewrite it again. On top of that, a browser that thought the
bell did not hold the alert showed the "New device added" notice with "It's
mine" and "Remove". The owner signs in on several devices a day (Brave, the
desktop app), so the bell kept coming back for devices already reported once.

## Fix

The sign-in alert is the one notice a new device gets:

- Convenient mode raises nothing when a device asks for the account key; the
  session is only marked as told.
- Registering a sealed-chat device raises nothing (`notifySealedDeviceAdded`
  removed).
- The "New device added" notice is retired: the server always lists no device
  for it, and the page no longer draws it.
- Strict mode is unchanged: the alert says a device waits for approval, since
  nothing reaches it until somebody approves it.
