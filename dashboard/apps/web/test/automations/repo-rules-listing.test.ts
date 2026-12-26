/** A repository rule moved into automations is listed on its repository. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    agentAutomation: { findMany: vi.fn() },
    automation: { findMany: vi.fn() }
}));

vi.mock("@polaris/db", () => ({ prisma: db }));

import { movedHref } from "@/lib/moved-pages";
import { listRepoRules } from "@/lib/agents/repo-rules";

describe("a repository's moved rules", () => {
    beforeEach(() => vi.resetAllMocks());

    it("lists each with its automation's switch, and drops a deleted one", async () => {
        db.agentAutomation.findMany.mockResolvedValue([
            { movedToId: "a1", trigger: "pull_request_opened" },
            { movedToId: "gone", trigger: "issue_opened" }
        ]);
        db.automation.findMany.mockResolvedValue([
            { id: "a1", enabled: false, userId: "u1", orgId: null }
        ]);
        expect(await listRepoRules("r1", "u1")).toEqual([
            { automationId: "a1", trigger: "pull_request_opened", enabled: false, own: true }
        ]);
    });

    it("reads a stored link to a moved page as its new address", () => {
        expect(movedHref("/automations/code-review/runs?run=r1")).toBe(
            "/polar/code-review/runs?run=r1"
        );
        expect(movedHref("/automations/abc")).toBe("/automations/abc");
    });
});
