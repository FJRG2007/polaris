# BUG-0137: Stop and Escape did not stop the agent in Polar Code

- Area: Polar
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: "Esc to stop the agent does not work, and the Stop button does not seem to work either")

## Seen

On a Polar Code session with the agent working, pressing Escape did nothing,
and pressing Stop either left the session on "Working" or ended the turn on
screen while the agent carried on.

## Cause

- **Stop on a runner turn.** Turns without the agent's interface run through
  `launch.sh --turn`, which drops to the agent's account with `su -c`.
  util-linux `su -c` starts a session of its own (`setsid()`, unless
  `--session-command` is used), so the agent is not in the terminal's
  foreground process group. Stop typed Ctrl-C into the runner's tmux window:
  the agent never got it. `su` passed a `TERM` to the shell between it and the
  agent, so the runner saw the turn end and reported it stopped while the
  agent kept running, still editing files and reporting through its hooks.
- **Stop with no turn left.** A session showing "Working" whose turn had
  already ended (its end hook lost) answered Stop with "The agent is not
  running a turn that can be stopped from here", and stayed on "Working".
- **Escape.** Code took Escape only on a second press within two seconds
  (copied from OpenCode), so the single press Claude Code users make did
  nothing but show a small notice. After a click in the transcript nothing is
  focused, and outside Polar's own page a press on the page itself was not
  Code's, so Escape there did nothing at all. On an idle session two presses
  sent a Stop to nothing.

## Changed

- `dashboard/apps/web/src/lib/agents/session-commands.ts`
  (`interruptTurnCommand`): with the interface open, its own Escape stops the
  turn. Otherwise `INT` goes straight to `launch.sh --turn` and every process
  under it (found from the runner pane's process tree), as Ctrl-C does in a
  terminal; a turn still running after 3 s gets `TERM`, then after 2 s
  `KILL`. The runner itself is never signaled and takes the next prompt. With
  no turn and nothing queued, the session is told the turn ended (a `Stop`
  hook), so a stale "Working" settles.
- `dashboard/apps/web/src/lib/agents/session-runtime.ts` (`interruptSession`):
  "no turn" from the runner settles quietly instead of refusing, unless Chat
  could not be asked.
- `dashboard/apps/web/src/lib/agents/acp/pipe-commands.ts`: handing the
  session to the terminal stops a runner turn the same way.
- `dashboard/apps/web/src/components/polar/polar-code-keys.tsx`,
  `polar-code.tsx`: one Escape stops a working turn, from the reply box or
  after a click anywhere in the Code view, as Claude Code's "esc to
  interrupt"; an open "/" list or suggestion takes Escape first; idle, Escape
  is left alone. "Stopping..." gives way to Stop again if the session is still
  working 5 s after the stop answered.

## Verified

- `test/agents/session-interrupt-turn.test.ts`: the dashboard's real stop
  command run in `sh` against a process tree shaped like the runner's (stand-in
  `tmux` whose Ctrl-C reaches nothing, as under `su -c`): a turn that ends on
  `INT` is ended by it, one that ignores `INT` is ended by the signals after
  it, the runner stays up, a stale turn is settled, a queued prompt is left
  alone, the open interface gets Escape. 4 of 5 fail on origin/main.
- `test/agents/session-interrupt.test.ts`: no turn anywhere settles quietly
  (fails on origin/main).
- `test/polar/code-switch.test.tsx` ("stopping a working Code session"): one
  Escape in the reply box and one after a click in the transcript post the
  interrupt; idle, Escape posts nothing; Stop leaves the running state and the
  next message is sent. The three Escape cases fail on origin/main.
- Not exercised: a real session container (no Docker on the development
  machine), so `su`'s behavior and Claude Code's exit on `SIGINT` are taken
  from their documentation, not observed here; and a real browser.

## If it happens again

The session's `turn.log` and `turn.rc` beside the checkout, the output of
`ps -ef --forest` inside the session container while the turn runs, and
whether the session was on the Terminal or Chat surface.
