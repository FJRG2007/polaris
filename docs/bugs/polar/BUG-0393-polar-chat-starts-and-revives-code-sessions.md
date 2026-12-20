# BUG-0393: A Polar chat started a Claude Code session on its own, and a stopped session came back

- Area: Polar; Code sessions
- Status: Fixed, watching
- Reported: 2026-12-14 (owner)
- Where: `dashboard/apps/web/src/lib/mcp/tools/sessions.ts` (`agent_session_start`, `sessionEngineFor`),
  `dashboard/apps/web/src/lib/polar/tool-grants.ts` (`grantScope`),
  `dashboard/apps/web/src/lib/agents/session-deliver.ts` (`deliverIntoSession`),
  `dashboard/apps/web/src/lib/agents/session-permissions.ts` (`openPermissionRequest`),
  `dashboard/apps/web/src/lib/agents/session-queue.ts` (`makeRoom`)

## Seen

- A Polar chat answering on one provider started a coding session with the
  Claude Code CLI on its own, without a card, on a different model and account.
- After the session was stopped it was running again.
- In a code session, prompts that had just been answered were asked again.

## Cause

- `agent_session_start` defaulted `agent` to `claude` and carried no model.
  Called from Polar's chat (no calling session), it ignored the chat's model and
  started Claude Code on whatever it signs in with.
- The tool is additive (`destructive: false`), so "Always allow" stored a grant
  for the whole tool. Once given, every later start ran without asking.
- `deliverIntoSession` reopened any ended session a message reached. A webhook,
  a scheduled task, another session, or a tool call from Polar's chat
  (`agent_session_send_message`) all reach it, so a session somebody stopped was
  started again by something that was not that person.
- `openPermissionRequest` expired every other pending prompt of the session.
  An agent asking for two tools at once had the first prompt expired by the
  second; that call fell back and asked again.

## Changed

- From Polar's chat, `agent_session_start` runs Polaris's native agent on the
  model answering the turn (`McpCaller.chatModel`, set by the chat route), and
  refuses rather than switches when that model cannot start a session. Keys and
  sessions keep the agent they name, Claude Code when none.
- New `askEveryTime` on an MCP tool: no "Always allow" is offered and a grant
  stored before covers nothing. Set on `agent_session_start`; an agent's own
  "allow" rule falls back to asking too (`chat-permissions.ts`), and its card
  in Polar shows no grant toggle (`tools.ts`, `polar-panel.tsx`).
- A stopped session stays stopped for every automatic delivery and for tool
  calls (`/api/v1/sessions/[id]/message` answers `stopped`, 409); only the
  person sending from a Polaris screen starts it again. A failed session still
  reopens, and so does one Polaris itself stopped to free a slot rather than a
  person (`retiredAt` on `AgentSession`, set by `makeRoom` and cleared on
  reopen). Schedules record why the message did not go.
- A new prompt no longer expires the other pending ones; each ends when it is
  answered, times out, or the agent moves on.

## Verified

- Regression tests: `test/agents/session-multi-agent.test.ts`,
  `test/polar/tool-grants.test.ts`, `test/polar/session-lifecycle/deliver.test.ts`,
  `test/polar/session-lifecycle/lifecycle.test.ts`,
  `test/agents/session-permissions.test.ts`,
  `test/agents/session-queue-room.test.ts`, `test/agents/session-reopen-record.test.ts`.
- Not exercised against a running container (no Docker on the development
  machine).

## If it happens again

The session's `cli` and `modelChoice`, the Polar message that called the tool,
and the session's events around the restart (which delivery reopened it).
