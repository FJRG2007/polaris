# BUG-0432: A wrong IP location deleted every session and refused the owner's sign-in

- **Area:** Sign-in, session guard, IP geolocation
- **Status:** Fixed, watching
- **Reported:** 2026-12-20, by the owner (production, verified)

## What happened

Every account had an administrator-enforced country allowlist of `ES`. The
owner's internet moved to Starlink (an address in 150.228.85.0/24). The location
engine answered US / Saint Paul (source Dymo), the session guard read that as a
refusal, deleted all five of the owner's sessions and recorded "blocked", and the
sign-in then said "Sign-in is not allowed from this location." with nothing
else. Starlink's own geofeed (`https://geoip.starlinkisp.net/feed.csv`) says
`150.228.85.0/24,ES,ES-MD,Madrid`. The production cache was corrected by hand.

## Why

- The engine trusted one third-party answer, and a satellite/CGNAT address is
  exactly where those are wrong. The network's own published feed was never read.
- A refusal that rests on a guessed country was treated like an explicit
  address rule: sessions were deleted, not challenged, so one wrong answer
  could not be undone from the inside.
- The refusal screen named neither the detected country nor the address.

## Fix

- `packages/core/src/geofeed.ts` (pure, RFC 8805 parser, longest prefix wins,
  v4 and v6) and `lib/ip-location.ts`: listed geofeeds (Starlink) are fetched
  through the SSRF-safe fetch, capped at 8 MB, refreshed daily, held in memory
  and consulted before the cache and every provider. `locate()` also reports
  `corroborated`: a geofeed, or the local country file agreeing with the answer.
- `packages/core/src/geo-refusal.ts`: a location-only refusal on an existing
  session locks it for re-verification instead of deleting it; on a new
  sign-in it refuses only when corroborated, otherwise lets it in behind the same
  check and tells the owner; an instance administrator with a second factor or a
  passkey is held, never refused, and that is audited
  (`account.signin.geo-admin-stepup`). Explicit address (CIDR) rules are
  unchanged.
- The sign-in page after a refusal says which country was read and from which
  address, and what to do.

Not covered: an account's own rules that name a country (as opposed to an
administrator's limit) still decide as before. RFC 9632 discovery of geofeeds
for networks not on the list is not built.

Verified: `test/geo/geo-lockout.test.ts`, `test/geo/geo-guard.test.ts`,
`packages/core/test/geofeed.test.ts`, `packages/core/test/geo-refusal.test.ts`.
