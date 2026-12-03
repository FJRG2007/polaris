---
id: VULN-0061
title: Session and sign-in cookies could be shadowed or planted from a sibling subdomain (cookie tossing)
status: fixed
severity: medium
cwe: CWE-784
stride: Spoofing
location: dashboard/packages/auth/src/auth.ts
component: auth
reachability: UNAUTHENTICATED
exploitability: MODERATE
confidence: 90
discovered: 2026-12-02
last_seen: 2026-12-02
fixed: 2026-12-02
fix_commit:
---

## Summary
Every cookie Polaris set for sign-in and session state carried a plain name
(`polaris.session_token`, or `__Secure-polaris.session_token` with
`POLARIS_SECURE_COOKIES=true`). A plain or `__Secure-` cookie can be set by any
host under the same registrable domain with `Domain=<parent>`. Once instances
live as sibling subdomains of a shared domain (`a.example.com` beside
`b.example.com`, before that domain is on the Public Suffix List), the operator
of one could write cookies that the browser then sends to the other.

## Root cause / data flow
`createAuth` (`packages/auth/src/auth.ts`) configured better-auth with
`cookiePrefix: "polaris"` and `useSecureCookies: POLARIS_SECURE_COOKIES`, which
is deployment-wide and off by default, so an HTTPS deployment usually issued
bare names without `Secure`. better-auth reads the session cookie by exact name
and the browser sends a tossed `Domain=` cookie under the same name as the real
host-only one. The connection and GitHub-manifest state cookies
(`polaris_connection_state`, `gh_manifest_state`) had the same exposure.

## Impact
From a sibling host an attacker could:
- shadow a victim's session cookie with a bad value, signing them out
  repeatedly (denial of service);
- plant a session of an account the attacker holds on the victim's instance, so
  the victim works inside the attacker's account (session fixation / login
  CSRF), or plant a connection-flow state cookie to tie the flow to the
  attacker's state.

Cookie values are signed with the instance secret, so a planted cookie only
works if the attacker holds a valid one for that same instance.

## Fix
Over HTTPS every such cookie is now host-only with the `__Host-` prefix
(`Secure`, `Path=/`, no `Domain`), which a sibling host cannot set. Over plain
HTTP (LAN access, where `__Host-` cannot exist) the names stay as before.

- `packages/core/src/host-cookies.ts`: the naming rule. Inbound, a `__Host-`
  cookie outranks the same stem under any other name and the request is handed
  the stem; outbound, every Polaris cookie is renamed for the transport, never
  gets a `Domain`, and the old names are expired.
- better-auth runs with bare names inside (`useSecureCookies: false`);
  `serveOnTheWire` (`packages/auth/src/wire.ts`) translates its requests and
  responses. The middleware translates screens and server actions; API routes
  translate where they read (`getSession`, `stemmedHeaders` in
  `apps/web/src/lib/host-cookies.ts`); every server-side cookie write that
  carries a sign-in or state cookie goes through the same helpers.
- Nobody is signed out: an old name is still accepted when no `__Host-` cookie
  exists, and the identity cookies (session, other accounts on the browser,
  "don't remember me", remembered device) are written again under `__Host-` on
  the next call to the session endpoint, which every open page makes.

Residual: a browser that holds no Polaris session at all on that host still
accepts a tossed old-name session cookie (and the next session read moves it to
`__Host-`). Closing that needs the old names refused outright, which would sign
out every browser that has not been back since the update. Session binding to
the browser and OS (`session-binding.ts`) still applies to such a session.

Not covered here: the edge guard's own cookies on deployed apps' hostnames
(`polaris.pass`, `polaris.edge`; host-bound tokens, so a tossed one only fails
verification), the password-unlock cookies of public links (signed per link, a
tossed one can only fail), and preference cookies (scope, place, locale).

## Test
`dashboard/packages/core/test/host-cookies.test.ts` (names, translation,
priority, migration, HTTP fallback, no `Domain`);
`dashboard/packages/auth/test/sign-in/host-cookies.test.ts` (sign-in and session
reads through a real better-auth instance over HTTPS and HTTP, a browser signed
in before the update, a tossed cookie of the old name).
