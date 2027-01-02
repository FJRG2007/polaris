# BUG-0517: LG ThinQ appliances are only polled

- Area: Automations
- Status: Fixed, watching
- Reported: 2026-12-30 (audit after BUG-0511)
- Where: `dashboard/apps/places/src/lib/drivers/lg-thinq.ts`

## Seen

Read from the code, not reported from a device: LG ThinQ has no `listen`, so a
change nobody asked for waits for the next poll (about 60 s, twice that with
no screen open), and one undone before then is never seen.

## Cause

The driver only reads. The vendor side offers: ThinQ Connect MQTT events. Source: https://github.com/thinq-connect/pythinqconnect.

## Fix

The driver listens to ThinQ Connect's events as LG's SDK does (thinq-connect/pythinqconnect `mqtt_client.py`, `thinq_api.py`; Home Assistant `lg_thinq/mqtt.py`): the account's broker, a client certificate for a key made here, one event subscription per appliance, MQTT over TLS. A report re-reads that appliance alone; LG takes controls by request only. The account is then only reconciled every 5 minutes.

## Guard

`test/home/thinq/lg-thinq-push.test.ts`: a fake broker's event starts a trigger, and the certificate request is checked against its own key.

## Lesson

A vendor's push can need its own sign-up (here a certificate); the API that lists and reads is not the whole API.
