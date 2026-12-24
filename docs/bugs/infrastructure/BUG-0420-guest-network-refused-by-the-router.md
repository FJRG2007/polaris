# BUG-0420: A second network with a captive portal is refused by the router

- Area: Router; RouterOS; Captive portal
- Status: Fixed, watching (cause inferred, not seen on the device)
- Reported: 2026-12-18 (owner)
- Where: `dashboard/apps/web/src/lib/router/portal/files.ts` (`syncPortalFiles`),
  `dashboard/apps/web/src/lib/router/equipment/routeros.ts` (`call`),
  `dashboard/apps/web/src/lib/router/equipment/unifi.ts` (`send`)

## Seen

Adding a guest network (VLAN 10, role guests, captive portal, Wi-Fi) next to an
applied trusted network and pressing Apply answered "The device refused the
request." The network stayed "Not applied yet" and nothing was logged, so the
router's reason was lost.

## Cause

Not confirmed on the device, because the reason was never recorded. The portal is
the only part of this change that no earlier apply on the install had exercised.
Its login pages are written with `/file add name=<directory>/<page>`, and the
directory was never created first. RouterOS answers 400 to a file whose directory
does not exist, and every 400 is shown as "refused". Other candidates, in order:
a bridge VLAN row for VLAN 10 that the operator already had, a Hotspot property
the router's version rejects, and a controller refusal of the guest Wi-Fi (the
last would be reported separately as a Wi-Fi failure).

## Changed

- The portal's page directory is created (`type=directory`) before its pages are
  written.
- A write the router or the controller refuses is logged server-side with the
  method, the path and the device's own reason; passwords, passphrases, scripts
  and file contents are replaced by `[hidden]`.
- Test: `test/router/portal/guest-network-on-applied.test.ts`.
