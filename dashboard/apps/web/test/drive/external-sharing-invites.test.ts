/**
 * Inviting an address that has no account, and finding an organization to share
 * with.
 *
 * The invitation is a pending row bound to an address; it turns into a normal
 * grant only for an account that has PROVEN it reads that address, and only while
 * the owning organization's level lets an invitation through. The organization
 * search is held to the people search's rule: nothing is listed.
 */

import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ANA = "11111111-1111-4111-8111-111111111111";
const INVITE = "22222222-2222-4222-8222-222222222222";
const ORG_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const ORG_B = "bbbbbbbb-0000-4000-8000-00000000000b";

interface Invite {
    id: string;
    connectionId: string;
    path: string;
    email: string;
    actions: string;
    note: string | null;
    expiresAt: Date | null;
    lapsesAt: Date;
    createdById: string;
    createdAt: Date;
    claimedAt: Date | null;
    claimedById?: string | null;
}

interface Rule {
    id?: string;
    effect: string;
    actions: string;
    expiresAt: Date | null;
    note: string | null;
    later?: string | null;
    createdById?: string;
}

const state = {
    level: "anyone",
    primary: { email: "ana@example.com", emailVerified: false } as {
        email: string;
        emailVerified: boolean;
    },
    alternates: [] as { email: string; verifiedAt: Date | null }[],
    rule: null as Rule | null,
    /** Other people's rules, for the timer that puts later parts back. */
    others: [] as (Rule & { id: string; connectionId: string; principalId: string })[],
    closed: [] as string[],
    shut: false,
    invites: [] as Invite[],
    beforeTake: () => undefined as void,
    whileLocking: () => undefined as void,
    policy: { usernameExact: true } as Record<string, boolean>,
    roster: [] as string[]
};
interface Written {
    connectionId: string;
    principalId: string;
    actions: string[];
    expiresAt: Date | null;
    note?: string | null;
    effect: string;
    createdById: string;
    later?: unknown[];
}
/** Writes the rule the way the real one does, so a later step reads it back. */
async function keepRule(input: Written): Promise<void> {
    const rule = {
        effect: input.effect,
        actions: JSON.stringify(input.actions),
        expiresAt: input.expiresAt,
        note: input.note === undefined ? (state.rule?.note ?? null) : input.note,
        later: input.later?.length ? JSON.stringify(input.later) : null,
        createdById: input.createdById
    };
    const other = state.others.find((one) => one.principalId === input.principalId);
    if (other) Object.assign(other, rule);
    else state.rule = { id: "rule", ...rule };
}
const setDriveAcl = vi.fn(keepRule);
/** Every rule that owes a later part and has ended, ANA's and the others'. */
const owing = (now: Date) =>
    [
        ...(state.rule
            ? [{ id: "rule", connectionId: ORG_A, principalId: ANA, ...state.rule }]
            : []),
        ...state.others
    ].filter(
        (row) =>
            row.effect === "allow" &&
            row.later != null &&
            row.expiresAt !== null &&
            row.expiresAt <= now
    );
const recordAudit = vi.fn(async (_input: unknown) => undefined);
const orgFindMany = vi.fn(
    async (_args: unknown) => [] as { id: string; name: string; slug: string }[]
);
const orgFindUnique = vi.fn(
    async (_args: unknown) => null as { id: string; name: string; slug: string } | null
);

vi.mock("@polaris/db", () => {
    const prisma = {
        // What a failed transaction changed is put back, as the database does.
        $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
            const before = state.invites.map((row) => ({ ...row }));
            try {
                return await run(prisma);
            } catch (error) {
                state.invites = before;
                throw error;
            }
        },
        user: {
            findUnique: async () => state.primary,
            findMany: async () => [{ id: "owner", name: "Ben Example", username: "ben" }]
        },
        userEmail: { findMany: async () => state.alternates },
        storageConnection: {
            findUnique: async () => ({ orgId: ORG_A, org: { externalSharing: state.level } }),
            findMany: async () => [{ id: ORG_A, name: "Team files" }]
        },
        driveAcl: {
            findFirst: async ({ where }: { where: { id?: string; expiresAt?: { lte: Date } } }) =>
                where.id
                    ? (owing(where.expiresAt!.lte).find((row) => row.id === where.id) ?? null)
                    : state.rule,
            findMany: async ({
                where,
                take
            }: {
                where: { id?: { gt: string }; expiresAt: { lte: Date } };
                take: number;
            }) =>
                owing(where.expiresAt.lte)
                    .filter((row) => !where.id || row.id > where.id.gt)
                    .sort((a, b) => (a.id < b.id ? -1 : 1))
                    .slice(0, take)
                    .map((row) => ({ path: "hand-over", ...row })),
            updateMany: async ({ where, data }: { where: { id: string }; data: Partial<Rule> }) => {
                const row =
                    where.id === "rule"
                        ? state.rule
                        : state.others.find((one) => one.id === where.id);
                if (row) Object.assign(row, data);
                return { count: row ? 1 : 0 };
            }
        },
        driveInvite: {
            findUnique: async ({ where }: { where: { id: string } }) =>
                state.invites.find((row) => row.id === where.id) ?? null,
            findFirst: async ({ where }: { where: { id: string; email: { in: string[] } } }) => {
                const row = state.invites.find(
                    (one) =>
                        one.id === where.id &&
                        where.email.in.includes(one.email) &&
                        one.claimedAt === null &&
                        one.lapsesAt.getTime() > Date.now()
                );
                return row ? { ...row } : null;
            },
            findMany: async (args: {
                where: {
                    id?: string;
                    email?: { in: string[] };
                };
                take?: number;
            }) =>
                state.invites
                    .filter(
                        (row) =>
                            (args.where.id === undefined || row.id === args.where.id) &&
                            (args.where.email ? args.where.email.in.includes(row.email) : true) &&
                            row.claimedAt === null &&
                            row.lapsesAt.getTime() > Date.now()
                    )
                    .slice(0, args.take)
                    .map((row) => ({ ...row })),
            updateMany: async ({
                where,
                data
            }: {
                where: Partial<Invite>;
                data: Partial<Invite>;
            }) => {
                state.beforeTake();
                const row = state.invites.find((one) =>
                    Object.entries(where).every(
                        ([key, value]) => one[key as keyof Invite] === value
                    )
                );
                if (row) Object.assign(row, data);
                return { count: row ? 1 : 0 };
            },
            deleteMany: async ({ where }: { where: Partial<Invite> }) => {
                const before = state.invites.length;
                state.invites = state.invites.filter(
                    (one) =>
                        !Object.entries(where).every(
                            ([key, value]) => one[key as keyof Invite] === value
                        )
                );
                return { count: before - state.invites.length };
            },
            upsert: async ({
                create,
                update
            }: {
                create: Omit<Invite, "id">;
                update: Partial<Invite>;
            }) => {
                const row = state.invites.find(
                    (one) => one.path === create.path && one.email === create.email
                );
                if (row) return Object.assign(row, update);
                const made = { createdAt: new Date(), ...create, id: "invite-1" };
                state.invites.push(made);
                return made;
            }
        },
        organization: { findMany: orgFindMany, findUnique: orgFindUnique }
    };
    return { prisma };
});
vi.mock("@/lib/domain-service", () => ({ appBaseUrl: async () => "https://polaris.test" }));
vi.mock("@/lib/audit-service", () => ({ recordAudit }));
vi.mock("@/lib/drive-acl-service", async () => {
    const { SharingBlockedError } = await import("../../src/lib/external-sharing");
    return {
        lockDriveGrant: async () => state.whileLocking(),
        setDriveAcl: async (input: Written) => {
            if (state.level === "members") {
                throw new SharingBlockedError(state.level as "members", "account");
            }
            return setDriveAcl(input);
        }
    };
});
vi.mock("@/lib/people-search", () => ({ discoveryPolicy: async () => state.policy }));
vi.mock("@/lib/db-like", () => ({
    like: (value: string) => ({ contains: value, mode: "insensitive" })
}));
vi.mock("@/lib/external-sharing", async (original) => {
    const real = await original<typeof import("../../src/lib/external-sharing")>();
    return {
        ...real,
        rosterOrgIds: async () => state.roster,
        connectionGovernors: async (ids: string[]) =>
            new Map(
                ids.map((id) => [
                    id,
                    { orgId: ORG_A, level: state.closed.includes(id) ? "members" : state.level }
                ])
            ),
        blockedAudiences: async (shares: { governor: { level: string } | null }[]) =>
            shares.map(({ governor }) =>
                governor?.level === "members" || governor?.level === "existing" ? "account" : null
            ),
        orgsBlockingRequester: async () => new Set(state.shut ? [ORG_A] : [])
    };
});

const {
    claimDriveInvite,
    inviteByEmail,
    inviteLanding,
    joined,
    listItemInvites,
    listOpenInvites,
    restoreDriveInviteRemainders,
    revokeInvite
} = await import("../../src/lib/drive-invites");

/** Open one invitation's link as ANA: 1 when it was claimed. */
async function claim(opened = INVITE): Promise<number> {
    return (await claimDriveInvite(ANA, opened)) === "claimed" ? 1 : 0;
}
const { findShareOrgs } = await import("../../src/lib/org-share-search");
const { SharingBlockedError } = await import("../../src/lib/external-sharing");
const { DriveGrantRefused } = await import("../../src/lib/drive/grant-refusal");

function invite(over: Partial<Invite> = {}): Invite {
    return {
        id: INVITE,
        connectionId: ORG_A,
        path: "hand-over",
        email: "ana@example.com",
        actions: JSON.stringify(["read", "download"]),
        note: null,
        expiresAt: null,
        lapsesAt: new Date(Date.now() + 86_400_000),
        createdById: "owner",
        createdAt: new Date(),
        claimedAt: null,
        ...over
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    state.level = "anyone";
    state.primary = { email: "ana@example.com", emailVerified: false };
    state.alternates = [];
    state.rule = null;
    state.others = [];
    state.closed = [];
    state.shut = false;
    state.invites = [invite()];
    state.beforeTake = () => undefined;
    state.whileLocking = () => undefined;
    state.policy = { usernameExact: true };
    state.roster = [];
    orgFindMany.mockResolvedValue([]);
    orgFindUnique.mockResolvedValue(null);
});

describe("claiming an invitation", () => {
    it("grants nothing to an account that has not proved the address", async () => {
        expect(await claim()).toBe(0);
        expect(setDriveAcl).not.toHaveBeenCalled();
        expect(state.invites[0]!.claimedAt).toBeNull();
    });

    it("becomes a normal user grant once the primary address is verified", async () => {
        state.primary.emailVerified = true;
        expect(await claim()).toBe(1);
        expect(setDriveAcl).toHaveBeenCalledWith(
            expect.objectContaining({
                principalType: "user",
                principalId: ANA,
                effect: "allow",
                path: "hand-over"
            })
        );
        expect(recordAudit).toHaveBeenCalledWith(
            expect.objectContaining({ action: "drive.share.invite.claim" })
        );
    });

    it("accepts a verified alternate address, and an unverified primary stays out", async () => {
        state.primary = { email: "other@example.com", emailVerified: false };
        state.alternates = [{ email: "Ana@Example.com", verifiedAt: new Date() }];
        expect(await claim()).toBe(1);
    });

    it("never matches another person's address", async () => {
        state.primary = { email: "ben@example.com", emailVerified: true };
        expect(await claim()).toBe(0);
    });

    it("is claimed once, however often its link is opened", async () => {
        state.primary.emailVerified = true;
        await claim();
        expect(await claim()).toBe(0);
        expect(setDriveAcl).toHaveBeenCalledTimes(1);
    });

    it("grants nothing when it was withdrawn while being claimed", async () => {
        state.primary.emailVerified = true;
        state.beforeTake = () => {
            state.invites = [];
        };
        expect(await claim()).toBe(0);
        expect(setDriveAcl).not.toHaveBeenCalled();
    });

    it("grants nothing from a version its sender replaced while it was being claimed", async () => {
        state.primary.emailVerified = true;
        state.beforeTake = () => {
            state.invites[0]!.actions = JSON.stringify(["read"]);
        };
        expect(await claim()).toBe(0);
        expect(setDriveAcl).not.toHaveBeenCalled();
        expect(state.invites[0]!.claimedAt).toBeNull();
        state.beforeTake = () => undefined;
        expect(await claim()).toBe(1);
        expect(setDriveAcl).toHaveBeenCalledWith(expect.objectContaining({ actions: ["read"] }));
    });

    it("can be claimed again when the share could not be written", async () => {
        state.primary.emailVerified = true;
        vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
        setDriveAcl.mockRejectedValueOnce(new Error("the database went away"));
        expect(await claim()).toBe(0);
        expect(state.invites[0]!.claimedAt).toBeNull();
        expect(await claim()).toBe(1);
    });

    it("claims only the invitation whose link was opened, whatever else is waiting", async () => {
        const older = "33333333-3333-4333-8333-333333333333";
        state.primary.emailVerified = true;
        state.invites = [invite({ id: older, path: "older" }), invite()];
        expect(await claim()).toBe(1);
        expect(setDriveAcl).toHaveBeenCalledTimes(1);
        expect(setDriveAcl).toHaveBeenCalledWith(expect.objectContaining({ path: "hand-over" }));
        expect(state.invites.find((row) => row.id === older)!.claimedAt).toBeNull();
    });

    it("claims nothing for a link that is not an invitation id", async () => {
        state.primary.emailVerified = true;
        expect(await claimDriveInvite(ANA, "invite-1")).toBe("refused");
        expect(setDriveAcl).not.toHaveBeenCalled();
    });

    it("never claims an opened invitation that is for somebody else", async () => {
        state.primary.emailVerified = true;
        state.invites = [invite({ email: "ben@example.com" })];
        expect(await claim()).toBe(0);
        expect(setDriveAcl).not.toHaveBeenCalled();
    });

    it("is not reported as withdrawn once it became a share", async () => {
        expect(await revokeInvite(ORG_A, INVITE)).toBe(true);
        state.primary.emailVerified = true;
        state.invites = [invite()];
        await claim();
        expect(await revokeInvite(ORG_A, INVITE)).toBe(false);
    });

    it("ignores one that has lapsed", async () => {
        state.primary.emailVerified = true;
        state.invites = [invite({ lapsesAt: new Date(Date.now() - 1000) })];
        expect(await claim()).toBe(0);
    });

    it("stays pending while the level refuses it, and works after it is loosened", async () => {
        state.primary.emailVerified = true;
        state.level = "members";
        expect(await claim()).toBe(0);
        expect(state.invites[0]!.claimedAt).toBeNull();
        state.level = "anyone";
        expect(await claim()).toBe(1);
    });

    it("stays pending once the level stops taking invitations, though the person could be shared with", async () => {
        state.primary.emailVerified = true;
        state.level = "existing";
        expect(await claim()).toBe(0);
        expect(state.invites[0]!.claimedAt).toBeNull();
        expect(setDriveAcl).not.toHaveBeenCalled();
    });

    it("grants nothing when it lapses while being claimed", async () => {
        state.primary.emailVerified = true;
        state.whileLocking = () => {
            vi.useFakeTimers({ now: state.invites[0]!.lapsesAt, toFake: ["Date"] });
        };
        try {
            expect(await claim()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
        expect(state.invites[0]!.claimedAt).toBeNull();
        expect(setDriveAcl).not.toHaveBeenCalled();
    });
});

describe("claiming onto an item the person already has a rule on", () => {
    const FRIDAY = new Date(Date.now() + 2 * 86_400_000);
    const LATER = new Date(Date.now() + 9 * 86_400_000);
    const written = () =>
        setDriveAcl.mock.calls[0]![0] as {
            actions: string[];
            expiresAt: Date | null;
            note: string | null;
        };

    beforeEach(() => {
        state.primary.emailVerified = true;
    });

    it("leaves a deny standing, and the invitation waiting", async () => {
        state.rule = { effect: "deny", actions: '["read"]', expiresAt: null, note: null };
        expect(await claim()).toBe(0);
        expect(setDriveAcl).not.toHaveBeenCalled();
        expect(state.invites[0]!.claimedAt).toBeNull();
    });

    it("obeys a deny written while it was being claimed", async () => {
        state.rule = { effect: "allow", actions: '["read"]', expiresAt: null, note: null };
        state.whileLocking = () => {
            state.rule = { effect: "deny", actions: '["read"]', expiresAt: null, note: null };
        };
        expect(await claim()).toBe(0);
        expect(setDriveAcl).not.toHaveBeenCalled();
        expect(state.invites[0]!.claimedAt).toBeNull();
    });

    it("does not bring back a share taken away while it was being claimed", async () => {
        state.rule = { effect: "allow", actions: '["write"]', expiresAt: null, note: null };
        state.whileLocking = () => {
            state.rule = null;
        };
        expect(await claim()).toBe(1);
        expect(written().actions).toEqual(["read", "download"]);
    });

    it("never takes an action away or brings the end date closer", async () => {
        state.rule = {
            effect: "allow",
            actions: JSON.stringify(["read", "download", "write", "rename", "copy", "delete"]),
            expiresAt: null,
            note: "For the hand-over"
        };
        state.invites = [invite({ expiresAt: FRIDAY, lapsesAt: FRIDAY })];
        expect(await claim()).toBe(1);
        expect(written().actions).toEqual([
            "read",
            "download",
            "write",
            "rename",
            "copy",
            "delete"
        ]);
        expect(written().expiresAt).toBeNull();
        expect(written().note).toBe("For the hand-over");
    });

    it("adds what the invitation offers and keeps the later date", async () => {
        state.rule = { effect: "allow", actions: '["read"]', expiresAt: FRIDAY, note: null };
        state.invites = [invite({ expiresAt: LATER, lapsesAt: LATER })];
        await claim();
        expect(written().actions).toEqual(["read", "download"]);
        expect(written().expiresAt).toEqual(LATER);
    });

    it("starts over from a rule that already ended, a deny included", async () => {
        state.rule = {
            effect: "deny",
            actions: '["read","delete"]',
            expiresAt: new Date(Date.now() - 1000),
            note: null
        };
        expect(await claim()).toBe(1);
        expect(written().actions).toEqual(["read", "download"]);
    });
});

const VIEW = JSON.stringify(["read", "download"]);
const EDIT = JSON.stringify(["read", "download", "write", "rename", "copy", "delete"]);

const later = (...reaches: { actions: string; expiresAt: Date | null }[]) =>
    JSON.stringify(
        reaches.map((one) => ({ actions: JSON.parse(one.actions), expiresAt: one.expiresAt }))
    );

describe("no action outlives the date its own grant gave it", () => {
    const FRIDAY = new Date(Date.now() + 2 * 86_400_000);
    const LATER = new Date(Date.now() + 9 * 86_400_000);
    const held = (actions: string, expiresAt: Date | null) => ({
        reaches: [{ actions: JSON.parse(actions), expiresAt }],
        note: null
    });
    const offer = (actions: string, expiresAt: Date | null) => ({ actions, expiresAt, note: null });

    it("takes one row when both end together or one covers the other and ends no earlier", () => {
        expect(joined(held(VIEW, null), offer(EDIT, null))!.after).toEqual([]);
        expect(joined(held(VIEW, FRIDAY), offer(EDIT, FRIDAY))!.after).toEqual([]);
        expect(joined(held(EDIT, null), offer(VIEW, FRIDAY))).toMatchObject({
            row: { expiresAt: null },
            after: []
        });
        expect(joined(held(VIEW, FRIDAY), offer(EDIT, LATER))!.row.expiresAt).toEqual(LATER);
    });

    it("keeps an indefinite viewer's reading after an editor invitation that ends Friday", () => {
        const result = joined(held(VIEW, null), offer(EDIT, FRIDAY))!;
        expect(result.row.expiresAt).toEqual(FRIDAY);
        expect(result.row.actions).toEqual(expect.arrayContaining(JSON.parse(EDIT)));
        expect(result.after).toEqual([{ actions: ["read", "download"], expiresAt: null }]);
    });

    it("does the same when the editor share was held and the viewer invitation is the long one", () => {
        const result = joined(held(EDIT, FRIDAY), offer(VIEW, LATER))!;
        expect(result.row.expiresAt).toEqual(FRIDAY);
        expect(result.after).toEqual([{ actions: ["read", "download"], expiresAt: LATER }]);
    });

    it("writes the shorter end and files the rest on the rule itself", async () => {
        state.primary.emailVerified = true;
        state.rule = { effect: "allow", actions: VIEW, expiresAt: null, note: null };
        state.invites = [invite({ actions: EDIT, expiresAt: FRIDAY, lapsesAt: FRIDAY })];
        expect(await claim()).toBe(1);
        expect(setDriveAcl).toHaveBeenCalledWith(
            expect.objectContaining({
                expiresAt: FRIDAY,
                actions: JSON.parse(EDIT),
                later: [{ actions: ["read", "download"], expiresAt: null }]
            })
        );
    });

    it("files nothing when one row says it all", async () => {
        state.primary.emailVerified = true;
        state.rule = { effect: "allow", actions: VIEW, expiresAt: FRIDAY, note: null };
        state.invites = [invite({ actions: EDIT, expiresAt: LATER, lapsesAt: LATER })];
        await claim();
        expect(state.rule!.later).toBeNull();
    });
});

describe("a second invitation over a share that still owes a later part", () => {
    const FRIDAY = new Date(Date.now() + 2 * 86_400_000);
    const LATER = new Date(Date.now() + 9 * 86_400_000);
    const MONTH = new Date(Date.now() + 30 * 86_400_000);
    const again = (over: object = {}) =>
        inviteByEmail({
            connectionId: ORG_A,
            path: "hand-over",
            email: "ana@example.com",
            role: "editor",
            expiresAt: LATER,
            invitedById: "owner",
            ...over
        });

    beforeEach(async () => {
        state.primary.emailVerified = true;
        state.rule = { effect: "allow", actions: VIEW, expiresAt: null, note: null };
        state.invites = [invite({ actions: EDIT, expiresAt: FRIDAY, lapsesAt: FRIDAY })];
        await claim();
    });

    it("leaves what is owed alone when the same address is invited and never opens it", async () => {
        await again();
        expect((await restoreDriveInviteRemainders(new Date(FRIDAY.getTime() + 1))).restored).toBe(
            1
        );
        expect(state.rule).toMatchObject({ actions: VIEW, expiresAt: null, later: null });
    });

    it("extends the editing and still gives the indefinite reading back after it", async () => {
        await again();
        expect(await claim()).toBe(1);
        expect(state.rule).toMatchObject({
            expiresAt: LATER,
            later: later({ actions: VIEW, expiresAt: null })
        });
        expect(JSON.parse(state.rule!.actions).sort()).toEqual(JSON.parse(EDIT).sort());
        await restoreDriveInviteRemainders(new Date(LATER.getTime() + 1));
        expect(state.rule).toMatchObject({ actions: VIEW, expiresAt: null, later: null });
    });

    it("holds three end dates at once, accepted through another verified address", async () => {
        state.alternates = [{ email: "ana@work.example", verifiedAt: new Date() }];
        const COPY = JSON.stringify(["read", "download", "write", "copy"]);
        const OTHER = "33333333-3333-4333-8333-333333333333";
        state.invites.push(
            invite({
                id: OTHER,
                email: "ana@work.example",
                actions: COPY,
                expiresAt: MONTH,
                lapsesAt: MONTH
            })
        );
        expect(await claim(OTHER)).toBe(1);
        expect(state.rule!.expiresAt).toEqual(FRIDAY);
        await restoreDriveInviteRemainders(new Date(FRIDAY.getTime() + 1));
        expect(state.rule!.expiresAt).toEqual(MONTH);
        expect(JSON.parse(state.rule!.actions).sort()).toEqual(JSON.parse(COPY).sort());
        await restoreDriveInviteRemainders(new Date(MONTH.getTime() + 1));
        expect(state.rule).toMatchObject({ actions: VIEW, expiresAt: null, later: null });
    });

    it("counts what is owed when it is accepted before the timer put it back", async () => {
        state.rule!.expiresAt = new Date(Date.now() - 1000);
        await again({ role: "contributor" });
        expect(await claim()).toBe(1);
        expect(state.rule).toMatchObject({
            expiresAt: LATER,
            later: later({ actions: VIEW, expiresAt: null })
        });
        expect(JSON.parse(state.rule!.actions)).not.toContain("delete");
    });
});

describe("putting back what an accepted invitation left for later", () => {
    const PAST = new Date(Date.now() - 3_600_000);
    const NEXT_WEEK = new Date(Date.now() + 7 * 86_400_000);
    const OWED = later({ actions: VIEW, expiresAt: null });

    const wrote = (over: Partial<Rule> = {}) => ({
        effect: "allow",
        actions: EDIT,
        expiresAt: PAST,
        note: null,
        later: OWED,
        createdById: "owner",
        ...over
    });

    beforeEach(() => {
        state.invites = [];
        state.rule = wrote();
    });

    it("writes the remaining access once the earlier date has passed, and only once", async () => {
        expect((await restoreDriveInviteRemainders()).restored).toBe(1);
        expect(setDriveAcl).toHaveBeenCalledWith(
            expect.objectContaining({
                principalId: ANA,
                actions: ["read", "download"],
                expiresAt: null,
                effect: "allow",
                createdById: "owner"
            })
        );
        expect(state.rule!.later).toBeNull();
        expect((await restoreDriveInviteRemainders()).restored).toBe(0);
        expect(setDriveAcl).toHaveBeenCalledTimes(1);
    });

    it("waits while the earlier date is still ahead", async () => {
        state.rule = wrote({ expiresAt: NEXT_WEEK });
        expect((await restoreDriveInviteRemainders()).restored).toBe(0);
        expect(state.rule.later).toBe(OWED);
    });

    it("never brings back a share somebody stopped or changed while it was being read", async () => {
        for (const changed of [null, wrote({ later: null }), wrote({ expiresAt: NEXT_WEEK })]) {
            state.rule = wrote();
            state.whileLocking = () => {
                state.rule = changed;
            };
            expect((await restoreDriveInviteRemainders()).restored).toBe(0);
        }
        expect(setDriveAcl).not.toHaveBeenCalled();
    });

    it("does not write a remainder that has itself ended", async () => {
        state.rule = wrote({
            later: later({ actions: VIEW, expiresAt: new Date(Date.now() - 1000) })
        });
        expect((await restoreDriveInviteRemainders()).restored).toBe(0);
        expect(setDriveAcl).not.toHaveBeenCalled();
        expect(state.rule.later).toBeNull();
    });

    it("is judged by the level like any write, and comes back when it loosens", async () => {
        state.level = "members";
        expect((await restoreDriveInviteRemainders()).restored).toBe(0);
        expect(state.rule!.later).toBe(OWED);
        state.level = "anyone";
        expect((await restoreDriveInviteRemainders()).restored).toBe(1);
    });

    it("reaches everybody else past a full page of rules their level refuses", async () => {
        state.rule = null;
        state.closed = [ORG_B];
        state.others = Array.from({ length: 450 }, (_, index) => ({
            ...wrote(),
            id: `r${String(index).padStart(4, "0")}`,
            connectionId: index < 449 ? ORG_B : ORG_A,
            principalId: `person-${index}`
        }));
        expect((await restoreDriveInviteRemainders()).restored).toBe(1);
        expect(state.others[449]!.later).toBeNull();
        expect(state.others[0]!.later).toBe(OWED);
    });

    it("stops trying one that can never be written, and keeps one that failed for now", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        setDriveAcl.mockRejectedValueOnce(new Error("the database is away"));
        expect((await restoreDriveInviteRemainders()).restored).toBe(0);
        expect(state.rule!.later).toBe(OWED);
        setDriveAcl.mockRejectedValueOnce(new DriveGrantRefused("principalGone"));
        expect((await restoreDriveInviteRemainders()).restored).toBe(0);
        expect(state.rule!.later).toBeNull();
        vi.mocked(console.error).mockRestore();
    });
});

describe("the invitations waiting on the shared list", () => {
    beforeEach(() => {
        state.primary.emailVerified = true;
    });

    it("lists the open ones with their sender and the item's name", async () => {
        expect(await listOpenInvites(ANA)).toEqual([
            { id: INVITE, name: "hand-over", sender: "Ben Example" }
        ]);
    });

    it("lists none for an address that is not verified, nor claimed or lapsed ones", async () => {
        state.primary.emailVerified = false;
        expect(await listOpenInvites(ANA)).toEqual([]);
        state.primary.emailVerified = true;
        state.invites = [invite({ claimedAt: new Date() })];
        expect(await listOpenInvites(ANA)).toEqual([]);
        state.invites = [invite({ lapsesAt: new Date(Date.now() - 1000) })];
        expect(await listOpenInvites(ANA)).toEqual([]);
    });

    it("leaves out one the organization's level holds back right now", async () => {
        state.level = "existing";
        expect(await listOpenInvites(ANA)).toEqual([]);
        state.level = "anyone";
        state.shut = true;
        expect(await listOpenInvites(ANA)).toEqual([]);
        state.shut = false;
        expect(await listOpenInvites(ANA)).toHaveLength(1);
    });

    it("names the storage when the invitation is for the whole of it", async () => {
        state.invites = [invite({ path: "" })];
        expect((await listOpenInvites(ANA))[0]!.name).toBe("Team files");
    });
});

describe("what the invitation's own page says", () => {
    const ID = INVITE;
    const landing = async () => {
        return inviteLanding(ID, ANA, await claimDriveInvite(ANA, ID));
    };

    beforeEach(() => {
        state.invites = [invite({ id: ID })];
    });

    it("asks for the address to be confirmed when it is on the account", async () => {
        expect(await landing()).toEqual({ maskedEmail: "a***@example.com", state: "unverified" });
    });

    it("says the owner's rules hold it back, by level or by a deny", async () => {
        state.primary.emailVerified = true;
        state.level = "members";
        expect((await landing())!.state).toBe("blocked");
        state.level = "anyone";
        state.rule = { effect: "deny", actions: '["read"]', expiresAt: null, note: null };
        expect((await landing())!.state).toBe("blocked");
    });

    it("says accepting it went wrong, not that the sender refused, when it did", async () => {
        state.primary.emailVerified = true;
        vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
        setDriveAcl.mockRejectedValueOnce(new Error("the database went away"));
        expect((await landing())!.state).toBe("failed");
        expect((await landing())!.state).toBe("claimed");
    });

    it("asks to try again when its sender changed it while it was being accepted", async () => {
        state.primary.emailVerified = true;
        state.beforeTake = () => {
            state.invites[0]!.actions = JSON.stringify(["read"]);
        };
        expect((await landing())!.state).toBe("failed");
    });

    it("opens for the account that claimed it", async () => {
        state.primary.emailVerified = true;
        expect((await landing())!.state).toBe("claimed");
    });

    it("tells a stranger the same thing whether or not somebody claimed it", async () => {
        state.primary = { email: "ben@example.com", emailVerified: true };
        const before = await landing();
        state.invites = [invite({ id: ID, claimedAt: new Date(), claimedById: "someone-else" })];
        expect(await landing()).toEqual(before);
        expect(before).toEqual({ maskedEmail: "a***@example.com", state: "otherAddress" });
    });

    it("says a late one has lapsed, and answers nothing for one that is not there", async () => {
        state.invites = [invite({ id: ID, lapsesAt: new Date(Date.now() - 1000) })];
        expect((await landing())!.state).toBe("lapsed");
        state.invites = [];
        expect(await landing()).toBeNull();
        expect(await inviteLanding("not-an-id", ANA, "refused")).toBeNull();
    });
});

describe("leaving an invitation", () => {
    it("is never claimed on the sender's side, which would name whose address it is", () => {
        const source = readFileSync(
            new URL("../../src/app/(app)/drive/sharing-actions.ts", import.meta.url),
            "utf8"
        );
        expect(source).not.toMatch(/claim\w*\(/);
    });

    it("is claimed by nothing but the invitation's own page", () => {
        const read = (path: string) =>
            readFileSync(new URL(`../../src/${path}`, import.meta.url), "utf8");
        for (const path of [
            "lib/auth.ts",
            "lib/email-verification-service.ts",
            "app/(app)/drive/shared/page.tsx",
            "app/(app)/drive/sharing-actions.ts"
        ]) {
            expect(read(path), path).not.toMatch(/claimDriveInvite/);
        }
        expect(read("app/(app)/drive/invite/[id]/page.tsx")).toMatch(
            /claimDriveInvite\(user\.id, id\)/
        );
    });

    const input = {
        connectionId: ORG_A,
        path: "hand-over",
        email: " Ana@Example.COM ",
        role: "viewer" as const,
        invitedById: "owner"
    };

    it("returns a link that carries no authority of its own", async () => {
        state.invites = [];
        const made = await inviteByEmail(input);
        expect(made.url).toBe("https://polaris.test/drive/invite/invite-1");
    });

    it("is refused when the level does not allow inviting somebody with no account", async () => {
        state.level = "existing";
        await expect(inviteByEmail(input)).rejects.toBeInstanceOf(SharingBlockedError);
        state.level = "members";
        await expect(inviteByEmail(input)).rejects.toBeInstanceOf(SharingBlockedError);
    });

    it("shows a waiting invitation as blocked, not gone, when the level shuts it out", async () => {
        state.invites = [invite()];
        state.level = "members";
        expect((await listItemInvites(ORG_A, "hand-over"))[0]!.blocked).toBe(true);
        state.level = "anyone";
        expect((await listItemInvites(ORG_A, "hand-over"))[0]!.blocked).toBe(false);
    });
});

describe("finding an organization", () => {
    it("answers nothing for an empty box or one character", async () => {
        expect(await findShareOrgs(ANA, "")).toEqual([]);
        expect(await findShareOrgs(ANA, " a ")).toEqual([]);
        expect(orgFindMany).not.toHaveBeenCalled();
        expect(orgFindUnique).not.toHaveBeenCalled();
    });

    it("searches part of a name only among organizations the searcher is on", async () => {
        state.roster = [ORG_A];
        await findShareOrgs(ANA, "acm");
        const where = (orgFindMany.mock.calls[0]![0] as { where: { id: { in: string[] } } }).where;
        expect(where.id.in).toEqual([ORG_A]);
    });

    it("never searches by name when the searcher is on no roster", async () => {
        await findShareOrgs(ANA, "acme");
        expect(orgFindMany).not.toHaveBeenCalled();
    });

    it("finds a stranger only by its whole handle, and only when the instance allows it", async () => {
        orgFindUnique.mockResolvedValue({ id: ORG_B, name: "Beta", slug: "beta" });
        expect(await findShareOrgs(ANA, "@Beta")).toEqual([
            { id: ORG_B, name: "Beta", slug: "beta" }
        ]);
        expect((orgFindUnique.mock.calls[0]![0] as { where: { slug: string } }).where.slug).toBe(
            "beta"
        );
        state.policy = { usernameExact: false };
        orgFindUnique.mockClear();
        expect(await findShareOrgs(ANA, "beta")).toEqual([]);
        expect(orgFindUnique).not.toHaveBeenCalled();
    });

    it("offers the exact handle even when the searcher's own fill the list", async () => {
        state.roster = [ORG_A];
        orgFindMany.mockResolvedValue(
            Array.from({ length: 20 }, (_, index) => ({
                id: `own-${index}`,
                name: `Acme ${index}`,
                slug: `acme-${index}`
            }))
        );
        orgFindUnique.mockResolvedValue({ id: ORG_B, name: "Acme", slug: "acme" });
        expect((await findShareOrgs(ANA, "acme"))[0]?.id).toBe(ORG_B);
    });

    it("returns only the id, the name and the handle", async () => {
        orgFindUnique.mockResolvedValue({ id: ORG_B, name: "Beta", slug: "beta" });
        await findShareOrgs(ANA, "beta");
        expect((orgFindUnique.mock.calls[0]![0] as { select: object }).select).toEqual({
            id: true,
            name: true,
            slug: true
        });
    });
});
