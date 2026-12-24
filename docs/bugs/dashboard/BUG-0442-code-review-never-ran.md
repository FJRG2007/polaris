# BUG-0442: code review never ran on new pull requests

- **Area:** Agents (code review on a repository)
- **Reported:** 2026-12-22
- **Status:** Fixed, watching

## What happened

Pull request review was switched on for a repository and no review appeared on
any pull request opened after it.

## Causes

1. The repository's "pull request opened" rule had been marked as moved to a
   central automation that does not exist, so the webhook started nothing for it.
   The rule was handed back to the repository (data repair on the instance).
2. Once a run did start, the host daemon refused it with
   `env value for INPUT_PROMPT contains a control character`: the prompt carries
   the pull request's body, which has line breaks. A server run now sends the
   prompt base64-encoded as `INPUT_PROMPT_B64` and its boot script decodes it.

## Fix

- `dashboard/apps/web/src/lib/agents/agent-server-executor.ts`
- Test: `dashboard/apps/web/test/agents/server-run-prompt.test.ts`

## Still open

Other repositories whose rules point at a missing central automation start
nothing either; the moved-to link is not checked for existence.
