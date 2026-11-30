# BUG-0136: A long prompt in Polar Code never reached the agent, and the session read as dead

- Area: Polar Code (agent sessions)
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: a long prompt is clipped, the session process dies, and goal and resume do not work)

## Seen

Pasting a large multi-line table drawn with box-drawing characters (several KB)
into a Polar Code session and sending it failed. In Chat the agent's connection
closed and the turn read as the agent's process having ended; in the terminal
and the runner the prompt was not taken. Setting the same text as a goal, or
resuming the session with it, failed the same way, because both send their text
as an ordinary turn.

## Cause

- Every command Polaris runs in a session's container goes through the host
  daemon's one-shot exec as a single argument (`sh -c <command>`), and the daemon
  answers 400 to any argument over 16384 bytes (`deploy_exec_run`,
  `crates/polaris-hostd/src/handlers.rs`).
- A prompt travels inside that command as base64, which is a third larger than
  the text, and box-drawing characters and accents are 2-3 bytes each. A prompt
  over about 12 KB made a command the daemon refused before it ran:
  - Chat (Agent Client Protocol) wrote each frame to the agent's input in pieces
    of up to 48 KiB, so the first piece of a long prompt was refused, the pipe
    errored, and the client treated the agent as gone.
  - The runner queue (`queuePromptCommand`) and the terminal paste
    (`pastePromptCommand`) carried the whole prompt in one command. The paste
    also gave it to `tmux set-buffer` as an argument, which tmux refuses past its
    own 16 KiB message size ("command too long") even where no daemon is
    involved.

## Changed

- `apps/web/src/lib/agents/acp/pipe-commands.ts`: one write to the agent's input
  carries at most 11 KiB, whose command stays under the daemon's limit.
- `apps/web/src/lib/agents/session-commands.ts`: `stagedCommands` turns a command
  over the limit into steps that each fit - pieces appended to a private
  temporary file, then one step that decodes and runs it and answers with its
  own exit code and output. The paste loads the prompt into tmux from standard
  input (`load-buffer -`) instead of as an argument.
- `apps/web/src/lib/agents/session-exec.ts` (`runStaged`): runs those steps and
  removes the leftovers when a step fails. `runInSession` and the work-saving
  script (`session-work.ts`) run every container command through it, so any
  long command - not only a prompt - fits.

## Verified

- `apps/web/test/agents/long-prompts/long-prompt-end-to-end.test.ts` sends a
  24 KB pasted table with LF and CRLF lines through the real `runInSession`, the
  real pipe transport and the real shell commands, against a stand-in for the
  daemon's exec that applies its exact argument and output limits. Chat, runner
  and terminal each deliver the prompt byte for byte and the agent's answer comes
  back on the same pipe. The test fails on the code before this change and
  passes after it.
- Not exercised: a real container behind a real host daemon (no Docker on the
  development machine).
