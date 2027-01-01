/**
 * What a re-review is told about where the last one stopped. Pure.
 */

export interface ReviewScope {
    full: boolean;
    /** The commit the last review read, for a re-review. */
    since: string | null;
}

export function scopeInstructions(scope: ReviewScope): string {
    if (scope.full || !scope.since)
        return "This is a full review: use the Review mode and read the whole diff of the pull request.";
    return [
        `This is a re-review. The last review of this pull request read commit ${scope.since.slice(0, 7)}.`,
        "Use the IncrementalReview mode: report only what changed since that commit, resolve the earlier findings those changes fixed, and do not repeat one that is still open.",
        "If `checkout_pr` says the history was rewritten, read the whole diff instead."
    ].join(" ");
}

/** Whether a comparison of the last reviewed commit with the head still allows
 *  reading only the difference. A force push or a rebase does not. */
export function historyContinues(status: string): boolean {
    return status === "ahead" || status === "identical";
}
