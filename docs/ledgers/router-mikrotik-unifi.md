# Router app: MikroTik router and UniFi access points

Ledger for managing a RouterOS v7 router and UniFi access points from the Router
app, with the home automation network driven from Places. Status per item:
`done`, `partial`, `todo`. Nothing here has been exercised against real
hardware; every row marked `done` is covered by tests against responses shaped
as the vendor documentation shows them.

## Phases

| Phase | Scope | PR | Status |
| --- | --- | --- | --- |
| 1 | Connection, credentials, read-only status of router, access points and WAN | feat/router-equipment-status | done |
| 2 | Networks (VLANs), DHCP/DNS per network, isolation, SSIDs, IoT network from Places | feat/router-equipment-networks | done (partial: see rows) |
| 3 | Multi-WAN: PCC load balancing, recursive-route failover | feat/router-equipment-networks (same PR as 2: one reconciler owns the rule order of both) | done |
| 4 | On-demand UniFi Network Application container | - | todo |
| 5 | UX/UI audit of the whole Router app | - | todo |

## Capabilities

| Capability | Phase | Status | Notes |
| --- | --- | --- | --- |
| RouterOS REST connection (Basic auth, HTTPS with pinned certificate, HTTP only on a private address) | 1 | done | |
| Router credentials sealed at rest | 1 | done | `sealText` |
| Router status: model, version, uptime, CPU, memory | 1 | done | `/system/resource`, `/system/routerboard` |
| Ports incl. SFP+ link state | 1 | done | `/interface`, `/interface/ethernet` |
| WAN status: address, gateway, route activity | 1 | done | `/ip/address`, `/ip/route`, `/ip/dhcp-client` |
| UniFi controller connection (standalone and UniFi OS consoles) | 1 | done | |
| Access point status: model, state, version, clients | 1 | done | `stat/device` |
| Bridge with VLAN filtering, VLAN interfaces | 2 | done | filtering switched on last, after every VLAN exists |
| Address, pool, DHCP server and DNS per network | 2 | done | router is gateway and DNS; `allow-remote-requests` turned on |
| Firewall isolation between networks; IoT reaches only what Places needs | 2 | done | IoT: Polaris host + DNS/DHCP (+ internet if allowed); guest: internet only; new connections only |
| Confirm-or-revert window for every router change | 2 | done | inverse script started as a delayed `/execute` job, canceled after a fresh connection reads the router; failure half-way undoes at once |
| SSIDs mapped to VLANs, WPA2/WPA3, PPSK | 2 | partial | SSID + vlan-only network + WPA2/WPA2-WPA3/WPA3 done; PPSK not written: its field shape is only reported, not documented |
| Band and channel settings | 2 | todo | no documented field found for bands or per-radio channels; not written rather than guessed |
| Home automation Wi-Fi created and managed from Places | 2 | done | Places > Home network (`/places/network`) |
| PCC load balancing across fiber and Starlink | 3 | done | `src-address` classifier (one device, one line), weights, local ranges excluded, marked connections kept off FastTrack |
| Recursive-route failover with check-gateway | 3 | done | probe /32 per line (scope 10), default via probe (target-scope 11, check-gateway=ping); DHCP lines keep the probe route on the lease gateway via the client script |
| Starlink CGNAT / IPv6 caveats surfaced on screen | 3 | partial | CGNAT detected (100.64.0.0/10) and explained; IPv6 per line not managed |
| UniFi Network Application started when a UniFi device is added, removed when none remain | 4 | todo | reuse `HostdPorts.composeUp/composeDown` (as `backup-access` does); register the project in `packages/deploy/src/polaris-sidecars.ts` so the reaper keeps it; MongoDB 7.0 pinned + init script passed base64 (hostd refuses control characters in env); first-run admin wizard has no documented API |
| Adoption across VLANs (DHCP option 43 / inform host) | 4 | todo | option 43 = `0x0104` + controller IPv4 on the access points' management network |
| UX/UI audit | 5 | todo | |

## Sources

- RouterOS REST API (auth, methods, `.id`, strings everywhere, 60 s limit, `/execute` jobs): https://manual.mikrotik.com/docs/developer-guides/rest-api/
- `/rest/execute` answering 200 when RouterOS rejects the script (check `ret`): https://github.com/tikoci/routeros-skills/pull/20
- UniFi controller API (login paths, `/proxy/network` prefix, `meta.rc` envelope, `cmd/devmgr`): https://ubntwiki.com/products/software/unifi-controller/api
- `wlanconf` fields (`security`, `wpa_mode`, `wpa3_support`, `wpa3_transition`, `networkconf_id`, PPSK shape): https://github.com/gunk-dev/armstrong/issues/23
- `stat/device` fields and `state` values (0 offline, 1 connected, 2 pending): https://pkg.go.dev/github.com/resnickio/unifi-go-sdk/pkg/unifi
- `networkconf` vlan-only payload and the empty-field rejection pitfall: https://github.com/paultyng/terraform-provider-unifi/issues/196
- Recursive failover (host routes scope 10, defaults target-scope 11, check-gateway=ping): https://manual.mikrotik.com/docs/high-availability-solutions/load-balancing/failover-wan-backup/
- PCC per routing table with recursive gateways resolved in `main` (`<probe>@main`), and PCC with FastTrack pitfall: https://gist.github.com/marfillaster/7a136ea826815ac22f2849e099a1c6a1 and https://ashimov.com/posts/mikrotik-multi-wan/
- UniFi Network Application container (MongoDB versions, ports, inform host on 8080): https://docs.linuxserver.io/images/docker-unifi-network-application/
