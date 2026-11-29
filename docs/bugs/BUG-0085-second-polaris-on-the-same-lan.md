# BUG-0085: A second Polaris on the same network can take things from the first

- Area: Network / mDNS / DNS follow / firewall / router / Places
- Status: Partly fixed, watching
- Reported: 2026-11-29

## Scenario

The owner's production Polaris runs at home. They plug a second machine into the same
LAN to install a Polaris for a customer. Nobody edits `.env` or runs a command. The
second box must not affect the first in any way.

## What went wrong

1. Both boxes announced `polaris.local`, `*.plr.local` and `Polaris._http._tcp.local`
   with no RFC 6762 probing, so the name flapped between them.
2. The instance address list carried a hard-coded `polaris.local` (the other box).
3. The public-address follower could repoint DNS records the other instance wrote when
   both shared a Cloudflare account.
4. Firewall detectors could auto-ban the router (hairpin NAT shows every LAN client as
   the router) or the box's own LAN.
5. The router app could start a DHCP server on a network that already has one.
6. Two installs on one Philips account used the same MQTT client id and kicked each other.
7. A Cloudflare named tunnel already connected elsewhere was not warned about.
8. Call port probes counted a forward landing on another Polaris as reachable.

## Fix

- `dashboard/mdns/naming.mjs` + `responder.mjs`: probe (RFC 6762 s8.1, s8.2 tiebreak),
  conflict reset (s9), Avahi-style `polaris-2.local`; the app wildcard follows the index
  (`*.plr-2.local`); choice persisted in `mdns-name` on the `polaris-hostip` volume.
  `apps/web/src/lib/local-name.ts` reads it for screens, certificate SANs, the edge route.
- `instance-identity.ts`: LAN IP before the real `.local` name, no hard-coded one.
- `lib/dns/instance-tag.ts` + `domain-address-sync.ts`: records tagged
  `polaris-instance:<id>` in the Cloudflare comment; others' records never edited.
- `lib/own-networks.ts` + `waf-intel-service.ts`: automatic bans skip own LAN and router.
- `lib/router/plan.ts` / `service.ts`: DHCPDISCOVER probe, refusal `otherDhcp`.
- `apps/places/.../philips-cloud.ts`: client id carries an instance hash.
- Items 7 and 8: not yet fixed.
