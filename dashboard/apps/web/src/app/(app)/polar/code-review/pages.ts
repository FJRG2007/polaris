/** The pages of the Code review section, in the order they are listed. */

export const CODE_REVIEW_PAGES = [
    "overview",
    "pulls",
    "repositories",
    "runs",
    "orchestration",
    "defaults",
    "agent",
    "usage"
] as const;

/** The pages that open on `agents.read` alone, for somebody Polar is closed to:
 *  what ran and what every repository inherits. The others need Polar. */
export const AGENT_PAGES: readonly CodeReviewPage[] = ["runs", "orchestration", "defaults"];

export type CodeReviewPage = (typeof CODE_REVIEW_PAGES)[number];

export function codeReviewPagePath(page: CodeReviewPage): string {
    return page === "overview" ? "/polar/code-review" : `/polar/code-review/${page}`;
}
