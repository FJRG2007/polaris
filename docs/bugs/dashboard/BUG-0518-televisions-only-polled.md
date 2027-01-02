# BUG-0518: A TV's own remote is only seen at the next poll

- Area: Automations
- Status: Fixed, watching
- Reported: 2026-12-30 (audit after BUG-0511)
- Where: `dashboard/apps/places/src/lib/drivers/tv.ts`

## Seen

Read from the code, not reported from a device: Android TV has no `listen`, so a
change nobody asked for waits for the next poll (about 10 s, twice that with
no screen open), and one undone before then is never seen.

## Cause

The driver only reads. The vendor side offers: State pushed on the Remote v2 connection. Source: https://github.com/tronikos/androidtvremote2.

## Fix

The driver listens on the Android TV remote connection the dashboard already holds for keys: the TV says its power, volume and open app unasked, as tronikos/androidtvremote2 (`remote.py`, `_on_is_on_updated`, `_on_current_app_updated`, `_on_volume_info_updated`; Home Assistant's `androidtv_remote`, `local_push`) takes them. While listened to, the connection is not closed for idleness or reopened to switch power. A Roku stays polled: ECP has no notifications and Home Assistant's `roku` integration declares `local_polling`.

## Guard

`test/home/androidtv-push.test.ts`: a fake TV's message starts a trigger, and a key goes over the same connection.

## Lesson

A connection kept warm for commands was already receiving every change; nothing was reading them.
