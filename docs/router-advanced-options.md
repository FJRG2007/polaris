# Router app: advanced options and the road to replacing WinBox

The Router app has to replace WinBox and every router or access point dashboard, in the way
Home Assistant replaced the vendor apps of a house: one place, simple by default, nothing a
technician expects missing. Simple path first, an "Advanced" disclosure per dialog with the
full set, the simple defaults never removed.

This file has two parts. Part 1 is the option inventory and what phase 1 (this change)
delivers. Part 2 is the roadmap, ordered, with what exists today marked on every item.

Legend for "today": **done** (shipped before phase 1), **P1** (delivered by phase 1),
**no** (nothing yet), **partial** (some of it, said where).

Constraints that apply to every item (repo `CLAUDE.md`): no screen asks for a terminal or a
file edit; every setting has a working default in code; every change to a router goes through
the apply flow (undo job started before the change, canceled only once the router answers,
run at once on a failed change); a router write never truncates before it writes.

---

## Part 1: option inventory (phase 1)

Reference sets: MikroTik RouterOS 7 (`/ip dhcp-server`, `/ip dhcp-server network`,
`/ip dhcp-server lease`, `/ip route`, `/ip firewall mangle`, `/ip dhcp-client`) and the UniFi
Network `wlanconf` record.

### Internet lines (WAN)

| Option                                          | Today     | RouterOS / UniFi field                                                                                                    | Plan                                                                                                                                                                                          |
| ----------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Failover or balance across lines                | done      | recursive `/ip route`, `/ip firewall mangle` PCC                                                                          | -                                                                                                                                                                                             |
| Number of lines                                 | done      | -                                                                                                                         | up to 8 (`MAX_WANS`; was 4, BUG-0412)                                                                                                                                                         |
| Provider ports recognized even with no line yet | done      | `/interface/list/member`, the `WAN` list (BUG-0412)                                                                       | -                                                                                                                                                                                             |
| Probe address, one per line                     | done      | `/ip route` `check-gateway=ping` through the probe                                                                        | -                                                                                                                                                                                             |
| Weight in balance mode                          | done      | PCC slots                                                                                                                 | -                                                                                                                                                                                             |
| DHCP or static gateway                          | done      | `/ip dhcp-client`, `/ip route gateway`                                                                                    | -                                                                                                                                                                                             |
| Distance (priority) per line                    | P1        | `/ip route distance`                                                                                                      | Advanced, empty = place in the list; two lines may not tie                                                                                                                                    |
| MSS clamp                                       | P1        | `/ip firewall mangle` `change-mss`, `new-mss=clamp-to-pmtu`                                                               | Advanced checkbox per line                                                                                                                                                                    |
| DNS from the line, yes/no/leave                 | P1        | `/ip dhcp-client use-peer-dns`                                                                                            | Advanced, DHCP lines; given back on release                                                                                                                                                   |
| Check interval and failure threshold            | remaining | `check-gateway=ping` has a fixed interval; custom values need `/tool netwatch` with up/down scripts that toggle the route | Reason: the scripts toggle a route state that the reconcile would fight on every apply, and the undo job cannot restore a state the router decided later. Needs its own design (phase 2, WAN) |
| Several probes per line                         | remaining | one recursive route per probe, line down when all fail                                                                    | Needs the same Netwatch design; one probe is not a limit of RouterOS but of the current check                                                                                                 |
| PPPoE                                           | remaining | `/interface pppoe-client` (user, password, `add-default-route=no`)                                                        | Needs a sealed secret per line like the router password; phase 2                                                                                                                              |
| MTU per line                                    | remaining | `/interface ethernet mtu`, `/interface pppoe-client` `max-mtu`                                                            | Changes the physical link; needs the operator's confirmation flow; phase 2                                                                                                                    |
| Outage history                                  | no        | Polaris-side probe log                                                                                                    | Phase 2                                                                                                                                                                                       |

### Networks (VLAN)

| Option                                                   | Today     | RouterOS / UniFi field                                                          | Plan                                                                                                                                        |
| -------------------------------------------------------- | --------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| VLAN id, subnet, router address                          | done      | `/interface vlan`, `/ip address`                                                | -                                                                                                                                           |
| Role (trusted, guests, home automation), internet yes/no | done      | `/ip firewall filter`                                                           | -                                                                                                                                           |
| DHCP on/off                                              | done      | `/ip dhcp-server`                                                               | -                                                                                                                                           |
| Dedicated access ports, trunk ports                      | done      | `/interface bridge vlan`, `/interface bridge port pvid`                         | -                                                                                                                                           |
| DHCP range                                               | P1        | `/ip pool ranges`                                                               | Advanced, empty = usual range; may not leave the subnet or hold the router's address                                                        |
| Lease time                                               | P1        | `/ip dhcp-server lease-time`                                                    | Advanced, 10 min to 30 days in presets; written as `30m`, `4h`, `7d` as RouterOS reports them                                               |
| DNS servers handed out                                   | P1        | `/ip dhcp-server network dns-server`                                            | Advanced, up to 4, empty = the router                                                                                                       |
| Search domain                                            | P1        | `/ip dhcp-server network domain`                                                | Advanced                                                                                                                                    |
| NTP server handed out                                    | P1        | `/ip dhcp-server network ntp-server`                                            | Advanced                                                                                                                                    |
| Fixed addresses (reservations by MAC)                    | P1        | `/ip dhcp-server lease` (`mac-address`, `address`, `server`)                    | Advanced, up to 64; removed before their server; the operator's own leases are never touched                                                |
| Isolation between clients (wired)                        | remaining | `/interface bridge port horizon` or a filter rule                               | Needs the port to be a bridge horizon member, which changes forwarding for every network on the bridge; phase 2 with the firewall templates |
| mDNS between networks                                    | no        | `/ip dns` is not enough; needs a UDP 5353 reflector, RouterOS has none natively | Needs a Polaris-side reflector or the Polaris VLAN interfaces (see 2.7); phase 2                                                            |
| Inter-VLAN rules beyond the three roles                  | no        | `/ip firewall filter`                                                           | Phase 2, firewall                                                                                                                           |

### Wi-Fi (UniFi `wlanconf`)

| Option                                    | Today     | UniFi field                                                           | Plan                                                                                  |
| ----------------------------------------- | --------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| SSID, WPA2 / WPA2+WPA3 / WPA3, passphrase | done      | `name`, `wpa_mode`, `wpa3_support`, `wpa3_transition`, `x_passphrase` | -                                                                                     |
| Bands 2.4 / 5 / 6 GHz                     | P1        | `wlan_bands`                                                          | Advanced, none checked = 2.4 + 5; 6 GHz only with WPA3                                |
| Hidden SSID                               | P1        | `hide_ssid`                                                           | Advanced                                                                              |
| Client isolation                          | P1        | `l2_isolation`                                                        | Advanced                                                                              |
| Fast roaming (802.11r)                    | remaining | `fast_roaming_enabled`                                                | Not verified against a live controller in this pass; phase 2                          |
| Minimum data rate                         | remaining | `minrate_ng_*`, `minrate_na_*`                                        | Same                                                                                  |
| Band steering                             | remaining | `band_steering_mode`                                                  | Same                                                                                  |
| WPA3 PMF mode for 6 GHz                   | remaining | `pmf_mode`                                                            | Same; today 6 GHz is accepted only with WPA3 and the controller's default PMF applies |

### Networks and lines not applied yet

A network or internet line added but not applied is kept in the browser (`plan-draft.ts`),
offered back only over the plan it was made from, to the same account, for 30 days or until
the router is removed, and marked "Not applied yet" in the list. Wi-Fi passwords are never
kept there: the screen names the network whose password has to be typed again before Apply
is offered (BUG-0412). A draft dropped because the plan under it changed is announced on
screen, not silently discarded. Each tab remembers what it last read or wrote there, so
discarding or applying a draft in one tab clears only that tab's own entry: a newer draft
kept by another tab since is left alone instead of being erased underneath it.

A saved networks or internet-lines plan that cannot be read (a schema change this install
never migrated, storage corruption) stops the other one from being applied instead of being
treated as empty, which would otherwise read as "remove everything" and write that to the
router: applying networks refuses outright when the stored lines plan is unreadable
(`linesUnreadable`), and applying lines refuses the same way when the stored networks plan
is unreadable (`networksUnreadable`). The one way out of a deadlock where both are unreadable
is that applying lines then goes ahead anyway, writing only the internet lines and leaving
every network record untouched (`linesOnly` in `lib/router/equipment/wan.ts`) - which repairs
the lines plan's own storage and lets the next networks apply through
(`lib/router/equipment/network-service.ts`).

### Applying internet lines never cuts the line that carries them

A lone DHCP line manages itself: with no other line to fail over to, Polaris leaves its
lease's own default route in charge instead of writing one over it, so neither its DHCP
client nor its routes are touched (`routesLine` in `lib/router/equipment/wan.ts`). Two
exceptions: choosing whether to use the provider's DNS writes that one setting to the
client, and a line Polaris already routed while there were others keeps its routes. A line
leaving the plan keeps its own route until its replacement proves it has a lease to take
over with, and Apply is refused first rather than removing the old route with nothing yet
in its place (`takeover`). The confirmation names any change that would write to a line's
DHCP client at all (`touchesDhcpClient`), since RouterOS does not document whether that
renews the lease. The same "somebody turned `vlan-filtering` off" confirmation below applies
here too: a WAN apply and a client's fixed IP ask before turning it back on, not only a
network apply (`keepsFiltering` in `lib/router/equipment/network-service.ts`).

### The port to the access points, found automatically

Wi-Fi with no trunk port needs one chosen before Apply. The screen asks each adopted UniFi
controller which access points it has, then the router which port each one's MAC sits behind
(`/interface/bridge/host`), and checks the port found in the unapplied change. Nothing
reaches the router until Apply, and a port somebody unchecks is not checked again. The
search only starts once a network is actually being added or changed, never from merely opening the screen, and the
same search behind the Polaris server's own port (2.2) never proposes a port a network
already keeps as its own. A port chosen, or explicitly searched for, while an earlier search
is still running is never replaced or cleared by that search's answer when it lands late.
`vlan-filtering=yes` is written to the bridge only for a network
that keeps a port of its own, so Wi-Fi that only rides a trunk to an access point leaves every
other port exactly as it was wired (`needsVlanFiltering` in `lib/router/equipment/networks.ts`;
see also `CLAUDE.md`).

The networks go on the bridge those ports belong to, whatever it is called (`carrierOf` in
`lib/router/equipment/carrier.ts`). An access point on a port that belongs to no bridge is found
by the address the router learned there, and its networks go on that port directly, with no
bridge touched. An internet port is never proposed: the managed lines, the router's `WAN` list
and the ports with a DHCP client are left out. Ports that share no bridge are refused before
anything is written, and the server's own port is not filled in when it is the one apart. When somebody
turned `vlan-filtering` off in the router after Polaris turned it on, the next Apply asks before
turning it back on.

A rename of the bridge or port the router already took is not refused for it, but only when
every port keeps doing the same job it already did: a port dedicated to one network turning
into a trunk port carrying several tagged (or the other way around), or the whole plan
moving from riding on a bridge to riding directly on a port with no bridge at all (or the
other way around), is refused before anything is written, the same as a port the router
never took at all (`keepsPorts` in `lib/router/equipment/carrier.ts`).

### Compatibility

Every new field has a default in the schema, so a plan saved before phase 1 parses unchanged
and renders the records it always did, with one visible difference: the DHCP server now always
carries `lease-time=30m` (RouterOS's own default) and the DHCP network carries empty `domain`
and `ntp-server`, so clearing an option later clears it on the router. Wi-Fi records now
always carry `wlan_bands`, `hide_ssid` and `l2_isolation`. No migration.

---

## Part 2: roadmap

Order of work: 2.1 first because every other section stands on it, then 2.2 and 2.3 (what
people open the app for), 2.4 (removes the controller container), 2.5, 2.6, 2.8. 2.7 is built
by another agent and only referenced here. Vendors (2.9) are an abstraction that must exist
before the second vendor is started, not after.

### 2.1 Networks, VLAN, DHCP, DNS

| Item                                                                                                                                               | Today                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| VLAN, subnet, role, DHCP, access and trunk ports                                                                                                   | done                                                                                    |
| Advanced DHCP (range, lease, DNS, domain, NTP, fixed addresses)                                                                                    | P1                                                                                      |
| Local DNS names (`nas.home` to an address; static `/ip dns static`, owned records)                                                                 | partial: A, AAAA, CNAME add/edit/remove on the router's own DNS, not scoped per network |
| Per-network ad and tracker blocking (a DNS blocklist applied to the DNS servers handed to that network; the router forwards to a Polaris resolver) | no                                                                                      |
| NTP service on the router itself (`/system ntp server`)                                                                                            | no                                                                                      |
| mDNS between chosen networks (reflector, see 2.7)                                                                                                  | no                                                                                      |
| Per-network IPv6 (prefix delegation, RA)                                                                                                           | no                                                                                      |
| Plan history and one-click restore of an earlier plan                                                                                              | no (the undo job covers one change only)                                                |

Order: local DNS names, NTP, ad blocking, mDNS, IPv6, history.

### 2.2 Clients and devices

Screen: Router > Clients (`/router/clients`), a page of devices read from the router and
the access points Polaris adopts, searched and filtered on the server.

| Item                                                                                                                        | Today                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Live list: name, MAC, maker, address, network, port or access point, signal, first and last seen                            | done (RouterOS leases, ARP, bridge hosts; native access point informs); a device seen only on a port facing the provider is hidden behind a "Show internet side" switch, since it is not this router's own client; the router's own bridge is named "Main network" for people, its interface kept as a tooltip              |
| Rename a device (kept in Polaris, shown everywhere)                                                                         | done                                                                                                                                                                                                                                                                                                                        |
| Fixed IP from the list (writes a reservation in the network's plan, 2.1)                                                    | done; only for addresses in a network with DHCP that Polaris manages                                                                                                                                                                                                                                                        |
| Block a device                                                                                                              | done for RouterOS: `/ip firewall raw` drop on the MAC, over IPv4 and IPv6, ahead of every other rule. Not for a controller's UniFi clients (`block-sta`)                                                                                                                                                                    |
| Restrict a device (local network but not the internet, or not named destinations), optionally only during a day/time window | P1: `/ip firewall raw` rules ahead of the operator's, also cutting a connection already open when the window starts                                                                                                                                                                                                         |
| Rate limit                                                                                                                  | done for RouterOS: `/queue simple` on the device's IPv4 addresses. IPv6 traffic is not capped. Not for UniFi (user group)                                                                                                                                                                                                   |
| Group devices into a named policy that carries one restriction and one cap, applied to every member                         | P1 (`router/clients/policy-dialog.tsx`, `clients/policies.ts`); up to 32 policies, 20,000 members, 96 members capped at once; a device's own restriction and cap still apply beside its policy's, with the stricter restriction and the device's own cap winning                                                            |
| Usage now and total                                                                                                         | Wi-Fi clients of Polaris's own access points, and any device with a cap (its queue counts); not per wired device: RouterOS keeps no per-device counter without `/ip accounting` or Kid Control                                                                                                                              |
| Device type and vendor from MAC prefix                                                                                      | P1: type guessed from the DHCP vendor class, the device's host name, then its maker, in that order, shown as a guess, never fact (`clients/device-kind.ts`); vendor done against the IEEE's own MA-L/MA-M/MA-S registries, regenerated from their CSVs by `scripts/gen-oui.mjs`; a private (random) MAC is reported as such |
| This device, marked on the operator's own connection                                                                        | P1: blocking, restricting or capping it refuses unless the operator confirms cutting off the device they are using; a protected address (the router itself) always refuses                                                                                                                                                  |
| A scheduled pass keeps every policy member's addresses current                                                              | P1: a device's new DHCP lease or new IPv6 address is folded into its policy's rules within a minute (`api/cron/router-device-policies`), so a restriction is not something a reconnect walks around                                                                                                                         |
| Move a device to another network (reservation plus Wi-Fi/VLAN assignment)                                                   | remaining: a lease in another subnet does nothing unless the device is also moved to that VLAN (port PVID or SSID), which changes forwarding for others; needs its own design                                                                                                                                               |
| Clients behind a UniFi controller (`stat/sta`)                                                                              | no: the list reads the router and Polaris's own access points                                                                                                                                                                                                                                                               |

Remaining decisions: a cap follows the address it was set on, not the MAC (RouterOS queues
match addresses); fix the address first to keep it. A block or restriction holds against
traffic through the router, not between two devices on the same switch.

### 2.3 Internet and inbound

| Item                                                                | Today                                                                                                                                                                  |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Failover, balance, probe, weight, static gateway or DHCP            | done                                                                                                                                                                   |
| Distance, MSS clamp, DNS from the line                              | P1                                                                                                                                                                     |
| PPPoE                                                               | no                                                                                                                                                                     |
| Check interval, failure threshold, several probes (Netwatch design) | no                                                                                                                                                                     |
| Port forwards (`/ip firewall nat dst-nat`, with hairpin)            | partial (the Router app has a forward dialog for the Linux machine, not for RouterOS)                                                                                  |
| UPnP / NAT-PMP (`/ip upnp`) with the list of active mappings        | done for UPnP (`/ip upnp`, mappings with the client name); no NAT-PMP                                                                                                  |
| Dynamic DNS (provider update from Polaris, or `/ip cloud`)          | partial: `/ip cloud` DDNS name on/off, no provider update                                                                                                              |
| VPN into the router (WireGuard server and peers)                    | done for RouterOS: interfaces, road-warrior peers, device wizard with a QR shown once (`E/wireguard.ts`, `E/wireguard-service.ts`); the separate VPN app is unaffected |
| Outage history and uptime per line                                  | no                                                                                                                                                                     |

Order: port forwards, PPPoE, Netwatch design (interval, threshold, probes), outage history.

### 2.4 Wi-Fi, access points and switches, pushed natively

Goal: Polaris talks to adopted UniFi access points and switches itself, with no controller
container.

| Item                                                                                                         | Today                                                                     |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| SSID per VLAN, security, bands, hidden, isolation                                                            | P1, through a UniFi controller (the managed container or an existing one) |
| Adoption through DHCP option 43                                                                              | done (needs a controller)                                                 |
| Direct adoption and configuration of an AP without a controller (inform protocol, then a signed config push) | no                                                                        |
| Fast roaming, minimum rate, band steering                                                                    | no                                                                        |
| Channel and transmit power per radio, channel planning                                                       | no                                                                        |
| PoE per switch port, port profiles, port mirroring                                                           | no                                                                        |
| Firmware list, update and schedule                                                                           | no                                                                        |
| Client signal and AP load                                                                                    | no                                                                        |

Order: direct adoption (`inform` receiver exists for the controller path: `test/router/equipment/inform/`), then SSID push with
the P1 fields, then roaming/rates/steering, channels, switch ports and PoE, firmware.
Risk: the vendor protocol is undocumented outside the community; each step needs hardware to
be verified and must degrade to the controller path.

### 2.5 Firewall between networks

| Item                                                                                                                                      | Today |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| Three roles (trusted, guests, home automation)                                                                                            | done  |
| Rule table between networks (from, to, ports, action), as a matrix                                                                        | no    |
| Templates: "guests reach the internet only", "cameras reach Polaris only", "printer reachable from trusted", "kids network with schedule" | no    |
| Rules by device or group, not only by network                                                                                             | no    |
| Counters and a log of drops                                                                                                               | no    |
| Show the router's own rules (not Polaris's) read only                                                                                     | no    |

Order: matrix (read), templates, custom rules, device rules, counters.
All rules are owned records placed before the operator's, as the roles are today.

### 2.6 Captive portal (hotel style)

Flow: an open or password SSID, a page asks the guest to register or enter a code or voucher,
only then access.

| Item                                                                                                                                      | Today                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Guest network with internet only                                                                                                          | done                                                       |
| Walled garden: unauthenticated clients may reach only the Polaris portal and DNS (RouterOS `/ip hotspot` on the network's VLAN interface) | done on RouterOS; UniFi guest portal no                    |
| Portal page: name and email or phone form, terms, branding                                                                                | done (branding is the Polaris name and the network's name) |
| Vouchers and codes: generate, print, expire, limit time and data per code                                                                 | done                                                       |
| Session list and revoke                                                                                                                   | done                                                       |
| Rate limit per guest                                                                                                                      | done (per address and per network)                         |
| Guest data retention and deletion                                                                                                         | done                                                       |

Design and the reasons for it: [router-captive-portal.md](router-captive-portal.md).

Order: walled garden with a single "accept terms" page, vouchers, registration form,
sessions and limits, branding. Needs the Polaris public URL to be reachable from the guest
network (the Polaris VLAN interface of 2.7).

### 2.7 Polaris on every network (built by another agent)

The Polaris server gets a VLAN interface on every network so Places discovers cameras and
IoT devices on isolated networks. Referenced, not built here. Dependencies from this
roadmap: the mDNS reflection of 2.1 and the captive portal of 2.6 use these interfaces; the
home automation role keeps its rule that only Polaris is reachable.

| Item                                                                       | Today            |
| -------------------------------------------------------------------------- | ---------------- |
| Polaris reaches the home automation network by an allowed firewall rule    | done             |
| A VLAN interface of the Polaris host on each network, with its own address | no (other agent) |

### 2.8 Monitoring and safety (cross-cutting)

| Item                                                                                                          | Today                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Confirm-or-revert on every change (router-side undo job)                                                      | done                                                                                                                                                                          |
| Reachability probe of equipment                                                                               | partial (status per equipment)                                                                                                                                                |
| Backup of the router configuration before the first apply, download and restore (`/export`, `/system backup`) | partial (on-demand backup and export from System > Backups, kept on the router with a history list; not taken automatically before the first apply, and restore is not built) |
| Audit log of who changed what                                                                                 | no                                                                                                                                                                            |
| Alerts: line down, AP offline, new device, router unreachable, change refused                                 | done                                                                                                                                                                          |

### 2.9 Vendors

| Vendor                          | Today                                                                          | Plan                       |
| ------------------------------- | ------------------------------------------------------------------------------ | -------------------------- |
| MikroTik RouterOS (REST)        | done for networks and lines                                                    | First, complete 2.1 to 2.6 |
| UniFi (controller API)          | done for Wi-Fi networks and listing                                            | First; then native (2.4)   |
| OpenWrt (ubus / uci over HTTP)  | partial (the VPN app can set up an OpenWrt node by script; not the Router app) | Second                     |
| pfSense / OPNsense (REST / API) | no                                                                             | Third                      |
| TP-Link Omada (controller API)  | no                                                                             | Fourth                     |

Before the second vendor: extract the vendor-neutral model (network, line, reservation,
Wi-Fi, firewall rule, client) from `networks.ts` and `wan.ts`, which today render RouterOS
records directly. Each vendor then implements `desiredState` for the neutral model, and the
screens never name a vendor field.
