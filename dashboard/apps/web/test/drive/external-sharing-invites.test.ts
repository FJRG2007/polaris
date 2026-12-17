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

const state = {
    level: "anyone",
    primary: { email: "ana@example.com", emailVerified: false } as {
        email: string;
        emailVerified: boolean;
    },
    alternates: [] as { email: string; verifiedAt: Date | null }[],
    rule: null as {
        effect: string;
        actions: string;
        expiresAt: Date | null;
        note: string | null;
    } | null,
    invites: [] as Invite[],
    beforeTake: () => undefined as void,
    policy: { usernameExact: true } as Record<string, boolean>,
    roster: [] as string[]
};
const setDriveAcl = vi.fn(async (_input: unknown) => undefined);
const recordAudit = vi.fn(async (_input: unknown) => undefined);
const orgFindMany = vi.fn(
    async (_args: unknown) => [] as { id: string; name: string; slug: string }[]
);
const orgFindUnique = vi.fn(
    async (_args: unknown) => null as { id: string; name: string; slug: string } | null
);

vi.mock("@polaris/db", () => ({
    prisma: {
        user: { findUnique: async () => state.primary },
        userEmail: { findMany: async () => state.alternates },
        storageConnection: {
            findUnique: async () => ({ orgId: ORG_A, org: { externalSharing: state.level } })
        },
        driveAcl: { findFirst: async () => state.rule },
        driveInvite: {
            findUnique: async ({ where }: { where: { id: string } }) =>
                state.invites.find((row) => row.id === where.id) ?? null,
            findMany: async (args: { where: { email?: { in: string[] } }; take?: number }) =>
                state.invites.filter(
                    (row) =>
                        (args.where.email ? args.where.email.in.includes(row.email) : true) &&
                        row.claimedAt === null &&
                        row.lapsesAt.getTime() > Date.now()
                ),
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
            upsert: async ({ create }: { create: Omit<Invite, "id"> }) => ({
                id: "invite-1",
                ...create
            })
        },
        organization: { findMany: orgFindMany, findUnique: orgFindUnique }
    }
}));
vi.mock("@/lib/domain-service", () => ({ appBaseUrl: async () => "https://polaris.test" }));
vi.mock("@/lib/audit-service", () => ({ recordAudit }));
vi.mock("@/lib/drive-acl-service", async () => {
    const { SharingBlockedError } = await import("../../src/lib/external-sharing");
    return {
        setDriveAcl: async (input: unknown) => {
            if (state.level !== "anyone" && state.level !== "guests") {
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
    return { ...real, rosterOrgIds: async () => state.roster };
});

const { claimDriveInvites, inviteByEmail, inviteLanding, listItemInvites } =
    await import("../../src/lib/drive-invites");
const { findShareOrgs } = await import("../../src/lib/org-share-search");
const { SharingBlockedError } = await import("../../src/lib/external-sharing");

function invite(over: Partial<Invite> = {}): Invite {
    return {
        id: "invite-1",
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
    state.invites = [invite()];
    state.beforeTake = () => undefined;
    state.policy = { usernameExact: true };
    state.roster = [];
    orgFindMany.mockResolvedValue([]);
    orgFindUnique.mockResolvedValue(null);
});

describe("claiming an invitation", () => {
    it("grants nothing to an account that has not proved the address", async () => {
        expect(await claimDriveInvites(ANA)).toBe(0);
        expect(setDriveAcl).not.toHaveBeenCalled();
        expect(state.invites[0]!.claimedAt).toBeNull();
    });

    it("becomes a normal user grant once the primary address is verified", async () => {
        state.primary.emailVerified = true;
        expect(await claimDriveInvites(ANA)).toBe(1);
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
        expect(await claimDriveInvites(ANA)).toBe(1);
    });

    it("never matches another person's address", async () => {
        state.primary = { email: "ben@example.com", emailVerified: true };
        expect(await claimDriveInvites(ANA)).toBe(0);
    });

    it("is claimed once, not on every sign-in", async () => {
        state.primary.emailVerified = true;
        await claimDriveInvites(ANA);
        expect(await claimDriveInvites(ANA)).toBe(0);
        expect(setDriveAcl).toHaveBeenCalledTimes(1);
    });

    it("grants nothing when it was withdrawn while being claimed", async () => {
        state.primary.emailVerified = true;
        state.beforeTake = () => {
            state.invites = [];
        };
        expect(await claimDriveInvites(ANA)).toBe(0);
        expect(setDriveAcl).not.toHaveBeenCalled();
    });

    it("ignores one that has lapsed", async () => {
        state.primary.emailVerified = true;
        state.invites = [invite({ lapsesAt: new Date(Date.now() - 1000) })];
        expect(await claimDriveInvites(ANA)).toBe(0);
    });

    it("stays pending while the level refuses it, and works after it is loosened", async () => {
        state.primary.emailVerified = true;
        state.level = "members";
        expect(await claimDriveInvites(ANA)).toBe(0);
        expect(state.invites[0]!.claimedAt).toBeNull();
        state.level = "anyone";
        expect(await claimDriveInvites(ANA)).toBe(1);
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
        expect(await claimDriveInvites(ANA)).toBe(0);
        expect(setDriveAcl).not.toHaveBeenCalled();
        expect(state.invites[0]!.claimedAt).toBeNull();
    });

    it("never takes an action away or brings the end date closer", async () => {
        state.rule = {
            effect: "allow",
            actions: JSON.stringify(["read", "download", "write", "rename", "copy", "delete"]),
            expiresAt: null,
            note: "For the hand-over"
        };
        state.invites = [invite({ expiresAt: FRIDAY, lapsesAt: FRIDAY })];
        expect(await claimDriveInvites(ANA)).toBe(1);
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
        await claimDriveInvites(ANA);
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
        expect(await claimDriveInvites(ANA)).toBe(1);
        expect(written().actions).toEqual(["read", "download"]);
    });
});

describe("what the invitation's own page says", () => {
    const ID = "22222222-2222-4222-8222-222222222222";
    const landing = async () => {
        await claimDriveInvites(ANA);
        return inviteLanding(ID, ANA);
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
        expect(await inviteLanding("not-an-id", ANA)).toBeNull();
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

    const input = {
        connectionId: ORG_A,
        path: "hand-over",
        email: " Ana@Example.COM ",
        role: "viewer" as const,
        invitedById: "owner"
    };

    it("returns a link that carries no authority of its own", async () => {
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
