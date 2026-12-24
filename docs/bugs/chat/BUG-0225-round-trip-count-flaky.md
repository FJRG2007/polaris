# BUG-0225: "sends a sealed message in two round trips" counted three now and then

- Area: Chat (sealed, MLS); tests
- Status: Fixed, watching
- Reported: 2026-12-01 (CI)

## Seen

`dashboard/apps/web/test/chat/e2ee/mls-delivery.test.ts`, "sends a sealed
message in two round trips", failed once on CI at the check of the first send's
`[round:op]` list, which passes everywhere else. The device code had not
changed.

## Cause

The test's `rounds()` transport gives each request the round "one more than the
latest round finished when it started", which stands in for "one more than the
latest answer the caller waited on". For a sealed send that stand-in breaks:
after the log and the roster (round 1), the device passes the migrated history
on beside the message (`legacy-key-gaps`, `history-key-gaps`, started and never
awaited, round 2), then seals the message, then sends it. When sealing took
longer than one of those answers - the transport's 5 ms plus the fake route,
which a busy runner can easily exceed - that answer finished first, the latest
finished round became 2, and `send-sealed` was counted as round 3 though it
waited on nothing more. A reproduction with the same shape (a 30 ms seal)
gives `1:events 1:roster 2:... 3:send-sealed` with the old transport every
time.

The same stand-in let a request still in flight at `reset()` raise the rounds of
the next measure when it finished after it.

## Changed

`rounds()` in the test only; the device and the assertions are unchanged:

- Requests named as passed on beside the message have their answer held until
  the next request starts (or `reset`). Whatever goes next was never waiting on
  them, so their finishing can no longer be counted against it. A device that
  waited on one again before sending would never send, and the test times out:
  that regression is still caught.
- `reset()` waits for every request in flight to settle, and an answer from an
  older measure never counts in a newer one.

## Verified

The reproduction above with the new transport: `2:send-sealed` with a 0 ms and
a 30 ms seal, and a device that awaits the history first never finishes. The
test itself needs the native MLS binding, which CI builds ("MLS device tests
against the route" in `dashboard-ci.yml`); its result is on the pull request.

## If it comes back

The full `seen` list of the failing measure: which request carried the extra
round, and which request finished just before it started.
