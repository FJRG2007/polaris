import { describe, expect, it, vi } from "vitest";

interface Row {
    tag: string;
    principalType: string;
    principalId: string;
}
const state = vi.hoisted(() => ({ rows: [] as Row[], admin: false }));

vi.mock("@polaris/db", () => ({
    prisma: {
        polarModelAccess: {
            // One row per model, or the rows that name this person.
            findMany: async (args: { distinct?: string[] }) =>
                args.distinct
                    ? state.rows.filter((one, at, all) => all.findIndex((two) => two.tag === one.tag) === at)
                    : state.rows.filter(
                          (one) => one.principalType === "everyone" || ["me", "team-1"].includes(one.principalId)
                      )
        },
        user: { findUnique: async () => ({ isAdmin: state.admin }) }
    }
}));
vi.mock("@/lib/access/grants", () => ({
    principalsOf: async (userId: string) => ({ userId, teamIds: ["team-1"], roleIds: [] })
}));
vi.mock("@/lib/polar/local-models/runtime", () => ({
    pickerEntries: async () => [
        { engine: { id: "e1" }, tags: ["open:1", "closed:1"], info: {} }
    ]
}));

const access = await import("@/lib/polar/server-models/model-access");

const row = (principalType: string, principalId: string, tag = "closed:1") => ({
    engineId: "e1",
    tag,
    principalType,
    principalId
});
const reader = (servers: boolean, use = true) => ({
    isAdmin: false,
    use,
    servers,
    principals: { userId: "me", teamIds: ["team-1"], roleIds: ["role-1"] }
});

describe("who may use a server model", () => {
    it("is unchanged for a model nobody set: whoever may use server models", () => {
        expect(access.mayUseModel([], reader(true))).toBe(true);
        expect(access.mayUseModel([], reader(false))).toBe(false);
    });

    it("narrows to the chosen people, teams and roles, or opens to everyone on Polar", () => {
        expect(access.mayUseModel([row("user", "someone")], reader(true))).toBe(false);
        expect(access.mayUseModel([row("user", "me")], reader(false))).toBe(true);
        expect(access.mayUseModel([row("team", "team-1")], reader(false))).toBe(true);
        expect(access.mayUseModel([row("role", "role-1")], reader(false))).toBe(true);
        expect(access.mayUseModel([row("everyone", access.EVERYONE_ID)], reader(false))).toBe(true);
        expect(access.mayUseModel([row("everyone", access.EVERYONE_ID)], reader(false, false))).toBe(
            false
        );
        expect(access.mayUseModel([row("user", "someone")], { ...reader(false), isAdmin: true })).toBe(
            true
        );
    });

    it("leaves a model out of the list the person is offered", async () => {
        state.rows = [row("user", "someone")];
        const entries = await access.serverEntriesFor("me", { use: true, servers: true });
        expect(entries[0]!.tags).toEqual(["open:1"]);
        await expect(access.serverEntriesFor("me", { use: false, servers: false })).resolves.toEqual(
            []
        );
    });

    it("finds the person among everyone a model is shared with, at the call too", async () => {
        state.rows = [row("user", "someone"), row("team", "team-1"), row("user", "someone", "other:1")];
        const allowed = await access.modelGate("me", { use: true, servers: false });
        expect(allowed("e1", "closed:1")).toBe(true);
        expect(allowed("e1", "other:1")).toBe(false);
        expect(allowed("e1", "open:1")).toBe(false);
    });

    it("refuses an audience with nobody in it", () => {
        expect(
            access.modelAudienceSchema.safeParse({ audience: "chosen", principals: [] }).success
        ).toBe(false);
    });
});
