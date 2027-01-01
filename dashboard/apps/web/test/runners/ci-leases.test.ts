/**
 * The lease renewal against a repository's variables: what is written, when it
 * is written again, and that only Polaris's own `POLARIS_QUICK` is ever touched.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
    enabled: true,
    serving: true,
    variables: new Map<string, string>(),
    rows: new Map<string, Record<string, unknown>>(),
    writes: [] as string[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        runnerPool: {
            findMany: async () =>
                world.serving
                    ? [
                          {
                              labels: JSON.stringify(["polaris"]),
                              enabled: world.enabled,
                              error: null,
                              isolation: "container",
                              maxConcurrent: 2,
                              jobs: [],
                              targets: [{ key: "acme/site", owner: "acme", repo: "site", blocked: null, queued: 0 }]
                          }
                      ]
                    : []
        },
        runnerCiState: {
            findMany: async () => [...world.rows.values()],
            findUnique: async ({ where }: { where: { repoKey: string } }) => world.rows.get(where.repoKey) ?? null,
            upsert: async ({ where, update, create }: { where: { repoKey: string }; update: object; create: object }) => {
                const held = world.rows.get(where.repoKey);
                world.rows.set(where.repoKey, held ? { ...held, ...update } : { ...(create as Record<string, unknown>) });
            }
        }
    }
}));
vi.mock("@/lib/github-runners", () => ({ runnerApiToken: async () => "token" }));
vi.mock("@/lib/github-service", () => ({ createPullRequest: async () => ({ ok: false }) }));

const NOW = 1_800_000_000_000;

function answer(url: string, init: RequestInit = {}): Response {
    const method = init.method ?? "GET";
    const name = url.match(/\/actions\/variables\/?([A-Z_]*)$/)?.[1];
    if (name === undefined) return new Response(null, { status: 404 });
    if (method === "GET") {
        const value = world.variables.get(name);
        return value === undefined ? new Response(null, { status: 404 }) : Response.json({ value });
    }
    if (method === "DELETE") {
        world.variables.delete(name);
        world.writes.push(`DELETE ${name}`);
        return new Response(null, { status: 204 });
    }
    const body = JSON.parse(String(init.body)) as { name: string; value: string };
    if (method === "PATCH" && !world.variables.has(body.name)) return new Response(null, { status: 404 });
    world.variables.set(body.name, body.value);
    world.writes.push(`${method} ${body.name}`);
    return new Response(null, { status: 204 });
}

const choose = (mode: string) =>
    world.variables.set("POLARIS_CI", JSON.stringify({ label: "polaris", mode, workflows: {} }));
/** What the watcher stored about GitHub's machines. */
const trouble = () =>
    world.rows.set("acme/site", { repoKey: "acme/site", level: "degraded", since: null, against: 0, toward: "degraded" });
const lease = () => JSON.parse(world.variables.get("POLARIS_CI")!) as { until: number };

/** A fresh process: nothing remembered but what is stored. */
async function load() {
    vi.resetModules();
    delete (globalThis as Record<string, unknown>).polarisActionsHealth;
    delete (globalThis as Record<string, unknown>).polarisActionsRestored;
    return import("@/lib/runners/ci-repos");
}

beforeEach(() => {
    Object.assign(world, { enabled: true, serving: true, writes: [] });
    world.variables.clear();
    world.rows.clear();
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => answer(url, init));
});

describe("renewing the lease", () => {
    it("writes it once, again before it runs out, and at once when the runners go down", async () => {
        const { renewCiLeases } = await load();
        choose("failover");
        await renewCiLeases(NOW);
        expect(lease().until).toBeGreaterThan(NOW / 1000);
        await renewCiLeases(NOW + 30_000);
        expect(world.writes).toEqual(["PATCH POLARIS_CI"]);
        await renewCiLeases(NOW + 5 * 60_000);
        expect(world.writes).toHaveLength(2);
        world.enabled = false;
        await renewCiLeases(NOW + 5 * 60_000 + 30_000);
        expect(lease().until).toBe(0);
    });

    it("leaves a repository that stays on GitHub alone", async () => {
        const { renewCiLeases } = await load();
        choose("github");
        await renewCiLeases(NOW);
        expect(world.writes).toEqual([]);
    });
});

describe("where the deciding job runs", () => {
    it("is GitHub's while GitHub serves, so a Polaris that stops never holds the jobs", async () => {
        const { renewCiLeases } = await load();
        choose("primary");
        await renewCiLeases(NOW);
        expect(world.variables.has("POLARIS_QUICK")).toBe(false);
    });

    it("moves to the repository's own runner when GitHub has trouble, and back once it is over", async () => {
        trouble();
        const { renewCiLeases } = await load();
        choose("failover");
        await renewCiLeases(NOW);
        expect(world.variables.get("POLARIS_QUICK")).toBe("polaris");
        const { HEALTHY } = await import("@polaris/core");
        const { holdActionsHealth } = await import("@/lib/runners/actions-health");
        await holdActionsHealth("acme/site", HEALTHY);
        await renewCiLeases(NOW + 30_000);
        expect(world.variables.has("POLARIS_QUICK")).toBe(false);
    });

    it("is given back when the runners go", async () => {
        trouble();
        const { renewCiLeases } = await load();
        choose("primary");
        await renewCiLeases(NOW);
        expect(world.variables.get("POLARIS_QUICK")).toBe("polaris");
        world.enabled = false;
        await renewCiLeases(NOW + 30_000);
        expect(world.variables.has("POLARIS_QUICK")).toBe(false);
        expect(world.rows.get("acme/site")?.decideLabel).toBeNull();
    });

    it("stays on GitHub's machines in a repository that waits for them", async () => {
        trouble();
        const { renewCiLeases } = await load();
        choose("github");
        await renewCiLeases(NOW);
        expect(world.variables.has("POLARIS_QUICK")).toBe(false);
    });

    it("is released once no pool serves the repository, even after a restart", async () => {
        world.serving = false;
        world.variables.set("POLARIS_QUICK", "polaris");
        world.rows.set("acme/site", { repoKey: "acme/site", decideLabel: "polaris" });
        const { renewCiLeases } = await load();
        await renewCiLeases(NOW);
        expect(world.variables.has("POLARIS_QUICK")).toBe(false);
    });

    it("never overwrites or removes a value set by hand", async () => {
        trouble();
        const { renewCiLeases } = await load();
        world.variables.set("POLARIS_QUICK", "polaris-mine");
        choose("primary");
        await renewCiLeases(NOW);
        world.enabled = false;
        await renewCiLeases(NOW + 30_000);
        expect(world.variables.get("POLARIS_QUICK")).toBe("polaris-mine");
    });
});
