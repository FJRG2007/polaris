/** The pages of the Code review section, in the order they are listed. */

export const CODE_REVIEW_PAGES = [
    "overview",
    "pulls",
    "security",
    "repositories",
    "runs",
    "orchestration",
    "agent",
    "settings",
    "usage"
] as const;

export type CodeReviewPage = (typeof CODE_REVIEW_PAGES)[number];

export function codeReviewPagePath(page: CodeReviewPage): string {
    return page === "overview" ? "/polar/code-review" : `/polar/code-review/${page}`;
}
