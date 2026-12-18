# Router - feature roadmap (parity with UniFi, Omada, Firewalla, OPNsense, MikroTik, Meraki, eero)

The Router app is meant to be a full replacement for each router's and access
point's own software, from a flat to an office building or an airport. Vendors
first: MikroTik RouterOS 7 and UniFi access points; later OpenWrt, pfSense and
OPNsense, TP-Link Omada. This ledger lists what the reference products offer a
person using them, what Polaris has today, and the order to close the gap.
Statuses were checked against the code on 2026-12-18; keep them updated as items
land. Only user-facing features are listed - no crypto, licensing or importers.

**Status:** Done - a user can do it from the dashboard - Partial - some of it,
the gap is named - Missing - nothing on screen. **In PR** marks work already
open on GitHub (see "Open work" below).
**Priority:** P0 (core) - P1 (high) - P2 (nice-to-have)
**Size:** S (an afternoon) - M (a day or two) - L (a week) - XL (weeks)

Paths are relative to `dashboard/apps/web/src/`: `R` is `lib/router/`, `A` is
`app/(app)/router/`. "Linux" means the Linux machine used as the router
(`R/plan.ts`); "RouterOS" means a MikroTik over REST (`R/equipment/`); "UniFi"
means the controller Polaris runs and the access points it adopts
(`R/equipment/unifi.ts`, `R/equipment/inform/`).

---

## What Polaris Router already has

Worth stating, because the base is wider than the list below suggests:

- **Two kinds of router.** A Linux machine turned into the router (lines, LANs,
  Wi-Fi through hostapd, forwards, DHCP/DNS, change confirmed or rolled back in
  120 s), and RouterOS equipment read and written over REST. Both apply through
  a reconcile that only touches Polaris-owned records and carries an undo job.
- **A UniFi controller Polaris hosts itself**, with access points adopted by
  informing Polaris directly (`R/equipment/inform/`), so a home needs no Ubiquiti
  console.
- **VLAN networks with roles** (trusted, guest, iot), DHCP pool, lease time, DNS
  servers, domain, NTP, reservations, a Wi-Fi per network, and a Polaris address
  on a network so Places reaches its devices (`R/equipment/networks.ts`).
- **Multi-WAN on RouterOS**, failover or balance, with real-internet probes
  rather than a gateway ping (`R/equipment/wan.ts`).
- **One merged client list** from DHCP, ARP, bridge hosts and access points, with
  maker, probable device kind, names, first/last seen, block, speed cap, fixed
  address, schedule restrictions and named policies (`R/equipment/clients/`).
- **A captive portal** on a guest network - register or voucher, time and data
  limits per code, live sessions, retention (`R/portal/`).
- **Sites** with routers and gateways grouped (`R/sites.ts`).

---

## 1. WAN and internet

| Feature | Status | Competitors | Where / gap |
| --- | --- | --- | --- |
| Failover between lines | Done | UniFi, Omada, OPNsense, MikroTik, Meraki | RouterOS `R/equipment/wan.ts` (recursive probe routes), Linux `R/plan.ts` `renderWanWatch` |
| Load balancing (per connection, weights) | Done | UniFi, Omada, OPNsense, MikroTik, Meraki | `R/equipment/wan.ts` |
| PPPoE | Partial | all | Linux only (`R/plan.ts` `WAN_MODES`); RouterOS lines are DHCP or static only |
| Static line + VLAN-tagged WAN | Partial | all | Linux `plan.ts`; RouterOS static only, no WAN VLAN tag |
| IPv6 (delegated prefix, dual stack) | Partial | UniFi, Omada, OPNsense, MikroTik, eero | Linux only (`R/plan.ts` `ipv6`); RouterOS side has none |
| Starlink | Partial | UniFi (as generic WAN) | CGNAT address recognised and labelled (`R/equipment/wan.ts`, `A/equipment/wan-panel.tsx`); dish status, obstruction, outage and reboot not read. **In progress** (Starlink integration, no PR yet) |
| LTE/5G backup modem | Missing | UniFi (U-LTE), Omada, Meraki, MikroTik | No modem model: signal, carrier, data cap |
| Dynamic DNS | Missing | UniFi, Omada, OPNsense, MikroTik, Firewalla | None in `R/`; Polaris has a public-IP domain feature at app level that is not wired in |
| WAN health: latency, loss, jitter graph per line | Missing | UniFi, Meraki (WAN Health), OPNsense (gateway RTT/loss) | Failover probes exist but results are not kept or shown |
| Speed test (on demand and scheduled) | Missing | UniFi, Omada, eero, Firewalla, Meraki | - |
| Outage history and uptime per line | Missing | UniFi, Meraki, eero | - |
| Port forwarding | Partial | all | Linux only (`R/plan.ts` `forwardSchema`, `A/forward-dialog.tsx`); RouterOS has none |
| UPnP / NAT-PMP, with a list of what opened | Missing | UniFi, Omada, OPNsense, eero, Firewalla | - |
| Static routes, policy-based routing | Missing | UniFi, Omada, OPNsense, MikroTik, Meraki | - |
| Smart queue / bufferbloat control (SQM) | Missing | UniFi (Smart Queues), Firewalla (Smart Queue), OPNsense (FQ-CoDel), MikroTik | Per-device cap exists (section 4); no line-level queue |
| MAC clone, MTU, custom DNS per line | Partial | all | MSS clamp and peer DNS on RouterOS lines; no MAC clone or MTU field |

## 2. Networks, VLANs, DHCP and DNS

| Feature | Status | Competitors | Where / gap |
| --- | --- | --- | --- |
| VLAN networks with subnet, gateway | Done | all | `R/equipment/networks.ts`, `A/equipment/network-dialog.tsx` |
| Roles: trusted, guest, iot isolation | Done | UniFi (Corporate/Guest/IoT), Omada, Meraki, Firewalla | `networks.ts` roles; trusted reaches iot, iot never reaches others |
| DHCP pool, lease time, domain, NTP | Done | all | `networkSchema` |
| DHCP reservations (fixed address) | Done | all | `networks.ts`, applied also from Clients |
| DNS servers handed out | Done | all | `dnsServers` |
| Port roles and per-port VLAN (trunk / access) | Done | all | `A/equipment/port-grid.tsx`, `R/equipment/port-roles.ts` |
| Rogue DHCP server detection | Partial | UniFi, Meraki, OPNsense | Probe exists on Linux (`renderDhcpProbe`); no alert, none on RouterOS |
| Local DNS records and DNS blocking | Partial | OPNsense, Firewalla, UniFi (content filter), eero | A separate Network filter app (`app/(app)/network-filter`, `lib/dns-blocker`). **Owner ask: merge into Router** |
| DHCP options (PXE, vendor, TFTP), relay | Missing | UniFi, Omada, OPNsense, MikroTik | - |
| mDNS / Bonjour reflector between VLANs | Missing | UniFi, Omada, Meraki, OPNsense | Needed for AirPlay and Chromecast across guest/iot |
| Inter-network allow rules (for example trusted to a printer VLAN) | Missing | UniFi (zones), Omada, Meraki, OPNsense | Only the three fixed roles; see section 6 |
| Link aggregation, STP, port mirroring, PoE per port | Missing | UniFi, Omada, Meraki, MikroTik | Ports are read, not configured beyond VLAN role |
| DHCP lease table with search and release | Partial | all | Merged into Clients; no release or clear lease |
| No fixed caps (networks, reservations, devices) | In PR | - | #1707 (device table, linear plan check, stepped apply). `MAX_NETWORKS = 16` and friends in `networks.ts` stand until it lands |
| Wake-on-LAN | Missing | UniFi, Omada, Firewalla, MikroTik | - |

## 3. Wi-Fi and access points

| Feature | Status | Competitors | Where / gap |
| --- | --- | --- | --- |
| SSID per network: name, WPA2/WPA3, hidden, client isolation, bands | Done | all | `networks.ts` `wifiSchema`; pushed to the controller by `applyToController` (`R/equipment/network-service.ts`) |
| Adopt an access point | Done | UniFi, Omada, Meraki | `R/equipment/inform/`, `A/equipment/add-equipment-dialog.tsx` |
| AP list: state, model, version, uptime, clients | Done | all | `A/equipment/access-points-panel.tsx`, `readDevices` |
| Wi-Fi on a Linux machine (hostapd) | Done | OPNsense, OpenWrt | `R/plan.ts` `renderAccessPoint` |
| Signal, band and AP per client | Done | all | `ApStation` in `R/equipment/clients/merge.ts` |
| Wi-Fi password breach check | Done | - | `R/wifi-breach.ts` |
| Re-apply Wi-Fi that never reached the controller | In PR | - | #1701 |
| Show Wi-Fi password, share by QR or expiring link | In PR | eero, UniFi, Google Wifi, Firewalla | #1705 |
| AP groups (which AP broadcasts which SSID) | In PR | UniFi, Omada, Meraki | #1707 (reads `apgroups`, `R/equipment/unifi.ts`) |
| Firmware status and one-click or scheduled upgrade | Missing | UniFi, Omada, Meraki, eero (automatic) | Version is shown, never changed |
| Channel, width and transmit-power plan per AP | Missing | UniFi (Channel AI), Omada, Meraki (Auto RF) | - |
| Automatic RF optimisation, DFS, spectrum view | Missing | UniFi (AirView), Meraki, Omada | - |
| Band steering, minimum RSSI, BSS transition | Missing | UniFi, Omada, Meraki | - |
| Fast roaming (802.11r/k/v), roaming history | Missing | UniFi, Omada, Meraki, eero | - |
| Wireless mesh and wireless uplink | Missing | UniFi, Omada, eero, Google Wifi | Wired adoption only |
| PoE port control and power budget | Missing | UniFi, Omada, Meraki | - |
| Per-SSID schedule (off at night) | Missing | UniFi, Omada, Meraki, eero | - |
| Per-SSID and per-client rate limit on Wi-Fi | Missing | UniFi, Omada, Meraki | Per-device cap exists on the router (section 4) |
| MAC allow/deny per SSID | Missing | UniFi, Omada, Meraki | - |
| Private pre-shared keys (a key per person or device) | Missing | UniFi, Meraki (IPSK), Omada | Fits per-person profiles (section 5) |
| WPA Enterprise with a RADIUS server | Missing | UniFi, Omada, Meraki, OPNsense | Polaris accounts could be the identity source |
| Rogue AP and wireless intrusion detection | Missing | Meraki (Air Marshal), UniFi, Omada | - |
| LED, locate (blink) and restart of an AP | Missing | UniFi, Omada, Meraki | - |
| Wi-Fi experience score per client or AP | Missing | UniFi, Meraki, eero | - |

## 4. Clients and identity

| Feature | Status | Competitors | Where / gap |
| --- | --- | --- | --- |
| One merged list of every device, paged | Done | all | `R/equipment/clients/merge.ts`, `service.ts`, `A/clients/clients-view.tsx` |
| Maker from the MAC (OUI) and private-address flag | Done | all | `clients/vendor.ts`, `oui-data.json` |
| Device kind and OS from DHCP class, host name, maker | Done | UniFi, Omada (Client Recognition), Meraki, Firewalla, eero | `clients/device-kind.ts`; no active fingerprinting or DPI |
| Names an operator gave, first and last seen | Done | all | `clients/service.ts` known store |
| Online or offline, port or AP it sits behind | Done | all | `merge.ts` |
| Block a device | Done | all | `clients/rules.ts` (`raw` drop by MAC) |
| Per-device speed cap | Done | UniFi, Omada, Meraki, Firewalla | `clients/rules.ts` simple queue |
| Fixed address from a client row | Done | all | `clients/apply.ts` |
| Named policies applied to many devices | Done | UniFi (groups), Meraki (group policies), Firewalla (device groups) | `clients/policies.ts` |
| Row menu: details, rename, block, limit, restrict | In PR | UniFi, Firewalla | #1703 |
| IP history per device | In PR | UniFi, Firewalla | #1707 (`RouterClientAddress`) |
| Clients identified from Places, Polaris sessions and Polaris apps | Missing | - | **Owner ask.** Places already reads the router (`app/(app)/places/network/home-network-view.tsx`); the reverse, naming a device by the person or phone Polaris knows, is not built |
| Device to person (owner) assignment, several MACs per person | Missing | Firewalla, eero (profiles), Meraki | Base for sections 5 and 8 |
| Presence history ("home since 18:02"), arrival and leave events | Missing | Firewalla, eero, UniFi (client history) | Last seen only |
| New-device alert and approval | Missing | Firewalla, eero, Meraki | See alerts in section 9 |
| Per-client traffic: live rate, total, top apps | Missing | UniFi, Omada, Firewalla, Meraki, eero | AP byte counter only (`ApStation.bytes`) |
| Client timeline: roams, sessions, signal | Missing | UniFi, Meraki | - |
| Notes, tags, icons per client | Partial | UniFi, Omada | Name only |
| Randomised-MAC re-linking across rotations | Missing | Firewalla, UniFi | Flagged as private, not matched |
| Wake-on-LAN, force reconnect, kick from Wi-Fi | Missing | UniFi, Omada, Meraki | - |
| Export clients (CSV) | Missing | UniFi, Meraki | - |

## 5. Parental controls and filtering

| Feature | Status | Competitors | Where / gap |
| --- | --- | --- | --- |
| Pause or block a device | Done | eero, Firewalla, UniFi | `clients/rules.ts` |
| Internet-off schedule per device or policy | Done | eero, Firewalla, UniFi, Omada | `restrictionSchema` + `firewall-time.ts` (router clock, crosses midnight) |
| Restrict to destinations only | Done | Firewalla, Meraki | `restrictionSchema` scope `destinations` |
| Domain and list blocking, safe search, schedules | Partial | Firewalla, OPNsense, eero Secure, UniFi | Network filter app (`lib/dns-blocker/rules.ts`, `safe-search.ts`, `schedules.ts`), outside Router and per DNS group, not per Router device. **Owner ask: merge into Router** |
| Category filtering (adult, social, streaming, gambling) | Partial | eero Secure, Firewalla, UniFi, Meraki | Block lists and a services registry exist (`lib/dns-blocker/services-registry.ts`); no category picker per person |
| Block DNS-over-HTTPS and rogue DNS | Missing | Firewalla (Family Protect blocks DoH and VPN), UniFi, OPNsense | The blocker uses DoH/DoT upstream only; nothing stops a device from using its own |
| Force devices through Polaris DNS (redirect port 53) | Missing | Firewalla, OPNsense, UniFi | `app/(app)/network-filter/router-dns-guide.tsx` asks the operator to set the router's DNS by hand |
| Daily time quota per device or person | Missing | eero, Firewalla, Meraki | Only windows, no minutes per day |
| Per-person profiles (devices + rules + schedule) | Missing | eero (profiles), Firewalla (Family), Meraki | Policies group devices, not people |
| Bedtime, homework mode, "extra 30 min" request | Missing | eero, Firewalla | - |
| Per-app blocking (TikTok, YouTube) | Missing | UniFi (Traffic Rules), Firewalla, Meraki (L7), Omada | Needs DPI or a domain-set registry (section 9) |
| Activity report per person | Missing | eero, Firewalla | - |

## 6. Firewall and security

| Feature | Status | Competitors | Where / gap |
| --- | --- | --- | --- |
| Isolation by role (guest, iot) | Done | UniFi, Omada, Meraki, Firewalla | `networks.ts` |
| Default-deny inbound, Polaris-owned records only | Done | all | `R/equipment/reconcile.ts`, `R/plan.ts` `renderFirewall` |
| Change confirmation and automatic rollback | Done | MikroTik (safe mode), Meraki | `ROLLBACK_SECONDS`, `reconcile.ts` `rollbackJob`; stepped by #1707 |
| Zone matrix and custom allow/deny rules | Missing | UniFi (Zone-Based Firewall), OPNsense, pfSense, MikroTik, Meraki | Only the three roles |
| Rules with schedule, logging and hit counters | Missing | UniFi, OPNsense, MikroTik, Meraki | - |
| Address and port aliases (named groups, URL tables) | Partial | OPNsense, pfSense, MikroTik | Policy address lists only (`clients/policies.ts`) |
| Intrusion detection and prevention | Missing | UniFi (IDS/IPS), OPNsense (Suricata), Firewalla (Active Protect), Meraki | - |
| Geo-IP block, per country | Missing | UniFi, OPNsense, Firewalla, Meraki | Drive links have country rules, router has none |
| Threat intelligence and reputation lists | Partial | Firewalla, UniFi, OPNsense, Meraki | `lib/dns-blocker/reputation.ts` is DNS only |
| Firewall and connection log viewer | Missing | UniFi, OPNsense, MikroTik, Firewalla | - |
| Anti-scan, DoS and brute-force protection | Missing | UniFi, Firewalla, OPNsense | - |
| Router admin exposure and credential rotation | Partial | UniFi, MikroTik | Credentials stored sealed (`R/equipment/schema.ts`); no exposure view or rotation |

## 7. Guests, hotspot and captive portal

| Feature | Status | Competitors | Where / gap |
| --- | --- | --- | --- |
| Guest network with isolation | Done | all | role `guest` |
| Captive portal: register or voucher | Done | UniFi (Hotspot), Omada, Meraki (Splash), OPNsense, MikroTik | `R/portal/`, `A/equipment/portal-dialog.tsx` |
| Voucher batches with time and data limits, validity days | Done | UniFi, Omada, OPNsense, MikroTik | `R/portal/vouchers.ts`, `voucherBatchSchema` |
| Live sessions and revoke | Done | UniFi, Omada, Meraki, OPNsense | `R/portal/service.ts` |
| Terms of use, retention of guest data | Done | UniFi, Meraki | `portalSchema` |
| Portal fix: create directory, log refused writes | In PR | - | #1702 |
| Sign in with Polaris on the portal | Missing | - | **Owner ask.** The person already has a Polaris account; their identity and limits come from it |
| Per-guest time, data and device limits | Partial | UniFi, Omada, Meraki | Per voucher: time and data (`limitMinutes`, `limitMegabytes`). Registered guests get one `sessionMinutes` only; no device-count limit, no data cap, no speed cap per guest. **Owner ask** |
| Per-guest and per-voucher speed limit | Missing | UniFi, Omada, Meraki, MikroTik | Hotspot user rate-limit not set (`R/portal/hotspot.ts`) |
| Social login (Google, Apple, Facebook), email or SMS code | Missing | UniFi (third-party), Meraki, Omada | - |
| Sponsored access (a host approves the guest) | Missing | Meraki, UniFi (third-party), Omada | Fits Polaris accounts and chat approvals |
| Branded portal: logo, colours, language | Partial | UniFi, Omada, Meraki | Text only, English and Spanish (`R/portal/pages.ts`); redirect after login supported |
| Paid access and tiers | Missing | UniFi (third-party), Omada, MikroTik | Third-party almost everywhere; low priority |
| Walled garden / pre-auth allowed sites | Partial | UniFi, Meraki, MikroTik | Polaris address only |
| Printable voucher cards, QR for the guest Wi-Fi | Partial | UniFi, Omada | Codes formatted (`formatCode`); no print layout. QR in #1705 |
| Event mode (many guests, scheduled open and close) | Missing | UniFi, Omada, Meraki | - |

## 8. VPN

| Feature | Status | Competitors | Where / gap |
| --- | --- | --- | --- |
| WireGuard nodes and profiles | Done | UniFi, OPNsense, MikroTik, Firewalla | Separate VPN app (`lib/vpn/wireguard.ts`, `app/(app)/vpn`), not inside Router |
| Remote access to the home or office LAN | Partial | UniFi (Teleport, WiFiman), Firewalla, Omada | VPN app reaches networks Polaris holds a leg on; no "this router is the VPN server" |
| Site-to-site between two routers | Missing | UniFi (Site Magic), Omada, Meraki (Auto VPN), OPNsense, MikroTik | Sites exist (`R/sites.ts`) but are not linked |
| One-click remote access (Teleport-style) | Missing | UniFi, Firewalla | - |
| Send chosen devices or networks through a VPN or exit | Missing | UniFi, Firewalla, OPNsense, MikroTik | Own exit exists in the VPN app (`lib/vpn/own-exit.ts`) |
| Router as OpenVPN/L2TP/IPsec server | Missing | UniFi, Omada, OPNsense, MikroTik | Low priority: WireGuard covers it |
| VPN client on the router | Missing | UniFi, Omada, OPNsense, MikroTik | - |

## 9. Traffic and monitoring

| Feature | Status | Competitors | Where / gap |
| --- | --- | --- | --- |
| Port state and counters | Done | all | `R/ports.ts`, `R/read.ts`, `A/equipment/port-grid.tsx` |
| DNS insights and query log | Partial | Firewalla, OPNsense, eero | Network filter (`app/(app)/network-filter/dns-insights.tsx`, `log-section.tsx`) |
| Equipment health: CPU, memory, temperature | Partial | UniFi, MikroTik, Omada | Uptime and version only |
| Per-client live throughput and totals | Missing | UniFi, Omada, Meraki, Firewalla, eero, MikroTik (Torch) | - |
| Per-network and per-line throughput graphs | Missing | all | - |
| Application and category identification (DPI) | Missing | UniFi (Traffic Identification), Meraki, Omada, Firewalla, OPNsense (Zenarmor) | RouterOS has no DPI; needs flow export or DNS-based mapping first |
| Top talkers, top apps, top destinations | Missing | UniFi, Meraki, Firewalla, Omada | - |
| Monthly data usage and caps per line | Missing | UniFi, Firewalla, eero | Needed for Starlink and LTE plans |
| Alerts: line down, AP offline, new device, rogue DHCP, high usage | Missing | UniFi, Meraki, Omada, Firewalla, eero | Polaris has `watch` alarms for servers; none for router equipment |
| Reports and weekly digest | Missing | Firewalla, eero, Meraki, UniFi | - |
| Syslog and flow export, SNMP | Missing | OPNsense, MikroTik, Meraki, Omada | Needed by offices that keep their own monitoring |

## 10. Topology, sites and fleet

| Feature | Status | Competitors | Where / gap |
| --- | --- | --- | --- |
| Sites: group routers, move, rename | Done | UniFi, Omada, Meraki | `R/sites.ts`, `R/sites-service.ts`, `A/sites/` |
| Gateways reported by servers join a site | Done | - | `reportGateway` in `sites-service.ts` |
| Fleet-scale lists (thousands of devices and networks) | In PR | Meraki, Omada | #1707 |
| Topology map (router, switches, APs, clients) | Missing | UniFi, Omada, Meraki, MikroTik (The Dude) | Port and bridge data needed is already read |
| Floor plan with AP placement and heat map | Missing | UniFi, Omada, Meraki | - |
| Cross-site dashboard (health of every site on one screen) | Missing | UniFi (Site Manager), Omada, Meraki | - |
| Roles per site (a technician sees only one site) | Missing | UniFi, Omada, Meraki | Router is administrator-only (`A/layout.tsx`) |
| Templates and bulk apply (same SSID on forty sites) | Missing | Meraki, Omada, UniFi | - |
| Inventory of equipment with model, serial, warranty | Missing | Meraki, UniFi | - |

## 11. Backup, config history and automation

| Feature | Status | Competitors | Where / gap |
| --- | --- | --- | --- |
| Saved plan per router | Done | - | `routerPlanKey` (`R/plan.ts`) |
| Config history with diff and restore a past version | Missing | UniFi, Meraki (change log), OPNsense (config history), MikroTik | - |
| Scheduled backup of the router's own config | Missing | UniFi, OPNsense, MikroTik, Omada | - |
| Replace a dead router: restore onto a new one | Missing | UniFi, OPNsense, MikroTik | Plans are Polaris-side, so most of the data exists |
| Audit log: who changed what | Missing | Meraki, UniFi, Omada | - |
| Polaris automations and MCP tools for the router | Missing | Firewalla, Meraki (API), UniFi (API), MikroTik (REST) | Not exposed to automations or the assistant |
| Public API and webhooks | Missing | UniFi, Meraki, Omada | - |
| Chat commands (block this device, make a guest code) | Missing | Firewalla, eero | Rides on the automations row above |

---

## Vendor coverage

| Vendor | Today | Next |
| --- | --- | --- |
| MikroTik RouterOS 7 | Networks, VLANs, DHCP, multi-WAN, per-device rules, Hotspot portal, ports | PPPoE, IPv6, port forwards, firewall rules, WireGuard, queues, backup |
| UniFi access points (own controller) | Adopt, SSID push, client list | AP groups (#1707), firmware, RF, band steering, PoE, mesh |
| Linux machine | Full plan, Wi-Fi, PPPoE, IPv6 | Parity with the RouterOS rows above |
| OpenWrt | - | Same plan model as Linux; needs a transport |
| pfSense, OPNsense | - | Firewall, IDS, aliases, captive portal, gateways |
| TP-Link Omada | - | Controller API; mirrors the UniFi path |

---

## Open work

| PR | What | Rows it closes |
| --- | --- | --- |
| #1701 | Re-apply saved Wi-Fi that never reached the controller | Wi-Fi re-apply |
| #1702 | Portal directory fix, refused-write logging | Guest portal reliability |
| #1703 | Clients row menu, internet side hidden, main network named | Clients row menu |
| #1705 | Show Wi-Fi password, share by QR or expiring link | Password and share |
| #1707 | No fixed caps, AP groups, IP history tables | Caps, AP groups, IP history, fleet scale |
| - | Starlink integration (in progress, no PR yet) | Starlink |

Owner asks tracked here: Network filter merged into Router (sections 2, 5);
Sign in with Polaris on the guest portal with per-guest time, data and device
limits (section 7); client identification from Places, sessions and Polaris
apps (section 4); no fixed caps (#1707).

## Design rules for everything below

- The operator never opens a terminal (see `CLAUDE.md`): every setting has a
  working default in code, and a feature works on the router an install already
  has.
- Every change keeps the confirm-or-undo window. A Polaris restart never cuts the
  network: routers and APs run alone.
- Read without blocking: the screen paints, the router answers behind it
  (stale-while-revalidate, as the Clients list does).
- Nothing has a fixed product cap; only the host's resources limit it.

---

## Suggested implementation order

Each unit is meant to fit one PR. Prefer items that reuse what is already read.

1. **Land the open PRs** (#1701, #1702, #1703, #1705, #1707) - nothing below
   should start on the same files before they merge.
2. **Alerts for equipment** - line down, AP offline, new device, over usage,
   through the existing notification path (S-M). Unlocks most monitoring rows.
3. **Starlink line status** (dish state, obstruction, outage) on the WAN panel,
   finishing the in-progress work (M).
4. **WAN health history and speed test** - keep probe latency and loss per line,
   graph it, on-demand and scheduled speed test (M).
5. **PPPoE and IPv6 on RouterOS lines** - brings RouterOS to the Linux level (M).
6. **Port forwards on RouterOS**, same dialog as Linux (M).
7. **Per-client traffic**: live rate and totals per device from RouterOS
   (accounting or queue counters) and AP bytes (M).
8. **Clients identified from Polaris**: link a device to a person through
   Places, sessions and apps; show the name and avatar (M).
9. **Sign in with Polaris on the guest portal**, with per-guest time, data and
   device limits and a per-guest speed cap (L).
10. **Merge Network filter into Router**: DNS rules per client and policy, one
    place for schedules (L).
11. **Per-person profiles and daily time quotas**, on top of 8 and 10 (L).
12. **Force Polaris DNS and block DoH/DoT bypass** (redirect port 53, deny known
    DoH endpoints) (M).
13. **Config history, diff and restore, scheduled router backups** (M).
14. **UniFi firmware status and upgrade, AP restart and locate** (M).
15. **Channel, width and power per AP, band steering and minimum RSSI** (L).
16. **Per-SSID schedule, rate limit and MAC filter** (M).
17. **Topology map** from the bridge, port and AP data already read (L).
18. **Firewall rules between networks** (zone matrix) with logging and hit
    counters (L).
19. **Geo-IP block and threat lists on the router** (M).
20. **WireGuard on the router**: remote access and site-to-site between sites (L).
21. **Roles per site and a cross-site dashboard** (L).
22. **Router tools for automations and the assistant** (M).
23. **IDS/IPS** where the vendor offers it, OPNsense first (XL).
24. **DPI, top apps and per-app blocking** (XL).
25. **New vendors**: OpenWrt, then OPNsense/pfSense, then Omada (XL each).

---

## Sources

Product pages and documentation read on 2026-12-18. Search snippets for a few
products were thin; where a feature rests on general product knowledge, it is
said below.

- UniFi: [Network 9.0](https://blog.ui.com/article/unifi-network-9-0-built-to-scale), [Network 11](https://blog.ui.com/article/introducing-unifi-network-11), [Zone-Based Firewall review](https://www.storagereview.com/review/unifi-network-9-0-92-early-access-zone-based-firewall-in-action), [Traffic and Device Identification](https://help.ui.com/hc/en-us/articles/115003173168), [Hotspot and vouchers](https://help.ui.com/hc/articles/115000166827), [Channel AI and AirView](https://help.ui.com/hc/en-us/articles/37367741854743)
- TP-Link Omada: [Controller user guide](https://tp-link.com/us/user-guides/omada-sdn-software-controller/chapter-4-configure-the-network-with-omada-sdn-controller.html), [Band steering](https://tp-link.com/support/faq/2092), [Client Recognition](https://community.tp-link.com/en/home/kb/detail/412920), [Wireless load balancing](https://support.omadanetworks.com/id/document/119785/), [Monitoring the wireless network](https://tp-link.com/us/configuration-guides/monitoring_and_managing_wireless_network_via_omada_controller)
- Firewalla: [Feature help](https://help.firewalla.com/hc/en-us/sections/115000949433-Features), [Family Protect, Smart Queue, Active Protect](https://help.firewalla.com/hc/en-us/articles/360040091853), [Firewalla Gold review](https://www.itpro.com/uk/hardware/firewalla-gold-review-an-impressive-range-of-network-security-measures)
- OPNsense and pfSense: [OPNsense features whitepaper](https://opnsense.org/files/OPNsense-Whitepaper-features.pdf), [documentation](https://docs.opnsense.org/intro.html), [Zenarmor](https://www.zenarmor.com/docs/network-security-tutorials/why-migrate-from-pfsense-to-opnsense)
- MikroTik: [Software specifications](https://help.mikrotik.com/docs/display/ROS/Software+Specifications), [Upgrading to v7](https://help.mikrotik.com/docs/display/ROS/Upgrading+to+v7). WinBox, WebFig, Torch, Netwatch and The Dude rows rest on the RouterOS manual and general product knowledge: the search returned nothing on them, so confirm before building.
- Cisco Meraki: [Group policies](https://documentation.meraki.com/Platform_Management/Dashboard_Administration/Operate_and_Maintain/How-Tos/Creating_and_Applying_Group_Policies), [Layer 7 firewall rule](https://documentation.meraki.com/Platform_Management/Dashboard_Administration/Design_and_Configure/Configuration_Guides/Routing_and_Firewall/Creating_a_Layer_7_Firewall_Rule), [Wireless security and Air Marshal](https://documentation.meraki.com/Architectures_and_Best_Practices/Meraki_Wireless_for_Enterprise_-_Security), [Air Marshal datasheet](https://meraki.cisco.com/product-collateral/air-marshal-datasheet/?file)
- eero and Google Wifi: [eero Secure guide](https://blog.eero.com/eero-secure-guide/), [Parental controls](https://blog.eero.com/stay-connected-and-protected-with-eeros-parental-controls/), [Secure upgrades](https://www.imore.com/eero-secure-upgrades-add-data-monitoring-advanced-filters-and-more). Google Wifi rows rest on general product knowledge; the search returned nothing on it.
- Captive portal practice: [Art of WiFi for UniFi](https://artofwifi.net/captive-portal-software-for-unifi), [Sponsored access](https://artofwifi.net/blog/sponsored-guest-wifi-access-unifi-how-it-works)
- Not found by search, so the competitor column rests on product knowledge: UniFi Teleport, Site Magic and Insights; Omada SSID scheduling.
