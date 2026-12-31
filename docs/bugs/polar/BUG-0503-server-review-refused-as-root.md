# BUG-0503: Every code review run on this server stops in its first second

- Area: Code review
- Status: Fixed, watching
- Reported: 2026-12-30 (owner)
- Where: `dashboard/apps/web/src/lib/agents/agent-server-executor.ts` (`SANDBOX_ENV`, the run's container)

## Seen

A pull request reviewed with Execution "This server" and a Claude model failed
after about a minute. The PR comment said "The review failed", and the run said
"run failed: --dangerously-skip-permissions cannot be used with root/sudo
privileges for security reasons".

## Cause

A server run starts a throwaway `node:24` container, which runs as root, and the
agent runtime starts Claude Code with `--dangerously-skip-permissions`. Claude
Code refuses that flag as root unless the environment says it is a sandbox
(`IS_SANDBOX=1`), a well-known Claude Code behavior. The terminal already set the
variable (`clients/terminal/app/src/ai/agent_sdk/driver.rs`). Agent sessions
avoid it by running the agent as the `node` account (`CONTAINER_USER` in
`session-commands.ts`). The server executor did neither.

## Fix

The run's container gets `IS_SANDBOX=1`. It is the sandbox the flag asks for:
thrown away after one run, never restarted, and its credentials unset before the
agent starts. It stays root, because setup scripts that install packages rely on
that.

## Similar sites checked

- Agent sessions: run the agent as `node` and keep sudo; not affected.
- Terminal (`claude_code.rs`, `local_harness_launch.rs`): sets `IS_SANDBOX` when
  it runs isolated; on a person's own computer it is not root.
- Codex (`--dangerously-bypass-approvals-and-sandbox`), Gemini (`--yolo`) and
  OpenCode do not refuse root.
- GitHub Actions runs use GitHub's non-root `runner` account.
- Not checked: a run on a Polaris runner pool, since none is set up here.

## Guard

`dashboard/apps/web/test/agents/server-run-as-root.test.ts` fails if the run's
container stops receiving `IS_SANDBOX`.

## Rule

Anything that starts an agent CLI with a skip-permissions flag either runs it as
a non-root account or, inside a throwaway container, sets `IS_SANDBOX=1`.

## If it comes back

The run's log from Code review > Run history, and which execution it used.
