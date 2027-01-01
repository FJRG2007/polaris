/** The tasks offered for an agent are the ones its owner may write to. */

import { expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({
    prisma: {
        task: {
            findMany: async () =>
                ["a", "b"].map((id, index) => ({
                    id,
                    name: `Task ${id}`,
                    number: index + 1,
                    space: { prefix: "POL" }
                }))
        }
    }
}));
vi.mock("@/lib/session", () => ({ sessionCan: async () => true }));
vi.mock("@/lib/mcp/acting-user", () => ({ actingUser: async () => ({ id: "user", isAdmin: false }) }));
vi.mock("@/lib/tasks/access", () => ({
    visibleScope: async () => ({ spaceIds: ["space"], listIds: [] }),
    writableTasks: async () => [{ id: "b", spaceId: "space" }]
}));
vi.mock("@/lib/tasks/task-service", () => ({}));
vi.mock("@/lib/tasks/live", () => ({ publishTaskChange: vi.fn() }));
vi.mock("@/lib/comments/comments", () => ({}));
vi.mock("@/lib/polar/always-on/db", () => ({ alwaysOnDb: () => ({}) }));
vi.mock("@/lib/polar/always-on/access", () => ({ agentForUser: async () => null }));
vi.mock("@/lib/polar/always-on/engine", () => ({ kickAlwaysOn: vi.fn(), wake: vi.fn() }));

import { givableTasks } from "@/lib/polar/always-on/tasks";

it("offers the task the person may change, and not the one they only see", async () => {
    const offered = await givableTasks("user", "");
    expect(offered.map((task) => task.id)).toEqual(["b"]);
    expect(offered[0]!.name).toContain("Task b");
});
