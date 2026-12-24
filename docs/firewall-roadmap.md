# Firewall - feature roadmap (parity with OPNsense / CrowdSec / Coraza / fail2ban / Cloudflare / FortiGate / PAN-OS)

Firewall is a built-in top-level app (`/firewall`) and the one firewall engine for
the network (Router), the apps run in Deploy, Polaris itself and external domains
that are not hosted here (Cloudflare-style: traffic comes through Polaris either by
pointing the domain's DNS at it or through an outbound tunnel from the origin,
chosen per domain). This is the parity inventory that drives the next phases.

Statuses were checked against the code on 2026-12-21. **have** - a user can do it
from the dashboard; **partial** - some of it, the gap is named; **missing** - nothing
on screen. User features only; licensing and crypto internals are out of scope.
Paths are relative to `dashboard/` unless they start with `crates/`.

Short names: `web` = `apps/web/src`, `core` = `packages/core/src`, `guard` =
`services/edge-guard/src`.

## Sources

One line per source; the feature lists below were checked against these pages.

- Cloudflare WAF overview (custom rules, rate limiting, managed rules, payload logging, security events and analytics): https://developers.cloudflare.com/waf/
- Cloudflare bots (Bot Fight Mode, Super Bot Fight Mode, Bot Management scores): https://developers.cloudflare.com/bots/
- Cloudflare cache (cache rules, tiered cache, cache reserve, purge): https://developers.cloudflare.com/cache/
- Cloudflare Scrape Shield (email address obfuscation, hotlink protection): https://developers.cloudflare.com/waf/tools/scrape-shield/
- OPNsense firewall manual (aliases, categories, floating rules, NAT, schedules, shaper, rate and connection limits, diagnostics): https://docs.opnsense.org/manual/firewall.html
- CrowdSec introduction (scenarios, bouncers, decisions, community blocklists, console, AppSec WAF): https://docs.crowdsec.net/docs/intro
- Coraza introduction (SecLang rules, OWASP Core Rule Set, audit loggers): https://coraza.io/docs/tutorials/introduction/
- fail2ban readme (log-scanning jails, timed bans, IPv6, ready-made sshd and Apache filters): https://github.com/fail2ban/fail2ban
- PAN-OS documentation index (App-ID, User-ID, Threat Prevention, URL Filtering, Decryption, DNS Security, custom signatures): https://docs.paloaltonetworks.com/pan-os
- FortiGate 7.4 documentation index (lists IPS, advanced threat protection and DLP guides by title only; profile-level items below are from general product knowledge, not read in full): https://docs.fortinet.com/product/fortigate/7.4
- pfSense is treated as OPNsense for this inventory (same pf-based feature set).

Rows for Cloudflare DNS proxy, Tunnel and SSL modes, and for CRS paranoia levels,
come from general product knowledge; their landing pages did not list them.

## Summary

| State | Rows |
| --- | --- |
| have | 60 |
| partial | 18 |
| missing | 70 |

The biggest gaps are listed at the end, in the order they should be built.

## 1. Rules

| Feature | State | Where / gap |
| --- | --- | --- |
| Custom rules: conditions on address, host, path, method, user agent, query | have | `core/waf-rules.ts`, `core/schemas/deploy.ts`, `web/app/(app)/firewall/rule-editor.tsx` |
| Nested condition groups (all / any), depth-limited | have | `core/waf-expression.ts`, `web/app/(app)/firewall/condition-builder.tsx` |
| Rule actions block / allow / skip (skip names the stage it steps over) | have | `core/schemas/deploy.ts` (`WAF_RULE_ACTIONS`, `WAF_SKIP_COMPONENTS`) |
| Rule action: challenge / managed challenge | missing | actions are block, allow, skip; the challenge is a per-service mode, not something a rule can choose |
| Rule action: log only (simulate before enforcing) | missing | no dry-run mode for a rule or a pack |
| Rule action: custom response (status, body, redirect) | partial | a rule can carry a message shown on the block page (`core/waf-block-cause.ts`); no custom status or redirect |
| Expression language that round-trips with the builder | have | `core/waf-expression.ts` |
| Conditions on headers, cookies, referer, content type, body size | missing | fields are `ip`, `host`, `path`, `method`, `user_agent`, `query` only |
| Conditions on country, continent, ASN, datacenter, Tor, reputation score | missing | the geo engine (`core/geo.ts`, `web/lib/ip-location.ts`) serves share allowlists only; rules cannot read it |
| Condition on signature results (SQLi, XSS, browser integrity) | have | `core/waf-rules.ts` (`WAF_RULE_SIGNALS`) |
| Rule order, first match wins, enable / disable per rule | have | `core/waf-rules.ts`, `web/app/(app)/firewall/rule-list.tsx` |
| Per-rule match counts (replay of the access log) | have | `web/lib/waf-service.ts`, `web/lib/waf-analytics-service.ts` |
| Scopes: instance, Polaris, project, application, with inheritance | have | `web/lib/waf-service.ts`, `web/app/(app)/firewall/scope-picker.tsx` |
| Reusable lists (named IP / path / ASN lists used by many rules) | missing | OPNsense aliases and Cloudflare lists; a rule holds its own values |
| Rule categories / tags | missing | rules are one flat list per scope |
| Rule schedules (active only in a time window) | missing | exists for router client restrictions (`web/lib/router/equipment/firewall-time.ts`), not for web rules |
| Require sign-in, with allow and deny of principals (people, groups, expiry) | have | `core/waf-principals.ts`, `web/app/(app)/firewall/login-principals.tsx` |
| Copy a rule set from another scope | have | `web/lib/waf-service.ts` (`copyWafRule`) |
| Rule change history and rollback | missing | no per-rule history screen |
| Named shared ruleset attached to several domains | partial | scopes inherit downward (instance to application); no named ruleset reused across domains |

## 2. Bans and jails

| Feature | State | Where / gap |
| --- | --- | --- |
| Jails by pattern over time (404s, rate-limit hits, auth failures, probes, subdomain sweeps) | have | `core/waf-jails.ts`, `web/lib/waf-ban-service.ts`, `web/app/(app)/firewall/jails/page.tsx` |
| Per-jail max retries, find time, ban time | have | `web/app/(app)/firewall/jails/page.tsx` |
| Escalating ban time for repeat offenders (recidive) | have | `web/lib/waf-ban-service.ts` |
| One-request permanent ban for credential probes | have | `core/waf-jails.ts` (`CREDENTIAL_MARKERS`) |
| SSH brute-force jail on managed machines | have | `core/waf-auth-log.ts`, `web/lib/waf-ssh-service.ts` |
| Custom jail from a user-written filter (regex on any log) | missing | the six jails are fixed; fail2ban lets anyone write a filter |
| Manual ban with note and expiry, unban | have | `web/app/(app)/firewall/bans/page.tsx`, `web/lib/waf-ban-service.ts` |
| Trusted addresses never banned, with note and author | have | `web/app/(app)/firewall/trusted/page.tsx`, `web/lib/waf-trusted-service.ts` |
| Ban lifts on sign-in of an account in good standing | have | `web/lib/waf-sentinel.ts` |
| Graduated response (check before refuse; own paths never match) | have | `core/waf-own-paths.ts`, `core/waf-block-page.ts` |
| Block page with a reference and a lookup | have | `core/waf-block-log.ts`, `web/lib/waf-block-lookup.ts` |
| Shared community blocklist (CrowdSec-style) in and out | missing | reputation is asked per address from a provider (`web/lib/waf-intel-service.ts`); no list is downloaded or shared back |
| Bans applied at the host firewall, not only the web edge | missing | enforcement is the guard's address set; SSH bans are not pushed to the host's packet filter |
| Import / export bans and trusted lists | missing | no file import or export on either table |

## 3. Geo and ASN

| Feature | State | Where / gap |
| --- | --- | --- |
| Allow or deny by country and continent on a scope | missing | `core/geo.ts` exists for shares and drop points only |
| Allow or deny by ASN or network owner | missing | none |
| Block datacenter / hosting and anonymizer ranges | partial | refused when a reputation provider flags them (`core/waf-block-cause.ts`); no switch without a provider |
| Block Tor exit nodes | have | `core/waf-managed.ts` (`WAF_FEED_IDS`), `web/lib/waf-intel-service.ts` |
| Location-only refusal never ends a session | have | `core/geo-refusal.ts` |

## 4. Rate limits

| Feature | State | Where / gap |
| --- | --- | --- |
| Per-service rate limit by address or header, path-scoped, up to 8 | have | `core/edge-config.ts`, `web/app/(app)/apps/deploy/edge-settings.tsx` |
| Concurrency cap per visitor or per service | have | `core/edge-config.ts` |
| Rate limit as a firewall rule (any expression, any action, any counting key) | missing | limits live in Deploy edge settings, not in the firewall screen |
| Operator-set rate limit on Polaris itself and on external domains | missing | none |
| Per-rule connection and state limits (network) | missing | see section 13 |
| Repeat offenders of a rate limit get banned | have | `core/waf-jails.ts` (`rate-limited` jail) |

## 5. WAF and injection

| Feature | State | Where / gap |
| --- | --- | --- |
| SQL injection and XSS signatures, independently switchable | have | `core/waf-injection.ts` |
| Managed packs: scanners, dotfiles, directory listing, admin panels, CMS probes, AI crawlers, search crawlers | have | `core/waf-presets.ts`, `core/waf-managed.ts` |
| Pack defaults per scope, arming of Polaris once | have | `web/lib/waf-service.ts` |
| Anomaly detection against a route's own norm (flood, asset abuse, cache buster, enumeration, payload) | have | `core/waf-anomalies.ts`, `web/lib/waf-anomaly-service.ts` |
| Full managed ruleset (OWASP Core Rule Set class: RCE, LFI/RFI, SSRF, protocol violations) | missing | only SQLi, XSS and the path / agent packs |
| Paranoia / sensitivity level and anomaly scoring | missing | each check is on or off |
| Exception for one pack rule without skipping the whole pack | partial | `skip` steps over a whole component, not one pack rule |
| Request body inspection | missing | the guard decides from the request line and headers (`guard/authz.ts`) |
| Response inspection (leak detection) | missing | Deploy edge settings can add response headers (`core/edge-config.ts`); nothing inspects responses |
| Attack score / ML classification | missing | none |
| Payload logging for matches (what triggered it) | missing | the log keeps the block and its reference, not the payload |
| Security headers presets | have | `core/edge-config.ts` (`EDGE_HEADER_PRESETS`) |
| Clickjacking: frame protection with ancestors and conditional frame rules | have | `web/app/(app)/firewall/frame-rules.tsx`, `core/waf.ts` |
| File upload scanning | missing | none |
| API protection: schema validation, per-endpoint limits | missing | none |

## 6. Bot challenge

| Feature | State | Where / gap |
| --- | --- | --- |
| Browser challenge page (proof of work, no third party) | have | `core/waf-challenge-page.ts`, `guard/challenge-page.ts` |
| Challenge mode per service: off / on / automatic while flooded | have | `core/edge-config.ts` (`EDGE_CHALLENGE_MODES`), `web/lib/deploy/flood-watch.ts` |
| Browser integrity check (claims a browser, behaves like none) | have | `core/waf-integrity.ts` |
| Soft jails answer with the challenge instead of a refusal | have | `web/lib/waf-ban-service.ts` |
| Challenge as a rule action, per path (login, checkout) | missing | see section 1 |
| Verified-bots allowlist (search engines, uptime monitors) with reverse-DNS check | missing | crawlers are blocked by user-agent pack; no verification |
| Bot score per request and bot analytics | missing | none |
| Interactive challenge fallback and captcha provider option at the edge | missing | `web/lib/captcha/` serves sign-in forms, not the edge |
| JavaScript detections / device signals | missing | none |
| Challenge passage lifetime setting | missing | fixed in the guard |

## 7. Scrape shield

| Feature | State | Where / gap |
| --- | --- | --- |
| Email address obfuscation | have | `core/waf-email.ts` |
| Block AI and search crawlers by pack | have | `core/waf-presets.ts` |
| Hotlink protection (images and files embedded elsewhere) | missing | none |
| Hide parts of a page from bots | missing | none |
| robots.txt management / AI-crawler directive publishing | missing | none |
| Crawler rate shaping (allow but throttle) | missing | block or allow only |

## 8. Cache and CDN

| Feature | State | Where / gap |
| --- | --- | --- |
| Edge cache for static responses | missing | the edge proxies; nothing is stored |
| Cache rules (by path, extension, status, TTL, bypass on cookie) | missing | none |
| Purge by URL / tag / everything | missing | none |
| Compression and HTTP/2, HTTP/3 | partial | proxy defaults; no setting on screen |
| Tiered cache, cache reserve, regional caches | missing | none |
| Always-online / stale-if-error serving | missing | a down origin answers the vacant page (`guard/vacant.ts`) |
| Image resizing and minify at the edge | missing | image tools exist in Tools, not as an edge transform |
| Redirects and rewrites per service | have | `core/edge-config.ts`, `web/app/(app)/apps/deploy/edge-settings.tsx` |
| Load balancing and canary between origins | have | `core/edge-config.ts` (`edgeBalancingSchema`, `edgeCanarySchema`) |

## 9. External-domain proxy and tunnel

| Feature | State | Where / gap |
| --- | --- | --- |
| Add a domain not hosted on Polaris and proxy it (DNS proxy mode) | missing | domains attach to a Deploy service only (`web/lib/domain-service.ts`) |
| Outbound tunnel from the origin so its address is never exposed | partial | Cloudflare named tunnel, quick tunnel and ngrok exist for Deploy services (`web/lib/deploy/named-tunnel-service.ts`); no Polaris-native tunnel agent for a foreign origin (`crates/polaris-tunnel` is the base) |
| Per-domain choice between DNS proxy and tunnel | missing | none |
| Origin pool with health checks and failover | missing | one origin per route today |
| Origin lock-down (only Polaris may reach the origin) | missing | none |
| DNS records editor for proxied domains | partial | DNS provider integration and record cards (`web/lib/dns-provider.ts`, `web/app/(app)/admin/domains/dns-records-card.tsx`) for domains Polaris serves |
| Apply the same firewall scopes to a proxied domain | missing | needs a new scope kind (`web/app/(app)/firewall/scope-kinds.ts`) |
| Origin address disclosure check | missing | none |
| WebSocket and gRPC pass-through | partial | WebSockets work through the proxy for Deploy routes; gRPC not verified |
| Redirects and page rules for a proxied domain | partial | per-service redirects exist (section 8); not for a foreign domain |

## 10. TLS

| Feature | State | Where / gap |
| --- | --- | --- |
| Automatic certificates for served domains | have | `web/lib/domain-cert-service.ts`, `web/lib/deploy/router.ts` |
| Wildcard certificates | have | `web/lib/wildcard-cert-service.ts` |
| Custom certificate upload and review | have | `web/lib/domain-cert-service.ts` (`reviewCertificate`, `setDomainCertificate`) |
| Encryption mode toward the origin (off / flexible / full / strict) | missing | needed once the origin is foreign |
| Minimum TLS version and cipher policy | missing | none on screen |
| HSTS, always-use-HTTPS | partial | HSTS via security header presets; redirects per service; no single switch |
| Authenticated origin pulls (mTLS to origin) | missing | none |
| Client certificate (mTLS) in front of an app | missing | none |
| Domain security report (DNSSEC, CAA, DMARC, MTA-STS) | have | `web/lib/domain-security/` |
| TLS inspection (decryption policy) | missing | network firewall only; not applicable to a reverse proxy |

## 11. Logs and analytics

| Feature | State | Where / gap |
| --- | --- | --- |
| Traffic summary derived from the edge access log | have | `core/waf-analytics.ts`, `web/lib/waf-analytics-service.ts`, `web/app/(app)/firewall/traffic/page.tsx` |
| Anomaly panel with "trust this address" | have | `web/app/(app)/firewall/traffic/page.tsx`, `core/waf-anomalies.ts` |
| Per-address activity (what an address did) | have | `web/app/api/firewall/address-activity/route.ts` |
| Look up a block by reference | have | `web/lib/waf-block-lookup.ts` |
| Security events table: filter by rule, action, country, host, time | partial | traffic view and address activity; no filterable events table |
| History longer than the access log | missing | history reaches as far back as the log (stated on screen) |
| Export / stream logs (SIEM, webhook, Logpush) | missing | none |
| Firewall traffic inside the Analytics app | partial | Analytics links to Firewall (`web/app/(app)/analytics/analytics-view.tsx`); no shared blocked-request series |
| Live tail of events | missing | Network filter has one for DNS (`web/app/api/dns-blocker/tail/route.ts`); not the firewall |
| Packet capture, state tables, rule hit counters (network) | missing | see section 13 |

## 12. Alerts

| Feature | State | Where / gap |
| --- | --- | --- |
| Notify on a flood or an attack in progress | missing | the guard turns the challenge on by itself (`web/lib/deploy/flood-watch.ts`); nobody is told |
| Notify on a lockout or a ban of a known address | missing | none |
| Alert rules on thresholds (blocked per minute, new country) | missing | none |
| Digest of what was blocked this week | missing | none |
| Compliance evidence from firewall state | have | `web/lib/compliance/evidence-sections.ts` |

## 13. Network and router firewall

| Feature | State | Where / gap |
| --- | --- | --- |
| Block a device, cap its speed, restrict it by destination and time window | have | `web/lib/router/equipment/clients/rules.ts`, `web/lib/router/equipment/firewall-time.ts` |
| Port forwards (destination NAT) on managed routers | have | `web/app/(app)/router/forward-dialog.tsx`, `web/lib/router/ports.ts` |
| Network isolation, guest networks, per-network rules | partial | `web/lib/router/equipment/networks.ts`; no inter-network rule matrix |
| Free-form filter rules (interface, source, destination, port, protocol, log) | missing | only the device and forward rules above |
| Aliases / address groups shared with web rules | missing | none |
| Floating and outbound rules, outbound NAT | missing | none |
| Schedules on any rule | partial | time windows on device restrictions only |
| Connection and rate limits per rule | missing | none |
| IP blocklists from feeds at the router | missing | none |
| IDS / IPS on the network | missing | none |
| Application control (App-ID style), URL and DNS category filtering | partial | DNS filtering in Network filter (`web/app/(app)/network-filter/`); no application identification |
| Live connection viewer, packet capture | partial | connections view per equipment (`web/app/(app)/router/equipment/[id]/connections`); no capture |
| User-aware policy (rules by signed-in person, not address) | missing | none |
| High availability pair of firewalls | missing | none |
| VPN access policy (who reaches which network) | partial | `web/app/(app)/vpn/`, private networks; no unified policy view |

## 14. Deploy app protection

| Feature | State | Where / gap |
| --- | --- | --- |
| Firewall scoped to a project or one application | have | `web/app/(app)/firewall/scope-picker.tsx`, `web/app/(app)/apps/deploy/project-detail.tsx` |
| Login rule below a service (require sign-in, principals) | have | `web/app/(app)/apps/deploy/service-login.tsx` |
| Edge settings per service: limits, headers, redirects, challenge | have | `web/app/(app)/apps/deploy/edge-settings.tsx` |
| Direct-access notice (port reachable around the edge) | have | `web/app/(app)/firewall/direct-access-notice.tsx`, `web/lib/deploy/direct-port-close.ts` |
| Open ports mirrored into cloud provider firewalls (v4 and v6) | have | `web/lib/apps/port-advice.ts`, `apps/cloud-servers/src/lib/providers/` |
| Private-only services (no public route) | have | `web/lib/deploy/private-domain.ts` |
| Protection summary per service (what is on, what is open) | partial | per-scope views; no one summary per service |
| Per-service allow list by country or network | missing | see section 3 |

## 15. Polaris itself

| Feature | State | Where / gap |
| --- | --- | --- |
| Polaris scope with every pack armed by default | have | `web/lib/waf-service.ts` (`armPolarisPresets`) |
| Own routes and assets never mistaken for attacks | have | `core/waf-own-paths.ts` |
| Operator-only instance panels (traffic, trusted, blocked, jails) | have | `web/lib/apps.ts` (`APP_SECTIONS.firewall`, `needs: "system.manage"`) |
| Sign-in protections (breached password, rate limits, captcha) | have | `web/lib/captcha/`, `web/lib/account-rules.ts` |
| Admin area behind an extra allowlist by address or country | missing | none |

## Top gaps

Order of work for the next phases, by how many other rows each unblocks:

1. **External-domain proxy and tunnel** (section 9): a scope kind, an origin model, DNS-proxy and tunnel onboarding. Everything for foreign domains waits on it.
2. **Geo and ASN conditions** (sections 1, 3): feed the existing geo engine into rule conditions and add reusable lists.
3. **Rules: challenge and log-only actions, more fields** (section 1): headers, cookies, referer; simulate before enforcing.
4. **Rate limiting as firewall rules** (section 4): move the Deploy edge limits into the same expression engine.
5. **Cache and CDN** (section 8): cache rules, purge, stale serving; nothing exists today.
6. **Alerts** (section 12): attack-in-progress and lockout notifications; the detectors already exist.
7. **CRS-class managed ruleset, body inspection, paranoia levels** (section 5).
8. **Network firewall rules and aliases** (section 13): free-form filter rules through the Router drivers.
9. **Security events table, log export, payload logging** (section 11).
10. **TLS origin modes and minimum version** (section 10), needed by item 1.
