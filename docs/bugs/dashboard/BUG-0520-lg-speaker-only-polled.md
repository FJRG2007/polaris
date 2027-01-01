# BUG-0520: An LG speaker's own controls are only seen at the next poll

- Area: Automations
- Status: Fixed, watching
- Reported: 2026-12-30 (audit after BUG-0511)
- Where: `dashboard/apps/places/src/lib/drivers/lg-speaker.ts`

## Seen

Read from the code, not reported from a device: LG speaker has no `listen`, so a
change nobody asked for waits for the next poll (about 10 s, twice that with
no screen open), and one undone before then is never seen.

## Cause

The driver only reads. The vendor side offers: Notifications on the local socket. Source: https://github.com/google/python-temescal.

## Fix

The driver holds one connection to the speaker's port and takes every message on it, as google/python-temescal does (`listen`) and Home Assistant's `lg_soundbar` consumes it (`media_player.py`, `_attr_should_poll = False`; its manifest still says `local_polling`). Reads and commands go over the same connection; it is asked again every 4 minutes. A speaker that only answers Cast stays polled.

## Guard

`test/places/lg-speaker-push.test.ts`: a message from a fake speaker starts a trigger, with nothing asked.

## Lesson

"LG publishes no protocol" is not the same as no push: read the library the reference integration runs on.
