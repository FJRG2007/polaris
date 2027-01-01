/** What the Pull requests page can ask GitHub for. Pure, so the page can use it. */

export const PULL_LIFECYCLES = ["open", "merged", "closed"] as const;
export type PullLifecycle = (typeof PULL_LIFECYCLES)[number];

/** Whose, by the person's own linked GitHub accounts. */
export const PULL_INVOLVEMENTS = ["anyone", "mine", "toReview"] as const;
export type PullInvolvement = (typeof PULL_INVOLVEMENTS)[number];
