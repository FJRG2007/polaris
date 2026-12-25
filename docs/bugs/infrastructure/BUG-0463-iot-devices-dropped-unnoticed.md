# BUG-0463: Most IoT devices left the network and Polaris neither noticed nor said why

- Area: Places, Router
- Status: Open
- Reported: 2026-12-25 (owner)
- Where: `dashboard/apps/places/src/lib/reachability.ts` (only cameras are
  watched), Router clients (`RouterClientAddress` / `RouterKnownClient`)

## Seen

- From about 11:59 UTC the Studio air conditioner (Gree) answered neither Polaris
  nor the maker's own app; the robot vacuums stopped answering too.
- Places drew "Not answering" on the air conditioner. Nobody was told.
- The owner suspected the IoT network.

## Found (read-only, from the server, 15:15 UTC)

- On `10.77.0.0/24`, 8 of the 15 leased addresses did not answer ARP from the
  server (`FAILED`): .100, .101, .105, .106, .107, .108 (four devices of one
  maker, `D8:C8:0C`), .111 and .112 (the Gree, `C0:39:37:AC:B6:54`). The rest
  (Tuya lights, .102, .109, .110, .113-.115) answered. The `10.77.1.0/24`
  clients did not answer either.
- The router still held their leases, so the client list kept showing them as
  seen (`lastSeen` is the lease read, not proof of presence).
- Polaris wrote nothing to the router that day apart from two guest-code changes
  at 12:41 and 12:45 UTC, after the drop. The automatic internet-line setup
  failed before writing (`bad record /file`). The UniFi controller logged no
  device events.

## Outcome (16:00-17:10 UTC)

- It was not power and not the network. The air conditioner was on and obeyed
  its remote; its Wi-Fi module had stopped joining. A reset and re-adding it in
  Gree+ brought it back (online in Polaris at 16:01, lease .112).
- By 17:10 the four `D8:C8:0C` devices held fresh leases (.105-.108) with
  established internet connections, and five LG speakers (`audiocast`, .117-.121)
  plus the LG TV (.116) had joined PLR_IOT.
- The router itself was read: PLR_IOT forwards to the internet (only new
  connections into the LAN are dropped, as planned), NAT masquerades out of the
  WAN list, DHCP and DNS serve `10.77.0.0/24`. Nothing on the router stopped the
  devices.

## Not established

What made several Wi-Fi modules stop joining at the same moment around 11:59.
The UniFi AP recorded no disconnect for them then; the router's Wi-Fi
registration table on that day was not kept.

## What has to change

- Places notifies when any device stops answering, not only cameras (in
  progress).
- A client that holds a lease but does not answer is not shown as present.
- When several devices on one network go quiet together, the Router app reads
  the Wi-Fi registration table and says which access point and radio they were
  on, so the cause is on screen without a terminal.
