# BUG-0512: Philips Hue changes are only seen at the next poll

- Area: Automations
- Status: Fixed, watching
- Reported: 2026-12-30 (audit after BUG-0511)
- Where: `dashboard/apps/places/src/lib/drivers/hue-bridge.ts`

## Seen

Read from the code, not reported from a device: Hue bridge has no `listen`, so a
change nobody asked for waits for the next poll (about 10 s, twice that with
no screen open), and one undone before then is never seen.

## Cause

The driver only reads. The vendor side offers: The CLIP v2 event stream (`/eventstream/clip/v2`). Source: https://github.com/home-assistant-libs/aiohue (`aiohue/v2/controllers/events.py`).

## Fix

The driver listens to `/eventstream/clip/v2`, as aiohue does, and the account is then only reconciled every 5 minutes.

## Guard

`test/home/hue-events.test.ts`, against a fake bridge.

## Lesson

A new driver starts from how the device reports a change, not how to read it.
