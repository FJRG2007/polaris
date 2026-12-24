/**
 * The checkboxes under a review.
 *
 * They live in the status comment of a server review (`run-status-comment.ts`),
 * or in a comment of their own that a run elsewhere posts
 * (`agent-runtime/utils/reviewRender.ts`). Ticking a box edits that comment,
 * and the webhook arrives with the text before and after. Only the action's
 * name and the review's number are read out of it - the instructions a run
 * gets are written here, so nothing anybody types into the comment becomes one.
 */

export type ReviewAction = "fix" | "tests" | "tests-pr" | "review" | "autofix";

export interface TickedAction {
    action: ReviewAction;
    reviewId: number;
}

const MARKERS = ["<!-- polaris:actions -->", "<!-- polaris-run-status -->"];

const BOX = /^- \[([ xX])\] <!-- polaris:action=(fix|tests-pr|tests|review|autofix) review=(\d{1,19}) -->/gm;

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
    return MARKERS.some((marker) => body.startsWith(marker));
}

/** The boxes this edit ticked: ticked now and not before. */
export function newlyTicked(before: string, after: string): TickedAction[] {
    const had = ticked(before);
    const found = [...ticked(after)].filter(([key]) => !had.has(key)).map(([, value]) => value);
    // The two ways of writing tests are one choice: the first ticked stands.
    const tests = found.find((one) => one.action.startsWith("tests"));
    return found.filter((one) => !one.action.startsWith("tests") || one === tests);
}

export const ACTION_NAMES: Record<ReviewAction, string> = {
    fix: "Fixing the findings",
    autofix: "Autofix",
    tests: "Unit tests",
    "tests-pr": "Unit tests",
    review: "Review"
};

/** Which box a run was started from, read off the prompt `actionRun` gave it. */
export function actionOfPrompt(prompt: string | null | undefined): ReviewAction | null {
    if (!prompt?.includes(" ticked a box asking for this.")) return null;
    if (prompt.startsWith("Address the review comments")) return "fix";
    if (prompt.startsWith("Autofix ")) return "autofix";
    if (prompt.startsWith("Add tests ")) return "tests";
    if (prompt.startsWith("Write unit tests ")) return "tests-pr";
    return prompt.startsWith("Review ") ? "review" : null;
}

/** The boxes of the status comment. The one whose run is going shows ticked. */
export function actionBoxes(input: { reviewId: number; running: ReviewAction | null }): string {
    const box = (action: ReviewAction, label: string): string => {
        const on = input.running === action;
        return `- [${on ? "x" : " "}] <!-- polaris:action=${action} review=${input.reviewId} --> ${label}${on ? " _(in progress)_" : ""}`;
    };
    return [
        "**Actions** (tick a box to run it; needs write access)",
        "",
        box("review", "Review again"),
        box("autofix", "Autofix: fix the review findings and failing checks on this branch"),
        "",
        "Generate unit tests (pick one):",
        "",
        box("tests", "Commit them to this branch"),
        box("tests-pr", "Open a new pull request with them")
    ].join("\n");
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
        case "autofix": {
            const review = ticked.reviewId
                ? `address the review comments of review ${ticked.reviewId} and `
                : "";
            return {
                mode: ticked.reviewId ? "AddressReviews" : "Fix",
                prompt: `Autofix ${on}: ${review}fix its failing checks, then push to its branch. ${asked}`
            };
        }
        case "tests-pr":
            return {
                mode: "Build",
                prompt: `Write unit tests for the changes of ${on} on a new branch from its head, and open a pull request into its branch with them. Change no behavior. ${asked}`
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
