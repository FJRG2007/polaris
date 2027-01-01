# BUG-0513: A press at a Shelly is only seen at the next poll

- Area: Automations
- Status: Open
- Reported: 2026-12-30 (audit after BUG-0511)
- Where: `dashboard/apps/places/src/lib/drivers/shelly-local.ts`

## Seen

Read from the code, not reported from a device: Shelly (Gen2 and later) has no `listen`, so a
change nobody asked for waits for the next poll (about 10 s, twice that with
no screen open), and one undone before then is never seen.

## Cause

The driver only reads. The vendor side offers: `NotifyStatus` over the unit's WebSocket. Source: https://github.com/home-assistant-libs/aioshelly (`aioshelly/rpc_device/wsrpc.py`).

## Fix

Not made yet. Implement `DeviceDriver.listen` and call `live(true)` once every
change of the account arrives.

## Guard

`test/home/driver-push-contract.test.ts` makes the driver state why it polls;
the fix replaces that sentence with a test on a fake push source.

## Lesson

A new driver starts from how the device reports a change, not how to read it.
