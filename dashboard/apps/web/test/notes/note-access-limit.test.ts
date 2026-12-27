/**
 * A limit on Notes: it replaces every other way into a notebook, holds lent
 * notes to the listed notebooks, and leaves the private shelf alone.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    limit: null as Map<string, Set<string>> | null,
    note: null as { id: string; userId: string; spaceId: string | null; folderId: null } | null
}));

vi.mock("@polaris/auth", () => ({
    scopeFor: async () => state.limit,
    grantedCapability: async () => "edit"
}));
vi.mock("@/lib/access/grants", () => ({
    grantedCapability: async () => "edit",
    grantedSubjects: async () => new Map([["lent", "edit"]])
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        // The reader made every notebook here, which a limit must still cap.
        noteSpace: {
            findUnique: async () => ({
                ownerId: "u1",
                visibility: "internal",
                orgId: null,
                members: [],
                teamGrants: [],
                org: null
            }),
            findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
                where.id.in.map((id) => ({ id }))
        },
        note: { findUnique: async () => state.note },
        noteFolder: { findUnique: async () => null }
    }
}));
vi.mock("@/lib/workspace-scope", () => ({ scopeOrgIdFor: async () => null }));
vi.mock("@/lib/orgs/org-service", () => ({
    administeredOrgIds: async () => [],
    memberOrgIds: async () => []
}));

const access = await import("../../src/lib/notes/access");
const me = { id: "u1", isAdmin: false };

function limit(...features: string[]) {
    state.limit = new Map([["listed", new Set(["view", ...features])]]);
}

beforeEach(() => {
    state.limit = null;
    state.note = null;
});

describe("a limited account", () => {
    it("reaches the listed notebooks only, even ones it made", async () => {
        limit();
        await expect(access.resolveSpaceRole(me, "other")).resolves.toBeNull();
        await expect(access.visibleSpaceIds(me)).resolves.toEqual(["listed"]);
    });

    it.each([
        [[], "guest"],
        [["edit"], "member"],
        [["export", "edit", "manage"], "owner"]
    ])("holds what its features say (%j)", async (features, role) => {
        limit(...features);
        await expect(access.resolveSpaceRole(me, "listed")).resolves.toBe(role);
    });

    it("may not write, export or hand out with view alone", async () => {
        limit();
        await expect(access.requireSpace(me, "listed", "member")).rejects.toThrow();
        await expect(access.requireFeature(me, "listed", "export")).rejects.toThrow();
        await expect(access.requireFeature(me, "listed", "manage")).rejects.toThrow();
    });

    it("keeps a lent note to a listed notebook and to its features", async () => {
        state.note = { id: "lent", userId: "u2", spaceId: "other", folderId: null };
        limit("edit");
        await expect(access.sharedNote(me, "lent")).resolves.toBeNull();
        state.note = { ...state.note, spaceId: "listed" };
        await expect(access.sharedNote(me, "lent")).resolves.toBe("edit");
        limit();
        await expect(access.sharedNote(me, "lent")).resolves.toBe("view");
    });

    it("keeps its own private notes", async () => {
        state.limit = new Map();
        state.note = { id: "n1", userId: "u1", spaceId: null, folderId: null };
        await expect(access.requireNote(me, "n1", "member")).resolves.toMatchObject({
            noteId: "n1"
        });
        await expect(access.requireFeature(me, null, "export")).resolves.toBeUndefined();
    });
});

describe("nobody limited", () => {
    it("keeps what they had, administrators included", async () => {
        await expect(access.resolveSpaceRole(me, "other")).resolves.toBe("owner");
        limit();
        await expect(access.resolveSpaceRole({ id: "root", isAdmin: true }, "other")).resolves.toBe(
            "owner"
        );
    });
});
