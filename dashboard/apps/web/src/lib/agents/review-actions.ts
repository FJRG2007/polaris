/**
 * The checkboxes under a review.
 *
 * The run posts one comment with a task list
 * (`agent-runtime/utils/reviewRender.ts`); ticking a box edits that comment,
 * and the webhook arrives with the text before and after. Only the action's
 * name and the review's number are read out of it - the instructions a run
 * gets are written here, so nothing anybody types into the comment becomes one.
 */

export type ReviewAction = "fix" | "tests" | "review";

export interface TickedAction {
    action: ReviewAction;
    reviewId: number;
}

const MARKER = "<!-- polaris:actions -->";

const BOX = /^- \[([ xX])\] <!-- polaris:action=(fix|tests|review) review=(\d{1,19}) -->/gm;

function ticked(body: string): Map<string, TickedAction> {
    const found = new Map<string, TickedAction>();
    for (const [, box, action, review] of body.matchAll(BOX)) {
        if (box === " ") continue;
        found.set(`${action}:${review}`, {
            action: action as ReviewAction,
            reviewId: Number(review)
        });
    }
    return found;
}

/** Whether a comment is an actions comment at all. */
export function isActionsComment(body: string): boolean {
    return body.startsWith(MARKER);
}

/** The boxes this edit ticked: ticked now and not before. */
export function newlyTicked(before: string, after: string): TickedAction[] {
    const had = ticked(before);
    return [...ticked(after)].filter(([key]) => !had.has(key)).map(([, value]) => value);
}

/** The mode a ticked box runs in and what that run is asked to do. */
export function actionRun(
    ticked: TickedAction,
    prNumber: number,
    repoFullName: string,
    actor: string
): { mode: string; prompt: string } {
    const on = `pull request #${prNumber} in ${repoFullName}`;
    const asked = `@${actor} ticked a box asking for this.`;
    switch (ticked.action) {
        case "fix":
            return {
                mode: "AddressReviews",
                prompt: `Address the review comments of review ${ticked.reviewId} on ${on}, then push to its branch. ${asked}`
            };
        case "tests":
            return {
                mode: "Build",
                prompt: `Add tests for the changes of ${on} and push them to its branch. Change no behavior. ${asked}`
            };
        case "review":
            return { mode: "Review", prompt: `Review ${on} as it stands now. ${asked}` };
    }
}
