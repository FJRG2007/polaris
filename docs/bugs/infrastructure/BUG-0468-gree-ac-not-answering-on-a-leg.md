# BUG-0468: An air conditioner on an isolated network shows "Not answering" while its maker's app controls it

- Area: Places, device drivers, network legs
- Status: Open, mitigated (not yet exercised on the affected unit)
- Reported: 2026-12-25
- Where: crates/polaris-hostd/src/legs.rs, dashboard/apps/web/src/lib/router/equipment/leg-service.ts, dashboard/apps/places/src/lib/drivers/gree-local.ts

## What was seen

A Gree unit on a VLAN the host holds a leg on stopped answering Polaris while
the Gree+ app kept controlling it. It had worked until that day. Resetting it
and adding it again in Gree+ brought it back for about an hour.

## Cause

Measured on the deployment: the router reaches the unit by unicast, the router's
broadcast ARP for it gets no reply, and the host's neighbor entry for it on the
leg is unresolved (INCOMPLETE), so no datagram to it ever leaves the host. Other
clients on the same leg resolve. Why this unit stopped hearing broadcast on that
day is not established: the leg code had not changed since 2026-12-22, and the
access point and the server had both restarted that morning.

## Changed

- Before anything local is dialed or scanned, the host is told the MAC of the
  clients the router lists on each leg (`POST /v1/host/legs/neighbors`, legs
  only, an address it already reaches is left alone). Applies to every driver
  that reaches devices on the local network.
- A Gree connection may carry a Gree+ account. A unit silent on the network is
  then read and commanded through Gree's cloud, and its key taken from the
  account.

## Verified, and not

Unit tests for the daemon's filtering, the entries chosen and the cloud
fallback against a fake cloud. Not exercised: the neighbor entry on the affected
host and unit, and the cloud protocol against Gree's servers.

## If it happens again

On the host, the state of the unit's address in `ip neigh` on the leg; on the
router, its ARP entry and lease; whether the access point has a multicast or
broadcast filter on that network.
