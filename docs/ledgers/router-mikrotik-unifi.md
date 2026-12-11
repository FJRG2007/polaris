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
| 4 | On-demand UniFi Network Application container | feat/router-unifi-controller | done (partial: see rows) |
| 5 | UX/UI audit of the whole Router app | feat/router-ux-audit | done (see row) |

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
| UniFi Network Application started when the operator adds it, taken down when it is removed | 4 | done | Router > Equipment > Run UniFi controller here; `HostdPorts.composeUp/composeDown` under `polaris-unifi`; started in the background, the card follows it; data volumes kept on removal so adding it again needs no new setup |
| Compose project registered with the reaper | 4 | done | `unifi-controller` in `polaris-sidecars.ts`; removed by the reaper when no longer wanted (a removal whose take-down never reached the daemon); turned off from the security scans' image list through the Router action |
| MongoDB 7.0 pinned, init script base64 | 4 | done | `mongo:7.0.50` and application `10.6.109`, both by digest; script decoded by the container's shell into `/docker-entrypoint-initdb.d`; no control character in env or command (asserted) |
| x86-64 without AVX refused up front | 4 | done | MongoDB 5+ needs AVX; `/proc/cpuinfo` read before anything is downloaded |
| First-run administrator | 4 | partial | No documented setup API (none of the sources below has one), so Polaris does not drive the setup page. It generates the credentials, keeps them sealed (`sealText`), and the card shows the link, the steps and the credentials with copy buttons; it polls `/status` and a sign-in, and lists the controller the moment that account signs in. Wizard wording per version not verified on a live controller |
| Inform host set to this machine | 4 | done | after the first sign-in: `super_identity.hostname` = LAN address, `super_mgmt.override_inform_host` = true, through `get/setting` and `set/setting/<key>/<id>` |
| Adoption across VLANs (DHCP option 43) | 4 | done | `/ip/dhcp-server/option` `polaris-unifi` code 43 = `0x0104` + controller IPv4 on every Polaris DHCP network but the guest one; IoT networks may reach a controller elsewhere on 8080/tcp and 3478/udp. Caveat: removing the controller and applying removes the option before the networks drop it; if RouterOS refuses that, the change is undone at once and said so |
| UX/UI audit | 5 | done | Every failed read on both tabs and /places/network says why with a Try again button, and no longer leaves a skeleton up forever; a networks draft names the network and the clash (VLAN, subnet, port, duplicate, second home automation network) before Apply, which stays disabled until fixed; a network name opens its editor; the network dialog submits with Enter; a line weight is a 1-10 select instead of a field that snapped while typing. No button was removed or regrouped. Not rendered in a browser here |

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
- No documented first-run setup API; deployment roles for the application leave the setup page to a person: https://github.com/tigattack/ansible-role-unifi-network-application
- `/status` answered without signing in, `meta.up`: https://ubntwiki.com/products/software/unifi-controller/api
- Settings sections `super_mgmt.override_inform_host` and `super_identity.hostname`, `get/setting` and `set/setting/<key>/<id>`: https://github.com/Art-of-WiFi/UniFi-API-client/discussions/154 and https://github.com/Art-of-WiFi/UniFi-API-client/blob/master/src/Client.php
- Option 43 value (`0x0104` + IPv4 in hex), `/ip dhcp-server option` with `code=43` and the network's `dhcp-option`, inform port fixed at 8080: https://solariz.de/posts/20/unifi_l3_adoption_with_dhcp_option_43_on_pfsense_m/
