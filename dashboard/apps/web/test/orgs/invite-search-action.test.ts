/**
 * The invite lookup action (BUG-0381), at its entry point. The invite field's suggestions: any account by part of its name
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
        throttledMinutes: (error: LookupThrottled) => Math.ceil(error.retryAfterMs / 60_000),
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

const { searchOrgInviteesAction } = await import("@/app/(app)/account/organizations/actions");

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

describe("searchOrgInviteesAction", () => {
    it("suggests people to somebody who may invite", async () => {
        state.users = [person("a")];
        expect((await searchOrgInviteesAction("org-1", "pe")).people?.map((one) => one.id)).toEqual(
            ["a"]
        );
    });

    it("refuses somebody who may not invite in that organization", async () => {
        state.mayInvite = false;
        state.users = [person("a")];
        const result = await searchOrgInviteesAction("org-1", "pe");
        expect(result.people).toBeUndefined();
        expect(result.error).toBeTruthy();
    });

    it("stops a burst of lookups with the shared throttled sentence", async () => {
        state.limited = true;
        expect(await searchOrgInviteesAction("org-1", "pe")).toEqual({
            error: "directory.throttled"
        });
    });

    it("refuses a malformed query without looking anybody up", async () => {
        expect(await searchOrgInviteesAction("org-1", { nope: true })).toEqual({ people: [] });
        expect(state.where).toBeNull();
    });
});
