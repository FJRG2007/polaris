# BUG-0513: A press at a Shelly is only seen at the next poll

- Area: Automations
- Status: Fixed, watching
- Reported: 2026-12-30 (audit after BUG-0511)
- Where: `dashboard/apps/places/src/lib/drivers/shelly-local.ts`

## Seen

Read from the code, not reported from a device: Shelly (Gen2 and later) has no `listen`, so a
change nobody asked for waits for the next poll (about 10 s, twice that with
no screen open), and one undone before then is never seen.

## Cause

The driver only reads. The vendor side offers: `NotifyStatus` over the unit's WebSocket. Source: https://github.com/home-assistant-libs/aioshelly (`aioshelly/rpc_device/wsrpc.py`).

## Fix

Second-generation units are heard over their WebSocket (`NotifyStatus`, as aioshelly does), and the account is then only reconciled every 5 minutes. First-generation units (CoIoT) are still polled.

## Guard

`test/home/shelly-events.test.ts`, against a fake socket.

## Lesson

A new driver starts from how the device reports a change, not how to read it.
