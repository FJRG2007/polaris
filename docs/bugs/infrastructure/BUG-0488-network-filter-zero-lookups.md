# BUG-0488: The network filter showed 0 lookups and never said nobody was using it

- Area: Router, Network filter
- Status: Fixed, not verified against a real router
- Reported: 2026-12-26, by the owner: "it always blocks things normally", now 0 lookups
- Where: `dashboard/apps/web/src/app/(app)/router/`

## What happened

The filter's activity card showed 0 lookups while the filter itself was running.

## Cause

The router handed itself out as the DNS server and forwarded elsewhere, so no
device asked the filter. The screen showed the empty count with no explanation.

## Fix

When a recorded range has no lookups and no managed router forces DNS to the
filter, the card says so: a managed RouterOS router gets a "Force the Polaris
filter" button (the existing admin-only action), RouterOS below 7.16 is told to
update with a link to the router, and with no managed router the card names the
DNS address to set on devices. A router that does not answer gets no claim about
its address. Shipped in #1951.

## Not verified

Not exercised against a real router; the owner has not pressed the button yet.
