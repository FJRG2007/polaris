/**
 * Which limits reach a person, through the real resolver: their own, their
 * groups', and those of a policy attached to them, to a group or to their role.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const USER = "11111111-1111-4111-8111-111111111111";
const GROUP = "22222222-2222-4222-8222-222222222222";
const ROLE = "33333333-3333-4333-8333-333333333333";
const POLICY = "44444444-4444-4444-8444-444444444444";

interface Principal {
    principalType: string;
    principalId: string | { in: string[] };
}

interface ScopeRow {
    principalType: string;
    principalId: string;
    app: string;
    entries: string;
}

const state = vi.hoisted(() => ({
    isAdmin: false,
    attachments: [] as { policyId: string; principalType: string; principalId: string }[],
    scopes: [] as ScopeRow[]
}));

function named(
    row: { principalType: string; principalId: string },
    principals: Principal[]
): boolean {
    return principals.some(
        (one) =>
            one.principalType === row.principalType &&
            (typeof one.principalId === "string"
                ? one.principalId === row.principalId
                : one.principalId.in.includes(row.principalId))
    );
}

vi.mock("@polaris/db", () => ({
    prisma: {
        user: { findUnique: async () => ({ isAdmin: state.isAdmin }) },
        userRole: { findMany: async () => [{ roleId: ROLE }] },
        groupMember: { findMany: async () => [{ groupId: GROUP }] },
        policyAttachment: {
            findMany: async ({ where }: { where: { OR: Principal[] } }) =>
                state.attachments.filter((row) => named(row, where.OR))
        },
        resourceScope: {
            findMany: async ({
                where
            }: {
                where: {
                    app?: string;
                    OR?: Principal[];
                    principalType?: string;
                    principalId?: string;
                };
            }) =>
                state.scopes.filter(
                    (row) =>
                        (where.app === undefined || row.app === where.app) &&
                        named(
                            row,
                            where.OR ?? [
                                {
                                    principalType: where.principalType!,
                                    principalId: where.principalId!
                                }
                            ]
                        )
                ),
            upsert: async ({ create }: { create: ScopeRow }) => {
                state.scopes = state.scopes.filter(
                    (row) =>
                        row.principalType !== create.principalType ||
                        row.principalId !== create.principalId
                );
                state.scopes.push(create);
            },
            deleteMany: async ({ where }: { where: Omit<ScopeRow, "entries"> }) => {
                state.scopes = state.scopes.filter(
                    (row) =>
                        row.principalType !== where.principalType ||
                        row.principalId !== where.principalId
                );
            }
        }
    }
}));

const { scopeFor, scopesOn, setScope } = await import("../../src/resource-scopes");

function limit(
    principalType: string,
    principalId: string,
    id: string,
    ...features: string[]
): void {
    state.scopes.push({
        principalType,
        principalId,
        app: "analytics",
        entries: JSON.stringify([{ id, features }])
    });
}

async function resolved(): Promise<Record<string, string[]> | null> {
    const scope = await scopeFor(USER, "analytics");
    return scope && Object.fromEntries([...scope].map(([id, held]) => [id, [...held].sort()]));
}

beforeEach(() => {
    state.isAdmin = false;
    state.attachments = [];
    state.scopes = [];
});

describe("scopeFor", () => {
    it("is null when nothing limits the person", async () => {
        limit("user", GROUP, "a");
        limit("policy", POLICY, "b");
        expect(await resolved()).toBeNull();
    });

    it("adds up the limits on the person, their group and a policy on that group", async () => {
        state.attachments = [{ policyId: POLICY, principalType: "group", principalId: GROUP }];
        limit("user", USER, "a", "edit");
        limit("group", GROUP, "a", "export");
        limit("policy", POLICY, "b");
        expect(await resolved()).toEqual({ a: ["edit", "export", "view"], b: ["view"] });
    });

    it("applies a policy attached to the person or to their role", async () => {
        limit("policy", POLICY, "b");
        for (const [principalType, principalId] of [
            ["user", USER],
            ["role", ROLE]
        ] as const) {
            state.attachments = [{ policyId: POLICY, principalType, principalId }];
            expect(await resolved()).toEqual({ b: ["view"] });
        }
    });

    it("never limits an administrator", async () => {
        state.isAdmin = true;
        limit("user", USER, "a");
        expect(await resolved()).toBeNull();
    });
});

describe("setScope", () => {
    const target = {
        principalType: "group",
        principalId: GROUP,
        app: "analytics",
        updatedById: USER
    } as const;

    it("stores what sharing implies, and lifts the limit on null", async () => {
        await setScope({ ...target, entries: [{ id: "a", features: ["manage", "root"] }] });
        expect((await scopesOn("group", GROUP)).get("analytics")).toEqual([
            { id: "a", features: ["view", "export", "edit", "manage"] }
        ]);
        await setScope({ ...target, entries: [] });
        expect(await resolved()).toEqual({});
        await setScope({ ...target, entries: null });
        expect(await resolved()).toBeNull();
    });
});
