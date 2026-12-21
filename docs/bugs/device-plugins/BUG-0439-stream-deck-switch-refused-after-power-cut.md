# BUG-0439: A Stream Deck key stopped switching a device after a power cut, until Restore was pressed

- Area: Places; Devices; Stream Deck
- Status: Fixed, watching
- Reported: 2026-12-21 (owner, Stream Deck "Switch a device" on a Tuya switch)
- Where: `dashboard/apps/places/src/lib/devices.ts` (`syncAccount`, `markReturned`,
  `actOnDevice`), `dashboard/apps/places/src/lib/device-absence.ts`,
  `dashboard/apps/places/src/lib/deck-actions.ts`

## Seen

The "Switch a device" key on the Kitchen switch did nothing. The key's calls
answered 422 five times in one hour, and no device event was written for it since
the 19th, though turning it on and off from the web had worked before. Places >
Devices showed a Restore button on Kitchen; pressing it fixed the key.

## Why

A power cut took the access point and the internet down for a few minutes. The
Tuya account was read in that window: the cloud list was refused or incomplete
and only what answered on the network was reported. Every device missing from
that read was marked gone at once, so Kitchen was `goneAt`. When it answered
again it was only marked `returnedAt` and waited for somebody to press Restore;
until then every press was refused with "no longer on any of this house's
connections". The key could not say why: it read the device as online, and the
refusal was not written to the device's history.

## Fix

- A device is marked gone only from a listing that is whole (never a refused or
  empty one), only after it was unseen for 3 days, and not when most of the
  account is silent at once unless that lasts 14 days (`device-absence.ts`).
- A gone device that is listed and answering again within a week of being marked
  returns by itself, in a sync and on a press when it answers on the local
  network. Devices already waiting on Restore from before this are returned by
  the next sync. Past a week it is still offered back, as before.
- A press refused before it reaches the device (gone, watch-only, offline, not
  connected, a setting the unit does not take) writes a failed device event.
- `places_devices` reports `gone`, takes no actions for a gone device, and the
  deck keys draw "Not here" / "Restore it" for one instead of an unreadable press.
- Tests: `test/home/device-handover.test.ts` (grace, refused list, outage, return
  by itself, press after an outage), `test/deck/deck-service.test.ts` (the 422
  carries the sentence), `test/deck/places-groups.test.ts`.

## How to keep it from coming back

A listing that lacks a device is weak evidence: a maker's cloud and the house's
own network both go away without the device leaving. Nothing that makes a device
refuse every command may be decided from one listing, and a mark that blocks
commands has to lift by itself when the device is seen again. Not verified here:
the Tuya account's behaviour during a real outage (no production access).
