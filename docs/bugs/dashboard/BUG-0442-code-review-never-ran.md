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

3. Reviewing was a rule at all. The repository's switch read on while the rule
   behind it was gone, and other repositories were in the same state. The switch
   starts the review now, once per event: a leftover review rule, or the
   automation it became, starts no second one. Rules that ask for anything else
   still run. Nothing stored was changed, so every such repository reviews again
   with the update alone.
   The run's id is taken from GitHub's delivery id, so a delivery sent again
   finds its run already there. What a leftover rule or its automation says to
   look at goes into that one review.

- `dashboard/apps/web/src/lib/agents/agent-webhook.ts`
- `dashboard/apps/web/src/lib/agents/delivery-run.ts`
- `dashboard/apps/web/src/lib/code-review/review-words.ts`
- `dashboard/apps/web/src/lib/code-review/review-rule.ts`
- `dashboard/apps/web/src/lib/automations/nodes/agent-node.ts`
- Test: `dashboard/apps/web/test/agents/review-gate.test.ts`
- Test: `dashboard/apps/web/test/agents/delivery-run.test.ts`

## Not verified

A review starting from a real GitHub event after change 3: the webhook is
covered by tests with GitHub and the run itself replaced.

## If it happens again

Collect whether the repository's own page shows reviews on, and what Polar >
Settings > Code review > History lists for that pull request. No line at all
means the event never arrived or a review setting left it out; a failed line
says why.
