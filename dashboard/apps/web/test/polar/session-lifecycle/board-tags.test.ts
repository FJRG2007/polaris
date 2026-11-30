/** The board's tag filter reaches only the viewer's own sessions. */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/agents/session-pr-facts", () => ({ pullFactsOf: vi.fn(), readSessionPullRows: vi.fn() }));

const { reachOf } = await import("@/lib/polar/code-board");

describe("the board's reach under a tag", () => {
    it("is the viewer's own sessions carrying it", () => {
        expect(reachOf("me", { tag: "bug" })).toMatchObject({ tags: { has: "bug" }, AND: [{ startedById: "me" }] });
    });

    it("cannot be widened to somebody else's tags with the person filter", () => {
        const where = reachOf("me", { tag: "bug", person: "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b" });
        expect(where.AND).toEqual([{ startedById: "me" }, { startedById: "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b" }]);
    });

    it("is unchanged without one", () => {
        expect(reachOf("me", {})).not.toHaveProperty("tags");
    });
});
