/**
 * Who may open what an organization's Drive was shared out of, and what its
 * external sharing level does to that.
 *
 * Runs the real decider, the real roster lookups and the real level check against
 * an in-memory stand-in for the tables, because the matrix is only worth anything
 * if the query filters (expiry, effect, principal) are the ones that decide. Each
 * case is one cell: kind of recipient x level x role x where in the tree x live,
 * expired or denied x still on the roster or gone.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const OWNER = "00000000-0000-4000-8000-000000000001";
const MEMBER = "00000000-0000-4000-8000-000000000002";
const GUEST = "00000000-0000-4000-8000-000000000003";
const STRANGER = "00000000-0000-4000-8000-000000000004";
const B_MEMBER = "00000000-0000-4000-8000-000000000005";
const B_GUEST = "00000000-0000-4000-8000-000000000006";
const B_SUSPENDED = "00000000-0000-4000-8000-000000000007";
const GROUPIE = "00000000-0000-4000-8000-000000000008";
const SUSPENDED = "00000000-0000-4000-8000-000000000009";
const ORG_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const ORG_B = "bbbbbbbb-0000-4000-8000-00000000000b";
const GROUP = "cccccccc-0000-4000-8000-00000000000c";
const CONN = ORG_A;
const NOW = new Date("2026-12-17T09:00:00Z");
const PAST = new Date("2026-12-01T00:00:00Z");
const FUTURE = new Date("2027-01-01T00:00:00Z");

interface Acl {
    connectionId: string;
    path: string;
    principalType: string;
    principalId: string;
    actions: string;
    effect: "allow" | "deny";
    expiresAt: Date | null;
}
interface Member {
    orgId: string;
    userId: string;
    restricted: boolean;
    suspendedAt: Date | null;
}

const state = {
    level: "anyone" as string,
    acls: [] as Acl[],
    policies: [] as { effect: "allow" | "deny"; actions: string[]; resources: string[] }[],
    members: [] as Member[],
    groups: new Map<string, string[]>(),
    groupMembers: [] as { groupId: string; userId: string }[]
};
const aclCreate = vi.fn(async () => ({}));
const aclFindFirst = vi.fn(async () => null);
interface RosterFilter {
    orgId: string;
    suspendedAt: null;
    restricted?: boolean;
}
interface GroupQuery {
    where: {
        id: { in: string[] };
        members: {
            some: {
                user: {
                    ownedOrgs: { none: { id: string } };
                    orgMemberships: { none?: RosterFilter; some?: RosterFilter };
                };
            };
        };
    };
}
const groupFindMany = vi.fn(async ({ where }: GroupQuery) => {
    const { ownedOrgs, orgMemberships } = where.members.some.user;
    const onRoster = (userId: string, filter: RosterFilter) =>
        state.members.some(
            (row) =>
                row.userId === userId &&
                row.orgId === filter.orgId &&
                row.suspendedAt === null &&
                (filter.restricted === undefined || row.restricted === filter.restricted)
        );
    return where.id.in
        .filter((id) =>
            state.groupMembers.some(
                (row) =>
                    row.groupId === id &&
                    OWNERS[ownedOrgs.none.id] !== row.userId &&
                    (!orgMemberships.none || !onRoster(row.userId, orgMemberships.none)) &&
                    (!orgMemberships.some || onRoster(row.userId, orgMemberships.some))
            )
        )
        .map((id) => ({ id }));
});
const rosterRead = vi.fn();

const OWNERS: Record<string, string> = {
    [ORG_A]: OWNER,
    [ORG_B]: "00000000-0000-4000-8000-0000000000bb"
};

function matches(row: Acl, where: Record<string, unknown>): boolean {
    if (where.connectionId && row.connectionId !== where.connectionId) return false;
    if (where.effect && row.effect !== where.effect) return false;
    const or = where.OR as { principalType: string; principalId: string }[] | undefined;
    if (
        or &&
        !or.some(
            (one) => one.principalType === row.principalType && one.principalId === row.principalId
        )
    ) {
        return false;
    }
    // The expiry filter has to be in the query: nothing sweeps the table.
    const and = where.AND as { OR: { expiresAt: null | { gt: Date } }[] }[] | undefined;
    if (and) {
        const live = row.expiresAt === null || row.expiresAt.getTime() > Date.now();
        if (!live) return false;
    }
    return true;
}

vi.mock("@polaris/db", () => {
    const prisma = {
        $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(prisma),
        $executeRaw: async () => 1,
        user: { findUnique: async () => ({ isAdmin: false, id: "x" }) },
        storageConnection: {
            findUnique: async ({ where }: { where: { id: string } }) =>
                where.id === CONN
                    ? { ownerId: null, orgId: ORG_A, org: { externalSharing: state.level } }
                    : null
        },
        organization: {
            findUnique: async ({ where }: { where: { id: string } }) => {
                rosterRead(where.id);
                return {
                    externalSharing: state.level,
                    ownerId: OWNERS[where.id],
                    members: state.members.filter((row) => row.orgId === where.id)
                };
            },
            findMany: async ({ where }: { where: { ownerId?: string; id?: { in: string[] } } }) => {
                if (where.ownerId) {
                    return Object.entries(OWNERS)
                        .filter(([, owner]) => owner === where.ownerId)
                        .map(([id]) => ({ id }));
                }
                return (where.id?.in ?? []).map((id) => ({
                    id,
                    externalSharing: id === ORG_A ? state.level : "anyone",
                    ownerId: OWNERS[id],
                    members: state.members.filter((row) => row.orgId === id)
                }));
            }
        },
        organizationMember: {
            findMany: async ({
                where
            }: {
                where: { userId: string; restricted: boolean; suspendedAt: null };
            }) =>
                state.members
                    .filter(
                        (row) =>
                            row.userId === where.userId &&
                            row.restricted === where.restricted &&
                            row.suspendedAt === null
                    )
                    .map((row) => ({ orgId: row.orgId }))
        },
        driveAcl: {
            findMany: async ({ where }: { where: Record<string, unknown> }) =>
                state.acls
                    .filter((row) => matches(row, where))
                    .map((row) => ({
                        ...row,
                        connection: { orgId: row.connectionId === CONN ? ORG_A : null }
                    })),
            findFirst: aclFindFirst,
            create: aclCreate,
            update: vi.fn(async () => ({}))
        },
        group: { findUnique: async () => ({ id: GROUP }), findMany: groupFindMany }
    };
    return { VISIBLE_USER: { bannedAt: null, disabledAt: null }, prisma };
});
vi.mock("@polaris/auth", () => ({
    getUserGroupIds: async (userId: string) => state.groups.get(userId) ?? [],
    resolvePrincipalPolicyStatements: async () => state.policies
}));

const { driveDecider, grantedConnectionIds, setDriveAcl } =
    await import("../../src/lib/drive-acl-service");
const {
    assertOrgPrincipalsAllowed,
    blockedAudiences,
    judgeRecipients,
    SharingBlockedError,
    standingIn
} = await import("../../src/lib/external-sharing");

const ROLES = {
    viewer: ["read", "download"],
    contributor: ["read", "download", "write", "copy"],
    editor: ["read", "download", "write", "rename", "copy", "delete"]
} as const;

function grant(over: Partial<Acl> & { principalType: string; principalId: string }): Acl {
    return {
        connectionId: CONN,
        path: "demos",
        actions: JSON.stringify(ROLES.viewer),
        effect: "allow",
        expiresAt: null,
        ...over
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Date, "now").mockReturnValue(NOW.getTime());
    state.level = "anyone";
    state.acls = [];
    state.policies = [];
    state.groups = new Map();
    state.groupMembers = [];
    state.members = [
        { orgId: ORG_A, userId: MEMBER, restricted: false, suspendedAt: null },
        { orgId: ORG_A, userId: GUEST, restricted: true, suspendedAt: null },
        { orgId: ORG_A, userId: SUSPENDED, restricted: true, suspendedAt: PAST },
        { orgId: ORG_B, userId: B_MEMBER, restricted: false, suspendedAt: null },
        { orgId: ORG_B, userId: B_GUEST, restricted: true, suspendedAt: null },
        { orgId: ORG_B, userId: B_SUSPENDED, restricted: false, suspendedAt: PAST }
    ];
    aclFindFirst.mockResolvedValue(null);
});

async function may(
    userId: string,
    path: string,
    action: "read" | "write" | "delete" | "rename" | "download" = "read"
) {
    return (await (await driveDecider(userId, CONN))(path, action)) === "allow";
}

describe("a grant to a whole organization", () => {
    beforeEach(() => {
        state.acls = [grant({ principalType: "org", principalId: ORG_B })];
    });

    it("reaches the people on the recipient roster, read live", async () => {
        expect(await may(B_MEMBER, "demos")).toBe(true);
        expect(await may(B_MEMBER, "demos/q4/deck.pdf")).toBe(true);
    });

    it("gives nothing to a guest or a suspended member of the recipient", async () => {
        expect(await may(B_GUEST, "demos")).toBe(false);
        expect(await may(B_SUSPENDED, "demos")).toBe(false);
    });

    it("stops the moment somebody leaves the recipient organization, with nothing rewritten", async () => {
        expect(await may(B_MEMBER, "demos")).toBe(true);
        state.members = state.members.filter((row) => row.userId !== B_MEMBER);
        expect(await may(B_MEMBER, "demos")).toBe(false);
        expect(state.acls).toHaveLength(1);
    });

    it("gives nothing to somebody on neither roster", async () => {
        expect(await may(STRANGER, "demos")).toBe(false);
    });

    it("does not leave the granted subtree or reach a sibling", async () => {
        expect(await may(B_MEMBER, "demos-private")).toBe(false);
        expect(await may(B_MEMBER, "other/demos")).toBe(false);
        expect(await may(B_MEMBER, "")).toBe(false);
    });

    it("does not lend more than the role", async () => {
        expect(await may(B_MEMBER, "demos", "write")).toBe(false);
        expect(await may(B_MEMBER, "demos", "delete")).toBe(false);
    });
});

describe("roles, inside and outside the subtree", () => {
    for (const [role, verbs] of Object.entries(ROLES)) {
        it(`${role} holds exactly its verbs under the folder and none beside it`, async () => {
            state.acls = [
                grant({ principalType: "org", principalId: ORG_B, actions: JSON.stringify(verbs) })
            ];
            for (const action of ["read", "download", "write", "rename", "delete"] as const) {
                const expected = (verbs as readonly string[]).includes(action);
                expect(await may(B_MEMBER, "demos/sub/file.txt", action)).toBe(expected);
                expect(await may(B_MEMBER, "elsewhere/file.txt", action)).toBe(false);
            }
        });
    }
});

describe("expiry and deny", () => {
    it("filters an expired grant in the query", async () => {
        state.acls = [grant({ principalType: "org", principalId: ORG_B, expiresAt: PAST })];
        expect(await may(B_MEMBER, "demos")).toBe(false);
        state.acls = [grant({ principalType: "org", principalId: ORG_B, expiresAt: FUTURE })];
        expect(await may(B_MEMBER, "demos")).toBe(true);
    });

    it("lets a deny rule beat the organization grant", async () => {
        state.acls = [
            grant({ principalType: "org", principalId: ORG_B }),
            grant({
                principalType: "user",
                principalId: B_MEMBER,
                path: "demos/secret",
                effect: "deny",
                actions: JSON.stringify(["read", "download"])
            })
        ];
        expect(await may(B_MEMBER, "demos/open.txt")).toBe(true);
        expect(await may(B_MEMBER, "demos/secret/plan.txt")).toBe(false);
    });

    it("lets a deny on the organization beat a grant to the person", async () => {
        state.acls = [
            grant({ principalType: "user", principalId: B_MEMBER }),
            grant({
                principalType: "org",
                principalId: ORG_B,
                effect: "deny",
                actions: JSON.stringify(["read", "download"])
            })
        ];
        expect(await may(B_MEMBER, "demos")).toBe(false);
    });
});

describe("the level, by who is asking", () => {
    // [who, anyone, guests, existing, members]
    const cases: Array<[string, string, boolean[]]> = [
        ["a person outside everything", STRANGER, [true, true, false, false]],
        ["a guest of the owning organization", GUEST, [true, true, true, false]],
        ["a suspended member of the owning organization", SUSPENDED, [true, true, false, false]],
        ["a member of the owning organization", MEMBER, [true, true, true, true]]
    ];

    for (const [label, who, expected] of cases) {
        ["anyone", "guests", "existing", "members"].forEach((level, index) => {
            it(`${label}, granted by name, at "${level}": ${expected[index] ? "opens" : "is blocked"}`, async () => {
                state.level = level;
                state.acls = [grant({ principalType: "user", principalId: who })];
                expect(await may(who, "demos")).toBe(expected[index]);
            });
        });
    }

    it("blocks a recipient organization's people at 'existing' and 'members', as outsiders", async () => {
        state.acls = [grant({ principalType: "org", principalId: ORG_B })];
        for (const [level, expected] of [
            ["anyone", true],
            ["guests", true],
            ["existing", false],
            ["members", false]
        ] as const) {
            state.level = level;
            expect(await may(B_MEMBER, "demos")).toBe(expected);
        }
    });

    it("shuts out what a policy allows too, and keeps what one denies", async () => {
        const policy = (effect: "allow" | "deny") => ({
            effect,
            actions: ["drive.*"],
            resources: ["*"]
        });
        state.policies = [policy("allow")];
        expect(await may(STRANGER, "demos")).toBe(true);
        state.level = "members";
        expect(await may(STRANGER, "demos")).toBe(false);
        expect(await may(MEMBER, "demos")).toBe(true);
        state.policies = [policy("allow"), policy("deny")];
        expect(await (await driveDecider(STRANGER, CONN))("demos", "read")).toBe("deny");
    });

    it("blocks a group member the same way", async () => {
        state.groups.set(GROUPIE, [GROUP]);
        state.acls = [grant({ principalType: "group", principalId: GROUP })];
        state.level = "members";
        expect(await may(GROUPIE, "demos")).toBe(false);
        state.level = "anyone";
        expect(await may(GROUPIE, "demos")).toBe(true);
    });

    it("keeps the rows when it tightens and brings the access back when it loosens", async () => {
        state.acls = [grant({ principalType: "org", principalId: ORG_B })];
        state.level = "members";
        expect(await may(B_MEMBER, "demos")).toBe(false);
        expect(state.acls).toHaveLength(1);
        state.level = "anyone";
        expect(await may(B_MEMBER, "demos")).toBe(true);
    });

    it("still applies a deny when the level drops the allows", async () => {
        state.level = "members";
        state.acls = [
            grant({ principalType: "user", principalId: STRANGER }),
            grant({
                principalType: "user",
                principalId: STRANGER,
                effect: "deny",
                actions: JSON.stringify(["read", "download"])
            })
        ];
        expect(await may(STRANGER, "demos")).toBe(false);
    });

    it("does not offer a location the level would refuse", async () => {
        state.acls = [grant({ principalType: "user", principalId: STRANGER })];
        expect(await grantedConnectionIds(STRANGER)).toEqual([CONN]);
        state.level = "members";
        expect(await grantedConnectionIds(STRANGER)).toEqual([]);
    });
});

describe("writing a grant", () => {
    function rule(over: Record<string, unknown> = {}) {
        return {
            connectionId: CONN,
            path: "demos",
            principalType: "user" as const,
            principalId: STRANGER,
            actions: ["read" as const, "download" as const],
            effect: "allow" as const,
            createdById: OWNER,
            ...over
        };
    }

    it("is refused when the level shuts that recipient out, and nothing is written", async () => {
        state.level = "members";
        await expect(setDriveAcl(rule())).rejects.toBeInstanceOf(SharingBlockedError);
        expect(aclCreate).not.toHaveBeenCalled();
    });

    it("refuses another organization at 'existing' and a group of outsiders at 'members'", async () => {
        state.level = "existing";
        await expect(
            setDriveAcl(rule({ principalType: "org", principalId: ORG_B }))
        ).rejects.toBeInstanceOf(SharingBlockedError);
        state.level = "members";
        state.groupMembers = [{ groupId: GROUP, userId: STRANGER }];
        await expect(
            setDriveAcl(rule({ principalType: "group", principalId: GROUP }))
        ).rejects.toBeInstanceOf(SharingBlockedError);
    });

    it("lets a guest in at 'existing' and a member in at every level", async () => {
        state.level = "existing";
        await setDriveAcl(rule({ principalId: GUEST }));
        state.level = "members";
        await setDriveAcl(rule({ principalId: MEMBER }));
        expect(aclCreate).toHaveBeenCalledTimes(2);
    });

    it("never blocks a deny, so a person can always be shut out", async () => {
        state.level = "members";
        await setDriveAcl(rule({ effect: "deny" }));
        expect(aclCreate).toHaveBeenCalledTimes(1);
    });

    it("writes an organization grant when the level is open", async () => {
        await setDriveAcl(rule({ principalType: "org", principalId: ORG_B }));
        expect(aclCreate).toHaveBeenCalledTimes(1);
    });
});

describe("standing", () => {
    it("counts the owner as a member without a roster row", async () => {
        expect(await standingIn(ORG_A, OWNER)).toBe("member");
    });
});

describe("links that already exist", () => {
    it("stop opening when the level tightens past them and open again when it loosens", async () => {
        const { linkStillAllowed } = await import("../../src/lib/external-sharing");
        const open = { requireLogin: false, allowedUsers: "[]" };
        const signedIn = { requireLogin: true, allowedUsers: "[]" };
        const invited = { requireLogin: false, allowedUsers: JSON.stringify([STRANGER]) };
        const results: Record<string, boolean[]> = {};
        for (const level of ["anyone", "guests", "existing", "members"]) {
            state.level = level;
            results[level] = [
                await linkStillAllowed(ORG_A, open),
                await linkStillAllowed(ORG_A, signedIn),
                await linkStillAllowed(ORG_A, invited)
            ];
        }
        expect(results).toEqual({
            anyone: [true, true, true],
            guests: [false, true, true],
            existing: [false, false, false],
            members: [false, false, false]
        });
    });

    it("are never governed when no organization owns what they open", async () => {
        const { linkStillAllowed } = await import("../../src/lib/external-sharing");
        state.level = "members";
        expect(await linkStillAllowed(null, { requireLogin: false })).toBe(true);
    });
});

describe("judging a whole list of shares", () => {
    const at = (level: "anyone" | "guests" | "existing" | "members") => ({ orgId: ORG_A, level });
    const user = (id: string) => ({ type: "user" as const, id });
    const group = { type: "group" as const, id: GROUP };

    it("answers each in order, reading the roster and the groups once", async () => {
        state.groupMembers = [
            { groupId: GROUP, userId: MEMBER },
            { groupId: GROUP, userId: STRANGER }
        ];
        const governor = at("members");
        const blocked = await blockedAudiences([
            { governor, principal: user(MEMBER) },
            { governor, principal: user(GUEST) },
            { governor: null, principal: user(STRANGER) },
            { governor, principal: group },
            { governor, principal: { type: "org", id: ORG_B } },
            { governor, principal: { type: "org", id: ORG_A } },
            { governor, principal: user(STRANGER) }
        ]);
        expect(blocked).toEqual([null, "guest", null, "account", "account", null, "account"]);
        expect(rosterRead).toHaveBeenCalledTimes(1);
        expect(groupFindMany).toHaveBeenCalledTimes(2);
    });

    it("reads nothing for a level that lets every account through", async () => {
        const governor = at("guests");
        expect(
            await blockedAudiences([
                { governor, principal: user(STRANGER) },
                { governor, principal: group }
            ])
        ).toEqual([null, null]);
        expect(rosterRead).not.toHaveBeenCalled();
        expect(groupFindMany).not.toHaveBeenCalled();
    });

    it("judges a group by the furthest-out person in it", async () => {
        const reached = async (...userIds: string[]) => {
            state.groupMembers = userIds.map((userId) => ({ groupId: GROUP, userId }));
            return (await judgeRecipients(at("members"), [group]))[0];
        };
        expect(await reached()).toEqual({ outside: false, blocked: null });
        expect(await reached(OWNER, MEMBER)).toEqual({ outside: false, blocked: null });
        expect(await reached(MEMBER, GUEST)).toEqual({ outside: true, blocked: "guest" });
        expect(await reached(GUEST, STRANGER)).toEqual({ outside: true, blocked: "account" });
        expect(await reached(MEMBER, SUSPENDED)).toEqual({ outside: true, blocked: "account" });
    });

    it("checks a whole list of grants with one roster read", async () => {
        state.level = "members";
        await assertOrgPrincipalsAllowed(ORG_A, [user(OWNER), user(MEMBER)]);
        // The level, then the roster.
        expect(rosterRead).toHaveBeenCalledTimes(2);
        await expect(
            assertOrgPrincipalsAllowed(ORG_A, [user(MEMBER), user(GUEST), user(STRANGER)])
        ).rejects.toBeInstanceOf(SharingBlockedError);
        expect(rosterRead).toHaveBeenCalledTimes(4);
    });

    it("says who is outside the organization whatever the level, and who it refuses", async () => {
        state.groupMembers = [{ groupId: GROUP, userId: STRANGER }];
        expect(await judgeRecipients(at("anyone"), [user(MEMBER), user(STRANGER), group])).toEqual([
            { outside: false, blocked: null },
            { outside: true, blocked: null },
            { outside: true, blocked: null }
        ]);
        expect(await judgeRecipients(at("existing"), [user(GUEST), user(STRANGER)])).toEqual([
            { outside: true, blocked: null },
            { outside: true, blocked: "account" }
        ]);
    });
});
