/**
 * A run stranded on runners that are down is cancelled and run again once on
 * GitHub, never when part of it already ran, and the level outlives a restart.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const NOW = 1_800_000_000_000;

const world = vi.hoisted(() => ({
    notices: [] as Array<{ runId: bigint; attempt: number; kind: string }>,
    states: new Map<string, Record<string, unknown>>(),
    run: { id: 5, run_attempt: 1, status: "queued", conclusion: null as string | null, created_at: "" },
    jobs: [] as Array<Record<string, unknown>>,
    posts: [] as string[],
    feed: null as null | { level: "degraded"; changedAt: number },
    told: [] as string[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        runnerNotice: {
            createMany: async ({ data }: { data: Array<{ runId: bigint; attempt: number; kind: string }> }) => {
                const row = data[0]!;
                const held = world.notices.some(
                    (entry) => entry.runId === row.runId && entry.attempt === row.attempt && entry.kind === row.kind
                );
                if (!held) world.notices.push(row);
                return { count: held ? 0 : 1 };
            },
            findMany: async () => world.notices.filter((row) => row.kind === "moving" || row.kind === "moved")
        },
        runnerPoolTarget: { findMany: async () => [{ pool: { ownerId: "me" } }] },
        runnerCiState: {
            findMany: async () => [...world.states.values()],
            upsert: async ({ where, create }: { where: { repoKey: string }; create: Record<string, unknown> }) =>
                void world.states.set(where.repoKey, create)
        }
    }
}));
vi.mock("@/lib/runners/github-status", () => ({ readGithubStatusFeed: async () => world.feed }));
vi.mock("@/lib/runners/notices", () => ({
    onGithubTrouble: async () => void world.told.push("trouble"),
    onRunStranded: async () => void world.told.push("stranded")
}));
vi.mock("@/lib/runners/ci-repos", () => ({
    optedInRepos: () => new Set(["acme/site"]),
    listCiRepos: async () => [{ key: "acme/site", owner: "acme", repo: "site", up: false }],
    github: async (_repo: unknown, path: string, init: RequestInit = {}) => {
        if (init.method === "POST") {
            world.posts.push(path);
            return new Response(null, { status: 202 });
        }
        if (path.includes("/jobs")) return Response.json({ total_count: world.jobs.length, jobs: world.jobs });
        if (path.startsWith("/actions/runs?")) {
            const status = new URLSearchParams(path.split("?")[1]).get("status");
            return Response.json({ workflow_runs: world.run.status === status ? [world.run] : [] });
        }
        return Response.json(world.run);
    }
}));

const ago = () => new Date(NOW - 20 * 60_000).toISOString();

const job = (name: string, status: string, label: string, conclusion: string | null = null) => ({
    name,
    status,
    conclusion,
    labels: [label],
    created_at: ago()
});

/** A fresh process: nothing remembered but what is stored. */
async function load() {
    vi.resetModules();
    delete (globalThis as Record<string, unknown>).polarisActionsHealth;
    delete (globalThis as Record<string, unknown>).polarisActionsRestored;
    return {
        ...(await import("@/lib/runners/outage-watch")),
        ...(await import("@/lib/runners/actions-health"))
    };
}

beforeEach(() => {
    Object.assign(world, { notices: [], posts: [], feed: null, told: [] });
    world.states.clear();
    world.run = { id: 5, run_attempt: 1, status: "queued", conclusion: null, created_at: ago() };
    world.jobs = [job("polaris-pick", "completed", "ubuntu-latest", "success"), job("test", "queued", "polaris")];
});

describe("a run waiting for runners that are down", () => {
    it("is cancelled, then run again exactly once after GitHub closes it", async () => {
        const { watchOutages } = await load();
        await watchOutages(NOW);
        expect(world.posts).toEqual(["/actions/runs/5/cancel"]);
        world.run = { ...world.run, status: "completed", conclusion: "cancelled" };
        await watchOutages(NOW + 61_000);
        await watchOutages(NOW + 122_000);
        expect(world.posts).toEqual(["/actions/runs/5/cancel", "/actions/runs/5/rerun"]);
        expect(world.told).toEqual([]);
    });

    it("is only reported when some of it already ran", async () => {
        const { watchOutages } = await load();
        world.jobs.push(job("lint", "completed", "ubuntu-latest", "success"));
        await watchOutages(NOW);
        await watchOutages(NOW + 61_000);
        expect(world.posts).toEqual([]);
        expect(world.told).toEqual(["stranded"]);
    });
});

describe("the level across a restart", () => {
    beforeEach(() => {
        world.feed = { level: "degraded", changedAt: 1 };
        world.jobs = [];
    });

    it("is read back, and the incident is not announced a second time", async () => {
        world.states.set("acme/site", { repoKey: "acme/site", level: "degraded", since: new Date(NOW), against: 0, toward: "degraded" });
        const { watchOutages, actionsHealth } = await load();
        await watchOutages(NOW);
        expect(actionsHealth("acme/site").level).toBe("degraded");
        expect(world.told).toEqual([]);
    });

    it("is stored once it rises", async () => {
        const { watchOutages } = await load();
        await watchOutages(NOW);
        await watchOutages(NOW + 61_000);
        expect(world.states.get("acme/site")).toMatchObject({ level: "degraded" });
    });
});
