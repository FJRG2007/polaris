# BUG-0574: "Pick a conversation." stayed on screen after opening one on a phone

- Area: Dashboard
- Status: Mitigated, watching
- Reported: 2027-01-02, by the "chat E2EE / two browsers" job (`receipts.e2e.ts`)
- Where: `dashboard/apps/web/src/app/(app)/chat/nothing-open.tsx`

## What happened

On a phone: back to the list, then another conversation within about a tenth of
a second. The address became the conversation's, the list went away, and the
screen said "Pick a conversation." for good.

## Cause

Partly known. The recorded trace shows the server answered both pages in time
(56 ms and 14 ms) and nothing else wrote the address. The list's page was drawn
under the conversation's address, so the router kept the first navigation's page
after committing the second. Which part of Next keeps it is not confirmed; it
has not been reproduced on demand.

## Fix

The page that says "Pick a conversation." now checks the address. Under a
conversation's it draws the conversation's placeholder and asks the router for
it again after 250 ms, and once more for everything after 3 s.

## Verified

`test/chat/nothing-open.test.tsx`. Not seen recovering on a real phone.

## If it comes back

The trace of the failing job: whether a second request for the conversation
followed the first, and what was drawn after it.
