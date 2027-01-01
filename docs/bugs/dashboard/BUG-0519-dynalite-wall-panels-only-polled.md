# BUG-0519: A Dynalite wall panel is only seen at the next poll

- Area: Automations
- Status: Fixed, watching
- Reported: 2026-12-30 (audit after BUG-0511)
- Where: `dashboard/apps/places/src/lib/drivers/philips-dynalite.ts`

## Seen

Read from the code, not reported from a device: Philips Dynalite has no `listen`, so a
change nobody asked for waits for the next poll (about 30 s, twice that with
no screen open), and one undone before then is never seen.

## Cause

The driver only reads. The vendor side offers: The gateway sends every message on its connection. Source: https://github.com/ziv1234/python-dynalite-devices.

## Fix

The driver holds one TCP link to the gateway and reads every message on it, as python-dynalite-devices does (`dynalite.py`: reader loop, keepalive, reconnect; `inbound.py`: preset selects and `linear_preset`, which is now read too). Reads and commands go over the same link; areas are asked again every 4 minutes. A lost link is reopened with backoff and the account is then only reconciled every 5 minutes.

## Guard

`test/home/philips-dynalite-push.test.ts`: a preset sent by a fake gateway starts a trigger, with no new request or connection.

## Lesson

A bus that broadcasts is heard by holding the line; opening it per question hears only the answers.
