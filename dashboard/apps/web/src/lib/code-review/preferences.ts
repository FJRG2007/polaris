/**
 * A person's own review defaults as the Code review page shows them, beside
 * what the deployment's tier beneath them resolves to.
 *
 * Server-only.
 */

import * as core from "@polaris/core";
import { ownReviewDefaults } from "@/lib/agents/agent-defaults-service";

/** Where the Code review page lives, in Polar's settings. */
export const CODE_REVIEW_PATH = "/polar/settings/code-review";

/** The person's own defaults, and what the deployment's tier beneath them resolves to. */
export async function readCodeReviewPreferences(userId: string): Promise<{
    own: core.CodeReviewPreferences;
    inherited: core.CodeReviewPreferences;
}> {
    const defaults = await ownReviewDefaults(userId);
    const platformPullRequests = core.resolveAgentPolicy({
        pullRequests: defaults.platform.pullRequests,
        issues: null,
        gate: null
    }).pullRequests;
    return {
        own: core.codeReviewPreferencesOf(
            core.resolveReview(defaults.review, defaults.platform.review),
            defaults.pullRequests ?? platformPullRequests
        ),
        inherited: core.codeReviewPreferencesOf(
            core.resolveReview(defaults.platform.review),
            platformPullRequests
        )
    };
}
