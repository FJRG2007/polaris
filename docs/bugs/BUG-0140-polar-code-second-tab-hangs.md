# BUG-0140: A Code session opened on a second tab never sent its message

- Area: Polar Code
- Status: Fixed, watching
- Reported: 2026-11-30 (Polar Code end-to-end run 46420251045: the session reopened on another tab, a reply sent from it showed "Juggling ideas" forever and never reached the agent)

## Seen

With a Code session open in one tab, the same session opened in a second tab
showed its whole transcript, but a message sent from it never arrived: the
thread kept its thinking line, and the agent was never asked. Both tabs then
stopped loading anything until the second one was closed.

## Cause

Over HTTP/1.1 (Polaris reached at `http://` on a LAN address or at
localhost) a browser keeps at most six connections to one address, shared by
all its tabs. A signed-in page holds four live streams (access, chat,
notifications, mail), which its tabs share through `lib/shared-stream.ts`.
Code's live stream for a session (`/api/agents/sessions/:id/live`) did not:
`watchSession` opened an `EventSource` of its own in every tab. The first
tab's took the fifth connection and the second tab's the sixth, so every
later request of both tabs - the prompt `POST` included - waited for a
connection that never came free. The trace of the run shows the second tab's
`/live` answered and every request after it left without a response.

## Changed

- `dashboard/apps/web/src/lib/shared-stream.ts`: a shared stream can name the
  `event:` types it carries; those frames reach subscribers with their name,
  in the tab holding the connection and relayed to the others. Unnamed frames
  are unchanged.
- `dashboard/apps/web/src/components/polar/session-watch.ts`: `watchSession`
  (moved out of `polar-code.tsx`) follows the session's live stream through
  the shared connection, scoped to the signed-in account, so every tab on one
  session holds one connection between them. A stream that comes back after a
  gap reads the session again, as a reconnect did before.

A tab that joins while an answer is being written does not draw that answer
as it streams (it missed its start); the stored message appears when it is
whole.

## Verified

- `dashboard/apps/web/test/polar/code/session-watch.test.ts`: two tabs on one
  session hold one connection, and both are told of a change and of the
  answer being written. Both cases fail against the previous `watchSession`
  (two connections, no frames relayed).
- `.github/workflows/polar-code-e2e.yml`, "resumes the session on another tab
  with its whole transcript": a real session reopened on a second tab and
  answered from it.
