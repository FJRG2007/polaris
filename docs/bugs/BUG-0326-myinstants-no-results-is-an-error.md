# BUG-0326: A soundboard search with no matches said "Sounds couldn't load"

- Area: Chat, soundboard
- Status: Fixed
- Reported: 2026-12-06, by the owner
- Where: `dashboard/apps/web/src/lib/chat/myinstants-client.ts` (`search`)

## What happened

Searching the soundboard's "More sounds" for something MyInstants has nothing
for showed "Sounds couldn't load. Try again." instead of "No sounds found.",
so a search with no matches looked like a fault and invited a retry that could
never succeed.

## Cause

When the API search did not answer with a list, the client fell back to the
public search page, and when that page answered 404 (nothing by that name) the
"not found" was rethrown as a failure. Only an API answer with an empty list
reached the empty state.

## Fix

A "not found" from either source is now an empty result, which the picker
already shows as "No sounds found.". Offline, quota and other faults still say
so. Covered in `test/chat/soundboard/myinstants-client.test.ts`.
