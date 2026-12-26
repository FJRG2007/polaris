/**
 * What an organization role may do with its automations: seeing comes with
 * membership, then run, edit and manage, and a role that could work on them
 * before keeps all three.
 */

import { describe, expect, it, vi } from "vitest";

const held = vi.hoisted(() => ({ permissions: [] as string[] }));

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/session", () => ({ sessionCan: async () => true }));
vi.mock("@/lib/orgs/org-service", () => ({
    resolveOrgAccess: async () => ({ permissions: held.permissions }),
    orgCan: (access: { permissions: string[] }, permission: string) =>
        access.permissions.includes(permission)
}));

const { mayEditShelf, mayReadShelf } = await import("@/lib/automations/runner");

const actor = { id: "u1", isAdmin: false };
const shelf = { orgId: "o1", userId: null };

async function may(permissions: string[]) {
    held.permissions = permissions;
    return {
        view: await mayReadShelf(actor, shelf),
        run: await mayEditShelf(actor, shelf, "run"),
        edit: await mayEditShelf(actor, shelf),
        manage: await mayEditShelf(actor, shelf, "manage")
    };
}

describe("organization roles on automations", () => {
    it.each([
        [["org.read"], [true, false, false, false]],
        [["org.read", "automations.run"], [true, true, false, false]],
        [["org.read", "automations.edit"], [true, true, true, false]],
        [["org.read", "automations.manage"], [true, true, true, true]],
        [["org.read", "spaces.manage"], [true, true, true, true]]
    ])("%j", async (permissions, [view, run, edit, manage]) => {
        expect(await may(permissions)).toEqual({ view, run, edit, manage });
    });
});
