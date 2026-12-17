/**
 * What the share dialog is told about people and groups before they are picked:
 * whether they are outside the organization and why its level refuses them - and
 * only when the person asking may share from that Drive, because the answer says
 * who is on the organization's roster.
 */

import { beforeEach, expect, it, vi } from "vitest";

const CONNECTION = "018f2b7a-0000-7000-8000-0000000000c1";

const state = {
    manages: true,
    governor: { orgId: "org-a", level: "existing" } as { orgId: string; level: string } | null
};
const judgeRecipients = vi.fn(async (_governor: unknown, principals: readonly { id: string }[]) =>
    principals.map(({ id }) => ({
        outside: id !== "member",
        blocked: id === "member" ? null : "account"
    }))
);

vi.mock("@polaris/db", () => ({
    prisma: { group: { findMany: async () => [{ id: "crew", name: "Crew" }] } }
}));
vi.mock("@polaris/auth", () => ({ getUserGroupIds: async () => ["crew"] }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: "me", isAdmin: false }) }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/people-search", () => ({
    findPeople: async () => ({
        people: [
            { id: "member", name: "Mia" },
            { id: "stranger", name: "Sam" }
        ],
        withheld: 0
    })
}));
vi.mock("@/lib/org-share-search", () => ({ findShareOrgs: vi.fn() }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: vi.fn() }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: vi.fn() }));
vi.mock("@/lib/drive-acl-service", () => ({ listDriveAcls: vi.fn() }));
vi.mock("@/lib/drive-authz", () => ({ canManageDriveConnection: async () => state.manages }));
const revokeInvite = vi.fn(async () => true);
const inviteClaimed = vi.fn(async () => false);
vi.mock("@/lib/drive-invites", () => ({ revokeInvite, inviteClaimed }));
vi.mock("@/lib/drive-sharing", () => ({}));
vi.mock("@/lib/external-sharing", () => ({
    SharingBlockedError: class extends Error {},
    connectionGovernor: async () => state.governor,
    judgeRecipients
}));

const { findSharePeopleAction, myShareGroupsAction, revokeInviteAction } = await import(
    "@/app/(app)/drive/sharing-actions"
);

const PLAIN = [
    { id: "member", name: "Mia" },
    { id: "stranger", name: "Sam" }
];

beforeEach(() => {
    vi.clearAllMocks();
    state.manages = true;
    state.governor = { orgId: "org-a", level: "existing" };
});

it("says who is outside and why the level refuses them", async () => {
    expect((await findSharePeopleAction("someone", CONNECTION)).results).toEqual([
        { id: "member", name: "Mia", outside: false },
        {
            id: "stranger",
            name: "Sam",
            outside: true,
            unavailable: "extShare.refused.existing"
        }
    ]);
    expect(await myShareGroupsAction(CONNECTION)).toEqual([
        {
            type: "group",
            id: "crew",
            name: "Crew",
            outside: true,
            unavailable: "extShare.refused.existing"
        }
    ]);
});

it("tells somebody who may not share from that Drive nothing about its roster", async () => {
    state.manages = false;
    expect((await findSharePeopleAction("someone", CONNECTION)).results).toEqual(PLAIN);
    expect(judgeRecipients).not.toHaveBeenCalled();
});

it("says nothing on a drive no organization governs, or with no item named", async () => {
    state.governor = null;
    expect((await findSharePeopleAction("someone", CONNECTION)).results).toEqual(PLAIN);
    expect((await findSharePeopleAction("someone")).results).toEqual(PLAIN);
    expect((await findSharePeopleAction("someone", "container:x")).results).toEqual(PLAIN);
    expect(judgeRecipients).not.toHaveBeenCalled();
});

it("says so when the invitation being withdrawn was already accepted", async () => {
    expect(await revokeInviteAction(CONNECTION, "invite-1")).toEqual({});
    revokeInvite.mockResolvedValue(false);
    expect(await revokeInviteAction(CONNECTION, "invite-1")).toEqual({});
    inviteClaimed.mockResolvedValue(true);
    expect(await revokeInviteAction(CONNECTION, "invite-1")).toEqual({
        error: "peopleShare.alreadyAccepted"
    });
});
