# BUG-0278: A Code session sat on "Starting" with nothing to read, and its model could not be changed

- Area: Polar; Agents
- Status: Fixed, watching
- Reported: 2026-12-03 (owner, in Polar's Code mode)

## Seen

A Code session started on an API-key model of an OpenAI-compatible provider
outside the public index (Numes, `dealignai/deepseek-v4.1-flash-1017-uncensored`)
stayed on "Starting" for minutes. Nothing on the screen said what it was doing
or why it was not done, and there was no way to pick another model: the switch
was hidden while a session was starting. The owner left it after two and a half
minutes.

## What production showed

Session `6005f3b1`, read on the production box:

- `opencode`, place `local`, surface `terminal`, created 12:10:23.794.
- `startedAt` 12:10:24.597 with a container id: the start call returned in
  0.8 s, consistent with claiming the account's spare container.
- No `AgentSessionEvent`, `lastEventAt` null, no error, then `stopped` at
  12:12:54 by the owner. It was the first OpenCode session ever run on that
  deployment.
- OpenCode's own log in the account's kept home
  (`~/.local/share/opencode/log/opencode.log`) and the file times there tell the
  rest: `opencode-ai` installed by 12:10:39, OpenCode started at 12:10:46 and
  loaded its configuration, its plugin dependencies were installed by 12:10:52,
  and then nothing was logged until `init` at 12:12:38-12:12:41. The owner
  stopped the session 13 s after OpenCode finished starting, before it had
  created a conversation, which is the first thing its plugin reports.

So this session was slow, not broken: the boot did its job, and OpenCode's own
first start took about two minutes (what it waited on between 12:10:52 and
12:12:38 is not in its log). The defects are what the screen made of it.

## Cause

1. **Nothing bounded "Starting".** The only thing that ever ended a session
   that had not reported was `sweepSilentSessions`
   (`dashboard/apps/web/src/lib/agents/session-runtime.ts`), which waits six
   hours and then fails only a session whose tmux is gone. A boot that hung
   inside its container kept its tmux and stayed on "Starting" indefinitely. A
   start lost to a restart of the dashboard (the row created, the start call
   never finished) had no container to probe at all. The start call itself
   (`startSession`) had no deadline either, so an awaited step that never
   answered held the row on "Starting" with no error.
2. **The boot readout went quiet exactly when the agent took over.**
   `bootProgress` returns null once the boot prints `polaris: starting <cli>`,
   and the Code thread then fell back to the bare word for however long the
   agent's own first start took - here, two minutes.
3. **The model could not be changed.** `canSwitchAgent`
   (`components/polar/code-agent-switch.tsx`) and the server's `switchRefusal`
   (`lib/agents/session-handoff.ts`) refused a session that was starting or had
   ended, and the in-place model picker only exists for Claude Code and
   Polaris's own agent.

Checked and not a cause:

- The model string. OpenCode splits `provider/model` at the first slash
  (`packages/core/src/model.ts` in anomalyco/opencode: `input.indexOf("/")`),
  so `numes/dealignai/deepseek-v4.1-flash-1017-uncensored` resolves to provider
  `numes` and model `dealignai/deepseek-v4.1-flash-1017-uncensored`.
- The routing, as code: Automatic sent key-paid models to Polaris's own
  agent only once `NATIVE_SESSIONS_ENABLED` was on
  (`lib/polar/native/engine-choice.ts`), and it was off, so an API-key model
  ran on OpenCode by design. That design is what changed (below).
- The web restart at 12:04, five minutes before the session was created.

## Fix

- `lib/agents/session-start-deadline.ts`: the bounds and the sentences.
  - The start call is bounded at 10 minutes (`withDeadline` in
    `startSession`); past it the session fails with a sentence saying so.
  - `sweepStalledStarts` (run with the session sweep, every 5 minutes) fails a
    session still starting with no machine past any start's own timeout (the
    start was lost, most likely to a restart), and one whose machine exists but
    whose agent did not come up within 15 minutes - quoting the last
    `polaris:` line its boot printed, never anything else from the terminal -
    and ends its container the way Stop does. An agent that is up and simply
    has not reported yet is left alone.
  - `markSessionStarted` no longer writes "starting" over a session that ended
    meanwhile, so a start that finishes after its deadline or after a Stop
    cannot bring it back.
- The Code thread says "Starting the agent" for the agent's own first start
  instead of falling back to the bare word.
- The agent and model switch is offered on a session that is starting
  (stopped, then continued on the new model with the conversation) and on one
  that ended (continued on the new model, as Continue does); only a session
  waiting for a slot is refused.
- Routing (owner's decision, 2026-12-03): a model paid by an API key - a
  linked key or one of Polar's own providers (Numes, Venice, any key
  provider) - always runs on Polaris's own agent. `NATIVE_SESSIONS_ENABLED` is
  on, `engineFor` returns the native engine for such a pick whatever the
  setting or the composer's override names, and the engine menu shows every
  CLI disabled for it ("Key models run on native"). On a computer whose
  desktop app predates native the start is refused with the update as the
  reason, never handed to a CLI. CLIs keep subscriptions and machine sign-ins.
- Every new sentence is in both catalogs and mapped in `lib/agents/words.ts`.

## Verified

- `test/agents/session-start-deadline.test.ts`: each bound, the sentences and
  their translations, a lost start, a stalled boot with its last step, an agent
  that is up but quiet, an unreachable machine, a session that moved on, and a
  late start that must not revive an ended session.
- `test/polar/native/resolve-start.test.ts`: the reported pick
  (`polar:numes`, `dealignai/deepseek-v4.1-flash-1017-uncensored`) and any API
  key start the native agent, never OpenCode or another CLI, with or without
  a setting or override naming one; a subscription keeps its CLI.
- `test/components/polar/code-agent-switch.test.tsx`,
  `test/agents/handoff/session-handoff.test.ts` and
  `test/agents/boot-progress.test.ts` updated for the new behavior.

Not verified: the native engine itself has not yet run a real session on a
deployment (the side-by-side row of `docs/polar-native-sessions.md` is still
open); this change makes it the engine for every key-paid Code session. No container was run (there is no Docker on the development
machine). The sweep's probe and teardown and the switch from a starting
session have not been exercised against a real daemon.

## If it happens again

Read the session row (`state`, `containerId`, `startedAt`, `lastEventAt`,
`detail`), then, while the container still exists, the boot's last
`polaris:` lines from its terminal and the agent's own log in the account's
kept home (OpenCode: `~/.local/share/opencode/log/`). A session failed by the
new deadline carries that last line in its `detail`.
