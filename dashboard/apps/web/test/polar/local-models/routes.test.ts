/**
 * The local models routes: who may read the screen (polar.servers) and who may
 * act on a server's models (system.manage, never while viewing as somebody
 * else); every body validated, bounded and rate-limited; presets written only
 * as their owner, with every query naming that owner.
 */

import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    user: { id: "u1", isAdmin: false, viewingAs: undefined as unknown } as Record<
        string,
        unknown
    > | null,
    servers: true,
    manages: false,
    limited: false,
    presets: [] as Record<string, unknown>[],
    picks: [] as Record<string, unknown>[],
    calls: [] as string[]
}));

vi.mock("@/lib/polar/access", () => ({
    polarCaller: vi.fn(async () =>
        state.user ? state.user : NextResponse.json({ error: "unauthorized" }, { status: 401 })
    ),
    polarAccessFor: vi.fn(async () => ({ servers: state.servers }))
}));
vi.mock("@/lib/session", () => ({ sessionCan: vi.fn(async () => state.manages) }));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: vi.fn(async () => ({ ok: !state.limited, retryAfterMs: 0 }))
}));
vi.mock("@/lib/polar/local-models/screen", () => ({
    localModelsScreen: vi.fn(async (userId: string, admin: boolean, server: string | null) => ({
        admin,
        userId,
        server
    }))
}));
vi.mock("@/lib/polar/local-models/hf-service", () => ({
    searchHf: vi.fn(async () => []),
    hfRepo: vi.fn(async () => "not-found")
}));
vi.mock("@/lib/polar/server-models/service", () => ({
    serverModelAction: vi.fn(async (_actor: string, _server: string, action: { kind: string }) => {
        state.calls.push(`server:${action.kind}`);
        return null;
    }),
    engineOn: vi.fn(),
    serverHardwareOf: vi.fn(),
    restartEngine: vi.fn(async (server: string) => {
        state.calls.push(`restart:${server}`);
        return server === "local" ? null : "absent";
    })
}));
vi.mock("@/lib/polar/local-models/runtime", () => ({
    loadModel: vi.fn(async () => {
        state.calls.push("load");
        return null;
    }),
    unloadModel: vi.fn(async () => null),
    saveModelSetting: vi.fn(async () => ({ notes: [], ignored: [] })),
    saveEngineSettings: vi.fn(async () => null),
    engineSettings: vi.fn()
}));
vi.mock("@/lib/polar/local-models/downloads", () => ({
    startDownload: vi.fn(async () => "disk"),
    controlDownload: vi.fn(async () => null),
    clearDownload: vi.fn(async () => null)
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        polarModelPreset: {
            count: vi.fn(
                async (args: { where: { ownerId: string } }) =>
                    state.presets.filter((row) => row.ownerId === args.where.ownerId).length
            ),
            create: vi.fn(async (args: { data: Record<string, unknown> }) => {
                if (
                    state.presets.some(
                        (row) => row.ownerId === args.data.ownerId && row.name === args.data.name
                    )
                )
                    throw Object.assign(new Error("unique"), { code: "P2002" });
                const row = { id: `p${state.presets.length + 1}`, ...args.data };
                state.presets.push(row);
                return { id: row.id };
            }),
            updateMany: vi.fn(
                async (args: {
                    where: { id: string; ownerId: string };
                    data: Record<string, unknown>;
                }) => {
                    const row = state.presets.find(
                        (entry) =>
                            entry.id === args.where.id && entry.ownerId === args.where.ownerId
                    );
                    if (row) Object.assign(row, args.data);
                    return { count: row ? 1 : 0 };
                }
            ),
            deleteMany: vi.fn(async (args: { where: { id: string; ownerId: string } }) => {
                const before = state.presets.length;
                state.presets = state.presets.filter(
                    (entry) => !(entry.id === args.where.id && entry.ownerId === args.where.ownerId)
                );
                return { count: before - state.presets.length };
            }),
            findFirst: vi.fn(
                async (args: { where: { id: string; ownerId: string } }) =>
                    state.presets.find(
                        (entry) =>
                            entry.id === args.where.id && entry.ownerId === args.where.ownerId
                    ) ?? null
            )
        },
        polarModelPresetPick: {
            deleteMany: vi.fn(async () => ({ count: 1 })),
            findUnique: vi.fn(async () => null),
            count: vi.fn(async () => 0),
            upsert: vi.fn(async (args: { create: Record<string, unknown> }) => {
                state.picks.push(args.create);
                return {};
            })
        }
    }
}));

import { GET as screen } from "@/app/api/polar/local-models/route";
import { POST as action } from "@/app/api/polar/local-models/action/route";
import { POST as presets } from "@/app/api/polar/local-models/presets/route";

const ENGINE = "0190f1c2-7a3b-7c4d-8e5f-0a1b2c3d4e5f";
const P1 = "0190f1c2-7a3b-7c4d-8e5f-0a1b2c3d4e51";

const post = (url: string, body: unknown) =>
    new Request(url, {
        method: "POST",
        body: typeof body === "string" ? body : JSON.stringify(body)
    });

beforeEach(() => {
    state.user = { id: "u1", isAdmin: false };
    state.servers = true;
    state.manages = false;
    state.limited = false;
    state.presets = [];
    state.picks = [];
    state.calls = [];
});

describe("who may read", () => {
    it("lets in whoever polar.servers lets in, as a reader, with the server they asked for when it is one", async () => {
        const answer = await (
            await screen(new Request(`http://x/api/polar/local-models?server=${ENGINE}`))
        ).json();
        expect(answer).toEqual({ admin: false, userId: "u1", server: ENGINE });
        const odd = await (
            await screen(new Request("http://x/api/polar/local-models?server=../../x"))
        ).json();
        expect(odd.server).toBeNull();
    });

    it("turns away somebody polar.servers does not let in, and anybody signed out", async () => {
        state.servers = false;
        expect((await screen(new Request("http://x/api/polar/local-models"))).status).toBe(403);
        state.user = null;
        expect((await screen(new Request("http://x/api/polar/local-models"))).status).toBe(401);
    });
});

describe("acting on a server's models", () => {
    it("is an administrator's, never while viewing as somebody else", async () => {
        expect(
            (
                await action(
                    post("http://x/a", {
                        server: "local",
                        action: { kind: "load", tag: "qwen3:8b" }
                    })
                )
            ).status
        ).toBe(403);
        state.manages = true;
        state.user = { id: "u1", isAdmin: true, viewingAs: { mode: "user" } };
        expect(
            (
                await action(
                    post("http://x/a", {
                        server: "local",
                        action: { kind: "load", tag: "qwen3:8b" }
                    })
                )
            ).status
        ).toBe(403);
        expect(state.calls).toEqual([]);
    });

    it("validates the server, the step and the model", async () => {
        state.manages = true;
        const bad = [
            { server: "not-a-server", action: { kind: "load", tag: "qwen3:8b" } },
            { server: "local", action: { kind: "explode" } },
            { server: "local", action: { kind: "load", tag: "Not A Tag" } },
            { server: "local", action: { kind: "remove", tag: "polaris/x:abc" } },
            {
                server: "local",
                action: {
                    kind: "settings",
                    tag: "qwen3:8b",
                    setting: { load: { contextLength: 10 } }
                }
            },
            { server: "local", action: { kind: "engine", settings: { kvCacheType: "q2" } } }
        ];
        for (const body of bad) expect((await action(post("http://x/a", body))).status).toBe(400);
        expect((await action(post("http://x/a", "{not json"))).status).toBe(400);
        expect(state.calls).toEqual([]);
    });

    it("runs a valid step and words a refusal by its code", async () => {
        state.manages = true;
        expect(
            (
                await action(
                    post("http://x/a", {
                        server: "local",
                        action: { kind: "load", tag: "hf.co/a/b-GGUF:Q4_K_M" }
                    })
                )
            ).status
        ).toBe(200);
        expect(
            (await action(post("http://x/a", { server: "local", action: { kind: "turn-on" } })))
                .status
        ).toBe(200);
        const refused = await action(
            post("http://x/a", {
                server: "local",
                action: { kind: "download", repo: "a/b", quant: "Q4_K_M" }
            })
        );
        expect(refused.status).toBe(409);
        expect(await refused.json()).toEqual({ error: "disk" });
        expect(state.calls).toEqual(["load", "server:runtime"]);
    });

    it("restarts a model server that stopped answering, and says when there is none", async () => {
        state.manages = true;
        const restart = (server: string) =>
            action(post("http://x/a", { server, action: { kind: "restart" } }));
        expect((await restart("local")).status).toBe(200);
        const absent = await restart("6f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b");
        expect(absent.status).toBe(409);
        expect(await absent.json()).toEqual({ error: "absent" });
        expect(state.calls).toEqual(["restart:local", "restart:6f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b"]);
    });

    it("is rate-limited and bounded", async () => {
        state.manages = true;
        state.limited = true;
        expect(
            (await action(post("http://x/a", { server: "local", action: { kind: "turn-on" } })))
                .status
        ).toBe(429);
        state.limited = false;
        expect((await action(post("http://x/a", "x".repeat(70 * 1024)))).status).toBe(413);
    });
});

describe("presets", () => {
    it("creates, refuses a second of the same name, changes and deletes only the owner's", async () => {
        const created = await presets(
            post("http://x/p", {
                kind: "create",
                preset: { name: "Precise", inference: { temperature: 0.1 } }
            })
        );
        expect(created.status).toBe(200);
        expect(state.presets[0]).toMatchObject({
            ownerId: "u1",
            name: "Precise",
            inference: { temperature: 0.1 },
            systemPrompt: ""
        });
        expect(
            (await presets(post("http://x/p", { kind: "create", preset: { name: "Precise" } })))
                .status
        ).toBe(409);
        expect(
            (
                await presets(
                    post("http://x/p", {
                        kind: "create",
                        preset: { name: "Hot", inference: { temperature: 9 } }
                    })
                )
            ).status
        ).toBe(400);
        state.presets.push({ id: P1, ownerId: "u2", name: "Theirs" });
        expect(
            (
                await presets(
                    post("http://x/p", { kind: "update", id: P1, preset: { name: "Mine now" } })
                )
            ).status
        ).toBe(404);
        expect((await presets(post("http://x/p", { kind: "delete", id: P1 }))).status).toBe(404);
        expect(state.presets.find((row) => row.id === P1)).toMatchObject({
            ownerId: "u2",
            name: "Theirs"
        });
    });

    it("picks only the owner's preset for a model key", async () => {
        state.presets.push({ id: P1, ownerId: "u2", name: "Theirs" });
        expect(
            (
                await presets(
                    post("http://x/p", {
                        kind: "pick",
                        model: `server-models/${ENGINE}:qwen3:8b`,
                        presetId: P1
                    })
                )
            ).status
        ).toBe(404);
        expect(
            (
                await presets(
                    post("http://x/p", { kind: "pick", model: "\u0000bad", presetId: null })
                )
            ).status
        ).toBe(400);
        state.presets.push({
            id: "0190f1c2-7a3b-7c4d-8e5f-0a1b2c3d4e52",
            ownerId: "u1",
            name: "Mine"
        });
        expect(
            (
                await presets(
                    post("http://x/p", {
                        kind: "pick",
                        model: `server-models/${ENGINE}:qwen3:8b`,
                        presetId: "0190f1c2-7a3b-7c4d-8e5f-0a1b2c3d4e52"
                    })
                )
            ).status
        ).toBe(200);
        expect(state.picks).toEqual([
            {
                ownerId: "u1",
                modelKey: `server-models/${ENGINE}:qwen3:8b`,
                presetId: "0190f1c2-7a3b-7c4d-8e5f-0a1b2c3d4e52"
            }
        ]);
    });

    it("writes nothing while viewing as somebody else", async () => {
        state.user = { id: "u1", isAdmin: false, viewingAs: { mode: "user" } };
        expect(
            (await presets(post("http://x/p", { kind: "create", preset: { name: "x" } }))).status
        ).toBe(403);
        expect(state.presets).toEqual([]);
    });
});
