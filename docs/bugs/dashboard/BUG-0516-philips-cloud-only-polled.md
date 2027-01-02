# BUG-0516: Philips units through the cloud are only polled

- Area: Automations
- Status: Fixed, watching
- Reported: 2026-12-30 (audit after BUG-0511)
- Where: `dashboard/apps/places/src/lib/drivers/philips-cloud.ts`

## Seen

Read from the code, not reported from a device: Philips cloud has no `listen`, so a
change nobody asked for waits for the next poll (about 30 s, twice that with
no screen open), and one undone before then is never seen.

## Cause

The driver only reads. The vendor side offers: MQTT (the link the driver already opens per read). Source: `integrations/philips-cloud-link.ts`.

## Fix

The driver listens on the links the apps keep: a Versuni unit's ports and shadow (`philips-cloud-link.ts`, after NikGro/philips-air-plus-homeassistant `mqtt_client.py`, whose unit publishes by itself on a change) and a fan or heater's shadow (`air-matters-link.ts`, after Yooork/HA_Philips_Air_Plus `device_connection.py`). While listened to, a read takes what was heard and asks neither the unit nor the list again for 4 minutes; commands use the same links. A dropped link ends the channel, which is reopened with the sign-in as it is by then.

## Guard

`test/home/philips-cloud-push.test.ts`: a fake broker's push starts a trigger with no request to the unit or the list.

## Lesson

A connection already held open for commands is also the place to hear changes.
