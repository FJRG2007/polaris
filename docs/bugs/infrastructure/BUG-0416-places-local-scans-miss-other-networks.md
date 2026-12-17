# BUG-0416: Places local scans only looked through the server's own network

- Area: Places; Router legs
- Status: Fixed, watching
- Reported: 2026-12-17 (owner)
- Where: `dashboard/apps/places/src/lib/integrations/lan-unit.ts` (`subnetTargets`),
  `dashboard/apps/web/src/lib/router/equipment/leg-service.ts` (`legNetworks`),
  `dashboard/apps/places/src/lib/device-accounts.ts` (`discoverUnits`)

## Seen

Devices on another network Polaris had joined (a second Wi-Fi, a VLAN for
lights, another floor's access point) never showed up under "Found on your
network" for Gree, Philips air purifiers or Hue, and Midea, Tuya (local) and
MAC lookups could not find a unit that had moved there. Only cameras were found
on those networks.

## Cause

Every local scan took its targets from `subnetTargets()`, which was the
server's own /24 only. The legs (VLAN interfaces the host daemon holds, see
`crates/polaris-hostd/src/legs.rs`) were reachable for a datagram or a
connection to one address, but only the camera probe knew about them, and it
reaches them through the daemon's multicast probe. Gree and Midea scan by
broadcast and per-address UDP; the broadcast cannot leave the container, and
nothing told the per-address scan which other networks exist.

## Changed

- `host.networkLegs.legNetworks()` returns the host's legs as CIDRs, read from
  the daemon's existing `GET /v1/host/legs`. No daemon change.
- `subnetTargets()` adds every address of every leg network (not the server's
  own on it); a leg wider than a /24 is looked through on the /24 around the
  server's own address on it, so each leg costs a scan what the server's own
  network does. Gree, Midea, Philips CoAP, Hue, Tuya local and the MAC lookup all
  use it, so each now covers the legs. Limited edition, old daemon or no leg:
  the same targets as before.
- The units a scan finds carry `network` (the leg's CIDR, VLAN, and the name
  the router's network plan gives it) when they are on a leg, and the "Found
  on your network" row shows that name, or "VLAN n" where no plan names it,
  with the CIDR on hover.

## Verified

- Vitest: `apps/web/test/home/scan-legs.test.ts` and the leg case in
  `midea-lan.test.ts` (both fail without the change).
- Not exercised against a real router, daemon or device; the container build
  was not run.

## Kept from happening again

- A scan takes its addresses from `subnetTargets()`, never from the server's
  own address; a new local scan that builds its own list skips the legs.
- Broadcast and multicast cannot leave the container: a protocol that needs
  one has to go through the daemon (`probeLegs` is the only such call today).
