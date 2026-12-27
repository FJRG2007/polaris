# BUG-0481: A Gree air conditioner went offline on a network leg

- Area: Places
- Status: Duplicate of BUG-0468
- Reported: 2026-12-26 (owner)
- Where: `dashboard/apps/places/src/screens/devices/climate-controls.tsx`

## Seen

A Gree unit showed as not answering, with no climate settings, while the router
listed it as online.

## Cause

The one in BUG-0468. Measured again on 2026-12-26: the neighbor entry on the leg
was `INCOMPLETE` and a scan from the leg went unanswered, while the same scan
through the router was answered.

## Fix

The root fix is BUG-0468 (#1899): the host is told the unit's MAC from the
router's client list. This change only adds what to do to an offline air
conditioner's panel.
