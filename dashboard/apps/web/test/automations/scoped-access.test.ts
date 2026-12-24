/**
 * An account that holds `automations.use` for the automations an app made for
 * it, and for nothing else: the grant that is written, what it opens, what it
 * leaves shut, and the run that still acts as its owner.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const OWNER = "33333333-3333-4333-8333-333333333333";
const MINE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const state = vi.hoisted(() => ({
    global: false,
    grants: [] as { kind: string; resourceId: string; effect: string; actions: string[] }[],
    written: [] as Record<string, unknown>[],
    cleared: [] as unknown[]
}));

vi.mock("@polaris/auth", () => ({
    can: async () => state.global,
    canAny: async () => state.global || state.grants.length > 0,
    canOn: async (_user: string, permission: string, ref: { kind: string; id: string }) =>
        state.grants.some(
            (grant) =>
                grant.kind === ref.kind &&
                grant.resourceId === ref.id &&
                grant.effect === "allow" &&
                grant.actions.includes(permission)
        ),
    grantsForUser: async () => state.grants,
    setResourceGrant: async (input: Record<string, unknown>) => {
        state.written.push(input);
        const ref = input.ref as { kind: string; id: string };
        state.grants = state.grants.filter(
            (grant) => !(grant.kind === ref.kind && grant.resourceId === ref.id)
        );
        state.grants.push({
            kind: ref.kind,
            resourceId: ref.id,
            effect: "allow",
            actions: input.actions as string[]
        });
    },
    clearResourceGrants: async (ref: unknown) => state.cleared.push(ref)
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        user: {
            findFirst: async () => ({ id: OWNER, email: "owner@example.test", name: "Owner", isAdmin: false })
        }
    }
}));
vi.mock("@/lib/session", () => ({ sessionCan: async () => state.global }));
vi.mock("@/lib/orgs/org-service", () => ({
    resolveOrgAccess: async () => null,
    orgCan: () => false
}));

const access = await import("@/lib/automations/access");
const runner = await import("@/lib/automations/runner");

const scoped = { id: OWNER, isAdmin: false, scoped: true };
const plain = { id: OWNER, isAdmin: false };

beforeEach(() => {
    state.global = false;
    state.grants = [];
    state.written = [];
    state.cleared = [];
});

describe("the grant written for the owner of an app's automation", () => {
    it("is scoped to that automation and carries automations.use", async () => {
        expect(await access.ensureOwnerAccess(MINE, OWNER)).toBe(true);
        expect(state.written).toHaveLength(1);
        expect(state.written[0]).toMatchObject({
            principalType: "user",
            principalId: OWNER,
            ref: { kind: "automation", id: MINE },
            actions: ["automations.use"]
        });
    });

    it("is not written for an owner who already holds the permission everywhere", async () => {
        state.global = true;
        expect(await access.ensureOwnerAccess(MINE, OWNER)).toBe(false);
        expect(state.written).toEqual([]);
    });

    it("can run again without stacking: one grant per automation", async () => {
        await access.ensureOwnerAccess(MINE, OWNER);
        await access.ensureOwnerAccess(MINE, OWNER);
        expect(state.grants.filter((grant) => grant.resourceId === MINE)).toHaveLength(1);
    });
});

describe("what the grant opens", () => {
    beforeEach(async () => {
        await access.ensureOwnerAccess(MINE, OWNER);
    });

    it("opens the area, and that one automation, not the others", async () => {
        expect(await access.mayUseAny(plain)).toBe(true);
        expect(await access.mayUseAll(plain)).toBe(false);
        expect(await access.mayUseOne(plain, MINE)).toBe(true);
        expect(await access.mayUseOne(plain, OTHER)).toBe(false);
    });

    it("lists only the automations it names, and never one denied", async () => {
        state.grants.push({
            kind: "automation",
            resourceId: OTHER,
            effect: "deny",
            actions: ["automations.use"]
        });
        state.grants.push({ kind: "space", resourceId: "s1", effect: "allow", actions: ["automations.use"] });
        expect(await access.grantedAutomationIds(scoped)).toEqual([MINE]);
    });

    it("reads and edits only its own personal shelf's one automation", async () => {
        expect(await runner.mayReadShelf(scoped, { id: MINE, orgId: null, userId: OWNER } as never)).toBe(true);
        expect(await runner.mayEditShelf(scoped, { id: MINE, orgId: null, userId: OWNER } as never)).toBe(true);
        // Another automation of the same shelf, one with no grant.
        expect(await runner.mayEditShelf(scoped, { id: OTHER, orgId: null, userId: OWNER } as never)).toBe(false);
        // The shelf itself: no list of everything, no new automation.
        expect(await runner.mayReadShelf(scoped, { orgId: null, userId: OWNER })).toBe(false);
        expect(await runner.mayEditShelf(scoped, { orgId: null, userId: OWNER })).toBe(false);
        // Somebody else's shelf, even with the id.
        expect(await runner.mayReadShelf(scoped, { id: MINE, orgId: null, userId: "u2" } as never)).toBe(false);
        expect(await runner.mayReadShelf(scoped, { id: MINE, orgId: "o1", userId: null } as never)).toBe(false);
    });
});

describe("a run of an automation lent this way", () => {
    const row = (id: string) => ({ id, runAsId: OWNER, orgId: null, userId: OWNER });

    it("still acts as its owner, for the one it holds", async () => {
        await access.ensureOwnerAccess(MINE, OWNER);
        expect(await runner.automationRunner(row(MINE))).toEqual({ id: OWNER, isAdmin: false });
    });

    it("stops for one it holds nothing on, and for one without an id", async () => {
        await access.ensureOwnerAccess(MINE, OWNER);
        expect(await runner.automationRunner(row(OTHER))).toBeNull();
        expect(await runner.automationRunner({ runAsId: OWNER, orgId: null, userId: OWNER })).toBeNull();
    });

    it("stops once the grant is gone", async () => {
        expect(await runner.automationRunner(row(MINE))).toBeNull();
    });
});
