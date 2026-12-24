# BUG-0172: With the domain down, the banner offered the local address instead of switching to it

- Area: Connection banner (web), every screen
- Status: Fixed (a real LAN switch not yet observed on the owner's network)
- Reported: 2026-12-01 (owner, several times that day: the public domain, reached
  through the relay, stopped answering; the yellow "Can't reach Polaris" banner
  offered "Open on your network" as a link and nothing moved by itself; also seen
  yellow during an update)

## Seen

When the public domain stopped answering, the yellow banner appeared with an
"Open on your network" link. The tab stayed on the dead domain until the link was
clicked, and nothing ever took it back to the domain once the domain answered
again. During an update started on another device (or by the schedule), the same
yellow "Can't reach Polaris" showed instead of "Polaris is updating".

## Cause

1. The automatic move existed, but only for an address the page had proven by
   fetching its LAN name (`lan-<ip>.<base>`). The LAN name resolves to a private
   address, and since Chrome 142 a page on a public address reaches the local
   network only after the reader allows it (Local Network Access,
   https://developer.chrome.com/blog/local-network-access). The proof was fired on
   its own during the outage with a 3 s limit, so the permission prompt either
   went unanswered or was cut off; the LAN name never proved itself and the
   banner fell back to offering the local-certificate address (`192.168.x.x`)
   unproven - a link, never a move.
2. Nothing went back: a tab on the local address had no way to know it had been
   moved there, and nothing asked the domain again.
3. A single unanswered probe counted as an outage, with no hysteresis.
4. "Updating" was known only to the device that pressed Update
   (`localStorage` mark from the Updates screen).

## Changed

- `lib/address-failover.ts` (new, pure): the rules. Away after 2 unanswered probes
  and at least 5 s of silence, only to a proven address the tab holds a handoff
  ticket for, never during an update, never inside the desktop app (it moves its
  own window), and only when `safeToReload()` - otherwise it holds and says so.
  Back after the domain answered as this Polaris (signed challenge) 3 checks in a
  row, 10 s apart, again only when nothing would be lost. Reads Chrome's
  `local-network` permission (never the legacy name, per Chrome's guide).
- `components/connection-banner.tsx`: says "Switching to your local network..."
  (or "...once your changes are saved", with "Switch now"); on the local address
  says "Connected through your local network while <domain> is unreachable", with
  "Stay here" as the override, and "Back on <domain>" after the return. While the
  browser's permission is still open it offers "Switch automatically" (a click, so
  Chrome may ask; the answer is kept and every later outage moves by itself);
  when it is denied it says where to allow it.
- `lib/local-address.ts`: a move names where it came from in the URL fragment
  (`#polaris-moved=<origin>`, never sent to a server, only kept when it is one of
  this Polaris's own addresses); `findLocalAddress({ ask })`; `answersAsThisPolaris`;
  `movedFrom` / `stayHere`; `hasLanName`. The desktop app's `#polaris-carry=`
  fragment still reads as before.
- `public/offline.html`: its signed-in move carries the same marker, so a tab it
  moves goes back by itself too.
- `lib/reachability.ts`: counts unanswered probes in a row and when the silence
  began.
- `/api/version` answers `updating` while an accepted update has not landed
  (`updateUnderway`, read at most every 5 s and never waiting more than 400 ms on
  the database); every tab keeps it (`noteServerUpdating`), so the silence of the
  rollover reads "Polaris is updating" on every device.

## Verified

- `test/lib/address-failover.test.ts`, `test/components/connection-banner.test.tsx`
  (both directions, hysteresis, unsaved work, whole server down, updating from the
  server, permission prompt and denied), `test/lib/local-address.test.ts`,
  `test/lib/reachability.test.ts`, `test/app/offline-page.test.ts`,
  `test/updates/update-timing.test.ts`, `test/updates/update-underway.test.ts`.
- Banner states rendered in headless Chrome at 360 px and 1280 px, en-US and es-ES.
- From the owner's LAN, `lan-192-168-1-142.<base>` resolves to the LAN address,
  serves a publicly trusted certificate and answers the challenge preflight
  (`Access-Control-Allow-Origin: *`), so the proof can succeed once the browser
  allows the local network.

## Not verified

A real domain outage with a browser on the LAN switching over and back: it needs
the relay or the line to drop. The first outage after this ships asks once for
Chrome's local network permission ("Switch automatically") unless it was already
granted.
