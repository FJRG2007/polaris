# BUG-0422: Places devices on a LAN address were not followed when they moved network

- Area: Places; Router clients
- Status: Fixed, watching
- Reported: 2026-12-18 (owner)
- Where: `dashboard/apps/places/src/lib/camera-addresses.ts`,
  `dashboard/apps/places/src/lib/camera-find.ts`,
  `dashboard/apps/places/src/lib/driver-addresses.ts`,
  `dashboard/apps/places/src/lib/address-follow.ts`,
  `dashboard/apps/web/src/lib/router/equipment/clients/table.ts`

## Seen

The owner moved his cameras from the old network (192.168.50.x) to a new VLAN
created with the Router app (10.20.0.0/24). In Places > Cameras every camera kept
its old fixed IP, read "Not answering", and he had to ask which IP to type.
Polaris already knew each device's MAC from the router's client list.

## Cause

Cameras were followed by MAC only through the host's neighbor table, which holds
only what the server itself has talked to, so a device on a network the server
holds no leg on was never found. The camera dialog gave no hint at all, and a
camera whose MAC had never been recorded (it never answered after the column was
added) had nothing to follow. Devices connected through an account (Tuya local,
Shelly, Hue bridge, Gree, Midea and every other connection with an address field)
were followed by MAC only when the owner typed a MAC in the first place; one
typed as an IP stayed on that IP for good.

## Changed

- The neighbor table apps read (`host.hostNetwork`) now also carries what the
  managed routers list as online clients (served from the clients cache, a router
  that does not answer in 4 s is left out); the host's own entries win. Every MAC
  lookup (`locateMac`, `macsAt`) and the network details use it.
- A camera that stops answering is looked for by its MAC at most once every three
  minutes; it is moved only when the new address has its RTSP or ONVIF port open.
  The move is audited (`places.camera.address-followed`) and stored on the camera
  (`addressMovedFrom`, `addressMovedAt`, additive columns), and the camera dialog
  shows "Address updated to X (it moved networks)" for a week.
- Camera dialog, Address field: when the stored address is silent and its MAC
  answers elsewhere, a one-click "Use X (found by its MAC)". With no MAC known,
  "Find it" lists devices on the reached networks with the camera's port open
  (address, MAC, maker, network), over the same bounded address list the other
  local scans use.
- Address fields holding an IP (every connection, `driver-addresses.ts`): the MAC
  is recorded after the first successful call and kept in the sealed credentials
  (`<field>@mac`); when a call finds the device silent, the MAC is looked up, the
  call repeated at the new address, and the stored address replaced on the next
  renew. Audited as `places.device.address-followed`. Existing rows backfill the
  first time the device answers.
- Nothing is written on the router.

## Verified

- Vitest: `test/home/address-follow.test.ts` (MAC normalization, new-address
  decision, throttle, notice window), `test/home/camera-rediscovery.test.ts`,
  `test/home/device-by-mac.test.ts`, `test/router/equipment/clients/table.test.ts`.
- Not exercised against a real router, VLAN, camera or the database migration; no
  container build was run.

## Kept from happening again

- A new Places device kind with an address field goes through `withAddresses`, so
  it is followed by MAC with no code of its own; one that stores an address
  outside the account fields has to follow `camera-addresses.ts`.
- MAC lookups read `host.hostNetwork`, never `/proc/net/arp` alone.
