/**
 * The push-review pause and the hourly mention limit count what was asked for,
 * so a run done again by hand or on a fallback model is not counted twice.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const RUNS = [
    { trigger: "pr.updated", parentRunId: null },
    { trigger: "pr.updated", parentRunId: "first" },
    { trigger: "mention", parentRunId: null },
    { trigger: "mention", parentRunId: "first" },
    { trigger: "mention", parentRunId: "first" }
];
const count = vi.hoisted(() => vi.fn());
vi.mock("@polaris/db", () => ({ prisma: { agentRun: { count } } }));

import { mentionsThisHour, reviewedPushes } from "@/lib/agents/review-gate";

beforeEach(() => {
    count.mockImplementation(
        async ({ where }: { where: { trigger: string; parentRunId?: string | null } }) =>
            RUNS.filter(
                (run) =>
                    run.trigger === where.trigger &&
                    (where.parentRunId === undefined || run.parentRunId === where.parentRunId)
            ).length
    );
});

describe("what the review limits count", () => {
    it("counts a push once however often its review was run again", async () => {
        expect(await reviewedPushes("repo-1", 7)).toBe(1);
    });

    it("counts a mention once however often its answer was run again", async () => {
        expect(await mentionsThisHour("repo-1")).toBe(1);
    });
});
