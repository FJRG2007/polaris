/**
 * The hidden marker a review carries, so one whose answer was lost on the way
 * back is recognized before it is posted a second time. Pure.
 */

import { createHash } from "node:crypto";

export function reviewMarker(runKey: string, commit: string): string {
    const key = createHash("sha256").update(`${runKey}\n${commit}`).digest("hex").slice(0, 16);
    return `<!-- polaris:review=${key} -->`;
}

export interface ListedReview {
    body?: string | null | undefined;
    state?: string | undefined;
    user?: { type?: string | undefined } | null | undefined;
}

/** The published review carrying `marker`, among those an app wrote. */
export function postedReview<T extends ListedReview>(
    reviews: readonly T[],
    marker: string
): T | null {
    return (
        reviews.find(
            (review) =>
                review.state !== "PENDING" &&
                review.user?.type === "Bot" &&
                (review.body ?? "").includes(marker)
        ) ?? null
    );
}
