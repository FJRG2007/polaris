# Hercules Stream 100: parity with Stream Control

What Hercules Stream Control 2.05 lets a person customize on the Stream 100,
and where Polaris stands on each. Sources: the official user manual
(`Hercules-Stream-100_user_manual.pdf`, ts.hercules.com: "Controlling tracks",
"Controlling actions", "Customization", "Graphic settings", "Custom icon"),
Hercules' Stream Control page ("customize styles, colors and icons"), the
Stream Control release notes (VU meter color fix in 1.3.2), and the settings
file read from an installed copy (`hercules-stream100.md`, "The official
software").

Status: **have** (before this change), **added** (this change), **not yet**
(possible, not built), **not possible** (and why).

## Screen and look

| Stream Control | Polaris | Status |
| --- | --- | --- |
| Background picture, 480 x 272 (Graphic settings) | `backgroundImage`, cut to 480 x 272 on the page, cover or contain (`backgroundFit`) | added |
| Background color | `backgroundColor` (Stream Control has none: its background is a picture) | added |
| Text color | `textColor` | added |
| VU meter color | `accentColor`, for every knob's volume bar | added (one color for all knobs, not one per knob) |
| VU meter solid or gradient levels | `barFill`: solid or a gradient, beside `meterStyle` picked from previews | have (0.1.28); the meter drawn on the device too (0.1.31) |
| Change the appearance of the VU meters and the action area | `labelSize` (knob name size) | have |
| Track icon from a library or a custom 32 x 32 picture | `knob1Image`..`knob4Image`, cut square on the page, drawn at 40 x 40, contain or cover (`knobImageFit`) | added (custom image, or one of the page's icon gallery: search, categories, a color, drawn at the device's size; set from the selected knob on the drawing of the device) |
| ON / OFF status icon (OFF shown while muted) | `knob1OffImage`..`knob4OffImage`: a picture of its own while the knob is muted | have (0.1.28) |
| Inactive source grayed | a dash when nothing it follows plays | have |
| Track name, up to 10 characters | `knob1Name`..`knob4Name` (`text` setting kind), else the name of what it follows | have (0.1.28) |
| Action icon and name on the screen above each button | the action zone: each lit button's action name under its knob, on the device and on the page's drawing (call actions named by the plugin, custom and launcher actions by the app in `polaris.state` `actions`) | added (0.1.26, name only; no action icon yet) |
| Volume shown for 1.5 s while turning | the volume is always shown | have |
| Live preview while editing | the drawing of the device shows the look as it is changed | added |
| Screen brightness (back button, short press) | `brightness` | have |
| Screen sleep (back button, long press) | "Screen shows: Off"; the hardware button still works | have |
| Idle screen | `idleAfter`: clock, CPU, memory, disk, network | have (Polaris only) |

## Knobs and buttons

| Stream Control | Polaris | Status |
| --- | --- | --- |
| Drag a source or action onto the drawing of the device | the device replica editor | have |
| Knob: one app, several apps on one knob | categories that follow calls, music, games, browser, system, other | have (by category or a knob's own list, both set by dragging programs onto them in the view) |
| Knob: output device | `output` | have |
| Knob press: mute | have | have |
| Mute all / selected / push-to-mute / solo / set a preset volume | device actions: mute all, solo, hold to mute, preset volume | have (0.1.28) |
| Keyboard shortcut, open a web page, run a program | custom actions (hotkey on Windows, URL, file, program, macro, two states) | have |
| Multi Action: run several actions from one button, with a wait between them | a control's own list of up to 8 actions, each after an optional wait, picked and timed in the editor directly; a custom action for a longer or branching sequence | added |
| Change page (two pages) | a second page of knobs and buttons, switched by a device action | have (0.1.28) |
| Media play/pause, next, previous | media keys (Windows through GSMTC, Linux through MPRIS) | have (0.1.28) |
| OBS / Streamlabs scenes, filters, record, stream, sound | record, live, scene next/previous and source mute through obs-websocket 5 or Streamlabs Desktop | have (0.1.28; filters not yet) |
| Discord mute and deafen | Polaris call mic and deafen | have (Polaris' own calls) |
| Button LEDs: off / on / flashing by state | driven by the plugin from the action's state | have |
| LED color | - | not possible: the Stream 100's button LEDs have one color |
| Profiles | profiles that switch by call, meeting, game, app in front, or by hand | have (meeting and app in front on Windows) |
| Export / import a profile | Export and Import on the profiles card: one profile to a `.polaris-profile.json` file and back as a new one; its custom actions arrive turned off | added (Polaris for desktop 0.1.148) |
| Profiles in the account | profiles besides Default kept on the Polaris account, the same on every computer; a profile changed on two computers keeps both versions | added (Polaris for desktop 0.1.148; Stream Control has no account sync) |

## Settings and app

| Stream Control | Polaris | Status |
| --- | --- | --- |
| Language | the desktop app's language | have |
| Tutorial | - | not needed: the editor explains itself |
| App and firmware update | plugin updates from Settings; firmware is Hercules' | have / not possible (Hercules' signed firmware tool) |

## How the look is stored

The look is ordinary plugin settings in the `look` group, so it follows
profiles like every grouped setting. Two setting kinds carry it
(`packages/core/src/device-plugins.ts`): `color` (`#rrggbb`, or "" for the
plugin's own, shown from `fallback`) and `image` (a PNG or JPEG `data:` URL of
at most 2 MB, or ""; the page cuts and scales a picked file to `width` x
`height` before storing it). Every default is "", which the device reads as
today's look, so an existing install looks the same. Pictures stay in the
plugin's settings on the computer the device is plugged into: the device is
drawn from there, offline.

A desktop app before 0.1.138 refuses the whole signed catalog over a setting
kind it does not know, so catalog entries list only `toggle`, `choice`,
`range` and `action` (`clients/device-plugins/scripts/publish.mjs`); the
package's manifest has everything and asks for 0.1.138. A manifest read by
0.1.138 or later drops a setting of an unknown kind instead of the manifest.
