/** Who calls whom by a private name: what variables lead to, what only looks like it, and
 *  which of it can cross to another server. */

import { beforeEach, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
    env: {} as Record<string, Record<string, string>>,
    links: [] as { sourceId: string; targetId: string }[],
    apps: [] as object[],
    databases: [] as object[]
}));

const TARGET = { id: "t", kind: "host", hostId: "h", runtime: "compose" };
const app = (id: string, name: string, over: object = {}) => ({
    id,
    name,
    slug: name.toLowerCase(),
    targetId: "t",
    target: TARGET,
    environmentId: "env",
    environment: {
        id: "env",
        networkMode: "environment",
        layout: "{}",
        project: { slug: "shop", ownerId: "o" }
    },
    sourceType: "image",
    sourceConfig: '{"port":3000}',
    domains: [],
    privateNetwork: "{}",
    ...over
});
const database = (over: object = {}) =>
    app("d1", "Orders", {
        image: "postgres:17",
        containerName: "polaris-db-orders-1a2b",
        topology: "single",
        clusterMasters: null,
        ...over
    });

vi.mock("@polaris/db", () => ({
    prisma: {
        application: {
            findMany: async ({ where }: { where: { id?: { in: string[] } } }) =>
                where.id ? [app("x", "Billing")] : world.apps
        },
        managedDatabase: {
            findMany: async ({ where }: { where: { id?: unknown } }) =>
                where.id ? [] : world.databases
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

const { callsOf, canCarry, neighborsOf } = await import("@/lib/private-paths/find");
/** The other end of every call one service is part of. */
const ask = async (id: string) =>
    (await callsOf("env", id)).map((call) =>
        call.caller.id === id ? call.called.name : call.caller.name
    );

beforeEach(() => {
    world.env = {};
    world.links = [];
    world.apps = [app("a1", "Web"), app("a2", "Worker"), app("a3", "Blog")];
    world.databases = [database()];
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

it("carries the ports a service is called on, not only its own", async () => {
    world.env.a1 = {
        DATABASE_URL: "postgres://u:p@orders.polaris.internal:5432/app",
        METRICS: "http://worker.polaris.internal:9100/metrics",
        ELSEWHERE: "http://example.test:9999"
    };
    const calls = await callsOf("env", "a1");
    expect(calls.map((call) => [call.called.name, call.ports])).toEqual([
        ["Worker", [3000, 9100]],
        ["Orders", [5432]]
    ]);
});

it("does not hold a service back for what a path carries", async () => {
    world.env.a1 = { DATABASE_URL: "postgres://u:p@polaris-db-orders-1a2b:5432/app" };
    expect(await neighborsOf({ id: "a1", environmentId: "env" })).toEqual([]);
    // Its server gone, the database is gone with it.
    expect(await neighborsOf({ id: "a1", environmentId: "env" }, "calls")).toEqual(["Orders"]);
});

it("does for a cluster, whose members hand out names of their own", async () => {
    world.env.a1 = { REDIS_HOST: "polaris-db-orders-1a2b" };
    world.databases = [database({ clusterMasters: 3 })];
    const [call] = await callsOf("env", "a1");
    expect(canCarry(call!)).toBe(false);
    expect(await neighborsOf({ id: "a1", environmentId: "env" })).toEqual(["Orders"]);
});

it("only counts a call that is drawn where services reach what they are linked to", async () => {
    world.env.a1 = { API: "http://worker.polaris.internal", BLOG: "http://blog.polaris.internal" };
    const layout = JSON.stringify({ links: [{ source: "a1", target: "a2" }] });
    world.apps = [app("a1", "Web"), app("a2", "Worker"), app("a3", "Blog")].map((one) => ({
        ...one,
        environment: { ...one.environment, networkMode: "links", layout }
    }));
    expect(await ask("a1")).toEqual(["Worker"]);
});
