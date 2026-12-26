# BUG-0466: LG speakers never appear in Places

- Area: Places
- Status: Fixed, not verified on a speaker
- Reported: 2026-12-25
- Where: dashboard/apps/places/src/lib/drivers/lg-speaker.ts

## Seen

An LG ThinQ connection listed no devices, and the owner's LG Sound Suite
speakers appeared nowhere. A second ThinQ connection asked to be reconnected.

## Cause

LG's ThinQ Connect API lists home appliances only, and Places had no speaker
driver.

## Changed

- A `lg-speaker` connection and a `speaker` device kind: LG's local protocol on
  TCP 9741 (volume, mute, input, sound mode, and power where the unit reports
  it), with a Google Cast fallback (volume, mute, play and pause).
- Speakers are found by knocking on 9741 across the networks Polaris sees, plus
  LG Cast receivers that are not TVs.
- A ThinQ connection with no appliances says so instead of asking for a new
  token once a speaker is connected.
- `/setup/eureka_info` maker and model are read where `params` nests them.

## Sources

- https://github.com/google/python-temescal (protocol)
- https://github.com/home-assistant/core/tree/dev/homeassistant/components/lg_soundbar
- https://github.com/spydey74/ha-lg-soundbar (Sound Suite H7)
- https://github.com/yf22jh-glitch/ha-lg-soundbar-plus (units without power control)
- https://github.com/home-assistant-libs/pychromecast (`dial.py`)

## Verified

Unit tests against temescal's framing and a loopback speaker. No real speaker
was exercised: the owner's were offline.

## Not known

Whether the Sound Suite M5 and M7 answer on 9741 or as Cast receivers. No
source was found for either.

## If it happens again

Collect the speaker's model, whether it shows in the found list, and whether
its address answers on TCP 9741 or 8009.
