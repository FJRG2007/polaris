/**
 * Handing a file or folder to somebody.
 *
 * A share is an access rule, so what is worth pinning is where the two differ:
 * the roles a person picks must never be rounded when they are read back, a
 * grant with a date on it must stop applying when that date passes (nothing
 * sweeps the table, so every read has to say so), and neither list may show
 * somebody their own things as if somebody had given them.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ANA = "11111111-1111-4111-8111-111111111111";
const BEN = "22222222-2222-4222-8222-222222222222";

const aclFindMany = vi.fn(async () => []);
const aclFindFirst = vi.fn(async () => null);
const aclCreate = vi.fn(async () => ({}));
const aclUpdate = vi.fn(async () => ({}));
const userFindMany = vi.fn(async () => []);
const userFindUnique = vi.fn();
const groupFindUnique = vi.fn();
const groupFindMany = vi.fn(async () => []);
const getUserGroupIds = vi.fn(async () => [] as string[]);
const memberOrgIds = vi.fn(async () => [] as string[]);
const orgFindMany = vi.fn(async () => [] as { id: string; name: string }[]);

vi.mock("@polaris/db", () => {
    const prisma = {
        $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(prisma),
        $executeRaw: async () => 1,
        driveAcl: {
            findMany: aclFindMany,
            findFirst: aclFindFirst,
            create: aclCreate,
            update: aclUpdate,
            deleteMany: vi.fn(async () => ({ count: 1 }))
        },
        user: { findMany: userFindMany, findUnique: userFindUnique },
        group: { findMany: groupFindMany, findUnique: groupFindUnique },
        organization: { findMany: orgFindMany }
    };
    return { VISIBLE_USER: { bannedAt: null, disabledAt: null }, prisma };
});
vi.mock("@/lib/orgs/org-service", () => ({ memberOrgIds }));
// What the owning organization's level decides has its own tests
// (external-sharing-authz); here every connection is ungoverned, and the roster
// a grant to an organization reaches is the one the test sets.
vi.mock("@/lib/external-sharing", () => ({
    rosterOrgIds: async (userId: string) => memberOrgIds(userId),
    connectionGovernors: async () => new Map(),
    blockedAudiences: async (shares: readonly unknown[]) => shares.map(() => null),
    assertPrincipalAllowed: async () => undefined,
    orgsBlockingRequester: async () => new Set<string>(),
    requesterAllowed: async () => true
}));
vi.mock("@polaris/auth", () => ({
    getUserGroupIds,
    resolvePrincipalPolicyStatements: async () => []
}));

const { listSharedByMe, listSharedWithMe, shareRoleActions, shareRoleOf, shareWithPerson } =
    await import("../../src/lib/drive-sharing");

beforeEach(() => {
    vi.clearAllMocks();
    aclFindMany.mockResolvedValue([]);
    aclFindFirst.mockResolvedValue(null);
    getUserGroupIds.mockResolvedValue([]);
    memberOrgIds.mockResolvedValue([]);
    orgFindMany.mockResolvedValue([]);
    userFindMany.mockResolvedValue([]);
    userFindUnique.mockResolvedValue({ id: BEN } as never);
    groupFindUnique.mockResolvedValue({ id: "group-7" } as never);
});

function grant(over: Record<string, unknown> = {}) {
    return {
        id: "grant-1",
        connectionId: "conn-1",
        path: "reports/2026",
        principalType: "user",
        principalId: ANA,
        actions: JSON.stringify(shareRoleActions("viewer")),
        note: null,
        expiresAt: null,
        createdAt: new Date("2026-08-01T00:00:00Z"),
        connection: { name: "My files", ownerId: BEN, orgId: null },
        ...over
    };
}

type OwnerFilter = { ownerId?: string | null | { not: string }; OR?: OwnerFilter[] };

/** Whether a connection with this owner is let through, as SQL decides it: a null
 *  owner is never "not equal" to anybody. */
function ownerMatches(where: OwnerFilter, ownerId: string | null): boolean {
    if (where.OR) return where.OR.some((one) => ownerMatches(one, ownerId));
    const wanted = where.ownerId;
    if (wanted && typeof wanted === "object") return ownerId !== null && ownerId !== wanted.not;
    return wanted === undefined || ownerId === wanted;
}

describe("what a role means", () => {
    it("reads back as the role it was given", () => {
        expect(shareRoleOf(shareRoleActions("viewer"))).toBe("viewer");
        expect(shareRoleOf(shareRoleActions("editor"))).toBe("editor");
    });

    it("never rounds a hand-written rule up to one", () => {
        // Read and write but not delete is not "can edit", and saying so on the
        // screen where somebody checks who can change their files would be the
        // kind of lie that is only found out afterwards.
        expect(shareRoleOf(["read", "write"])).toBe("custom");
        expect(shareRoleOf(["read"])).toBe("custom");
        expect(shareRoleOf([])).toBe("custom");
    });

    it("lets a viewer take a copy and nothing else", () => {
        expect(shareRoleActions("viewer")).toEqual(["read", "download"]);
        expect(shareRoleActions("editor")).toContain("delete");
    });
});

describe("giving something away", () => {
    it("refuses to give somebody what is already theirs", async () => {
        await expect(
            shareWithPerson({
                connectionId: "conn-1",
                path: "reports",
                principalType: "user",
                principalId: ANA,
                role: "viewer",
                sharedById: ANA
            })
        ).rejects.toThrow();
        expect(aclCreate).not.toHaveBeenCalled();
    });

    it("refuses to give it to somebody who is no longer here", async () => {
        // The id came from the browser. One that names nobody would write a rule
        // the owner then reads back as "someone who is no longer here", which is
        // indistinguishable from an account that really was deleted.
        userFindUnique.mockResolvedValue(null as never);

        await expect(
            shareWithPerson({
                connectionId: "conn-1",
                path: "reports",
                principalType: "user",
                principalId: BEN,
                role: "viewer",
                sharedById: ANA
            })
        ).rejects.toThrow();
        expect(aclCreate).not.toHaveBeenCalled();
    });

    it("replaces what somebody already held rather than stacking a second rule", async () => {
        aclFindFirst.mockResolvedValue({ id: "grant-1" } as never);
        await shareWithPerson({
            connectionId: "conn-1",
            path: "reports",
            principalType: "user",
            principalId: BEN,
            role: "editor",
            sharedById: ANA
        });
        expect(aclUpdate).toHaveBeenCalledTimes(1);
        expect(aclCreate).not.toHaveBeenCalled();
    });
});

describe("what has been shared with me", () => {
    it("names the item and whose it is", async () => {
        aclFindMany.mockResolvedValue([grant()] as never);
        userFindMany.mockResolvedValue([{ id: BEN, name: "Ben" }] as never);

        const [item] = await listSharedWithMe(ANA);

        expect(item.name).toBe("2026");
        expect(item.owner.name).toBe("Ben");
        expect(item.role).toBe("viewer");
    });

    it("calls a whole drive by the drive's name", async () => {
        aclFindMany.mockResolvedValue([grant({ path: "" })] as never);
        userFindMany.mockResolvedValue([{ id: BEN, name: "Ben" }] as never);

        expect((await listSharedWithMe(ANA))[0].name).toBe("My files");
    });

    it("leaves out grants that have lapsed, and your own storages", async () => {
        await listSharedWithMe(ANA);
        const where = aclFindMany.mock.calls[0][0].where;

        // Nothing sweeps expired rows, so the query is the only thing that can
        // stop a share given "until Friday" from still opening on Monday.
        expect(JSON.stringify(where.AND)).toContain("expiresAt");
        expect(ownerMatches(where.connection, ANA)).toBe(false);
        expect(ownerMatches(where.connection, BEN)).toBe(true);
    });

    it("counts a grant made to a group the account is in", async () => {
        getUserGroupIds.mockResolvedValue(["group-7"]);
        await listSharedWithMe(ANA);

        expect(aclFindMany.mock.calls[0][0].where.OR).toEqual([
            { principalType: "user", principalId: ANA },
            { principalType: "group", principalId: "group-7" }
        ]);
    });

    it("leaves the name empty for an owner who has gone, for the screen to word", async () => {
        aclFindMany.mockResolvedValue([grant()] as never);
        userFindMany.mockResolvedValue([]);

        expect((await listSharedWithMe(ANA))[0].owner).toEqual({ type: "user", id: BEN, name: "" });
    });
});

describe("what I have shared", () => {
    it("asks only for rules on my own storages that I wrote", async () => {
        await listSharedByMe(ANA);
        const where = aclFindMany.mock.calls[0][0].where;

        expect(where.OR).toEqual([{ connection: { ownerId: ANA } }]);
        expect(where.createdById).toBe(ANA);
        // A rule naming yourself is not a share, and an administrator writing
        // one on your storage is their rule, not your share.
        expect(where.NOT).toEqual({ principalType: "user", principalId: ANA });
    });

    it("asks for the organization shelves too, which nobody owns", async () => {
        // A company shelf has no `ownerId`, so ownership alone leaves whoever
        // shared a folder out of one with a grant that appears on no screen and
        // can be taken back from none - while the dialog that wrote it is
        // offered to exactly the people who may manage the shelf.
        memberOrgIds.mockResolvedValue(["org1"]);
        await listSharedByMe(ANA);
        const where = aclFindMany.mock.calls[0][0].where;

        expect(where.OR).toEqual([
            { connection: { ownerId: ANA } },
            { connection: { orgId: { in: ["org1"] } } }
        ]);
        // And still only what this person wrote, never every rule on the shelf.
        expect(where.createdById).toBe(ANA);
    });

    it("says who it went to", async () => {
        aclFindMany.mockResolvedValue([
            grant({ principalId: BEN, connection: { name: "My files", ownerId: ANA } })
        ] as never);
        userFindMany.mockImplementation(async (args: { where: { id: { in: string[] } } }) =>
            args.where.id.in.includes(BEN) ? [{ id: BEN, name: "Ben" }] : [{ id: ANA, name: "Ana" }]
        );

        const [item] = await listSharedByMe(ANA);
        expect(item.recipient?.name).toBe("Ben");
    });
});

describe("a grant on a company shelf", () => {
    const ORG = "33333333-3333-4333-8333-333333333333";

    function orgGrant() {
        return grant({ connection: { name: "Acme Inc. files", ownerId: null, orgId: ORG } });
    }

    it("reaches somebody the roster does not, with the organization as the sender", async () => {
        // The contractor given one directory is the exact case per-folder rules
        // exist for. They are not a member, so the shelf never appears in their
        // sidebar - without this their grant is authorized and no screen
        // anywhere produces a link to it.
        aclFindMany.mockImplementation((async (args: { where: { connection: OwnerFilter } }) =>
            [orgGrant()].filter((row) =>
                ownerMatches(args.where.connection, row.connection.ownerId)
            )) as never);
        orgFindMany.mockResolvedValue([{ id: ORG, name: "Acme Inc." }] as never);
        const [item] = await listSharedWithMe(ANA);
        expect(item.owner).toEqual({ type: "org", id: ORG, name: "Acme Inc." });
    });

    it("is left out for somebody already on the roster", async () => {
        // They open the whole shelf from its own entry, and nobody handed it to
        // them - it is not something a person shared.
        aclFindMany.mockResolvedValue([orgGrant()] as never);
        memberOrgIds.mockResolvedValue([ORG]);
        expect(await listSharedWithMe(ANA)).toEqual([]);
    });
});
