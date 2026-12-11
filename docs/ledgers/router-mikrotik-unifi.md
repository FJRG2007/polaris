# Router app: MikroTik router and UniFi access points

Ledger for managing a RouterOS v7 router and UniFi access points from the Router
app, with the home automation network driven from Places. Status per item:
`done`, `partial`, `todo`. Nothing here has been exercised against real
hardware; every row marked `done` is covered by tests against responses shaped
as the vendor documentation shows them.

## Phases

| Phase | Scope                                                                             | PR                           | Status |
| ----- | --------------------------------------------------------------------------------- | ---------------------------- | ------ |
| 1     | Connection, credentials, read-only status of router, access points and WAN        | feat/router-equipment-status | done   |
| 2     | Networks (VLANs), DHCP/DNS per network, isolation, SSIDs, IoT network from Places | -                            | todo   |
| 3     | Multi-WAN: PCC load balancing, recursive-route failover                           | -                            | todo   |
| 4     | On-demand UniFi Network Application container                                     | -                            | todo   |
| 5     | UX/UI audit of the whole Router app                                               | -                            | todo   |

## Capabilities

| Capability                                                                                           | Phase | Status | Notes                                             |
| ---------------------------------------------------------------------------------------------------- | ----- | ------ | ------------------------------------------------- |
| RouterOS REST connection (Basic auth, HTTPS with pinned certificate, HTTP only on a private address) | 1     | done   |                                                   |
| Router credentials sealed at rest                                                                    | 1     | done   | `sealText`                                        |
| Router status: model, version, uptime, CPU, memory                                                   | 1     | done   | `/system/resource`, `/system/routerboard`         |
| Ports incl. SFP+ link state                                                                          | 1     | done   | `/interface`, `/interface/ethernet`               |
| WAN status: address, gateway, route activity                                                         | 1     | done   | `/ip/address`, `/ip/route`, `/ip/dhcp-client`     |
| UniFi controller connection (standalone and UniFi OS consoles)                                       | 1     | done   |                                                   |
| Access point status: model, state, version, clients                                                  | 1     | done   | `stat/device`                                     |
| Bridge with VLAN filtering, VLAN interfaces                                                          | 2     | todo   |                                                   |
| Address, pool, DHCP server and DNS per network                                                       | 2     | todo   |                                                   |
| Firewall isolation between networks; IoT reaches only what Places needs                              | 2     | todo   |                                                   |
| Confirm-or-revert window for every router change                                                     | 2     | todo   | delayed `/execute` job holding the inverse script |
| SSIDs mapped to VLANs, WPA2/WPA3, PPSK                                                               | 2     | todo   | `rest/wlanconf`, `rest/networkconf`               |
| Band and channel settings                                                                            | 2     | todo   |                                                   |
| Home automation Wi-Fi created and managed from Places                                                | 2     | todo   |                                                   |
| PCC load balancing across fiber and Starlink                                                         | 3     | todo   |                                                   |
| Recursive-route failover with check-gateway                                                          | 3     | todo   |                                                   |
| Starlink CGNAT / IPv6 caveats surfaced on screen                                                     | 3     | todo   |                                                   |
| UniFi Network Application started when a UniFi device is added, removed when none remain             | 4     | todo   | reuses hostd compose (`HostdPorts`)               |
| Adoption across VLANs (DHCP option 43 / inform host)                                                 | 4     | todo   |                                                   |
| UX/UI audit                                                                                          | 5     | todo   |                                                   |

## Sources

- RouterOS REST API (auth, methods, `.id`, strings everywhere, 60 s limit, `/execute` jobs): https://manual.mikrotik.com/docs/developer-guides/rest-api/
- `/rest/execute` answering 200 when RouterOS rejects the script (check `ret`): https://github.com/tikoci/routeros-skills/pull/20
- UniFi controller API (login paths, `/proxy/network` prefix, `meta.rc` envelope, `cmd/devmgr`): https://ubntwiki.com/products/software/unifi-controller/api
- `wlanconf` fields (`security`, `wpa_mode`, `wpa3_support`, `wpa3_transition`, `networkconf_id`, PPSK shape): https://github.com/gunk-dev/armstrong/issues/23
- `stat/device` fields and `state` values (0 offline, 1 connected, 2 pending): https://pkg.go.dev/github.com/resnickio/unifi-go-sdk/pkg/unifi
- `networkconf` vlan-only payload and the empty-field rejection pitfall: https://github.com/paultyng/terraform-provider-unifi/issues/196
- UniFi Network Application container (MongoDB versions, ports, inform host on 8080): https://docs.linuxserver.io/images/docker-unifi-network-application/
