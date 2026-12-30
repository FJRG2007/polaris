/**
 * A suspension from one app, against the real authorization engine: that app is
 * refused, a thing lent inside it included, and the rest of the account works.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    suspensions: [] as {
        id: string;
        app: string;
        scope: string;
        permissions: string;
        reason: string;
        until: Date | null;
        createdAt: Date;
    }[]
}));

vi.mock("@polaris/db", () => ({
    VISIBLE_USER: {},
    prisma: {
        user: { findUnique: async () => ({ isAdmin: false }) },
        userRole: {
            findMany: async () => [
                { role: { permissions: JSON.stringify(["tasks.read", "tasks.manage", "chat.use"]) } }
            ]
        },
        userPermission: { findMany: async () => [] },
        appSuspension: { findMany: async () => state.suspensions }
    }
}));
vi.mock("../../../../packages/auth/src/policies", () => ({
    resolvePrincipalPolicyStatements: async () => [],
    resolvePrincipalPolicyStatementsBySource: async () => []
}));
vi.mock("../../../../packages/auth/src/resource-grants", () => ({
    holdsAnyGrantCarrying: async () => true,
    resourceGrantStatements: async () => []
}));

const { can, canAny } = await import("../../../../packages/auth/src/authz");

function suspend(permissions: string[]): void {
    state.suspensions = [
        {
            id: "s",
            app: "tasks",
            scope: "",
            permissions: JSON.stringify(permissions),
            reason: "",
            until: null,
            createdAt: new Date(0)
        }
    ];
}

beforeEach(() => {
    state.suspensions = [];
});

describe("a suspended account", () => {
    it("loses the app, things lent in it included, and nothing else", async () => {
        expect(await can("u", "tasks.read")).toBe(true);
        suspend(["tasks.*"]);
        expect(await can("u", "tasks.read")).toBe(false);
        expect(await canAny("u", "tasks.manage")).toBe(false);
        expect(await can("u", "chat.use")).toBe(true);
    });

    it("loses only the part a scope names", async () => {
        suspend(["tasks.manage"]);
        expect(await can("u", "tasks.manage")).toBe(false);
        expect(await can("u", "tasks.read")).toBe(true);
    });
});
