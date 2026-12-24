# Watches and bands

Ledger for native smartwatch support in the phone apps: notifications on the
watch, a few parts of the app on the wrist, opening a door Polaris controls from
the watch, and opening one by NFC from the watch or the phone. Status per row:
`todo`, `doing`, `done (PR)`.

## What the phone apps are today

- Android: `mobile/android`, Java, one `app` module wrapping the instance's page
  in a WebView, plus native pieces. Doors already have a native path:
  `DoorPress.java` (presses a door), `DoorWidget.java` and
  `DoorWidgetConfigure.java` (a home-screen widget that opens a chosen door).
  Built with Gradle; Play, F-Droid and self-updating flavors.
- iOS: `mobile/ios`, Swift, generated with XcodeGen (`project.yml`). No door
  widget yet.
- Doors are Places devices (`dashboard/apps/places`), locks driven through
  `drivers/nuki-local.ts`, `drivers/home-assistant.ts` and MQTT discovery; the
  deck actions (`lib/deck-actions.ts`) already expose `unlock` as a pressable
  action with its state.

## Plan

| #   | Piece                         | How                                                                                                                                                                                                                                                                                                                                                           | Verify needs                      | Status                           |
| --- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | -------------------------------- |
| 1   | Notifications on the watch    | Android: notifications the app posts already mirror to Wear OS; add `WearableExtender` actions (reply, open door) and a bridged notification group. iOS: notifications mirror to Apple Watch by default; add categories with actions.                                                                                                                         | a paired watch                    | todo                             |
| 2   | Door from the watch, Android  | New `wear` Gradle module (Wear OS app, Compose for Wear OS) listing the doors the phone's `DoorWidget` already knows, pressing through the phone over the Data Layer, or directly with the device key when the watch has its own network. A Tile for one favorite door.                                                                                       | Wear OS emulator or watch         | todo                             |
| 3   | Door from the watch, iOS      | watchOS target in `project.yml` (SwiftUI), WatchConnectivity to the phone app; a complication for one favorite door. Needs the iOS door path first (row 5).                                                                                                                                                                                                   | Xcode + Apple Watch, signed build | todo                             |
| 4   | NFC from the phone            | Android: an NDEF tag holding a Polaris door link (`https://<instance>/places/...` with a door id, never a secret) opens `DoorPress` after the app confirms the device is unlocked and the account may open that door - the server decides, as for the widget. Writing a tag from the door's page. iOS: Core NFC tag reading in the foreground, same link.     | NFC phone and a tag               | todo                             |
| 5   | Door widget on iOS            | WidgetKit widget with an App Intent pressing the door, matching Android's widget.                                                                                                                                                                                                                                                                             | Xcode, device                     | todo                             |
| 6   | NFC from the watch            | Wear OS watches with NFC can read tags only through Host Card Emulation in reverse (the watch emulates a card for a reader at the door), which needs a reader Polaris controls at the door; Apple Watch exposes no tag reading to apps. So "tap the watch to the door" works only with an NFC reader wired to Polaris (a Places device), not with plain tags. | a reader device at the door       | todo - needs a hardware decision |
| 7   | Bands without an app platform | Bands that only mirror notifications get row 1 and nothing else.                                                                                                                                                                                                                                                                                              | a band                            | todo                             |

## Security rules for every row

- The watch and the tag never hold a credential that opens a door by itself: a
  press is an authenticated request from the paired phone (or the watch's own
  device key), checked server-side against the door's permissions, audited, and
  rate limited like the widget's.
- A tag carries only an identifier. A copied tag opens nothing for someone
  without access.

Nothing above has shipped yet. Every row needs a Gradle or Xcode build and a
device to verify; none of it can be exercised from the development machine.
