# BUG-0249: A terminal test failed at random because it polled for a status that lasts milliseconds

- Area: Terminal, CI
- Status: Fixed, watching
- Reported: 2026-11-30 (terminal CI red on PR #1197, which does not touch this code)

## Seen

`ai::agent_sdk::driver::tests::ambient_driver_with_idle_window_still_injects_buffered_child_event`
failed with "timed out after 2s waiting for: the buffered event to be injected as
an InProgress follow-up":

- run 46429150548 (PR #1197), Tests (Windows), both attempts, 5.5 s each;
- run 46425960631 (main, 95655e5d9c), Tests (Windows) and Tests (macOS). The
  same commit passed in run 46427684514 a few minutes earlier.

## Cause

The product behaves correctly. The failing run's own log shows the buffered
event injected (`Falling back to generic pending-event injection` at
14:39:54.985, the conversation goes `InProgress`), and then the follow-up
request ends 10 ms later (`run_completion_immediate outcome=error`, status
`Error`), because in the test there is no server to answer it.

The test polled `conversation.status() == InProgress` every 5 ms of real time
(`assert_eventually!`). The `InProgress` state only lasts until the follow-up
fails, so whenever the executor ran the injection and the failure between two
polls the test never saw it and waited out its 400 polls. Windows' ~15 ms timer
granularity makes each poll longer than the window, which is why it failed there
most.

Locally (Windows, same binary, `--test-threads=1`), the original test failed
in 100 of 100 runs, each time after the follow-up had already started and failed.

## Changed

- `clients/terminal/app/src/ai/agent_sdk/driver_tests.rs`: the test subscribes
  to the history model's `UpdatedConversationStatus` events before the stream
  finishes and latches the transition to `InProgress` for that conversation,
  then waits on the latched flag. It no longer asserts the current status is
  still `InProgress` afterwards; it asserts the event queue was drained, which
  stays true after the follow-up fails (events are requeued only when sending
  fails synchronously).

## Verified

- `ambient_driver` tests (4), `--test-threads=1`, 100 runs in a row on Windows
  with the fix: 100 passed. The original test on the same machine: 100 failed.
