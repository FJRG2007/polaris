/**
 * The badges a review links to, and the checkboxes under it: both are written
 * by the run and answered by the dashboard, so the two halves are held together
 * here.
 */

import { describe, expect, it } from "vitest";
import { GET } from "@/app/api/agents/badges/[badge]/route";
import { renderReviewBadge } from "@/lib/agents/review-badges";
import {
    actionBoxes,
    actionOfPrompt,
    actionRun,
    isActionsComment,
    newlyTicked,
    type ReviewAction
} from "@/lib/agents/review-actions";
import {
    CATEGORIES,
    CATEGORY_LABELS,
    EFFORTS,
    EFFORT_LABELS,
    REVIEW_BADGES,
    RISK_LABELS,
    SEVERITIES,
    SEVERITY_LABELS,
    renderActionsComment
} from "../../../../packages/agent-runtime/utils/reviewRender";

function fetchBadge(badge: string, query = ""): Promise<Response> {
    return GET(new Request(`https://polaris.example.com/api/agents/badges/${badge}${query}`), {
        params: Promise.resolve({ badge })
    });
}

describe("review badges", () => {
    it("draws every badge a review can link to, in both themes", () => {
        for (const name of REVIEW_BADGES) {
            const light = renderReviewBadge(name, "light");
            const dark = renderReviewBadge(name, "dark");
            expect(light, name).toMatch(/^<svg [^>]+>.*<\/svg>$/);
            expect(dark, name).not.toEqual(light);
        }
    });

    it("says the same words as the review's text fallback", () => {
        for (const s of SEVERITIES)
            expect(renderReviewBadge(`severity-${s}`, "light")).toContain(SEVERITY_LABELS[s]);
        for (const c of CATEGORIES)
            expect(renderReviewBadge(`category-${c}`, "light")).toContain(CATEGORY_LABELS[c]);
        for (const e of EFFORTS)
            expect(renderReviewBadge(`effort-${e}`, "light")).toContain(EFFORT_LABELS[e]);
        RISK_LABELS.forEach((label, index) =>
            expect(renderReviewBadge(`risk-${index + 1}`, "light")).toContain(`${label} merge risk`)
        );
    });

    it("serves an image GitHub's proxy can cache", async () => {
        const response = await fetchBadge("risk-3.svg", "?theme=dark");
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("image/svg+xml");
        expect(response.headers.get("cache-control")).toContain("public");
        expect(await response.text()).toBe(renderReviewBadge("risk-3", "dark"));
    });

    it("answers 404 for a name it has no drawing for", async () => {
        for (const name of ["risk-6.svg", "risk-3", "toString.svg", "../secret.svg"])
            expect((await fetchBadge(name)).status, name).toBe(404);
    });
});

describe("review action checkboxes", () => {
    const posted = renderActionsComment({ reviewId: 42, hasFindings: true });
    const tick = (body: string, action: string) =>
        body.replace(`- [ ] <!-- polaris:action=${action} `, `- [x] <!-- polaris:action=${action} `);

    it("reads the box that was ticked in this edit, once", () => {
        expect(isActionsComment(posted)).toBe(true);
        const after = tick(posted, "fix");
        expect(newlyTicked(posted, after)).toEqual([{ action: "fix", reviewId: 42 }]);
        expect(newlyTicked(after, after)).toEqual([]);
        expect(newlyTicked(after, tick(after, "review"))).toEqual([
            { action: "review", reviewId: 42 }
        ]);
    });

    it("survives the line endings GitHub's editor writes", () => {
        const crlf = tick(posted, "tests").replace(/\n/g, "\r\n");
        expect(newlyTicked(posted, crlf)).toEqual([{ action: "tests", reviewId: 42 }]);
    });

    it("offers no fix when there is nothing to fix", () => {
        expect(renderActionsComment({ reviewId: 1, hasFindings: false })).not.toContain(
            "action=fix"
        );
    });

    it("writes the run's instructions itself", () => {
        const run = actionRun({ action: "fix", reviewId: 42 }, 7, "acme/app", "dana");
        expect(run.mode).toBe("AddressReviews");
        expect(run.prompt).toContain("review 42 on pull request #7 in acme/app");
    });
});

describe("the boxes of the status comment", () => {
    const actions: ReviewAction[] = ["fix", "autofix", "tests", "tests-pr", "review"];

    it("knows which box a run came from", () => {
        for (const action of actions) {
            const run = actionRun({ action, reviewId: 42 }, 7, "acme/app", "dana");
            expect(actionOfPrompt(run.prompt)).toBe(action);
        }
        expect(actionOfPrompt("Review this please")).toBeNull();
    });

    it("shows the running one ticked, and takes one of the two test choices", () => {
        const idle = `<!-- polaris-run-status -->\n${actionBoxes({ reviewId: 0, running: null })}`;
        const running = actionBoxes({ reviewId: 0, running: "autofix" });
        expect(running).toContain("- [x] <!-- polaris:action=autofix review=0 -->");
        const both = idle.replace(/- \[ \] (<!-- polaris:action=tests)/g, "- [x] $1");
        expect(newlyTicked(idle, both)).toEqual([{ action: "tests", reviewId: 0 }]);
    });
});
