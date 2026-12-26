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
- **Alerts** for a line or access point that drops, a new device on a network
  (chosen per network), a router Polaris cannot reach, and a change a router
  refused - debounced and rate-limited, through the ordinary notification
  catalog (`R/alerts/`).

---

## 1. WAN and internet

| Feature                                          | Status  | Competitors                                                                  | Where / gap                                                                                                                                                                                                  |
| ------------------------------------------------ | ------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Failover between lines                           | Done    | UniFi, Omada, OPNsense, MikroTik, Meraki                                     | RouterOS `R/equipment/wan.ts` (recursive probe routes), Linux `R/plan.ts` `renderWanWatch`                                                                                                                   |
| Load balancing (per connection, weights)         | Done    | UniFi, Omada, OPNsense, MikroTik, Meraki                                     | `R/equipment/wan.ts`                                                                                                                                                                                         |
| PPPoE                                            | Done    | all                                                                          | Linux (`R/plan.ts` `WAN_MODES`) and RouterOS (`R/equipment/wan.ts` `pppoeSchema`, sealed password like the router's own)                                                                                     |
| Static line + VLAN-tagged WAN                    | Partial | all                                                                          | Linux `plan.ts`; RouterOS static only, no WAN VLAN tag                                                                                                                                                       |
| IPv6 (delegated prefix, dual stack)              | Done    | UniFi, Omada, OPNsense, MikroTik, eero                                       | Linux (`R/plan.ts` `ipv6`) and RouterOS: a line asks for a delegated prefix, each network with IPv6 on takes a /64 of it (`R/equipment/ipv6.ts`, `R/equipment/networks.ts`)                                  |
| Starlink                                         | Partial | UniFi (as generic WAN)                                                       | CGNAT address recognized and labeled (`R/equipment/wan.ts`, `A/equipment/wan-panel.tsx`); dish status, obstruction, outage and reboot not read. **In progress** (Starlink integration, no PR yet)            |
| LTE/5G backup modem                              | Missing | UniFi (U-LTE), Omada, Meraki, MikroTik                                       | No modem model: signal, carrier, data cap                                                                                                                                                                    |
| Dynamic DNS                                      | Partial | UniFi, Omada, OPNsense, MikroTik, Firewalla                                  | MikroTik IP Cloud name on RouterOS (`R/equipment/ros-internet.ts`, `A/equipment/internet-panel.tsx`); no third-party DDNS provider, and Polaris' public-IP domain feature at app level is not wired in       |
| WAN health: latency, loss, jitter graph per line | Missing | UniFi, Meraki (WAN Health), OPNsense (gateway RTT/loss)                      | Failover probes exist but results are not kept or shown                                                                                                                                                      |
| Speed test (on demand and scheduled)             | Missing | UniFi, Omada, eero, Firewalla, Meraki                                        | -                                                                                                                                                                                                            |
| Outage history and uptime per line               | Missing | UniFi, Meraki, eero                                                          | -                                                                                                                                                                                                            |
| Port forwarding                                  | Done    | all                                                                          | Linux (`R/plan.ts` `forwardSchema`) and RouterOS (`R/equipment/forwards.ts`, `A/equipment/forward-dialog.tsx`), with a hairpin option so devices inside reach a forwarded service through the public address |
| UPnP / NAT-PMP, with a list of what opened       | Partial | UniFi, Omada, OPNsense, eero, Firewalla                                      | RouterOS UPnP with its mappings (`R/equipment/ros-internet.ts`); no NAT-PMP, nothing on the Linux plan                                                                                                       |
| Static routes, policy-based routing              | Missing | UniFi, Omada, OPNsense, MikroTik, Meraki                                     | -                                                                                                                                                                                                            |
| Smart queue / bufferbloat control (SQM)          | Partial | UniFi (Smart Queues), Firewalla (Smart Queue), OPNsense (FQ-CoDel), MikroTik | Per-line smart queue (CAKE or fq_codel) on RouterOS: `E/queues.ts`; not on the Linux plan or UniFi                                                                                                           |
| MAC clone, MTU, custom DNS per line              | Partial | all                                                                          | MSS clamp and peer DNS on RouterOS lines; a PPPoE line has its own MTU/MRU; no MAC clone or an MTU field for DHCP/static lines                                                                               |

## 2. Networks, VLANs, DHCP and DNS

| Feature                                                           | Status  | Competitors                                           | Where / gap                                                                                                                   |
| ----------------------------------------------------------------- | ------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| VLAN networks with subnet, gateway                                | Done    | all                                                   | `R/equipment/networks.ts`, `A/equipment/network-dialog.tsx`                                                                   |
| Roles: trusted, guest, iot isolation                              | Done    | UniFi (Corporate/Guest/IoT), Omada, Meraki, Firewalla | `networks.ts` roles; trusted reaches iot, iot never reaches others                                                            |
| DHCP pool, lease time, domain, NTP                                | Done    | all                                                   | `networkSchema`                                                                                                               |
| DHCP reservations (fixed address)                                 | Done    | all                                                   | `networks.ts`, applied also from Clients                                                                                      |
| DNS servers handed out                                            | Done    | all                                                   | `dnsServers`                                                                                                                  |
| Port roles and per-port VLAN (trunk / access)                     | Done    | all                                                   | `A/equipment/port-grid.tsx`, `R/equipment/port-roles.ts`                                                                      |
| Rogue DHCP server detection                                       | Partial | UniFi, Meraki, OPNsense                               | Probe exists on Linux (`renderDhcpProbe`); no alert, none on RouterOS                                                         |
| Local DNS records and DNS blocking                                | Partial | OPNsense, Firewalla, UniFi (content filter), eero     | Router > Filter (`app/(app)/router/filter`, `lib/dns-blocker`). **Owner ask: merge into Router**               |
| DHCP options (PXE, vendor, TFTP), relay                           | Missing | UniFi, Omada, OPNsense, MikroTik                      | -                                                                                                                             |
| mDNS / Bonjour reflector between VLANs                            | Missing | UniFi, Omada, Meraki, OPNsense                        | Needed for AirPlay and Chromecast across guest/iot                                                                            |
| Inter-network allow rules (for example trusted to a printer VLAN) | Missing | UniFi (zones), Omada, Meraki, OPNsense                | Only the three fixed roles; see section 6                                                                                     |
| Link aggregation, STP, port mirroring, PoE per port               | Missing | UniFi, Omada, Meraki, MikroTik                        | Ports are read, not configured beyond VLAN role                                                                               |
| DHCP lease table with search and release                          | Partial | all                                                   | Merged into Clients; no release or clear lease                                                                                |
| No fixed caps (networks, reservations, devices)                   | In PR   | -                                                     | #1707 (device table, linear plan check, stepped apply). `MAX_NETWORKS = 16` and friends in `networks.ts` stand until it lands |
| Wake-on-LAN                                                       | Missing | UniFi, Omada, Firewalla, MikroTik                     | -                                                                                                                             |

## 3. Wi-Fi and access points

| Feature                                                            | Status  | Competitors                                 | Where / gap                                                                                                    |
| ------------------------------------------------------------------ | ------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| SSID per network: name, WPA2/WPA3, hidden, client isolation, bands | Done    | all                                         | `networks.ts` `wifiSchema`; pushed to the controller by `applyToController` (`R/equipment/network-service.ts`) |
| Adopt an access point                                              | Done    | UniFi, Omada, Meraki                        | `R/equipment/inform/`, `A/equipment/add-equipment-dialog.tsx`                                                  |
| AP list: state, model, version, uptime, clients                    | Done    | all                                         | `A/equipment/access-points-panel.tsx`, `readDevices`                                                           |
| Wi-Fi on a Linux machine (hostapd)                                 | Done    | OPNsense, OpenWrt                           | `R/plan.ts` `renderAccessPoint`                                                                                |
| Signal, band and AP per client                                     | Done    | all                                         | `ApStation` in `R/equipment/clients/merge.ts`                                                                  |
| Wi-Fi password breach check                                        | Done    | -                                           | `R/wifi-breach.ts`                                                                                             |
| Re-apply Wi-Fi that never reached the controller                   | In PR   | -                                           | #1701                                                                                                          |
| Show Wi-Fi password, share by QR or expiring link                  | In PR   | eero, UniFi, Google Wifi, Firewalla         | #1705                                                                                                          |
| AP groups (which AP broadcasts which SSID)                         | In PR   | UniFi, Omada, Meraki                        | #1707 (reads `apgroups`, `R/equipment/unifi.ts`)                                                               |
| Firmware status and one-click or scheduled upgrade                 | Missing | UniFi, Omada, Meraki, eero (automatic)      | Version is shown, never changed                                                                                |
| Channel, width and transmit-power plan per AP                      | Missing | UniFi (Channel AI), Omada, Meraki (Auto RF) | -                                                                                                              |
| Automatic RF optimization, DFS, spectrum view                      | Missing | UniFi (AirView), Meraki, Omada              | -                                                                                                              |
| Band steering, minimum RSSI, BSS transition                        | Missing | UniFi, Omada, Meraki                        | -                                                                                                              |
| Fast roaming (802.11r/k/v), roaming history                        | Missing | UniFi, Omada, Meraki, eero                  | -                                                                                                              |
| Wireless mesh and wireless uplink                                  | Missing | UniFi, Omada, eero, Google Wifi             | Wired adoption only                                                                                            |
| PoE port control and power budget                                  | Missing | UniFi, Omada, Meraki                        | -                                                                                                              |
| Per-SSID schedule (off at night)                                   | Done    | UniFi, Omada, Meraki, eero                  | `wifiHoursRecords` in `networks.ts`; on/off switch and row menu in `app/(app)/router/wifi`                     |
| Per-SSID and per-client rate limit on Wi-Fi                        | Missing | UniFi, Omada, Meraki                        | Per-device cap exists on the router (section 4)                                                                |
| MAC allow/deny per SSID                                            | Missing | UniFi, Omada, Meraki                        | -                                                                                                              |
| Private pre-shared keys (a key per person or device)               | Missing | UniFi, Meraki (IPSK), Omada                 | Fits per-person profiles (section 5)                                                                           |
| WPA Enterprise with a RADIUS server                                | Missing | UniFi, Omada, Meraki, OPNsense              | Polaris accounts could be the identity source                                                                  |
| Rogue AP and wireless intrusion detection                          | Missing | Meraki (Air Marshal), UniFi, Omada          | -                                                                                                              |
| LED, locate (blink) and restart of an AP                           | Missing | UniFi, Omada, Meraki                        | -                                                                                                              |
| Wi-Fi experience score per client or AP                            | Missing | UniFi, Meraki, eero                         | -                                                                                                              |

## 4. Clients and identity

| Feature                                                           | Status  | Competitors                                                        | Where / gap                                                                                                                                                                        |
| ----------------------------------------------------------------- | ------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One merged list of every device, paged                            | Done    | all                                                                | `R/equipment/clients/merge.ts`, `service.ts`, `A/clients/clients-view.tsx`                                                                                                         |
| Maker from the MAC (OUI) and private-address flag                 | Done    | all                                                                | `clients/vendor.ts`, `oui-data.json`                                                                                                                                               |
| Device kind and OS from DHCP class, host name, maker              | Done    | UniFi, Omada (Client Recognition), Meraki, Firewalla, eero         | `clients/device-kind.ts`; no active fingerprinting or DPI                                                                                                                          |
| Names an operator gave, first and last seen                       | Done    | all                                                                | `clients/service.ts` known store                                                                                                                                                   |
| Online or offline, port or AP it sits behind                      | Done    | all                                                                | `merge.ts`                                                                                                                                                                         |
| Block a device                                                    | Done    | all                                                                | `clients/rules.ts` (`raw` drop by MAC)                                                                                                                                             |
| Per-device speed cap                                              | Done    | UniFi, Omada, Meraki, Firewalla                                    | `clients/rules.ts` simple queue                                                                                                                                                    |
| Fixed address from a client row                                   | Done    | all                                                                | `clients/apply.ts`                                                                                                                                                                 |
| Named policies applied to many devices                            | Done    | UniFi (groups), Meraki (group policies), Firewalla (device groups) | `clients/policies.ts`                                                                                                                                                              |
| Row menu: details, rename, block, limit, restrict                 | In PR   | UniFi, Firewalla                                                   | #1703                                                                                                                                                                              |
| IP history per device                                             | In PR   | UniFi, Firewalla                                                   | #1707 (`RouterClientAddress`)                                                                                                                                                      |
| Clients identified from Places, Polaris sessions and Polaris apps | Missing | -                                                                  | **Owner ask.** Places already reads the router (`app/(app)/places/network/home-network-view.tsx`); the reverse, naming a device by the person or phone Polaris knows, is not built |
| Device to person (owner) assignment, several MACs per person      | Missing | Firewalla, eero (profiles), Meraki                                 | Base for sections 5 and 8                                                                                                                                                          |
| Presence history ("home since 18:02"), arrival and leave events   | Missing | Firewalla, eero, UniFi (client history)                            | Last seen only                                                                                                                                                                     |
| New-device alert and approval                                     | Partial | Firewalla, eero, Meraki                                            | Alert only, chosen per network (`R/alerts/`); no approval step. See section 9                                                                                                      |
| Per-client traffic: live rate, total, top apps                    | Missing | UniFi, Omada, Firewalla, Meraki, eero                              | AP byte counter only (`ApStation.bytes`)                                                                                                                                           |
| Client timeline: roams, sessions, signal                          | Missing | UniFi, Meraki                                                      | -                                                                                                                                                                                  |
| Notes, tags, icons per client                                     | Partial | UniFi, Omada                                                       | Name only                                                                                                                                                                          |
| Randomised-MAC re-linking across rotations                        | Missing | Firewalla, UniFi                                                   | Flagged as private, not matched                                                                                                                                                    |
| Wake-on-LAN, force reconnect, kick from Wi-Fi                     | Partial | UniFi, Omada, Meraki                                               | Kick, time-out and ban: `clients/timeouts.ts`, `clients/wifi-access.ts`. No Wake-on-LAN                                                                                            |
| Export clients (CSV)                                              | Missing | UniFi, Meraki                                                      | -                                                                                                                                                                                  |

## 5. Parental controls and filtering

| Feature                                                 | Status  | Competitors                                                    | Where / gap                                                                                                                                                                                     |
| ------------------------------------------------------- | ------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pause or block a device                                 | Done    | eero, Firewalla, UniFi                                         | `clients/rules.ts`                                                                                                                                                                              |
| Internet-off schedule per device or policy              | Done    | eero, Firewalla, UniFi, Omada                                  | `restrictionSchema` + `firewall-time.ts` (router clock, crosses midnight)                                                                                                                       |
| Restrict to destinations only                           | Done    | Firewalla, Meraki                                              | `restrictionSchema` scope `destinations`                                                                                                                                                        |
| Domain and list blocking, safe search, schedules        | Partial | Firewalla, OPNsense, eero Secure, UniFi                        | Network filter app (`lib/dns-blocker/rules.ts`, `safe-search.ts`, `schedules.ts`), outside Router and per DNS group, not per Router device. **Owner ask: merge into Router**                    |
| Category filtering (adult, social, streaming, gambling) | Partial | eero Secure, Firewalla, UniFi, Meraki                          | Block lists and a services registry exist (`lib/dns-blocker/services-registry.ts`); no category picker per person                                                                               |
| Block DNS-over-HTTPS and rogue DNS                      | Missing | Firewalla (Family Protect blocks DoH and VPN), UniFi, OPNsense | The blocker uses DoH/DoT upstream only; nothing stops a device from using its own                                                                                                               |
| Force devices through Polaris DNS (redirect port 53)    | Done    | Firewalla, OPNsense, UniFi                                     | Per network on the DNS screen, DoT and known DoH blocked, lifted by the router while the filter is down (`R/equipment/ros-dns.ts`); IPv6 not covered                                            |
| Daily time quota per device or person                   | Missing | eero, Firewalla, Meraki                                        | Only windows, no minutes per day                                                                                                                                                                |
| Per-person profiles (devices + rules + schedule)        | Missing | eero (profiles), Firewalla (Family), Meraki                    | Policies group devices, not people                                                                                                                                                              |
| Bedtime, homework mode, "extra 30 min" request          | Missing | eero, Firewalla                                                | -                                                                                                                                                                                               |
| Per-app blocking (TikTok, YouTube)                      | Missing | UniFi (Traffic Rules), Firewalla, Meraki (L7), Omada           | Needs DPI or a domain-set registry (section 9)                                                                                                                                                  |
| Activity report per person                              | Missing | eero, Firewalla                                                | -                                                                                                                                                                                               |

## 6. Firewall and security

| Feature                                             | Status  | Competitors                                                              | Where / gap                                                                       |
| --------------------------------------------------- | ------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Isolation by role (guest, iot)                      | Done    | UniFi, Omada, Meraki, Firewalla                                          | `networks.ts`                                                                     |
| Default-deny inbound, Polaris-owned records only    | Done    | all                                                                      | `R/equipment/reconcile.ts`, `R/plan.ts` `renderFirewall`                          |
| Change confirmation and automatic rollback          | Done    | MikroTik (safe mode), Meraki                                             | `ROLLBACK_SECONDS`, `reconcile.ts` `rollbackJob`; stepped by #1707                |
| Zone matrix and custom allow/deny rules             | Missing | UniFi (Zone-Based Firewall), OPNsense, pfSense, MikroTik, Meraki         | Only the three roles                                                              |
| Rules with schedule, logging and hit counters       | Missing | UniFi, OPNsense, MikroTik, Meraki                                        | -                                                                                 |
| Address and port aliases (named groups, URL tables) | Partial | OPNsense, pfSense, MikroTik                                              | Policy address lists only (`clients/policies.ts`)                                 |
| Intrusion detection and prevention                  | Missing | UniFi (IDS/IPS), OPNsense (Suricata), Firewalla (Active Protect), Meraki | -                                                                                 |
| Geo-IP block, per country                           | Missing | UniFi, OPNsense, Firewalla, Meraki                                       | Drive links have country rules, router has none                                   |
| Threat intelligence and reputation lists            | Partial | Firewalla, UniFi, OPNsense, Meraki                                       | `lib/dns-blocker/reputation.ts` is DNS only                                       |
| Firewall and connection log viewer                  | Missing | UniFi, OPNsense, MikroTik, Firewalla                                     | -                                                                                 |
| Anti-scan, DoS and brute-force protection           | Missing | UniFi, Firewalla, OPNsense                                               | -                                                                                 |
| Router admin exposure and credential rotation       | Partial | UniFi, MikroTik                                                          | Credentials stored sealed (`R/equipment/schema.ts`); no exposure view or rotation |

## 7. Guests, hotspot and captive portal

| Feature                                                   | Status  | Competitors                                                 | Where / gap                                                                                                                                                                               |
| --------------------------------------------------------- | ------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Guest network with isolation                              | Done    | all                                                         | role `guest`                                                                                                                                                                              |
| Captive portal: register or voucher                       | Done    | UniFi (Hotspot), Omada, Meraki (Splash), OPNsense, MikroTik | `R/portal/`, `A/equipment/portal-dialog.tsx`                                                                                                                                              |
| Voucher batches with time and data limits, validity days  | Done    | UniFi, Omada, OPNsense, MikroTik                            | `R/portal/vouchers.ts`, `voucherBatchSchema`                                                                                                                                              |
| Live sessions and revoke                                  | Done    | UniFi, Omada, Meraki, OPNsense                              | `R/portal/service.ts`                                                                                                                                                                     |
| Terms of use, retention of guest data                     | Done    | UniFi, Meraki                                               | `portalSchema`                                                                                                                                                                            |
| Portal fix: create directory, log refused writes          | In PR   | -                                                           | #1702                                                                                                                                                                                     |
| Sign in with Polaris on the portal                        | Missing | -                                                           | **Owner ask.** The person already has a Polaris account; their identity and limits come from it                                                                                           |
| Per-guest time, data and device limits                    | Partial | UniFi, Omada, Meraki                                        | Per voucher: time and data (`limitMinutes`, `limitMegabytes`). Registered guests get one `sessionMinutes` only; no device-count limit, no data cap, no speed cap per guest. **Owner ask** |
| Per-guest and per-voucher speed limit                     | Missing | UniFi, Omada, Meraki, MikroTik                              | Hotspot user rate-limit not set (`R/portal/hotspot.ts`)                                                                                                                                   |
| Social login (Google, Apple, Facebook), email or SMS code | Missing | UniFi (third-party), Meraki, Omada                          | -                                                                                                                                                                                         |
| Sponsored access (a host approves the guest)              | Missing | Meraki, UniFi (third-party), Omada                          | Fits Polaris accounts and chat approvals                                                                                                                                                  |
| Branded portal: logo, colors, language                    | Partial | UniFi, Omada, Meraki                                        | Text only, English and Spanish (`R/portal/pages.ts`); redirect after login supported                                                                                                      |
| Paid access and tiers                                     | Missing | UniFi (third-party), Omada, MikroTik                        | Third-party almost everywhere; low priority                                                                                                                                               |
| Walled garden / pre-auth allowed sites                    | Partial | UniFi, Meraki, MikroTik                                     | Polaris address only                                                                                                                                                                      |
| Printable voucher cards, QR for the guest Wi-Fi           | Partial | UniFi, Omada                                                | Codes formatted (`formatCode`); no print layout. QR in #1705                                                                                                                              |
| Event mode (many guests, scheduled open and close)        | Missing | UniFi, Omada, Meraki                                        | -                                                                                                                                                                                         |

## 8. VPN

| Feature                                               | Status  | Competitors                                                      | Where / gap                                                                                                                    |
| ----------------------------------------------------- | ------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| WireGuard nodes and profiles                          | Done    | UniFi, OPNsense, MikroTik, Firewalla                             | Separate VPN app (`lib/vpn/wireguard.ts`, `app/(app)/vpn`), not inside Router                                                  |
| Remote access to the home or office LAN               | Partial | UniFi (Teleport, WiFiman), Firewalla, Omada                      | VPN app reaches networks Polaris holds a leg on; on RouterOS the router is its own WireGuard server (`E/wireguard-service.ts`) |
| Site-to-site between two routers                      | Missing | UniFi (Site Magic), Omada, Meraki (Auto VPN), OPNsense, MikroTik | Sites exist (`R/sites.ts`) but are not linked                                                                                  |
| One-click remote access (Teleport-style)              | Missing | UniFi, Firewalla                                                 | -                                                                                                                              |
| Send chosen devices or networks through a VPN or exit | Missing | UniFi, Firewalla, OPNsense, MikroTik                             | Own exit exists in the VPN app (`lib/vpn/own-exit.ts`)                                                                         |
| Router as OpenVPN/L2TP/IPsec server                   | Missing | UniFi, Omada, OPNsense, MikroTik                                 | Low priority: WireGuard covers it                                                                                              |
| VPN client on the router                              | Missing | UniFi, Omada, OPNsense, MikroTik                                 | -                                                                                                                              |

## 9. Traffic and monitoring

| Feature                                                           | Status  | Competitors                                                                   | Where / gap                                                                                                                                               |
| ----------------------------------------------------------------- | ------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Port state and counters                                           | Done    | all                                                                           | `R/ports.ts`, `R/read.ts`, `A/equipment/port-grid.tsx`                                                                                                    |
| DNS insights and query log                                        | Partial | Firewalla, OPNsense, eero                                                     | Network filter (`app/(app)/router/filter/dns-insights.tsx`, `log-section.tsx`)                                                                           |
| Equipment health: CPU, memory, temperature                        | Partial | UniFi, MikroTik, Omada                                                        | Uptime and version only                                                                                                                                   |
| Per-client live throughput and totals                             | Missing | UniFi, Omada, Meraki, Firewalla, eero, MikroTik (Torch)                       | -                                                                                                                                                         |
| Per-network and per-line throughput graphs                        | Missing | all                                                                           | -                                                                                                                                                         |
| Application and category identification (DPI)                     | Missing | UniFi (Traffic Identification), Meraki, Omada, Firewalla, OPNsense (Zenarmor) | RouterOS has no DPI; needs flow export or DNS-based mapping first                                                                                         |
| Top talkers, top apps, top destinations                           | Missing | UniFi, Meraki, Firewalla, Omada                                               | -                                                                                                                                                         |
| Monthly data usage and caps per line                              | Missing | UniFi, Firewalla, eero                                                        | Needed for Starlink and LTE plans                                                                                                                         |
| Alerts: line down, AP offline, new device, rogue DHCP, high usage | Partial | UniFi, Meraki, Omada, Firewalla, eero                                         | Line, AP, new device, router unreachable and refused applies land through the notification catalog (`R/alerts/`); rogue DHCP and high usage still missing |
| Reports and weekly digest                                         | Missing | Firewalla, eero, Meraki, UniFi                                                | -                                                                                                                                                         |
| Syslog and flow export, SNMP                                      | Missing | OPNsense, MikroTik, Meraki, Omada                                             | Needed by offices that keep their own monitoring                                                                                                          |

## 10. Topology, sites and fleet

| Feature                                                   | Status  | Competitors                               | Where / gap                                    |
| --------------------------------------------------------- | ------- | ----------------------------------------- | ---------------------------------------------- |
| Sites: group routers, move, rename                        | Done    | UniFi, Omada, Meraki                      | `R/sites.ts`, `R/sites-service.ts`, `A/sites/` |
| Gateways reported by servers join a site                  | Done    | -                                         | `reportGateway` in `sites-service.ts`          |
| Fleet-scale lists (thousands of devices and networks)     | In PR   | Meraki, Omada                             | #1707                                          |
| Topology map (router, switches, APs, clients)             | Missing | UniFi, Omada, Meraki, MikroTik (The Dude) | Port and bridge data needed is already read    |
| Floor plan with AP placement and heat map                 | Missing | UniFi, Omada, Meraki                      | -                                              |
| Cross-site dashboard (health of every site on one screen) | Missing | UniFi (Site Manager), Omada, Meraki       | -                                              |
| Roles per site (a technician sees only one site)          | Missing | UniFi, Omada, Meraki                      | Router is administrator-only (`A/layout.tsx`)  |
| Templates and bulk apply (same SSID on forty sites)       | Missing | Meraki, Omada, UniFi                      | -                                              |
| Inventory of equipment with model, serial, warranty       | Missing | Meraki, UniFi                             | -                                              |

## 11. Backup, config history and automation

| Feature                                              | Status  | Competitors                                                     | Where / gap                                        |
| ---------------------------------------------------- | ------- | --------------------------------------------------------------- | -------------------------------------------------- |
| Saved plan per router                                | Done    | -                                                               | `routerPlanKey` (`R/plan.ts`)                      |
| Config history with diff and restore a past version  | Missing | UniFi, Meraki (change log), OPNsense (config history), MikroTik | -                                                  |
| Scheduled backup of the router's own config          | Missing | UniFi, OPNsense, MikroTik, Omada                                | -                                                  |
| Replace a dead router: restore onto a new one        | Missing | UniFi, OPNsense, MikroTik                                       | Plans are Polaris-side, so most of the data exists |
| Audit log: who changed what                          | Missing | Meraki, UniFi, Omada                                            | -                                                  |
| Polaris automations and MCP tools for the router     | Missing | Firewalla, Meraki (API), UniFi (API), MikroTik (REST)           | Not exposed to automations or the assistant        |
| Public API and webhooks                              | Missing | UniFi, Meraki, Omada                                            | -                                                  |
| Chat commands (block this device, make a guest code) | Missing | Firewalla, eero                                                 | Rides on the automations row above                 |

---

## Vendor coverage

| Vendor                               | Today                                                                                                 | Next                                                      |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| MikroTik RouterOS 7                  | Networks, VLANs, DHCP, multi-WAN, per-device rules, Hotspot portal, ports, PPPoE, IPv6, port forwards | firewall rules, WireGuard, queues, backup                 |
| UniFi access points (own controller) | Adopt, SSID push, client list                                                                         | AP groups (#1707), firmware, RF, band steering, PoE, mesh |
| Linux machine                        | Full plan, Wi-Fi, PPPoE, IPv6, port forwards                                                          | Parity with the remaining RouterOS rows above             |
| OpenWrt                              | -                                                                                                     | Same plan model as Linux; needs a transport               |
| pfSense, OPNsense                    | -                                                                                                     | Firewall, IDS, aliases, captive portal, gateways          |
| TP-Link Omada                        | -                                                                                                     | Controller API; mirrors the UniFi path                    |

---

## Open work

| PR    | What                                                       | Rows it closes                           |
| ----- | ---------------------------------------------------------- | ---------------------------------------- |
| #1701 | Re-apply saved Wi-Fi that never reached the controller     | Wi-Fi re-apply                           |
| #1702 | Portal directory fix, refused-write logging                | Guest portal reliability                 |
| #1703 | Clients row menu, internet side hidden, main network named | Clients row menu                         |
| #1705 | Show Wi-Fi password, share by QR or expiring link          | Password and share                       |
| #1707 | No fixed caps, AP groups, IP history tables                | Caps, AP groups, IP history, fleet scale |
| -     | Starlink integration (in progress, no PR yet)              | Starlink                                 |

Owner asks tracked here: Network filter merged into Router (sections 2, 5; screens moved to Router > Filter);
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

## WinBox parity (RouterOS)

Goal: everything a MikroTik RouterOS 7 router shows in WinBox can be read and
changed from the Router app, so WinBox is never needed. The menu tree below is
WinBox's left-hand menu; each table is one menu. Statuses were checked against
the code on 2026-12-18 and "Has" is only claimed where the code was found.

**Polaris today:** Has - it can be done from the dashboard - Partial - some of it,
or only the records Polaris writes itself - Missing - no code found.
**Priority:** P1 everyday home/office admin - P2 advanced - P3 rare. Not the same
scale as the P0-P2 used above.
**Notes:** the simple UI is what anyone sees by default (a sentence, a toggle,
safe defaults); the advanced view is every field of the menu for technicians.
Every write keeps the confirm-or-undo window and touches only records Polaris
owns, unless the person opens an existing one to edit it.

Sources: MikroTik RouterOS manual, `https://help.mikrotik.com/docs/display/ROS/<Page>`.
Page titles used, taken from the manual's tree (named from it, not opened one by
one, so confirm a field list on the page before building): Quick Set, WiFi,
CAPsMAN, Interface Lists, VLAN, Bonding, EoIP, GRE, VXLAN, WireGuard, PPPoE,
L2TP, SSTP, OpenVPN, Bridging and Switching, Bridge VLAN Table, Switch Chip
Features, PPP, Mesh, ARP, Cloud, DHCP, DNS, Firewall, Filter, NAT, Mangle, Raw,
Layer7, Connection tracking, Address Lists, Hotspot, IPsec, Kid Control, Neighbor
discovery, Pool, Route Lists, IP Services, IP Settings, SMB, SNMP, SOCKS, Proxy,
Traffic Flow, UPnP, Media, DHCPv6, IPv6 Neighbor Discovery, MPLS, BGP, OSPF, RIP,
BFD, Routing Filters, Clock, NTP, User, System Identity, Package Management,
Scheduler, Scripting, Certificates, Log, LEDs, Health Monitoring, Backup,
Watchdog, RouterBOARD, Queues, RADIUS, Bandwidth Test, Ping, Traceroute, Torch,
Netwatch, IP Scan, Packet Sniffer, Graphing, E-mail, MAC-Server, Profile,
Traffic Generator, Container, 802.1X, Partitions.

Code references: `E/` is `lib/router/equipment/` - `routeros.ts` (REST client,
status read), `networks.ts` (network plan to records), `network-service.ts`
(apply, undo job), `wan.ts` (lines), `legs.ts`, `clients/` (client list and
per-device rules). `portal/` is `lib/router/portal/`. `T/` is `lib/router/tools/`
(parsing, shapes, service for the Tools screen), `A/tools/` is `app/(app)/router/tools/`.

### Quick Set

| Item                                    | Polaris today                                                                               | Priority | Notes                                                                           |
| --------------------------------------- | ------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------- |
| Mode (router, bridge, AP, CPE, home AP) | Missing                                                                                     | P2       | Simple: a "what is this device" choice at adoption. Advanced: raw mode records. |
| WAN (DHCP, static, PPPoE)               | Partial: DHCP client and static lines, `E/wan.ts`; PPPoE only on the Linux plan (`plan.ts`) | P1       | Simple: pick the port, type, credentials. PPPoE on RouterOS is order step 5.    |
| Local network, DHCP server, NAT         | Has: `E/networks.ts`                                                                        | P1       | Simple: address, pool, lease time per network.                                  |
| Wi-Fi (SSID, password, country)         | Missing on RouterOS' own radios; UniFi APs only (`E/unifi.ts`)                              | P1       | See Wireless.                                                                   |
| Port forwarding                         | Missing on RouterOS (Linux only, `A/forward-dialog.tsx`)                                    | P1       | See IP > Firewall > NAT.                                                        |
| VPN                                     | Missing                                                                                     | P2       | See WireGuard.                                                                  |
| Router password, update, reset          | Partial: update and reboot done (see System); router password and reset missing             | P1       | See System.                                                                     |

### Wireless, WiFi, CAPsMAN

| Item                                            | Polaris today                                                                    | Priority | Notes                                                                                                                            |
| ----------------------------------------------- | -------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| WiFi interfaces (wifi package, legacy wireless) | Missing: no `/interface/wifi` or `/interface/wireless` call anywhere             | P1       | Simple: SSID, password, band, on/off per network, same dialog as UniFi. Advanced: channel, width, TX power, country, data rates. |
| Security profiles, WPA                          | Missing on RouterOS (Wi-Fi password handling exists for UniFi, `E/wifi-rows.ts`) | P1       | Simple: WPA2/WPA3 choice. Advanced: passphrases per SSID, PMF, EAP.                                                              |
| Access list (MAC allow/deny)                    | Missing                                                                          | P2       | Per-SSID MAC filter, order step 16.                                                                                              |
| Registration table (connected radios, signal)   | Missing for RouterOS; UniFi AP clients are read (`E/unifi.ts`)                   | P1       | Merge into the Clients list.                                                                                                     |
| Provisioning, configuration profiles            | Missing                                                                          | P2       |                                                                                                                                  |
| CAPsMAN (manager, CAPs, channels, datapaths)    | Missing                                                                          | P2       | Advanced only; the simple UI treats managed APs as one Wi-Fi.                                                                    |
| Interworking, WPS, scan, snooper, align         | Missing                                                                          | P3       |                                                                                                                                  |

### Interfaces

| Item                                                        | Polaris today                                                                                                                                                                                                                                                                                                                                                                                                            | Priority | Notes                                                                                                                                                                                                                                  |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Interface list (status, rx/tx, comment, enable/disable)     | Partial: name, type, running, disabled, comment read (`E/routeros.ts` `fetchStatus`); port grid with roles (`A/equipment/port-grid.tsx`, `lib/router/ports.ts`); no rx/tx, no enable/disable                                                                                                                                                                                                                             | P1       | Simple: ports grid with link, use and speed. Advanced: every interface with counters.                                                                                                                                                  |
| Ethernet (speed, duplex, auto-negotiation, MTU, PoE out)    | Missing                                                                                                                                                                                                                                                                                                                                                                                                                  | P1       | Advanced fields; the simple UI only shows link state and PoE on/off.                                                                                                                                                                   |
| VLAN                                                        | Has: `E/networks.ts` (`/interface/vlan`)                                                                                                                                                                                                                                                                                                                                                                                 | P1       | Simple: a network has a VLAN id.                                                                                                                                                                                                       |
| Bonding, LACP                                               | Missing                                                                                                                                                                                                                                                                                                                                                                                                                  | P2       |                                                                                                                                                                                                                                        |
| EoIP, GRE, IPIP, VXLAN, 6to4                                | Missing                                                                                                                                                                                                                                                                                                                                                                                                                  | P3       | Site-to-site tunnels; advanced only.                                                                                                                                                                                                   |
| WireGuard (interfaces, peers)                               | Has, unverified on a router: interfaces (key pair made by the router, never read), peers with handshake and traffic, device wizard with config and QR shown once, opt-in firewall input rule (`E/wireguard.ts`, `E/wireguard-service.ts`, `E/wireguard-keys.ts`, `A/equipment/wireguard-panel.tsx`, `wireguard-dialogs.tsx`, `wireguard-actions.ts`); no preshared keys, no IPv6 tunnel address, no peer edit or disable | P1       | Simple: "remote access" with a QR and a peer list. Advanced: keys, allowed addresses, keepalive. Order step 20. The Polaris VPN app (`lib/vpn`) is separate: it runs on machines Polaris installs, this is the router's own interface. |
| PPPoE client                                                | Missing on RouterOS                                                                                                                                                                                                                                                                                                                                                                                                      | P1       | Simple: username and password on a line.                                                                                                                                                                                               |
| PPPoE server, L2TP, SSTP, OpenVPN, PPTP clients and servers | Missing                                                                                                                                                                                                                                                                                                                                                                                                                  | P2       |                                                                                                                                                                                                                                        |
| VRRP                                                        | Missing                                                                                                                                                                                                                                                                                                                                                                                                                  | P3       |                                                                                                                                                                                                                                        |
| Interface lists (LAN, WAN)                                  | Has: members read and written, `E/routeros.ts` `wanPortsOf`, `E/networks.ts`                                                                                                                                                                                                                                                                                                                                             | P1       | The WAN list marks provider ports.                                                                                                                                                                                                     |
| Virtual ethernet, MACVLAN, LTE, cellular                    | Missing                                                                                                                                                                                                                                                                                                                                                                                                                  | P3       | LTE matters as a failover line: P2 once used as a WAN.                                                                                                                                                                                 |
| Traffic monitor, stats                                      | Partial: live rx/tx of one interface, read once per poll while the screen is open (`T/service.ts` `readTraffic`, `A/tools/traffic-panel.tsx`)                                                                                                                                                                                                                                                                            | P2       | Per-interface counters and queue stats are not read.                                                                                                                                                                                   |

### Bridge

| Item                                           | Polaris today                                                                                               | Priority | Notes                                            |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------ |
| Bridge (create, VLAN filtering, protocol mode) | Has: `E/networks.ts`, `E/network-service.ts` (`/interface/bridge`, `vlan-filtering`)                        | P1       | Created for the person; advanced shows STP mode. |
| Ports (PVID, frame types)                      | Has: `E/networks.ts` (`/interface/bridge/port`); edge, path cost and other per-port STP fields Missing (P2) | P1       |                                                  |
| VLANs (tagged and untagged per port)           | Has: `E/networks.ts` (`/interface/bridge/vlan`)                                                             | P1       | Simple: a network on a port.                     |
| MSTI, STP/RSTP settings                        | Missing                                                                                                     | P2       |                                                  |
| IGMP/MLD snooping                              | Missing                                                                                                     | P2       | Matters for IPTV and multicast Wi-Fi.            |
| Hosts (MAC table)                              | Partial: read for the client list, `E/clients/service.ts`                                                   | P2       |                                                  |
| Filters, NAT (bridge firewall)                 | Missing                                                                                                     | P3       |                                                  |
| Settings (use-ip-firewall)                     | Missing                                                                                                     | P3       |                                                  |

### Switch

| Item                                             | Polaris today | Priority | Notes                                            |
| ------------------------------------------------ | ------------- | -------- | ------------------------------------------------ |
| Switch chip ports, port isolation, mirroring     | Missing       | P2       | Hardware offload is implied by the bridge today. |
| Rules (ACL), host table, VLAN table, egress rate | Missing       | P3       |                                                  |

### PPP

| Item                           | Polaris today       | Priority | Notes                           |
| ------------------------------ | ------------------- | -------- | ------------------------------- |
| Interface (PPP clients)        | Missing on RouterOS | P1       | Same as PPPoE under Interfaces. |
| Secrets (users)                | Missing             | P2       | For a PPP or L2TP server.       |
| Profiles                       | Missing             | P2       |                                 |
| Active connections             | Missing             | P2       |                                 |
| L2TP, PPTP, SSTP, OVPN servers | Missing             | P2       |                                 |

### Mesh

| Item                    | Polaris today | Priority | Notes                                     |
| ----------------------- | ------------- | -------- | ----------------------------------------- |
| Mesh interfaces (HWMP+) | Missing       | P3       | Rare on RouterOS; UniFi mesh is separate. |

### IP: addresses, ARP, routes, pools, services

| Item                                                     | Polaris today                                                                                                                                                          | Priority | Notes                                                                                                                |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------- |
| Addresses                                                | Partial: written per network, read for status (`E/networks.ts`, `E/routeros.ts`); no free-form editor                                                                  | P1       | Advanced: a table of every address.                                                                                  |
| ARP                                                      | Partial: read for the client list (`E/clients/service.ts`); no editor, no static ARP                                                                                   | P2       |                                                                                                                      |
| Routes                                                   | Partial: read, and written for lines (`E/wan.ts`, `E/routeros.ts`); no static-route editor                                                                             | P1       | Simple: "reach another network through this gateway". Advanced: distance, table, blackhole, scope.                   |
| Route rules, route lists, nexthops                       | Missing                                                                                                                                                                | P3       |                                                                                                                      |
| Pool                                                     | Has: one per network (`E/networks.ts` `/ip/pool`); used-addresses view Missing (P2)                                                                                    | P1       |                                                                                                                      |
| Cloud (IP Cloud, DDNS, time zone, back-to-home VPN)      | Partial: IP Cloud on/off with the assigned name and address (`E/ros-internet.ts`, `A/equipment/internet-panel.tsx`); time zone and back-to-home Missing                | P1       | Simple: a hostname for the router, so remote access survives a changing address.                                     |
| Settings (rp-filter, SYN cookies, forwarding, ICMP rate) | Missing                                                                                                                                                                | P3       |                                                                                                                      |
| Accounting, Traffic Flow                                 | Missing                                                                                                                                                                | P2       | Per-client traffic, order step 7.                                                                                    |
| Neighbors (MNDP, CDP, LLDP)                              | Missing                                                                                                                                                                | P2       | Doubles as discovery of new MikroTik devices.                                                                        |
| Services (winbox, ssh, www, api, telnet, ftp)            | Missing                                                                                                                                                                | P1       | Simple: a check that flags open management services and closes them. Advanced: port, allowed addresses, certificate. |
| UPnP                                                     | Has: toggle, internal and external interface, mappings with the client name, off by default with the risk said (`E/ros-internet.ts`, `A/equipment/internet-panel.tsx`) | P1       | Dynamic NAT rules are read as mappings; field names not yet checked on a device.                                     |
| SMB                                                      | Missing                                                                                                                                                                | P3       | Polaris has its own storage.                                                                                         |
| SNMP                                                     | Missing                                                                                                                                                                | P2       |                                                                                                                      |
| SOCKS, Proxy (web proxy)                                 | Missing                                                                                                                                                                | P3       |                                                                                                                      |
| Media                                                    | Missing                                                                                                                                                                | P3       |                                                                                                                      |
| Kid Control                                              | Missing as the RouterOS feature; the outcome is done by per-device rules and schedules (`E/clients/rules.ts`, raw rules and address lists)                             | P2       | Keep Polaris' own model; the menu need not be exposed.                                                               |
| IPsec (peers, profiles, identities, policies, proposals) | Missing                                                                                                                                                                | P2       | Simple: site-to-site wizard. Advanced: every table.                                                                  |

### IP: DHCP

| Item                                 | Polaris today                                                                                                  | Priority | Notes                                                                                |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------ |
| DHCP Client                          | Partial: lines read and created (`E/wan.ts`, `E/legs.ts`); no add-default-route, use-peer-dns or option editor | P1       |                                                                                      |
| DHCP Server                          | Has: one per network (`E/networks.ts`)                                                                         | P1       |                                                                                      |
| Networks (gateway, DNS, domain, NTP) | Has: DNS servers, domain, NTP server (`E/networks.ts`)                                                         | P1       |                                                                                      |
| Leases (list, make static, remove)   | Partial: reservations and the lease list through Clients (`E/clients/service.ts`, `E/clients/apply.ts`)        | P1       | Simple: a device row. Advanced: a lease table with block-access, rate limit, server. |
| Options and option sets              | Partial: option 43 for UniFi only (`E/networks.ts`); no editor                                                 | P2       |                                                                                      |
| Alerts (rogue DHCP server detection) | Missing                                                                                                        | P2       |                                                                                      |
| Relay                                | Missing                                                                                                        | P2       |                                                                                      |
| Matchers, vendor classes, config     | Missing                                                                                                        | P3       |                                                                                      |

### IP: DNS

| Item                                                      | Polaris today                                                                                                                                                                                                     | Priority | Notes                                                                                            |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------ |
| Settings (servers, allow-remote-requests, cache size)     | Has: upstream servers, remote requests, cache size and max TTL (`E/ros-dns.ts`, `E/ros-ip-service.ts`, `A/equipment/dns-panel.tsx`)                                                                               | P1       | Simple: upstream resolver choice (provider, Polaris, custom).                                    |
| Static entries (A, AAAA, CNAME, MX, TXT, regexp, forward) | Partial: A, AAAA, CNAME add, edit, remove; other kinds listed read-only (`E/ros-dns.ts`, `E/ros-ip-service.ts`, `A/equipment/dns-panel.tsx`, `A/equipment/dns-entries.tsx`)                                       | P1       | Simple: "name this device" and local hostnames. Advanced: every record type, regexp, forward-to. |
| Cache (view, flush)                                       | Has: searchable view and flush (`E/ros-dns.ts`, `A/equipment/dns-cache.tsx`)                                                                                                                                      | P2       | A flush button in the simple UI.                                                                 |
| DoH, certificate check                                    | Has: resolver choice or custom URL, certificate check always on; a button installs the public set Node trusts, replacing an earlier run's, when the router has none (`E/ros-dns.ts`, `A/equipment/dns-panel.tsx`) | P1       | Ties to order step 12.                                                                           |
| Adlist                                                    | Missing                                                                                                                                                                                                           | P2       | Overlaps the Network filter section.                                                             |
| Force DNS through the router (redirect port 53)           | Has: dst-nat udp/tcp 53 per network, router address excluded, behind a confirmation (`E/ros-dns.ts` `forceRules`, `A/equipment/dns-panel.tsx`)                                                                    | P1       | Blocking DoH/DoT bypass is still order step 12.                                                  |

### IP: Firewall

| Item                                           | Polaris today                                                                                                                                            | Priority | Notes                                                                                                                |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------- |
| Filter rules (input, forward, output)          | Partial: isolation between networks and `wan:keep-marks`, Polaris-owned only (`E/networks.ts`, `E/wan.ts`); no rule editor, no counters                  | P1       | Simple: a "who can reach what" matrix. Advanced: ordered rule table with counters, logging, comments. Order step 18. |
| NAT: masquerade                                | Has: one per line (`E/wan.ts`)                                                                                                                           | P1       |                                                                                                                      |
| NAT: dst-nat (port forwarding)                 | Missing on RouterOS (Linux only, `A/forward-dialog.tsx`)                                                                                                 | P1       | Same dialog as Linux, plus hairpin NAT. Order step 6.                                                                |
| NAT: src-nat, netmap, redirect                 | Missing                                                                                                                                                  | P2       | Redirect powers force-DNS.                                                                                           |
| Mangle                                         | Partial: connection and routing marks for load balancing (`E/wan.ts`); no editor                                                                         | P2       |                                                                                                                      |
| Raw                                            | Partial: per-device block and schedules (`E/clients/rules.ts`); no editor                                                                                | P2       |                                                                                                                      |
| Service ports (ftp, sip, h323, pptp helpers)   | Missing                                                                                                                                                  | P3       |                                                                                                                      |
| Connections (tracking table, kill)             | Has: bounded, paged, filtered by protocol, address and device, with totals and end-connection (`E/ros-internet.ts`, `A/equipment/connections-panel.tsx`) | P1       | A searchable live table: "what is this device talking to".                                                           |
| Address Lists                                  | Partial: Polaris lists only (`E/clients/rules.ts`, `E/wan.ts`)                                                                                           | P1       | Simple: named groups of devices and networks.                                                                        |
| Layer 7 Protocols                              | Missing                                                                                                                                                  | P3       | Regex on payload; prefer DPI later, order step 24.                                                                   |
| Connection tracking settings (timeouts, loose) | Missing                                                                                                                                                  | P3       |                                                                                                                      |
| FastTrack                                      | Partial: kept off for marked connections (`E/wan.ts`)                                                                                                    | P3       | Toggle in advanced only.                                                                                             |

### IP: Hotspot

| Item                           | Polaris today                                                      | Priority | Notes                                                                    |
| ------------------------------ | ------------------------------------------------------------------ | -------- | ------------------------------------------------------------------------ |
| Servers, server profiles       | Has: `portal/hotspot.ts`                                           | P1       |                                                                          |
| Users, user profiles, vouchers | Has: `portal/hotspot.ts`, `portal/vouchers.ts`                     | P1       |                                                                          |
| Active sessions                | Has: `portal/service.ts` (`/ip/hotspot/active`)                    | P1       |                                                                          |
| Walled garden                  | Partial: IP entries, `portal/hotspot.ts`; hostname entries Missing | P1       |                                                                          |
| IP bindings, hosts, cookies    | Missing                                                            | P2       | Letting a device bypass the portal (a printer) belongs in the simple UI. |
| Login page files               | Has: uploaded through `/file` (`portal/files.ts`)                  | P1       |                                                                          |

### IPv6

| Item                                               | Polaris today                                                                         | Priority | Notes                                                                                              |
| -------------------------------------------------- | ------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------- |
| Addresses                                          | Missing                                                                               | P1       |                                                                                                    |
| DHCPv6 Client (prefix delegation)                  | Missing on RouterOS (the Linux plan has IPv6, `plan.ts`)                              | P1       | Order step 5.                                                                                      |
| DHCPv6 Server                                      | Missing                                                                               | P2       |                                                                                                    |
| ND (router advertisements), neighbors              | Partial: neighbors read for the client list (`E/clients/service.ts`); no RA settings  | P1       |                                                                                                    |
| Firewall (filter, NAT, mangle, raw, address lists) | Partial: raw and address lists for per-device rules (`E/clients/rules.ts`); no filter | P1       | A device blocked on IPv4 is also blocked on IPv6 already; the default WAN-input filter is the gap. |
| Pool, routes, settings, ND proxy                   | Missing                                                                               | P2       |                                                                                                    |

### MPLS

| Item                                                | Polaris today | Priority | Notes                          |
| --------------------------------------------------- | ------------- | -------- | ------------------------------ |
| LDP, interfaces, forwarding table, VPLS, TE tunnels | Missing       | P3       | Provider-level; advanced only. |

### Routing

| Item                                                    | Polaris today                                         | Priority | Notes |
| ------------------------------------------------------- | ----------------------------------------------------- | -------- | ----- |
| Tables                                                  | Partial: created for load-balanced lines (`E/wan.ts`) | P2       |       |
| BGP (connections, templates, sessions)                  | Missing                                               | P3       |       |
| OSPF (instances, areas, interface templates, neighbors) | Missing                                               | P3       |       |
| RIP                                                     | Missing                                               | P3       |       |
| Filters (rules, selectors)                              | Missing                                               | P3       |       |
| BFD                                                     | Missing                                               | P3       |       |
| Route status, nexthops, stats                           | Missing                                               | P2       |       |
| IGMP Proxy, PIM                                         | Missing                                               | P3       |       |

### System

| Item                                                                  | Polaris today                                                                                                                                                                                                                                                                                                                                                                                              | Priority | Notes                                                                                   |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------- |
| Resources (CPU, memory, uptime, version, board)                       | Has: System > Overview health card with disk, serial, temperature and voltage where reported (`E/system.ts` `readHealth`, `A/equipment/system-panel.tsx`)                                                                                                                                                                                                                                                  | P1       | Simple: a health card.                                                                  |
| Clock, time zone, NTP client and server                               | Partial: time zone and NTP client (on/off, up to 4 servers) are editable, `E/system.ts` (parsing), `E/system-service.ts` (calls), `A/equipment/system-*.tsx` (screens); NTP server and sync status not shown                                                                                                                                                                                               | P1       | A wrong clock breaks certificates and schedules.                                        |
| Identity                                                              | Has: rename in System > Overview (`E/system-service.ts` `setIdentity`)                                                                                                                                                                                                                                                                                                                                     | P1       | Rename the router.                                                                      |
| Users, groups, SSH keys, active, AAA                                  | Partial: users list, add, change password, move between groups, remove (`A/equipment/system-users.tsx`); the account Polaris signs in with cannot be removed, moved or re-keyed from here, so the router's own admin password is not changeable yet; group policies are read, not edited; no SSH keys, active sessions or AAA                                                                              | P1       | Simple: change the admin password, add a read-only user. Advanced: groups and policies. |
| Packages, upgrade, RouterBOARD firmware                               | Partial: installed vs latest, check for updates, install (confirmed, warns of the reboot) and RouterBOARD firmware upgrade (`A/equipment/system-updates.tsx`); the channel is shown, not changed; individual packages are not listed                                                                                                                                                                       | P1       | Simple: "update available", with channel (stable, long-term).                           |
| Reboot, shutdown                                                      | Partial: reboot with confirmation (`E/system-service.ts` `reboot`); no shutdown                                                                                                                                                                                                                                                                                                                            | P1       |                                                                                         |
| Reset configuration                                                   | Missing                                                                                                                                                                                                                                                                                                                                                                                                    | P2       | Destructive: typed confirmation, backup offered first.                                  |
| Backup, export                                                        | Partial: binary backup and text export made on demand, kept on the router, history list and removal; only the text export downloads through Polaris, and only when the router returns it whole (REST cuts file contents at a few KiB, so a binary backup or a large export stays on the router - an SFTP or `/tool/fetch` path is the follow-up); restore is P2 and not built, nor is a copy kept in Drive | P1       | Order step 13. Download, or keep in Drive.                                              |
| Scheduler                                                             | Missing                                                                                                                                                                                                                                                                                                                                                                                                    | P2       | Polaris schedules its own; existing entries are shown read-only.                        |
| Scripts, script jobs, environment                                     | Partial: an undo job is created and removed for the confirm window (`E/network-service.ts`); no editor                                                                                                                                                                                                                                                                                                     | P2       | Never edit Polaris' own.                                                                |
| Certificates (import, create, Let's Encrypt)                          | Partial: trusted authorities for DoH import and replace themselves (`E/ros-dns.ts`); no general import, create, or Let's Encrypt                                                                                                                                                                                                                                                                           | P2       | Needed for HTTPS to the router, hotspot HTTPS.                                          |
| Logging (rules, actions)                                              | Missing                                                                                                                                                                                                                                                                                                                                                                                                    | P1       | See Log.                                                                                |
| LEDs                                                                  | Missing                                                                                                                                                                                                                                                                                                                                                                                                    | P3       |                                                                                         |
| Health (temperature, voltage, fans, PSU)                              | Partial: temperature and voltage shown on the health card; fans, PSU and alerts not                                                                                                                                                                                                                                                                                                                        | P2       | Alerts, order step 2.                                                                   |
| History (undo/redo list)                                              | Missing; Polaris keeps its own confirm-or-undo                                                                                                                                                                                                                                                                                                                                                             | P3       |                                                                                         |
| Watchdog, auto-upgrade                                                | Missing                                                                                                                                                                                                                                                                                                                                                                                                    | P2       |                                                                                         |
| RouterBOARD settings (boot device, protected bootloader, mode button) | Missing                                                                                                                                                                                                                                                                                                                                                                                                    | P3       |                                                                                         |
| Safe Mode                                                             | Has an equivalent: the 120 s confirm window and undo job (`E/network-service.ts`)                                                                                                                                                                                                                                                                                                                          | P1       |                                                                                         |
| Support file, password, license, disks, hardware                      | Missing                                                                                                                                                                                                                                                                                                                                                                                                    | P3       | The support file download is P2.                                                        |

### Queues

| Item                              | Polaris today                                                                                                                                                                                                                                                                                                                                 | Priority | Notes                                                                                               |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------- |
| Simple queues                     | Has, unverified on a router: editor with targets, max-limit, limit-at, burst, schedule and pause, list with live rates, and the Clients caps shown and changed in the same list through the same action (`E/queues.ts`, `E/queue-service.ts`, `A/equipment/queues-panel.tsx`, `queue-dialogs.tsx`, `queue-actions.ts`); no priority or parent | P1       | Simple: a speed limit on a device or network. Advanced: target, max-limit, burst, priority, parent. |
| Queue tree                        | Missing                                                                                                                                                                                                                                                                                                                                       | P2       |                                                                                                     |
| Queue types (PCQ, fq_codel, CAKE) | Has for fq_codel and CAKE, unverified on a router: one smart queue per internet line with the line's download and upload (`E/queues.ts` `smartRecords`); no PCQ                                                                                                                                                                               | P1       | A "reduce lag under load" toggle is the simple form.                                                |
| Interface queues                  | Missing                                                                                                                                                                                                                                                                                                                                       | P3       |                                                                                                     |

### Files, Log, RADIUS

| Item                                         | Polaris today                                                                                                                                                                                          | Priority | Notes                                                          |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | -------------------------------------------------------------- |
| Files (list, upload, download, delete)       | Partial: upload for portal pages (`portal/files.ts`, `/file`); no browser                                                                                                                              | P2       | Backups and exports land here, so it follows Backup.           |
| Log (live, filters, topics)                  | Partial: recent entries newest first, topic filter, search, pages of 50 up to 200 (`E/system.ts` `logPage`, `A/equipment/system-log.tsx`); not live (refresh button), reads the router's in-memory log | P1       | Searchable, filtered by topic, readable without a terminal.    |
| Logging actions (remote syslog, memory size) | Missing                                                                                                                                                                                                | P2       |                                                                |
| RADIUS (servers, incoming, services)         | Missing                                                                                                                                                                                                | P2       | Hotspot and 802.1X with Polaris as the server is a later step. |

### Tools

| Item                                          | Polaris today                                                                                                                                                                                                                           | Priority | Notes                                                                                                                                                                       |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ping, traceroute                              | Has: both run from the router with source interface or address, bounded count and hops (`T/service.ts` `runPing`, `runTraceroute`; `T/shapes.ts`; `A/tools/ping-panel.tsx`, `trace-panel.tsx`). Ping adds a row per probe as it returns | P1       | Not verified against a real router; the reply field names follow the RouterOS manual.                                                                                       |
| Torch                                         | Partial: top flows on one interface for 1 to 10 seconds, clients named from the Clients list (`T/service.ts` `runTorch`, `T/parse.ts` `readTorch`, `A/tools/torch-panel.tsx`)                                                           | P2       | No live view, no filters beyond the interface.                                                                                                                              |
| Netwatch                                      | Missing                                                                                                                                                                                                                                 | P2       | Probes with up/down actions; alerts would join `R/alerts/`.                                                                                                                 |
| Bandwidth test, speed test                    | Missing                                                                                                                                                                                                                                 | P1       | Order step 4. Bandwidth test to another MikroTik needs that router's address and credentials and runs past the 15 second request limit, so it is a job: P2, not in step 3a. |
| IP Scan                                       | Missing                                                                                                                                                                                                                                 | P3       |                                                                                                                                                                             |
| Packet Sniffer, Traffic Generator             | Missing                                                                                                                                                                                                                                 | P3       | A capture download is P2.                                                                                                                                                   |
| Graphing                                      | Partial: reads whether `/tool/graphing/interface` is on and turns it on for every interface after a confirmation (`T/service.ts` `readGraphing`, `enableGraphing`; `A/tools/traffic-panel.tsx`). The chart is the readings of the visit | P1       | The router keeps its history as images on its own web page, which REST does not return: Polaris history per interface and per queue is still to build.                      |
| E-mail, SMS                                   | Missing                                                                                                                                                                                                                                 | P3       | Polaris sends alerts itself.                                                                                                                                                |
| MAC Server (MAC Telnet, MAC-WinBox, MAC ping) | Missing                                                                                                                                                                                                                                 | P2       | Show whether it is open to the LAN; offer to close it.                                                                                                                      |
| Profile (CPU by process)                      | Missing                                                                                                                                                                                                                                 | P3       |                                                                                                                                                                             |
| Wake on LAN                                   | Has: any device of the Clients list, MAC validated, sent from the interface the router learned it on (`T/service.ts` `wakeDevice`, `A/tools/wake-panel.tsx`), audited                                                                   | P1       | A device with no known interface is listed but cannot be woken.                                                                                                             |
| Fetch, RoMON, DNS lookup, flood ping          | Missing                                                                                                                                                                                                                                 | P3       |                                                                                                                                                                             |

### Container, Dot1X, Partition

| Item                                       | Polaris today | Priority | Notes                                 |
| ------------------------------------------ | ------------- | -------- | ------------------------------------- |
| Container (images, mounts, envs, config)   | Missing       | P3       | Polaris deploys containers elsewhere. |
| Dot1X (802.1X server and client, MAC auth) | Missing       | P2       | Wired port security for offices.      |
| Partition (RouterBOARD dual-boot)          | Missing       | P3       |                                       |

---

## Suggested implementation order

Each unit is meant to fit one PR. Prefer items that reuse what is already read.

1. **Land the open PRs** (#1701, #1702, #1703, #1705, #1707) - nothing below
   should start on the same files before they merge.
   1a. **Router management basics (WinBox System, P1)** - health card, identity,
   clock and NTP, admin password and users, services check (close winbox,
   telnet, ftp, www), reboot, firmware upgrade, backup and export (M). Built:
   everything but the services check, the admin-password change and backup
   restore (P2); see the System table.
2. **Starlink line status** (dish state, obstruction, outage) on the WAN panel,
   finishing the in-progress work (M).
3. **WAN health history and speed test** - keep probe latency and loss per line,
   graph it, on-demand and scheduled speed test (M).
   3a. **Router diagnostics (WinBox Log and Tools, P1)** - log viewer with topics,
   ping, traceroute, Wake on LAN, interface and queue graphs (M). Done for the tools: Tools screen
   with ping, traceroute, traffic, torch, Wake on LAN and graphing on/off; the log
   viewer and stored interface and queue history remain.
4. **PPPoE and IPv6 on RouterOS lines** - brings RouterOS to the Linux level (M). Done.
   4a. **WinBox Interfaces and IP gaps, P1** - Ethernet and PoE settings,
   interface enable/disable with counters, address and static-route editors,
   DHCP client options, hotspot walled-garden hostnames (M).
5. **Port forwards on RouterOS**, same dialog as Linux (M). Done.
   5a. **DNS, DDNS and UPnP (WinBox IP, P1)** - static DNS entries, DoH, cache
   flush, IP Cloud/DDNS hostname, UPnP toggle and mappings, live Connections
   table with kill (M). **Done**, REST field names not yet checked on a device.
   5b. **Queues (WinBox Queues, P1)** - simple-queue editor per device and network,
   smart queue (fq_codel or CAKE) toggle (M).
6. **Per-client traffic**: live rate and totals per device from RouterOS
   (accounting or queue counters) and AP bytes (M).
7. **Clients identified from Polaris**: link a device to a person through
   Places, sessions and apps; show the name and avatar (M).
8. **Sign in with Polaris on the guest portal**, with per-guest time, data and
   device limits and a per-guest speed cap (L).
9. **Merge Network filter into Router**: screens are Router > Filter; still to do: DNS
   rules per client and policy from the client sheet, one place for schedules (L).
10. **Per-person profiles and daily time quotas**, on top of 7 and 9 (L).
11. **Force Polaris DNS and block DoH/DoT bypass** (redirect port 53, deny known
    DoH endpoints) (M).
12. **Config history, diff and restore, scheduled router backups** (M).
13. **UniFi firmware status and upgrade, AP restart and locate** (M).
    13a. **Wi-Fi on RouterOS radios (WinBox WiFi, P1)** - SSID, password, band,
    channel and power through the `wifi` package, the same dialog as UniFi, and
    radio clients merged into Clients (L).
14. **Channel, width and power per AP, band steering and minimum RSSI** (L).
15. **Per-SSID schedule, rate limit and MAC filter** (M).
16. **Topology map** from the bridge, port and AP data already read (L).
17. **Firewall rules between networks** (zone matrix) with logging and hit
    counters (L).
18. **Geo-IP block and threat lists on the router** (M).
19. **WireGuard on the router**: remote access and site-to-site between sites (L).
20. **Roles per site and a cross-site dashboard** (L).
21. **Router tools for automations and the assistant** (M).
22. **IDS/IPS** where the vendor offers it, OPNsense first (XL).
23. **DPI, top apps and per-app blocking** (XL).
24. **New vendors**: OpenWrt, then OPNsense/pfSense, then Omada (XL each).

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
