/** Which services cannot be parted: what their variables lead to, and what only looks like it. */

import { beforeEach, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
    env: {} as Record<string, Record<string, string>>,
    links: [] as { sourceId: string; targetId: string }[]
}));

const app = (id: string, name: string) => ({
    id,
    name,
    slug: name.toLowerCase(),
    environmentId: "env",
    privateNetwork: "{}"
});
const APPS = [app("a1", "Web"), app("a2", "Worker"), app("a3", "Blog")];

vi.mock("@polaris/db", () => ({
    prisma: {
        application: {
            findMany: async ({ where }: { where: { id?: { in: string[] } } }) =>
                where.id ? [{ name: "Billing" }] : APPS
        },
        managedDatabase: {
            findMany: async ({ where }: { where: { id?: unknown } }) =>
                where.id ? [] : [{ ...app("d1", "Orders"), containerName: "polaris-db-orders-1a2b" }]
        },
        privateLink: { findMany: async () => world.links }
    }
}));
vi.mock("@/lib/deploy-service", () => ({
    mergedEnv: async (_env: string, id: string) => world.env[id] ?? {}
}));
vi.mock("@/lib/deploy/references", () => ({
    resolveServiceReferences: async (env: Record<string, string>) => ({ env, unresolved: [] })
}));

const { neighborsOf } = await import("@/lib/server-moves/neighbors");
const ask = (id: string) =>
    neighborsOf({ id, ownerId: "o", environmentId: "env", targetId: "t" });

beforeEach(() => {
    world.env = {};
    world.links = [];
});

it("finds the database a service connects to", async () => {
    world.env.a1 = { DATABASE_URL: "postgres://u:p@polaris-db-orders-1a2b:5432/app" };
    expect(await ask("a1")).toEqual(["Orders"]);
    expect(await ask("a3")).toEqual([]);
});

it("finds both ends of a call by private name", async () => {
    world.env.a2 = { API: "http://web.polaris.internal", QUEUE_HOST: "web" };
    expect(await ask("a2")).toEqual(["Web"]);
    expect(await ask("a1")).toEqual(["Worker"]);
});

it("does not take an ordinary word or a public address for a neighbor", async () => {
    world.env.a3 = {
        MODE: "web",
        TITLE: "our orders and web",
        SITE_URL: "https://web.example.test/orders",
        PATHS: "/srv/web/orders"
    };
    expect(await ask("a3")).toEqual([]);
});

it("counts a link to another project's service", async () => {
    world.links = [{ sourceId: "a3", targetId: "x" }];
    expect(await ask("a3")).toEqual(["Billing"]);
});
