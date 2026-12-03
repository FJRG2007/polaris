# BUG-0291: a public booking page took seconds to show its times, and its weekday header sat beside the days

- **Area:** Calendar (booking pages)
- **Status:** Fixed, watching
- **Reported:** 2026-12-04, by the owner on his live booking page
- **Fixed in:** this change

## What happened

1. The first visit to `/cal/book/<slug>` took several seconds before any time
   could be picked.
2. In the month calendar, the weekday names were not above their day numbers:
   the header and the days were shifted sideways against each other, more so on
   wider screens.

## Why

1. A request waterfall. The server rendered the page only after several reads
   made one after another (the page, then its calendar, then the instance switch,
   then the owner), and the times were not asked for until the scripts had loaded
   and the picker mounted - a second round trip that itself read the owner's busy
   time and the page's other bookings one after the other.
2. The day buttons had `aspect-ratio` set. A grid item with an aspect ratio
   aligns to the start of its column instead of stretching, so each day was drawn
   at the left of its column, capped at 44 px, while the weekday above it was
   centered across the whole column.

## Fix

1. The page's own reads run in parallel, and the server starts reading the first
   month's times together with the page and streams them in: the page draws at
   once and only the time list waits, with its skeleton. The slot reads (busy
   time and other bookings) run in parallel too. The picker uses the streamed
   times for the month they cover and asks the server only for other months.
2. Both rows use `repeat(7, minmax(0, 1fr))` columns, each day is centered in its
   column at full width up to 44 px, and a long weekday name truncates instead of
   widening its column.
