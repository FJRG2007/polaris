# BUG-0499: Account > Downloads breaks the moment iPhone is picked

- Area: Downloads
- Status: Fixed, watching
- Reported: 2026-12-30 (owner)
- Where: `dashboard/packages/ui/src/downloads/account/app-download-offers.tsx` (`LiveIosFiles`)

## Seen

On Account > Downloads, in the browser and in Polaris desktop 0.1.216, choosing
iPhone replaced the page with "This page stopped working" and
`Cannot read properties of undefined (reading 'catch')`.

## Cause

The server page hands the iPhone card its public address as a promise
(`sourceUrl`). A promise passed from a server component arrives on the client as
React's own thenable, whose `then` returns nothing. The card chained
`sourceUrl.then(...).catch(...)`, so `.catch` was read on `undefined` and the
whole page threw. It started when the iPhone source began using the server's
public address.

## Fix

The card calls `then` with both handlers instead of chaining `.catch`. The rest
of the client components were scanned for the same chain on a promise prop; no
other site had it. #2134.

## Guard

`dashboard/apps/web/test/account/downloads-iphone-thenable.test.tsx` renders the
card with a thenable shaped like the server's (a `then` that returns nothing).

## Verified

The test was written for CI: it could not load locally against the stale
dependencies. Not yet seen on the owner's screen after the update.

## If it comes back

The page address, the browser or desktop version, and the error text.
