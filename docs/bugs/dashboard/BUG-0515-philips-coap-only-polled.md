# BUG-0515: A Philips air unit's own buttons are only seen at the next poll

- Area: Automations
- Status: Fixed, watching
- Reported: 2026-12-30 (audit after BUG-0511)
- Where: `dashboard/apps/places/src/lib/drivers/philips-coap.ts`

## Seen

Read from the code, not reported from a device: Philips (CoAP) has no `listen`, so a
change nobody asked for waits for the next poll (about 30 s, twice that with
no screen open), and one undone before then is never seen.

## Cause

The driver only reads. The vendor side offers: CoAP observe on the status resource. Source: https://github.com/kongo09/philips-airpurifier-coap.

## Fix

The driver observes each unit's status on one held link (CoAP observe), asks again every 60 s (the Max-Age) and opens a new link after three answers missed; a unit that only pushes is nudged as before and given 30 minutes. Reads and commands go over that link, since the firmware serves one client. After domalab/philips-airctrl (`observe_status`) and ruaan-deysel/ha-philips-airpurifier (`coordinator.py`, `_async_observe_status` and its watchdog). The account is then only reconciled every 5 minutes.

## Guard

`test/home/philips-coap-push.test.ts`: a fake unit's push starts a trigger, with no timed read and no second link.

## Lesson

Where a device serves one client, listening means moving every read and command onto the listening link.
