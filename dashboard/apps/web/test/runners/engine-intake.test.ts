/**
 * Taking in events: one row however an event is learned, nothing a stranger
 * wrote, and nothing that was already there when the switch went on.
 */

import { trustedRun } from "@/lib/runners/engine/trust";
import { beforeEach, describe, expect, it, vi } from "vitest";
// @ts-ignore the pick action is plain JavaScript with no declarations
import { trusted } from "../../../../../.github/actions/polaris-runner/pick.mjs";

const world = vi.hoisted(() => ({
    on: true,
    keys: new Set<string>(),
    events: [] as Array<{ key: string; source: string }>,
    state: { repoKey: "acme/site", engine: true, seen: null as unknown, seenAt: null as Date | null, hookAt: null as Date | null },
    main: "a".repeat(40),
    tags: [] as Array<{ name: string; commit: { sha: string } }>,
    pulls: [] as unknown[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        runnerCiState: {
            findMany: async () => (world.on ? [world.state] : []),
            updateMany: async () => ({ count: world.on ? 1 : 0 }),
            update: async ({ data }: { data: object }) => void Object.assign(world.state, data)
        },
        runnerEngineEvent: {
            createMany: async ({ data }: { data: Array<{ repoKey: string; key: string; source: string }> }) => {
                const row = data[0]!;
                if (world.keys.has(row.key)) return { count: 0 };
                world.keys.add(row.key);
                world.events.push(row);
                return { count: 1 };
            },
            deleteMany: async () => ({ count: 0 })
        }
    }
}));
vi.mock("@/lib/runners/engine/code-store", () => ({ keepCommit: async () => "", pruneCode: async () => undefined }));
vi.mock("@/lib/runners/ci-repos", () => ({
    github: async (_repo: unknown, path: string) => {
        if (path === "") return Response.json({ default_branch: "main" });
        if (path.startsWith("/branches/")) return Response.json({ commit: { sha: world.main } });
        if (path.startsWith("/tags")) return Response.json(world.tags);
        return Response.json(world.pulls);
    }
}));

const { eventFromWebhook, onEngineWebhook, watchEngineEvents } = await import("@/lib/runners/engine/intake");

const NOW = 1_800_000_000_000;
const own = { full_name: "acme/site" };
const pull = (head: string, over: Record<string, unknown> = {}) => ({
    number: 3,
    head: { sha: head.repeat(40), ref: "fix", repo: own },
    base: { ref: "main", repo: own },
    author_association: "MEMBER",
    user: { type: "User" },
    ...over
});
const push = (ref: string, commit = "b") => ({
    ref,
    after: commit.repeat(40),
    repository: { ...own, default_branch: "main" }
});

beforeEach(() => {
    Object.assign(world, { on: true, events: [], tags: [], pulls: [], main: "a".repeat(40) });
    world.keys.clear();
    Object.assign(world.state, { seen: null, seenAt: null, hookAt: null });
});

describe("the trust rule", () => {
    it("answers as the pick action does", () => {
        const repos = [own, { full_name: "stranger/site" }, null];
        const cases = ["push", "pull_request", "pull_request_target", "workflow_dispatch", "schedule"].flatMap((event) =>
            ["refs/heads/main", "refs/heads/other", "refs/tags/v1"].flatMap((ref) =>
                repos.flatMap((head) =>
                    ["OWNER", "COLLABORATOR", "CONTRIBUTOR", "NONE"].flatMap((author_association) =>
                        ["User", "Bot"].map((type) => ({
                            event,
                            ref,
                            repository: "acme/site",
                            payload: {
                                repository: { default_branch: "main" },
                                pull_request: { head: { repo: head }, base: { repo: own }, author_association, user: { type } }
                            }
                        }))
                    )
                )
            )
        );
        for (const facts of cases) expect(trustedRun(facts), JSON.stringify(facts)).toBe(trusted(facts));
    });
});

describe("a webhook", () => {
    it("starts nothing for a fork, a bot, another branch or a deletion", () => {
        const hook = (over: Record<string, unknown>) =>
            eventFromWebhook("pull_request", { action: "opened", repository: own, pull_request: pull("c", over) });
        expect(hook({})).not.toBeNull();
        expect(hook({ head: { sha: "c".repeat(40), ref: "fix", repo: { full_name: "stranger/site" } } })).toBeNull();
        expect(hook({ user: { type: "Bot" } })).toBeNull();
        expect(eventFromWebhook("push", push("refs/heads/other"))).toBeNull();
        expect(eventFromWebhook("push", { ...push("refs/heads/main"), deleted: true })).toBeNull();
    });

    it("is recorded only for a repository that is switched on", async () => {
        world.on = false;
        await onEngineWebhook("push", JSON.stringify(push("refs/heads/main")));
        expect(world.events).toEqual([]);
        await onEngineWebhook("push", "not json");
    });
});

describe("asking GitHub", () => {
    it("remembers on the first look, then records what is new, once with the webhook", async () => {
        await watchEngineEvents(NOW);
        expect(world.events).toEqual([]);

        world.main = "b".repeat(40);
        await onEngineWebhook("push", JSON.stringify(push("refs/heads/main")));
        world.tags = [{ name: "v1", commit: { sha: "d".repeat(40) } }];
        world.pulls = [pull("c")];
        world.state.hookAt = null;
        await watchEngineEvents(NOW + 3 * 60_000);
        expect(world.events.map((event) => [event.key.split(":")[0], event.source])).toEqual([
            ["push", "webhook"],
            ["push", "poll"],
            ["pull_request", "poll"]
        ]);
    });

    it("asks rarely while webhooks arrive", async () => {
        await watchEngineEvents(NOW);
        world.main = "b".repeat(40);
        world.state.hookAt = new Date(NOW);
        await watchEngineEvents(NOW + 3 * 60_000);
        expect(world.events).toEqual([]);
        await watchEngineEvents(NOW + 16 * 60_000);
        expect(world.events).toHaveLength(1);
    });
});
