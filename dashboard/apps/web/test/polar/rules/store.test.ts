/**
 * Which rules a call loads: only the lists its caller is held to, kept until
 * one of them changes, and a rule that cannot be read stops nobody else.
 */

import { rule } from "./fixtures";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    id: string;
    level: string;
    ownerId: string;
    definition: unknown;
}

const state = vi.hoisted(() => ({
    rows: [] as unknown[],
    revisions: new Map<string, number>(),
    loads: [] as unknown[],
    down: false
}));

vi.unmock("@/lib/polar/rules/store");
vi.mock("@polaris/db", () => ({
    prisma: {
        organizationMember: {
            findMany: async ({ where }: { where: { userId: string } }) =>
                where.userId === "member" ? [{ orgId: "org" }] : []
        },
        organization: { findMany: async () => [] },
        teamMember: { findMany: async () => [] }
    }
}));
vi.mock("@/lib/polar/rules/matches", () => ({ noteMatches: () => undefined }));
vi.mock("@/lib/polar/rules/db", () => {
    const rows = () => state.rows as Row[];
    const db = {
        polarRuleRevision: {
            findMany: async ({ where }: { where: { scope: { in: string[] } } }) => {
                if (state.down) throw new Error("away");
                return [...state.revisions]
                    .filter(([scope]) => where.scope.in.includes(scope))
                    .map(([scope, revision]) => ({ scope, revision }));
            },
            upsert: async ({ where }: { where: { scope: string } }) =>
                state.revisions.set(where.scope, (state.revisions.get(where.scope) ?? 0) + 1)
        },
        polarRule: {
            findMany: async ({ where }: { where: { OR: Array<{ level: string; ownerId: string }> } }) => {
                state.loads.push(where.OR.map((scope) => `${scope.level}:${scope.ownerId}`));
                return rows().filter((row) =>
                    where.OR.some((scope) => scope.level === row.level && scope.ownerId === row.ownerId)
                );
            },
            findFirst: async ({ where }: { where: { id: string } }) => rows().find((row) => row.id === where.id) ?? null,
            update: async ({ where, data }: { where: { id: string }; data: object }) =>
                Object.assign(rows().find((row) => row.id === where.id)!, data)
        },
        polarRuleVersion: { create: async () => undefined },
        polarRuleGrant: { findMany: async () => [] },
        $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(db)
    };
    return { rulesDb: () => db };
});

const store = await import("@/lib/polar/rules/store");
const { guardTexts } = await import("@/lib/polar/rules/guard");

const row = (level: "instance" | "org" | "user", ownerId: string, definition?: unknown): Row => {
    const made = rule({ action: "log" }, { level, ownerId, id: `${level}-${ownerId}` });
    return { ...made, deletedAt: null, ...(definition === undefined ? {} : { definition }) } as Row;
};
const active = async (userId: string) =>
    (await store.activeRules(await store.subjectOfCall(userId, null, null))).map((each) => each.id).sort();
const send = (userId: string, provider = "p") =>
    guardTexts({ userId, provider, model: "m", surface: "test" }, ["hello"]);

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    store.forgetRules();
    state.rows = [row("instance", ""), row("org", "org"), row("org", "other"), row("user", "member"), row("user", "someone")];
    state.revisions = new Map();
    state.loads = [];
    state.down = false;
});

describe("the rules a call loads", () => {
    it("are the whole Polaris's, its caller's organizations' and its caller's own", async () => {
        expect(await active("member")).toEqual(["instance-", "org-org", "user-member"]);
        expect(state.loads).toEqual([["instance:", "org:org", "user:member"]]);
    });

    it("are kept between calls, and only a changed list is read again", async () => {
        await active("member");
        await active("member");
        expect(state.loads).toHaveLength(1);
        await active("someone");
        expect(state.loads[1]).toEqual(["user:someone"]);
        await store.removeRule({ level: "org", ownerId: "org" }, "org-org", { id: "admin" });
        await active("member");
        expect(state.loads[2]).toEqual(["org:org"]);
    });

    it("are read again when another process changed them", async () => {
        await active("member");
        state.revisions.set("user:member", 1);
        await active("member");
        expect(state.loads[1]).toEqual(["user:member"]);
    });
});

describe("a rule that cannot be read", () => {
    it("stops the people it applies to and nobody else", async () => {
        state.rows = [row("user", "member", { broken: true })];
        await expect(send("member")).rejects.toMatchObject({ code: "rules_unavailable" });
        await expect(send("someone")).resolves.toEqual(["hello"]);
    });

    it("stops an organization's people without stopping everybody", async () => {
        state.rows = [row("org", "org", null)];
        await expect(send("member")).rejects.toMatchObject({ code: "rules_unavailable" });
        await expect(send("someone")).resolves.toEqual(["hello"]);
    });

    it("keeps to the people and providers it still names", async () => {
        const who = { teams: [], users: ["member"], apiKeys: [], agents: [] };
        state.rows = [row("instance", "", { who, providers: ["p"], phases: "not a list" })];
        await expect(send("member")).rejects.toMatchObject({ code: "rules_unavailable" });
        await expect(send("member", "another")).resolves.toEqual(["hello"]);
        await expect(send("someone")).resolves.toEqual(["hello"]);
    });

    it("covers everybody when who it is for cannot be read", async () => {
        state.rows = [row("instance", "", { who: "nobody knows" })];
        await expect(send("someone")).rejects.toMatchObject({ code: "rules_unavailable" });
    });

    it("sends nothing while the rules themselves cannot be reached", async () => {
        state.down = true;
        await expect(send("someone")).rejects.toMatchObject({ code: "rules_unavailable" });
    });
});
