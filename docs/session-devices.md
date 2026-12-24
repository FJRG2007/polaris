# Sessions by device - ledger

Account > Active sessions groups what is signed in by the computer it runs on,
and lets the owner sign a device out or block it. This page records how the
grouping is decided, what a block holds against, and what is not done yet.

## Status

| Item                                                                                             | State                                         |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| Group sessions by device (header row, count, last active, collapsible)                           | Done                                          |
| Device id from Polaris Desktop (header on every request to its own server)                       | Done                                          |
| Device id, system version and domain from the CLI and the Stream Deck plugin                     | Done                                          |
| Old clients keep working and show ungrouped                                                      | Done (tested)                                 |
| Sign out every session of a device                                                               | Done                                          |
| Block / unblock a device (sign-in, session refresh, API key use)                                 | Done                                          |
| Browser extension and browsers grouped under the desktop's device                                | Not done - see "Vouching"                     |
| A lost device reaches the other accounts signed in on it, and the reporter's organizations       | Done - see "Reaching past the account"        |
| Mobile app and TV device id                                                                      | Not done - native builds not available here   |
| Model / phone name from native apps                                                              | Partial - computer name and OS version only   |
| Name a device, or join two together by hand                                                      | Done - see "Naming and joining devices"       |
| Devices kept on record (outlive their sessions), with every address seen on each one             | Done - see "The device registry"              |
| Search, filter and page the sessions list by device (name, system, browser, app, country)        | Done - account-lists/session-devices.ts       |
| A device another one takes over is cut off, including streams it already holds open              | Done - see "Paused devices stop being served" |
| A device's hardware is flagged when it looks like another of the account's, as a confidence only | Done - see "Hardware lookalikes"              |
| Block a site/domain                                                                              | Not done - see below                          |
| Locate device                                                                                    | Not done - see below                          |

## How a device is identified

- Polaris Desktop, the CLI and the Stream Deck plugin read the operating
  system's machine id (Windows `MachineGuid`, macOS `IOPlatformUUID`,
  `/etc/machine-id`) and send `sha256("polaris-device-v1\0" + id)` - never the id
  itself. One shared reader: `dashboard/packages/core/src/device-identity-node.ts`.
- Desktop: `x-polaris-device` / `x-polaris-device-name` headers, added only to
  requests to the active server origin (`clients/desktop/src/main/device-headers.ts`).
- CLI and Stream Deck: an optional `device: { id, osVersion }` field on
  `/api/cli/authorize` and `/api/deck/authorize`. Older servers strip it; older
  clients omit it.
- The server stores `sha256(userId + "\0" + claim)` (`lib/device-sessions/device-key.ts`)
  on `SessionState.deviceKey` and `ApiKey.clientDeviceKey`, so the value cannot be
  matched across accounts.
- Grouping (`lib/device-sessions/device-groups.ts`) joins rows only on that key,
  or on the device on record that the rows' own proofs already name (below). An
  extension paired with Polaris Desktop (`./device-pairing`) is given the
  desktop session's key and joins by it too. Nothing weaker joins anything: not
  a shared computer name, not an extension approved from a browser that reads
  like its own, and never an address - those would land two people behind one
  router, or two machines of one account named alike, on one device, and a
  "sign out this device" press would then reach rows that are not it.

## The device registry

Account > Sessions lists devices, not sessions: `SessionDevice`
(`lib/device-sessions/device-registry.ts`) is the account's physical devices on
record, kept in step with whatever is signed in. It outlives its sessions, so a
laptop signed in again next month continues the same history instead of
starting a new row.

- **Proof decides which rows are one device, never how alike they look**
  (`lib/device-sessions/device-union.ts`): the same browser mark, machine mark,
  device key or phone key. `SessionState.browserMark` and `.machineMark` - the
  per-browser-profile and per-desktop-install HMACs described under "Reaching
  past the account" below - now double as joining proofs here, read next to the
  device key and the phone app's signed key. A row with none of them is a
  device by itself.
- Every proof a row carries is written to `SessionDeviceProof`, keyed by
  account, so a later row with the same proof is placed on the same device
  without re-deriving anything. Two devices folded together by a proof that
  turns out to name both (`mergeDevices`) keep the older device's id and
  history.
- `SessionDeviceAddress` keeps every address a device has been seen at - up to
  200, oldest dropped first - with when it was first and last seen there, and
  the address a session on it moved from mid-use. The sessions list shows the
  most recent 20 and counts the rest.
- `label`, `os`, `osVersion`, `browsers`, `apps` and `countries` are written
  from the member rows each time the registry settles a device, so the list's
  search and its filters (name, system, browser, app, country, last-seen
  window) read straight off the device row instead of joining every session,
  CLI sign-in, extension and vault client it holds.
- The first, unsearched and unfiltered page of the sessions list also brings
  the registry in step with everything signed in now (`syncAccountDevices`),
  which is what places a session that signed in before devices were recorded,
  and marks a device no longer live once nothing on it is. Every other read -
  searched, filtered, or paged past the first - only reads what is already on
  record.
- The session guard calls the registry after every request
  (`trackSessionDevice` in `lib/session-guard.ts`), never waited on and never
  thrown: a session is placed when it has no device yet or what proves its
  device changed, and a session that moved address has that address kept on
  its device's history. The worst a lost write does is leave a row on a device
  of its own until the list is next read.

## Naming and joining devices

Account > Sessions lets the owner correct two things the registry got on its
own: what a device is called, and whether two rows it kept apart are actually
one machine.

- **Naming** (`nameSessionDevice`/`nameSessionDeviceAction`,
  `lib/device-sessions/device-registry.ts` and
  `app/(app)/account/sessions/actions.ts`) writes `SessionDevice.customLabel`
  and `.customLabelAt`. The screen always shows the account's own name marked
  as its own, with what Polaris detected (`detectedDeviceName`,
  `lib/device-sessions/device-name.ts`) still beside it - a name typed from a
  stolen session can never pass for what Polaris saw. Clearing it (an empty
  name) puts the detected one back. Behind the new-device gate, like every
  other change to how the account's devices read; not behind step-up, since it
  changes nothing about what a device can do.
- **Joining** (`joinSessionDevices`/`joinSessionDeviceAction`) is the one way
  two devices become one without shared proof: the source's sessions, proofs
  and addresses fold into the target (`mergeDevices`), and its proofs are
  marked `joinedByUserAt` so the screen always says a human put them there
  instead of passing them off as proof the way "The device registry" above
  decides grouping. A name either device already had survives the fold. Behind
  step-up, not just the new-device gate: folding a new device into a trusted
  one is exactly how a session that should not be here would hide among the
  familiar ones, and the owner is notified (`security.device_joined`) the same
  way as every other change that reaches another device.
- The "Same device as" picker (`pickSessionDevicesAction`) searches only the
  account's own live devices, by name, system or browser, through the same
  cursor-paged `AsyncSelect` every other large picker here uses (see CLAUDE.md
  "Lists grow").

## Paused devices stop being served

Taking over a seat under the account's signed-in cap (`session-limits.ts`
`takeOverSeat`) marks the displaced sessions paused, not signed out - but a tab
left open on a paused device must stop being fed, not keep polling or
streaming against a seat it no longer holds.

- `lib/session-cutoff.ts` is an in-memory, per-process registry of the live
  streams a session holds open. `takeOverSeat` calls `cutOffSessions` the
  moment it pauses a device, ending every stream that session already opened in
  this process; the browser's reconnect then meets the session guard again,
  which is where the refusal itself lives.
- A long-lived response registers with it through `untilShutdown(signal,
sessionId)` (`lib/shutdown.ts`), which now also aborts when the session it
  streams to is cut off - wired into every SSE/stream route (chat, mail,
  notifications, tasks, deploy projects, office, the agent session live feed,
  Polar's code board).
- A poll or a stream never claims a seat on its own and never writes to the
  seat table; a paused device, or one still waiting for one, is turned away
  (`DEVICES_IN_USE_PATH`) until it takes a seat back with a request a person
  made.

## What a block holds against, honestly

- Device ids are claims. A client that omits or forges its id is not recognized.
- Enforced: the session guard refuses any session whose claimed or recorded key
  is blocked (so an open desktop session ends at its next request, and dropping
  the header does not revive a session already recorded on that device); a
  device sign-in (CLI, Stream Deck) is refused at claim time; a device key is
  refused on use. Blocking also revokes everything the device holds.
- Not covered: a browser on the same computer (it has no machine id), a
  modified client. The confirm dialog says this and points to changing the
  password. The device in hand cannot be blocked from itself.

## Hardware lookalikes

- A device whose sessions' hardware reads as another device of the account
  (`device-sessions/device-recognition`, score at or above `RECOGNIZED_AT`) says
  so on its row, with the other device and the score. It never joins the two:
  that takes proof (`device-union`).
- The screen part is in device pixels with Chromium's page zoom taken out
  (`chromiumZoom`), so a zoomed tab still reads as its machine.
- Reach: a different font set or processor count caps a pair on purpose, and
  engines that limit font detection to system fonts, cap the processor count or
  answer generic values under fingerprinting protection report those
  differently on one machine. Those pairs show nothing; Chromium-based browsers
  among themselves, and private windows, are what it recognizes.

## Reaching past the account

"Lost or compromised device" (Account > Sessions) also reaches beyond the
reporting account, through a mark kept apart from the `deviceKey` above:

- `SessionState.browserMark` is an HMAC of a random, HttpOnly cookie
  (`lib/device-sessions/browser-mark.ts`) the middleware hands every browser
  profile that does not hold one yet; `machineMark` is the same HMAC of Polaris
  Desktop's claimed machine id. Both are per-install HMACs, never the raw
  value, so the database alone links no two accounts to a person, and only the
  strongest cookie prefix a browser can set on the current transport
  (`__Host-` over HTTPS) is believed.
- They decide nothing about blocking. They do now double as the proof the
  device registry joins rows on (see "The device registry" above) - but
  grouping and reaching are two different uses of the same mark: grouping only
  ever places rows of the _reporting_ account's own devices, while a report of
  loss reaches the _other_ accounts' sessions that carry the same mark - never
  the account's own sessions elsewhere, never a block, nothing deleted. A
  session not seen since the marks were recorded carries none and is not
  reached, which the screen says.
- The report also tells the owners and administrators of the reporter's
  organizations (at most once a day per member and organization), and lists
  the reporter's organization API tokens, readable secrets and open share
  links for review - never revoked, rotated or deleted on a guess.
  `lib/device-sessions/compromised-reach.ts` is the implementation;
  docs/incident-response.md Playbook 1 is the operator-facing procedure.

## Vouching (not shipped)

The strongest safe way to place browser and extension sessions on a device is
for Polaris Desktop to vouch for them: the extension asks the desktop's local
bridge for a short-lived, server-signed device assertion bound to the
extension's own connection, and presents it on its next request. Shipping it
needs a desktop bridge endpoint, an extension release and a server-side
nonce/assertion verifier; doing it with a bare id the extension copies would
let any local process claim the device, which is weaker than not grouping. Left
for its own round.

A narrower form of vouching shipped already, for a different purpose: the
session risk engine's extension signal. The extension asks the server itself
(not the desktop) for a short-lived statement over its own connection
(`/api/extension/session/attest`, `lib/session-risk/extension.ts`) and hands it
to the page as a positive risk signal - never a requirement, and never a probe
for any other extension. It proves the extension is live for this account; it
does not identify a device or place a session under one, so it answers none of
this page's "Vouching" gap. See docs/compliance.md "Stolen-session detection".

## Block a site/domain (not shipped)

Sessions are host-only cookies on this deployment's own names; blocking one of
your own domains per account would only lock the owner out of an address they
also use. The account network rules already block by address, country and
network. No per-domain block is added.

## Locate device (not shipped)

Needs an opt-in on the device itself with the OS location permission, a
persistent visible indicator on that device, a revocation path, and native
mobile builds (Gradle/Xcode) that cannot be produced or tested here. Shipping a
desktop-only or silent version would fall short of the bar set for it, so it is
deliberately not started. When built, the map must reuse the chat location
viewer components.
