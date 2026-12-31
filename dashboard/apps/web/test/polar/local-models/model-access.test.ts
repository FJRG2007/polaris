import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rows: [] as unknown[], admin: false }));

vi.mock("@polaris/db", () => ({
    prisma: {
        polarModelAccess: { findMany: async () => state.rows },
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

    it("refuses an audience with nobody in it", () => {
        expect(
            access.modelAudienceSchema.safeParse({ audience: "chosen", principals: [] }).success
        ).toBe(false);
    });
});
