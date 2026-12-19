# BUG-0157: The microphone's menu in a call listed the output device

- Area: Chat calls
- Status: Fixed
- Reported: 2026-11-30 (owner: the microphone's menu shows "Output device"; that belongs to the headphones button)

## Seen

The arrow beside the microphone opened a menu with the input device, the
noise profile, the microphone volume and level, and also the output device
and a deafen checkbox - both of which the headphones button beside it already
had.

## Cause

`CallRoom` passed the speakers and deafening to the microphone's `Split` as
well (`outputs`, `deafen`), from before the headphones button had a menu of
its own. Nothing else in Polaris offered a volume for the whole call.

## Changed

- The microphone's menu holds the input side only: device, noise profile,
  microphone volume, level, and the way to the voice settings.
- The headphones' menu holds the output side, as Discord splits them: the
  output device and a new output volume (0-200%, kept per browser beside the
  per-person volumes in `call-volumes`, key `@output`), plus the voice
  settings link.
- `RemoteAudio` (`call-audio.tsx`) plays everybody at their own volume times
  the output volume, capped at 200%; past 100% the existing Web Audio boost
  takes over, as for a person turned up.
- Deafening stays on the headphones button itself, its keyboard shortcut,
  and the Stream Deck and Companion actions (which call `toggleDeafen`, not a
  menu).

## Verified

- `test/chat/call-control-bar.test.tsx`: the microphone's menu has no output
  device, output volume or deafen; the headphones' menu has the output device,
  the output volume and the voice settings link.
- `test/chat/call-boost.test.tsx`: the output volume scales the element, and
  boosts past 100%.
- Headless Chrome, the real `CallRoom` with both menus opened: as above.

## Not verified

- A live call (no LiveKit on the development machine).
