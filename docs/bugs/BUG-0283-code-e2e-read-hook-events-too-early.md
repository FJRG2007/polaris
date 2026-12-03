# BUG-0283: the Code end-to-end test read the hook events before they were written

- **Area:** CI
- **Status:** Fixed, watching
- **Reported:** 2026-12-03, found while landing pull requests
- **Fixed in:** this change

## What happened

The "one Code session" job of Polar Code e2e failed on main (the #1337 merge,
run 47158682718) and on #1339 with:

```
records the agent's hook events on the session
AssertionError: tool events among ["session.start","prompt","turn.end","prompt","tool.start"]: expected 0 to be greater than 0
```

The same tree passed on `ci/affected-tests` (4c5f6fab), so it is a race, not
a regression.

## Why

The session driver records its events on a promise chain behind the reply the
page shows. The test read them once, as soon as `E2E-TOOLS-DONE` was visible:
by then only the first `tool.start` of the tools turn was stored, and that
turn's own `turn.end` was still missing too.

## Fix

The test polls for a tool event for up to 15 seconds instead of reading once,
and names the events it saw if none arrives.
