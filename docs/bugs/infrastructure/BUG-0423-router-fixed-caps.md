# BUG-0423: The Router app had fixed product caps (16 networks, 64 access points, 2048 devices)

- Area: Router; Equipment; UniFi
- Status: Fixed, watching
- Reported: 2026-12-18 (owner)
- Where: `dashboard/apps/web/src/lib/router/equipment/` (`networks.ts`, `schema.ts`,
  `inform/service.ts`, `clients/*`, `reconcile.ts`, `network-service.ts`),
  `dashboard/apps/web/src/lib/router/plan.ts`, `sites.ts`

## Seen

Polaris refused a seventeenth network, a sixty-fifth access point, a seventeenth
piece of equipment; forgot the oldest unnamed devices past 2048 per router; and
could not give one Wi-Fi network to part of a building's access points. The owner's
decision (2026-12-18): no fixed product caps, only the host's resources limit it;
the target is an office building or an airport.

## Cause

Limits sized for a home ("a household, not a fleet") sat in schemas and stores.
Behind several of them the design did not scale either: the known devices of a router
were one JSON `Setting` row rewritten whole on every read, the network plan check
compared every network with every earlier one (quadratic), and a change without
`lists` was applied under a single undo window however many operations it held.

## The caps, classified

(a) is a protocol or hardware maximum and stays; (b) bounds one request or one
scan and stays, set far above any site and tied to a real limit where there is one;
(c) was a product number and is lifted.

| Cap | Was | Now | Class |
| --- | --- | --- | ----- |
| `MAX_NETWORKS` (plan) | 16 | 4093 (VLAN ids 2 to 4094, IEEE 802.1Q) | a |
| `MAX_DNS_SERVERS` | 4 | 63 (DHCP option 6 holds 255 bytes) | a |
| Wi-Fi networks per UniFi access point | not shown | 8, shown as a warning with its reason, per access point once groups are used | a |
| `MAX_STATIONS` (one inform), `MAX_PORTS`, packet and inflate byte limits | unchanged | unchanged | a / b |
| `MAX_PLAN_PORTS` | 32 | 1024 | b |
| `MAX_RESERVATIONS` (network) | 64 | 65,534 (hosts of a /16) | b |
| `MAX_AP_GROUPS` (new) | - | 1024 | b |
| `MAX_WAITING` (devices waiting for adoption) | 32 | 1024 | b |
| `MAX_CLAIMS` (adoptions in flight) | 8 | 256 | b |
| `MAX_SWEEP`, `MAX_PROBED` (one discovery scan) | 512, 64 | unchanged: they bound the time of one scan | b |
| `MAX_RAW_RULES`, `MAX_QUEUES`, `MAX_BLOCKED`, `MAX_LIMITED` (what one apply writes) | 1024, 256, 256, 128 | 100,000, 50,000, 20,000, 20,000 (safety ceilings) | b |
| `MAX_POLICIES`, `MAX_POLICY_LIMITED`, `MAX_MEMBERS`, `MAX_ADDRESSES` | 32, 96, 20,000, 16 | 1024, 20,000, 100,000, 64 | b |
| `MAX_EQUIPMENT` | 16 | 4096 | b |
| `MAX_DEVICES` (adopted access points) | 64 | 20,000 | b |
| `MAX_WANS` (equipment lines), plan `MAX_WANS`, `MAX_LANS` | 8, 4, 16 | 256, 64, 1024 | b |
| plan `MAX_FORWARDS`, `MAX_RESERVATIONS`, `MAX_CLIENTS` (Linux router) | 64, 256, 2000 | 10,000, 65,534, 65,536 | b |
| `MAX_SITES`, `MAX_MEMBERS`, `MAX_GATEWAYS`, `MAX_PLANS` (sites) | 32, 256, 64, 64 | 4096, 65,536, 4096, 4096 | b |
| `MAX_UNIFI_DEVICES`, `_WLANS`, `_NETWORKS` (one controller read) | 2000, 256, 512 | 50,000, 4096, 8192 | b |
| `MAX_KNOWN` (devices kept per router) | 2048 | removed: one table row per device | c |

## Changed

- **Known devices** move from the `router.equipment.clients.<id>` JSON row to
  `RouterKnownClient` (unique per router and MAC) plus `RouterClientAddress`, the
  addresses a device held with first and last time seen (its IP history). Additive
  migration `20290327000000_router_known_clients`. The old row is copied in on the
  first read of a router, only for devices the table lacks, and removed once the
  copy is in; one that cannot be read is left where it is. Writes are one statement
  per 2000 devices. Unnamed devices and addresses unseen for 400 days are forgotten
  (once a day), so the table has an end. `pageKnown` pages the table with a
  `(lastSeen, id)` cursor and filters in the query.
- **Network plan check** is linear: VLAN, id, port and DHCP reservation clashes use
  sets, and subnet overlap looks each subnet up among the earlier ones' own and
  enclosing subnets. Plans of thousands of networks validate in milliseconds.
- **Apply** is cut in order into steps of 100 operations, each under its own undo
  window (`inSteps`, used when a state names no `lists`; states with `lists` keep
  `inBatches`). Unchanged networks still make no operation.
- **Access point groups**: a Wi-Fi network can be broadcast on named UniFi AP groups
  (`wifi.apGroups`). Empty is every access point, exactly as before: an existing
  network is not touched, and one that is moved back to none is put on the default
  group again. The Wi-Fi dialog offers the choice when the controller has groups.
  The Wi-Fi page warns when one access point is asked for more than 8 networks.

## Verified

- Vitest, related files only: `networks-scale.test.ts` (more than 16 networks,
  steps fit the window and keep order, unchanged networks make no operation, one
  undo job per step), `clients/service.test.ts` (5000 devices paged by cursor,
  filters, backfill from the old row, unreadable old row kept, table wins over the
  old row, address history), `ap-groups.test.ts` (default unchanged, groups sent,
  back to all, parsing of old plans).
- Not exercised: a real database (the migration SQL and the bulk address statement
  were not run; the tests use an in-memory stand-in), a real RouterOS, a real UniFi
  controller, the container build. The generated Prisma client in this checkout is
  older than the schema, so typechecking the new store waits for `prisma generate`.

## Kept from happening again

- A limit is a protocol or hardware maximum, or a bound on one request; it is never
  a guess at how big a site is. Say which in a comment beside the constant.
- Anything kept per device is a row, not a field of a document rewritten whole.
- A schema check over a list compares with sets or by lookup, never each item with
  every earlier one.
