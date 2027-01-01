# BUG-0502: A private network took the Starlink dish's address

- Area: Router, Starlink; Deploy private networks
- Status: Fixed, not verified on a server
- Reported: 2026-12-30 (owner)
- Where: `crates/polaris-hostd/src/subnets.rs`, `crates/polaris-hostd/src/dish.rs`, `crates/polaris-hostd/src/networks.rs`

## Seen

The Starlink dish was never reached: `router.starlink.state` read
`everSeen:false` with 28 misses and `StarlinkEvent` was empty. Meanwhile the
Starlink line recorded about 10 outages of 3 to 13 minutes in 3 days, none with
a cause.

## Cause

On the host, `ip route get 192.168.100.1` went to the bridge of a Deploy private
network, `polaris-net-s<id>`, label `polaris.network=private`, subnet
192.168.96.0/20. Private networks were created without a subnet, so the engine
took one from its default pools, which include 192.168.0.0/16. The dish's fixed
address falls inside that `/20`, so the request never left the host. The
dashboard is attached to private networks, so it had the range on a link of its
own.

## Changed

- Every private network is created with an explicit `/24` of 10.208.0.0/12,
  clear of the host's routes and of every other network. The same on servers
  reached over SSH.
- The host daemon asks the dish for the dashboard when the direct call fails
  (`/v1/host/dish`, the two reads only), after adding a `/32` route for
  192.168.100.1 through the default route when a bridge covers it. No network or
  container is touched.
- A network on 192.168.0.0/16 or on one of the host's LANs is made again on a
  safe subnet by the network reconcile, only when nothing of anybody's is on it
  (stopped containers included). One with a service on it is left: moving it
  means disconnecting the service, which breaks its open connections.
- The Starlink card says when the address is covered. Line outages through the
  dish carry its cause and duration.
- On the router, a `/32` to the dish goes through the Starlink line's gateway on
  its own port, so it is reached while another line carries the internet. No
  default route changes.
- Netwatch `thr-stdev` raised from its 250 ms default to the probe timeout.

## Guard

- `no_slot_of_the_pool_ever_covers_the_dish_or_a_home_range` and
  `a_lan_or_a_network_inside_the_pool_is_never_handed_out_again`
  (`subnets.rs`) fail if a network could be given the dish's range or a LAN's.
- `private-networks.test.ts` checks every slot the SSH script can ask for, and
  that it never creates a network without a subnet.

## Verified

Rust and TypeScript unit tests. Nothing was run against a container engine, the
server, the router or a dish.

## If it happens again

On the server: the route to 192.168.100.1, the subnets of the `polaris-net-`
networks, and `router.starlink.state` (`shadowed`, `misses`). On the router,
check the route to 192.168.100.1. The line is the one whose gateway's ARP entry
carries a Starlink MAC prefix (`router.starlink.ports.<router>`), is named
Starlink, or else sits behind carrier-grade NAT. Only the prefixes IEEE lists
for Space Exploration Technologies are matched, so a Starlink router whose
MAC is registered to another name is not told by it.
