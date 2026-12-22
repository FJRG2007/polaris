/**
 * What reviews a pull request: the repository's own switch, never a rule.
 *
 * Reviewing used to be a "pull request opened" rule on each repository, and
 * then an automation that rule was moved to. When that automation was missing,
 * nothing reviewed anything while the switch still read on. The switch decides
 * now, so whatever such a rule would have started is left out: here is how one
 * is told apart from the rules that do something else. Pure.
 */

import type { AgentTrigger } from "@polaris/core";

/** What the `legacyRef` of an automation that used to be a repository rule starts with. */
export const AGENT_RULE_PREFIX = "agent:";

/** The mode a review runs in, spelled as the runtime's own catalog spells it. */
export const REVIEW_MODE = "Review";

/** What a pull request does that its repository's switch answers with a review. */
export const REVIEW_TRIGGERS = [
    "pr.opened",
    "pr.updated"
] as const satisfies readonly AgentTrigger[];

const REVIEW_MODES: readonly string[] = [REVIEW_MODE, "IncrementalReview"];

export function isReviewTrigger(trigger: string): trigger is (typeof REVIEW_TRIGGERS)[number] {
    return (REVIEW_TRIGGERS as readonly string[]).includes(trigger);
}

/**
 * Whether a rule only asks for the review the switch already gives.
 *
 * A rule that opens a session, asks for another kind of work or has words of
 * its own with no mode is somebody's own and keeps working. One with neither a
 * mode nor words asked for nothing in particular, which is a review.
 */
export function isReviewRule(rule: {
    trigger: string;
    target: string;
    mode: string | null;
    instructions: string;
}): boolean {
    if (!isReviewTrigger(rule.trigger) || rule.target === "session") return false;
    return rule.mode === null
        ? rule.instructions.trim() === ""
        : REVIEW_MODES.includes(rule.mode);
}
