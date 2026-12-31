# BUG-0505: A signed-in terminal never opens from Polaris: "Could not reach the terminal"

- Area: Terminal
- Status: Fixed
- Reported: 2026-12-29 (owner, again on 2026-12-30)
- Where: `dashboard/apps/web/src/app/(app)/account/terminals/terminal-viewer.tsx` (`envelope`), `clients/terminal/crates/local_control/src/protocol.rs` (`Action::params_as`)

## Seen

Account > Terminals, opening a terminal that shows as online: "Could not reach
the terminal. Try again." Every time, at once. Try again did the same.

## Cause

The viewer's first request is `pane.list`, which takes no parameters. The web
sent it as `params: null`. The terminal decodes parameterless actions into an
empty struct (`EmptyParams {}`), and serde refuses `null` for a struct with
braces ("invalid type: null, expected struct EmptyParams"), so the terminal
answered `invalid_params`. The viewer showed every refusal as the same generic
sentence, which hid the reason. The command-line client always sent `{}`, so
only the web viewer was broken.

The relay itself worked: on the owner's server the viewer tickets were minted
and redeemed within 150 ms, and the terminal was connected.

## Fix

- The viewer sends `{}` for an action with no parameters.
- The terminal reads `null` or missing parameters as `{}`, so an older web page
  or any other client sending `null` works too.
- The viewer now says why: timed out, control off, terminal still starting, or
  the terminal's own one-line reason (`viewer-problem.ts`).

## Guard

- `clients/terminal/crates/local_control/src/protocol_tests.rs`: `null_params_read_as_no_params`.
- `dashboard/apps/web/test/account/terminal-viewer-problem.test.ts`: the viewer
  never sends `null` params, and each refusal maps to a specific sentence.

## Lesson

A refusal shown as "could not reach" sends everyone looking at the network.
Show the peer's own reason; and test a request the way the real client sends
it, not the way the other client does.
