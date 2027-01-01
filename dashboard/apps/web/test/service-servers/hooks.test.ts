/** Where Polaris's own edge sends the visitors of a service that runs on others. */

import { beforeEach, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ spread: null as string | null }));

vi.mock("@polaris/db", () => ({
    prisma: {
        application: { findMany: async () => [{ id: "app", spread: world.spread }] },
        deployTarget: {
            findMany: async () => [
                { id: "paris", kind: "host", host: { address: "203.0.113.2" } },
                { id: "here", kind: "local", host: null }
            ]
        },
        host: { findMany: async () => [{ id: "h1", address: "203.0.113.1" }] }
    }
}));

const { sharedOutBy } = await import("@/lib/service-servers/hooks");

const domain = {
    applicationId: "app",
    application: { currentDeploymentId: "v2", target: { hostId: "h1" } }
};
const on = (targetId: string, over: object = {}) => ({
    applicationId: "app",
    targetId,
    deploymentId: "v2",
    healthy: true,
    ...over
});

beforeEach(() => {
    world.spread = "{}";
});

it("is every server that answers with the release now serving", async () => {
    const shared = await sharedOutBy([domain], [on("paris"), on("here")], "10.0.0.5");
    expect(shared.get("app")).toEqual(["203.0.113.1", "203.0.113.2", "10.0.0.5"]);
});

it("leaves out one that stopped, or still runs the release before", async () => {
    const others = [on("paris", { healthy: false }), on("here", { deploymentId: "v1" })];
    expect((await sharedOutBy([domain], others, "10.0.0.5")).size).toBe(0);
});

it("leaves out its own server once it stopped", async () => {
    world.spread = JSON.stringify({ misses: 2 });
    const shared = await sharedOutBy([domain], [on("paris")], "10.0.0.5");
    expect(shared.get("app")).toEqual(["203.0.113.2"]);
});
