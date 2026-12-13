/**
 * The invite field's suggestions (BUG-0381): any account by part of its name
 * or username, an email only when typed whole, each account's own privacy and
 * blocks respected, members and people already asked marked - and only for
 * somebody who may invite in that organization, a bounded number of times.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    where: null as unknown,
    take: 0,
    users: [] as { id: string; name: string; username: string | null; image: null }[],
    hidden: new Set<string>(),
    members: [] as string[],
    invited: [] as string[],
    mayInvite: true,
    limited: false
}));

vi.mock("@polaris/db", () => ({
    VISIBLE_USER: { deletedAt: null },
    prisma: {
        user: {
            findMany: async ({ where, take }: { where: unknown; take: number }) => {
                state.where = where;
                state.take = take;
                return state.users;
            }
        },
        organization: { findUnique: async () => ({ ownerId: "owner" }) },
        organizationMember: { findMany: async () => state.members.map((userId) => ({ userId })) },
        organizationInvitation: {
            findMany: async () => state.invited.map((userId) => ({ userId }))
        }
    }
}));
vi.mock("@/lib/people-search", () => ({
    findableBy: async (_viewer: string, ids: string[]) =>
        new Set(ids.filter((id) => !state.hidden.has(id)))
}));
vi.mock("@/lib/rich-text/mention-service", () => ({
    like: (term: string) => ({ contains: term, mode: "insensitive" })
}));
vi.mock("@/lib/people/lookup-guard", () => {
    class LookupThrottled extends Error {
        constructor(readonly retryAfterMs: number) {
            super("lookup throttled");
        }
    }
    return {
        LookupThrottled,
        guardedLookup: async (_caller: unknown, _request: unknown, run: () => Promise<unknown>) => {
            if (state.limited) throw new LookupThrottled(60_000);
            return run();
        }
    };
});
vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: "me", isAdmin: false }) }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
// The actions module's step-up and session pieces are not on this path.
vi.mock("@/lib/step-up", () => ({ anyStepUpProofSchema: {}, proveStepUp: async () => undefined }));
vi.mock("@/lib/step-up-gate", () => ({ stepUpRefusal: async () => null }));
vi.mock("@polaris/auth", () => ({
    createRequestAuth: () => ({}),
    canOn: async () => false,
    grantedResourceIds: async () => []
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/orgs/org-service", () => {
    class OrgError extends Error {}
    return {
        OrgError,
        requireOrgPermission: async () => {
            if (!state.mayInvite) throw new OrgError("forbidden");
            return { permissions: ["people.manage"] };
        }
    };
});

const { findInviteCandidates, inviteMatches } = await import("@/lib/orgs/invite-search");

const person = (id: string, username: string | null = id) => ({
    id,
    name: `Person ${id}`,
    username,
    image: null
});

beforeEach(() => {
    state.where = null;
    state.users = [];
    state.hidden = new Set();
    state.members = [];
    state.invited = [];
    state.mayInvite = true;
    state.limited = false;
});

describe("who the invite field may match", () => {
    it("matches part of a name or a username, never part of an email", () => {
        expect(inviteMatches("ali")).toEqual([
            { username: { contains: "ali", mode: "insensitive" } },
            { name: { contains: "ali", mode: "insensitive" } }
        ]);
        expect(JSON.stringify(inviteMatches("ali@exa"))).not.toContain("email");
    });

    it("matches an email only when it is typed whole", () => {
        expect(JSON.stringify(inviteMatches("Someone@Example.test"))).toContain(
            '"email":"someone@example.test"'
        );
    });
});

describe("findInviteCandidates", () => {
    it("drops who privacy or a block keeps back, marks members and the invited, and is bounded", async () => {
        state.users = [person("a"), person("b"), person("c"), person("d"), person("owner")];
        state.hidden = new Set(["b"]);
        state.members = ["c"];
        state.invited = ["d"];
        const found = await findInviteCandidates("org-1", { id: "me" }, "  pe ");
        expect(found.map((one) => [one.id, one.status])).toEqual([
            ["a", null],
            ["c", "member"],
            ["d", "invited"],
            ["owner", "member"]
        ]);
        expect(state.take).toBeLessThanOrEqual(40);
        expect(JSON.stringify(state.where)).toContain('"not":"me"');
    });

    it("answers nothing to a single letter", async () => {
        state.users = [person("a")];
        expect(await findInviteCandidates("org-1", { id: "me" }, "p")).toEqual([]);
        expect(state.where).toBeNull();
    });
});
