/**
 * Polar's memory notes on the server: secrets refused on every path, a name
 * saved twice updates rather than duplicates, project notes reach only that
 * project's chats, temporary chats and the switch keep the tools out, every
 * query names its owner and is bounded, and the routes validate, rate-limit
 * and answer another person's note as one that does not exist.
 */

import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SaveInput } from "@/lib/polar/memory";

const U1 = "u1";
const THREAD = "33333333-3333-4333-8333-333333333333";
const PROJECT = "44444444-4444-4444-8444-444444444444";
const OTHER_PROJECT = "55555555-5555-4555-8555-555555555555";

interface Row {
    id: string;
    userId: string;
    text: string;
    name: string;
    description: string;
    kind: string;
    body: string;
    projectId: string | null;
    scopeKey: string;
    pinned: boolean;
    source: string;
    useCount: number;
    lastUsedAt: Date | null;
    threadId: string | null;
    createdAt: Date;
    updatedAt: Date;
}

const state = {
    anonymous: false,
    viewingAs: null as string | null,
    limited: false,
    calls: [] as { model: string; op: string; args: unknown }[],
    rows: [] as Row[],
    projects: [] as { id: string; ownerId: string; name: string; updatedAt: Date }[],
    threads: [] as { id: string; userId: string; temporary: boolean; projectId: string | null }[],
    preference: null as null | { memory: boolean },
    seq: 0
};

function matches(row: Record<string, unknown>, where: Record<string, unknown> | undefined): boolean {
    if (!where) return true;
    return Object.entries(where).every(([key, wanted]) => {
        if (key === "OR") return (wanted as Record<string, unknown>[]).some((part) => matches(row, part));
        if (key === "NOT") return !matches(row, wanted as Record<string, unknown>);
        if (wanted && typeof wanted === "object" && "in" in (wanted as object)) {
            return ((wanted as { in: unknown[] }).in).includes(row[key]);
        }
        return row[key] === wanted;
    });
}

function pick<T extends Record<string, unknown>>(row: T, select?: Record<string, boolean>) {
    if (!select) return { ...row };
    return Object.fromEntries(Object.keys(select).map((key) => [key, row[key]]));
}

function newId(): string {
    state.seq += 1;
    return `00000000-0000-4000-8000-${String(state.seq).padStart(12, "0")}`;
}

function record(model: string, op: string, args: unknown) {
    state.calls.push({ model, op, args });
}

function apply(row: Row, data: Record<string, unknown>) {
    for (const [key, value] of Object.entries(data)) {
        if (value && typeof value === "object" && "increment" in (value as object)) {
            const counts = row as unknown as Record<string, number>;
            counts[key] = (counts[key] ?? 0) + (value as { increment: number }).increment;
        } else {
            (row as unknown as Record<string, unknown>)[key] = value;
        }
    }
    row.updatedAt = new Date();
}

function uniqueClash(candidate: Row): boolean {
    return state.rows.some(
        (row) =>
            row.id !== candidate.id &&
            row.userId === candidate.userId &&
            row.scopeKey === candidate.scopeKey &&
            row.name === candidate.name
    );
}

vi.mock("@/lib/api-session", () => ({
    apiUser: async () =>
        state.anonymous
            ? NextResponse.json({ error: "unauthorized" }, { status: 401 })
            : { id: U1, name: "Ana", viewingAs: state.viewingAs }
}));
vi.mock("@/lib/polar/access", async () =>
    (await import("./fixtures/open-polar-access")).openPolarAccess()
);
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async () => ({ ok: !state.limited })
}));
vi.mock("@polaris/db", () => {
    const polarMemory = {
        findMany: async (args: { where?: Record<string, unknown>; select?: Record<string, boolean>; take?: number }) => {
            record("polarMemory", "findMany", args);
            return state.rows
                .filter((row) => matches(row as unknown as Record<string, unknown>, args.where))
                .slice(0, args.take ?? Infinity)
                .map((row) => pick(row as unknown as Record<string, unknown>, args.select));
        },
        findFirst: async (args: { where?: Record<string, unknown>; select?: Record<string, boolean> }) => {
            record("polarMemory", "findFirst", args);
            const row = state.rows.find((entry) => matches(entry as unknown as Record<string, unknown>, args.where));
            return row ? pick(row as unknown as Record<string, unknown>, args.select) : null;
        },
        findUnique: async (args: {
            where: { userId_scopeKey_name: { userId: string; scopeKey: string; name: string } };
            select?: Record<string, boolean>;
        }) => {
            record("polarMemory", "findUnique", args);
            const key = args.where.userId_scopeKey_name;
            const row = state.rows.find(
                (entry) => entry.userId === key.userId && entry.scopeKey === key.scopeKey && entry.name === key.name
            );
            return row ? pick(row as unknown as Record<string, unknown>, args.select) : null;
        },
        count: async (args: { where?: Record<string, unknown> }) => {
            record("polarMemory", "count", args);
            return state.rows.filter((row) => matches(row as unknown as Record<string, unknown>, args.where)).length;
        },
        create: async (args: { data: Partial<Row>; select?: Record<string, boolean> }) => {
            record("polarMemory", "create", args);
            const row: Row = {
                id: newId(),
                text: "",
                name: "",
                description: "",
                kind: "user",
                body: "",
                projectId: null,
                scopeKey: "person",
                pinned: false,
                source: "chat",
                useCount: 0,
                lastUsedAt: null,
                threadId: null,
                createdAt: new Date(),
                updatedAt: new Date(),
                userId: "",
                ...args.data
            } as Row;
            if (uniqueClash(row)) throw Object.assign(new Error("unique"), { code: "P2002" });
            state.rows.push(row);
            return pick(row as unknown as Record<string, unknown>, args.select);
        },
        createMany: async (args: { data: Partial<Row>[] }) => {
            record("polarMemory", "createMany", args);
            for (const data of args.data) {
                state.rows.push({
                    id: newId(),
                    text: "",
                    body: "",
                    kind: "user",
                    projectId: null,
                    pinned: false,
                    source: "chat",
                    useCount: 0,
                    lastUsedAt: null,
                    threadId: null,
                    createdAt: new Date(),
                    updatedAt: new Date(),
                    ...data
                } as Row);
            }
            return { count: args.data.length };
        },
        update: async (args: { where: { id: string }; data: Record<string, unknown>; select?: Record<string, boolean> }) => {
            record("polarMemory", "update", args);
            const row = state.rows.find((entry) => entry.id === args.where.id)!;
            apply(row, args.data);
            return pick(row as unknown as Record<string, unknown>, args.select);
        },
        updateMany: async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
            record("polarMemory", "updateMany", args);
            const found = state.rows.filter((row) => matches(row as unknown as Record<string, unknown>, args.where));
            for (const row of found) {
                const next = { ...row };
                apply(next, args.data);
                if (uniqueClash(next)) throw Object.assign(new Error("unique"), { code: "P2002" });
                apply(row, args.data);
            }
            return { count: found.length };
        },
        deleteMany: async (args: { where: Record<string, unknown> }) => {
            record("polarMemory", "deleteMany", args);
            const before = state.rows.length;
            state.rows = state.rows.filter((row) => !matches(row as unknown as Record<string, unknown>, args.where));
            return { count: before - state.rows.length };
        }
    };
    return {
        prisma: {
            $transaction: async (list: Promise<unknown>[]) => Promise.all(list),
            polarPreference: {
                findUnique: async (args: unknown) => {
                    record("polarPreference", "findUnique", args);
                    return state.preference;
                },
                upsert: async (args: { update: Record<string, boolean> }) => {
                    record("polarPreference", "upsert", args);
                    return { memory: true, ...args.update };
                }
            },
            polarMemory,
            polarProject: {
                findMany: async (args: { where: Record<string, unknown>; take?: number }) => {
                    record("polarProject", "findMany", args);
                    return state.projects
                        .filter((row) => matches(row as unknown as Record<string, unknown>, args.where))
                        .slice(0, args.take ?? Infinity)
                        .map(({ id, name }) => ({ id, name }));
                },
                findFirst: async (args: { where: Record<string, unknown> }) => {
                    record("polarProject", "findFirst", args);
                    const row = state.projects.find((entry) => matches(entry as unknown as Record<string, unknown>, args.where));
                    return row ? { name: row.name } : null;
                },
                count: async (args: { where: Record<string, unknown> }) => {
                    record("polarProject", "count", args);
                    return state.projects.filter((row) => matches(row as unknown as Record<string, unknown>, args.where)).length;
                }
            },
            polarThread: {
                findFirst: async (args: { where: Record<string, unknown> }) => {
                    record("polarThread", "findFirst", args);
                    const row = state.threads.find((entry) => matches(entry as unknown as Record<string, unknown>, args.where));
                    return row ? { temporary: row.temporary, projectId: row.projectId } : null;
                }
            }
        }
    };
});

const memory = await import("@/lib/polar/memory");
const collection = await import("@/app/api/polar/memories/route");
const single = await import("@/app/api/polar/memories/[id]/route");
const exportRoute = await import("@/app/api/polar/memories/export/route");
const importRoute = await import("@/app/api/polar/memories/import/route");
const preferences = await import("@/app/api/polar/preferences/route");

const json = (url: string, method: string, body: unknown) =>
    new Request(url, { method, body: JSON.stringify(body) });

async function seed(input: SaveInput, userId = U1) {
    const saved = await memory.savePolarMemory(userId, input, { source: "manual", onConflict: "refuse" });
    if (!saved.ok) throw new Error(saved.refusal);
    return saved.memory;
}

type ToolResult = { ok: boolean; text: string; name?: string };
async function run(name: string, input: unknown, thread = THREAD): Promise<ToolResult> {
    const tools = memory.polarMemoryTools(U1, thread);
    return (await tools[name]!.execute!(input as never, { toolCallId: "t", messages: [] } as never)) as ToolResult;
}

beforeEach(() => {
    state.anonymous = false;
    state.viewingAs = null;
    state.limited = false;
    state.calls = [];
    state.rows = [];
    state.preference = null;
    state.projects = [
        { id: PROJECT, ownerId: U1, name: "Site", updatedAt: new Date() },
        { id: OTHER_PROJECT, ownerId: "u2", name: "Theirs", updatedAt: new Date() }
    ];
    state.threads = [{ id: THREAD, userId: U1, temporary: false, projectId: null }];
});

describe("saving", () => {
    it("updates a note saved again under the same name instead of duplicating it", async () => {
        const first = await memory.savePolarMemory(
            U1,
            { name: "units", description: "Prefers metric" },
            { source: "chat", onConflict: "update" }
        );
        const second = await memory.savePolarMemory(
            U1,
            { name: "Units", description: "Prefers imperial now", body: "Why: moved to the US", kind: "feedback" },
            { source: "chat", onConflict: "update" }
        );
        expect(first).toMatchObject({ ok: true, created: true });
        expect(second).toMatchObject({ ok: true, created: false, memory: { name: "units", kind: "feedback" } });
        expect(state.rows).toHaveLength(1);
        expect(state.rows[0]).toMatchObject({ description: "Prefers imperial now", text: "Prefers imperial now" });
    });

    it("refuses a name already taken when added by hand", async () => {
        await seed({ name: "units", description: "metric" });
        expect(
            await memory.savePolarMemory(U1, { name: "units", description: "x" }, { source: "manual", onConflict: "refuse" })
        ).toEqual({ ok: false, refusal: "name_taken", field: "name" });
    });

    it("keeps the same name apart per scope and per person", async () => {
        await seed({ name: "units", description: "metric" });
        await seed({ name: "units", description: "for the site", projectId: PROJECT });
        await seed({ name: "units", description: "someone else's" }, "u2");
        expect(state.rows).toHaveLength(3);
        expect(state.rows.map((row) => row.scopeKey)).toEqual(["person", PROJECT, "person"]);
    });

    it("refuses a project that is not the person's", async () => {
        expect(
            await memory.savePolarMemory(
                U1,
                { description: "x", projectId: OTHER_PROJECT },
                { source: "manual", onConflict: "refuse" }
            )
        ).toEqual({ ok: false, refusal: "no_project" });
        expect(state.rows).toHaveLength(0);
    });

    it.each([
        ["name", { name: "github_pat_abcdefghijklmnopqrstuvwxyz", description: "x" }],
        ["description", { description: "my password is hunter2" }],
        ["body", { description: "deploy", body: "token: a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8" }]
    ] as const)("refuses a secret in the %s without writing", async (field, input) => {
        expect(await memory.savePolarMemory(U1, input, { source: "manual", onConflict: "refuse" })).toMatchObject({
            ok: false,
            refusal: "secret",
            field
        });
        expect(state.calls.some((call) => call.op === "create")).toBe(false);
    });

    it("refuses past the most notes", async () => {
        const { MEMORY_NOTES_MOST } = await import("@/lib/polar/memory-notes");
        state.rows = Array.from({ length: MEMORY_NOTES_MOST }, (_, index) => ({
            ...state.rows[0],
            id: `id-${index}`,
            userId: U1,
            name: `n-${index}`,
            scopeKey: "person"
        })) as Row[];
        expect(await memory.savePolarMemory(U1, { description: "one more" }, { source: "manual", onConflict: "refuse" })).toEqual({
            ok: false,
            refusal: "full"
        });
    });

    it("updates a note's fields, scope and pin, refusing a taken name and a secret", async () => {
        const a = await seed({ name: "a", description: "first" });
        await seed({ name: "b", description: "second" });
        expect(await memory.updatePolarMemory(U1, a.id, { name: "b" })).toEqual({
            ok: false,
            refusal: "name_taken",
            field: "name"
        });
        expect(await memory.updatePolarMemory(U1, a.id, { body: "passwd: x1" })).toMatchObject({
            refusal: "secret",
            field: "body"
        });
        const moved = await memory.updatePolarMemory(U1, a.id, { projectId: PROJECT, pinned: true, name: "b" });
        expect(moved).toMatchObject({ ok: true, memory: { name: "b", scope: "project", projectId: PROJECT, pinned: true } });
        expect(await memory.updatePolarMemory(U1, a.id, { projectId: OTHER_PROJECT })).toEqual({
            ok: false,
            refusal: "no_project"
        });
        expect(await memory.updatePolarMemory("u2", a.id, { description: "mine now" })).toBeNull();
    });
});

describe("the prompt's index", () => {
    it("carries descriptions, never bodies, and only this chat's scope", async () => {
        await seed({ name: "units", description: "Prefers metric units", body: "Why: SECRET-BODY-TEXT" });
        await seed({ name: "site-stack", description: "The site runs on Next", projectId: PROJECT });
        const outside = await memory.polarMemoryPrompt(U1, { projectId: null, query: "units" });
        expect(outside).toContain("units (user): Prefers metric units");
        expect(outside).not.toContain("site-stack");
        expect(outside).not.toContain("SECRET-BODY-TEXT");
        const inside = await memory.polarMemoryPrompt(U1, { projectId: PROJECT, query: "stack" });
        expect(inside).toContain("site-stack (user, project Site)");
        expect(inside).toContain("units");
        const read = state.calls.filter((call) => call.model === "polarMemory" && call.op === "findMany");
        for (const call of read) {
            const args = call.args as { select: Record<string, boolean>; take: number };
            expect(args.select.body).toBeUndefined();
            expect(args.take).toBeGreaterThan(0);
        }
    });

    it("is empty with no notes", async () => {
        expect(await memory.polarMemoryPrompt(U1)).toBe("");
    });

    it("never shows another person's project notes, even asked by its id", async () => {
        state.rows.push({
            ...(await seed({ name: "x", description: "mine" })),
            userId: "u2",
            projectId: OTHER_PROJECT,
            scopeKey: OTHER_PROJECT,
            id: "theirs",
            name: "their-note",
            description: "their note",
            text: "",
            body: "",
            threadId: null,
            createdAt: new Date(),
            updatedAt: new Date(),
            lastUsedAt: null
        } as unknown as Row);
        expect(await memory.polarMemoryPrompt(U1, { projectId: OTHER_PROJECT })).not.toContain("their-note");
    });
});

describe("tools", () => {
    it("asks for approval before a save or a change, never before a recall or a forget", () => {
        expect(memory.MEMORY_APPROVAL).toEqual({
            polar_remember: "user-approval",
            polar_update_memory: "user-approval"
        });
        expect(Object.keys(memory.polarMemoryTools(U1, THREAD)).sort()).toEqual([...memory.MEMORY_TOOL_NAMES].sort());
    });

    it("remember saves a note, updates it by name, and still reads the older sentence", async () => {
        expect(await run("polar_remember", { name: "units", kind: "user", description: "metric" })).toMatchObject({
            ok: true,
            name: "units"
        });
        expect(await run("polar_remember", { name: "units", description: "imperial" })).toMatchObject({
            ok: true,
            text: expect.stringContaining("Updated")
        });
        expect(await run("polar_remember", { text: "likes tea" })).toMatchObject({ ok: true, name: "likes-tea" });
        expect(state.rows.map((row) => [row.name, row.description, row.source, row.threadId])).toEqual([
            ["units", "imperial", "chat", THREAD],
            ["likes-tea", "likes tea", "chat", THREAD]
        ]);
    });

    it("remember refuses a secret, a project scope outside a project, and while off or temporary", async () => {
        expect(await run("polar_remember", { description: "password: abc" })).toMatchObject({ ok: false });
        expect(await run("polar_remember", { description: "x", scope: "project" })).toMatchObject({
            ok: false,
            text: expect.stringContaining("not in a project")
        });
        state.preference = { memory: false };
        expect(await run("polar_remember", { description: "likes tea" })).toEqual({
            ok: false,
            text: "Memory is off for this chat."
        });
        state.preference = null;
        state.threads[0]!.temporary = true;
        expect(await run("polar_remember", { description: "likes tea" })).toMatchObject({ ok: false });
        expect(await run("polar_recall", { query: "tea" })).toMatchObject({ ok: false });
        state.threads[0]!.temporary = false;
        expect(await run("polar_remember", { description: "likes tea" }, "not-my-thread")).toMatchObject({ ok: false });
        expect(state.rows).toHaveLength(0);
    });

    it("remember with scope project keeps the note to the chat's project", async () => {
        state.threads[0]!.projectId = PROJECT;
        expect(await run("polar_remember", { name: "stack", description: "Next", scope: "project" })).toMatchObject({ ok: true });
        expect(state.rows[0]).toMatchObject({ projectId: PROJECT, scopeKey: PROJECT });
    });

    it("recall reads a note by name or query, fenced, marking it used", async () => {
        await seed({ name: "units", description: "Prefers metric", body: "How to apply: km and kg" });
        await seed({ name: "site", description: "Site notes", projectId: PROJECT });
        const byName = await run("polar_recall", { name: "units" });
        expect(byName.text).toContain('<memory_note name="units"');
        expect(byName.text).toContain("km and kg");
        const byQuery = await run("polar_recall", { query: "metric" });
        expect(byQuery.text).toContain("units");
        expect(byQuery.text).not.toContain("site");
        expect(await run("polar_recall", { name: "site" })).toMatchObject({ ok: false });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(state.rows.find((row) => row.name === "units")!.useCount).toBe(2);
        const marks = state.calls.filter((call) => call.op === "updateMany");
        for (const mark of marks) expect((mark.args as { where: { userId: string } }).where.userId).toBe(U1);
    });

    it("update changes a note found by name, and forget deletes one by name", async () => {
        await seed({ name: "units", description: "metric" });
        expect(await run("polar_update_memory", { name: "units", description: "imperial", newName: "unit-system" })).toMatchObject({
            ok: true,
            name: "unit-system"
        });
        expect(await run("polar_update_memory", { name: "nope", description: "x" })).toMatchObject({ ok: false });
        expect(await run("polar_forget", { name: "unit-system" })).toEqual({ ok: true, text: "Forgotten." });
        expect(await run("polar_forget", { id: "not-a-uuid" })).toMatchObject({ ok: false });
        expect(state.rows).toHaveLength(0);
    });
});

describe("owner scope", () => {
    it("names the owner in every query", async () => {
        const note = await seed({ name: "a", description: "x" });
        await memory.listPolarMemories(U1);
        await memory.updatePolarMemory(U1, note.id, { description: "y" });
        await memory.polarMemoryPrompt(U1, { projectId: PROJECT });
        await memory.exportPolarMemories(U1);
        await run("polar_recall", { query: "y" });
        await memory.deletePolarMemory(U1, note.id);
        await memory.clearPolarMemories(U1);
        for (const call of state.calls) {
            const text = JSON.stringify(call.args);
            expect(text.includes('"userId":"u1"') || text.includes('"ownerId":"u1"'), `${call.model}.${call.op}`).toBe(true);
        }
    });

    it("bounds every list it reads", async () => {
        await memory.listPolarMemories(U1);
        await memory.memoryProjects(U1);
        await memory.polarMemoryPrompt(U1);
        for (const call of state.calls.filter((entry) => entry.op === "findMany")) {
            expect((call.args as { take?: number }).take).toBeGreaterThan(0);
        }
    });
});

describe("export and import", () => {
    it("exports every note and reads it back merged by name, with no write per note before the batch", async () => {
        await seed({ name: "units", description: "metric", pinned: true });
        await seed({ name: "stack", description: "Next", projectId: PROJECT });
        const file = await memory.exportPolarMemories(U1);
        expect(file).toMatchObject({ format: "polaris.polar-memory", version: 1 });
        expect(file.notes.map((entry) => [entry.name, entry.scope, entry.project?.name ?? null])).toEqual([
            ["units", "person", null],
            ["stack", "project", "Site"]
        ]);
        state.rows = state.rows.filter((row) => row.name === "units");
        state.calls = [];
        const { parseMemoryImport } = await import("@/lib/polar/memory-notes");
        const parsed = parseMemoryImport(
            JSON.stringify({
                ...file,
                notes: [
                    ...file.notes,
                    { name: "elsewhere", description: "x", scope: "project", project: { id: OTHER_PROJECT, name: "Theirs" } }
                ]
            })
        );
        if (!("candidates" in parsed)) throw new Error("parse");
        const summary = await memory.importPolarMemories(U1, parsed.candidates, parsed.refused);
        expect(summary).toEqual({ created: 1, updated: 1, skipped: 1, refused: 0 });
        expect(state.rows.map((row) => [row.name, row.projectId, row.source])).toEqual([
            ["units", null, "manual"],
            ["stack", PROJECT, "import"]
        ]);
        expect(state.calls.filter((call) => call.op === "create")).toHaveLength(0);
        expect(state.calls.filter((call) => call.op === "createMany")).toHaveLength(1);
    });
});

describe("routes", () => {
    it("lists with the switch and the projects", async () => {
        state.preference = { memory: false };
        const response = await collection.GET();
        expect(await response.json()).toEqual({ enabled: false, memories: [], projects: [{ id: PROJECT, name: "Site" }] });
    });

    it("refuses an anonymous caller everywhere", async () => {
        state.anonymous = true;
        expect((await collection.GET()).status).toBe(401);
        expect((await collection.POST(json("http://x", "POST", { description: "x" }))).status).toBe(401);
        expect((await exportRoute.GET()).status).toBe(401);
        expect((await importRoute.POST(new Request("http://x", { method: "POST", body: "[]" }))).status).toBe(401);
    });

    it("refuses writes while viewing as someone else", async () => {
        state.viewingAs = "admin";
        expect((await collection.POST(json("http://x", "POST", { description: "x" }))).status).toBe(403);
        expect((await collection.DELETE()).status).toBe(403);
        expect((await importRoute.POST(new Request("http://x", { method: "POST", body: "[]" }))).status).toBe(403);
    });

    it("adds a note, refuses a secret, a taken name and unknown fields", async () => {
        const ok = await collection.POST(json("http://x", "POST", { description: " likes  tea ", kind: "user" }));
        expect(ok.status).toBe(200);
        expect((await ok.json()).memory).toMatchObject({ name: "likes-tea", description: "likes tea", source: "manual" });
        const secret = await collection.POST(json("http://x", "POST", { description: "x", body: "my pin is 1234" }));
        expect(secret.status).toBe(400);
        expect(await secret.json()).toEqual({ error: "secret", field: "body" });
        const taken = await collection.POST(json("http://x", "POST", { name: "likes-tea", description: "again" }));
        expect(taken.status).toBe(409);
        expect((await collection.POST(json("http://x", "POST", { description: "x", extra: 1 }))).status).toBe(400);
        expect((await collection.POST(json("http://x", "POST", { description: "x", kind: "nonsense" }))).status).toBe(400);
        expect(
            (await collection.POST(json("http://x", "POST", { description: "x", body: "y".repeat(9000) }))).status
        ).toBe(400);
    });

    it("rate-limits every write", async () => {
        state.limited = true;
        expect((await collection.POST(json("http://x", "POST", { description: "x" }))).status).toBe(429);
        expect((await collection.DELETE()).status).toBe(429);
        const params = { params: Promise.resolve({ id: THREAD }) };
        expect((await single.PATCH(json("http://x", "PATCH", { pinned: true }), params)).status).toBe(429);
        expect((await single.DELETE(new Request("http://x"), params)).status).toBe(429);
        expect((await importRoute.POST(new Request("http://x", { method: "POST", body: "[]" }))).status).toBe(429);
        expect((await exportRoute.GET()).status).toBe(429);
    });

    it("answers 404 for a note that is not the caller's", async () => {
        const theirs = await seed({ name: "theirs", description: "x" }, "u2");
        const params = { params: Promise.resolve({ id: theirs.id }) };
        expect((await single.PATCH(json("http://x", "PATCH", { description: "mine" }), params)).status).toBe(404);
        expect((await single.DELETE(new Request("http://x"), params)).status).toBe(404);
        expect(state.rows[0]!.description).toBe("x");
        const invalid = await single.DELETE(new Request("http://x"), { params: Promise.resolve({ id: "nope" }) });
        expect(invalid.status).toBe(404);
    });

    it("pins, edits and deletes the caller's own note", async () => {
        const mine = await seed({ name: "mine", description: "x" });
        const params = { params: Promise.resolve({ id: mine.id }) };
        const pinned = await single.PATCH(json("http://x", "PATCH", { pinned: true }), params);
        expect((await pinned.json()).memory).toMatchObject({ pinned: true });
        expect((await single.PATCH(json("http://x", "PATCH", {}), params)).status).toBe(400);
        expect((await single.PATCH(json("http://x", "PATCH", { description: "api key: sk-proj-abcdefghijklmnopqrstuvwx" }), params)).status).toBe(400);
        expect((await single.DELETE(new Request("http://x"), params)).status).toBe(200);
        expect(state.rows).toHaveLength(0);
    });

    it("exports as a download and imports with every refusal named", async () => {
        await seed({ name: "units", description: "metric" });
        const { newDownloadTicket } = await import("@/lib/download-ticket");
        const ticket = newDownloadTicket();
        const download = await exportRoute.GET(new Request(`http://x/api/polar/memories/export?dl=${ticket}`));
        expect(download.headers.get("content-disposition")).toMatch(/attachment; filename="polar-memory-/);
        // The page is told the download has begun.
        expect(download.headers.get("set-cookie")).toContain(ticket);
        const file = await download.text();
        const post = (body: string) => importRoute.POST(new Request("http://x", { method: "POST", body }));
        expect(await (await post(file)).json()).toEqual({ created: 0, updated: 1, skipped: 0, refused: 0 });
        expect(await (await post("{nope")).json()).toEqual({ error: "json" });
        expect(await (await post(JSON.stringify({ format: "polaris.polar-memory", version: 1, notes: [] }))).json()).toEqual({
            error: "empty"
        });
        const secret = await post(JSON.stringify([{ name: "k", description: "token: abcdefghijklmnop" }]));
        expect(await secret.json()).toEqual({ created: 0, updated: 0, skipped: 0, refused: 1 });
        const { MEMORY_IMPORT_MAX_BYTES } = await import("@/lib/polar/memory-notes");
        const large = await post(" ".repeat(MEMORY_IMPORT_MAX_BYTES + 1));
        expect(large.status).toBe(413);
    });

    it("turns memory off", async () => {
        const response = await preferences.PATCH(json("http://x", "PATCH", { memory: false }));
        expect(await response.json()).toMatchObject({ memory: false, showTokens: true });
        expect(state.calls.find((call) => call.op === "upsert")?.args).toMatchObject({ where: { userId: U1 } });
        expect((await preferences.PATCH(json("http://x", "PATCH", { memory: "no" }))).status).toBe(400);
    });
});
